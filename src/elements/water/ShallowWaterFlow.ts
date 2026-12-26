import type { Frame, StorageBufferSpec } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { Flow } from '../../scene/flows/Flow';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { FlowWork, type WorkContext, type WorkPart } from '../../scene/flows/FlowWork';
import {
    slot,
    type EntitiesSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../scene/flows/slots';
import { Time } from '../../scene/time/Time';
import { WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import type { EntityId } from '../../scene/world/EntityId';
import { wordBuffer } from '../gpu/compute/schemas';
import { ShallowWater } from './ShallowWater';
import { Ocean } from './Ocean';
import { shallowKernel, shallowKernelOpenSea, shallowResources as R } from './shaders';

/** Slots do `ShallowWaterFlow`. */
export interface ShallowWaterSlots extends SlotMap {
    /** Os corpos de águas rasas da cena: o estágio é o dono do estado deles. */
    readonly waters: EntitiesSlot;
    /** O espaço de trabalho: os dois estados intermediários de um passo. */
    readonly work: WorkSlot<ShallowWork>;
    /** O tempo da cena (os passos da física do quadro). */
    readonly time: SingletonSlot<false>;
}

/** Resource de trabalho do `ShallowWaterFlow`. */
class ShallowWork extends FlowWork {
    static readonly schema = new StructSchema('ShallowWaterWork', {});
}

type Ctx = TransitionContext<ShallowWaterSlots>;

/** Os programas de um corpo: a semente, o transporte, a profundidade e a superfície. */
interface Kernels {
    readonly seed: string;
    readonly advect: string;
    readonly depth: string;
    readonly surface: string;
    /** A esteira dos corpos: o impulso nas faces, e a água que sobe com o volume submerso (e a soma zerada). */
    readonly push: string;
    readonly lift: string;
    /** O volume submerso dos corpos que já estavam na água quando ela foi posta: adotado sem levantar a coluna. */
    readonly adopt: string;
    /** A espuma do quadro: levada, apagada e criada; e a troca. */
    readonly foam: string;
    readonly foamSwap: string;
}

/** O corpo de uma entidade: os estados intermediários, os programas e a semente já aplicada. */
interface Body {
    readonly water: ShallowWater;
    readonly part: WorkPart;
    /** O estado com a velocidade transportada, e o com a profundidade nova. */
    readonly moved: StorageBufferSpec;
    readonly filled: StorageBufferSpec;
    kernels: Kernels | undefined;
    /** Os buffers do corpo ligados aos programas. */
    bound: readonly [StorageBufferSpec, StorageBufferSpec] | undefined;
    /** A gravação do chão já levada ao estado (`ShallowWater.seeded`). */
    seeded: number;
}

function workBuffer(work: WorkContext, id: string): StorageBufferSpec {
    const buffer = work.resources.bufferOf(work.work, id);
    if (buffer?.subkind !== 'storage')
        throw new Error(`ShallowWaterFlow: '${id}' não foi alocado.`);
    return buffer;
}

/** Os programas do corpo estão compilados? */
function bodyReady(work: WorkContext, body: Body): body is Body & { kernels: Kernels } {
    return (
        body.kernels !== undefined
        && Object.values(body.kernels).every((k) => work.work.pipelines.compute(k) !== undefined)
    );
}

/** Grava os passos do quadro de um corpo: a semente quando o chão foi gravado de novo, e os passos. */
function recordBody(frame: Frame, work: WorkContext, body: Body, rounds: number): void {
    if (!bodyReady(work, body)) return;
    // Sem o chão gravado ainda, não há o que simular.
    if (body.water.seeded === 0) return;
    const count = body.water.cells;
    const run = (kernel: string): void => {
        frame.compute('ShallowWaterFlow', (pass) => {
            work.work.pipelines.use(pass.bind, kernel);
            pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
        });
    };
    if (body.seeded !== body.water.seeded) {
        body.seeded = body.water.seeded;
        body.water.stepped = 0;
        run(body.kernels.seed);
    }
    // A água anda com o relógio da cena: os passos do corpo por passo da física, vezes os passos da física do quadro
    // (o quadro lento dá vários de uma vez; parada a cena, nenhum). Com os passos fixos por quadro a água andava
    // devagar no quadro lento — a 8 quadros por segundo, sete vezes mais devagar que os corpos e as partículas.
    if (rounds === 0) return;
    // A esteira dos corpos do quadro, uma vez, antes dos passos: estado → intermediário → estado.
    run(body.kernels.push);
    // No quadro da semente e no seguinte (o primeiro em que os corpos veem a água), o volume submerso é adotado: o
    // nível que o autor deu é o da água com os corpos dentro, e eles não levantam onda por já estarem ali.
    run(body.water.stepped <= body.water.stepsPerFrame ? body.kernels.adopt : body.kernels.lift);
    for (let round = 0; round < rounds; round++) {
        for (let k = 0; k < body.water.stepsPerFrame; k++) {
            run(body.kernels.advect);
            run(body.kernels.depth);
            run(body.kernels.surface);
        }
        // A espuma, uma vez por passo da física, com a água do fim dos passos dele.
        run(body.kernels.foam);
        run(body.kernels.foamSwap);
    }
    body.water.stepped += rounds * body.water.stepsPerFrame;
}

function recordBodies(
    frame: Frame,
    work: WorkContext,
    bodies: ReadonlyMap<EntityId, Body>,
    rounds: number,
): void {
    for (const body of bodies.values()) recordBody(frame, work, body, rounds);
}

/** Anuncia o estado dos corpos que avançam neste quadro. */
function announce(c: Ctx, work: WorkContext, bodies: ReadonlyMap<EntityId, Body>): void {
    for (const body of bodies.values())
        c.produced(body.water, 'state', bodyReady(work, body) && body.water.seeded > 0);
}

/**
 * O estágio das águas rasas (spec 050, US5): a cada quadro avança cada `ShallowWater` da cena os passos dele — o
 * transporte da velocidade, a profundidade pelos fluxos das faces, o desnível da superfície —, na GPU, e deixa o
 * estado no descritor `state`. Quando o grafo da entidade grava o chão de novo (`ShallowWater.seeded`), a água volta à
 * profundidade inicial, em repouso.
 */
export class ShallowWaterFlow extends Flow<ShallowWaterSlots, 'idle'> {
    readonly type = 'ShallowWaterFlow';
    readonly slots: ShallowWaterSlots;
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    override readonly listens = [ShallowWater.schema];
    /**
     * O chão é gravado pelo grafo da entidade — no estágio dos grafos ou, quando ele lê a rede de água (`riverReach`),
     * no de consulta, mais tarde no quadro: o estágio lê o do quadro anterior (o chão não muda de um quadro para o outro).
     */
    override readonly uses: readonly FrameAccess[] = [
        use.descriptor(ShallowWater.schema, 'ground', { previous: true }),
        use.descriptor(ShallowWater.schema, 'params'),
        // A borda aberta ao mar (`ShallowWater.openSea`): as ondas do quadro.
        use.descriptor(Ocean.schema, 'waves', { after: ['OceanFlow'] }),
        // A esteira: o estágio dos corpos soma antes; este aplica e zera.
        use.descriptor(ShallowWater.schema, 'wake', {
            access: 'readWrite',
            after: ['WaterBodyFlow', 'WaterCouplingFlow'],
        }),
        use.descriptor(ShallowWater.schema, 'foam', {
            access: 'readWrite',
            after: ['WaterCouplingFlow'],
        }),
        // As células seguradas: o acoplador da água de partículas as marca antes; o passo acumula o volume nelas.
        use.descriptor(ShallowWater.schema, 'held', {
            access: 'readWrite',
            after: ['WaterCouplingFlow'],
        }),
    ];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly work: WorkContext;
    private readonly resources: ResourceDirectory;
    private readonly bodies = new Map<EntityId, Body>();
    /** Os corpos ou os buffers deles mudaram: conferir de novo no preparo do quadro. */
    private dirty = true;
    /** Os passos da física do quadro (o relógio da cena). */
    private rounds = 0;

    constructor(ctx: FlowContext) {
        super();
        const work = new ShallowWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.resources = ctx.resources;
        this.slots = {
            waters: slot.entities({
                all: [ShallowWater],
                owns: [
                    [ShallowWater, 'state'],
                    [ShallowWater, 'wake'],
                    [ShallowWater, 'foam'],
                ],
            }),
            work: slot.work(() => work),
            time: slot.singleton(Time.schema),
        };
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.dirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: changed,
                slotLost: changed,
                slotChanged: changed,
                entitiesChanged: changed,
                poolReallocated: changed,
                poolWritten: changed,
                resourceReady: changed,
                bindGroupReplaced: 'ignore',
                pipelinesCompiled: 'ignore',
                pipelineRejected: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        if (this.dirty) this.sync(c);
                        this.rounds = (c.bound.slots.time.resource as Time).data.steps;
                        // O estado de cada corpo é gravado neste quadro: quem o lê (a malha da superfície) roda depois.
                        announce(c, this.work, this.bodies);
                    },
                },
            },
        };
    }

    /** Grava os passos dos corpos prontos. */
    dispatch(frame: Frame, _bound: BoundFlow<ShallowWaterSlots>): void {
        recordBodies(frame, this.work, this.bodies, this.rounds);
    }

    /** Os corpos da cena: cria o trabalho dos novos, liga os programas aos buffers alocados, solta os que saíram. */
    private sync(ctx: Ctx): void {
        this.dirty = false;
        const present = new Set<EntityId>();
        for (const entry of ctx.bound.slots.waters.entries) {
            const id = entry.entityId;
            present.add(id);
            const water = entry.get(ShallowWater);
            let body = this.bodies.get(id);
            if (body === undefined) {
                body = this.create(id, water);
                this.bodies.set(id, body);
            }
            const state = this.resources.bufferOf(water, 'state');
            const ground = this.resources.bufferOf(water, 'ground');
            const params = this.resources.bufferOf(water, 'params');
            const wake = this.resources.bufferOf(water, 'wake');
            const held = this.resources.bufferOf(water, 'held');
            const foam = this.resources.bufferOf(water, 'foam');
            if (
                state?.subkind !== 'storage'
                || ground?.subkind !== 'storage'
                || wake?.subkind !== 'storage'
                || held?.subkind !== 'storage'
                || foam?.subkind !== 'storage'
                || params === undefined
            ) {
                // Os buffers ainda por alocar: tenta de novo no próximo quadro.
                this.dirty = true;
                continue;
            }
            if (body.bound?.[0] === state && body.bound[1] === ground) continue;
            this.bind(body, params as BindingSource, state, ground, wake, held, foam);
        }
        for (const [id, body] of this.bodies) {
            if (present.has(id)) continue;
            this.release(body);
            this.work.work.drop(body.part);
            this.bodies.delete(id);
        }
    }

    private create(id: EntityId, water: ShallowWater): Body {
        const name = (n: string): string => `shallow:${id}:${n}`;
        const descriptors: GPUDescriptor[] = [
            wordBuffer(name('moved'), water.cells * 16),
            wordBuffer(name('filled'), water.cells * 16),
        ];
        const part: WorkPart = { descriptors: () => descriptors };
        this.work.work.use(part);
        this.work.work.refresh();
        return {
            water,
            part,
            moved: workBuffer(this.work, name('moved')),
            filled: workBuffer(this.work, name('filled')),
            kernels: undefined,
            bound: undefined,
            seeded: 0,
        };
    }

    /** Liga os programas: estado → transportado → com a profundidade nova → estado. */
    private bind(
        body: Body,
        params: BindingSource,
        state: StorageBufferSpec,
        ground: StorageBufferSpec,
        wake: StorageBufferSpec,
        held: StorageBufferSpec,
        foam: StorageBufferSpec,
    ): void {
        this.release(body);
        const kernel = (
            entryPoint: string,
            from: StorageBufferSpec,
            to: StorageBufferSpec,
        ): string =>
            this.work.work.pipelines.kernel({
                discriminator: `${entryPoint}:${String(body.moved.discriminator)}`,
                // Com a borda aberta ao mar, os programas leem as ondas do `Ocean` da cena.
                shader: body.water.openSea ? shallowKernelOpenSea : shallowKernel,
                entryPoint,
                bindings: new Map<WgslResource, BindingSource>([
                    [R.params, params],
                    [R.input, from],
                    [R.output, to],
                    [R.ground, ground],
                    [R.wake, wake],
                    [R.held, held],
                    [R.foam, foam],
                ]),
                preferAsync: true,
            });
        body.kernels = {
            // A semente lê só o chão; a entrada fica num dos intermediários.
            seed: kernel('shallow_seed_main', body.moved, state),
            advect: kernel('shallow_advect_main', state, body.moved),
            depth: kernel('shallow_depth_main', body.moved, body.filled),
            surface: kernel('shallow_surface_main', body.filled, state),
            push: kernel('shallow_wake_main', state, body.moved),
            lift: kernel('shallow_wake_lift_main', body.moved, state),
            adopt: kernel('shallow_wake_adopt_main', body.moved, state),
            foam: kernel('shallow_foam_main', state, body.moved),
            foamSwap: kernel('shallow_foam_swap_main', state, body.moved),
        };
        body.bound = [state, ground];
        // O estado é novo: a semente volta a ser aplicada.
        body.seeded = 0;
    }

    private release(body: Body): void {
        for (const kernel of Object.values(body.kernels ?? {}))
            this.work.work.pipelines.release(kernel);
        body.kernels = undefined;
        body.bound = undefined;
    }
}
