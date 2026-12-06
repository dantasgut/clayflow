import type { WgslResource } from '../../../scene/shaders/WgslResource';
import type { BindingSource, BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { Frame, TextureViewSpec } from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../../scene/flows/Flow';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { slot, type PoolSlot, type SingletonSlot, type SlotMap } from '../../../scene/flows/slots';
import type { World } from '../../../scene/world/World';
import { Camera } from '../Camera';
import { Sky, SKY_AERIAL_SIZE } from './Sky';
import { skyAerialKernel, skyAerialKernelClear, skyOutputs } from './shaders';

/** Slots do estágio da perspectiva aérea. */
export interface SkyAerialSlots extends SlotMap {
    /** O céu da cena. */
    readonly sky: SingletonSlot<false>;
    /** A câmera ativa (a tabela é dela). */
    readonly camera: SingletonSlot<true>;
    /** As matrizes das câmeras (o slot da ativa). */
    readonly cameras: PoolSlot<true>;
}

type Ctx = TransitionContext<SkyAerialSlots>;

const AERIAL: PipelineDescriptor = {
    id: 'sky_aerial',
    role: 'compute',
    shader: skyAerialKernel,
    entryPoints: ['sky_aerial_main'],
};
/** A tabela sem nada além da atmosfera que tape o sol: sem a visibilidade e sem o déficit do fundo. */
const AERIAL_CLEAR: PipelineDescriptor = {
    id: 'sky_aerial_clear',
    role: 'compute',
    shader: skyAerialKernelClear,
    entryPoints: ['sky_aerial_main'],
};

/** Ids das tabelas escritas, na ordem das saídas. */
const TABLES = ['aerial', 'aerialTransmittance', 'aerialShadow', 'aerialShadowFar'] as const;
/** As invocações do kernel: um grupo de `SKY_AERIAL_SIZE[2]` (as fatias) por coluna. */
const AERIAL_INVOCATIONS = SKY_AERIAL_SIZE[0] * SKY_AERIAL_SIZE[1] * SKY_AERIAL_SIZE[2];

/**
 * SkyAerialFlow — a perspectiva aérea da câmera ativa (spec 041, R10; fase `shadow`, depois da luz das nuvens e da névoa
 * e antes do desenho): a tabela 32³ da luz espalhada e da transmitância da câmera até cada fatia,
 * com a luz simples sombreada pelo que tapa o sol no ar (`light_transmission`: a sombra das nuvens pelo mapa visto do sol
 * do quadro, escrito pela `CloudLightFlow` — os raios crepusculares), e o déficit dessa sombra no fundo, por coluna. Com a
 * tabela escrita, a atmosfera entra na geometria (`scene_fog`) e o déficit no fundo (`scene_background`). As fatias que os
 * meios perto da câmera integram no quadro (`scene_near_medium_depth`: os froxels, que decidem antes nesta fase) saem sem
 * a sombra: quem lê a tabela soma só a diferença dela além deles (T074). Sem câmera, nada.
 */
export class SkyAerialFlow extends Flow<SkyAerialSlots, 'idle'> {
    readonly type = 'SkyAerialFlow';
    readonly slots: SkyAerialSlots = {
        sky: slot.singleton(Sky.schema, { access: 'write', descriptors: TABLES }),
        camera: slot.singleton(Camera.schema, { optional: true }),
        cameras: slot.pool(Camera.matricesSchema.name, { optional: true }),
    };
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly world: World;
    /** Tabelas ligadas às saídas (outras = religa). */
    private bound: readonly (TextureViewSpec | undefined)[] = [];
    /** As variantes do kernel preparadas. */
    private readonly prepared = new Set<string>();
    /** Há câmera e as tabelas: a perspectiva aérea é gravada neste quadro. */
    private active = false;
    /** As tabelas alocadas e ligadas às saídas. */
    private tablesBound = false;
    /** As tabelas esperam ligação: o céu alocado ou enviado, os slots mudados. */
    private tablesDirty = true;
    /** O cancelamento da escuta do céu. */
    private readonly offSky: () => void;

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        this.world = ctx.world;
        // O céu alocado ou enviado (antes do preparo do quadro): as tabelas podem ser outras.
        this.offSky = ctx.events.on('resourceReady', (e) => {
            if (e.payload.resource instanceof Sky) this.tablesDirty = true;
        });
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.tablesDirty = true;
            },
        };
        this.transitions = {
            '*': {
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: as tabelas só com um evento; o resto é ver se há câmera e a variante.
                        if (this.tablesDirty) this.bindTables(c);
                        this.active = this.tablesBound && c.bound.slots.camera !== undefined;
                        if (this.active) this.prepareVariant(c);
                    },
                },
                slotsResolved: changed,
                slotChanged: changed,
                slotLost: changed,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: 'ignore',
            },
        };
    }

    /** Solta a escuta do céu. */
    override dispose(): void {
        this.offSky();
        super.dispose();
    }

    /** A tabela da câmera ativa, a cada quadro. */
    dispatch(frame: Frame, bound: BoundFlow<SkyAerialSlots>): void {
        const sky = bound.slots.sky.resource as Sky;
        const p = bound.pipelines.get(sky.shadowed ? AERIAL.id : AERIAL_CLEAR.id);
        if (!this.active || p?.role !== 'compute' || !p.ready) {
            if (!this.active) sky.setAerial(false);
            return;
        }
        frame.compute('SkyAerialFlow.sky_aerial', (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(AERIAL_INVOCATIONS, SKY_AERIAL_SIZE[2]);
        });
        // A tabela escrita: a atmosfera entra na geometria (`scene_fog`) e o déficit da sombra no fundo.
        sky.setAerial(true);
    }

    /** As tabelas alocadas e ligadas às saídas do kernel (quando um evento as marca; com câmera). */
    private bindTables(c: Ctx): void {
        // Sem câmera, nada a alocar: fica por fazer até ela existir (a câmera ativa é do uniform dela, `active_camera`).
        if (c.bound.slots.camera === undefined) return;
        const sky = c.bound.slots.sky.resource as Sky;
        for (const t of TABLES) this.resources.ensureAllocated(sky, t);
        const views = TABLES.map((t) => c.bound.slots.sky.textureViewOf(t));
        this.tablesBound = false;
        if (views.some((v) => v === undefined)) return;
        this.tablesDirty = false;
        if (views.some((v, k) => v !== this.bound[k])) {
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [skyOutputs.aerial, views[0]!],
                    [skyOutputs.aerialTransmittance, views[1]!],
                    [skyOutputs.aerialShadow, views[2]!],
                    [skyOutputs.aerialShadowFar, views[3]!],
                ]),
            );
            this.bound = views;
        }
        this.tablesBound = true;
    }

    /** A variante pela sombra no ar (a camada de nuvens a liga): preparada quando é pedida a primeira vez. */
    private prepareVariant(c: Ctx): void {
        const sky = c.bound.slots.sky.resource as Sky;
        const variant = sky.shadowed ? AERIAL : AERIAL_CLEAR;
        if (this.prepared.has(variant.id)) return;
        this.prepared.add(variant.id);
        c.prepare(variant);
    }
}
