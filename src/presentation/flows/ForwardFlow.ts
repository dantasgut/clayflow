import {
    previousSourceOfDescriptor,
    sourceOfDescriptor,
} from '../../scene/consumers/strategies/sourceOfDescriptor';
import { VirtualTextures } from '../../elements/material/virtual/VirtualTextures';
import { areaShadowReadSlots } from '../../elements/lighting/areaShadow/shaders';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import type { EntityId } from '../../scene/world/EntityId';
import type {
    EngineCore,
    Frame,
    IndexBufferSpec,
    IndirectBufferSpec,
    RenderPass,
    RenderTarget,
    StorageBufferSpec,
    TextureViewSpec,
    UniformBufferSpec,
    VertexBufferSpec,
} from '../../scene/contracts/gpu';
import type { ChannelInfo, ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { ForwardWorkSchema } from './renderSchemas';
import { FlowWork } from '../../scene/flows/FlowWork';
import { InstancedPiece, InstancePieceSchema } from '../../elements/geometry/InstancedPiece';
import { SetCountSchema, SET_COUNT_DRAW_OFFSET } from '../../scene/graph/SetCountSchema';
import type {
    BindingKey,
    BindingSource,
    BoundFlow,
    PreparedRender,
    TransitionContext,
} from '../../scene/flows/FlowBinding';
import { sameBindGroup } from '../../scene/flows/FlowBinding';
import { ExtensionPipelines, type PipelineVariant } from '../../scene/flows/ExtensionPipelines';
import type { BindGroupSpec } from '../../scene/contracts/gpu';
import { BINDING_FREQUENCIES, type WgslResource } from '../../scene/shaders/WgslResource';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { RenderFlow } from '../../scene/flows/RenderFlow';
import {
    slot,
    type ChannelSlot,
    type EntitiesSlot,
    type EntityEntry,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type TargetSlot,
    type TextureSlot,
    type WorkSlot,
} from '../../scene/flows/slots';
import { TemporalAntialiasing } from '../../elements/scene/TemporalAntialiasing';
import type { World } from '../../scene/world/World';
import { Geometry } from '../../elements/geometry/Geometry';
import { SurfaceDiffSchema } from '../../elements/geometry/SurfaceSchemas';
import { VertexAttributesSchema } from '../../elements/geometry/VertexAttributesSchema';
import { Material } from '../../elements/material/Material';
import { forwardInstanced } from '../../elements/material/shaders';
import { ForwardFrameParamsSchema } from '../../elements/material/forwardSchemas';
import {
    drawVisibleResource,
    forwardFrameResource,
    instancePieceResource,
    instanceWorldsReadResource,
    pointVerticesResource,
    pointPreviousVerticesResource,
    surfaceDiffReadResource,
    vertexAttributesReadResource,
    wireEdgesResource,
    wireVerticesResource,
} from '../../elements/material/renderResources';
import { Camera } from '../../elements/scene/Camera';
import { Transform } from '../../elements/scene/Transform';
import { renderableRecord, RenderInstanceSchema } from '../../elements/scene/Renderable';
import { FrameTargets } from '../app/FrameTargets';
import { bindPoints } from '../../scene/shaders/bindPoints';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import { Time } from '../../scene/time/Time';
import { CameraFunction } from '../../elements/extension/CameraFunction';
import {
    forwardBackground,
    forwardCameraAdapter,
    forwardCameraClip,
    forwardReflectionRequest,
    forwardRefractionRequest,
    forwardSubsurfaceApply,
    forwardSubsurfaceGather,
    forwardSubsurfaceIrradiance,
    subsurfaceResources,
    transmissionResources,
} from '../../elements/material/shaders';
import {
    Subsurface,
    SUBSURFACE_IRRADIANCE_FORMAT,
} from '../../elements/lighting/subsurface/Subsurface';
import {
    Refraction,
    REFRACTION_REFLECTANCE_FORMAT,
    REFRACTION_REQUEST_FORMAT,
} from '../../elements/lighting/refraction/Refraction';
import { RayScene } from '../../elements/raytrace/RayScene';
import { LOBES, TRANSMISSIVE_LOBES } from '../../elements/material/pbr/lobes';
import { LIGHT_FORMAT } from '../app/FrameTargets';
import {
    CULL_DIRECT,
    CULL_MEASURE,
    CULL_SETTLE,
    DRAW_CULL_HZB,
    DRAW_CULL_STATS,
    DrawCulling,
    type CullGroup,
    type CullRecord,
} from './DrawCulling';
import { MaterialFunction } from '../../elements/extension/MaterialFunction';
import {
    forwardMaterial,
    forwardMaterialAdapter,
    materialPoint,
} from '../../elements/material/point/shaders';
import { SCENE_BACKGROUND_COLOR } from '../../elements/scene/points/lighting';

const CLEAR_COLOR: readonly [number, number, number, number] = [...SCENE_BACKGROUND_COLOR, 1.0];

const VERTEX_LAYOUT = [
    {
        arrayStride: 32,
        stepMode: 'vertex' as const,
        attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' as const },
            { shaderLocation: 1, offset: 12, format: 'float32x3' as const },
            { shaderLocation: 2, offset: 24, format: 'float32x2' as const },
        ],
    },
];

/**
 * Desenho pelos buffers de vértice: o mesmo layout e, no buffer 1, a posição do vértice no fim do quadro anterior (spec 043:
 * a fatia anterior da série dos vértices que a GPU reescreve; nas outras, os próprios vértices).
 */
const SURFACE_VERTEX_LAYOUT = [
    ...VERTEX_LAYOUT,
    {
        arrayStride: 32,
        stepMode: 'vertex' as const,
        attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x3' as const }],
    },
];

/** Onde o forward desenha a cor: a cor da cena (`FrameTargets`, lida pelo pós) ou direto no canvas. */
export type ForwardOutput = 'scene' | 'canvas';

/** Slots do render principal. */
export interface ForwardSlots extends SlotMap {
    /** Câmera ativa: o seu slot em `cameras` vai nos parâmetros do quadro. */
    readonly camera: SingletonSlot<false>;
    /** Pool `CameraMatrices` (grupo 0), produzido na GPU pelo estágio de câmera. */
    readonly cameras: PoolSlot<false>;
    /** Pool `WorldTransform` (grupo 1, matriz de mundo pelo `transformSlot` do registro). */
    readonly world: PoolSlot<false>;
    /**
     * Entidades desenhadas (geometria + material + transform), com o registro `Renderable` e os grupos de instâncias
     * por (geometria, shader do material, orientação) mantidos pela C2.
     */
    readonly renderables: EntitiesSlot;
    /** Pool da geometria diferencial das superfícies (spec 010; opcional). */
    readonly diffs: PoolSlot<true>;
    /** Os atributos por vértice das geometrias de grafo (spec 049). */
    readonly vertexAttributes: PoolSlot<true>;
    /** Cor dos `FrameTargets` (com pós) ou o canvas; profundidade dos `FrameTargets`. */
    readonly target: TargetSlot;
    /** Câmeras com `CameraFunction` (projeção de ponto da câmera ativa, spec 009). */
    readonly cameraFunctions: EntitiesSlot;
    /** Relógio da cena (tempo das funções `material`; opcional). */
    readonly time: SingletonSlot<true>;
    /** Os alvos da cena (o passe de profundidade, spec 033; opcional). */
    readonly targets: SingletonSlot<true>;
    /** Vetores de movimento (`FrameTargets.motion`, spec 034; sem MSAA). */
    readonly motion: TextureSlot<true>;
    /** A luz que chega a cada pixel (`FrameTargets.light`, spec 034; sem MSAA): escrita pelo passe principal. */
    readonly light: TextureSlot<true>;
    /** Antisserrilhado da cena: o passe de movimento vale com o modo temporal. */
    readonly antialiasing: SingletonSlot<true>;
    /**
     * Refração traçada (spec 034): com ela, os transmissivos marcam o pedido por pixel depois dos opacos (o traçado e a
     * composição desenham a cor deles); sem ela, não desenham.
     */
    readonly refraction: SingletonSlot<true>;
    /**
     * A estrutura de raios da cena (spec 011, T114): com ela e o reflexo ligado na `Refraction`, os opacos com lobo
     * especular marcam o pedido de reflexo nos pixels em que o lobo é liso; sem ela, o lobo fica com a luz indireta.
     */
    readonly rays: SingletonSlot<true>;
    /**
     * Espalhamento sob a superfície (spec 011, T113): com ele, as entidades com o lobo de subsuperfície guardam a luz que
     * entra e a difundem sobre a cor depois do passe principal; sem ele, o lobo responde só no ponto.
     */
    readonly subsurface: SingletonSlot<true>;
    /** O espaço de trabalho do passe: parâmetros do quadro, substituto da geometria diferencial, o descarte (spec 039). */
    readonly work: WorkSlot<ForwardWork>;
    /** As séries do descarte (spec 034, T060d; no trabalho): a hierarquia de profundidade e as medidas da oclusão. */
    readonly hzb: ChannelSlot<true>;
    readonly cullStats: ChannelSlot<true>;
    /** A sombra de área do quadro anterior (canais temporais): ela é traçada depois do desenho. */
    readonly areaShadowPoint: ChannelSlot<true>;
    readonly areaShadowOutput: ChannelSlot<true>;
    readonly areaShadowOutputB: ChannelSlot<true>;
}

/** Id dos parâmetros do quadro no trabalho. */
const FRAME_PARAMS = 'forward_frame_params';
/** Id do substituto do pool `SurfaceDiff` no trabalho. */
const DUMMY_DIFF = 'forward_surface_diff_dummy';
/** Id do substituto do pool `VertexAttributes` no trabalho. */
const DUMMY_ATTRIBUTES = 'forward_vertex_attributes_dummy';

/**
 * Resource de trabalho do `ForwardFlow` (spec 039): `ForwardFrameParams` e o substituto do pool `SurfaceDiff` (nenhuma
 * superfície com geometria diferencial); o descarte pela GPU (`DrawCulling`, spec 034 T060d) declara as partes dele.
 */
class ForwardWork extends FlowWork {
    static readonly schema = ForwardWorkSchema;

    constructor() {
        super();
        this.use({
            descriptors: (): readonly GPUDescriptor[] => [
                // Escritos da CPU só quando mudam (`writeNow`), cada um por si.
                {
                    id: FRAME_PARAMS,
                    role: 'uniform',
                    schema: ForwardFrameParamsSchema,
                    upload: 'never',
                },
                { id: DUMMY_DIFF, role: 'storage-rw', schema: SurfaceDiffSchema, upload: 'never' },
                {
                    id: DUMMY_ATTRIBUTES,
                    role: 'storage-rw',
                    schema: VertexAttributesSchema,
                    upload: 'never',
                },
            ],
        });
    }
}

/**
 * Chave do grupo de desenho de uma entidade: geometria (chave de conteúdo — a mesma cópia na GPU), shader do material
 * (pipeline), topologia do material (spec 008) e, em triângulos, a orientação das faces (escala espelhada). Geometria
 * sem chave de conteúdo é própria da entidade.
 */
export function forwardGroupKey(entry: EntityEntry): string {
    const geometry = entry.get(Geometry).contentKey ?? `entity:${entry.entityId}`;
    const material = entry.get(Material);
    const shader = material.getPipelineDescriptors()[0]?.id ?? '';
    const topology = material.topology;
    const face = topology !== 'triangle-list' ? '-' : entry.get(Transform).mirrored ? 'cw' : 'ccw';
    // Função `material` (spec 009): outro pipeline — outro grupo, por código.
    const fn = materialFunctionOf(entry);
    const program = fn === undefined ? '' : `|${fn.module.name}`;
    return `${geometry}|${shader}|${topology}|${face}${program}`;
}

/**
 * Variante de uma função `material` sobre o pipeline base de uma entidade: as duas orientações (a `ccw` é a principal),
 * com os pipelines base a que correspondem.
 */
interface MaterialFnVariant extends PipelineVariant {
    readonly base: { readonly ccw: string; readonly cw: string };
    readonly ccw: string;
    readonly cw: string;
    /**
     * Transmissivos (spec 011): fora do passe principal; com a `Refraction` na cena, os pipelines do pedido da refração
     * (spec 034), por orientação.
     */
    readonly transmission?: {
        readonly request?: { readonly ccw: string; readonly cw: string };
    };
    /**
     * Subsuperfície (spec 011, T113), com o `Subsurface` ligado na cena: os pipelines que guardam a luz que entra, os
     * que a difundem pelo perfil e os que somam a luz difundida à cor, por orientação.
     */
    readonly subsurface?: {
        /** A profundidade própria da subsuperfície, antes da luz que entra (spec 042, T080). */
        readonly depth: { readonly ccw: string; readonly cw: string };
        readonly irradiance: { readonly ccw: string; readonly cw: string };
        readonly gather: { readonly ccw: string; readonly cw: string };
        readonly apply: { readonly ccw: string; readonly cw: string };
    };
    /**
     * Reflexo traçado (spec 011, T114), com o reflexo ligado e a estrutura de raios na cena: os pipelines do pedido de
     * reflexo, por orientação.
     */
    readonly reflection?: {
        readonly request: { readonly ccw: string; readonly cw: string };
    };
}

/**
 * A função `material` tem lobo especular ou verniz (spec 011, T114): onde ele é liso, o reflexo é traçado. Os
 * transmissivos ficam de fora (o traçado da refração já segue o lobo refletido deles).
 */
function reflects(fn: MaterialFunction | undefined): boolean {
    return (
        fn !== undefined
        && !isTransmissive(fn)
        && (fn.lobeMask & (LOBES.specular | LOBES.coat)) !== 0
    );
}

/** A função `material` faz da entidade um transmissivo (spec 011): lobo de transmissão, parede fina ou opacidade. */
function isTransmissive(fn: MaterialFunction | undefined): boolean {
    return fn !== undefined && (fn.lobeMask & TRANSMISSIVE_LOBES) !== 0;
}

/** A função `material` tem o lobo de subsuperfície (spec 011, T113): a luz dela é difundida entre os pixels. */
function scatters(fn: MaterialFunction | undefined): boolean {
    return fn !== undefined && (fn.lobeMask & LOBES.subsurface) !== 0;
}

/** Os alvos do `Subsurface` que o desenho grava e lê. */
const SUBSURFACE_TARGETS = ['irradiance', 'local', 'exit', 'depth', 'diffused'] as const;

/** Mistura aditiva na cor, sem tocar o alfa do alvo. */
const ADDITIVE: GPUBlendState = {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
};

/** A `MaterialFunction` da entidade, se tem. */
function materialFunctionOf(entry: EntityEntry): MaterialFunction | undefined {
    return entry.resources.find((r): r is MaterialFunction => r instanceof MaterialFunction);
}

function slotsOf(output: ForwardOutput, work: ForwardWork): ForwardSlots {
    const depth = { schema: FrameTargets.schema, descId: 'depth' };
    // Cor multiamostrada dos alvos (MSAA, spec 008): o passe desenha nela e resolve na cor.
    const samples = { schema: FrameTargets.schema, descId: 'samples' };
    return {
        camera: slot.singleton(Camera.schema),
        cameras: slot.pool(Camera.matricesSchema.name),
        world: slot.pool(Transform.worldSchema.name),
        renderables: slot.entities({
            all: [Geometry, Material, Transform],
            record: renderableRecord,
            groups: {
                schema: RenderInstanceSchema,
                key: forwardGroupKey,
                instance: 'record',
                // Do Transform, só a escala muda a chave (orientação das faces).
                rekeyOn: { [Transform.schema.name]: ['scale'] },
            },
        }),
        diffs: slot.pool(SurfaceDiffSchema.name, { optional: true, access: 'read' }),
        vertexAttributes: slot.pool(VertexAttributesSchema.name, {
            optional: true,
            access: 'read',
        }),
        target: slot.target(
            output === 'scene'
                ? { color: { schema: FrameTargets.schema, descId: 'color' }, depth, samples }
                : { color: 'canvas', depth, samples },
        ),
        cameraFunctions: slot.entities({ all: [Camera, CameraFunction] }),
        time: slot.singleton(Time.schema, { optional: true }),
        targets: slot.singleton(FrameTargets.schema, { optional: true }),
        // Anexos do passe principal, limpos por ele: o desenho é o primeiro a escrevê-los no quadro.
        motion: slot.texture(FrameTargets.schema, 'motion', { optional: true, access: 'write' }),
        light: slot.texture(FrameTargets.schema, 'light', { optional: true, access: 'write' }),
        antialiasing: slot.singleton(TemporalAntialiasing.schema, { optional: true }),
        refraction: slot.singleton(Refraction.schema, { optional: true }),
        rays: slot.singleton(RayScene.schema, { optional: true }),
        subsurface: slot.singleton(Subsurface.schema, { optional: true }),
        work: slot.work(() => work),
        hzb: slot.channel(ForwardWork.schema, DRAW_CULL_HZB, { optional: true }),
        cullStats: slot.channel(ForwardWork.schema, DRAW_CULL_STATS, { optional: true }),
        ...areaShadowReadSlots,
    };
}

type Ctx = TransitionContext<ForwardSlots>;

/** Pipeline por geometria (sprites e arame): o de cor, o de movimento (sprites sem MSAA) e os vértices anteriores ligados. */
/**
 * Um desenho do quadro, montado quando um evento marca o estágio: os nomes dos pipelines (buscados e conferidos na
 * gravação — o motor não avisa quando um perde as fontes), a malha e o desenho (indireto pelo byte dos argumentos, ou
 * direto pelas contagens). `fn` é a variante da função `material` (a base desenha até ela ficar pronta); `projected` e
 * `fnProjected`, as variantes de projeção da câmera por função.
 */
interface DrawStep {
    readonly pipeline: string;
    readonly projected: string | undefined;
    readonly fn: string | undefined;
    readonly fnProjected: string | undefined;
    /** Quads de sprites ou de arame (os vértices são fontes do pipeline): sem malha. */
    readonly quads: boolean;
    readonly vertices: VertexBufferSpec | undefined;
    readonly previous: VertexBufferSpec | undefined;
    /**
     * A série dos vértices (spec 043; a geometria que a GPU reescreve): a fatia atual e a do fim do quadro anterior são
     * buscadas nela a cada gravação — elas giram quando o produtor anuncia a gravação.
     */
    readonly series: ChannelInfo | undefined;
    readonly indices: IndexBufferSpec | undefined;
    readonly offset: number;
    readonly count: number;
    readonly instances: number;
    readonly first: number;
    /**
     * O registro de desenho de uma peça instanciada (spec 049): a quantidade de instâncias vem da GPU, no byte `offset`
     * deste buffer (não do descarte).
     */
    readonly indirect: IndirectBufferSpec | undefined;
}

/** Os pipelines de uma peça instanciada de um grafo de geometria (spec 049): o de cor, o de movimento e o registro. */
interface InstancedPipelines {
    readonly id: string;
    readonly motion: string | undefined;
    readonly draw: IndirectBufferSpec;
    /** O byte do desenho indexado da peça no registro. */
    readonly offset: number;
}

/** Os desenhos de cada passe do quadro (por registro de argumentos: a lista 1, a 2, as duas). */
interface DrawPlan {
    readonly args: IndirectBufferSpec | undefined;
    readonly prepass: boolean;
    readonly depth: readonly (readonly DrawStep[])[];
    readonly color: readonly (readonly DrawStep[])[];
    readonly motion: readonly DrawStep[];
    readonly surfaceMotion: readonly DrawStep[];
    readonly reflection: readonly DrawStep[];
    readonly refraction: readonly DrawStep[];
    readonly irradiance: readonly DrawStep[];
    readonly gather: readonly DrawStep[];
    readonly apply: readonly DrawStep[];
    /** Grupos com pedido de reflexo, com subsuperfície e transmissivos (os passes deles só existem com algum). */
    readonly mirrors: number;
    readonly scattering: number;
    readonly transmissive: number;
}

const NO_DRAWS: readonly DrawStep[] = Object.freeze([]);
/** Sem as listas do descarte prontas, nenhum grupo desenha (os passes limpam e o fundo desenha). */
const NO_PLAN: DrawPlan = Object.freeze({
    args: undefined,
    prepass: false,
    depth: [NO_DRAWS, NO_DRAWS, NO_DRAWS],
    color: [NO_DRAWS, NO_DRAWS, NO_DRAWS],
    motion: NO_DRAWS,
    surfaceMotion: NO_DRAWS,
    reflection: NO_DRAWS,
    refraction: NO_DRAWS,
    irradiance: NO_DRAWS,
    gather: NO_DRAWS,
    apply: NO_DRAWS,
    mirrors: 0,
    scattering: 0,
    transmissive: 0,
});

interface GeometryPipeline {
    readonly id: string;
    users: number;
    readonly geometry: Geometry;
    readonly motion: string | undefined;
}

/** Opções do `ForwardFlow`. */
export interface ForwardFlowOptions {
    /** Onde desenhar a cor. Padrão `'scene'` (o pós-processamento compõe no canvas). */
    readonly output?: ForwardOutput;
    /** Compila os pipelines de material em segundo plano; objetos de um material ainda compilando não são desenhados. */
    readonly preferAsync?: boolean;
    /**
     * Passe de profundidade dos opacos antes da cor (spec 033): cada pixel é sombreado uma vez — o sombreamento caro (a
     * luz rebatida) não paga os fragmentos encobertos. `true` sempre; `false` nunca (sem os pipelines de profundidade);
     * sem valor (o padrão), o dos `FrameTargets` (`depthPrepass`, ligado pelos estágios padrão com a luz rebatida), lido
     * a cada quadro sem recompilar.
     */
    readonly depthPrepass?: boolean;
}

/**
 * O estado do estágio: o modo do desenho — as listas montadas pela GPU (`cull`: o descarte pelo tronco e pela oclusão)
 * ou a lista de todas as instâncias (`direct`: as listas não se pagaram na última medida). Muda só pela tabela de
 * transições, pelas esperas do relógio da cena (`timerElapsed`) e pelas medidas lidas de volta (`readDelivered`).
 */
type DrawMode = 'cull' | 'direct';

/**
 * ForwardFlow — o render principal: desenha as entidades com geometria, material e transform.
 *
 * Tudo vem do que a C2 já alocou, sem objeto de GPU por entidade, pelos recursos declarados dos shaders de material
 * (spec 031): as matrizes das câmeras (`frame`), o mundo, o registro `Renderable` e a lista de instâncias dos grupos
 * (`stage`), o pool do material do shader (`batch`) e, nos sprites e no arame, os vértices da geometria do pipeline
 * (`draw`). A luz, a sombra e a água chegam pelos pontos de cena dos shaders — o estágio não as conhece.
 *
 * Um desenho por grupo de instâncias (spec 007): entidades com a mesma geometria (mesmo conteúdo), o mesmo shader de
 * material e a mesma orientação de faces saem numa chamada `draw.indexed(índices, instâncias, 0, 0, início do
 * grupo)`; os grupos são mantidos pela C2 por eventos, e a gravação não percorre entidades. Os grupos 0, 1 e 3 são
 * religados só quando mudam (por frequência); pipeline e material só quando o pipeline muda. Um pipeline
 * por shader de material e orientação de faces (escala espelhada ⇒ `frontFace: 'cw'`), preparado numa transição
 * quando o material entra na cena. Recursos privados (parâmetros do quadro, substituto da geometria diferencial) são
 * religados em transições.
 */
export class ForwardFlow extends RenderFlow<ForwardSlots, DrawMode> {
    readonly type = 'ForwardFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.resource(Geometry, 'vertices'),
        use.resource(Geometry, 'indices'),
        use.resource(Geometry, 'wireEdges'),
        use.resource(Geometry, 'indirect'),
        // O pedido de refração e a máscara dos reflexos: limpos e desenhados aqui, antes do traçado.,
        use.descriptor(Refraction.schema, 'request', { access: 'write' }),
        use.descriptor(Refraction.schema, 'requestDepth', { access: 'write' }),
        use.descriptor(Refraction.schema, 'reflectance', { access: 'write' }),
        // Se o traçado produz a radiância: sabido pelo que ele anunciou, antes de gravar o quadro.,
        use.descriptor(Refraction.schema, 'radiance', { previous: true }),
        ...SUBSURFACE_TARGETS.map((id) =>
            use.descriptor(Subsurface.schema, id, { access: 'write' }),
        ),
        // Os pedidos de páginas das texturas virtuais: o desenho preenche a fatia que o estágio delas zerou.
        use.descriptor(VirtualTextures.schema, 'requests', {
            access: 'readWrite',
            after: ['VirtualTextureFlow'],
        }),
    ];
    readonly slots: ForwardSlots;
    /** Os registros de todas as formas das funções `material` (spec 031, R8). */
    override readonly listens = [materialPoint];
    protected readonly initialState = 'cull' as const;
    protected readonly transitions: FlowTransitions<DrawMode, TransitionContext<ForwardSlots>>;

    private readonly core: EngineCore;
    /** O tamanho do alvo em que a vista deste estágio desenha. */
    private readonly targetSize: FlowContext['targetSize'];
    private readonly world: World;
    private readonly resources: ResourceDirectory;
    private readonly preferAsync: boolean;
    /** Pipelines de profundidade preparados (o passe pode valer). */
    private readonly depthPrepass: boolean;
    /** O passe sempre (`true`), ou o dos `FrameTargets` (`undefined`). */
    private readonly depthPrepassForced: boolean | undefined;
    /** Pipeline de profundidade de cada pipeline base de opaco (o mesmo vértice, sem fragmento). */
    private readonly depthPipelines = new Map<string, string>();
    /** Pipeline de movimento de cada pipeline base de opaco (o mesmo vértice, o fragmento `fs_motion`; spec 034). */
    private readonly motionPipelines = new Map<string, string>();
    /**
     * O mesmo para a interface mais próxima dos transmissivos (as duas faces, na profundidade do pedido da refração),
     * escrevendo só rg (ba fica com o movimento do que está atrás).
     */
    private readonly surfaceMotionPipelines = new Map<string, string>();
    /** Parâmetros do quadro, substituto do pool `SurfaceDiff` e argumentos indiretos (spec 039). */
    private readonly work: ForwardWork;
    /** Pool `SurfaceDiff` ligado (o real ou o substituto). */
    private boundDiff: StorageBufferSpec | undefined;
    private boundAttributes: StorageBufferSpec | undefined;
    /** Conteúdo escrito em `ForwardFrameParams` (comparado para escrever só quando muda). */
    private writtenFrame = '';
    /** Pipelines (por orientação) do shader de cada material, preparados quando o material aparece. */
    /** Pipeline do fundo preparado (formato e amostras do alvo). */
    private backgroundId: string | undefined;
    private readonly materialPipelines = new Map<
        string,
        { readonly ccw: string; readonly cw: string }
    >();
    /** Entidades cujo material ainda não tem pool (tentadas de novo em `framePrepare`). */
    private readonly pendingMaterials = new Set<EntityId>();
    /** As peças instanciadas das cópias de grafos (spec 049): os pipelines delas, por entidade. */
    private readonly instancedPieces = new Map<EntityId, InstancedPipelines>();
    private readonly instancePieceIds: string[] = [];
    /** Id do shader de cada material (pelo descritor; reconhecido uma vez por instância). */
    private readonly materialShader = new WeakMap<Material, string>();
    /**
     * O que o desenho precisa de cada material, guardado na preparação (o quadro não relê descritores): a topologia e,
     * em triângulos e faixas, os pipelines das duas orientações de face.
     */
    private readonly materialDraw = new WeakMap<
        Material,
        {
            readonly topology: GPUPrimitiveTopology;
            readonly pipelines?: { readonly ccw: string; readonly cw: string };
        }
    >();
    /**
     * Pipelines por geometria (spec 008) — sprites de vértice (`point-list`) e arame (`line-list`): um por (shader do
     * material, vertex buffer da geometria); os vértices (e as arestas do arame) são bindings privados do pipeline.
     * Contagem de entidades por pipeline (liberado com a última).
     */
    private readonly geometryPipelines = new Map<string, GeometryPipeline>();
    /** Pipeline por geometria de cada entidade que o usa (para liberar na saída). */
    private readonly geometryOfEntity = new Map<EntityId, string>();
    /** Geometrias escritas pela GPU sem escritor já avisadas. */
    private readonly warnedWriter = new WeakSet<Geometry>();
    /** Geometrias que entraram desde o último `framePrepare` (conferidas uma vez quanto ao escritor). */
    private readonly uncheckedGeometries = new Set<Geometry>();
    private geometryCounter = 0;
    /** Número de cada vertex buffer com pipeline por geometria (nome estável dos pipelines). */
    private readonly geometryKeys = new Map<object, number>();
    /** O desenho conduzido pela GPU (spec 034, T060d): o descarte e as listas e argumentos dos grupos. */
    private readonly culling: DrawCulling;
    /** A lista das instâncias desenhadas ligada ao `draw_visible` (a chave da fonte). */
    private boundVisible = '';
    /** Os grupos do descarte (refeitos na preparação). */
    private cullGroups: CullGroup[] = [];
    /**
     * A cena do desenho mudou (um evento): a preparação inteira e o plano dos desenhos são refeitos no `framePrepare`.
     */
    private sceneDirty = true;
    /** O plano dos desenhos do quadro (montado por evento). */
    private plan: DrawPlan = NO_PLAN;
    /** Os grupos de ligação postos no passe em gravação (reaproveitado entre passes). */
    private readonly boundNow: (BindGroupSpec | undefined)[] = [];
    /** O que a preparação leu e o motor não avisa quando muda: comparado a cada quadro (sem processar). */
    private seenGroups: unknown = undefined;
    private seenDepth: TextureViewSpec | undefined;
    private seenFormat: GPUTextureFormat | undefined;
    private seenSamples = 0;
    private seenLightTarget = false;
    private seenStats = false;
    private seenSubsurface: boolean | undefined;
    private seenSubsurfaceSamples: number | undefined;
    private seenReflection = false;
    private seenMode: string | undefined;
    private seenPrepass: number | undefined;
    private seenCulling: number | undefined;
    /** Deixa de ouvir os envios de geometria (no descarte). */
    private readonly offs: (() => void)[];
    /** Quando true, o passe grava os timestamps do profiler (`timestamp-query`); sem a feature, nada muda. */
    profileTimestamps = false;
    /** Descritor de cada pipeline de material de triângulos (base das variantes de projeção). */
    private readonly baseDescriptors = new Map<string, PipelineDescriptor>();
    /**
     * Funções `material` (spec 009): para cada entidade de triângulos com `MaterialFunction`, as variantes do pipeline
     * do material dela com o adaptador da função (as duas orientações), preparadas com conferência do compilador;
     * variantes de códigos que ninguém usa mais são liberadas. O tempo simulado vai ao quadro enquanto há função.
     */
    private syncMaterialFunctions(ctx: Ctx): void {
        if (!this.materialFnDirty) return;
        this.materialFnDirty = false;
        const present: EntityId[] = [];
        for (const entry of ctx.bound.slots.renderables.entries) {
            const fn = materialFunctionOf(entry);
            if (fn === undefined) continue;
            const draw = this.materialDraw.get(entry.get(Material));
            if (draw?.pipelines === undefined) {
                // O pipeline do material ainda não foi preparado (pool por criar): de novo quando o pool for criado.
                this.materialFnDirty = true;
                continue;
            }
            present.push(entry.entityId);
            const base = draw.pipelines;
            const name = fn.module.name;
            const transmissive = isTransmissive(fn);
            // O reflexo traçado (spec 011, T114): o pedido, e — depois que o traçado produz a radiância — o passe
            // principal sem a parte lisa da especular indireta (`CLOSURE_TRACED`), que a composição do traçado soma.
            const mirrors = reflects(fn) && this.reflectionActive(ctx);
            const traced = mirrors && this.reflectionTraced(ctx);
            const ccw = `${base.ccw}|material:${name}${traced ? '|traced' : ''}`;
            const cw = `${base.cw}|material:${name}${traced ? '|traced' : ''}`;
            const reflection = mirrors
                ? {
                      request: {
                          ccw: `${base.ccw}|material:${name}|reflection`,
                          cw: `${base.cw}|material:${name}|reflection`,
                      },
                  }
                : undefined;
            const request = transmissive && this.ensureRefractionRequest(ctx);
            const transmission = transmissive
                ? request
                    ? { request: { ccw: `${ccw}|request`, cw: `${cw}|request` } }
                    : {}
                : undefined;
            // A subsuperfície (spec 011, T113): as amostras do perfil são constante do pipeline (outro valor, outro id).
            const samples = !transmissive && scatters(fn) ? this.subsurfaceSamples(ctx) : 0;
            const subsurface =
                samples > 0
                    ? {
                          depth: { ccw: `${ccw}|irradianceDepth`, cw: `${cw}|irradianceDepth` },
                          irradiance: { ccw: `${ccw}|irradiance`, cw: `${cw}|irradiance` },
                          gather: { ccw: `${ccw}|gather${samples}`, cw: `${cw}|gather${samples}` },
                          apply: { ccw: `${ccw}|diffused`, cw: `${cw}|diffused` },
                      }
                    : undefined;
            const next: MaterialFnVariant = {
                key: `${base.ccw}|${name}${transmissive ? '|transmission' : ''}${request ? '|request' : ''}${
                    subsurface !== undefined ? `|subsurface${samples}` : ''
                }${mirrors ? '|reflection' : ''}${traced ? '|traced' : ''}`,
                // A variante passa a valer quando o pipeline `id` compila: o do pedido ou o da difusão, quando há (a
                // entrada da refração ou da subsuperfície troca a variante de uma entidade cuja função já compilou).
                // Com o reflexo já traçado, quando compila o passe principal sem a parte lisa (o pedido já existia).
                id: traced ? ccw : (transmission?.request?.ccw ?? subsurface?.gather.ccw ?? ccw),
                ids: [
                    ccw,
                    cw,
                    ...(transmission?.request === undefined
                        ? []
                        : [transmission.request.ccw, transmission.request.cw]),
                    ...(subsurface === undefined
                        ? []
                        : [
                              subsurface.depth.ccw,
                              subsurface.depth.cw,
                              subsurface.irradiance.ccw,
                              subsurface.irradiance.cw,
                              subsurface.gather.ccw,
                              subsurface.gather.cw,
                              subsurface.apply.ccw,
                              subsurface.apply.cw,
                          ]),
                    ...(reflection === undefined
                        ? []
                        : [reflection.request.ccw, reflection.request.cw]),
                ],
                base,
                ccw,
                cw,
                ...(transmission !== undefined ? { transmission } : {}),
                ...(subsurface !== undefined ? { subsurface } : {}),
                ...(reflection !== undefined ? { reflection } : {}),
            };
            this.materialFns.select(entry.entityId, next, () => {
                const variant = (baseId: string, id: string): boolean => {
                    const b = this.baseDescriptors.get(baseId)!;
                    const descriptor: PipelineDescriptor = {
                        ...b,
                        id,
                        shader: bindPoints(
                            b.shader,
                            new Map([[forwardMaterial, forwardMaterialAdapter(fn.module)]]),
                        ),
                        verify: true,
                        extensions: [...(b.extensions ?? []), fn],
                        // Os lobos da função (spec 011): o avaliador só com os que o grafo ou o código usam.
                        constants: {
                            ...b.constants,
                            CLOSURE_LOBES: fn.lobeMask,
                            ...(traced ? { CLOSURE_TRACED: 1 } : {}),
                        },
                    };
                    const ready = ctx.prepare(descriptor).ready;
                    // Projeção de ponto da câmera ativa também sobre a variante da função.
                    this.baseDescriptors.set(id, descriptor);
                    this.prepareVariant(ctx, descriptor);
                    return ready;
                };
                const ready = variant(base.ccw, ccw);
                variant(base.cw, cw);
                if (subsurface !== undefined) {
                    // Os lobos da função mais o difuso (a sonda branca que mede a irradiância).
                    const constants = { CLOSURE_LOBES: fn.lobeMask | LOBES.diffuse };
                    const shaderOf = (module: WgslModule): WgslModule =>
                        bindPoints(
                            module,
                            new Map([[forwardMaterial, forwardMaterialAdapter(fn.module)]]),
                        );
                    const unsampled = {
                        colorTargets: [{ format: SUBSURFACE_IRRADIANCE_FORMAT }],
                        multisample: { count: 1 as const },
                    };
                    const scattering = (fromId: string, to: 'ccw' | 'cw'): void => {
                        const f = this.baseDescriptors.get(fromId)!;
                        // A profundidade própria primeiro (spec 042, T080), com o fragmento vazio: a luz que entra é
                        // calculada só na superfície que fica (o teste igual). Sem isso, cada fragmento tapado de uma
                        // malha densa pagava a luz inteira — e a sombra de uma luz de área, que para ele é um raio:
                        // medido na `editado-pinho` do app, o passe ia de 5 a 310 ms com um painel com sombra.
                        ctx.prepare({
                            ...f,
                            id: subsurface.depth[to],
                            entryPoints: [
                                ...f.entryPoints.filter((e) => e.startsWith('vs_')),
                                'fs_depth',
                            ],
                            colorTargets: [0, 1, 2].map(() => ({
                                format: SUBSURFACE_IRRADIANCE_FORMAT,
                                writeMask: 0,
                            })),
                            depth: {
                                format: 'depth32float',
                                depthWriteEnabled: true,
                                depthCompare: 'greater',
                            },
                            multisample: unsampled.multisample,
                        });
                        // A luz que entra: sem amostras, na profundidade própria (só leitura, teste igual).
                        ctx.prepare({
                            ...f,
                            id: subsurface.irradiance[to],
                            shader: shaderOf(
                                ctx.bound.slots.target.sampleCount > 1
                                    ? forwardSubsurfaceIrradiance.multisampled
                                    : forwardSubsurfaceIrradiance.single,
                            ),
                            entryPoints: ['vs_main', 'fs_subsurface_irradiance'],
                            constants,
                            colorTargets: [
                                ...unsampled.colorTargets,
                                ...unsampled.colorTargets,
                                ...unsampled.colorTargets,
                            ],
                            depth: {
                                format: 'depth32float',
                                depthWriteEnabled: false,
                                depthCompare: 'equal',
                            },
                            multisample: unsampled.multisample,
                        });
                        // A difusão pelo perfil: sem amostras, na profundidade própria (só leitura, teste igual: só a
                        // superfície guardada no pixel é sombreada).
                        ctx.prepare({
                            ...f,
                            id: subsurface.gather[to],
                            shader: shaderOf(forwardSubsurfaceGather),
                            entryPoints: ['vs_main', 'fs_subsurface_gather'],
                            constants: { ...constants, SUBSURFACE_SAMPLES: samples },
                            ...unsampled,
                            depth: {
                                format: 'depth32float',
                                depthWriteEnabled: false,
                                depthCompare: 'equal',
                            },
                        });
                        // A soma à cor da cena, na profundidade do passe principal (teste igual).
                        ctx.prepare({
                            ...f,
                            id: subsurface.apply[to],
                            shader: shaderOf(forwardSubsurfaceApply),
                            entryPoints: ['vs_main', 'fs_subsurface_apply'],
                            colorTargets: [
                                {
                                    format: ctx.bound.slots.target.format ?? this.core.canvasFormat,
                                    blend: ADDITIVE,
                                },
                                ...this.lightTargets(ctx, false),
                            ],
                            depth: {
                                format: 'depth32float',
                                depthWriteEnabled: false,
                                depthCompare: 'equal',
                            },
                        });
                    };
                    scattering(ccw, 'ccw');
                    scattering(cw, 'cw');
                }
                if (reflection !== undefined) {
                    // Pedido de reflexo (spec 011, T114): sem amostras, na profundidade do pedido; o fechamento
                    // inteiro (sem `CLOSURE_TRACED`: o peso do lobo liso sai dele).
                    const requestReflection = (fromId: string, id: string): void => {
                        const f = this.baseDescriptors.get(fromId)!;
                        ctx.prepare({
                            ...f,
                            id,
                            shader: bindPoints(
                                ctx.bound.slots.target.sampleCount > 1
                                    ? forwardReflectionRequest.multisampled
                                    : forwardReflectionRequest.single,
                                new Map([[forwardMaterial, forwardMaterialAdapter(fn.module)]]),
                            ),
                            entryPoints: ['vs_main', 'fs_reflection_request'],
                            constants: {
                                ...f.constants,
                                CLOSURE_LOBES: fn.lobeMask,
                                CLOSURE_TRACED: 0,
                            },
                            colorTargets: [
                                { format: REFRACTION_REQUEST_FORMAT },
                                { format: REFRACTION_REFLECTANCE_FORMAT },
                            ],
                            depth: {
                                format: 'depth32float',
                                depthWriteEnabled: true,
                                depthCompare: 'greater',
                            },
                            multisample: { count: 1 },
                        });
                    };
                    requestReflection(ccw, reflection.request.ccw);
                    requestReflection(cw, reflection.request.cw);
                }
                if (transmission?.request === undefined) return ready;
                // Pedido da refração (spec 034): as duas faces, sem amostras, na profundidade própria.
                const requestLayer = (fromId: string, id: string): boolean => {
                    const f = this.baseDescriptors.get(fromId)!;
                    return ctx.prepare({
                        ...f,
                        id,
                        shader: bindPoints(
                            ctx.bound.slots.target.sampleCount > 1
                                ? forwardRefractionRequest.multisampled
                                : forwardRefractionRequest.single,
                            new Map([[forwardMaterial, forwardMaterialAdapter(fn.module)]]),
                        ),
                        entryPoints: ['vs_main', 'fs_refraction_request'],
                        cullMode: 'none',
                        colorTargets: [{ format: REFRACTION_REQUEST_FORMAT }],
                        depth: {
                            format: 'depth32float',
                            depthWriteEnabled: true,
                            depthCompare: 'greater',
                        },
                        multisample: { count: 1 },
                    }).ready;
                };
                const requestReady = requestLayer(ccw, transmission.request.ccw);
                requestLayer(cw, transmission.request.cw);
                return ready && requestReady;
            });
        }
        this.materialFns.retain(ctx, present);
    }

    /** O pipeline da função `material` da entidade para o pipeline base `id` (a gravação confere se está pronto). */
    private materialFnOf(entry: EntityEntry, id: string): string | undefined {
        if (materialFunctionOf(entry) === undefined) return undefined;
        const v = this.materialFns.active(entry.entityId);
        if (v === undefined) return undefined;
        return id === v.base.cw ? v.cw : id === v.base.ccw ? v.ccw : undefined;
    }

    /**
     * Projeção de ponto da câmera ativa (spec 009): a função, o módulo dela e a variante de cada pipeline de material
     * (base → variante). Variante ainda compilando ou rejeitada: o desenho usa a base (projeção linear).
     */
    private projection:
        | {
              readonly fn: CameraFunction;
              readonly module: WgslModule;
              readonly variants: Map<string, string>;
              rejected: boolean;
          }
        | undefined;
    /** Slot do registro da função da câmera ativa (0 sem função). */
    private cameraFnSlot = 0;
    /**
     * Pipelines das funções `material` (spec 009), por entidade: as duas orientações do pipeline base com o adaptador
     * da função (compartilhadas por (pipeline base, código)), ativas ao compilar; até a primeira compilar, a entidade
     * desenha com a base (as constantes do material). Ao liberar uma variante, sai também a projeção sobre ela.
     */
    private readonly materialFns = new ExtensionPipelines<EntityId, MaterialFnVariant>(
        (id, ctx) => {
            const projected = this.projection?.variants.get(id);
            if (projected !== undefined) {
                ctx.release(projected);
                this.projection?.variants.delete(id);
            }
            this.baseDescriptors.delete(id);
        },
    );
    /** As funções `material` (conjunto ou código) mudaram desde a última sincronização. */
    private materialFnDirty = true;
    /** A profundidade dos opacos ligada ao pedido da refração (religada quando muda). */
    private sceneDepthBound: TextureViewSpec | undefined;
    /** Os valores do `Subsurface` com que as variantes foram preparadas e os alvos dele ligados à difusão. */
    private subsurfaceKey = '';
    /** O estado do reflexo traçado com que as variantes foram preparadas (ligado, com estrutura de raios, traçado). */
    private reflectionKey = '';
    private subsurfaceBound: readonly (TextureViewSpec | undefined)[] = [];

    constructor(ctx: FlowContext, options: ForwardFlowOptions = {}) {
        super();
        this.core = ctx.core;
        this.targetSize = ctx.targetSize;
        this.world = ctx.world;
        this.resources = ctx.resources;
        this.preferAsync = options.preferAsync === true;
        this.depthPrepass = options.depthPrepass !== false;
        this.depthPrepassForced = options.depthPrepass;
        this.work = new ForwardWork();
        this.culling = new DrawCulling({
            core: ctx.core,
            resources: ctx.resources,
            work: this.work,
        });
        // Os vértices de uma geometria enviados de novo pela CPU: a caixa dela é refeita no descarte.
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (!(r instanceof Geometry)) return;
                this.culling.geometryChanged(this.vertexBinding(r)?.key);
                this.sceneDirty = true;
            }),
            // Um buffer de uma geometria alocado sob demanda (as arestas, a contagem da malha adaptativa), refeito com
            // outra forma, ou que um estágio passou a escrever no quadro (a caixa refeita a cada quadro).
            // Também os alvos sob demanda do pedido da refração e da subsuperfície.
            ctx.events.on('resourceAllocated', () => {
                this.sceneDirty = true;
            }),
            ctx.events.on('entitiesRecomposed', () => {
                this.sceneDirty = true;
            }),
            // O pool de um material criado: os pipelines dele (e as funções `material` sobre eles) podem ser preparados.
            ctx.events.on('poolCreated', () => {
                this.sceneDirty = true;
            }),
            // Um estágio entrou ou saiu do quadro: os vértices que ele escreve passam a ser (ou deixam de ser) refeitos.
            ctx.events.on('flowReady', () => {
                this.sceneDirty = true;
            }),
            ctx.events.on('flowSuspended', () => {
                this.sceneDirty = true;
            }),
            // Uma geometria que um estágio passou a refazer no quadro (ou parou), e a radiância do traçado produzida.
            ctx.events.on('producedChanged', () => {
                this.sceneDirty = true;
            }),
        ];
        this.slots = slotsOf(options.output ?? 'scene', this.work);
        const changed = {
            run: (): void => {
                this.sceneDirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'cull',
                    run: (_e, c) => {
                        // O trabalho já está na cena: os parâmetros do quadro (fonte privada) ligam ao que a C2 alocou.
                        c.bind(
                            new Map<BindingKey, BindingSource>([
                                [
                                    forwardFrameResource,
                                    this.resources.bufferOf(
                                        this.work,
                                        FRAME_PARAMS,
                                    ) as UniformBufferSpec,
                                ],
                            ]),
                        );
                        this.bindDiff(c);
                        this.bindVisible(c);
                        this.prepareMaterials(c);
                        this.sceneDirty = true;
                        // Começa descartando; a primeira medida depois de assentar.
                        c.timer(CULL_SETTLE);
                    },
                },
                slotChanged: {
                    run: (e, c) => {
                        this.bindDiff(c);
                        this.sceneDirty = true;
                        // A refração entrou ou saiu: as variantes dos transmissivos ganham ou perdem o pedido.
                        if (
                            e.type === 'slotChanged'
                            && (e.slot === 'refraction'
                                || e.slot === 'subsurface'
                                || e.slot === 'rays')
                        )
                            this.materialFnDirty = true;
                    },
                },
                poolReallocated: {
                    run: (_e, c) => {
                        this.bindDiff(c);
                        this.sceneDirty = true;
                    },
                },
                entitiesChanged: {
                    run: (e, c) => {
                        if (e.type !== 'entitiesChanged') return;
                        for (const id of e.removed) this.pendingMaterials.delete(id);
                        this.releaseGeometryPipelines(c, e.removed);
                        this.prepareMaterials(c, e.added);
                        this.materialFnDirty = true;
                        this.sceneDirty = true;
                    },
                },
                resourceReady: 'ignore',
                // Registro de uma função `material`: valores (nada a fazer) ou código novo (revisão).
                poolWritten: {
                    run: () => {
                        this.materialFnDirty = true;
                        this.sceneDirty = true;
                    },
                },
                slotLost: changed,
                // Variante de função `material` compilada: passa a valer.
                pipelinesCompiled: {
                    run: (e, c) => {
                        if (e.type === 'pipelinesCompiled' && e.pipeline !== undefined)
                            this.materialFns.compiled(e.pipeline, c);
                        this.sceneDirty = true;
                    },
                },
                // Variante de função `material` rejeitada: a entidade segue com a anterior (ou a base). Variante de
                // projeção rejeitada: o desenho segue com a projeção linear (a cena já anunciou).
                pipelineRejected: {
                    run: (e, c) => {
                        if (e.type !== 'pipelineRejected') return;
                        this.sceneDirty = true;
                        this.materialFns.rejected(e.pipeline, c);
                        if (this.projection === undefined) return;
                        if ([...this.projection.variants.values()].includes(e.pipeline))
                            this.projection.rejected = true;
                    },
                },
                bindGroupReplaced: 'ignore',
                // O alvo com outro tamanho: os parâmetros (o tamanho em pixels) e os alvos religados.
                canvasReconfigured: changed,
                framePrepare: {
                    run: (_e, c) => {
                        // Nada por quadro: a cena só com um evento; o que o motor não avisa, por comparação.
                        const s = c.bound.slots;
                        const subsurface = s.subsurface?.resource as Subsurface | undefined;
                        const refraction = s.refraction?.resource as Refraction | undefined;
                        const aa = s.antialiasing?.resource as TemporalAntialiasing | undefined;
                        const targets = s.targets?.resource as FrameTargets | undefined;
                        if (
                            s.renderables.groups !== this.seenGroups
                            || s.target.depth !== this.seenDepth
                            || s.target.format !== this.seenFormat
                            || s.target.sampleCount !== this.seenSamples
                            || (s.light !== undefined) !== this.seenLightTarget
                            || (s.cullStats !== undefined) !== this.seenStats
                            || subsurface?.enabled !== this.seenSubsurface
                            || subsurface?.samples !== this.seenSubsurfaceSamples
                            || (refraction?.reflection === true) !== this.seenReflection
                            || aa?.mode !== this.seenMode
                            || targets?.data.depthPrepass !== this.seenPrepass
                            || targets?.data.culling !== this.seenCulling
                        )
                            this.sceneDirty = true;
                        const listed = this.culling.twoPhase;
                        if (this.sceneDirty) this.syncScene(c);
                        // O descarte passou a valer (ligado nos alvos, a profundidade chegou): mede depois de assentar.
                        if (!listed && this.culling.twoPhase) c.timer(CULL_SETTLE);
                        this.culling.sync(s.hzb, s.cullStats);
                    },
                },
            },
            // O modo do desenho (o estado do estágio): as listas montadas pela GPU. A espera venceu: as medidas são
            // lidas de volta (sem o descarte valendo não há o que medir); chegaram: as listas se pagam e a medida
            // seguinte fica marcada, ou o desenho passa a direto.
            cull: {
                timerElapsed: {
                    run: (_e, c) => {
                        if (this.culling.twoPhase) c.read(this.work, DRAW_CULL_STATS);
                        else c.timer(CULL_MEASURE);
                    },
                },
                readDelivered: {
                    route: (e, c) => {
                        if (e.type !== 'readDelivered' || this.culling.pays(e.record)) {
                            c.timer(CULL_MEASURE);
                            return 'cull';
                        }
                        c.timer(CULL_DIRECT);
                        this.sceneDirty = true;
                        return 'direct';
                    },
                },
            },
            // O desenho direto (as listas não se pagaram): vencida a espera, descarta de novo e mede depois de assentar.
            direct: {
                timerElapsed: {
                    to: 'cull',
                    run: (_e, c) => {
                        c.timer(CULL_SETTLE);
                        this.sceneDirty = true;
                    },
                },
                // Uma leitura pedida antes de o estado mudar (os slots refeitos): sem efeito.
                readDelivered: 'ignore',
            },
        };
    }

    /**
     * A preparação do desenho, só quando um evento marca o estágio: os pipelines dos materiais que faltavam, as funções
     * `material`, as ligações privadas, a projeção da câmera, o fundo, o descarte, os parâmetros e o plano dos desenhos.
     */
    private syncScene(ctx: Ctx): void {
        this.sceneDirty = false;
        const s = ctx.bound.slots;
        const subsurface = s.subsurface?.resource as Subsurface | undefined;
        const refraction = s.refraction?.resource as Refraction | undefined;
        const targets = s.targets?.resource as FrameTargets | undefined;
        this.seenGroups = s.renderables.groups;
        this.seenDepth = s.target.depth;
        this.seenFormat = s.target.format;
        this.seenSamples = s.target.sampleCount;
        this.seenLightTarget = s.light !== undefined;
        this.seenStats = s.cullStats !== undefined;
        this.seenSubsurface = subsurface?.enabled;
        this.seenSubsurfaceSamples = subsurface?.samples;
        this.seenReflection = refraction?.reflection === true;
        this.seenMode = (s.antialiasing?.resource as TemporalAntialiasing | undefined)?.mode;
        this.seenPrepass = targets?.data.depthPrepass;
        this.seenCulling = targets?.data.culling;
        if (this.pendingMaterials.size > 0) this.prepareMaterials(ctx, [...this.pendingMaterials]);
        this.checkWriters();
        this.watchSubsurface(ctx);
        this.watchReflection(ctx);
        this.syncMaterialFunctions(ctx);
        this.bindSceneDepth(ctx);
        this.bindSubsurface(ctx);
        this.syncProjection(ctx);
        this.prepareBackground(ctx);
        this.syncCulling(ctx);
        this.writeFrameParams();
        this.plan = this.buildPlan(ctx);
    }

    /**
     * O plano dos desenhos: os grupos de cada passe com os nomes dos pipelines, a malha e os argumentos — os opacos
     * (a profundidade e a cor, por registro), o movimento, os pedidos de reflexo e de refração e a subsuperfície.
     */
    private buildPlan(ctx: Ctx): DrawPlan {
        const groups = ctx.bound.slots.renderables.groups;
        const transmissive = groups.filter(
            (g) => this.transmissionOf(g.representative) !== undefined,
        );
        const opaque =
            transmissive.length === 0 ? groups : groups.filter((g) => !transmissive.includes(g));
        const active = (entry: EntityEntry): MaterialFnVariant | undefined =>
            this.materialFns.active(entry.entityId);
        const mirrors = opaque.filter((g) => active(g.representative)?.reflection !== undefined);
        const scattering = opaque.filter((g) => active(g.representative)?.subsurface !== undefined);
        const side = (
            entry: EntityEntry,
            id: string,
            pair: { readonly ccw: string; readonly cw: string } | undefined,
        ): string | undefined => {
            const v = active(entry);
            if (v === undefined || pair === undefined) return undefined;
            return id === v.base.cw ? pair.cw : pair.ccw;
        };
        const records: readonly CullRecord[] = [0, 1, 2];
        const depthOf = (_entry: EntityEntry, id: string): string | undefined =>
            this.depthPipelines.get(id);
        return {
            args: this.culling.indirect ? this.culling.args : undefined,
            prepass: this.prepassActive(ctx.bound),
            depth: records.map((r) => this.stepsOf(opaque, r, depthOf)),
            color: records.map((r) => this.stepsOf(opaque, r, (_e, id) => id, true, 'color')),
            motion: this.stepsOf(
                opaque,
                2,
                (_e, id) => this.motionPipelines.get(id),
                false,
                'motion',
            ),
            surfaceMotion: this.stepsOf(transmissive, 2, (_e, id) =>
                this.surfaceMotionPipelines.get(id),
            ),
            reflection: this.stepsOf(mirrors, 2, (e, id) =>
                side(e, id, active(e)?.reflection?.request),
            ),
            refraction: this.stepsOf(transmissive, 2, (e, id) =>
                side(e, id, this.transmissionOf(e)?.request),
            ),
            // A profundidade de todos os grupos e, depois, a luz que entra (o teste igual: só a superfície que fica).
            irradiance: [
                ...this.stepsOf(scattering, 2, (e, id) =>
                    side(e, id, active(e)?.subsurface?.depth),
                ),
                ...this.stepsOf(scattering, 2, (e, id) =>
                    side(e, id, active(e)?.subsurface?.irradiance),
                ),
            ],
            gather: this.stepsOf(scattering, 2, (e, id) =>
                side(e, id, active(e)?.subsurface?.gather),
            ),
            apply: this.stepsOf(scattering, 2, (e, id) =>
                side(e, id, active(e)?.subsurface?.apply),
            ),
            mirrors: mirrors.length,
            scattering: scattering.length,
            transmissive: transmissive.length,
        };
    }

    /**
     * Os desenhos de um passe: um por grupo de instâncias, com o pipeline escolhido por `pipelineFor` a partir do pipeline
     * base do grupo (`undefined`: o grupo não desenha neste passe). Com o descarte pela GPU, o desenho indireto do
     * registro `record` do grupo (a lista 1, a 2 ou as duas); sem `indirect-first-instance`, o direto de todas as
     * instâncias (a lista nas mesmas posições), só nos registros que as incluem. Com `fns`, a variante da função
     * `material` da entidade entra no desenho (vale quando pronta).
     */
    private stepsOf(
        groups: BoundFlow<ForwardSlots>['slots']['renderables']['groups'],
        record: CullRecord,
        pipelineFor: (entry: EntityEntry, baseId: string) => string | undefined,
        fns = false,
        instanced?: 'color' | 'motion',
    ): DrawStep[] {
        const indirect = this.culling.indirect;
        const args = indirect ? this.culling.args : undefined;
        if (indirect ? args === undefined : record === 1) return [];
        const projection = this.projection?.rejected === false ? this.projection : undefined;
        const out: DrawStep[] = [];
        for (const group of groups) {
            const entry = group.representative;
            // A peça instanciada de um grafo (spec 049): não desenha a si mesma; uma vez, na cor ou no movimento, com a
            // quantidade de instâncias do registro da GPU (a lista 2 do descarte não a repete).
            if (this.isInstancedPiece(entry)) {
                const piece = this.instancedPieces.get(entry.entityId);
                const id = instanced === 'motion' ? piece?.motion : piece?.id;
                const vertices = this.resources.bufferOf(entry.get(Geometry), 'vertices');
                const indices = this.resources.bufferOf(entry.get(Geometry), 'indices');
                if (
                    instanced === undefined
                    || record === 1
                    || piece === undefined
                    || id === undefined
                    || vertices?.subkind !== 'vertex'
                    || indices?.subkind !== 'index'
                )
                    continue;
                out.push({
                    pipeline: id,
                    projected: undefined,
                    fn: undefined,
                    fnProjected: undefined,
                    quads: false,
                    vertices,
                    previous: vertices,
                    series: undefined,
                    indices,
                    offset: piece.offset,
                    count: indices.count,
                    instances: 0,
                    first: 0,
                    indirect: piece.draw,
                });
                continue;
            }
            const draw = this.materialDraw.get(entry.get(Material));
            if (draw === undefined) continue;
            const topology = draw.topology;
            const id =
                draw.pipelines !== undefined
                    ? entry.get(Transform).mirrored
                        ? draw.pipelines.cw
                        : draw.pipelines.ccw
                    : this.geometryPipelineOf(entry);
            if (id === undefined) continue;
            const chosen = pipelineFor(entry, id);
            if (chosen === undefined) continue;
            const fn = fns ? this.materialFnOf(entry, id) : undefined;
            // A geometria do grupo é a mesma cópia para todos os membros (mesma chave de conteúdo).
            const geometry = entry.get(Geometry);
            const vertices = this.resources.bufferOf(geometry, 'vertices');
            if (vertices?.subkind !== 'vertex') continue;
            const edges =
                topology === 'line-list'
                    ? this.resources.bufferOf(geometry, 'wireEdges')
                    : undefined;
            if (topology === 'line-list' && edges?.subkind !== 'index') continue;
            const offset = args === undefined ? 0 : this.culling.argsOffset(group.key, record);
            if (offset === undefined) continue;
            const common = {
                pipeline: chosen,
                projected: projection?.variants.get(chosen),
                fn,
                fnProjected: fn === undefined ? undefined : projection?.variants.get(fn),
                offset,
                instances: group.count,
                first: group.first,
                indirect: undefined,
            };
            if (topology === 'point-list' || edges?.subkind === 'index') {
                // Sprites: um quad (6 vértices) por vértice da geometria, lida como storage pelo shader. Arame: um quad
                // por aresta da geometria (`wireEdges`, aos pares).
                const quads = edges?.subkind === 'index' ? edges.count >> 1 : geometry.vertexCount;
                out.push({
                    ...common,
                    quads: true,
                    vertices: undefined,
                    previous: undefined,
                    series: undefined,
                    indices: undefined,
                    count: 6 * quads,
                });
                continue;
            }
            const series = this.resources.channelOf(geometry, 'vertices');
            const indices = this.resources.bufferOf(geometry, 'indices');
            const indexed = indices?.subkind === 'index' ? indices : undefined;
            out.push({
                ...common,
                quads: false,
                vertices,
                // Sem série (a geometria da CPU, que não se deforma): o anterior é o atual.
                previous: vertices,
                series: series?.allocated === true ? series : undefined,
                indices: indexed,
                // Geometria sem índices (ex.: escrita por um estágio): o desenho pela contagem de vértices.
                count: indexed?.count ?? geometry.vertexCount,
            });
        }
        return out;
    }

    /** O pipeline pronto de `id` agora (o motor não avisa quando um perde as fontes). */
    private readyRender(
        bound: BoundFlow<ForwardSlots>,
        id: string | undefined,
    ): PreparedRender | undefined {
        if (id === undefined) return undefined;
        const prepared = bound.pipelines.get(id);
        return prepared?.role === 'render' && prepared.ready ? prepared : undefined;
    }

    /**
     * Grava os desenhos de um passe do plano: o pipeline pelo nome (a variante da função `material` quando pronta,
     * senão a base; sobre ela, a variante de projeção quando pronta), os grupos de ligação só quando mudam e o desenho.
     */
    private recordSteps(
        pass: RenderPass,
        bound: BoundFlow<ForwardSlots>,
        plan: DrawPlan,
        steps: readonly DrawStep[],
    ): void {
        const args = plan.args;
        let current: PreparedRender | undefined;
        // Bind group atual de cada índice: só o que muda é religado ao trocar de pipeline (spec 031).
        const boundGroups = this.boundNow;
        boundGroups.length = 0;
        for (const s of steps) {
            const fn = this.readyRender(bound, s.fn);
            const prepared =
                fn !== undefined
                    ? (this.readyRender(bound, s.fnProjected) ?? fn)
                    : (this.readyRender(bound, s.projected) ?? this.readyRender(bound, s.pipeline));
            if (prepared === undefined) continue; // compilando em segundo plano
            if (prepared !== current) {
                pass.bind.setPipeline(prepared.spec);
                for (const frequency of BINDING_FREQUENCIES) {
                    for (const g of prepared.groupsOf(frequency)) {
                        if (sameBindGroup(boundGroups[g.index], g.spec)) continue;
                        pass.bind.setBindGroup(g.index, g.spec);
                        boundGroups[g.index] = g.spec;
                    }
                }
                current = prepared;
            }
            if (s.indirect !== undefined && s.vertices !== undefined && s.indices !== undefined) {
                // A peça instanciada: os vértices da peça, a quantidade de instâncias do registro escrito na GPU.
                pass.geometry.vertex(0, s.vertices);
                pass.geometry.vertex(1, s.previous ?? s.vertices);
                pass.geometry.index(s.indices);
                pass.draw.indexedIndirect(s.indirect, s.offset);
                continue;
            }
            if (s.quads || s.vertices === undefined || s.previous === undefined) {
                if (args !== undefined) pass.draw.indirect(args, s.offset);
                else pass.draw.vertices(s.count, s.instances, 0, s.first);
                continue;
            }
            // A série (spec 043): a fatia atual e a do fim do quadro anterior, do quadro.
            const now = s.series?.buffer(0);
            const before = s.series?.buffer(s.series.previousLag());
            pass.geometry.vertex(0, now?.subkind === 'vertex' ? now : s.vertices);
            pass.geometry.vertex(1, before?.subkind === 'vertex' ? before : s.previous);
            if (s.indices !== undefined) {
                pass.geometry.index(s.indices);
                if (args !== undefined) pass.draw.indexedIndirect(args, s.offset);
                else pass.draw.indexed(s.count, s.instances, 0, 0, s.first);
            } else if (args !== undefined) pass.draw.indirect(args, s.offset);
            else pass.draw.vertices(s.count, s.instances, 0, s.first);
        }
    }

    /**
     * Grava o passe principal: um desenho por grupo de instâncias; grupos de bind compartilhados uma vez; pipeline e
     * grupo do material só quando o pipeline muda. Os transmissivos (spec 011) saem do passe principal: depois dele, com
     * a `Refraction`, marcam o pedido da refração (spec 034) — a cor deles vem do traçado e da composição, depois deste
     * estágio — e, com o antisserrilhado temporal, o movimento da superfície na profundidade do pedido.
     *
     * Desenho conduzido pela GPU (spec 034, T060d): o descarte monta as listas de cada grupo antes do passe. Com as duas
     * fases, o passe se divide: a fase 1 (as instâncias que a hierarquia de profundidade do quadro anterior não esconde)
     * desenha a profundidade — ou a cor, sem o passe de profundidade —, a hierarquia deste quadro sai dela, e a fase 2 (as
     * escondidas antes que esta hierarquia não esconde) completa a profundidade antes da cor de todas. Sem as listas
     * prontas (os kernels compilando), nenhum grupo desenha.
     */
    dispatch(frame: Frame, bound: BoundFlow<ForwardSlots>): void {
        const target = bound.slots.target;
        const color = this.colorAttachment(frame, target, {
            loadOp: 'clear',
            clearValue: CLEAR_COLOR,
        });
        if (color === undefined || target.depth === undefined) return;
        const tsWrites = this.profileTimestamps
            ? this.core.profiler.timestampWritesFor(0, 1)
            : undefined;
        const light = bound.slots.light;
        const targetOf = (
            load: 'clear' | 'load',
            ts: RenderTarget['timestampWrites'],
        ): RenderTarget => ({
            colorAttachments: [
                load === 'clear' ? color : this.colorAttachment(frame, target, { loadOp: 'load' })!,
                ...(light === undefined
                    ? []
                    : [
                          load === 'clear'
                              ? {
                                    view: light.view,
                                    loadOp: 'clear' as const,
                                    clearValue: [0, 0, 0, 0] as const,
                                    storeOp: 'store' as const,
                                }
                              : {
                                    view: light.view,
                                    loadOp: 'load' as const,
                                    storeOp: 'store' as const,
                                },
                      ]),
            ],
            depthStencilAttachment:
                load === 'clear'
                    ? {
                          view: target.depth!,
                          depthClearValue: 0,
                          depthLoadOp: 'clear',
                          depthStoreOp: 'store',
                      }
                    : { view: target.depth!, depthLoadOp: 'load', depthStoreOp: 'store' },
            ...(ts !== undefined ? { timestampWrites: ts } : {}),
        });
        const culled = this.culling.ready;
        const plan = culled ? this.plan : NO_PLAN;
        const depth = plan.depth;
        const colors = plan.color;
        if (culled) this.culling.recordEarly(frame, bound.slots.cullStats);
        const hzb = bound.slots.hzb;
        if (culled && this.culling.twoPhase && hzb !== undefined) {
            // Os timestamps do profiler: o começo na fase 1, o fim na fase 2.
            const half = (
                which: 'beginningOfPassWriteIndex' | 'endOfPassWriteIndex',
            ): RenderTarget['timestampWrites'] => {
                const index = tsWrites?.[which];
                return tsWrites === undefined || index === undefined
                    ? undefined
                    : { querySet: tsWrites.querySet, [which]: index };
            };
            // Fase 1: a profundidade (ou a cor, sem o passe de profundidade) do que o quadro anterior não escondia.
            frame.render(
                targetOf('clear', half('beginningOfPassWriteIndex')),
                'ForwardFlow',
                (pass) => {
                    this.recordSteps(pass, bound, plan, plan.prepass ? depth[0]! : colors[0]!);
                },
            );
            this.culling.recordLate(frame, hzb);
            // Fase 2: o que esta hierarquia não esconde; depois a cor de todas (com o passe de profundidade).
            frame.render(targetOf('load', half('endOfPassWriteIndex')), 'ForwardFlow', (pass) => {
                if (plan.prepass) {
                    this.recordSteps(pass, bound, plan, depth[1]!);
                    this.recordSteps(pass, bound, plan, colors[2]!);
                } else this.recordSteps(pass, bound, plan, colors[1]!);
                this.recordBackground(pass, bound);
            });
        } else {
            frame.render(targetOf('clear', tsWrites), 'ForwardFlow', (pass) => {
                // A profundidade dos opacos primeiro (só o vértice); a cor depois, um fragmento por pixel.
                if (plan.prepass) this.recordSteps(pass, bound, plan, depth[2]!);
                this.recordSteps(pass, bound, plan, colors[2]!);
                this.recordBackground(pass, bound);
            });
        }
        this.recordMotion(frame, bound, plan, plan.motion, 'clear');
        const reflected = this.recordReflectionRequest(frame, bound, plan);
        this.recordRefractionRequest(frame, bound, plan, reflected);
        if (plan.transmissive > 0)
            this.recordMotion(frame, bound, plan, plan.surfaceMotion, 'load');
        this.recordSubsurface(frame, bound, plan);
    }

    /**
     * Espalhamento sob a superfície (spec 011, T113): com o `Subsurface` e os alvos dele alocados, as entidades com o
     * lobo de subsuperfície desenhadas mais três vezes depois do passe principal — a luz que entra em cada pixel (a
     * irradiância difusa da frente e a que atravessa o corpo), sem amostras e na profundidade própria; a difusão dela
     * pelo perfil do material, sem amostras; e a soma da luz difundida à cor da cena na profundidade do passe principal
     * (teste igual; com MSAA, nas amostras). Sem entidade com o lobo, nenhum passe.
     */
    private recordSubsurface(frame: Frame, bound: BoundFlow<ForwardSlots>, plan: DrawPlan): void {
        const subsurface = bound.slots.subsurface;
        const target = bound.slots.target;
        if (subsurface === undefined || target.depth === undefined) return;
        if (plan.scattering === 0) return;
        const irradiance = subsurface.textureViewOf('irradiance');
        const local = subsurface.textureViewOf('local');
        const exit = subsurface.textureViewOf('exit');
        const depth = subsurface.textureViewOf('depth');
        const diffused = subsurface.textureViewOf('diffused');
        if (
            irradiance === undefined
            || local === undefined
            || exit === undefined
            || depth === undefined
            || diffused === undefined
        )
            return;
        const cleared = (view: TextureViewSpec) => ({
            view,
            loadOp: 'clear' as const,
            clearValue: [0, 0, 0, 0] as const,
            storeOp: 'store' as const,
        });
        frame.render(
            {
                colorAttachments: [cleared(irradiance), cleared(local), cleared(exit)],
                depthStencilAttachment: {
                    view: depth,
                    depthClearValue: 0,
                    depthLoadOp: 'clear',
                    depthStoreOp: 'store',
                },
            },
            'ForwardFlow.subsurfaceIrradiance',
            (pass) => {
                this.recordSteps(pass, bound, plan, plan.irradiance);
            },
        );
        frame.render(
            {
                colorAttachments: [cleared(diffused)],
                // A profundidade própria só de leitura: o fragmento também a lê (a superfície de cada amostra).
                depthStencilAttachment: { view: depth, depthReadOnly: true },
            },
            'ForwardFlow.subsurfaceGather',
            (pass) => {
                this.recordSteps(pass, bound, plan, plan.gather);
            },
        );
        const color = this.colorAttachment(frame, target, { loadOp: 'load' });
        if (color === undefined) return;
        const light = bound.slots.light;
        frame.render(
            {
                colorAttachments: [
                    color,
                    ...(light === undefined
                        ? []
                        : [
                              {
                                  view: light.view,
                                  loadOp: 'load' as const,
                                  storeOp: 'store' as const,
                              },
                          ]),
                ],
                depthStencilAttachment: {
                    view: target.depth,
                    depthLoadOp: 'load',
                    depthStoreOp: 'store',
                },
            },
            'ForwardFlow.subsurfaceDiffusion',
            (pass) => {
                this.recordSteps(pass, bound, plan, plan.apply);
            },
        );
    }

    /**
     * As amostras do perfil com que os materiais com subsuperfície difundem (spec 011, T113): 0 sem o `Subsurface` na
     * cena ou com ele desligado; senão aloca os alvos dele e liga a profundidade dos opacos ao passe que guarda a luz.
     */
    private subsurfaceSamples(ctx: Ctx): number {
        const subsurface = ctx.bound.slots.subsurface?.resource as Subsurface | undefined;
        if (subsurface?.enabled !== true) return 0;
        for (const id of SUBSURFACE_TARGETS) this.resources.ensureAllocated(subsurface, id);
        this.bindSceneDepth(ctx);
        this.bindSubsurface(ctx);
        return subsurface.samples;
    }

    /** Os valores do `Subsurface` mudaram (ligado, amostras): as variantes dos materiais com o lobo são refeitas. */
    private watchSubsurface(ctx: Ctx): void {
        const subsurface = ctx.bound.slots.subsurface?.resource as Subsurface | undefined;
        const key = subsurface === undefined ? '' : `${subsurface.enabled}:${subsurface.samples}`;
        if (key === this.subsurfaceKey) return;
        this.subsurfaceKey = key;
        this.materialFnDirty = true;
    }

    /** Os alvos do `Subsurface` ligados à difusão, religados quando mudam (alocação, redimensionamento). */
    private bindSubsurface(ctx: Ctx): void {
        const subsurface = ctx.bound.slots.subsurface;
        if (subsurface === undefined) return;
        const views = SUBSURFACE_TARGETS.map((id) => subsurface.textureViewOf(id));
        const [irradiance, local, exit, depth, diffused] = views;
        if (
            irradiance === undefined
            || local === undefined
            || exit === undefined
            || depth === undefined
            || diffused === undefined
        )
            return;
        if (views.every((v, k) => v === this.subsurfaceBound[k])) return;
        ctx.bind(
            new Map<BindingKey, BindingSource>([
                [subsurfaceResources.irradiance, irradiance],
                [subsurfaceResources.local, local],
                [subsurfaceResources.exit, exit],
                [subsurfaceResources.depth, depth],
                [subsurfaceResources.diffused, diffused],
            ]),
        );
        this.subsurfaceBound = views;
    }

    /**
     * Passe de movimento (spec 034): com o antisserrilhado temporal e o alvo de movimento, os opacos de novo só no vértice
     * (a profundidade do passe principal, teste igual) escrevendo o deslocamento de cada pixel desde o quadro anterior
     * (`clear`); depois do pedido da refração, a interface mais próxima dos transmissivos (as duas faces, teste igual na
     * profundidade do pedido) reescreve só o da superfície (`load`), e o do que está atrás fica — a resolução o usa para o
     * que o transmissivo mostra. O fundo
     * (nenhuma geometria) fica com zero: a resolução usa a reprojeção pela câmera onde a profundidade é a do plano
     * distante.
     */
    private recordMotion(
        frame: Frame,
        bound: BoundFlow<ForwardSlots>,
        plan: DrawPlan,
        steps: readonly DrawStep[],
        load: 'clear' | 'load',
    ): void {
        const motion = bound.slots.motion;
        const aa = bound.slots.antialiasing?.resource as TemporalAntialiasing | undefined;
        const depth =
            load === 'clear'
                ? bound.slots.target.depth
                : bound.slots.refraction?.textureViewOf('requestDepth');
        if (motion === undefined || depth === undefined || aa?.mode !== 'temporal') return;
        const target: RenderTarget = {
            colorAttachments: [
                load === 'clear'
                    ? {
                          view: motion.view,
                          loadOp: 'clear',
                          clearValue: [0, 0, 0, 0],
                          storeOp: 'store',
                      }
                    : { view: motion.view, loadOp: 'load', storeOp: 'store' },
            ],
            depthStencilAttachment: { view: depth, depthLoadOp: 'load', depthStoreOp: 'store' },
        };
        frame.render(
            target,
            load === 'clear' ? 'ForwardFlow.motion' : 'ForwardFlow.surfaceMotion',
            (pass) => {
                this.recordSteps(pass, bound, plan, steps);
            },
        );
    }

    /**
     * O anexo da luz que chega no passe principal (spec 034): presente com o alvo `FrameTargets.light` (sem MSAA). Só o
     * fragmento do forward e o fundo (a radiância dele, spec 041) o escrevem; a profundidade, os sprites e o arame o
     * declaram sem escrever (fica o zero da limpeza ou o da superfície de antes).
     */
    private lightTargets(ctx: Ctx, write: boolean): GPUColorTargetState[] {
        if (ctx.bound.slots.light === undefined) return [];
        return [{ format: LIGHT_FORMAT, ...(write ? {} : { writeMask: 0 }) }];
    }

    /** O passe de profundidade vale neste quadro: forçado pela opção ou ligado nos `FrameTargets`. */
    private prepassActive(bound: BoundFlow<ForwardSlots>): boolean {
        if (!this.depthPrepass) return false;
        if (this.depthPrepassForced === true) return true;
        const targets = bound.slots.targets?.resource as FrameTargets | undefined;
        return targets?.data.depthPrepass === 1;
    }

    /**
     * Prepara o pipeline do fundo (spec 033) para o formato e as amostras do alvo: triângulo no plano distante, depois
     * dos opacos, profundidade `less-equal` sem escrita. O ponto `scene_background` decide a cor; preparado de novo se o
     * alvo muda.
     */
    private prepareBackground(ctx: Ctx): void {
        const format = ctx.bound.slots.target.format ?? this.core.canvasFormat;
        const samples = ctx.bound.slots.target.sampleCount;
        // Com o alvo da luz que chega, o fundo escreve nele a própria radiância (spec 041).
        const light = ctx.bound.slots.light !== undefined;
        const id = `forward:background:${format}:${samples}${light ? ':light' : ''}`;
        if (this.backgroundId === id) return;
        if (this.backgroundId !== undefined) ctx.release(this.backgroundId);
        ctx.prepare({
            id,
            role: 'render',
            shader: forwardBackground,
            entryPoints: ['vs_background', light ? 'fs_background_light' : 'fs_background'],
            topology: 'triangle-list',
            cullMode: 'none',
            colorTargets: [{ format }, ...this.lightTargets(ctx, true)],
            depth: {
                format: 'depth32float',
                depthWriteEnabled: false,
                depthCompare: 'greater-equal',
            },
            multisample: { count: samples },
        });
        this.backgroundId = id;
    }

    /** Desenha o fundo no passe principal quando algum Resource contribui ao ponto `scene_background`. */
    private recordBackground(pass: RenderPass, bound: BoundFlow<ForwardSlots>): void {
        const id = this.backgroundId;
        if (id === undefined) return;
        const p = bound.pipelines.get(id);
        // Sem contribuinte o shader é o do pronto: nada a desenhar (fica a cor da limpeza).
        if (p?.role !== 'render' || !p.ready || p.descriptor.shader === forwardBackground) return;
        pass.bind.setPipeline(p.spec);
        p.bindTo(pass.bind);
        pass.draw.vertices(3);
    }

    /**
     * Pedido da refração (spec 034, R1): com a `Refraction` e os alvos dela alocados, os transmissivos com as duas faces
     * na profundidade própria, à frente dos opacos — o pixel guarda a distância à primeira interface vista e a face. O
     * passe é gravado (limpando o pedido) também sem transmissivos: a fila do quadro nunca lê um pedido antigo.
     */
    private recordRefractionRequest(
        frame: Frame,
        bound: BoundFlow<ForwardSlots>,
        plan: DrawPlan,
        reflected: boolean,
    ): void {
        const refraction = bound.slots.refraction;
        const view = refraction?.textureViewOf('request');
        const depth = refraction?.textureViewOf('requestDepth');
        if (view === undefined || depth === undefined) return;
        // Depois do pedido de reflexo dos opacos (`reflected`), sobre o pedido e a profundidade dele: o transmissivo à
        // frente de um opaco liso fica com o pixel.
        frame.render(
            {
                colorAttachments: [
                    reflected
                        ? { view, loadOp: 'load', storeOp: 'store' }
                        : { view, loadOp: 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store' },
                ],
                depthStencilAttachment: reflected
                    ? { view: depth, depthLoadOp: 'load', depthStoreOp: 'store' }
                    : {
                          view: depth,
                          depthClearValue: 0,
                          depthLoadOp: 'clear',
                          depthStoreOp: 'store',
                      },
            },
            'ForwardFlow.refractionRequest',
            (pass) => {
                this.recordSteps(pass, bound, plan, plan.refraction);
            },
        );
    }

    /**
     * Pedido de reflexo (spec 011, T114): os opacos com lobo especular ou verniz desenhados de novo no pedido da
     * refração (limpando-o) e no peso do reflexo, na profundidade do pedido — o fragmento só marca onde o lobo é liso.
     * Devolve se o passe foi gravado (o pedido da refração então soma-se a ele). Sem entidade com o pedido, nenhum passe.
     */
    private recordReflectionRequest(
        frame: Frame,
        bound: BoundFlow<ForwardSlots>,
        plan: DrawPlan,
    ): boolean {
        const refraction = bound.slots.refraction;
        const view = refraction?.textureViewOf('request');
        const depth = refraction?.textureViewOf('requestDepth');
        const reflectance = refraction?.textureViewOf('reflectance');
        if (view === undefined || depth === undefined || reflectance === undefined) return false;
        if (plan.mirrors === 0) return false;
        const cleared = (target: TextureViewSpec) => ({
            view: target,
            loadOp: 'clear' as const,
            clearValue: [0, 0, 0, 0] as const,
            storeOp: 'store' as const,
        });
        frame.render(
            {
                colorAttachments: [cleared(view), cleared(reflectance)],
                depthStencilAttachment: {
                    view: depth,
                    depthClearValue: 0,
                    depthLoadOp: 'clear',
                    depthStoreOp: 'store',
                },
            },
            'ForwardFlow.reflectionRequest',
            (pass) => {
                this.recordSteps(pass, bound, plan, plan.reflection);
            },
        );
        return true;
    }

    /**
     * O reflexo traçado vale na cena (spec 011, T114): a `Refraction` com o reflexo ligado e a estrutura de raios.
     * Então aloca o pedido, a profundidade dele e o peso do reflexo, e liga a profundidade dos opacos.
     */
    private reflectionActive(ctx: Ctx): boolean {
        const refraction = ctx.bound.slots.refraction?.resource as Refraction | undefined;
        if (refraction?.reflection !== true || ctx.bound.slots.rays?.resource === undefined)
            return false;
        if (!this.ensureRefractionRequest(ctx)) return false;
        this.resources.ensureAllocated(refraction, 'reflectance');
        return true;
    }

    /** O traçado já produz a radiância dos pedidos (o passe principal pode deixar a parte lisa para ele). */
    private reflectionTraced(ctx: Ctx): boolean {
        const refraction = ctx.bound.slots.refraction?.resource;
        return refraction !== undefined && this.resources.isProduced(refraction, 'radiance');
    }

    /** O estado do reflexo traçado mudou (ligado, estrutura de raios, traçado): as variantes dos opacos são refeitas. */
    private watchReflection(ctx: Ctx): void {
        const refraction = ctx.bound.slots.refraction?.resource as Refraction | undefined;
        const on = refraction?.reflection === true && ctx.bound.slots.rays?.resource !== undefined;
        const key = `${on}:${on && this.reflectionTraced(ctx)}`;
        if (key === this.reflectionKey) return;
        this.reflectionKey = key;
        this.materialFnDirty = true;
    }

    /**
     * Aloca o pedido da refração e a profundidade dele (spec 034) quando a cena tem a `Refraction` e liga a profundidade
     * dos opacos ao pedido: `false` sem ela (os transmissivos não desenham).
     */
    private ensureRefractionRequest(ctx: Ctx): boolean {
        const refraction = ctx.bound.slots.refraction?.resource;
        if (refraction === undefined) return false;
        this.resources.ensureAllocated(refraction, 'request');
        this.resources.ensureAllocated(refraction, 'requestDepth');
        this.bindSceneDepth(ctx);
        return true;
    }

    /** Pipelines de transmissivo da entidade (o pedido, com a `Refraction`), se a função dela os tem. */
    private transmissionOf(entry: EntityEntry): MaterialFnVariant['transmission'] {
        if (!isTransmissive(materialFunctionOf(entry))) return undefined;
        return this.materialFns.active(entry.entityId)?.transmission;
    }

    /**
     * A preparação do descarte (spec 034, T060d), marcada por evento: cada grupo com a caixa da geometria, o desenho
     * (indexado ou por vértices, a contagem de uma instância e, na malha adaptativa, o registro da geometria com a
     * contagem da GPU) e se descarta — triângulos sim; sprites e arame (do tamanho em pixels) desenham sempre. Sem função
     * de projeção da câmera e com o descarte ligado nos `FrameTargets`, o tronco e a oclusão valem. A lista das
     * instâncias desenhadas liga ao `draw_visible` quando muda.
     */
    private syncCulling(ctx: Ctx): void {
        const slots = ctx.bound.slots;
        this.cullGroups = this.cullGroupsOf(slots.renderables.groups);
        const targets = slots.targets?.resource as FrameTargets | undefined;
        this.culling.prepare(
            this.cullGroups,
            {
                // A projeção por função não é a `viewProjection` do tronco e da hierarquia: sem descarte.
                enabled: this.projection === undefined && targets?.data.culling !== 0,
                depth: slots.target.depth,
                multisampled: slots.target.sampleCount > 1,
            },
            slots.cullStats,
            this.state === 'cull',
        );
        this.bindVisible(ctx);
    }

    /**
     * Os vértices de uma geometria para quem os liga (o descarte): a chave e a fonte. Na geometria de série (spec 043) a
     * chave é a geometria e a fonte, a fatia atual pelo anel; na da CPU, o buffer (compartilhado por conteúdo).
     */
    private vertexBinding(
        geometry: Geometry,
    ): { readonly key: object; readonly source: BindingSource } | undefined {
        const buffer = this.resources.bufferOf(geometry, 'vertices');
        if (buffer?.subkind !== 'vertex') return undefined;
        if (this.resources.channelOf(geometry, 'vertices')?.allocated !== true)
            return { key: buffer, source: buffer };
        const source = sourceOfDescriptor(this.resources, geometry, 'vertices');
        return source === undefined ? undefined : { key: geometry, source };
    }

    /** Os grupos do descarte (a geometria, o desenho e se descarta) a partir dos grupos do slot. */
    private cullGroupsOf(
        source: BoundFlow<ForwardSlots>['slots']['renderables']['groups'],
    ): CullGroup[] {
        return source.map((group) => {
            const entry = group.representative;
            const geometry = entry.get(Geometry);
            const topology = entry.get(Material).topology;
            const vertices = this.vertexBinding(geometry);
            const indices = this.resources.bufferOf(geometry, 'indices');
            const edges = this.resources.bufferOf(geometry, 'wireEdges');
            const source = this.resources.bufferOf(geometry, 'indirect');
            const sprites = topology === 'point-list';
            const wire = topology === 'line-list';
            const indexed = !sprites && !wire && indices?.subkind === 'index';
            const drawCount = sprites
                ? 6 * geometry.vertexCount
                : wire
                  ? 6 * (edges?.subkind === 'index' ? edges.count >> 1 : 0)
                  : indexed
                    ? (indices?.count ?? 0)
                    : geometry.vertexCount;
            return {
                key: group.key,
                first: group.first,
                count: group.count,
                vertices,
                cull: !sprites && !wire,
                deforming: this.resources.hasGpuWriter(geometry, 'vertices'),
                indexed,
                drawCount,
                ...(source?.subkind === 'indirect' && !sprites
                    ? { source: { buffer: source, offset: wire ? 20 : 0 } }
                    : {}),
            };
        });
    }

    /** A lista das instâncias desenhadas (do descarte) no `draw_visible`, religada quando muda (modo, realocação). */
    private bindVisible(ctx: Ctx): void {
        const visible = this.culling.visible;
        if (visible === undefined) return;
        const r = visible as { buffer?: object; offset?: number; size?: number };
        const key = `${this.idOf(r.buffer ?? visible)}:${r.offset ?? 0}:${r.size ?? 0}`;
        if (key === this.boundVisible) return;
        ctx.bind(new Map([[drawVisibleResource, visible]]));
        this.boundVisible = key;
    }

    /** Ids estáveis dos buffers (a chave da lista ligada). */
    private readonly ids = new WeakMap<object, number>();
    private nextId = 1;
    private idOf(o: object): number {
        let id = this.ids.get(o);
        if (id === undefined) {
            id = this.nextId++;
            this.ids.set(o, id);
        }
        return id;
    }

    /** A profundidade dos opacos (com ou sem amostras) ligada ao pedido da refração, religada quando muda. */
    private bindSceneDepth(ctx: Ctx): void {
        const sceneDepth = ctx.bound.slots.target.depth;
        if (sceneDepth === undefined || sceneDepth === this.sceneDepthBound) return;
        ctx.bind(
            new Map<BindingKey, BindingSource>([
                [
                    ctx.bound.slots.target.sampleCount > 1
                        ? transmissionResources.sceneDepthMs
                        : transmissionResources.sceneDepth,
                    sceneDepth,
                ],
            ]),
        );
        this.sceneDepthBound = sceneDepth;
    }

    /** Os parâmetros, o substituto e o descarte são do `ForwardWork` (a C2 os libera com ele). */
    override dispose(): void {
        for (const off of this.offs) off();
        this.culling.dispose();
    }

    /** Pool da geometria diferencial das superfícies (ou o substituto), religado quando muda. */
    private bindDiff(ctx: Ctx): void {
        const buffer =
            ctx.bound.slots.diffs?.buffer
            ?? (this.resources.bufferOf(this.work, DUMMY_DIFF) as StorageBufferSpec);
        if (buffer !== this.boundDiff) {
            this.boundDiff = buffer;
            ctx.bind(new Map([[surfaceDiffReadResource, buffer]]));
        }
        // Os atributos por vértice das geometrias de grafo (spec 049), pelo mesmo caminho.
        const attributes =
            ctx.bound.slots.vertexAttributes?.buffer
            ?? (this.resources.bufferOf(this.work, DUMMY_ATTRIBUTES) as StorageBufferSpec);
        if (attributes !== this.boundAttributes) {
            this.boundAttributes = attributes;
            ctx.bind(new Map([[vertexAttributesReadResource, attributes]]));
        }
    }

    /**
     * Prepara os pipelines do shader de cada material que entrou na cena — das entidades `ids` (as adicionadas), ou de
     * todas — conforme a topologia do material (spec 008): triângulos com as duas orientações de face; pontos (sprites)
     * e linhas (arame: as arestas da geometria em quads com espessura) com um pipeline por vertex buffer de geometria.
     * Custo proporcional às entidades novas, não à cena. Material cujo pool ainda não existe fica pendente e é tentado
     * de novo em `framePrepare`.
     */
    private prepareMaterials(ctx: Ctx, ids?: readonly EntityId[]): void {
        const renderables = ctx.bound.slots.renderables;
        const entries =
            ids === undefined
                ? renderables.entries
                : ids.map((id) => renderables.entry(id)).filter((e) => e !== undefined);
        const format = ctx.bound.slots.target.format ?? this.core.canvasFormat;
        const samples = ctx.bound.slots.target.sampleCount;
        for (const entry of entries) {
            this.uncheckedGeometries.add(entry.get(Geometry));
            if (this.isInstancedPiece(entry)) {
                this.prepareInstancedPiece(ctx, entry, format, samples);
                continue;
            }
            const material = entry.get(Material);
            const topology = material.topology;
            const perGeometry = topology === 'point-list' || topology === 'line-list';
            if (this.materialShader.has(material) && !perGeometry) {
                this.pendingMaterials.delete(entry.entityId);
                continue;
            }
            const desc = material.getPipelineDescriptors()[0];
            this.pendingMaterials.delete(entry.entityId);
            if (desc === undefined) continue; // material sem shader de forward: nunca desenhado
            const pool = this.resources.poolKeyForResource(material);
            if (pool === undefined || this.resources.poolInfo(pool) === undefined) {
                this.pendingMaterials.add(entry.entityId);
                continue;
            }
            this.materialShader.set(material, desc.id);
            if (perGeometry) {
                this.materialDraw.set(material, { topology });
                this.prepareGeometryPipeline(
                    ctx,
                    entry.entityId,
                    desc,
                    entry.get(Geometry),
                    format,
                );
                continue;
            }
            const known = this.materialPipelines.get(desc.id);
            if (known !== undefined) {
                this.materialDraw.set(material, { topology, pipelines: known });
                continue;
            }
            const variant = (frontFace: GPUFrontFace): string => {
                const descriptor: PipelineDescriptor = {
                    ...desc,
                    id: `forward:${desc.id}:${frontFace}`,
                    topology,
                    // As faces de trás pelo material (dois lados: `cullMode` 'none' no descritor dele; T061a).
                    cullMode: topology === 'triangle-list' ? (desc.cullMode ?? 'back') : 'none',
                    frontFace,
                    vertexBuffers: SURFACE_VERTEX_LAYOUT,
                    colorTargets: [{ format }, ...this.lightTargets(ctx, true)],
                    // Depois do passe de profundidade só o fragmento visível passa (o igual); sem o passe, `less-equal`
                    // dá o mesmo que o teste comum fora dos empates exatos.
                    depth: {
                        format: 'depth32float',
                        depthWriteEnabled: true,
                        depthCompare: this.depthPrepass ? 'greater-equal' : 'greater',
                    },
                    multisample: { count: samples },
                    ...(this.preferAsync ? { preferAsync: true } : {}),
                };
                ctx.prepare(descriptor);
                this.baseDescriptors.set(descriptor.id, descriptor);
                this.prepareVariant(ctx, descriptor);
                if (this.depthPrepass && topology === 'triangle-list') {
                    const depth: PipelineDescriptor = {
                        ...descriptor,
                        id: `${descriptor.id}:depth`,
                        // O fragmento vazio: o passe tem o anexo de cor, e o pipeline o declara sem escrever nele.
                        entryPoints: [
                            ...descriptor.entryPoints.filter((e) => e.startsWith('vs_')),
                            'fs_depth',
                        ],
                        colorTargets: [{ format, writeMask: 0 }, ...this.lightTargets(ctx, false)],
                        depth: {
                            format: 'depth32float',
                            depthWriteEnabled: true,
                            depthCompare: 'greater',
                        },
                    };
                    ctx.prepare(depth);
                    this.depthPipelines.set(descriptor.id, depth.id);
                    this.prepareVariant(ctx, depth);
                }
                if (samples === 1 && topology === 'triangle-list') {
                    // Passe de movimento (spec 034): o mesmo vértice (a mesma profundidade, bit a bit), teste igual sem
                    // escrita, o deslocamento do pixel no alvo rgba16float.
                    const motionOf = (surface: boolean): PipelineDescriptor => ({
                        ...descriptor,
                        id: `${descriptor.id}:${surface ? 'surfaceMotion' : 'motion'}`,
                        // A superfície dos transmissivos: as duas faces, como o pedido (a mais próxima passa no igual).
                        ...(surface ? { cullMode: 'none' as const } : {}),
                        entryPoints: [
                            ...descriptor.entryPoints.filter((e) => e.startsWith('vs_')),
                            'fs_motion',
                        ],
                        colorTargets: [
                            {
                                format: 'rgba16float',
                                // Só vermelho e verde (`GPUColorWrite.RED | GREEN`).
                                ...(surface ? { writeMask: 0x3 } : {}),
                            },
                        ],
                        depth: {
                            format: 'depth32float',
                            depthWriteEnabled: false,
                            depthCompare: 'equal',
                        },
                    });
                    const motion = motionOf(false);
                    ctx.prepare(motion);
                    this.motionPipelines.set(descriptor.id, motion.id);
                    const surface = motionOf(true);
                    ctx.prepare(surface);
                    this.surfaceMotionPipelines.set(descriptor.id, surface.id);
                }
                return descriptor.id;
            };
            const pipelines = { ccw: variant('ccw'), cw: variant('cw') };
            this.materialPipelines.set(desc.id, pipelines);
            this.materialDraw.set(material, { topology, pipelines });
        }
    }

    /** A entidade é a peça instanciada de um grafo de geometria (spec 049)? */
    private isInstancedPiece(entry: EntityEntry): boolean {
        return entry.resources.some((r) => r instanceof InstancedPiece);
    }

    /**
     * Prepara os pipelines da peça instanciada `entry` (spec 049): o vértice `vs_instanced` com as matrizes das cópias e o
     * registro da peça (o `Renderable` dela e a base das matrizes) ligados só a eles, a cor e — sem MSAA — o movimento. A
     * quantidade de instâncias é a do registro de desenho do `GraphInstances`, escrito na GPU. Sem os buffers ainda, a
     * peça fica para o quadro seguinte.
     */
    private prepareInstancedPiece(
        ctx: Ctx,
        entry: EntityEntry,
        format: GPUTextureFormat,
        samples: number,
    ): void {
        if (this.instancedPieces.has(entry.entityId)) return;
        const piece = entry.resources.find((r): r is InstancedPiece => r instanceof InstancedPiece);
        const desc = entry.get(Material).getPipelineDescriptors()[0];
        if (piece === undefined || desc === undefined) return;
        const worlds = this.resources.bufferOf(piece.instances, 'worlds');
        const draw = this.resources.bufferOf(piece.instances, 'draw');
        const renderable = this.resources.poolSlotOf('Renderable', entry.entityId);
        if (
            worlds?.subkind !== 'storage'
            || draw?.subkind !== 'indirect'
            || renderable === undefined
        ) {
            this.pendingMaterials.add(entry.entityId);
            return;
        }
        this.pendingMaterials.delete(entry.entityId);
        // O registro da peça: um uniform próprio no trabalho do estágio, escrito uma vez.
        const uniformId = `forward_instance_piece:${entry.entityId}`;
        this.instancePieceIds.push(uniformId);
        this.work.use({
            descriptors: () => [
                { id: uniformId, role: 'uniform', schema: InstancePieceSchema, upload: 'never' },
            ],
        });
        this.work.refresh();
        const uniform = this.resources.bufferOf(this.work, uniformId);
        if (uniform?.subkind !== 'uniform') return;
        this.resources.writeNow(
            this.work,
            uniformId,
            InstancePieceSchema.pack({
                renderable,
                base: piece.piece * piece.instances.options.capacity,
            }),
        );
        const id = `forward:${desc.id}:instanced:${entry.entityId}`;
        const motion = samples === 1 ? `${id}:motion` : undefined;
        const bindOf = (pipeline: string): [BindingKey, BindingSource][] => [
            [{ pipeline, resource: instanceWorldsReadResource }, worlds],
            [{ pipeline, resource: instancePieceResource }, uniform],
        ];
        ctx.bind(new Map([...bindOf(id), ...(motion !== undefined ? bindOf(motion) : [])]));
        const color: PipelineDescriptor = {
            ...desc,
            id,
            shader: forwardInstanced,
            entryPoints: ['vs_instanced', ...desc.entryPoints.filter((e) => e.startsWith('fs_'))],
            topology: 'triangle-list',
            cullMode: desc.cullMode ?? 'back',
            frontFace: 'ccw',
            vertexBuffers: SURFACE_VERTEX_LAYOUT,
            colorTargets: [{ format }, ...this.lightTargets(ctx, true)],
            depth: {
                format: 'depth32float',
                depthWriteEnabled: true,
                depthCompare: this.depthPrepass ? 'greater-equal' : 'greater',
            },
            multisample: { count: samples as 1 | 4 },
            ...(this.preferAsync ? { preferAsync: true } : {}),
        };
        ctx.prepare(color);
        if (motion !== undefined) {
            ctx.prepare({
                ...color,
                id: motion,
                entryPoints: ['vs_instanced', 'fs_motion'],
                colorTargets: [{ format: 'rgba16float' }],
                depth: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' },
            });
        }
        this.instancedPieces.set(entry.entityId, {
            id,
            motion,
            draw,
            offset: piece.piece * SetCountSchema.stride + SET_COUNT_DRAW_OFFSET,
        });
    }

    /**
     * Pipeline do material sobre a geometria da entidade (sprites ou arame): os vértices da geometria — e, no arame, as
     * arestas dela (`wireEdges`) — são bindings privados do pipeline, lidos como storage. Um por (shader, vertex
     * buffer), contado por entidade. O arame mistura por alfa (borda suavizada) sem escrever profundidade.
     */
    private prepareGeometryPipeline(
        ctx: Ctx,
        entity: EntityId,
        desc: PipelineDescriptor,
        geometry: Geometry,
        format: GPUTextureFormat,
    ): void {
        const vertices = this.resources.bufferOf(geometry, 'vertices');
        if (vertices?.subkind !== 'vertex' || this.geometryOfEntity.has(entity)) return;
        const wire = desc.topology === 'line-list';
        const samples = ctx.bound.slots.target.sampleCount;
        // As arestas do arame só são alocadas quando um material de arame as usa.
        const edges = wire ? this.resources.ensureAllocated(geometry, 'wireEdges') : undefined;
        if (wire && edges?.subkind !== 'index') {
            this.warnWithoutEdges(geometry);
            return;
        }
        // A geometria de série (spec 043) troca de buffer a cada gravação: a chave é ela; a da CPU, o buffer compartilhado.
        const series = this.resources.channelOf(geometry, 'vertices')?.allocated === true;
        const keyOf: object = series ? geometry : vertices;
        const n = this.geometryKeys.get(keyOf) ?? this.newGeometryKey(keyOf);
        // As fontes pela série: a fatia atual e a do fim do quadro anterior, que o bind group acompanha.
        const now = sourceOfDescriptor(this.resources, geometry, 'vertices') ?? vertices;
        const before = previousSourceOfDescriptor(this.resources, geometry, 'vertices') ?? vertices;
        const key = `${desc.id}|${n}`;
        let pipeline = this.geometryPipelines.get(key);
        if (pipeline === undefined) {
            const id = `forward:${desc.id}:${wire ? 'wire' : 'points'}:${n}`;
            // Sprites sem MSAA: o passe de movimento (spec 034) com os vértices do quadro anterior.
            const motion = !wire && samples === 1 ? `${id}:motion` : undefined;
            const at = (resource: WgslResource): BindingKey => ({ pipeline: id, resource });
            ctx.bind(
                new Map<BindingKey, BindingSource>(
                    wire
                        ? [
                              [at(wireVerticesResource), now],
                              [at(wireEdgesResource), edges! as IndexBufferSpec],
                          ]
                        : [
                              [at(pointVerticesResource), now],
                              [at(pointPreviousVerticesResource), before],
                              ...(motion !== undefined
                                  ? ([
                                        [
                                            { pipeline: motion, resource: pointVerticesResource },
                                            now,
                                        ],
                                        [
                                            {
                                                pipeline: motion,
                                                resource: pointPreviousVerticesResource,
                                            },
                                            before,
                                        ],
                                    ] as const)
                                  : []),
                          ],
                ),
            );
            const color: PipelineDescriptor = {
                ...desc,
                id,
                topology: 'triangle-list',
                cullMode: 'none',
                colorTargets: [{ format }, ...this.lightTargets(ctx, false)],
                depth: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
                // Arame sem mistura: escreve profundidade como um opaco e a ordem de desenho não importa. A borda é
                // suavizada pelo MSAA; o alfa da cor vira a fração das amostras cobertas (alpha-to-coverage).
                multisample: {
                    count: samples,
                    ...(wire && samples > 1 ? { alphaToCoverageEnabled: true } : {}),
                },
                ...(this.preferAsync ? { preferAsync: true } : {}),
            };
            ctx.prepare(color);
            if (motion !== undefined) {
                ctx.prepare({
                    ...color,
                    id: motion,
                    entryPoints: [
                        ...color.entryPoints.filter((e) => e.startsWith('vs_')),
                        'fs_motion',
                    ],
                    colorTargets: [{ format: 'rgba16float' }],
                    depth: {
                        format: 'depth32float',
                        depthWriteEnabled: false,
                        depthCompare: 'equal',
                    },
                });
                this.motionPipelines.set(id, motion);
            }
            pipeline = { id, users: 0, geometry, motion };
            this.geometryPipelines.set(key, pipeline);
        }
        pipeline.users++;
        this.geometryOfEntity.set(entity, key);
    }

    /** Número estável de um vertex buffer (nome dos pipelines por geometria). */
    private newGeometryKey(vertices: object): number {
        const n = this.geometryCounter++;
        this.geometryKeys.set(vertices, n);
        return n;
    }

    /** Entidades que saíram: libera o pipeline por geometria com a última entidade que o usava. */
    private releaseGeometryPipelines(ctx: Ctx, ids: readonly EntityId[]): void {
        for (const id of ids) {
            const key = this.geometryOfEntity.get(id);
            if (key === undefined) continue;
            this.geometryOfEntity.delete(id);
            const pipeline = this.geometryPipelines.get(key)!;
            if (--pipeline.users > 0) continue;
            this.geometryPipelines.delete(key);
            ctx.release(pipeline.id);
            if (pipeline.motion !== undefined) {
                ctx.release(pipeline.motion);
                this.motionPipelines.delete(pipeline.id);
            }
        }
    }

    /** Pipeline por geometria (sprites e arame) da entidade. */
    private geometryPipelineOf(entry: EntityEntry): string | undefined {
        const key = this.geometryOfEntity.get(entry.entityId);
        return key === undefined ? undefined : this.geometryPipelines.get(key)?.id;
    }

    /**
     * Antes da gravação: confere uma vez as geometrias que entraram (os escritores declaram `owns` nas transições de
     * entrada, antes deste ponto) — aviso único de geometria escrita pela GPU sem escritor. Nada por quadro com a cena
     * parada.
     */
    private checkWriters(): void {
        if (this.uncheckedGeometries.size === 0) return;
        for (const geometry of this.uncheckedGeometries) this.warnWithoutWriter(geometry);
        this.uncheckedGeometries.clear();
    }

    /** Geometria com vértices escritos só pela GPU e sem escritor declarado: aviso único (desenhada com zeros). */
    private warnWithoutWriter(geometry: Geometry): void {
        if (this.warnedWriter.has(geometry)) return;
        const vertices = geometry.getDescriptors().find((d) => d.id === 'vertices');
        if (vertices?.upload !== 'never' || this.resources.hasGpuWriter(geometry, 'vertices'))
            return;
        this.warnedWriter.add(geometry);
        const id = this.world.entityIdOfResource(geometry);
        console.warn(
            `[ForwardFlow] A geometria da entidade ${id ?? '?'} tem vértices escritos só pela GPU (upload 'never') e `
                + 'nenhum estágio declara owns sobre eles: é desenhada sem conteúdo.',
        );
    }

    /** Material de arame numa geometria sem arestas (`wireEdges`): aviso único, fora do desenho. */
    private warnWithoutEdges(geometry: Geometry): void {
        if (this.warnedWriter.has(geometry)) return;
        this.warnedWriter.add(geometry);
        const id = this.world.entityIdOfResource(geometry);
        console.warn(
            `[ForwardFlow] A geometria da entidade ${id ?? '?'} não declara arestas de arame (wireEdges): o material de `
                + 'linhas não a desenha.',
        );
    }

    /**
     * Projeção de ponto da câmera ativa (spec 009): com uma `CameraFunction` que define `camera_project` na entidade
     * da câmera, prepara a variante de cada pipeline de material com o adaptador da função (e libera as da função
     * anterior); sem ela, as variantes saem e o desenho volta à `viewProjection`.
     */
    private syncProjection(ctx: Ctx): void {
        const slots = ctx.bound.slots;
        const cameraId = this.world.entityIdOfResource(slots.camera.resource);
        const entry = cameraId === undefined ? undefined : slots.cameraFunctions.entry(cameraId);
        const fn = entry?.get(CameraFunction);
        const projecting = fn?.projects === true ? fn : undefined;
        this.cameraFnSlot =
            projecting === undefined || cameraId === undefined
                ? 0
                : (this.resources.poolSlotOf(projecting.record.name, cameraId) ?? 0);
        if (projecting?.module === this.projection?.module && projecting === this.projection?.fn)
            return;
        if (this.projection !== undefined) {
            for (const id of this.projection.variants.values()) ctx.release(id);
            this.projection = undefined;
        }
        if (projecting === undefined) return;
        this.projection = {
            fn: projecting,
            module: projecting.module,
            variants: new Map(),
            rejected: false,
        };
        for (const descriptor of this.baseDescriptors.values())
            this.prepareVariant(ctx, descriptor);
    }

    /** Variante de projeção de um pipeline de material (quando a câmera ativa projeta por função). */
    private prepareVariant(ctx: Ctx, base: PipelineDescriptor): void {
        const projection = this.projection;
        if (projection === undefined || projection.variants.has(base.id)) return;
        const id = `${base.id}|camera:${projection.module.name}`;
        ctx.prepare({
            ...base,
            id,
            shader: bindPoints(
                base.shader,
                new Map([[forwardCameraClip, forwardCameraAdapter(projection.module)]]),
            ),
            verify: true,
            extensions: [projection.fn],
        });
        projection.variants.set(base.id, id);
    }

    /** A variante de projeção pronta de `id`, se a câmera ativa projeta por função. */
    private projected(bound: BoundFlow<ForwardSlots>, id: string): PreparedRender | undefined {
        const projection = this.projection;
        if (projection === undefined || projection.rejected) return undefined;
        const variant = projection.variants.get(id);
        const prepared = variant === undefined ? undefined : bound.pipelines.get(variant);
        return prepared?.role === 'render' && prepared.ready ? prepared : undefined;
    }

    /**
     * Os parâmetros do desenho (a câmera ativa é do uniform dela, `active_camera`; o tempo, do relógio da cena): o
     * tamanho do alvo e o slot da função de projeção — escritos por evento, quando mudam.
     */
    private writeFrameParams(): void {
        // Tamanho do alvo em pixels: a espessura das linhas do arame é em pixels de tela.
        const { width, height } = this.targetSize() ?? { width: 1, height: 1 };
        const key = `${width}x${height}:${this.cameraFnSlot}`;
        if (key === this.writtenFrame) return;
        this.resources.writeNow(
            this.work,
            FRAME_PARAMS,
            ForwardFrameParamsSchema.pack({
                cameraFnSlot: this.cameraFnSlot,
                viewport: [width, height],
            }),
        );
        this.writtenFrame = key;
    }
}
