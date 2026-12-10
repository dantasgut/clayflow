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
import { Camera } from './Camera';
import { Light } from './Light';
import { LightState } from './LightState';
import { lightStateKernel, lightStateSlot } from './lightState/shaders';

/** Slots do estágio do estado das fontes. */
export interface LightStateSlots extends SlotMap {
    readonly state: SingletonSlot<false>;
    /** A câmera ativa, se houver: o referencial da luz do quadro (spec 044). */
    readonly camera: SingletonSlot<true>;
    readonly lightState: ChannelSlot<false>;
}

type Ctx = TransitionContext<LightStateSlots>;

/** Numa cena sem câmera, o referencial da luz do quadro é a origem (spec 044). */
const DETECT: PipelineDescriptor = {
    id: 'light_state',
    role: 'compute',
    shader: lightStateKernel.origin,
    entryPoints: ['light_state_main'],
};

/** Com a câmera ativa: a luz do quadro no referencial dela. */
const DETECT_CAMERA: PipelineDescriptor = {
    id: 'light_state:camera',
    role: 'compute',
    shader: lightStateKernel.camera,
    entryPoints: ['light_state_main'],
};

/**
 * LightStateFlow — o estado das fontes de luz a cada quadro (spec 042, R10): um grupo na GPU, antes de quem ilumina
 * (fase `shadow`, antes do mapa de sombra), compara as luzes do pool com o retrato do quadro anterior e grava a fatia
 * do quadro da série `LightState.state` — a contagem, as fontes visíveis a raios e a mudança de cada luz. Nada na CPU por
 * quadro: o preparo só garante o pool e a série e pede o kernel uma vez.
 */
export class LightStateFlow extends Flow<LightStateSlots, 'idle'> {
    readonly type = 'LightStateFlow';
    readonly slots: LightStateSlots = {
        state: slot.singleton(LightState.schema),
        camera: slot.singleton(Camera.schema, { optional: true }),
        ...lightStateSlot,
    };
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private prepared = false;
    private cameraPrepared = false;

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
        const camera =
            bound.slots.camera === undefined ? undefined : bound.pipelines.get(DETECT_CAMERA.id);
        const p =
            camera?.role === 'compute' && camera.ready ? camera : bound.pipelines.get(DETECT.id);
        if (p?.role !== 'compute' || !p.ready) return;
        frame.compute('LightStateFlow', (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(WORKGROUP_SIZE.value, WORKGROUP_SIZE.value);
        });
        bound.slots.lightState.written();
    }

    private prepare(c: Ctx): void {
        // O kernel com a câmera, quando ela aparece (uma vez).
        if (c.bound.slots.camera !== undefined && !this.cameraPrepared) {
            this.cameraPrepared = true;
            c.prepare(DETECT_CAMERA);
        }
        // Uma vez: o pool (existe mesmo sem nenhuma luz na cena), a série e o kernel.
        if (this.prepared) return;
        this.prepared = true;
        const state = c.bound.slots.state.resource as LightState;
        this.resources.ensurePool(Light.schema);
        this.resources.ensurePool(Light.frameSchema, true);
        // O referencial do quadro (spec 044): existe mesmo sem câmera (zerado, a origem); a luz e os acertos o leem.
        this.resources.ensurePool(Camera.frameReferenceSchema, true);
        this.resources.ensureAllocated(state, 'state');
        c.prepare(DETECT);
    }
}
