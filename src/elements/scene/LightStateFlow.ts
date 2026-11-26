import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { Frame } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../scene/flows/Flow';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { slot, type ChannelSlot, type SingletonSlot, type SlotMap } from '../../scene/flows/slots';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import { WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { Light } from './Light';
import { LightState } from './LightState';
import { lightStateKernel, lightStateSlot } from './lightState/shaders';

/** Slots do estágio do estado das fontes. */
export interface LightStateSlots extends SlotMap {
    readonly state: SingletonSlot<false>;
    readonly lightState: ChannelSlot<false>;
}

type Ctx = TransitionContext<LightStateSlots>;

const DETECT: PipelineDescriptor = {
    id: 'light_state',
    role: 'compute',
    shader: lightStateKernel,
    entryPoints: ['light_state_main'],
};

/**
 * LightStateFlow — o estado das fontes de luz a cada quadro (spec 042, R10): um grupo na GPU, antes de quem ilumina
 * (fase `shadow`, antes do mapa de sombra), compara as luzes do pool com o retrato do quadro anterior e grava a fatia
 * do quadro da série `LightState.state` — a contagem, as fontes visíveis a raios e a mudança de cada luz. Na CPU, só a
 * contagem dos slots usados do pool no uniform, quando muda.
 */
export class LightStateFlow extends Flow<LightStateSlots, 'idle'> {
    readonly type = 'LightStateFlow';
    readonly slots: LightStateSlots = {
        state: slot.singleton(LightState.schema),
        ...lightStateSlot,
    };
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private prepared = false;

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        this.transitions = {
            '*': {
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.prepare(c);
                    },
                },
                slotsResolved: 'ignore',
                slotChanged: 'ignore',
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: 'ignore',
            },
        };
    }

    /** Os retratos, a mudança por luz e a lista das visíveis, num grupo; a fatia do quadro fica escrita. */
    dispatch(frame: Frame, bound: BoundFlow<LightStateSlots>): void {
        const p = bound.pipelines.get(DETECT.id);
        if (p?.role !== 'compute' || !p.ready) return;
        frame.compute('LightStateFlow', (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(WORKGROUP_SIZE.value, WORKGROUP_SIZE.value);
        });
        bound.slots.lightState.written();
    }

    private prepare(c: Ctx): void {
        const state = c.bound.slots.state.resource as LightState;
        // O pool existe mesmo sem nenhuma luz na cena (só emissores ou só o céu).
        this.resources.ensurePool(Light.schema);
        this.resources.ensureAllocated(state, 'state');
        const count = this.resources.poolCount(Light.schema.name);
        if (state.data.count !== count) state.data.count = count;
        if (!this.prepared) {
            this.prepared = true;
            c.prepare(DETECT);
        }
    }
}
