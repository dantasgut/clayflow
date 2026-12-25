import type { Frame } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../scene/flows/Flow';
import type { BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowEvent, FlowTransitions } from '../../scene/flows/FlowTransitions';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import { slot, type SingletonSlot, type SlotMap } from '../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { Time } from '../../scene/time/Time';
import { particleLifeSchema } from '../particles/ParticleLife';
import { Camera } from '../scene/Camera';
import { PBFSchema } from '../physics/bodies/schemas/PBFSchema';
import { ParticleRegion } from '../physics/ParticleRegion';
import { ShallowWater } from './ShallowWater';
import { waterCouplingKernels } from './shaders';
import { WaterCoupling } from './WaterCoupling';

/** Slots do `WaterCouplingFlow`. */
export interface WaterCouplingSlots extends SlotMap {
    /** O acoplamento: sem ele na cena o estágio não grava nada. */
    readonly coupling: SingletonSlot<true>;
    /** As águas rasas da cena. */
    readonly water: SingletonSlot<true>;
    /** A região das partículas (as paredes que o estágio escreve). */
    readonly region: SingletonSlot<true>;
    /** O tempo da cena (os passos do quadro). */
    readonly time: SingletonSlot<false>;
}

type Ctx = TransitionContext<WaterCouplingSlots>;

const KERNELS = ['clear', 'count', 'request', 'place', 'exchange', 'retire'] as const;
const pipeline = (kernel: (typeof KERNELS)[number]): PipelineDescriptor => ({
    id: `water_coupling_${kernel}`,
    role: 'compute',
    shader: waterCouplingKernels[kernel],
    entryPoints: [kernel === 'place' ? 'coupling_region_main' : `coupling_${kernel}_main`],
});
const PIPELINES = KERNELS.map(pipeline);

/** De quantos em quantos quadros o estágio lê a região da GPU. */
const REGION_READ_FRAMES = 2;

/**
 * O estágio da água de partículas acionada (spec 050, US4): na fase `physics`, depois dos corpos na água (a esteira do
 * quadro diz onde um casco tocou) e antes dos solvers de partículas e das águas rasas, põe a região de partículas no
 * toque perto de uma vista, faz a água dela virar partículas do PBF, troca água com as células de fora pelo volume que o
 * passo das águas rasas acumulou na borda, e a desfaz quando o toque cessa e a água acalma (os programas de
 * `water_coupling*.wgsl`). Tudo na GPU: a região nasce no quadro seguinte ao toque.
 */
export class WaterCouplingFlow extends Flow<WaterCouplingSlots, 'idle'> {
    readonly type = 'WaterCouplingFlow';
    override readonly uses: readonly FrameAccess[] = [
        // A esteira do quadro (o pedido), depois dos corpos; o momento das partículas que saem entra na mesma soma; o
        // estágio das águas rasas a aplica e zera depois.
        use.descriptor(ShallowWater.schema, 'wake', {
            access: 'accumulate',
            after: ['WaterBodyFlow'],
        }),
        use.descriptor(ShallowWater.schema, 'held', { access: 'readWrite' }),
        // A espuma que a água agitada da região põe; o estágio das águas rasas a leva e apaga depois.
        use.descriptor(ShallowWater.schema, 'foam', { access: 'readWrite' }),
        // A água de fora é a do quadro anterior (as águas rasas andam depois).
        use.descriptor(ShallowWater.schema, 'state', { previous: true }),
        use.descriptor(ShallowWater.schema, 'ground', { previous: true }),
        use.descriptor(ParticleRegion.schema, 'walls', { access: 'write' }),
        // A vista (até onde um toque aciona a região): a câmera do quadro anterior.
        use.pool(Camera.matricesSchema.name, { previous: true }),
        // As partículas nascem e são retiradas antes do grupo de subpassos dos solvers de partículas inteiro (a
        // torneira é o primeiro dele): um estágio de fora entre os membros desfaz a intercalação dos subpassos (com
        // este entre a torneira e o PBF, o fluido atravessava o pano no smoke `coupling`).
        use.pool(PBFSchema.name, { access: 'readWrite' }),
        use.pool(particleLifeSchema(PBFSchema).name, { access: 'readWrite' }),
    ];
    readonly slots: WaterCouplingSlots = {
        coupling: slot.singleton(WaterCoupling.schema, { optional: true }),
        water: slot.singleton(ShallowWater.schema, { optional: true }),
        region: slot.singleton(ParticleRegion.schema, { optional: true }),
        time: slot.singleton(Time.schema),
    };
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly events: FlowContext['events'];
    private denied = 0;
    private prepared = false;
    private steps = 0;
    private cells = 0;
    private capacity = 0;

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        this.events = ctx.events;
        const changed = {
            to: 'idle' as const,
            run: (_e: unknown, c: Ctx): void => {
                this.prepare(c);
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.prepare(c);
                        c.timer(REGION_READ_FRAMES);
                    },
                },
                // A região como a GPU a deixou (lida com atraso): se há partículas, e os pedidos negados.
                timerElapsed: { to: 'idle', run: (_e, c) => this.readRegion(c) },
                readDelivered: { to: 'idle', run: (e, c) => this.regionDelivered(e, c) },
                slotChanged: changed,
                slotLost: changed,
                poolReallocated: changed,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                poolWritten: 'ignore',
                resourceReady: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.steps = (c.bound.slots.time.resource as Time).data.steps;
                        this.prepare(c);
                    },
                },
            },
        };
    }

    dispatch(frame: Frame, bound: BoundFlow<WaterCouplingSlots>): void {
        if (!this.prepared || this.steps === 0) return;
        record(frame, bound, this.cells, this.capacity);
    }

    /** Pede a leitura da região (vencida a espera); sem acoplamento na cena, a espera seguinte. */
    private readRegion(c: Ctx): void {
        const coupling = c.bound.slots.coupling?.resource as WaterCoupling | undefined;
        if (coupling !== undefined && this.prepared) c.read(coupling, 'region');
        else c.timer(REGION_READ_FRAMES);
    }

    /** A região chegou: o solver das partículas acorda ou dorme, e os pedidos negados viram aviso. */
    private regionDelivered(e: FlowEvent, c: Ctx): void {
        if (e.type !== 'readDelivered' || e.descId !== 'region') return;
        c.timer(REGION_READ_FRAMES);
        const region = c.bound.slots.region?.resource as ParticleRegion | undefined;
        if (e.record === undefined || region === undefined) return;
        const one = (name: string): number =>
            (e.record?.[name] as ArrayLike<number> | undefined)?.[0] ?? 0;
        region.awake = one('state') !== 0 || one('alive') > 0;
        const denied = one('denied');
        if (denied > this.denied)
            this.events.emit('waterRegionDenied', {
                denied: denied - this.denied,
                message:
                    'WaterCouplingFlow: um toque pediu a região de partículas e não a teve (ela está em outro lugar, ou o orçamento não enche a caixa); o toque segue pela água ampla.',
            });
        this.denied = denied;
    }

    /** Os programas existem com o acoplamento, as águas rasas e a região na cena; a faixa do corpo no pool, no dado. */
    private prepare(ctx: Ctx): void {
        const coupling = ctx.bound.slots.coupling?.resource as WaterCoupling | undefined;
        const water = ctx.bound.slots.water?.resource as ShallowWater | undefined;
        const wanted =
            coupling !== undefined
            && water !== undefined
            && ctx.bound.slots.region?.resource !== undefined;
        if (wanted !== this.prepared) {
            this.prepared = wanted;
            select(ctx, wanted);
        }
        if (coupling === undefined || water === undefined) return;
        this.cells = water.cells;
        this.capacity = coupling.capacity;
        const range = this.resources.poolRangeOfResource(coupling.particles, 'body');
        if (range !== undefined && coupling.data.first !== range.first)
            coupling.data.first = range.first;
    }
}

/** Prepara ou libera os programas do estágio. */
function select(ctx: Ctx, wanted: boolean): void {
    for (const p of PIPELINES) {
        if (wanted) ctx.prepare(p);
        else ctx.release(p.id);
    }
}

/** Grava os programas do quadro, na ordem: sobre as células, sobre as partículas, ou uma invocação (a região). */
function record(
    frame: Frame,
    bound: BoundFlow<WaterCouplingSlots>,
    cells: number,
    capacity: number,
): void {
    frame.compute('WaterCouplingFlow', (pass) => {
        for (const p of PIPELINES) {
            const kernel = bound.compute(p.id);
            pass.bind.setPipeline(kernel.spec);
            kernel.bindTo(pass.bind);
            if (p.id.endsWith('place')) pass.dispatch.invocations(1, 1);
            else if (p.id.endsWith('count') || p.id.endsWith('retire'))
                pass.dispatch.invocations(capacity, WORKGROUP_SIZE.value);
            else pass.dispatch.invocations(cells, WORKGROUP_SIZE.value);
        }
    });
}
