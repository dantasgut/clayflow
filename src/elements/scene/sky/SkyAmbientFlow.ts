import type { BindingSource, BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { Frame, TextureViewSpec } from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../../scene/flows/Flow';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { slot, type SingletonSlot, type SlotMap } from '../../../scene/flows/slots';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { Sky } from './Sky';
import { skyAmbientKernel, skyOutputs } from './shaders';

/** Slots do estágio da luz do céu. */
export interface SkyAmbientSlots extends SlotMap {
    readonly sky: SingletonSlot<false>;
}

type Ctx = TransitionContext<SkyAmbientSlots>;

const AMBIENT: PipelineDescriptor = {
    id: 'sky_ambient',
    role: 'compute',
    shader: skyAmbientKernel,
    entryPoints: ['sky_ambient_main'],
};

/**
 * SkyAmbientFlow — a luz do céu nas superfícies sem iluminação global (spec 041; fase `shadow`, depois da luz das nuvens,
 * que ela lê pelo céu coberto): o céu e o chão médios do ambiente da cena, a cada quadro, um grupo. Só quando o `Sky`
 * ilumina as superfícies (`Sky.setAmbient`, pelos estágios padrão: sem `GlobalIllumination`).
 */
export class SkyAmbientFlow extends Flow<SkyAmbientSlots, 'idle'> {
    readonly type = 'SkyAmbientFlow';
    readonly slots: SkyAmbientSlots = {
        sky: slot.singleton(Sky.schema, { access: 'write', descriptors: ['ambient'] }),
    };
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private view: TextureViewSpec | undefined;
    private active = false;
    /** O alvo espera ligação: o céu alocado ou enviado (liga ou desliga a luz nas superfícies), os slots mudados. */
    private targetDirty = true;
    /** O cancelamento da escuta do céu. */
    private readonly offSky: () => void;

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        // O céu alocado ou enviado (antes do preparo do quadro).
        this.offSky = ctx.events.on('resourceReady', (e) => {
            if (e.payload.resource instanceof Sky) this.targetDirty = true;
        });
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.targetDirty = true;
            },
        };
        this.transitions = {
            '*': {
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: só o que um evento marcou (ou o céu passou a iluminar as superfícies).
                        const sky = c.bound.slots.sky.resource as Sky;
                        if (sky.lightsSurfaces !== this.active) this.targetDirty = true;
                        if (this.targetDirty) this.prepare(c);
                    },
                },
                slotsResolved: changed,
                slotChanged: changed,
                slotLost: changed,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
            },
        };
    }

    /** Solta a escuta do céu. */
    override dispose(): void {
        this.offSky();
        super.dispose();
    }

    /** O céu e o chão médios, num grupo. */
    dispatch(frame: Frame, bound: BoundFlow<SkyAmbientSlots>): void {
        if (!this.active) return;
        const p = bound.pipelines.get(AMBIENT.id);
        if (p?.role !== 'compute' || !p.ready) return;
        frame.compute('SkyAmbientFlow', (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(WORKGROUP_SIZE.value, WORKGROUP_SIZE.value);
        });
    }

    /** O alvo alocado e ligado (quando o céu ilumina as superfícies) e o pipeline pedido na primeira vez. */
    private prepare(c: Ctx): void {
        const sky = c.bound.slots.sky.resource as Sky;
        this.active = sky.lightsSurfaces;
        this.targetDirty = false;
        if (!this.active) return;
        this.resources.ensureAllocated(sky, 'ambient');
        const view = c.bound.slots.sky.textureViewOf('ambient');
        if (view === undefined) {
            // Ainda sem o alvo: fica por fazer.
            this.active = false;
            this.targetDirty = true;
            return;
        }
        if (view !== this.view) {
            c.bind(new Map<WgslResource, BindingSource>([[skyOutputs.ambient, view]]));
            if (this.view === undefined) c.prepare(AMBIENT);
            this.view = view;
        }
    }
}
