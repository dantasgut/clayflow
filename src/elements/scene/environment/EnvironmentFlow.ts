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
import { EnvironmentMap } from './EnvironmentMap';
import {
    ENVIRONMENT_BASE_SIZE,
    ENVIRONMENT_SPECULAR_LEVELS,
    environmentBaseKernel,
    environmentLightKernel,
    environmentPrefilterResources,
} from './shaders';

/** Slots do estágio da luz da imagem do mundo. */
export interface EnvironmentSlots extends SlotMap {
    readonly environment: SingletonSlot<false>;
}

type Ctx = TransitionContext<EnvironmentSlots>;

const BASE: PipelineDescriptor = {
    id: 'environment_base',
    role: 'compute',
    shader: environmentBaseKernel,
    entryPoints: ['environment_base_main'],
};
const LIGHT: PipelineDescriptor = {
    id: 'environment_light',
    role: 'compute',
    shader: environmentLightKernel,
    entryPoints: ['environment_light_main'],
};

/** Texels da base e das faixas da luz (uma invocação por texel). */
const BASE_TEXELS = ENVIRONMENT_BASE_SIZE[0] * ENVIRONMENT_BASE_SIZE[1];
const LIGHT_TEXELS = BASE_TEXELS * (ENVIRONMENT_SPECULAR_LEVELS + 1);

/**
 * EnvironmentFlow — a luz da imagem do mundo preparada na GPU (spec 042, T055; fase `shadow`, antes do desenho): quando
 * o `EnvironmentMap` ilumina as superfícies (`setAmbient`, pelos estágios padrão: sem `GlobalIllumination`) e a imagem é
 * alocada ou enviada, reduz a imagem à base e grava as faixas da radiância média em cones de várias aberturas e a da irradiância
 * — uma vez por imagem, nada por quadro. Com as faixas gravadas, marca a imagem (`setPrepared`) e ela entra na luz das
 * superfícies.
 */
export class EnvironmentFlow extends Flow<EnvironmentSlots, 'idle'> {
    readonly type = 'EnvironmentFlow';
    readonly slots: EnvironmentSlots = {
        environment: slot.singleton(EnvironmentMap.schema, {
            access: 'write',
            descriptors: ['base', 'light'],
        }),
    };
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private base: TextureViewSpec | undefined;
    private light: TextureViewSpec | undefined;
    private prepared = false;
    private active = false;
    /** Os alvos esperam ligação: a imagem alocada ou enviada, os slots mudados. */
    private targetDirty = true;
    /** O conteúdo da imagem das faixas gravadas (outro: as faixas são refeitas). */
    private image: Uint16Array | undefined;
    /** As faixas esperam gravação (a imagem ou os alvos são outros) e foram gravadas neste quadro. */
    private pending = false;
    private recorded = false;
    /** O cancelamento da escuta da imagem. */
    private readonly offImage: () => void;

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        // A imagem alocada ou enviada (antes do preparo do quadro): os alvos e o conteúdo dela são conferidos.
        this.offImage = ctx.events.on('resourceReady', (e) => {
            if (e.payload.resource instanceof EnvironmentMap) this.targetDirty = true;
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
                        // Nada por quadro: só o que um evento marcou (ou a imagem passou a iluminar as superfícies).
                        const map = c.bound.slots.environment.resource as EnvironmentMap;
                        if (map.lightsSurfaces !== this.active) this.targetDirty = true;
                        if (this.targetDirty) this.prepare(c);
                        // As faixas gravadas no quadro anterior: a imagem entra na luz das superfícies.
                        if (this.recorded) {
                            this.recorded = false;
                            map.setPrepared(true);
                        }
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

    /** Solta a escuta da imagem. */
    override dispose(): void {
        this.offImage();
        super.dispose();
    }

    /** A base e, dela, as faixas — quando a imagem é outra. */
    dispatch(frame: Frame, bound: BoundFlow<EnvironmentSlots>): void {
        if (!this.active || !this.pending) return;
        const base = bound.pipelines.get(BASE.id);
        const light = bound.pipelines.get(LIGHT.id);
        if (base?.role !== 'compute' || !base.ready || light?.role !== 'compute' || !light.ready)
            return;
        frame.compute('EnvironmentFlow.base', (pass) => {
            pass.bind.setPipeline(base.spec);
            base.bindTo(pass.bind);
            pass.dispatch.invocations(BASE_TEXELS, WORKGROUP_SIZE.value);
        });
        frame.compute('EnvironmentFlow.light', (pass) => {
            pass.bind.setPipeline(light.spec);
            light.bindTo(pass.bind);
            pass.dispatch.invocations(LIGHT_TEXELS, WORKGROUP_SIZE.value);
        });
        this.pending = false;
        this.recorded = true;
    }

    /** Os alvos alocados e ligados (quando a imagem ilumina as superfícies) e os pipelines pedidos na primeira vez. */
    private prepare(c: Ctx): void {
        const map = c.bound.slots.environment.resource as EnvironmentMap;
        this.active = map.lightsSurfaces;
        this.targetDirty = false;
        if (!this.active) return;
        this.resources.ensureAllocated(map, 'base');
        this.resources.ensureAllocated(map, 'light');
        const base = c.bound.slots.environment.textureViewOf('base');
        const light = c.bound.slots.environment.textureViewOf('light');
        if (base === undefined || light === undefined) {
            // Ainda sem os alvos: fica por fazer.
            this.active = false;
            this.targetDirty = true;
            return;
        }
        if (base !== this.base || light !== this.light) {
            const R = environmentPrefilterResources;
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [R.baseOut, base],
                    [R.base, base],
                    [R.lightOut, light],
                ]),
            );
            if (!this.prepared) {
                c.prepare(BASE);
                c.prepare(LIGHT);
                this.prepared = true;
            }
            this.base = base;
            this.light = light;
            this.pending = true;
        }
        // Outra imagem (o conteúdo trocado pela aplicação): as faixas são refeitas e a luz espera por elas.
        if (map.image !== this.image) {
            this.image = map.image;
            this.pending = true;
        }
        if (this.pending) map.setPrepared(false);
    }
}
