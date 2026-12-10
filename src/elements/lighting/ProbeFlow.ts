import { Froxels } from '../media/Froxels';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import { lightStateSlot } from '../scene/lightState/shaders';
import { Time } from '../../scene/time/Time';
import type {
    BindingSource,
    BoundFlow,
    PreparedCompute,
    TransitionContext,
} from '../../scene/flows/FlowBinding';
import type {
    AnyBufferSpec,
    EngineCore,
    Frame,
    IndirectBufferSpec,
    StorageBufferSpec,
    TextureViewSpec,
} from '../../scene/contracts/gpu';
import type { EventBus } from '../../scene/events/EventBus';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../scene/flows/Flow';
import { FlowWork, type WorkContext } from '../../scene/flows/FlowWork';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import {
    slot,
    type ChannelSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import type { World } from '../../scene/world/World';
import { RayScene } from '../raytrace/RayScene';
import { wordBuffer } from '../gpu/compute/schemas';
import { RayWave } from '../raytrace/RayWave';
import { RayWaveEntrySchema } from '../raytrace/wave/shaders';
import { PerStepUniforms } from '../gpu/compute/PerStepUniforms';
import { Camera } from '../scene/Camera';
import { CameraInstanceSchema, CameraRecordSchema } from '../scene/flows/CameraSchemas';
import { Light } from '../scene/Light';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import { Transform } from '../scene/Transform';
import { GlobalIllumination } from './GlobalIllumination';
import { Caustics } from './caustics/Caustics';
import {
    GI_CACHE_BUDGET,
    GI_CACHE_CELLS,
    GI_CACHE_DATA,
    GI_CACHE_RAYS,
    GI_CACHE_WORDS,
    GI_EMITTER_POINTS,
    GI_REFLECTED_POINTS,
    GI_GRID,
    GI_IRRADIANCE_TEXELS,
    GI_KEPT_HEAD,
    GI_KEPT_RAY,
    GI_MAX_PROBES,
    GI_SCREEN_KEPT,
    GI_SCREEN_TILE_MIN,
    GI_VISIBILITY_TEXELS,
    GiScreenFilterStepSchema,
    giEmitterPoints,
} from './schemas';
import {
    giCache,
    giCacheTrace,
    giEmittersBuild,
    giProbeAtlas,
    giProbeBlend,
    giProbeClassify,
    giProbeTrace,
    giResources as R,
    giScreenResolve,
    giScreenTrace,
    giScreenGuide,
    giScreenAdapt,
    giScreenHistorySlot,
    giProbesSlot,
    giChange,
    giChangeSlot,
    giFrame,
    giWaveDirect,
    giWaveThrough,
} from './shaders';

/** Slots do estágio das sondas. */
export interface ProbeSlots extends SlotMap {
    /** A iluminação global da cena. */
    readonly gi: SingletonSlot<false>;
    /** O relógio da cena (a base da contagem de quadros da série das sondas). */
    readonly time: SingletonSlot<false>;
    /** A estrutura de raios (os raios das sondas). */
    readonly rays: SingletonSlot<false>;
    /** A câmera ativa (o centro das cascatas). */
    readonly camera: SingletonSlot<true>;
    /** As matrizes das câmeras (o slot da câmera ativa, para a coleta final na tela). */
    readonly cameras: PoolSlot<true>;
    /** As transformações (a da câmera ativa não conta como mudança da cena para o cache). */
    readonly transforms: PoolSlot<true>;
    /** O histórico das sondas de tela: um canal temporal (spec 037), reservado pelo estágio para o alvo. */
    readonly giScreenHistory: ChannelSlot<false>;
    /**
     * A série por páginas das sondas (spec 034, T060b): os carimbos e a época (o histórico de cada sonda vale?) e a
     * contagem de quadros (as sementes e a rotação das sondas atualizadas).
     */
    readonly giProbes: ChannelSlot<false>;
    /**
     * A luz e a cena que mudaram (spec 034, T060e; constituição VII): as luzes guardadas e os quadros de resposta, na
     * série — o Flow só passa o envio dos pools do quadro.
     */
    readonly giChange: ChannelSlot<false>;
    /** O estado das fontes da cena (spec 042): a mudança das luzes, lida pelo kernel da mudança. */
    readonly lightState: ChannelSlot<false>;
    /** As cáusticas (spec 034): com elas ativas, as sondas não leem o especular direto de vidro e metal liso. */
    readonly caustics: SingletonSlot<true>;
    /** O espaço de trabalho das sondas: raios, gerações, radiância, visibilidade, a coleta de tela, a onda (spec 039). */
    readonly work: WorkSlot<ProbeWork>;
}

/** Resource de trabalho do `ProbeFlow` (spec 039). */
class ProbeWork extends FlowWork {
    static readonly schema = new StructSchema('ProbeWork', {});
}

type Ctx = TransitionContext<ProbeSlots>;

const compute = (id: string, shader: WgslModule, entry: string): PipelineDescriptor => ({
    id,
    role: 'compute',
    shader,
    entryPoints: [entry],
});

const BLEND_IRRADIANCE = compute('gi_blend_irradiance', giProbeBlend, 'gi_blend_irradiance_main');
const BLEND_VISIBILITY = compute('gi_blend_visibility', giProbeBlend, 'gi_blend_visibility_main');
/** A histerese de cada sonda atualizada, antes do acúmulo (spec 034, T049: o estado da resposta lido e gravado uma vez). */
const BLEND_RESPONSE = compute('gi_blend_response', giProbeBlend, 'gi_blend_response_main');
/** As direções e os pesos MIS dos raios das sondas de tela (spec 034, T051). */
const SCREEN_GUIDE = compute('gi_screen_guide', giScreenGuide, 'gi_screen_guide_main');
/** As sondas de tela extras onde as dos ladrilhos não cobrem (a dobra, a borda; spec 034, T058). */
const SCREEN_ADAPT = compute('gi_screen_adapt', giScreenAdapt, 'gi_screen_adapt_main');
/** Os argumentos dos despachos indiretos das sondas de tela pelas vagas ocupadas (T058). */
const SCREEN_ARGS = compute('gi_screen_args', giScreenAdapt, 'gi_screen_args_main');
const CLASSIFY = compute('gi_classify', giProbeClassify, 'gi_probe_classify_main');
const ATLAS_IRRADIANCE = compute('gi_atlas_irradiance', giProbeAtlas, 'gi_atlas_irradiance_main');
const ATLAS_VISIBILITY = compute('gi_atlas_visibility', giProbeAtlas, 'gi_atlas_visibility_main');
const ATLAS_PROBES = compute('gi_atlas_probes', giProbeAtlas, 'gi_atlas_probes_main');
const SCREEN_RESOLVE = compute('gi_screen_resolve', giScreenResolve, 'gi_screen_resolve_main');
const SCREEN_FILTER = compute('gi_screen_filter', giScreenResolve, 'gi_screen_filter_main');
/** As células do cache de irradiância nas superfícies a atualizar no quadro e o acúmulo delas (spec 034, T059). */
const CACHE_SELECT = compute('gi_cache_select', giCache, 'gi_cache_select_main');
const CACHE_BLEND = compute('gi_cache_blend', giCache, 'gi_cache_blend_main');
/** A luz ou a cena que mudou, contra a série (T060e). */
const CHANGE = compute('gi_change', giChange, 'gi_change_main');
/** A palavra da fatia da mudança com os quadros que faltam da resposta (`gi_change_main`). */
const GI_CHANGE_RESPONSE_WORD = 4;
const CHANGE_RESPONSE_AT = 4 * GI_CHANGE_RESPONSE_WORD;
/** Onde a resposta entra no uniforme: `gi.bounces.z`. */
const BOUNCES_Z_OFFSET = GlobalIllumination.schema.offsetOf('bounces') + 8;
/**
 * A palavra da fatia da mudança com os quadros que faltam da resposta e a marca da cena mudando, e onde ela entra no
 * uniforme (`gi.counts.z`): nesses quadros as sondas de tela medem a mudança pelos raios guardados (spec 042).
 */
const CHANGE_LIGHT_AT = 4 * 5;
const COUNTS_Z_OFFSET = GlobalIllumination.schema.offsetOf('counts') + 8;
const FIXED = [
    BLEND_IRRADIANCE,
    BLEND_VISIBILITY,
    CLASSIFY,
    ATLAS_IRRADIANCE,
    ATLAS_VISIBILITY,
    ATLAS_PROBES,
    SCREEN_RESOLVE,
    SCREEN_FILTER,
    BLEND_RESPONSE,
    SCREEN_GUIDE,
    SCREEN_ADAPT,
    SCREEN_ARGS,
    CACHE_SELECT,
    CACHE_BLEND,
    CHANGE,
];
const CHANGE_INDEX = FIXED.indexOf(CHANGE);
/** O kernel do registro do quadro: em volta da origem (sem câmera) e com a câmera ativa (preparado quando há uma). */
const FRAME_ORIGIN = compute('gi_frame', giFrame.origin, 'gi_frame_origin_main');
const FRAME_CAMERA = compute('gi_frame:camera', giFrame.camera, 'gi_frame_camera_main');
/** Os bytes do registro e onde entra a contagem de quadros da série das sondas (`rays.y`). */
const FRAME_BYTES = GlobalIllumination.schema.stride;
const RAYS_Y_OFFSET = GlobalIllumination.schema.offsetOf('rays') + 4;
/** vec4f por sonda de tela no histórico além das gerações (posição, normal, estado da resposta). */
const SCREEN_HISTORY_FIXED = 3;
/**
 * Os raios das sondas do mundo e de tela (spec 039): o acerto de cada raio na onda e, depois do material avaliado por
 * classe, a luz que volta — sem as funções `material` nos kernels.
 */
const PROBE_HIT = compute('gi_probe_hit', giProbeTrace, 'gi_probe_hit_main');
const PROBE_TRACE = compute('gi_trace', giProbeTrace, 'gi_probe_trace_main');
const SCREEN_HIT = compute('gi_screen_hit', giScreenTrace, 'gi_screen_hit_main');
const SCREEN_TRACE = compute('gi_screen_trace', giScreenTrace, 'gi_screen_trace_main');
/**
 * A luz direta nos acertos da onda e os fatores do fechamento (spec 034 T078), numa rodada com os raios das sondas do
 * mundo e os de tela: os kernels que somam os rebatimentos não ligam as luzes, a estrutura de raios nem os contribuintes
 * da luz, nem leem o fechamento.
 */
const WAVE_DIRECT = compute('gi_wave_direct', giWaveDirect, 'gi_wave_direct_main');
/** A transmitância dos volumes no trecho de cada raio, depois dos acertos (T060e). */
const WAVE_THROUGH = compute('gi_wave_through', giWaveThrough, 'gi_wave_through_main');
/** Os raios do cache de irradiância nas superfícies (T059): o acerto na onda e a luz que volta. */
const CACHE_HIT = compute('gi_cache_hit', giCacheTrace, 'gi_cache_hit_main');
const CACHE_TRACE = compute('gi_cache_trace', giCacheTrace, 'gi_cache_trace_main');
/**
 * As superfícies emissoras (spec 042, R9): os pontos sorteados nelas, na onda entre os raios do cache e os das sondas de
 * tela, e — depois do material — os pontos de luz do quadro (os que emitem, juntos no começo da faixa).
 */
const EMITTER_POINTS = compute('gi_emitter_points', giEmittersBuild, 'emitters_points_main');
const EMITTER_LIGHTS = compute('gi_emitter_lights', giEmittersBuild, 'emitters_lights_main');
/** Os pontos de luz refletida (spec 042): o primeiro acerto dos raios lançados das fontes, nos últimos da faixa. */
const EMITTER_REFLECTED = compute(
    'gi_emitter_reflected',
    giEmittersBuild,
    'emitters_reflected_main',
);
/** Os de então (com uma luz mudando): os raios de um quadro anterior, lançados das fontes como estão agora. */
const EMITTER_THEN = compute('gi_emitter_then', giEmittersBuild, 'emitters_then_main');
/**
 * Os acertos guardados das sondas de tela (spec 042), com uma luz mudando e a cena parada: de volta na onda, sem traçar,
 * e — depois da luz direta de agora neles — a mudança da irradiância de cada sonda.
 */
const SCREEN_KEPT_HIT = compute('gi_screen_kept_hit', giScreenTrace, 'gi_screen_kept_hit_main');
const SCREEN_RELIGHT = compute('gi_screen_relight', giScreenTrace, 'gi_screen_relight_main');
const TRACES = [
    PROBE_HIT,
    PROBE_TRACE,
    SCREEN_HIT,
    SCREEN_TRACE,
    WAVE_DIRECT,
    WAVE_THROUGH,
    CACHE_HIT,
    CACHE_TRACE,
    EMITTER_POINTS,
    EMITTER_LIGHTS,
    SCREEN_KEPT_HIT,
    SCREEN_RELIGHT,
    EMITTER_REFLECTED,
    EMITTER_THEN,
];

/** Os passes do filtro à-trous das sondas de tela (T054): passo em ladrilhos; ida e volta entre as duas metades. */
const FILTER_STEPS = [1, 2, 4] as const;

/** Lado da célula mais fina do cache de irradiância (fração do espaçamento das sondas) e a distância do nível (T059). */
const CACHE_CELL = 0.25;
const CACHE_LOD = 64;
/** Vieses do ponto amostrado (frações do espaçamento): pela normal e pela vista (DDGI). */
const NORMAL_BIAS = 0.1;
const VIEW_BIAS = 0.3;
/**
 * Ligações de storage que o kernel mais carregado usa sem contribuintes (o acerto dos raios das sondas de tela: os dois
 * pools da estrutura, as matrizes das câmeras, o trabalho e o histórico da tela, a onda e as contagens dela); a luz
 * direta nos acertos é um kernel à parte (`gi_wave_direct_main`: as luzes, a estrutura, a onda e a saída, mais os
 * contribuintes da luz), e os que somam os rebatimentos não ligam nenhum deles (spec 034 T078). Os contribuintes de
 * cada cena (volumes, cáusticas) a C2 confere na preparação contra o que o adaptador concede. Mais os acertos guardados
 * das sondas de tela (spec 042), que o acerto grava.
 */
const STORAGE_BINDINGS_NEEDED = 8;

/** Tamanhos dos buffers privados (outros = buffers novos e religados). */
interface Sizes {
    readonly probes: number;
    readonly updated: number;
    readonly rays: number;
    readonly bounces: number;
    /** Ladrilhos da coleta final na tela (x, y; 0 sem ela) e raios por sonda de tela. */
    readonly tilesX: number;
    readonly tilesY: number;
    readonly screenRays: number;
    /** Raios de cada sonda de tela com o acerto guardado (spec 042). */
    readonly kept: number;
    /** Pixels por lado do ladrilho no alvo atual. */
    readonly tile: number;
    /** Refinamento das texturas das sondas de tela (2 com as sondas extras a meio ladrilho, 1 sem) e vagas das extras. */
    readonly refine: number;
    readonly adaptive: number;
    /** Células do cache de irradiância atualizadas por quadro (0 sem a coleta final na tela) e raios por célula (T059). */
    readonly cacheBudget: number;
    readonly cacheRays: number;
}

/** Buffers privados das sondas. */
interface Buffers {
    readonly sizes: Sizes;
    readonly rays: StorageBufferSpec;
    readonly generations: StorageBufferSpec;
    readonly radiance: StorageBufferSpec;
    readonly visibility: StorageBufferSpec;
    readonly screenWork: StorageBufferSpec;
    readonly screenKept: StorageBufferSpec;
    readonly waveDirect: StorageBufferSpec;
    readonly waveScatter: StorageBufferSpec;
    readonly hysteresis: StorageBufferSpec;
    readonly screenFilter: StorageBufferSpec;
    readonly screenAdaptCount: StorageBufferSpec;
    readonly screenArgs: IndirectBufferSpec;
    readonly cache: StorageBufferSpec;
    readonly cacheData: StorageBufferSpec;
    readonly cacheList: StorageBufferSpec;
    readonly cacheFresh: StorageBufferSpec;
}

/**
 * Pixels por lado do ladrilho das sondas de tela num alvo de `height` pixels: o da autoria vale para 1080 linhas e
 * dobra a cada dobro da altura (a mesma resolução angular: 4 px em 1080p, 8 px em 4K), nunca abaixo do menor.
 */
export function screenTile(authored: number, height: number): number {
    const scale = 2 ** Math.max(0, Math.round(Math.log2(height / 1080)));
    return Math.max(GI_SCREEN_TILE_MIN, authored * scale);
}

/** O lugar do kernel da luz direta em `TRACES` (o único com os orçamentos do transporte nas constantes). */
const WAVE_DIRECT_INDEX = TRACES.indexOf(WAVE_DIRECT);
/** Os nomes dos kernels fixos, na ordem de `FIXED` (os dos raios são do estágio: `traceIds`). */
const FIXED_IDS: readonly string[] = FIXED.map((d) => d.id);

/**
 * As invocações de cada passe das sondas, montadas com os tamanhos (nada disso é refeito por quadro). Os pipelines não
 * ficam guardados: o motor não avisa quando um perde as fontes ou é trocado, então o `dispatch` os busca pelo nome e
 * confere a prontidão a cada quadro.
 */
interface ProbePlan {
    /** Há câmera ativa: o kernel do registro do quadro com ela (quando pronto; senão o da origem). */
    readonly camera: boolean;
    /** O registro do quadro (escrito pelo kernel) e o uniforme para onde ele é copiado. */
    readonly record: AnyBufferSpec;
    readonly target: AnyBufferSpec;
    readonly adaptive: boolean;
    readonly tiles: number;
    readonly cache: boolean;
    readonly hit: number;
    readonly adapt: number;
    readonly probes: number;
    readonly screenRays: number;
    /** Os raios guardados das sondas de tela (as dos ladrilhos e as vagas das extras). */
    readonly keptRays: number;
    readonly cacheRays: number;
    /** Os pontos de luz do quadro: os das superfícies emissoras e os de luz refletida (0 sem nenhum). */
    readonly emitterPoints: number;
    /** Deles, os de luz refletida (os últimos). */
    readonly reflectedPoints: number;
    readonly through: number;
    readonly direct: number;
    readonly worldRays: number;
    readonly updated: number;
    readonly irradiance: number;
    readonly visibility: number;
    readonly atlasIrradiance: number;
    readonly atlasVisibility: number;
    readonly all: number;
    readonly cacheBudget: number;
    readonly filterOffsets: readonly number[];
}

/**
 * ProbeFlow — as sondas da iluminação global (spec 033, R2/R5/R6). A cada quadro: o registro dos parâmetros montado na
 * GPU (`gi_frame.wgsl`: as cascatas centradas na câmera ativa, com endereçamento circular, a fração das sondas
 * atualizada em rodízio, a rotação dos raios e o tempo) e copiado para o uniforme; num passe, os raios das sondas pela
 * estrutura de raios (acertos sombreados com o material da entidade, a luz direta com raio de sombra e o rebatimento
 * anterior; os que escapam leem o ambiente), o acúmulo nos mapas (irradiância de cada rebatimento, radiância
 * especular, visibilidade) com histerese, o estado das sondas (dentro da geometria, relocação) e a cópia para os atlas
 * filtrados que o desenho lê. Nada é calculado na CPU por quadro (spec 042): os tamanhos, as ligações, o que vem da
 * cena nos parâmetros e as invocações de cada passe só são refeitos quando um evento marca o estágio; por quadro, a CPU
 * só repassa a contagem de quadros da série das sondas (as sementes; a série a guarda na CPU). Os materiais por função
 * da cena são compostos no kernel dos raios; uma mudança no conjunto prepara um kernel novo, que entra quando compila.
 * Fase `shadow` (depois da estrutura de raios e do céu).
 */
export class ProbeFlow extends Flow<ProbeSlots, 'idle'> {
    readonly type = 'ProbeFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        // As cáusticas e a névoa são gravadas depois das sondas: elas leem as do quadro anterior (sem série).,
        use.descriptor(Caustics.schema, 'hash', { previous: true }),
        use.descriptor(Froxels.schema, 'media', { previous: true }),
        use.descriptor(Froxels.schema, 'frameParams', { previous: true }),
    ];
    readonly slots: ProbeSlots;
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly work: WorkContext;
    private readonly world: World;
    private readonly events: EventBus;
    private readonly resources: ResourceDirectory;
    private sizes: Sizes | undefined;
    private atlases: readonly (TextureViewSpec | undefined)[] = [];
    private prepared = false;
    /** A onda dos acertos dos raios (o material fora do traçado): os das sondas do mundo e, depois deles, os das de tela. */
    private readonly wave: RayWave;
    /** Os passes do filtro à-trous das sondas de tela (T054): o passo e as metades por região, por offset dinâmico. */
    private readonly filterSteps: PerStepUniforms;
    private materialRevision = -1;
    /** As instâncias de material que pode emitir da estrutura de raios com que os parâmetros foram escritos. */
    private emitters = 0;
    /** Revisão já anunciada pronta (`globalIlluminationReady`). */
    private announcedRevision = -1;
    private active = false;
    /**
     * Um pool da cena foi enviado desde o quadro anterior (além da câmera; T059): a entrada do quadro para a série da
     * mudança (`gi_change`), zerada a cada quadro. O slot da transformação da câmera ativa, do último quadro.
     */
    private sceneChanged = false;
    private cameraTransform: number | undefined;
    /** Coleta final na tela no quadro (ligada, com câmera e com o canvas). */
    private screenActive = false;
    private unsupported = false;
    /**
     * Os tamanhos, as ligações, o que vem da cena nos parâmetros e o plano do despacho esperam ser refeitos: só os
     * eventos os marcam (a iluminação global, as cáusticas ou a estrutura de raios enviadas, a tela, os slots, um
     * pipeline pronto, um recurso que entra ou sai) — e a cena mudada pela CPU ou a revisão dos materiais, vistas por
     * comparação; o que ainda não está pronto os mantém marcados.
     */
    private setupDirty = true;
    /** O que foi escrito nos parâmetros: o texto do registro e a marca da cena mudada. */
    private written = '';
    private writtenChanged = false;
    /** O uniforme do que vem da cena, o dos shaders e o que já recebeu valores (antes do primeiro registro do kernel). */
    private inputs: AnyBufferSpec | undefined;
    private seeded: AnyBufferSpec | undefined;
    /** A contagem de quadros da série das sondas, repassada à GPU (4 bytes; a série a guarda na CPU). */
    private readonly frameWord = new Uint32Array(1);
    /** A base da contagem da série escrita nos parâmetros (`undefined`: por escrever). */
    private writtenBase: number | undefined;
    /** O que o `dispatch` grava. */
    private plan: ProbePlan | undefined;
    private cameraPrepared = false;
    /** Os kernels dos raios e os fixos prontos no quadro (buscados pelo nome a cada `dispatch`). */
    private readonly tracesNow: PreparedCompute[] = [];
    /**
     * Os nomes dos kernels dos raios, na ordem de `TRACES`: o da luz direta leva no nome os orçamentos do transporte com
     * que foi preparado (spec 042, T068).
     */
    private traceIds: string[] = TRACES.map((d) => d.id);
    private budgetKey = '';
    private readonly fixedNow: PreparedCompute[] = [];
    /** Os cancelamentos das escutas do barramento. */
    private readonly offs: readonly (() => void)[];

    /** O tamanho do alvo em que a vista deste estágio desenha (as sondas de tela são dele). */
    private readonly targetSize: FlowContext['targetSize'];

    constructor(ctx: FlowContext) {
        super();
        const work = new ProbeWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.targetSize = ctx.targetSize;
        this.slots = {
            gi: slot.singleton(GlobalIllumination.schema, {
                access: 'readWrite',
                descriptors: [
                    'frameParams',
                    'irradiance',
                    'radiance',
                    'visibility',
                    'probeTexture',
                    'screenProbe',
                    'screenIrradiance',
                ],
            }),
            time: slot.singleton(Time.schema),
            rays: slot.singleton(RayScene.schema),
            camera: slot.singleton(Camera.schema, { optional: true }),
            cameras: slot.pool(Camera.matricesSchema.name, { optional: true }),
            transforms: slot.pool(Transform.schema.name, { optional: true }),
            ...giScreenHistorySlot,
            ...giProbesSlot,
            ...giChangeSlot,
            ...lightStateSlot,
            caustics: slot.singleton(Caustics.schema, { optional: true }),
            work: slot.work(() => work),
        };
        this.world = ctx.world;
        this.events = ctx.events;
        this.offs = [
            // O que a CPU muda na cena (o envio dos pools): o cache de irradiância recomeça a acompanhar (T059).
            ctx.events.on('poolWritten', (e) => {
                if (this.sceneWrite(e.poolKey, e.ranges)) this.sceneChanged = true;
            }),
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (
                    r instanceof GlobalIllumination
                    || r instanceof Caustics
                    || r instanceof RayScene
                )
                    this.setupDirty = true;
            }),
            ctx.events.on('resourcesChanged', () => {
                this.setupDirty = true;
            }),
            // A tela: os ladrilhos das sondas de tela.
            ctx.events.on('canvasReconfigured', () => {
                this.setupDirty = true;
            }),
        ];
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.setupDirty = true;
            },
        };
        this.resources = ctx.resources;
        work.use({ descriptors: () => this.bufferDescriptors() });
        this.wave = new RayWave(this.work, 'gi');
        this.filterSteps = new PerStepUniforms(this.work, {
            id: 'gi_screen_filter_step',
            schema: GiScreenFilterStepSchema,
        });
        this.filterSteps.reserve(FILTER_STEPS.length);
        this.transitions = {
            '*': {
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: só com um evento, com a cena mudada pela CPU (a marca dos envios dos pools,
                        // que vale um quadro) ou com outra revisão dos materiais.
                        const s = c.bound.slots;
                        const changed = this.sceneChanged;
                        this.sceneChanged = false;
                        const rays = s.rays.resource as RayScene;
                        if (
                            changed !== this.writtenChanged
                            || rays.materialRevision !== this.materialRevision
                            || rays.data.emitterCount !== this.emitters
                        )
                            this.setupDirty = true;
                        // O registro inteiro reescrito: a base da contagem vai de novo.
                        if (this.setupDirty) this.writtenBase = undefined;
                        if (this.setupDirty) this.prepare(c, changed);
                        // A contagem de quadros da série das sondas (as sementes, o rodízio e a rotação saem dela na
                        // GPU) é o relógio da cena menos o quadro em que ela começou a contar: a base só é reescrita
                        // quando a série quebra ou fica um quadro sem gravar.
                        if (this.active && this.inputs !== undefined) {
                            const base =
                                ((s.time.resource as Time).frame - s.giProbes.frames) >>> 0;
                            if (base !== this.writtenBase) {
                                this.writtenBase = base;
                                this.frameWord[0] = base;
                                this.resources.writeNow(
                                    s.gi.resource,
                                    'params',
                                    this.frameWord,
                                    RAYS_Y_OFFSET,
                                );
                            }
                        }
                    },
                },
                slotsResolved: changed,
                slotChanged: changed,
                slotLost: changed,
                // Um pipeline pronto: o plano do despacho o inclui.
                pipelinesCompiled: changed,
                pipelineRejected: 'ignore',
                bindGroupReplaced: 'ignore',
                // Pools realocados (a arena da GPU que se move, T060i): a C2 religa; o slot da câmera pode ser outro.
                poolReallocated: changed,
            },
        };
    }

    /**
     * Raios, acúmulo, estado e atlas das sondas atualizadas e, com a coleta final na tela, a colocação, os raios e o
     * acúmulo das sondas de tela, num passe.
     */
    dispatch(frame: Frame, bound: BoundFlow<ProbeSlots>): void {
        const plan = this.plan;
        const buffers = this.buffers;
        if (!this.active || plan === undefined || buffers === undefined) return;
        if (!this.wave.ready(bound)) return;
        const traces = this.tracesNow;
        const fixed = this.fixedNow;
        if (!this.resolve(bound, this.traceIds, traces) || !this.resolve(bound, FIXED_IDS, fixed))
            return;
        // Com a câmera, o kernel do registro com ela assim que compila; até lá (e sem câmera), o da origem.
        const withCamera = plan.camera ? bound.pipelines.get(FRAME_CAMERA.id) : undefined;
        const frameKernel =
            withCamera?.role === 'compute' && withCamera.ready
                ? withCamera
                : bound.pipelines.get(FRAME_ORIGIN.id);
        if (frameKernel?.role !== 'compute' || !frameKernel.ready) return;
        const W = WORKGROUP_SIZE.value;
        const args = buffers.screenArgs;
        type Pass = Parameters<Parameters<Frame['compute']>[1]>[0];
        const run = (pass: Pass, p: PreparedCompute, count: number): void => {
            if (count === 0) return;
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(count, W);
        };
        // Com as sondas extras, os passes das sondas de tela despacham pelos argumentos que a GPU gravou (as dos
        // ladrilhos e as extras ocupadas: `at` 0 por sonda, 16 por raio); sem elas, direto.
        const screen = (pass: Pass, p: PreparedCompute, count: number, at: 0 | 16): void => {
            if (!plan.adaptive) {
                run(pass, p, count);
                return;
            }
            if (count === 0) return;
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.workgroupsIndirect(args, at);
        };
        // O registro do quadro (as cascatas pela câmera, o rodízio, a rotação, o tempo) e a cópia dele para o uniforme
        // que os shaders leem.
        frame.compute('ProbeFlow.frame', (pass) => {
            pass.bind.setPipeline(frameKernel.spec);
            frameKernel.bindTo(pass.bind);
            pass.dispatch.workgroups(1);
        });
        frame.copy(plan.record, plan.target, FRAME_BYTES);
        // As vagas das sondas extras ocupadas contam do zero a cada quadro (estado do quadro, não entre quadros).
        frame.clear(buffers.screenAdaptCount);
        // A lista das células do cache do quadro (a contagem na palavra 0).
        if (plan.cache) frame.clear(buffers.cacheList);
        // A luz ou a cena que mudou, contra a série (T060e): os quadros que faltam da resposta vão da fatia do quadro para
        // `gi.bounces.z`, que os acúmulos leem (depois do registro do quadro, na ordem da GPU).
        const change = bound.slots.giChange.buffer(0);
        if (change !== undefined) {
            frame.compute('ProbeFlow.change', (pass) => run(pass, fixed[CHANGE_INDEX]!, W));
            frame.copy(change, plan.target, 4, CHANGE_RESPONSE_AT, BOUNCES_Z_OFFSET);
            frame.copy(change, plan.target, 4, CHANGE_LIGHT_AT, COUNTS_Z_OFFSET);
        }
        // Um passe por etapa (os tempos por etapa na tabela da C2: o traçado, o sombreamento dos acertos, a luz direta,
        // o acúmulo, os atlas e as sondas de tela).
        frame.compute('ProbeFlow.trace', (pass) => {
            // A rodada única da onda: os acertos das sondas do mundo com a colocação das sondas de tela na mesma despacho
            // (os raios longos da câmera, poucos, sozinhos deixariam a GPU ociosa), depois os acertos das de tela, o
            // material por classe e a luz direta de todos.
            this.wave.reset(pass, bound);
            // (As vagas das extras começam vazias: os grupos parciais dos despachos indiretos passam por elas.)
            run(pass, traces[0]!, plan.hit);
        });
        frame.compute('ProbeFlow.guide', (pass) => {
            // As sondas extras nas posições a meio ladrilho das dobras côncavas e os argumentos dos despachos (T058).
            run(pass, fixed[10]!, plan.adapt);
            run(pass, fixed[11]!, plan.adapt === 0 ? 0 : 1);
            // As direções da amostragem mista (cosseno + guia pela sonda do mundo) das sondas colocadas (T051).
            screen(pass, fixed[9]!, plan.probes, 0);
            // As células do cache usadas há pouco, em rodízio pelo orçamento (T059).
            if (plan.cache) run(pass, fixed[12]!, GI_CACHE_CELLS);
        });
        frame.compute('ProbeFlow.screenTrace', (pass) => {
            // Os acertos guardados de volta na onda (com uma luz mudando; senão o kernel sai), antes dos acertos novos,
            // que gravam por cima deles (spec 042).
            run(pass, traces[10]!, plan.keptRays);
            screen(pass, traces[2]!, plan.screenRays, 16);
            // Os raios do cache, na onda entre os das sondas do mundo e os de tela (as vagas vazias das extras ficam no
            // fim, acima dos registros gravados: a separação por classe lê todos os abaixo).
            run(pass, traces[6]!, plan.cacheRays);
            // Os pontos sorteados nas superfícies emissoras, depois dos raios do cache (spec 042, R9).
            run(pass, traces[8]!, plan.emitterPoints - plan.reflectedPoints);
            // Os pontos de luz refletida, depois deles: o primeiro acerto dos raios lançados das fontes.
            run(pass, traces[12]!, plan.reflectedPoints);
            // Os de então (com uma luz mudando; senão o kernel sai).
            run(pass, traces[13]!, plan.reflectedPoints);
        });
        frame.compute('ProbeFlow.through', (pass) => {
            // A transmitância da água no trecho de cada raio (os acertos gravaram o trecho), num passo de grade.
            run(pass, traces[5]!, plan.through);
        });
        frame.compute('ProbeFlow.shade', (pass) => {
            this.wave.shade(pass, bound);
        });
        frame.compute('ProbeFlow.direct', (pass) => {
            // Os pontos de luz do quadro (a emissão que o material deu em cada ponto; os que emitem, juntos no começo
            // da faixa), num grupo só.
            if (plan.emitterPoints > 0) {
                const lights = traces[9]!;
                pass.bind.setPipeline(lights.spec);
                lights.bindTo(pass.bind);
                pass.dispatch.workgroups(1);
            }
            // A luz direta com uma invocação por raio (os raios de sombra: o trabalho que mais pede invocações em voo;
            // passo de grade até os registros gravados).
            run(pass, traces[4]!, plan.direct);
            run(pass, traces[1]!, plan.worldRays);
        });
        frame.compute('ProbeFlow.blend', (pass) => {
            // A histerese por sonda antes do acúmulo: todos os texels da sonda leem a mesma (T049).
            run(pass, fixed[8]!, plan.updated);
            run(pass, fixed[0]!, plan.irradiance);
            run(pass, fixed[1]!, plan.visibility);
            run(pass, fixed[2]!, plan.updated);
        });
        frame.compute('ProbeFlow.atlas', (pass) => {
            // Os atlas de todas as sondas, a cada quadro (o produto do quadro; o estado é a série das sondas).
            run(pass, fixed[3]!, plan.atlasIrradiance);
            run(pass, fixed[4]!, plan.atlasVisibility);
            run(pass, fixed[5]!, plan.all);
        });
        frame.compute('ProbeFlow.screen', (pass) => {
            // O cache de irradiância nas superfícies (T059): a luz dos raios das células e o acúmulo delas, antes dos
            // rebatimentos das sondas de tela, que o leem nos acertos fora da tela.
            run(pass, traces[7]!, plan.cacheRays);
            if (plan.cache) run(pass, fixed[13]!, plan.cacheBudget);
            // A mudança da irradiância de cada sonda pelos acertos guardados, antes de a luz do quadro ser gravada por
            // cima da guardada (spec 042).
            run(pass, traces[11]!, plan.keptRays);
            // Os rebatimentos das sondas de tela leem as sondas do mundo já acumuladas no quadro.
            screen(pass, traces[3]!, plan.screenRays, 16);
            screen(pass, fixed[6]!, plan.probes, 0);
            // O filtro à-trous em três passes (passos 1, 2 e 4), cada um na sua região do uniforme (T054).
            if (plan.tiles > 0) {
                const filter = fixed[7]!;
                pass.bind.setPipeline(filter.spec);
                for (const offset of plan.filterOffsets) {
                    filter.bindTo(pass.bind, { draw: [offset] });
                    if (!plan.adaptive) pass.dispatch.invocations(plan.probes, W);
                    else pass.dispatch.workgroupsIndirect(args, 0);
                }
            }
        });
        // O acúmulo escreveu a fatia do quadro do histórico: o quadro seguinte a lê como a anterior (o canal gira).
        if (plan.tiles > 0) bound.slots.giScreenHistory.written();
        bound.slots.giProbes.written();
        if (change !== undefined) bound.slots.giChange.written();
    }

    /** Os pipelines de `ids` prontos agora, em `into` (na ordem); `false` se algum não está. */
    private resolve(
        bound: BoundFlow<ProbeSlots>,
        ids: readonly string[],
        into: PreparedCompute[],
    ): boolean {
        into.length = 0;
        for (const id of ids) {
            const p = bound.pipelines.get(id);
            if (p?.role !== 'compute' || !p.ready) return false;
            into.push(p);
        }
        return true;
    }

    /**
     * O plano do despacho: as invocações de cada passe pelos tamanhos; `undefined` enquanto o registro do quadro não foi
     * alocado.
     */
    private buildPlan(c: Ctx, sizes: Sizes, camera: boolean): ProbePlan | undefined {
        const gi = c.bound.slots.gi.resource;
        const record = this.resources.bufferOf(gi, 'frame');
        const target = this.resources.bufferOf(gi, 'frameParams');
        if (record === undefined || target === undefined) return undefined;
        const {
            updated,
            rays,
            tilesX,
            tilesY,
            screenRays,
            kept,
            adaptive,
            cacheBudget,
            cacheRays,
        } = sizes;
        const tiles = this.screenActive ? tilesX * tilesY : 0;
        // O cache de irradiância nas superfícies só serve aos raios das sondas de tela (T059).
        const cacheRayCount = tiles > 0 ? cacheBudget * cacheRays : 0;
        // As sondas de tela: as dos ladrilhos e as vagas das extras (T058).
        const probes = tiles > 0 ? tiles + adaptive : 0;
        return {
            camera,
            record,
            target,
            adaptive: adaptive > 0,
            tiles,
            cache: cacheRayCount > 0,
            hit: updated * rays + probes,
            adapt: adaptive > 0 && tiles > 0 ? 3 * tiles : 0,
            probes,
            screenRays: probes * screenRays,
            keptRays: probes * kept,
            cacheRays: cacheRayCount,
            emitterPoints: giEmitterPoints(this.emitters) + this.reflectedPoints(),
            reflectedPoints: this.reflectedPoints(),
            through: updated * rays + probes * (screenRays + kept) + cacheRayCount,
            direct: updated * rays + tiles * (screenRays + kept) + cacheRayCount,
            worldRays: updated * rays,
            updated,
            irradiance: updated * GI_IRRADIANCE_TEXELS * GI_IRRADIANCE_TEXELS,
            visibility: updated * GI_VISIBILITY_TEXELS * GI_VISIBILITY_TEXELS,
            atlasIrradiance: sizes.probes * (GI_IRRADIANCE_TEXELS + 2) ** 2,
            atlasVisibility: sizes.probes * (GI_VISIBILITY_TEXELS + 2) ** 2,
            all: sizes.probes,
            cacheBudget,
            filterOffsets: FILTER_STEPS.map((_, k) => this.filterSteps.offset(k)),
        };
    }

    override dispose(): void {
        for (const off of this.offs) off();
        this.plan = undefined;
        this.reservedIn?.releaseScreenHistory(this);
        super.dispose();
    }

    /** A `GlobalIllumination` em que este estágio reservou o histórico das sondas de tela. */
    private reservedIn: GlobalIllumination | undefined;

    private get core(): EngineCore {
        return this.work.core;
    }

    /** Os buffers das sondas no Resource de trabalho, pelos tamanhos atuais (spec 039). */
    private bufferDescriptors(): readonly GPUDescriptor[] {
        const sizes = this.sizes;
        if (sizes === undefined) return [];
        const texels = GI_IRRADIANCE_TEXELS * GI_IRRADIANCE_TEXELS;
        return [
            wordBuffer('gi_probes:rays', sizes.updated * sizes.rays * sizes.bounces * 16),
            // Os acúmulos das sondas (spec 034, T060b): séries por páginas, uma página por sonda (a validade de cada uma
            // é a da série das sondas, `GlobalIllumination.probes`, escrita junto).
            paged(
                wordBuffer('gi_probes:generations', GI_MAX_PROBES * texels * sizes.bounces * 8),
                texels * sizes.bounces * 8,
            ),
            paged(wordBuffer('gi_probes:radiance', GI_MAX_PROBES * texels * 8), texels * 8),
            paged(
                wordBuffer(
                    'gi_probes:visibility',
                    GI_MAX_PROBES * GI_VISIBILITY_TEXELS * GI_VISIBILITY_TEXELS * 4,
                ),
                GI_VISIBILITY_TEXELS * GI_VISIBILITY_TEXELS * 4,
            ),
            // Coleta final na tela: por sonda de tela, posição e normal, a irradiância do quadro de cada geração e, por
            // raio, a direção e o peso da amostragem mista (T051), depois o mapa fino de cada ladrilho e o texel fino de
            // cada vaga das sondas extras (T058) — o histórico, de 3 + gerações vec4f por sonda, é o canal temporal
            // `GlobalIllumination.screenHistory`.
            // Por último, a mudança da irradiância de cada geração da sonda medida nos acertos guardados (spec 042).
            wordBuffer(
                'gi_probes:screenWork',
                (this.screenProbes(sizes) * (2 + 2 * sizes.bounces + sizes.screenRays / 2)
                    + 3 * sizes.tilesX * sizes.tilesY
                    + sizes.adaptive)
                    * 16,
            ),
            // Os acertos guardados das sondas de tela (spec 042): estado entre quadros, uma série por páginas com uma
            // página por sonda (o cabeçalho e os raios; a validade é o carimbo e a época da série das sondas, gravados
            // nela).
            paged(
                wordBuffer(
                    'gi_probes:screenKept',
                    Math.max(1, this.screenProbes(sizes)) * this.keptWords(sizes) * 4,
                ),
                this.keptWords(sizes) * 4,
            ),
            // O contador das vagas das sondas extras ocupadas no quadro (T058).
            wordBuffer('gi_probes:screenAdaptCount', 16),
            // Os argumentos dos despachos indiretos das sondas de tela: por sonda e por raio (T058).
            wordBuffer('gi_probes:screenArgs', 32, 'indirect'),
            // A luz direta nos acertos da onda, os fatores do fechamento, a luz espalhada pelos meios no trecho, a dos
            // pontos de luz na origem e o ponto de luz refletida escolhido nela (seis vec4f, o `GI_WAVE_LIGHT_WORDS` do
            // WGSL), por raio da rodada (spec 034 T078, T058; spec 042 R9).
            wordBuffer('gi_probes:waveDirect', this.waveRays(sizes) * 96),
            // A amostra do espalhamento dos meios no trecho de cada raio e, no acerto guardado, o ponto de luz
            // refletida escolhido então (três vec4f, o `GI_WAVE_SCATTER_WORDS` do WGSL; T058; spec 042).
            wordBuffer('gi_probes:waveScatter', this.waveRays(sizes) * 48),
            // A histerese de cada sonda atualizada no quadro (spec 034, T049).
            wordBuffer('gi_probes:hysteresis', Math.max(4, sizes.updated) * 4),
            // O filtro à-trous das sondas de tela: duas metades de ida e volta, vec4f por sonda (T054).
            wordBuffer('gi_probes:screenFilter', Math.max(1, this.screenProbes(sizes)) * 2 * 16),
            // O cache de irradiância nas superfícies (T059): estado entre quadros, o índice e os valores, séries por
            // páginas (uma página por célula; a validade é a época da série das sondas, gravada na célula).
            paged(
                wordBuffer('gi_probes:cache', GI_CACHE_CELLS * GI_CACHE_WORDS * 4),
                GI_CACHE_WORDS * 4,
            ),
            paged(
                wordBuffer('gi_probes:cacheData', GI_CACHE_CELLS * GI_CACHE_DATA * 16),
                GI_CACHE_DATA * 16,
            ),
            // As células do cache do quadro (a contagem e a lista) e a média dos raios delas por rebatimento.
            wordBuffer('gi_probes:cacheList', (sizes.cacheBudget + 1) * 4),
            wordBuffer('gi_probes:cacheFresh', Math.max(1, sizes.cacheBudget) * sizes.bounces * 16),
        ];
    }

    /** Os buffers que a C2 alocou para as sondas (ou `undefined` antes do primeiro dimensionamento). */
    private get buffers(): Buffers | undefined {
        const sizes = this.sizes;
        if (sizes === undefined) return undefined;
        const of = (name: string): StorageBufferSpec =>
            this.resources.bufferOf(this.work.work, `gi_probes:${name}`) as StorageBufferSpec;
        return {
            sizes,
            rays: of('rays'),
            generations: of('generations'),
            radiance: of('radiance'),
            visibility: of('visibility'),
            screenWork: of('screenWork'),
            screenKept: of('screenKept'),
            waveDirect: of('waveDirect'),
            waveScatter: of('waveScatter'),
            hysteresis: of('hysteresis'),
            screenFilter: of('screenFilter'),
            screenAdaptCount: of('screenAdaptCount'),
            cache: of('cache'),
            cacheData: of('cacheData'),
            cacheList: of('cacheList'),
            cacheFresh: of('cacheFresh'),
            screenArgs: this.resources.bufferOf(
                this.work.work,
                'gi_probes:screenArgs',
            ) as IndirectBufferSpec,
        };
    }

    /** Os tamanhos, as ligações, o que vem da cena e o plano do despacho, quando um evento marca o estágio. */
    private prepare(c: Ctx, changed: boolean): void {
        this.setupDirty = false;
        this.plan = undefined;
        this.writtenChanged = changed;
        if (this.unsupported) return;
        const gi = c.bound.slots.gi.resource as GlobalIllumination;
        const d = gi.data;
        try {
            gi.validate();
        } catch (e) {
            console.warn(
                `[GlobalIllumination] ${(e as Error).message} — mantidos os valores anteriores.`,
            );
            return;
        }
        const storageLimit = this.core.capabilities().limits.maxStorageBuffersPerShaderStage;
        if (storageLimit !== undefined && storageLimit < STORAGE_BINDINGS_NEEDED) {
            this.unsupported = true;
            this.events.emit('globalIlluminationUnsupported', {
                reason: `o dispositivo liga menos de ${STORAGE_BINDINGS_NEEDED} buffers de storage por estágio`,
            });
            return;
        }
        // As luzes nos acertos: o pool existe mesmo sem nenhuma luz na cena (só emissores ou só o céu).
        this.resources.ensurePool(Light.frameSchema, true);
        const views = (
            [
                'irradiance',
                'radiance',
                'visibility',
                'probeTexture',
                'screenProbe',
                'screenIrradiance',
            ] as const
        ).map((id) => c.bound.slots.gi.textureViewOf(id));
        if (views.some((v) => v === undefined)) {
            // Os atlas ainda por alocar: tenta de novo no próximo quadro.
            this.setupDirty = true;
            return;
        }
        const probes = GI_GRID[0] * GI_GRID[1] * GI_GRID[2] * d.cascades;
        const canvas = this.targetSize();
        const updated = Math.min(probes, Math.max(1, Math.ceil(probes * d.probeFraction)));
        const kept = Math.min(GI_SCREEN_KEPT, d.screenRays);
        const cacheRays = Math.min(GI_CACHE_RAYS, Math.max(2, d.screenRays / 2));
        // As sondas de tela que a onda dos raios comporta: o registro de cada raio numa ligação de storage do
        // adaptador, descontados os raios das sondas do mundo, do cache e dos pontos de luz. Acima disso o ladrilho
        // dobra, e as vagas das sondas extras ficam com o que sobra (em 4K no perfil alto a onda inteira pediria 4,7 GB).
        const limits = this.core.capabilities().limits;
        const binding = Math.min(
            limits.maxStorageBufferBindingSize ?? 134_217_728,
            limits.maxBufferSize ?? 268_435_456,
        );
        const room = Math.max(
            1,
            Math.floor(
                (Math.floor(binding / RayWaveEntrySchema.stride)
                    - this.waveFixedRays(updated * d.raysPerProbe, GI_CACHE_BUDGET * cacheRays))
                    / (d.screenRays + kept),
            ),
        );
        const tilesOf = (side: number): [number, number] =>
            canvas === undefined
                ? [0, 0]
                : [
                      Math.max(1, Math.ceil(canvas.width / side)),
                      Math.max(1, Math.ceil(canvas.height / side)),
                  ];
        let tile = screenTile(d.screenTile, canvas?.height ?? 1080);
        while (tilesOf(tile)[0] * tilesOf(tile)[1] > room) tile *= 2;
        const [tilesX, tilesY] = tilesOf(tile);
        // As sondas extras a meio ladrilho quando ele cabe nas texturas (meio ladrilho de pelo menos o menor): vagas
        // para metade dos ladrilhos.
        const refine = tile / 2 >= GI_SCREEN_TILE_MIN ? 2 : 1;
        const sizes: Sizes = {
            probes,
            updated,
            rays: d.raysPerProbe,
            bounces: d.bounces,
            tilesX,
            tilesY,
            tile,
            screenRays: d.screenRays,
            kept,
            refine,
            adaptive:
                refine === 2
                    ? Math.min(Math.ceil((tilesX * tilesY) / 2), room - tilesX * tilesY)
                    : 0,
            // A vaga do cache: o trabalho dele acompanha o das sondas de tela (T059) — a fração delas por quadro divide a
            // vaga na GPU (`gi_cache_budget`), inteira só na janela de resposta a uma luz ou à cena que mudou (T060e). Na
            // qualidade média, 2048 células com 8 raios fora da janela — com o orçamento inteiro, os raios dele custavam
            // 0,6 ms a 1280 × 720, metade do traçado das sondas de tela; com 4 raios, o bloco baixo da caixa de Cornell
            // média ia de −1 a −8 % conforme a rodada.
            cacheBudget: GI_CACHE_BUDGET,
            cacheRays,
        };
        // O histórico das sondas de tela (o canal): uma fatia de 3 + gerações vec4f por sonda (as dos ladrilhos e as vagas
        // das extras) e o mapa fino de cada ladrilho; os raios das sondas do mundo também o leem (a luz das superfícies
        // visíveis), com ou sem a coleta final.
        gi.reserveScreenHistory(
            this.screenProbes(sizes) * (SCREEN_HISTORY_FIXED + sizes.bounces)
                + (refine === 2 ? sizes.tilesX * sizes.tilesY : 0),
            this,
        );
        this.reservedIn = gi;
        this.resources.ensureAllocated(gi, 'screenHistory');
        const sameSizes =
            this.buffers !== undefined
            && (Object.keys(sizes) as (keyof Sizes)[]).every(
                (k) => sizes[k] === this.buffers!.sizes[k],
            );
        const sameViews = views.every((v, k) => v === this.atlases[k]);
        if (!sameSizes || !sameViews) {
            if (!sameSizes) {
                this.allocate(sizes);
                // Os acúmulos realocados (zerados): o histórico de toda sonda recomeça pela série.
                c.bound.slots.giProbes.invalidate();
            }
            this.atlases = views;
            this.bind(c, views as TextureViewSpec[]);
            if (!this.prepared) {
                for (const p of FIXED) c.prepare(p);
                c.prepare(FRAME_ORIGIN);
                this.prepared = true;
            }
        }
        // A câmera ativa é do uniform dela (`active_camera`): o estágio só vê se há uma.
        const camera = c.bound.slots.camera;
        if (camera !== undefined && !this.cameraPrepared) {
            c.prepare(FRAME_CAMERA);
            this.cameraPrepared = true;
        }
        // O slot da transformação da câmera ativa: escrevê-la não muda a luz da cena (`sceneWrite`).
        const cameraId =
            camera === undefined ? undefined : this.world.entityIdOfResource(camera.resource);
        this.cameraTransform =
            cameraId === undefined ? undefined : c.bound.slots.transforms?.slotOf(cameraId);
        this.emitters = (c.bound.slots.rays.resource as RayScene).data.emitterCount;
        this.syncTrace(c, c.bound.slots.rays.resource as RayScene);
        this.screenActive =
            d.enabled && d.lightPath && d.screenGather && camera !== undefined && sizes.tilesX > 0;
        this.writeParams(
            gi,
            sizes,
            changed,
            c.bound.slots.caustics?.resource as Caustics | undefined,
        );
        // Desligada pela autoria ou nos caminhos de luz do `Renderer` (T079): nada roda.
        this.active = d.enabled && d.lightPath;
        // O que o `dispatch` grava; com algum pipeline ainda por ficar pronto (ou os kernels da revisão por anunciar),
        // o estágio segue marcado.
        this.plan = this.buildPlan(c, sizes, camera !== undefined);
        if (this.plan === undefined || this.announcedRevision !== this.materialRevision)
            this.setupDirty = true;
    }

    /** Os buffers nos tamanhos dados: a C2 os realoca (o histórico das sondas recomeça). */
    private allocate(sizes: Sizes): void {
        this.sizes = sizes;
        this.work.work.refresh();
    }

    /** Liga os buffers privados e as saídas dos atlas. */
    private bind(c: Ctx, views: readonly TextureViewSpec[]): void {
        const b = this.buffers!;
        c.bind(
            new Map<WgslResource, BindingSource>([
                [R.rays, b.rays],
                [R.raysRead, b.rays],
                [R.generations, b.generations],
                [R.generationsRead, b.generations],
                [R.radianceMap, b.radiance],
                [R.radianceMapRead, b.radiance],
                [R.probeHysteresis, b.hysteresis],
                [R.screenFilter, b.screenFilter],
                [R.screenFilterStep, this.filterSteps.source()],
                [R.visibilityMap, b.visibility],
                [R.visibilityMapRead, b.visibility],
                [R.irradianceOut, views[0]!],
                [R.radianceOut, views[1]!],
                [R.visibilityOut, views[2]!],
                [R.probeOut, views[3]!],
                [R.screenProbeOut, views[4]!],
                [R.screenIrradianceOut, views[5]!],
                [R.screenWork, b.screenWork],
                [R.screenWorkRead, b.screenWork],
                [R.screenKept, b.screenKept],
                [R.screenAdaptCount, b.screenAdaptCount],
                [R.screenArgs, b.screenArgs],
                [R.waveDirect, b.waveDirect],
                [R.waveDirectRead, b.waveDirect],
                [R.waveScatter, b.waveScatter],
                [R.waveScatterRead, b.waveScatter],
                [R.cache, b.cache],
                [R.cacheData, b.cacheData],
                [R.cacheDataRead, b.cacheData],
                [R.cacheList, b.cacheList],
                [R.cacheListRead, b.cacheList],
                [R.cacheFresh, b.cacheFresh],
                [R.cacheFreshRead, b.cacheFresh],
            ]),
        );
    }

    /**
     * Os pontos de luz refletida do quadro (spec 042): com luzes no pool e a coleta final na tela (quem os junta são os
     * raios das sondas de tela e das células do cache).
     */
    private reflectedPoints(): number {
        const lights = this.resources.poolCount(Light.schema.name);
        return this.screenActive && lights > 0 ? GI_REFLECTED_POINTS : 0;
    }

    /** Sondas de tela: as dos ladrilhos e as vagas das extras (T058). */
    private screenProbes(sizes: Sizes): number {
        return sizes.tilesX * sizes.tilesY + sizes.adaptive;
    }

    /** Palavras da página de uma sonda nos acertos guardados: o cabeçalho e os raios. */
    private keptWords(sizes: Sizes): number {
        return GI_KEPT_HEAD + sizes.kept * (GI_KEPT_RAY + 3 * sizes.bounces);
    }

    /**
     * Registros da onda: os raios das sondas do mundo, os do cache de irradiância nas superfícies, os pontos de luz (o
     * teto dos das superfícies emissoras, os de luz refletida e os de então), os acertos guardados das sondas de tela e
     * os raios delas (uma rodada, spec 034 T078, T059; spec 042 R9).
     */
    private waveRays(sizes: Sizes): number {
        return Math.max(
            1,
            this.waveFixedRays(sizes.updated * sizes.rays, sizes.cacheBudget * sizes.cacheRays)
                + this.screenProbes(sizes) * (sizes.screenRays + sizes.kept),
        );
    }

    /** Os registros da onda que não são das sondas de tela: os raios das sondas do mundo, os do cache e os pontos de luz. */
    private waveFixedRays(world: number, cache: number): number {
        return world + cache + GI_EMITTER_POINTS + 2 * GI_REFLECTED_POINTS;
    }

    /**
     * A onda dos raios (refeita quando os raios crescem) e os kernels de material por classe da revisão das funções
     * `material` da estrutura de raios; os kernels dos raios na primeira vez.
     */
    private syncTrace(c: Ctx, scene: RayScene): void {
        const rays = this.waveRays(this.buffers!.sizes);
        if (this.wave.capacity < rays || scene.materialRevision !== this.materialRevision) {
            const first = this.materialRevision < 0;
            this.materialRevision = scene.materialRevision;
            const w = this.wave.ensure(rays, scene.materialFunctions, scene.materialRevision);
            if (w.bindings !== undefined) c.bind(w.bindings);
            for (const id of w.released) c.release(id);
            for (const p of w.pipelines) c.prepare(p);
            if (first) for (const p of TRACES) if (p !== WAVE_DIRECT) c.prepare(p);
        }
        // O kernel da luz direta com os orçamentos do transporte nas constantes: outro quando eles mudam.
        const d = (c.bound.slots.gi.resource as GlobalIllumination).data;
        const key = `${d.scatterSamples}.${d.exactLights}.${d.lightCandidates}`;
        if (key !== this.budgetKey) {
            if (this.budgetKey !== '') c.release(this.traceIds[WAVE_DIRECT_INDEX]!);
            this.budgetKey = key;
            const id = `${WAVE_DIRECT.id}:${key}`;
            this.traceIds[WAVE_DIRECT_INDEX] = id;
            c.prepare({
                ...WAVE_DIRECT,
                id,
                constants: {
                    GI_SCATTER_SAMPLES: d.scatterSamples,
                    RAY_EXACT_LIGHTS: d.exactLights,
                    RAY_LIGHT_CANDIDATES: d.lightCandidates,
                },
            });
        }
        this.announceReady(c);
    }

    /** Emite `globalIlluminationReady` quando os kernels da revisão em uso (e os fixos) ficam prontos pela primeira vez. */
    private announceReady(c: Ctx): void {
        const revision = this.materialRevision;
        if (revision < 0 || revision === this.announcedRevision) return;
        const ids = [...this.traceIds, ...FIXED_IDS];
        if (!ids.every((id) => c.bound.pipelines.get(id)?.ready === true)) return;
        if (!this.wave.ready(c.bound) || !this.wave.shadeReady(c.bound)) return;
        this.announcedRevision = revision;
        this.events.emit('globalIlluminationReady', { revision });
    }

    /**
     * O que vem da cena nos parâmetros (`params`): a grade, o espaçamento das sondas (`cascade0.w`; com o centro da
     * autoria, ele em `cascade0.xyz` e `extra.y` = 1), os raios por sonda e as sondas atualizadas, o ajuste, os
     * rebatimentos, a marca da cena mudada pela CPU no quadro (`bounces.z`, a entrada da série da mudança), as luzes, as
     * sondas de tela e o cache. As cascatas, o rodízio, a rotação e o tempo são do kernel; a contagem de quadros da série
     * (`rays.y`) é repassada a cada quadro. Escrito só quando muda — a escrita envia o recurso, e o envio marca o
     * estágio de novo.
     */
    private writeParams(
        gi: GlobalIllumination,
        sizes: Sizes,
        changed: boolean,
        caustics: Caustics | undefined,
    ): void {
        const d = gi.data;
        // Os passes do filtro à-trous: o passo, a metade lida, a escrita e o último (escreve a textura do desenho).
        FILTER_STEPS.forEach((step, k) => {
            this.filterSteps.write(k, {
                step: [step, k % 2, (k + 1) % 2, k === FILTER_STEPS.length - 1 ? 1 : 0],
            });
        });
        this.filterSteps.flush(FILTER_STEPS.length);
        const canvas = this.targetSize();
        const centered = d.center.length >= 3;
        const coarsest = d.probeSpacing * 2 ** (d.cascades - 1);
        const record: Record<string, number[]> = {
            grid: [GI_GRID[0], GI_GRID[1], GI_GRID[2], d.cascades],
            // Do kernel: o canto de cada cascata. Daqui: o centro da autoria (se dado) e o espaçamento das sondas.
            cascade0: [
                centered ? (d.center[0] ?? 0) : 0,
                centered ? (d.center[1] ?? 0) : 0,
                centered ? (d.center[2] ?? 0) : 0,
                d.probeSpacing,
            ],
            cascade1: [0, 0, 0, 0],
            cascade2: [0, 0, 0, 0],
            cascade3: [0, 0, 0, 0],
            // A contagem de quadros da série (y) é repassada a cada quadro; a primeira sonda do rodízio (z), do kernel.
            rays: [sizes.rays, 0, 0, sizes.updated],
            tuning: [d.hysteresis, NORMAL_BIAS, VIEW_BIAS, coarsest * GI_GRID[0] * 1.5],
            // As cáusticas ativas na cena (o `Caustics` ligado): as sondas não leem o especular direto de vidro e metal
            // liso. A cena mudada pela CPU no quadro (z): a entrada do quadro para a série da mudança (`gi_change`).
            bounces: [
                sizes.bounces,
                d.enabled && d.lightPath ? 1 : 0,
                changed ? 1 : 0,
                caustics?.enabled === true ? 1 : 0,
            ],
            // Do kernel: a rotação dos raios do quadro e o tempo simulado (`extra.w`).
            rotation0: [0, 0, 0, 0],
            rotation1: [0, 0, 0, 0],
            rotation2: [0, 0, 0, 0],
            extra: [1, centered ? 1 : 0, 0, 0],
            // As luzes do pool, os pontos de luz do quadro (os das superfícies emissoras e os de luz refletida; spec
            // 042, R9) e, deles, os de luz refletida (w). Em z, do kernel da mudança: a luz mudando com a cena parada.
            counts: [
                this.resources.poolCount(Light.schema.name),
                giEmitterPoints(this.emitters) + this.reflectedPoints(),
                0,
                this.reflectedPoints(),
            ],
            screen: [sizes.tilesX, sizes.tilesY, sizes.screenRays, sizes.kept],
            screen1: [
                Math.round(1 / d.screenFraction),
                sizes.refine,
                this.screenActive ? 1 : 0,
                sizes.adaptive,
            ],
            screenSize: [canvas?.width ?? 1, canvas?.height ?? 1, sizes.tile, d.hysteresis],
            cache: [GI_CACHE_CELLS, sizes.cacheBudget, sizes.cacheRays, this.screenActive ? 1 : 0],
            // A célula mais fina com um quarto do espaçamento das sondas; dobra além de 64 lados da câmera.
            cacheSize: [d.probeSpacing * CACHE_CELL, CACHE_LOD, 0, 0],
        };
        this.inputs = this.resources.bufferOf(gi, 'params');
        const text = JSON.stringify(record);
        if (text === this.written) return;
        if (this.inputs === undefined) {
            this.setupDirty = true;
            return;
        }
        this.written = text;
        d.params = [record];
        // Na GPU já neste quadro (o envio do recurso é do quadro seguinte): a entrada do kernel.
        this.resources.writeNow(gi, 'params', GlobalIllumination.schema.pack(record));
        // O uniforme dos shaders só antes do primeiro registro do kernel: as cascatas em volta da origem e a rotação
        // identidade (quem lê antes deste estágio no quadro segue depois com o registro do quadro anterior, inteiro).
        const target = this.resources.bufferOf(gi, 'frameParams');
        if (target !== undefined && target !== this.seeded) {
            this.seeded = target;
            const corner = (k: number): number[] => {
                const spacing = d.probeSpacing * 2 ** k;
                return [-GI_GRID[0] / 2, -GI_GRID[1] / 2, -GI_GRID[2] / 2, spacing];
            };
            this.resources.writeNow(
                gi,
                'frameParams',
                GlobalIllumination.schema.pack({
                    ...record,
                    cascade0: corner(0),
                    cascade1: corner(1),
                    cascade2: corner(2),
                    cascade3: corner(3),
                    rotation0: [1, 0, 0, 0],
                    rotation1: [0, 1, 0, 0],
                    rotation2: [0, 0, 1, 0],
                }),
            );
        }
    }

    /**
     * Um envio de pool muda a cena para o cache? Não as câmeras nem a transformação da câmera ativa (andar com a câmera
     * não muda a luz das superfícies).
     */
    private sceneWrite(poolKey: string, ranges: readonly (readonly [number, number])[]): boolean {
        // As luzes têm a tolerância delas (`gi_change`): o sol que anda devagar escreve o pool a cada quadro.
        if (CAMERA_POOLS.has(poolKey) || poolKey === Light.schema.name) return false;
        const camera = this.cameraTransform;
        if (poolKey === Transform.schema.name && camera !== undefined)
            return ranges.some(([first, count]) => first !== camera || count !== 1);
        return true;
    }
}

/** Pools das câmeras: escrevê-los não muda a luz da cena. */
const CAMERA_POOLS: ReadonlySet<string> = new Set([
    Camera.schema.name,
    Camera.matricesSchema.name,
    CameraRecordSchema.name,
    CameraInstanceSchema.name,
]);

/** O buffer como série por páginas de `record` bytes por página. */
function paged(desc: GPUDescriptor, record: number): GPUDescriptor {
    return { ...desc, history: { depth: 1, pages: { record } } };
}
