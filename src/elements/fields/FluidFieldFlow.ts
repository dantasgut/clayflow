import { MPMFluidSchema } from '../../elements/physics/bodies/schemas/MPMFluidSchema';
import { particleLifePoolKey } from '../particles/ParticleLife';
import { PBFSchema } from '../../elements/physics/bodies/schemas/PBFSchema';
import { SPHSchema } from '../../elements/physics/bodies/schemas/SPHSchema';
import { SurfaceCollider } from '../physics/colliders/SurfaceCollider';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import { LightViewAtlas } from '../scene/LightViewAtlas';
import type {
    BindingKey,
    BindingSource,
    BoundFlow,
    PreparedCompute,
    TransitionContext,
} from '../../scene/flows/FlowBinding';
import type {
    ComputePass,
    Frame,
    IndirectBufferSpec,
    StorageBufferSpec,
} from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { EntityId } from '../../scene/world/EntityId';
import type { World } from '../../scene/world/World';
import { Flow } from '../../scene/flows/Flow';
import { FlowWork, type WorkContext } from '../../scene/flows/FlowWork';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import {
    slot,
    type ChannelSlot,
    type EntitiesSlot,
    type PoolsSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../scene/flows/slots';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { NONE, WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { CountToArgs } from '../gpu/compute/CountToArgs';
import { wordBuffer } from '../gpu/compute/schemas';
import type { MechanicalMaterial } from '../physics/material/MechanicalMaterial';
import { PerStepUniforms } from '../gpu/compute/PerStepUniforms';
import { SpatialHashGrid } from '../gpu/compute/SpatialHashGrid';
import { MaterialFunction } from '../extension/MaterialFunction';
import { RayScene } from '../raytrace/RayScene';
import { RayWave } from '../raytrace/RayWave';
import { isFieldBody } from './fieldBody';
import { DensitySurface } from './DensitySurface';
import { ParticleRegion } from '../physics/ParticleRegion';
import { ShallowWater } from '../water/ShallowWater';
import { FieldBath } from './FieldBath';
import { DensityFieldFunction } from '../particles/sampling/DensityFieldFunction';
import { densityFieldPoint } from '../particles/shaders';
import { bindPoints } from '../../scene/shaders/bindPoints';
import { BLOCK_SIZE } from '../../scene/descriptors/blockPosition';
import { ParticleBody } from '../physics/bodies/ParticleBody';
import { FLUID_DROP_FIELD } from '../physics/bodies/FluidBody';
import { ParticlePhysics } from '../physics/ParticlePhysics';
import { SET_COUNT_DISPATCH_OFFSET } from '../../scene/graph/SetCountSchema';
import { Time } from '../../scene/time/Time';
import { Light } from '../scene/Light';
import {
    FluidField,
    fieldAtlasOffset,
    fieldDataLayout,
    fieldFilmOffset,
    fieldMediaOffset,
} from './FluidField';
import { GravityField } from '../physics/forcefields/GravityField';
import { COLLIDER_POOL_KEYS, CollisionScene } from '../physics/collision/CollisionScene';
import { LCPSchema } from '../physics/bodies/schemas/LCPSchema';
import { SurfacePhysics } from '../physics/wetting/SurfacePhysics';
import { Atmosphere } from '../physics/wetting/Atmosphere';
import { filmSurfaceTerms, type WettingLiquid } from '../physics/wetting/wetting';
import {
    FIELD,
    FIELD_BRICK,
    FIELD_BRICK_VOXELS,
    FIELD_FILM_CELLS,
    FIELD_FILM_DRIPS,
    FIELD_FILM_SLICE_WORDS,
    FIELD_FILM_SUBDIV,
    FIELD_FILM_LIQUIDS,
    FIELD_FILM_SURFACES,
    FIELD_LIGHT_MAPS,
    FIELD_LIGHT_RES,
    FIELD_MAX_BODIES,
    FIELD_PARTICLES_PER_BRICK,
    FieldFunctionSchema,
    FieldGatherSchema,
    fieldContactShape,
} from './schemas';
import {
    fieldApron,
    fieldBodyClosures,
    fieldLightMap,
    fieldMesh,
    fieldAbsorbPrepare,
    fieldFilmAbsorb,
    fieldFilmDeposit,
    fieldFilmDrip,
    fieldFilmStep,
    fieldDensity,
    fieldBathFill,
    fieldBathMark,
    fieldBathPoint,
    fieldFunctionFill,
    fieldFunctionMark,
    fieldGather,
    fieldRevive,
    fieldSort,
    fieldKernels,
    fieldLinks,
    fieldMark,
    fieldRedistance,
    fieldResources as R,
    fieldChannelSlots,
} from './shaders';

/** Slots do estágio do campo. */
export interface FluidFieldSlots extends SlotMap {
    /** O campo da cena (inserido pelos estágios padrão). */
    readonly field: SingletonSlot<false>;
    /** O atlas das vistas da luz da cena: o mapa da luz pela água é uma vista de meio dele (spec 042, R17). */
    readonly lightViewAtlas: SingletonSlot<true>;
    /** As superfícies de nível de campos de densidade (spec 047, T104): a função do campo e a caixa. */
    readonly levelSets: EntitiesSlot;
    readonly bath: SingletonSlot<true>;
    /** Os corpos de partículas (os de superfície de fluido, `isFieldBody`, entram no campo). */
    readonly bodies: EntitiesSlot;
    /** A estrutura de raios: a composição das funções `material` dos acertos, onde a do corpo tem o seu índice. */
    readonly rays: SingletonSlot<true>;
    /** A física das partículas (o espaçamento). */
    readonly particlePhysics: SingletonSlot<true>;
    /** O tempo da cena: o nível da superfície só se ajusta nos quadros em que a simulação avança. */
    readonly time: SingletonSlot<true>;
    /** A gravidade: o escoamento da película de água nos sólidos (spec 034; sem ela, −9,81 em y). */
    readonly gravity: SingletonSlot<true>;
    /** Pools de colliders e de corpos rígidos: a superfície dos sólidos, por onde a película escorre (spec 034). */
    readonly colliderPools: PoolsSlot;
    /** Entidades com collider. */
    readonly collision: SingletonSlot<false>;
    /** A física da superfície dos sólidos (spec 034): rugosidade, histerese, poros, temperatura. */
    readonly surfaces: EntitiesSlot;
    /** O nível da superfície e o volume entre quadros (T060f; constituição VII): canal temporal do campo. */
    readonly fieldState: ChannelSlot<false>;
    /** A película de água nos sólidos entre quadros (T060f; constituição VII): canal temporal do campo. */
    readonly fieldFilm: ChannelSlot<false>;
    /** O ar da cena: a evaporação da película (sem ele, `Atmosphere.defaults`). */
    readonly atmosphere: SingletonSlot<true>;
    /** O espaço de trabalho da junção e da reconstrução: temporários, grade, regiões, a onda (spec 039). */
    readonly work: WorkSlot<FieldWork>;
}

/** Resource de trabalho do `FluidFieldFlow` (spec 039). */
class FieldWork extends FlowWork {
    static readonly schema = new StructSchema('FieldWork', {});
}

/** Capacidades dos temporários (partículas por dobra; blocos pela capacidade do campo). */
interface ScratchSize {
    readonly particles: number;
    readonly bricks: number;
}

/** Invocações por grupo da marcação dos blocos (as do alocador de páginas comum, `page_alloc.wgsl`). */
const MARK_GROUP = 256;

/**
 * O líquido da película sem a física de superfície no `ParticlePhysics` (`surfaceTension`): a água (0,072 N/m, 30°) —
 * a película é a água que as partículas deixam.
 */
const WATER_FILM = { surfaceTension: 0.072, contactAngle: 30 };

/** Água que os poros guardam no máximo (m): o alcance do ponto fixo da película (`FIELD_FILM_UNIT`). */
const FILM_MAX_CAPACITY = 0.04;
/** A espessura de ruptura em f32 (m): sem gravidade ela não tem limite (`filmBreakThickness` +∞) — a película inteira. */
const FILM_BREAK_MAX = 1;

type Ctx = TransitionContext<FluidFieldSlots>;

/**
 * O estado do estágio: sem leitura em voo (`idle`) ou à espera da contagem dos blocos pedida de volta (`reading`).
 */
type MeasureState = 'idle' | 'reading';

/**
 * A capacidade de blocos pela contagem medida: cresce quando a maior contagem lida, com esta folga, passa da
 * capacidade, e vai então a `FIELD_BRICK_GROWTH` vezes a contagem — a leitura chega dois ou três quadros depois, e
 * cada crescimento realoca os buffers do campo (poucos crescimentos, com folga para a água que ainda entra).
 */
const FIELD_BRICK_HEADROOM = 1.25;
const FIELD_BRICK_GROWTH = 1.5;

/**
 * Os blocos que o campo pede: os das partículas de `particles` (os corpos com as partículas todas vivas: a capacidade
 * é as partículas divididas por `FIELD_PARTICLES_PER_BRICK`), os de `boxes` (as caixas das superfícies de nível e a
 * da água de fora) e, com a região de partículas no campo, os que a GPU contou (`measured`, a maior contagem lida de
 * volta; 0 sem a região) com a folga, quando ela passa do que há (`current`).
 */
function brickCapacity(
    particles: number,
    boxes: number,
    measured: number,
    current: number,
): number {
    const start = Math.max(64, Math.ceil(particles / FIELD_PARTICLES_PER_BRICK)) + boxes;
    return Math.max(
        start,
        measured * FIELD_BRICK_HEADROOM > current ? Math.ceil(measured * FIELD_BRICK_GROWTH) : 0,
    );
}

/** O acerto sintético de cada corpo na onda e a cópia do fechamento avaliado (spec 039). */
const BODY_RECORD: PipelineDescriptor = {
    id: 'field_body_record',
    role: 'compute',
    shader: fieldBodyClosures,
    entryPoints: ['field_body_record_main'],
};
const BODY_CLOSURE: PipelineDescriptor = {
    id: 'field_body_closure',
    role: 'compute',
    shader: fieldBodyClosures,
    entryPoints: ['field_body_closure_main'],
};

/** O mapa da luz pela água (spec 039 refeita): uma marcha por texel de cada luz direcional com mapa. */
/** Os descritores do campo alocados só quando há fluido na cena (`FluidField`, `allocation: 'onDemand'`). */
const FIELD_ON_DEMAND = ['data', 'mesh', 'film'] as const;

const LIGHT_MAP: PipelineDescriptor = {
    id: 'field_light_map',
    role: 'compute',
    shader: fieldLightMap,
    entryPoints: ['field_light_map_main'],
};

/** Corpo de água acompanhado: a aparência pela função `material` (o grafo). */
const BATH_MARK = 'field_bath_mark';
const BATH_BOUNDS = 'field_bath_bounds';
const BATH_FILL = 'field_bath_fill';

/** Prepara os três programas da água de fora, com a função `level` no ponto `field_bath`. */
function prepareBath(ctx: Ctx, level: WgslModule): void {
    const point = new Map([[fieldBathPoint, level]]);
    const kernels = [
        [BATH_MARK, fieldBathMark, 'field_bath_mark_main'],
        [BATH_BOUNDS, fieldBathMark, 'field_bath_bounds_main'],
        [BATH_FILL, fieldBathFill, 'field_bath_fill_main'],
    ] as const;
    for (const [id, host, entry] of kernels)
        ctx.prepare({ id, role: 'compute', shader: bindPoints(host, point), entryPoints: [entry] });
}

function releaseBath(ctx: Ctx): void {
    for (const id of [BATH_MARK, BATH_BOUNDS, BATH_FILL]) ctx.release(id);
}

interface FieldBody {
    readonly entity: EntityId;
    readonly body: ParticleBody;
    readonly fn: MaterialFunction | undefined;
    readonly poolKey: string;
}

/**
 * A superfície de nível de um campo de densidade acompanhada (spec 047, T104): a caixa em blocos do campo, a origem da
 * função no referencial do campo e os dois programas dela (a marcação dos blocos e a densidade nos voxels).
 */
interface FieldFunction {
    readonly entity: EntityId;
    readonly surface: DensitySurface;
    readonly field: DensityFieldFunction;
    readonly fn: MaterialFunction | undefined;
    readonly lo: readonly [number, number, number];
    readonly dims: readonly [number, number, number];
    readonly origin: readonly [number, number, number];
    readonly mark: string;
    readonly fill: string;
}

/** Buffers de trabalho (por capacidade de partículas e de blocos). */
interface Work {
    readonly particles: number;
    readonly bricks: number;
    readonly items: StorageBufferSpec;
    readonly sorted: StorageBufferSpec;
    /** O contato de cada partícula na junção e na ordem da grade (spec 034). */
    readonly contacts: StorageBufferSpec;
    readonly sortedContacts: StorageBufferSpec;
    /** A velocidade de cada partícula na junção (T066d). */
    readonly velocities: StorageBufferSpec;
    readonly kernel: StorageBufferSpec;
    readonly links: StorageBufferSpec;
    readonly density: StorageBufferSpec;
    readonly phi0: StorageBufferSpec;
    readonly phiA: StorageBufferSpec;
    /** A pressão da película por célula e as retiradas e os pingos do quadro (T066d). */
    readonly filmPressure: StorageBufferSpec;
    readonly drips: StorageBufferSpec;
}

const kernel = (id: string, shader: WgslModule, entry: string): PipelineDescriptor => ({
    id: `field_${id}`,
    role: 'compute',
    shader,
    entryPoints: [entry],
});

/**
 * Os kernels da construção do campo, preparados pela C2 (spec 031): as fontes privadas por `ctx.bind` — por pipeline
 * só onde o mesmo recurso (`field_src`, `field_dst`) lê ou grava um temporário diferente em cada etapa.
 */
const SORT = kernel('sort', fieldSort, 'field_sort_main');
const KERNELS = kernel('kernels', fieldKernels, 'field_kernels_main');
const CLEAR = kernel('clear', fieldMark, 'field_clear_main');
const MARK = kernel('mark', fieldMark, 'field_mark_main');
/**
 * A película de água nos sólidos (spec 034): a pressão e o passo por célula (absorção, evaporação, escoamento,
 * espalhamento, a água pendente), a gota que desliza passada a ela, o pingo e a deposição.
 */
const FILM_PRESSURE = kernel('film_pressure', fieldFilmStep, 'field_film_pressure_main');
const FILM_STEP = kernel('film_step', fieldFilmStep, 'field_film_step_main');
const ABSORB_PREPARE = kernel('absorb_prepare', fieldAbsorbPrepare, 'field_absorb_prepare_main');
const FILM_ABSORB = kernel('film_absorb', fieldFilmAbsorb, 'field_film_absorb_main');
/** O pingo em dois passes: o balde de cada pedido fica com o de menor chave, e só ele grava (`field_film_drip.wgsl`). */
const FILM_DRIP_CLAIM = kernel('film_drip_claim', fieldFilmDrip, 'field_film_drip_claim_main');
const FILM_DRIP = kernel('film_drip', fieldFilmDrip, 'field_film_drip_main');
const FILM_DEPOSIT = kernel('film_deposit', fieldFilmDeposit, 'field_film_deposit_main');
const LINKS = kernel('links', fieldLinks, 'field_links_main');
const DENSITY = kernel('density', fieldDensity, 'field_density_main');
/** Filtro separável da densidade: B (ponto fixo) → A → P → A. */
const SMOOTH = [
    kernel('smooth_x', fieldRedistance, 'field_smooth_x_main'),
    kernel('smooth_y', fieldRedistance, 'field_smooth_y_main'),
    kernel('smooth_z', fieldRedistance, 'field_smooth_z_main'),
] as const;
/** Filtrada (A) → φ inicial (P). */
const INIT = kernel('init', fieldRedistance, 'field_init_main');
/** φ inicial (P) → interface e sinais (A) e a primeira distância (B). */
const CLASSIFY = kernel('classify', fieldRedistance, 'field_classify_main');
/** Iterações da eikonal B → P e P → B. */
const FORWARD = kernel('eikonal_bp', fieldRedistance, 'field_eikonal_main');
const BACKWARD = kernel('eikonal_pb', fieldRedistance, 'field_eikonal_main');
const APRON = kernel('apron', fieldApron, 'field_apron_main');
/** A malha da superfície (spec 039 refeita): a extração por bloco e os argumentos do desenho. */
const MESH = kernel('mesh', fieldMesh, 'field_mesh_main');
const MESH_ARGS = kernel('mesh_args', fieldMesh, 'field_mesh_args_main');
const BUILD = [
    SORT,
    KERNELS,
    CLEAR,
    MARK,
    FILM_PRESSURE,
    FILM_STEP,
    ABSORB_PREPARE,
    FILM_ABSORB,
    FILM_DRIP_CLAIM,
    FILM_DRIP,
    FILM_DEPOSIT,
    LINKS,
    DENSITY,
    ...SMOOTH,
    INIT,
    CLASSIFY,
    FORWARD,
    BACKWARD,
    APRON,
    MESH,
    MESH_ARGS,
];

/** A junção de um pool de corpos de água (um pipeline por pool: as partículas dele). */
const gatherKernel = (poolKey: string): PipelineDescriptor =>
    kernel(`gather:${poolKey}`, fieldGather, 'field_gather_main');

/** O pingo da película no pool de um corpo de água (um pipeline por pool, T066d). */
const reviveKernel = (poolKey: string): PipelineDescriptor =>
    kernel(`revive:${poolKey}`, fieldRevive, 'field_revive_main');

/** Espaçamento padrão das partículas quando a cena não tem `ParticlePhysics`. */
const DEFAULT_SPACING = 0.05;

/**
 * FluidFieldFlow — o campo dos fluidos na GPU a cada quadro (spec 033, R11), depois da física e antes da estrutura de
 * raios. As partículas dos corpos de fluido (`isFieldBody`) vão a um array compacto; a grade hash dá os vizinhos; os
 * núcleos anisotrópicos (Yu & Turk) saem da covariância; os blocos de 8³ cobertos pelos núcleos entram na tabela do
 * `FluidField` (contagem só na GPU); a densidade nos voxels, o φ inicial, as iterações do redistanciamento e os voxels
 * com a borda — os quatro por despacho indireto, um grupo por bloco. Nenhuma leitura de volta. Sem água, nada. Por
 * corpo (até `FIELD_MAX_BODIES`; a palavra dos blocos é o índice + 1), a tabela `bodies` do uniform do campo: o índice
 * da função `material` dele na composição dos acertos dos raios (`RayScene.materialFunctions`) e o slot dos parâmetros
 * dela — quem traça avalia o fechamento da água no acerto (`ray_volume_surface`).
 */
export class FluidFieldFlow extends Flow<FluidFieldSlots, MeasureState> {
    readonly type = 'FluidFieldFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.pool(SurfaceCollider.cellSchema.name),
        use.descriptor(FluidField.schema, 'counts', { access: 'readWrite' }),
        // A água de fora em volta da região das partículas (spec 050, T076): as paredes da região e a água por altura
        // (as águas rasas) deste quadro. O chão que um grafo que consulta a cena grava (o trecho de rio) vem depois da
        // estrutura de raios, que vem depois do campo: desse o campo lê o do quadro anterior.
        use.descriptor(ParticleRegion.schema, 'walls', { after: ['WaterCouplingFlow'] }),
        ...(['state', 'ground'] as const).map((id) =>
            use.descriptor(ShallowWater.schema, id, { after: ['ShallowWaterFlow', 'GraphFlow'] }),
        ),
        // Os pingos que voltam ao corpo: o campo escreve nas partículas depois do solver delas.,
        use.pool(SPHSchema.name, {
            access: 'readWrite',
            after: ['SPHFlow', 'ParticleContactFlow', 'FluidSourceFlow'],
        }),
        use.pool(PBFSchema.name, {
            access: 'readWrite',
            after: ['PBFFlow', 'ParticleContactFlow', 'FluidSourceFlow', 'WaterCouplingFlow'],
        }),
        use.pool(MPMFluidSchema.name, {
            access: 'readWrite',
            after: ['MPMFlow', 'ParticleContactFlow', 'FluidSourceFlow'],
        }),
    ];
    readonly slots: FluidFieldSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<MeasureState, Ctx>;

    private readonly work: WorkContext;
    private readonly resources: ResourceDirectory;
    private readonly world: World;
    private readonly bodies = new Map<EntityId, FieldBody>();
    private readonly draws: PerStepUniforms;
    private readonly grid: SpatialHashGrid;
    private readonly args: CountToArgs;
    /** Os sólidos, para a película (spec 034): a superfície por onde ela escorre e a física de cada um. */
    /** A onda dos acertos do material de cada corpo (spec 039): o meio que a absorção dos trechos lê. */
    private readonly wave: RayWave;
    private waveRevision = -1;
    private closuresPrepared = false;
    private order: FieldBody[] = [];
    /** A água de fora (spec 050, T076): os blocos da caixa de marcação (0 sem ela) e a função dos programas. */
    private bathBricks = 0;
    private bathPrepared: WgslModule | undefined;
    /**
     * O corpo das partículas da região (o da água de fora): a reserva inteira dele não entra na capacidade de blocos —
     * a maior parte está morta —, que segue os blocos que a GPU contou (`measuredBricks`, a maior contagem lida de
     * volta; 0 sem a região).
     */
    private bathBody: ParticleBody | undefined;
    private measuredBricks = 0;
    /** As superfícies de nível do campo, na ordem dos corpos delas (depois dos de fluido). */
    private functions: FieldFunction[] = [];
    private readonly functionDraws: PerStepUniforms;
    private functionsWritten = '';
    /** Os programas das superfícies de nível preparados (a marcação e a densidade de cada função). */
    private readonly functionKernels = new Set<string>();
    /** O aviso de líquidos demais no campo já foi dado (C20). */
    private liquidsWarned = false;
    /** Conteúdo escrito nas regiões da junção e no uniform do campo (escritos quando mudam, não por quadro). */
    private drawsWritten = '';
    private paramsWritten = '';
    private scratchSize: ScratchSize | undefined;
    /** As fontes privadas ligadas (pela identidade de cada uma): religadas quando alguma muda. */
    private boundKey = '';
    private buildPrepared = false;
    /** Os pools com o pipeline da junção preparado. */
    private readonly gatherPools = new Set<string>();
    /** A simulação avançou no quadro: a película de água escoa e recebe a deposição (spec 034). */
    private filmAdvances = false;
    /**
     * As capacidades, as tabelas, os parâmetros e as ligações esperam ser refeitos: só um evento os marca (os corpos e
     * os slots, um pool ou um recurso realocado, a física, a gravidade, o ar ou a física de uma superfície enviados, um
     * recurso que entra ou sai) — e o que o motor não avisa, visto por comparação (a revisão dos materiais da estrutura
     * de raios, os colliders refeitos). Uma preparação que mudou alguma coisa (um buffer que cresceu é realocado pela C2
     * depois dela) roda de novo no quadro seguinte, até não mudar nada.
     */
    private fieldDirty = true;
    private seenRevision = -1;
    /** A revisão das luzes das vistas de meio do atlas já vista (`LightViewAtlas.mediumRevision`). */
    private seenLights = -1;
    /** A revisão da cena de colisão já vista. */
    private seenCollision = -1;
    /** Os cancelamentos das escutas do barramento. */
    private readonly offs: readonly (() => void)[];
    /**
     * O campo é refeito neste quadro: a simulação avançou ou mudou o que ele lê (os parâmetros, as capacidades, a grade).
     * Com as partículas paradas o campo refeito é o mesmo (o nível fica, `motion` 0): a GPU não o refaz em cada quadro
     * desenhado entre dois passos da física.
     */
    private rebuilds = true;
    private field: FluidField | undefined;
    private particles = 0;
    private active = false;
    private readonly ids = new WeakMap<object, number>();
    private nextId = 0;
    private overflowWarned = false;

    constructor(ctx: FlowContext) {
        super();
        const work = new FieldWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            field: slot.singleton(FluidField.schema),
            lightViewAtlas: slot.singleton(LightViewAtlas.schema, { optional: true }),
            bodies: slot.entities({ all: [ParticleBody] }),
            levelSets: slot.entities({ all: [DensitySurface, DensityFieldFunction] }),
            // A água de fora em volta da região das partículas (spec 050, T076).
            bath: slot.singleton(FieldBath.schema, { optional: true }),
            rays: slot.singleton(RayScene.schema, { optional: true }),
            particlePhysics: slot.singleton(ParticlePhysics.schema, { optional: true }),
            time: slot.singleton(Time.schema, { optional: true }),
            gravity: slot.singleton(GravityField.schema, { optional: true }),
            colliderPools: slot.pools([...COLLIDER_POOL_KEYS, LCPSchema.name], { access: 'read' }),
            collision: slot.singleton(CollisionScene.schema),
            surfaces: slot.entities({ all: [SurfacePhysics] }),
            atmosphere: slot.singleton(Atmosphere.schema, { optional: true }),
            ...fieldChannelSlots,
            work: slot.work(() => work),
        };
        // Os temporários da junção e da reconstrução.
        work.use({ descriptors: () => this.scratchDescriptors() });
        this.wave = new RayWave(this.work, 'field');
        this.resources = ctx.resources;
        this.world = ctx.world;
        const mark = (): void => {
            this.fieldDirty = true;
        };
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (
                    r instanceof ParticlePhysics
                    || r instanceof SurfacePhysics
                    || r instanceof Atmosphere
                    || r instanceof GravityField
                    || r instanceof MaterialFunction
                    || r instanceof DensityFieldFunction
                )
                    this.fieldDirty = true;
            }),
            ctx.events.on('resourcesChanged', mark),
            ctx.events.on('entitiesRecomposed', mark),
            ctx.events.on('resourceAllocated', mark),
            ctx.events.on('poolCreated', mark),
        ];
        this.draws = new PerStepUniforms(this.work, {
            id: 'field_gather',
            schema: FieldGatherSchema,
        });
        this.draws.reserve(1);
        this.functionDraws = new PerStepUniforms(this.work, {
            id: 'field_function',
            schema: FieldFunctionSchema,
        });
        this.functionDraws.reserve(1);
        this.grid = new SpatialHashGrid(this.work, {
            discriminator: 'field_grid',
            label: 'FluidFieldFlow.grid',
        });
        this.args = new CountToArgs(this.work, { discriminator: 'field_args' });
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.track(
                            c,
                            c.bound.slots.bodies.entries.map((e) => e.entityId),
                            [],
                        );
                        this.fieldDirty = true;
                    },
                },
                entitiesChanged: {
                    run: (e, c) => {
                        if (e.type !== 'entitiesChanged') return;
                        this.track(c, e.added, e.removed);
                        this.fieldDirty = true;
                    },
                },
                slotChanged: {
                    run: () => {
                        this.fieldDirty = true;
                    },
                },
                slotLost: 'ignore',
                // Um programa que ficou pronto (o de uma superfície de nível entra depois dos da construção): o campo é
                // refeito com ele.
                pipelinesCompiled: {
                    run: () => {
                        this.rebuilds = true;
                    },
                },
                bindGroupReplaced: 'ignore',
                poolReallocated: {
                    run: () => {
                        this.fieldDirty = true;
                    },
                },
                framePrepare: {
                    run: (_e, c) => {
                        this.prepare(c);
                    },
                },
            },
            // Com a região de partículas no campo, os blocos que a GPU contou no quadro enviado são lidos de volta (uma
            // leitura em voo por vez): a capacidade de blocos segue a maior contagem.
            idle: {
                frameRecorded: {
                    route: (_e, c) => {
                        const field = this.field;
                        if (!this.active || this.bathBody === undefined || field === undefined)
                            return 'idle';
                        c.read(field, 'counts');
                        return 'reading';
                    },
                },
                readDelivered: 'ignore',
            },
            reading: {
                frameRecorded: 'ignore',
                readDelivered: {
                    to: 'idle',
                    run: (e) => {
                        if (e.type === 'readDelivered' && e.descId === 'counts')
                            this.bricksMeasured(e.record);
                    },
                },
            },
        };
    }

    /**
     * Os blocos que a GPU contou num quadro (a contagem passa da capacidade quando falta bloco): uma contagem maior que
     * as lidas até aqui marca o estágio, e a capacidade é conferida no preparo seguinte (`brickCapacity`).
     */
    private bricksMeasured(record: Record<string, unknown> | undefined): void {
        const value = record?.count;
        const count =
            typeof value === 'number'
                ? value
                : ((value as ArrayLike<number> | undefined)?.[0] ?? 0);
        if (count <= this.measuredBricks) return;
        this.measuredBricks = count;
        const field = this.field;
        if (field !== undefined && count * FIELD_BRICK_HEADROOM > field.capacity.bricks)
            this.fieldDirty = true;
    }

    /** Grava a construção do campo e o material de cada corpo. */
    dispatch(frame: Frame, bound: BoundFlow<FluidFieldSlots>): void {
        const work = this.scratch;
        const field = this.field;
        const counts = field === undefined ? undefined : this.counts(field);
        if (!this.active || work === undefined || counts === undefined) return;
        // Enquanto algum kernel compila (em segundo plano), o campo fica para o quadro seguinte.
        if (this.rebuilds && this.buildReady(bound)) {
            this.rebuild(frame, bound, work, field!, counts);
            this.rebuilds = false;
        }
        this.dispatchClosures(frame, bound);
        this.dispatchLightMap(frame, bound);
    }

    /** Os kernels da construção (e a junção de cada corpo) compilados. */
    private buildReady(bound: BoundFlow<FluidFieldSlots>): boolean {
        const ready = (id: string): boolean => {
            const p = bound.pipelines.get(id);
            return p?.role === 'compute' && p.ready;
        };
        return (
            this.buildPrepared
            && BUILD.every((d) => ready(d.id))
            && this.order.every(
                (b) => ready(gatherKernel(b.poolKey).id) && ready(reviveKernel(b.poolKey).id),
            )
        );
    }

    /** A construção do campo pelas partículas: a junção, a grade, os núcleos, os blocos, a distância e a malha. */
    private rebuild(
        frame: Frame,
        bound: BoundFlow<FluidFieldSlots>,
        work: Work,
        field: FluidField,
        counts: IndirectBufferSpec,
    ): void {
        const W = WORKGROUP_SIZE.value;
        const at = (d: PipelineDescriptor): PreparedCompute => bound.compute(d.id);
        // As retiradas e os pingos do quadro (T066d) começam vazios: a junção os lista.
        frame.clear(work.drips);
        frame.compute('FluidFieldFlow.gather', (pass) => {
            this.order.forEach((b, i) => {
                const gather = at(gatherKernel(b.poolKey));
                pass.bind.setPipeline(gather.spec);
                gather.bindTo(pass.bind, { draw: [this.draws.offset(i)] });
                pass.dispatch.invocations(b.body.count, W);
            });
        });
        this.grid.record(frame);
        const table = field.capacity.table;
        frame.compute('FluidFieldFlow.kernels', (pass) => {
            this.run(pass, at(SORT), this.particles, W);
            this.run(pass, at(KERNELS), this.particles, W);
        });
        frame.compute('FluidFieldFlow.mark', (pass) => {
            this.run(pass, at(CLEAR), table + 1, W);
            // Grupos de 256: os do alocador de páginas comum (`page_alloc.wgsl`).
            this.run(pass, at(MARK), this.particles, MARK_GROUP);
            // Os blocos das superfícies de nível (spec 047, T104): os da caixa de cada uma em que a densidade chega ao
            // nível, depois dos das partículas.
            // O programa de uma função ainda por compilar fica de fora: a compilação pede o campo de novo
            // (`pipelinesCompiled`).
            this.functions.forEach((f, j) => {
                const mark = bound.pipelines.get(f.mark);
                if (mark?.role !== 'compute' || !mark.ready) return;
                pass.bind.setPipeline(mark.spec);
                mark.bindTo(pass.bind, { draw: [this.functionDraws.offset(j)] });
                pass.dispatch.invocations(f.dims[0] * f.dims[1] * f.dims[2], MARK_GROUP);
            });
            // A água de fora em volta da região das partículas (spec 050, T076): os blocos da faixa e os limites do
            // campo no plano.
            const bath = this.bathPass(bound, BATH_MARK);
            const bounds = this.bathPass(bound, BATH_BOUNDS);
            if (bath !== undefined && bounds !== undefined) {
                pass.bind.setPipeline(bath.spec);
                bath.bindTo(pass.bind);
                pass.dispatch.invocations(this.bathBricks, MARK_GROUP);
                pass.bind.setPipeline(bounds.spec);
                bounds.bindTo(pass.bind);
                pass.dispatch.invocations(1, 1);
            }
            this.run(pass, at(LINKS), work.bricks, W);
        });
        // O nível e o volume do quadro foram para a fatia do canal do estado (a limpeza): o seguinte a lê como a anterior.
        bound.slots.fieldState.written();
        // A película de água nos sólidos (spec 034): só nos quadros em que a simulação avança (parada, fica). O passo lê a
        // fatia anterior do canal e escreve a do quadro (zerada antes), a deposição também; a do quadro vai ao buffer das
        // consultas, que quem sombreia lê (T060f; constituição VII).
        const film = bound.slots.fieldFilm.buffer(0);
        const data = this.buffer(field, 'data');
        if (this.filmAdvances && film !== undefined && data !== undefined) {
            frame.clear(film);
            // Um passe por etapa: o perfilador mede cada uma.
            frame.compute('FluidFieldFlow.film.pressure', (pass) => {
                this.run(pass, at(FILM_PRESSURE), FIELD_FILM_CELLS, W);
            });
            frame.compute('FluidFieldFlow.film.step', (pass) => {
                this.run(pass, at(FILM_STEP), FIELD_FILM_CELLS, W);
            });
            // As gotas que deslizam, listadas pela junção, passadas à película (T066d).
            frame.compute('FluidFieldFlow.film.absorb', (pass) => {
                this.run(pass, at(ABSORB_PREPARE), FIELD_FILM_DRIPS.value, W);
                // Um grupo por gota (`field_film_absorb.wgsl`).
                this.run(pass, at(FILM_ABSORB), FIELD_FILM_DRIPS.value * W, W);
            });
            frame.compute('FluidFieldFlow.film.drip', (pass) => {
                this.run(pass, at(FILM_DRIP_CLAIM), FIELD_FILM_CELLS, W);
                this.run(pass, at(FILM_DRIP), FIELD_FILM_CELLS, W);
            });
            frame.compute('FluidFieldFlow.film.deposit', (pass) => {
                this.run(pass, at(FILM_DEPOSIT), this.particles, W);
                // Os pingos voltam ao pool do corpo de cada um, e as gotas passadas à película saem dele (T066d).
                this.order.forEach((b, i) => {
                    const revive = at(reviveKernel(b.poolKey));
                    pass.bind.setPipeline(revive.spec);
                    revive.bindTo(pass.bind, { draw: [this.draws.offset(i)] });
                    pass.dispatch.invocations(FIELD_FILM_DRIPS.value, W);
                });
            });
            frame.copy(
                film,
                data,
                FIELD_FILM_SLICE_WORDS * 4,
                0,
                fieldFilmOffset(field.capacity) * 4,
            );
            bound.slots.fieldFilm.written();
        }
        this.args.record(frame, { counts, index: 0, workgroupSize: 1 });
        // A densidade é somada em ponto fixo: o buffer (também o segundo do redistanciamento) começa zerado.
        frame.clear(work.density);
        frame.compute('FluidFieldFlow.density', (pass) => {
            this.run(pass, at(DENSITY), this.particles, W);
        });
        // A densidade do campo de cada superfície de nível nos voxels dos blocos dela (spec 047, T104).
        if (this.functions.length > 0)
            frame.compute('FluidFieldFlow.function', (pass) => {
                this.functions.forEach((f, j) => {
                    const fill = bound.pipelines.get(f.fill);
                    if (fill?.role !== 'compute' || !fill.ready) return;
                    pass.bind.setPipeline(fill.spec);
                    fill.bindTo(pass.bind, { draw: [this.functionDraws.offset(j)] });
                    pass.dispatch.workgroupsIndirect(counts, SET_COUNT_DISPATCH_OFFSET);
                });
            });
        // A densidade da água de fora nos voxels da faixa (spec 050, T076).
        const bathFill = this.bathPass(bound, BATH_FILL);
        if (bathFill !== undefined)
            frame.compute('FluidFieldFlow.bath', (pass) => {
                pass.bind.setPipeline(bathFill.spec);
                bathFill.bindTo(pass.bind);
                pass.dispatch.workgroupsIndirect(counts, SET_COUNT_DISPATCH_OFFSET);
            });
        const indirect = (label: string, kernels: readonly PipelineDescriptor[]): void => {
            frame.compute(label, (pass) => {
                for (const d of kernels) {
                    const k = at(d);
                    pass.bind.setPipeline(k.spec);
                    k.bindTo(pass.bind);
                    pass.dispatch.workgroupsIndirect(counts, SET_COUNT_DISPATCH_OFFSET);
                }
            });
        };
        indirect('FluidFieldFlow.smooth', SMOOTH);
        indirect('FluidFieldFlow.init', [INIT, CLASSIFY]);
        indirect(
            'FluidFieldFlow.redistance',
            Array.from({ length: FIELD.iterations }, (_, n) => (n % 2 === 0 ? FORWARD : BACKWARD)),
        );
        indirect('FluidFieldFlow.apron', [APRON]);
        // A malha da superfície: a contagem zerada, um grupo por bloco, os argumentos do desenho.
        const meshArgs = this.counts(field, 'meshArgs');
        if (meshArgs !== undefined) frame.clear(meshArgs, 16, 4);
        frame.compute('FluidFieldFlow.mesh', (pass) => {
            const mesh = at(MESH);
            pass.bind.setPipeline(mesh.spec);
            mesh.bindTo(pass.bind);
            pass.dispatch.workgroupsIndirect(counts, SET_COUNT_DISPATCH_OFFSET);
            this.run(pass, at(MESH_ARGS), 1, 1);
        });
    }

    /** O mapa da luz pela água (depois do meio dos corpos, que ele lê). */
    private dispatchLightMap(frame: Frame, bound: BoundFlow<FluidFieldSlots>): void {
        const map = bound.pipelines.get(LIGHT_MAP.id);
        if (map?.role !== 'compute' || !map.ready) return;
        frame.compute('FluidFieldFlow.lightMap', (pass) => {
            pass.bind.setPipeline(map.spec);
            map.bindTo(pass.bind);
            pass.dispatch.invocations(
                FIELD_LIGHT_MAPS * FIELD_LIGHT_RES * FIELD_LIGHT_RES,
                WORKGROUP_SIZE.value,
            );
        });
    }

    /**
     * O material de cada corpo na onda (spec 039): o acerto sintético de cada um, o material por classe e a cópia do
     * fechamento para `field_body_closures` (o meio que a absorção dos trechos dentro da água lê).
     */
    private dispatchClosures(frame: Frame, bound: BoundFlow<FluidFieldSlots>): void {
        const record = bound.pipelines.get(BODY_RECORD.id);
        const close = bound.pipelines.get(BODY_CLOSURE.id);
        if (
            record?.role !== 'compute'
            || !record.ready
            || close?.role !== 'compute'
            || !close.ready
            || !this.wave.ready(bound)
        )
            return;
        const W = WORKGROUP_SIZE.value;
        frame.compute('FluidFieldFlow.closures', (pass) => {
            this.wave.reset(pass, bound);
            pass.bind.setPipeline(record.spec);
            record.bindTo(pass.bind);
            pass.dispatch.invocations(FIELD_MAX_BODIES, W);
            this.wave.shade(pass, bound);
            pass.bind.setPipeline(close.spec);
            close.bindTo(pass.bind);
            pass.dispatch.invocations(FIELD_MAX_BODIES, W);
        });
    }

    /**
     * A onda do material dos corpos (um raio por corpo da tabela) e os kernels de material por classe da revisão das
     * funções `material` da estrutura de raios; os kernels dos corpos na primeira vez.
     */
    private syncClosures(ctx: Ctx): void {
        const scene = ctx.bound.slots.rays?.resource as RayScene | undefined;
        const revision = scene?.materialRevision ?? 0;
        if (this.closuresPrepared && this.waveRevision === revision) return;
        this.waveRevision = revision;
        const w = this.wave.ensure(FIELD_MAX_BODIES, scene?.materialFunctions ?? [], revision);
        if (w.bindings !== undefined) ctx.bind(w.bindings);
        for (const id of w.released) ctx.release(id);
        for (const p of w.pipelines) ctx.prepare(p);
        if (!this.closuresPrepared) {
            ctx.prepare(BODY_RECORD);
            ctx.prepare(BODY_CLOSURE);
            this.resources.ensurePool(Light.frameSchema, true);
            ctx.prepare(LIGHT_MAP);
            this.closuresPrepared = true;
        }
    }

    /** Libera a grade e os argumentos (os kernels são da C2). */
    override dispose(): void {
        for (const off of this.offs) off();
        this.grid.destroy();
        this.args.destroy();
    }

    /** Os temporários no Resource de trabalho, pelas capacidades atuais (spec 039). */
    private scratchDescriptors(): readonly GPUDescriptor[] {
        const n = this.scratchSize;
        if (n === undefined) return [];
        const voxels = n.bricks * FIELD_BRICK_VOXELS * 4;
        return [
            wordBuffer('field_items', n.particles * 16),
            wordBuffer('field_sorted', n.particles * 16),
            wordBuffer('field_contacts', n.particles * 16),
            wordBuffer('field_sorted_contacts', n.particles * 16),
            wordBuffer('field_velocities', n.particles * 16),
            wordBuffer('field_kernel', n.particles * 48),
            wordBuffer('field_links', n.bricks * 28 * 4),
            wordBuffer('field_density', voxels),
            wordBuffer('field_phi0', voxels),
            wordBuffer('field_phi_a', voxels),
            // A pressão da película por célula do quadro anterior e as listas do quadro (`field_drops.wgsl`, T066d): as
            // retiradas, os pingos e as gotas passadas à película.
            wordBuffer('field_film_pressure', FIELD_FILM_CELLS * 4),
            wordBuffer('field_drips', (1 + 12 * FIELD_FILM_DRIPS.value) * 4),
        ];
    }

    /** Os temporários que a C2 alocou (ou `undefined` antes do primeiro dimensionamento). */
    private get scratch(): Work | undefined {
        const n = this.scratchSize;
        if (n === undefined) return undefined;
        const of = (name: string): StorageBufferSpec =>
            this.resources.bufferOf(this.work.work, `field_${name}`) as StorageBufferSpec;
        return {
            ...n,
            items: of('items'),
            sorted: of('sorted'),
            contacts: of('contacts'),
            sortedContacts: of('sorted_contacts'),
            velocities: of('velocities'),
            kernel: of('kernel'),
            links: of('links'),
            density: of('density'),
            phi0: of('phi0'),
            phiA: of('phi_a'),
            filmPressure: of('film_pressure'),
            drips: of('drips'),
        };
    }

    private run(pass: ComputePass, kernel: PreparedCompute, count: number, size: number): void {
        if (count <= 0) return;
        pass.bind.setPipeline(kernel.spec);
        kernel.bindTo(pass.bind);
        pass.dispatch.invocations(count, size);
    }

    /** Corpos que entraram e saíram. */
    private track(ctx: Ctx, added: readonly EntityId[], removed: readonly EntityId[]): void {
        for (const id of removed) this.bodies.delete(id);
        const entries = ctx.bound.slots.bodies;
        for (const id of added) {
            const entry = entries.entry(id);
            if (entry === undefined || !isFieldBody(entry.resources)) continue;
            const body = entry.get(ParticleBody);
            const fn = entry.resources.find(
                (r): r is MaterialFunction => r instanceof MaterialFunction,
            );
            const poolKey = this.resources.poolKeyForResource(body);
            if (poolKey === undefined) continue;
            this.bodies.set(id, { entity: id, body, fn, poolKey });
        }
    }

    /** O registro da contagem dos blocos (descritor indireto do campo). */
    private counts(field: FluidField, id = 'counts'): IndirectBufferSpec | undefined {
        const buffer = this.resources.bufferOf(field, id);
        return buffer?.subkind === 'indirect' ? buffer : undefined;
    }

    private buffer(field: FluidField, id: string): StorageBufferSpec | undefined {
        const buffer = this.resources.bufferOf(field, id);
        return buffer?.subkind === 'storage' ? buffer : undefined;
    }

    /**
     * Antes da gravação, por quadro: se a simulação avançou (o campo é refeito) e os fechamentos dos corpos. O resto —
     * as capacidades, as tabelas, os parâmetros e as ligações — só quando um evento marca (`syncField`).
     */
    private prepare(ctx: Ctx): void {
        const field = ctx.bound.slots.field.resource as FluidField;
        this.field = field;
        const revision =
            (ctx.bound.slots.rays?.resource as RayScene | undefined)?.materialRevision ?? 0;
        if (revision !== this.seenRevision) this.fieldDirty = true;
        this.seenRevision = revision;
        const lit =
            (ctx.bound.slots.lightViewAtlas?.resource as LightViewAtlas | undefined)?.mediumRevision
            ?? -1;
        if (lit !== this.seenLights) this.fieldDirty = true;
        this.seenLights = lit;
        // Os colliders mudaram (a revisão da cena de colisão): a tabela da película segue a ordem das superfícies deles.
        const collision = (ctx.bound.slots.collision.resource as CollisionScene).revision;
        if (collision !== this.seenCollision) this.fieldDirty = true;
        this.seenCollision = collision;
        this.syncField(ctx, field);
        if (!this.active) return;
        this.filmAdvances = this.advanced(ctx);
        this.rebuilds ||= this.filmAdvances;
        this.syncClosures(ctx);
    }

    /** Quando um evento marca: capacidades, buffers, grade, regiões, parâmetros e kernels. */
    private syncField(ctx: Ctx, field: FluidField): void {
        if (!this.fieldDirty) return;
        this.fieldDirty = false;
        const live = [...this.bodies.values()].filter((b) => b.body.count > 0);
        if (live.length > FIELD_MAX_BODIES && !this.overflowWarned) {
            this.overflowWarned = true;
            console.error(
                `[FluidFieldFlow] ${live.length} corpos de fluido; o campo tem ${FIELD_MAX_BODIES}: os demais ficam de fora`,
            );
        }
        this.order = live.slice(0, FIELD_MAX_BODIES);
        this.particles = this.order.reduce((n, b) => n + b.body.count, 0);
        const physics = ctx.bound.slots.particlePhysics?.resource as ParticlePhysics | undefined;
        const spacing = physics?.data.particleSpacing ?? DEFAULT_SPACING;
        this.functions = this.levelSets(ctx, physics, spacing);
        this.active = this.particles > 0 || this.functions.length > 0;
        field.setVolume(this.active);
        if (!this.active) return;
        this.syncBath(ctx, physics, spacing);
        const bricks = brickCapacity(
            // A reserva da região de partículas não entra: os blocos dela são os da caixa da água de fora no começo
            // e, depois, os que a GPU contou.
            this.order.reduce((n, b) => n + (b.body === this.bathBody ? 0 : b.body.count), 0),
            this.functions.reduce((n, f) => n + f.dims[0] * f.dims[1] * f.dims[2], 0)
                + this.bathBricks,
            this.bathBody === undefined ? 0 : this.measuredBricks,
            field.capacity.bricks,
        );
        const sizeBefore = this.scratchSize;
        const bricksBefore = field.capacity.bricks;
        field.reserve({ bricks, table: bricks * 4 });
        // Os buffers grandes só com fluido na cena (T075; `allocation: 'onDemand'`): a película nos sólidos e a tabela
        // dela no buffer das consultas somavam ~210 MiB numa cena sem água (smoke `scale1m`).
        for (const id of FIELD_ON_DEMAND) this.resources.ensureAllocated(field, id);
        // O mapa da luz pela água, no atlas das vistas da luz da cena (a vista de meio em intervalos).
        const atlas = ctx.bound.slots.lightViewAtlas?.resource as LightViewAtlas | undefined;
        if (atlas !== undefined) this.resources.ensureAllocated(atlas, 'intervals');
        const capacity = field.capacity.bricks;
        const counts = this.counts(field);
        const data = this.buffer(field, 'data');
        if (counts === undefined || data === undefined) {
            // Os buffers sob demanda ainda por alocar (a C2 avisa: `resourceAllocated`).
            this.active = false;
            return;
        }
        const work = this.ensureWork(this.particles, capacity);
        const radius = FIELD.radius * spacing;
        const reach = FIELD.neighborhood * spacing;
        // Só com superfícies de nível, a grade das partículas fica com um item (nenhum kernel a lê).
        const gridRebuilt = this.grid.prepare(work.items, Math.max(1, this.particles), reach);
        this.args.prepare(counts);
        this.writeDraws();
        this.writeFunctions();
        const layout = fieldDataLayout(field.capacity);
        // As luzes dos mapas da luz pela água: as que o atlas deu à vista de meio do campo, pelo slot no pool.
        const lightSlots = [NONE.value, NONE.value, NONE.value, NONE.value];
        let lightsPending = false;
        (atlas?.mediumLights(field) ?? []).slice(0, FIELD_LIGHT_MAPS).forEach((light, k) => {
            const id = this.world.entityIdOfResource(light);
            const at =
                id === undefined ? undefined : this.resources.poolSlotOf(Light.schema.name, id);
            if (at === undefined) lightsPending = true;
            else lightSlots[k] = at;
        });
        const liquids = this.liquids(physics);
        const params: [Record<string, number[] | number[][]>] = [
            {
                sizes: [this.particles, capacity, field.capacity.table - 1, FIELD.iterations],
                grid: [spacing, FIELD.voxel * spacing, radius, FIELD.band * FIELD.voxel * spacing],
                tuning: [FIELD.smoothing, FIELD.ratio, FIELD.sparse, FIELD.iso],
                limits: [FIELD.neighbors, 32, layout.bricks, fieldAtlasOffset(field.capacity)],
                reach: [reach, 0, 0, 0],
                // O avanço do quadro e o tempo simulado saem do relógio da cena nos kernels (`time.steps`,
                // `time.simulated`; spec 042): sem passo de simulação no quadro (pausa, `step(0)`) o nível fica.
                motion: [0, 0, 0, 0],
                time: [0, 0, 0, 0],
                // O primeiro corpo que é superfície de nível (0 sem): o volume dele não entra no nível da água.
                media: [
                    fieldMediaOffset(field.capacity),
                    FIELD_MAX_BODIES,
                    this.functions.length > 0 ? this.order.length + 1 : 0,
                    0,
                ],
                lights: [0, FIELD_LIGHT_RES, FIELD_LIGHT_MAPS, 0],
                lightSlots,
                liquids: Array.from({ length: FIELD_FILM_LIQUIDS.value }, (_, k) => {
                    const l = liquids.list[Math.min(k, liquids.list.length - 1)]!;
                    return [
                        ...fieldContactShape(l.contactAngle),
                        l.film.surfaceTension / l.density,
                        l.viscosity / l.density,
                    ];
                }),
                film: [fieldFilmOffset(field.capacity), FIELD_FILM_CELLS - 1, 0, 0],
                filmFlow: [...this.gravity(ctx), 0],
                filmBoundsMin: [
                    ...(physics?.domainMin ?? [-2, -2, -2]),
                    physics?.openBounds === true ? 0 : 1,
                ],
                filmBoundsMax: [...(physics?.domainMax ?? [2, 2, 2]), 0],
                // O referencial do campo: a âncora do domínio das partículas (spec 044).
                anchor: [...(physics ?? ParticlePhysics.defaults).anchor, 0],
                // A célula da película (a resolução do rastro), γ/ρ, o volume de uma partícula e o raio do contato dela.
                filmShape: [
                    (FIELD.voxel * spacing) / FIELD_FILM_SUBDIV,
                    liquids.list.length,
                    physics === undefined
                        ? spacing * spacing * spacing
                        : physics.particleMass / physics.restDensity,
                    spacing / 2,
                ],
                // A tabela das superfícies de cada líquido, na ordem dele (as entradas sem líquido repetem o último).
                filmSurfaces: Array.from({ length: FIELD_FILM_LIQUIDS.value }, (_, k) =>
                    this.surfaceTable(
                        ctx,
                        liquids.list[Math.min(k, liquids.list.length - 1)]!.film,
                        (FIELD.voxel * spacing) / FIELD_FILM_SUBDIV,
                    ),
                ).flat(),
                bodies: this.bodyTable(ctx, liquids.of),
            },
        ];
        const paramsKey = JSON.stringify(params);
        const paramsChanged = paramsKey !== this.paramsWritten;
        this.rebuilds ||= gridRebuilt || paramsChanged;
        if (paramsChanged) {
            this.paramsWritten = paramsKey;
            field.data.params = params;
        }
        const rebound = this.syncKernels(ctx, field, work);
        // Uma capacidade que cresceu é realocada pela C2 depois desta preparação: as ligações são conferidas de novo no
        // quadro seguinte, até não mudar nada.
        if (
            rebound
            || gridRebuilt
            || lightsPending
            || this.scratchSize !== sizeBefore
            || field.capacity.bricks !== bricksBefore
        )
            this.fieldDirty = true;
    }

    /**
     * A tabela das superfícies da película (`FIELD_FILM_SURFACES` entradas, três linhas cada): a padrão
     * (`SurfacePhysics.defaults`) e as `SurfacePhysics` da cena na ordem da consulta — a mesma do mapa dos colliders
     * (`CollisionScene`) —, com o líquido (o `ParticlePhysics`) e o ar (`Atmosphere`); a segunda linha leva a evaporação, o
     * cosseno do ângulo de contato, a base da gota na célula de lado `cell` (m) e a espessura em que a película se rompe
     * em gotas (m); a terceira, a desigualdade da força da borda (`SurfacePhysics.pinningSpread`) e a fração dela no
     * caminho já molhado (`trailRetention`).
     */
    private surfaceTable(ctx: Ctx, liquid: WettingLiquid, cell: number): number[][] {
        const air =
            (ctx.bound.slots.atmosphere?.resource as Atmosphere | undefined) ?? Atmosphere.defaults;
        const surfaces = CollisionScene.surfacePhysics(this.world);
        const rows: number[][] = [];
        for (let k = 0; k < FIELD_FILM_SURFACES.value; k++) {
            const t = filmSurfaceTerms(
                k === 0 ? SurfacePhysics.defaults : (surfaces[k - 1] ?? SurfacePhysics.defaults),
                liquid,
                air,
                cell,
                Math.hypot(...this.gravity(ctx)),
            );
            rows.push(
                [
                    t.retentionPerDensity,
                    t.mobility,
                    t.washburn,
                    Math.min(t.capacity, FILM_MAX_CAPACITY),
                ],
                [
                    t.evaporation,
                    t.contactCosine,
                    t.dropBase,
                    Math.min(t.breakThickness, FILM_BREAK_MAX),
                ],
                [t.pinningSpread, t.trailRetention, 0, 0],
            );
        }
        return rows;
    }

    /**
     * A tabela dos corpos (na ordem da junção): o índice + 1 da função `material` na composição dos acertos dos raios
     * (0 sem ela, ou enquanto a estrutura de raios ainda não a reuniu), o slot dos parâmetros dela, o líquido do corpo
     * (`of`, C20) e 1 no primeiro corpo de cada líquido (o que recebe os pingos da película dele).
     */
    private bodyTable(ctx: Ctx, of: readonly number[]): number[][] {
        const functions =
            (ctx.bound.slots.rays?.resource as RayScene | undefined)?.materialFunctions ?? [];
        const material = (fn: MaterialFunction | undefined, entity: EntityId): [number, number] => {
            const module = fn?.composite?.module;
            const index =
                module === undefined ? -1 : functions.findIndex((f) => f.module === module);
            const params = fn?.getDescriptors()[0]?.schema?.name;
            const fnSlot =
                index < 0 || params === undefined
                    ? 0
                    : (this.resources.poolSlotOf(params, entity) ?? 0);
            return [index + 1, fnSlot];
        };
        return [
            ...this.order.map((b, k) => {
                const liquid = of[k] ?? 0;
                return [...material(b.fn, b.entity), liquid, of.indexOf(liquid) === k ? 1 : 0];
            }),
            // As superfícies de nível (spec 047, T104): o material delas; sem líquido próprio, não recebem pingos.
            ...this.functions.map((f) => [...material(f.fn, f.entity), 0, 0]),
        ];
    }

    /**
     * As superfícies de nível da cena (spec 047, T104), nos corpos que sobram depois dos de fluido: a caixa de cada uma
     * em blocos do campo (com um bloco de folga de cada lado: a borda da superfície) e a origem da função no referencial
     * do campo (a âncora do domínio das partículas).
     */
    private levelSets(
        ctx: Ctx,
        physics: ParticlePhysics | undefined,
        spacing: number,
    ): FieldFunction[] {
        const brick = FIELD_BRICK * FIELD.voxel * spacing;
        const anchor = (physics ?? ParticlePhysics.defaults).anchor;
        const room = FIELD_MAX_BODIES - this.order.length;
        const entries = ctx.bound.slots.levelSets.entries;
        if (entries.length > room && !this.overflowWarned) {
            this.overflowWarned = true;
            console.error(
                `[FluidFieldFlow] ${this.order.length + entries.length} corpos no campo; ele tem ${FIELD_MAX_BODIES}: os demais ficam de fora`,
            );
        }
        return entries.slice(0, Math.max(0, room)).map((entry) => {
            const surface = entry.get(DensitySurface);
            const field = entry.get(DensityFieldFunction);
            const origin = [0, 1, 2].map((k) => surface.center[k]! - anchor[k]! * BLOCK_SIZE);
            const lo = [0, 1, 2].map(
                (k) => Math.floor((origin[k]! - surface.size[k]! / 2) / brick) - 1,
            );
            const hi = [0, 1, 2].map(
                (k) => Math.floor((origin[k]! + surface.size[k]! / 2) / brick) + 1,
            );
            const key = `${entry.entityId}:${field.module.name}`;
            return {
                entity: entry.entityId,
                surface,
                field,
                fn: entry.resources.find(
                    (r): r is MaterialFunction => r instanceof MaterialFunction,
                ),
                lo: [lo[0]!, lo[1]!, lo[2]!],
                dims: [hi[0]! - lo[0]! + 1, hi[1]! - lo[1]! + 1, hi[2]! - lo[2]! + 1],
                origin: [origin[0]!, origin[1]!, origin[2]!],
                mark: `function_mark:${key}`,
                fill: `function_fill:${key}`,
            };
        });
    }

    /** O programa `id` da água de fora, se há um `FieldBath` na cena e o programa já compilou. */
    private bathPass(bound: BoundFlow<FluidFieldSlots>, id: string): PreparedCompute | undefined {
        if (this.bathBricks === 0) return undefined;
        const p = bound.pipelines.get(id);
        return p?.role === 'compute' && p.ready ? (p as PreparedCompute) : undefined;
    }

    /**
     * A água de fora em volta da região das partículas (spec 050, T076): a caixa de marcação em blocos (a região maior
     * com a faixa e um bloco de folga, do chão à superfície), o corpo das partículas no campo, a âncora — no dado do
     * `FieldBath` — e os programas com a função da água de fora no ponto `field_bath`.
     */
    private syncBath(ctx: Ctx, physics: ParticlePhysics | undefined, spacing: number): void {
        const bath = ctx.bound.slots.bath?.resource as FieldBath | undefined;
        const body = bath === undefined ? -1 : this.order.findIndex((b) => b.body === bath.body);
        if (bath === undefined || body < 0) {
            if (this.bathPrepared !== undefined) releaseBath(ctx);
            this.bathPrepared = undefined;
            this.bathBricks = 0;
            this.bathBody = undefined;
            this.measuredBricks = 0;
            return;
        }
        this.bathBody = bath.body;
        const brick = FIELD_BRICK * FIELD.voxel * spacing;
        const side = Math.ceil((2 * (bath.radius + bath.margin)) / brick) + 2;
        const layers = Math.ceil(bath.depth / brick) + 3;
        this.bathBricks = side * side * layers;
        const anchor = (physics ?? ParticlePhysics.defaults).anchor;
        const shift = [0, 1, 2].map((k) => anchor[k]! * BLOCK_SIZE);
        const now = bath.data;
        const dims = [side, layers, side, body + 1];
        if (shift.some((v, k) => now.shift[k] !== v) || dims.some((v, k) => now.dims[k] !== v))
            bath.data = {
                shift: [shift[0]!, shift[1]!, shift[2]!, bath.margin],
                dims: [side, layers, side, body + 1],
            };
        if (this.bathPrepared === bath.level) return;
        if (this.bathPrepared !== undefined) releaseBath(ctx);
        this.bathPrepared = bath.level;
        prepareBath(ctx, bath.level);
    }

    /** As regiões das superfícies de nível, uma por função (escritas quando mudam). */
    private writeFunctions(): void {
        const grown = this.functionDraws.reserve(Math.max(1, this.functions.length));
        const regions = this.functions.map((f, j) => ({
            lo: [...f.lo, this.order.length + 1 + j],
            dims: [...f.dims, this.resources.poolSlotOf(f.field.record.name, f.entity) ?? 0],
            origin: [...f.origin, f.surface.level],
        }));
        const key = JSON.stringify(regions);
        if (!grown && key === this.functionsWritten) return;
        this.functionsWritten = key;
        regions.forEach((region, j) => {
            this.functionDraws.write(j, region);
        });
        this.functionDraws.flush(this.functions.length);
    }

    /**
     * Os líquidos do campo (C20): o de cada corpo — o material dele com tensão superficial própria; sem ela, o do domínio
     * (`ParticlePhysics`: a tensão e o ângulo dele, ou os da água no modo adimensional) —, sem repetir, na ordem dos
     * corpos, até `FIELD_FILM_LIQUIDS` (os de depois ficam com o último, com um aviso). `of`: o líquido de cada corpo.
     * `contactAngle` é o da gota pousada (90 sem tensão física); `film`, o da molhagem.
     */
    private liquids(physics: ParticlePhysics | undefined): {
        readonly list: readonly FieldLiquid[];
        readonly of: readonly number[];
    } {
        const list: FieldLiquid[] = [];
        const keys: string[] = [];
        const of = this.order.map((b) => {
            const m = b.body.material;
            const own = m !== undefined && !m.sceneDefault && m.data.surface_tension > 0;
            const liquid = own ? materialLiquid(m) : domainLiquid(physics);
            const key = JSON.stringify(liquid);
            const at = keys.indexOf(key);
            if (at >= 0) return at;
            if (list.length === FIELD_FILM_LIQUIDS.value) {
                if (!this.liquidsWarned) {
                    this.liquidsWarned = true;
                    console.warn(
                        `FluidFieldFlow: mais de ${FIELD_FILM_LIQUIDS.value} líquidos num campo; os de depois molham como o último.`,
                    );
                }
                return list.length - 1;
            }
            keys.push(key);
            list.push(liquid);
            return list.length - 1;
        });
        if (list.length === 0) list.push(domainLiquid(physics));
        return { list, of };
    }

    /** A gravidade uniforme da cena (sem `GravityField`, −9,81 em y). */
    private gravity(ctx: Ctx): [number, number, number] {
        const a = (
            ctx.bound.slots.gravity?.resource as GravityField | undefined
        )?.uniformAcceleration();
        return [a?.[0] ?? 0, a?.[1] ?? -9.81, a?.[2] ?? 0];
    }

    /** A simulação avançou neste quadro (sem o `Time` na cena, sempre). */
    private advanced(ctx: Ctx): boolean {
        const time = ctx.bound.slots.time?.resource as Time | undefined;
        return time === undefined || time.data.steps > 0;
    }

    /** Regiões da junção, uma por corpo. */
    private writeDraws(): void {
        const grown = this.draws.reserve(Math.max(1, this.order.length));
        let base = 0;
        const regions = this.order.map((b, i) => {
            const range = this.resources.poolRangeOf(b.poolKey, b.entity);
            const schema = b.body.particleSchema;
            const drop = FLUID_DROP_FIELD.get(schema);
            const region = {
                first: range?.first ?? 0,
                strideVec4: schema.stride / 16,
                posOffsetVec4: schema.offsetOf('pos') / 16,
                count: b.body.count,
                base,
                body: i + 1,
                contactOffsetVec4: schema.fields.has('contact')
                    ? schema.offsetOf('contact') / 16
                    : NONE.value,
                velOffsetVec4: schema.fields.has('vel') ? schema.offsetOf('vel') / 16 : NONE.value,
                posOldOffsetVec4: schema.fields.has('posOld')
                    ? schema.offsetOf('posOld') / 16
                    : NONE.value,
                dropOffsetVec4: drop !== undefined ? schema.offsetOf(drop) / 16 : NONE.value,
            };
            base += b.body.count;
            return region;
        });
        const key = JSON.stringify(regions);
        if (!grown && key === this.drawsWritten) return;
        this.drawsWritten = key;
        regions.forEach((region, i) => {
            this.draws.write(i, region);
        });
        this.draws.flush(this.order.length);
    }

    private ensureWork(particles: number, bricks: number): Work {
        const w = this.scratchSize;
        if (w !== undefined && w.particles >= particles && w.bricks === bricks)
            return this.scratch!;
        let cap = Math.max(256, w?.particles ?? 0);
        while (cap < particles) cap *= 2;
        // A C2 realoca os temporários no tamanho novo (o Resource de trabalho se redescreve).
        this.scratchSize = { particles: cap, bricks };
        this.work.work.refresh();
        return this.scratch!;
    }

    /**
     * Os kernels da construção pela C2 e as fontes privadas deles: ligadas de novo quando alguma muda (os temporários
     * redimensionados, a grade refeita, um pool realocado, a película dos sólidos); a C2 refaz os grupos de ligação. Um
     * pipeline da junção por pool de corpos de água.
     */
    private syncKernels(ctx: Ctx, field: FluidField, work: Work): boolean {
        // Os carimbos e o relógio da série por páginas do atlas (T060f).
        const paged = this.resources.channelOf(field, 'data')?.paged;
        const stamps = paged?.stamps as StorageBufferSpec | undefined;
        const clock = paged?.clock;
        if (stamps === undefined || clock === undefined) return true;
        const pools = new Map<string, [StorageBufferSpec, StorageBufferSpec]>();
        for (const b of this.order) {
            const pool = this.resources.poolBufferSpec(b.poolKey);
            const live = this.resources.poolLiveBuffer(b.poolKey);
            if (pool !== undefined && live !== undefined) pools.set(b.poolKey, [pool, live]);
        }
        const sources = new Map<BindingKey, BindingSource>([
            [R.gather, this.draws.source()],
            [R.fn, this.functionDraws.source()],
            [R.itemsWrite, work.items],
            [R.contactsWrite, work.contacts],
            [R.velocitiesWrite, work.velocities],
            [R.velocities, work.velocities],
            [R.items, work.items],
            [R.grid, this.grid.params],
            [R.cellStart, this.grid.cellStart],
            [R.cellCount, this.grid.cellCount],
            [R.cellItems, this.grid.cellItems],
            [R.sorted, work.sorted],
            [R.sortedWrite, work.sorted],
            [R.contacts, work.contacts],
            [R.sortedContacts, work.sortedContacts],
            [R.sortedContactsWrite, work.sortedContacts],
            [R.kernel, work.kernel],
            [R.kernelWrite, work.kernel],
            [R.links, work.links],
            [R.linksWrite, work.links],
            [R.density, work.density],
            [R.densityWrite, work.density],
            [R.phi0, work.phi0],
            [R.flags, work.phiA],
            [R.atlasStamps, stamps],
            [R.filmPressure, work.filmPressure],
            [R.drips, work.drips],
            [R.dripsRead, work.drips],
            [R.atlasClock, clock as BindingSource],
        ]);
        // O mesmo recurso, um temporário por etapa: o filtro, o φ inicial, a eikonal (ida e volta) e a borda.
        const last = FIELD.iterations % 2 === 0 ? work.density : work.phi0;
        const steps: [
            PipelineDescriptor,
            StorageBufferSpec | undefined,
            StorageBufferSpec | undefined,
        ][] = [
            [SMOOTH[0], undefined, work.phiA],
            [SMOOTH[1], work.phiA, work.phi0],
            [SMOOTH[2], work.phi0, work.phiA],
            [INIT, work.phiA, undefined],
            [CLASSIFY, undefined, work.density],
            [FORWARD, work.density, work.phi0],
            [BACKWARD, work.phi0, work.density],
            [APRON, last, undefined],
        ];
        for (const [d, src, dst] of steps) {
            if (src !== undefined) sources.set({ pipeline: d.id, resource: R.src }, src);
            if (dst !== undefined) sources.set({ pipeline: d.id, resource: R.dst }, dst);
        }
        for (const [poolKey, [pool, live]] of pools) {
            const id = gatherKernel(poolKey).id;
            sources.set({ pipeline: id, resource: R.particles }, pool);
            sources.set({ pipeline: id, resource: R.live }, live);
            sources.set({ pipeline: reviveKernel(poolKey).id, resource: R.particlesWrite }, pool);
            // A vida das partículas do pool (spec 047, T011): a retirada é a marca dela.
            const life = this.resources.poolBufferSpec(particleLifePoolKey(poolKey));
            if (life !== undefined) {
                sources.set({ pipeline: id, resource: R.life }, life);
                sources.set({ pipeline: reviveKernel(poolKey).id, resource: R.lifeWrite }, life);
            }
        }
        // Pela identidade do buffer (uma fonte com região é um objeto novo a cada chamada) e a região dele.
        const key = [...sources.values()]
            .map((v) =>
                'buffer' in v
                    ? `${this.identity(v.buffer)}:${v.offset ?? 0}:${v.size ?? 0}`
                    : String(this.identity(v)),
            )
            .join('|');
        const rebound = key !== this.boundKey;
        if (rebound) {
            this.boundKey = key;
            ctx.bind(sources);
            this.rebuilds = true;
        }
        if (!this.buildPrepared) {
            for (const d of BUILD) ctx.prepare(d);
            this.buildPrepared = true;
        }
        for (const poolKey of pools.keys()) {
            if (this.gatherPools.has(poolKey)) continue;
            this.gatherPools.add(poolKey);
            ctx.prepare(gatherKernel(poolKey));
            ctx.prepare(reviveKernel(poolKey));
        }
        // Os dois programas de cada superfície de nível, com a função do campo dela no ponto `density_field`.
        const wanted = new Set<string>();
        for (const f of this.functions) {
            const shaders = [
                [f.mark, fieldFunctionMark, 'field_function_mark_main'],
                [f.fill, fieldFunctionFill, 'field_function_fill_main'],
            ] as const;
            for (const [id, host, entry] of shaders) {
                wanted.add(id);
                if (this.functionKernels.has(id)) continue;
                this.functionKernels.add(id);
                ctx.prepare({
                    id,
                    role: 'compute',
                    shader: bindPoints(host, new Map([[densityFieldPoint, f.field.module]])),
                    entryPoints: [entry],
                    verify: true,
                    extensions: [f.field],
                });
            }
        }
        for (const id of [...this.functionKernels]) {
            if (wanted.has(id)) continue;
            this.functionKernels.delete(id);
            ctx.release(id);
        }
        for (const poolKey of [...this.gatherPools]) {
            if (pools.has(poolKey)) continue;
            this.gatherPools.delete(poolKey);
            ctx.release(gatherKernel(poolKey).id);
            ctx.release(reviveKernel(poolKey).id);
        }
        return rebound;
    }

    /** Identidade estável de um objeto de GPU (para saber quando um buffer foi trocado). */
    private identity(o: object | undefined): number {
        if (o === undefined) return -1;
        let id = this.ids.get(o);
        if (id === undefined) this.ids.set(o, (id = this.nextId++));
        return id;
    }
}

/** Um líquido do campo (C20): o ângulo da gota pousada, a viscosidade, a densidade e o da molhagem. */
interface FieldLiquid {
    readonly contactAngle: number;
    readonly viscosity: number;
    readonly density: number;
    readonly film: WettingLiquid;
}

/** O líquido de um material com tensão superficial própria (spec 045, T015). */
function materialLiquid(material: MechanicalMaterial): FieldLiquid {
    const o = material.options();
    return {
        contactAngle: o.contactAngle,
        viscosity: o.viscosity,
        density: o.density,
        film: {
            surfaceTension: o.surfaceTension,
            contactAngle: o.contactAngle,
            viscosity: o.viscosity,
            density: o.density,
        },
    };
}

/** O líquido do domínio (`ParticlePhysics`), ou o da água no modo adimensional. */
function domainLiquid(physics: ParticlePhysics | undefined): FieldLiquid {
    const physical = physics !== undefined && physics.surfaceTension > 0;
    const viscosity = physics?.viscosity ?? 0.001;
    const density = physics?.restDensity ?? 1000;
    return {
        contactAngle: physics?.contactAngle ?? 90,
        viscosity,
        density,
        film: {
            surfaceTension: physical ? physics.surfaceTension : WATER_FILM.surfaceTension,
            contactAngle: physical ? physics.contactAngle : WATER_FILM.contactAngle,
            viscosity,
            density,
        },
    };
}
