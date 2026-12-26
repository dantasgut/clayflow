import { sourceOfDescriptor } from '../../scene/consumers/strategies/sourceOfDescriptor';
import { MPMSoftSchema } from '../../elements/physics/bodies/schemas/MPMSoftSchema';
import { FEMSchema } from '../../elements/physics/bodies/schemas/FEMSchema';
import { XPBDSoftSchema } from '../../elements/physics/bodies/schemas/XPBDSoftSchema';
import { MPMFluidSchema } from '../../elements/physics/bodies/schemas/MPMFluidSchema';
import { PBFSchema } from '../../elements/physics/bodies/schemas/PBFSchema';
import { SPHSchema } from '../../elements/physics/bodies/schemas/SPHSchema';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import { NONE, WORKGROUP_SIZE as ENGINE_WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import type {
    AnyBufferSpec,
    EngineCore,
    Frame,
    IndexBufferSpec,
    IndirectBufferSpec,
    RenderTarget,
    VertexBufferSpec,
} from '../../scene/contracts/gpu';
import type { ChannelInfo, ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { FlowWork, type WorkContext } from '../../scene/flows/FlowWork';
import type {
    BindingKey,
    BindingSource,
    BoundFlow,
    PreparedCompute,
    PreparedRender,
    TransitionContext,
} from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { Flow } from '../../scene/flows/Flow';
import {
    slot,
    type ChannelSlot,
    type DrawGroup,
    type EntitiesSlot,
    type EntityEntry,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../scene/flows/slots';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import type { World } from '../../scene/world/World';
import { Geometry } from '../../elements/geometry/Geometry';
import { InstanceRange } from '../../elements/geometry/InstanceRange';
import {
    geometryViewDescriptor,
    type GeometryViewPart,
} from '../../elements/geometry/GeometryView';
import { MaterialFunction } from '../../elements/extension/MaterialFunction';
import { Material, type ParticleOccluderKind } from '../../elements/material/Material';
import { PointSpriteMaterial } from '../../elements/material/PointSpriteMaterial';
import { ParticleBody } from '../../elements/physics/bodies/ParticleBody';
import { LightViewAtlas } from '../../elements/scene/LightViewAtlas';
import { SHADOW_MAX_LEVELS, SHADOW_PAGE_STRIDE, ShadowMap } from '../../elements/scene/ShadowMap';
import { liveShadowViews, type LiveShadowView } from '../../elements/scene/shadowCaster';
import { Transform } from '../../elements/scene/Transform';
import { PerStepUniforms } from '../../elements/gpu/compute/PerStepUniforms';
import { GpuWordSchema, wordBuffer } from '../../elements/gpu/compute/schemas';
import { vertexBoundsResource } from '../../elements/gpu/shaders/vertexBounds';
import {
    ShadowBoundsGeometrySchema,
    ShadowGroupDrawSchema,
    ShadowInstanceSchema,
    ShadowPagesParamsSchema,
    ShadowSpriteSourceSchema,
    shadowViewSlots,
} from './renderSchemas';
import { shadowDepth, shadowPages, shadowResources } from './shaders';

const WORKGROUP_SIZE = ENGINE_WORKGROUP_SIZE.value;

/** Slots do estágio de sombra. */
export interface ShadowSlots extends SlotMap {
    /** O atlas único da cena (spec 013): as vistas de sombra vivas, as faixas e o reservatório. */
    readonly lightViewAtlas: SingletonSlot<false>;
    /** Pool `WorldTransform` (matriz de mundo pelo slot da entidade). */
    readonly world: PoolSlot<false>;
    /** Pool `ShadowMatrix` (o referencial do quadro, produzido na GPU pelo `ShadowMatrixFlow`). */
    readonly matrices: PoolSlot<false>;
    /** Entidades desenhadas no mapa (geometria + transform), em grupos por (geometria, orientação) mantidos pela C2. */
    readonly casters: EntitiesSlot;
    /** A série `ShadowMatrix` (o referencial do quadro anterior, atraso 1: o dos pedidos do quadro anterior). */
    readonly matricesSeries: ChannelSlot<false>;
    /** A série dos pedidos de páginas do atlas (o quadro anterior, pelo `ShadowRequestFlow`; uma faixa por vista). */
    readonly requests: ChannelSlot<false>;
    /**
     * A série do atlas (as tabelas das vistas no começo e as páginas físicas: o alvo do desenho; o quadro anterior segue
     * no de agora).
     */
    readonly atlas: ChannelSlot<false>;
    /** A série dos retângulos das instâncias no plano da luz de cada vista (quem se moveu). */
    readonly rects: ChannelSlot<true>;
    /** A série por páginas das caixas dos aglomerados das malhas grandes (refeitas só quando a geometria muda). */
    readonly clusterBoxes: ChannelSlot<true>;
    /** Corpos de partículas desenhados como sprites (os que projetam: `castsShadow` do material). */
    readonly sprites: EntitiesSlot;
    /** O espaço de trabalho do passe (spec 039). */
    readonly work: WorkSlot<ShadowWork>;
}

/** Reserva dos pares instância × página suja por quadro (4 MB; o que passa fica para os quadros seguintes). */
const PAIR_CAPACITY = 1 << 20;
/**
 * Instâncias dinâmicas por quadro na lista que suja as páginas de uma vista (além disso, todas as páginas dela são
 * redesenhadas).
 */
const DYNAMIC_CAP = 1024;
/** Palavras da seção de estado (os contadores) e do estado de cada vista (`SPV_STATE`). */
const STATE_WORDS = 32;
const VIEW_STATE_WORDS = 32;
/** Palavras de um grupo de desenho em `sp_groups` (`SP_GROUP_WORDS`) e os bits dele (`SP_GROUP_*`). */
const GROUP_WORDS = 6;
const GROUP_DEFORMING = 1;
const GROUP_MORE = 2;
/** Todas as vistas de sombra (o grupo desenhado com a malha de sempre). */
const ALL_VIEWS = 0xffff;
/** Palavras de um registro de argumentos indiretos. */
const INDIRECT_WORDS = 5;
/**
 * Malhas grandes em aglomerados (ver `shadow_pages.wgsl`, etapa 8): a geometria indexada em `uint32` de pelo menos
 * tantos triângulos (na malha adaptativa, a capacidade do nível máximo; a contagem do quadro vem da GPU), num grupo de
 * até `CLUSTER_MAX_INSTANCES` instâncias, é desenhada por aglomerados de `CLUSTER_TRIS` triângulos — cada um só nas
 * páginas sujas que a forma dele, vista da luz, toca — em vez da malha inteira em cada página suja (o custo deixa de
 * ser triângulos × páginas).
 */
const CLUSTER_MIN_TRIANGLES = 16384;
const CLUSTER_TRIS = 32;
const CLUSTER_MAX_INSTANCES = 16;
/** Lugares da lista de um grupo por aglomerado (`SP_CLUSTER_SLOTS`). */
const CLUSTER_SLOTS = 32;
/** Aglomerados de um grupo, no máximo (o índice do aglomerado tem 20 bits na lista). */
const CLUSTER_MAX = 1 << 20;

/**
 * Um grupo em aglomerados: o primeiro aglomerado (global), quantos, os índices da malha (a capacidade), o registro
 * indireto da geometria cuja contagem vem da GPU (a malha adaptativa; senão `undefined`), o pipeline do desenho (ligado
 * aos vértices e aos índices da geometria) e se o pipeline e o kernel das caixas estão prontos.
 */
interface ClusterPlan {
    readonly first: number;
    readonly count: number;
    readonly indexCount: number;
    readonly countSource: AnyBufferSpec | undefined;
    readonly pipeline: string;
    readonly ready: boolean;
}
/**
 * Sprites que projetam (esferas impostoras; `shadow_pages.wgsl`, etapa 9): palavras por entrada da lista dos pares
 * (sprite, página suja), entradas por ponto reservadas (os níveis que o disco alcança) e o teto da lista.
 */
const SPRITE_ENTRY_WORDS = 5;
const SPRITE_ENTRIES_PER_POINT = 8;
const SPRITE_LIST_MAX = 1 << 19;
/** O piso da lista de pares (sprite, página): o que poucos sprites grandes ocupam (vários níveis e páginas cada). */
const SPRITE_LIST_MIN = 4096;

/**
 * Uma fonte de sprites que projetam: os pontos (o buffer, o primeiro registro, quantos, o passo e a posição em
 * palavras), a instância da matriz de mundo (vértices de uma geometria) ou nenhuma (partículas), se se move sozinha e o
 * raio.
 */
interface SpriteSource {
    /** Os pontos: a chave do kernel (o buffer do pool, ou a geometria de série) e a fonte ligada. */
    readonly points: { readonly key: object; readonly source: BindingSource };
    readonly first: number;
    readonly count: number;
    readonly strideWords: number;
    readonly posOffsetWords: number;
    readonly instance: number;
    readonly dynamic: boolean;
    readonly radius: number;
    /** Os tipos de ponto (`ParticleOccluder.kinds`) e a palavra do tipo no ponto; sem eles, o raio único. */
    readonly kinds?:
        | { readonly offsetWords: number; readonly of: readonly ParticleOccluderKind[] }
        | undefined;
}

/**
 * Um desenho do quadro: o nome do pipeline (buscado a cada quadro e posto quando é outro), as regiões e a malha (nos
 * aglomerados, sem buffers).
 */
interface DrawStep {
    readonly pipeline: string;
    readonly region: number;
    readonly args: number;
    readonly vertices: VertexBufferSpec | undefined;
    /** A série dos vértices (spec 043): a fatia atual buscada a cada gravação. */
    readonly series: ChannelInfo | undefined;
    readonly indices: IndexBufferSpec | undefined;
}

/**
 * O que o `dispatch` grava, montado quando um evento marca o estágio (nada disso é refeito por quadro): as invocações
 * de cada etapa das páginas, as caixas das geometrias e dos aglomerados, as fontes de sprites, as cópias das contagens
 * de índices e os desenhos. Os pipelines do estágio não ficam guardados: o motor não avisa quando um perde as fontes ou
 * é trocado, então o `dispatch` os busca pelo nome e confere a prontidão a cada quadro.
 */
interface FramePlan {
    readonly target: RenderTarget;
    readonly args: IndirectBufferSpec;
    readonly dispatch: IndirectBufferSpec;
    readonly clear: number;
    readonly instances: number;
    readonly entries: number;
    readonly levels: number;
    readonly span: number;
    readonly bounds: readonly { readonly kernel: string; readonly region: number }[];
    readonly clusters: readonly {
        readonly kernel: string;
        readonly region: number;
        readonly count: number;
    }[];
    readonly sprites: readonly {
        readonly rect: string;
        readonly pairs: string;
        readonly region: number;
        readonly count: number;
    }[];
    /** Há sprites que projetam (o desenho deles, `SPRITE_PIPELINE`). */
    readonly spriteDraw: boolean;
    readonly spriteArgs: number;
    readonly copies: readonly {
        readonly source: AnyBufferSpec;
        readonly target: AnyBufferSpec;
        readonly offset: number;
    }[];
    readonly draws: readonly DrawStep[];
}

/** Os kernels de uma fonte de sprites (ligados aos pontos dela). */
interface SpriteKernels {
    readonly rect: string;
    readonly pairs: string;
    readonly generation: string;
}

/**
 * A vista da luz (spec 041, R20) que o estágio pede às geometrias que se refazem por vista (a malha adaptativa): a malha
 * pelo erro em texels do nível do mapa onde cada retalho cai, com orçamento constante, no lugar da malha da câmera. Uma
 * por vista de sombra (spec 013, R11): a chave leva o índice da vista.
 */
function lightViewKey(view: number): string {
    return `light:${view}`;
}

/**
 * Vistas de sombra com malha própria por superfície, no máximo (spec 013, R11): cada uma custa à superfície uma malha
 * com o orçamento da vista e a adaptação dela; as vistas além dessas desenham a malha da câmera.
 */
export const SHADOW_MESH_VIEWS = 4;

/** Bit da palavra de grupo de cada instância: fora do desenho (ver `shadow_pages_constants.wgsl`). */
const SKIP = 0x80000000;

/**
 * Um grupo de desenho das páginas: as instâncias de um grupo da C2 com a malha que uma ou mais vistas de sombra
 * desenham — a de sempre ou, na geometria com malha por vista, a da vista `meshView` — e as vistas em que entra (um bit
 * por vista). `more`: o grupo de desenho seguinte desenha as mesmas instâncias (em outras vistas).
 */
interface DrawUnit {
    readonly group: DrawGroup;
    readonly meshView: number | undefined;
    readonly mask: number;
    readonly more: boolean;
}

const PARAMS = 'shadow_pages_params';
const SCRATCH = 'shadow_pages_scratch';
const GROUPS = 'shadow_pages_groups';
const ARGS = 'shadow_pages_args';
const PAIRS = 'shadow_pages_pairs';
const DISPATCH = 'shadow_pages_dispatch';
const SPRITES = 'shadow_pages_sprites';
const RECTS = 'rects';
const CLUSTER_BOXES = 'clusterBoxes';
/** Palavras de uma caixa de aglomerado (6 `f32`): o registro da página na série das caixas. */
const CLUSTER_BOX_WORDS = 6;
/**
 * O anexo do desenho das páginas (T060h): o passe de desenho do WebGPU pede um; a escrita dele fica desligada (a
 * profundidade vai ao atlas em buffer). Do tamanho de uma página com a borda.
 */
const RASTER = 'shadow_raster';

/** Capacidades do trabalho (crescem por dobra). */
interface Capacity {
    groups: number;
    instances: number;
    /** Aglomerados das malhas grandes e as palavras das listas deles. */
    clusters: number;
    clusterList: number;
    /** Fontes de sprites (lugares na série dos retângulos) e entradas da lista dos pares deles. */
    sprites: number;
    spriteList: number;
    /** Páginas por nível de uma faixa e por lado do atlas único. */
    pagesPerLevel: number;
    atlasPages: number;
    /** Vistas de sombra (as seções por vista do trabalho e da série dos retângulos). */
    views: number;
}

/**
 * Seções do `sp_scratch` (em palavras) para as capacidades: as comuns a todas as vistas e, de `viewBase` em diante, uma
 * seção de `viewStride` palavras por vista (os deslocamentos `workBase`, `needBase`, `requestBase`, `dynamicBase`,
 * `rectsBase` e `movedBase` são relativos ao começo dela).
 */
function layoutOf(c: Capacity): {
    keepBase: number;
    freeBase: number;
    dirtyBase: number;
    boundsBase: number;
    groupPairsBase: number;
    groupBoxBase: number;
    clusterListBase: number;
    countBase: number;
    viewBase: number;
    viewStride: number;
    workBase: number;
    needBase: number;
    requestBase: number;
    dynamicBase: number;
    rectsBase: number;
    movedBase: number;
    entries: number;
    words: number;
} {
    const physical = c.atlasPages * c.atlasPages;
    const entries = SHADOW_MAX_LEVELS * c.pagesPerLevel * c.pagesPerLevel;
    const keepBase = STATE_WORDS;
    const freeBase = keepBase + physical;
    const dirtyBase = freeBase + physical;
    // As sujas: até o atlas inteiro (o quadro em que o cache recomeça).
    const boundsBase = dirtyBase + physical * 4;
    const groupPairsBase = boundsBase + c.groups * 6;
    // A caixa de cada grupo em aglomerados, pelo mínimo e o máximo atômicos (6 palavras por grupo).
    const groupBoxBase = groupPairsBase + c.groups * 4;
    const clusterListBase = groupBoxBase + c.groups * 6;
    // A contagem de índices do quadro de cada grupo em aglomerados com contagem da GPU (copiada antes das etapas).
    const countBase = clusterListBase + c.clusterList;
    const viewBase = countBase + c.groups;
    // De cada vista: o estado, as filas por nível, as necessidades e os pedidos do quadro anterior no referencial deste
    // (uma palavra por página virtual), as dinâmicas, os retângulos das instâncias e o que cada uma tocou ao mudar.
    const workBase = VIEW_STATE_WORDS;
    const needBase = workBase + entries * 2;
    const requestBase = needBase + entries;
    const dynamicBase = requestBase + entries;
    const rectsBase = dynamicBase + DYNAMIC_CAP * 4;
    const movedBase = rectsBase + c.instances * 4;
    const viewStride = movedBase + c.instances * 4;
    return {
        keepBase,
        freeBase,
        dirtyBase,
        boundsBase,
        groupPairsBase,
        groupBoxBase,
        clusterListBase,
        countBase,
        viewBase,
        viewStride,
        workBase,
        needBase,
        requestBase,
        dynamicBase,
        rectsBase,
        movedBase,
        entries,
        words: viewBase + c.views * viewStride,
    };
}

/**
 * Resource de trabalho do `ShadowFlow` (spec 039): os parâmetros do quadro, o espaço de trabalho das páginas, os grupos,
 * os argumentos indiretos (um registro por grupo e o do fundo das páginas sujas), os pares e a série dos retângulos das
 * instâncias.
 */
class ShadowWork extends FlowWork {
    static readonly schema = new StructSchema('ShadowWork', {});
    capacity: Capacity = {
        groups: 1,
        instances: 1,
        clusters: 1,
        clusterList: 1,
        sprites: 1,
        spriteList: 1,
        pagesPerLevel: 4,
        atlasPages: 16,
        views: 1,
    };

    constructor() {
        super();
        this.use({
            descriptors: (): readonly GPUDescriptor[] => {
                const c = this.capacity;
                return [
                    {
                        id: PARAMS,
                        role: 'uniform',
                        schema: ShadowPagesParamsSchema,
                        upload: 'never',
                    },
                    wordBuffer(SCRATCH, layoutOf(c).words * 4),
                    wordBuffer(GROUPS, (c.groups * GROUP_WORDS + c.instances) * 4),
                    // Um registro por grupo e o dos sprites (o último).
                    wordBuffer(ARGS, (c.groups + 1) * INDIRECT_WORDS * 4, 'indirect'),
                    wordBuffer(PAIRS, PAIR_CAPACITY * 4),
                    // Os despachos indiretos pelas páginas sujas (o fundo e os pares; quatro palavras cada).
                    wordBuffer(DISPATCH, 32, 'indirect'),
                    wordBuffer(SPRITES, c.spriteList * SPRITE_ENTRY_WORDS * 4),
                    // Por vista: os retângulos das instâncias e depois os das fontes de sprites (um `vec4f` cada), série
                    // de duas fatias: os de agora e os de antes.
                    {
                        ...wordBuffer(RECTS, (c.instances + c.sprites) * c.views * 16),
                        history: { depth: 2 },
                    },
                    // As caixas dos aglomerados (no espaço do objeto), série por páginas: uma página por aglomerado.
                    {
                        ...wordBuffer(
                            CLUSTER_BOXES,
                            c.clusters * CLUSTER_BOX_WORDS * GpuWordSchema.stride,
                        ),
                        count: c.clusters * CLUSTER_BOX_WORDS,
                        history: {
                            depth: 1,
                            pages: { record: CLUSTER_BOX_WORDS * GpuWordSchema.stride },
                        },
                    },
                    {
                        id: RASTER,
                        role: 'texture',
                        textureShape: {
                            format: 'r8unorm',
                            width: SHADOW_PAGE_STRIDE,
                            height: SHADOW_PAGE_STRIDE,
                        },
                    },
                ];
            },
        });
    }
}

/** Um valor por tipo de ponto de uma fonte de sprites (até três; o resto, zero), no `vec4f` do registro dela. */
function kindVector(
    kinds: readonly ParticleOccluderKind[] | undefined,
    of: (kind: ParticleOccluderKind) => number,
): number[] {
    return [0, 1, 2, 3].map((i) => (kinds?.[i] === undefined || i > 2 ? 0 : of(kinds[i])));
}

/** Prefixo da chave dos grupos que não projetam sombra (material com `castsShadow` falso): não desenhados. */
const NO_SHADOW = 'no-shadow|';
/**
 * Prefixo da chave dos grupos desenhados como sprites que projetam (o material de pontos com `castsShadow` e a esfera
 * de sombra, `Material.particleOccluder`: o `PointSpriteMaterial`, o `DiffuseMaterial`): fora do desenho dos triângulos;
 * cada instância é uma fonte de sprites (os vértices da geometria).
 */
const SPRITE_SHADOW = 'sprites|';

/** O grupo desenha triângulos no mapa (nem sem sombra, nem sprites)? */
function drawsTriangles(key: string): boolean {
    return !key.startsWith(NO_SHADOW) && !key.startsWith(SPRITE_SHADOW);
}

/**
 * Chave do grupo de profundidade: geometria (chave de conteúdo) e orientação das faces — `two` para o material de dois
 * lados (as duas faces projetam sombra; T061a). A entidade cujo material não projeta sombra (spec 008: linhas e
 * sprites, salvo opção do material) vai para um grupo `no-shadow`, não desenhado; a entidade sem material também (spec
 * 042, T084: ela não é desenhada nem entra na estrutura de raios — o que não é superfície visível não tapa luz).
 */
export function shadowGroupKey(entry: EntityEntry, world: World): string {
    const geometry = entry.get(Geometry).contentKey ?? `entity:${entry.entityId}`;
    const material = world.resourcesOf(entry.entityId).find((r) => r instanceof Material) as
        | Material
        | undefined;
    // A folha que a luz atravessa em linha reta (a água ampla, `MaterialFunction.straightLight`) não projeta: a perda
    // da travessia é de `light_transmission`.
    const straight = world
        .resourcesOf(entry.entityId)
        .some((r) => r instanceof MaterialFunction && r.straightLight !== undefined);
    const casts = material?.castsShadow === true && !straight;
    const faces =
        material?.doubleSided === true ? 'two' : entry.get(Transform).mirrored ? 'cw' : 'ccw';
    // Os vértices desenhados como pontos (`point-list`) nunca entram no desenho dos triângulos: a nuvem não tem faces
    // (três pontos seguidos virariam um triângulo de sombra do tamanho da cena, com os estacionados longe). Projetam
    // como sprites, pela esfera do material — o raio na chave (as instâncias de um grupo dividem o raio); o material de
    // pontos sem esfera não projeta.
    if (material?.topology === 'point-list') {
        const occluder = casts ? material.particleOccluder : undefined;
        if (occluder === undefined) return `${NO_SHADOW}${geometry}|${faces}`;
        const radii = (occluder.kinds ?? [occluder]).map((k) => k.radius).join(',');
        return `${SPRITE_SHADOW}${radii}|${geometry}|${faces}`;
    }
    // Uma entidade com faixa de instâncias (spec 049) tem grupo próprio: as posições do grupo são só dela.
    const range = entry.resources.some((r) => r instanceof InstanceRange)
        ? `|range:${entry.entityId}`
        : '';
    return `${casts ? '' : NO_SHADOW}${geometry}|${faces}${range}`;
}

function slotsOf(world: World, work: ShadowWork): ShadowSlots {
    return {
        work: slot.work(() => work),
        lightViewAtlas: slot.singleton(LightViewAtlas.schema),
        world: slot.pool(Transform.worldSchema.name),
        matrices: slot.pool(ShadowMap.matrixSchema.name),
        matricesSeries: slot.poolChannel(ShadowMap.matrixSchema.name),
        casters: slot.entities({
            all: [Geometry, Transform],
            groups: {
                schema: ShadowInstanceSchema,
                key: (entry) => shadowGroupKey(entry, world),
                instance: [Transform, 'world'],
                range: [InstanceRange, 'world'],
                rekeyOn: { [Transform.schema.name]: ['scale'] },
            },
        }),
        // A fatia do quadro só é zerada aqui (o kernel a liga para leitura e escrita); os pedidos entram depois.
        requests: slot.channel(LightViewAtlas.schema, 'requests', { access: 'write' }),
        atlas: slot.channel(LightViewAtlas.schema, 'atlas'),
        rects: slot.channel(ShadowWork.schema, RECTS, { optional: true }),
        clusterBoxes: slot.channel(ShadowWork.schema, CLUSTER_BOXES, { optional: true }),
        // Os corpos de partículas com material (os que têm a esfera de sombra: `Material.particleOccluder`).
        sprites: slot.entities({ all: [ParticleBody, Material] }),
    };
}

type Ctx = TransitionContext<ShadowSlots>;

const VERTEX_LAYOUT = [
    {
        arrayStride: 32,
        stepMode: 'vertex' as const,
        attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' as const }],
    },
];

/**
 * O desenho das páginas de uma orientação (T060h): o vértice na página (o recorte da janela a prende a ela) e a
 * profundidade no atlas pelo mínimo atômico no fragmento; o anexo sem escrita.
 */
function depthPipeline(faces: GPUFrontFace | 'two', preferAsync: boolean): PipelineDescriptor {
    return {
        id: `shadow_depth:${faces}`,
        role: 'render',
        shader: shadowDepth,
        entryPoints: ['shadow_depth_vs', 'shadow_depth_fs'],
        colorTargets: [{ format: 'r8unorm', writeMask: 0 }],
        topology: 'triangle-list',
        // As duas faces de todo material (spec 042, T084): a face de trás de um material de um lado tapa luz como a da
        // frente, e é assim nos raios de sombra — com o descarte, uma placa de costas para a luz não fazia sombra aqui.
        cullMode: 'none',
        frontFace: faces === 'two' ? 'ccw' : faces,
        vertexBuffers: VERTEX_LAYOUT,
        ...(preferAsync ? { preferAsync: true } : {}),
    };
}

/**
 * O desenho dos aglomerados de uma malha grande (o pipeline `id`, ligado aos vértices e aos índices dela): sem buffer de
 * vértices, um aglomerado por instância (`shadow_cluster_vs`).
 */
function clusterPipeline(
    id: string,
    faces: GPUFrontFace | 'two',
    preferAsync: boolean,
): PipelineDescriptor {
    return {
        id,
        role: 'render',
        shader: shadowDepth,
        entryPoints: ['shadow_cluster_vs', 'shadow_depth_fs'],
        colorTargets: [{ format: 'r8unorm', writeMask: 0 }],
        topology: 'triangle-list',
        cullMode: 'none',
        frontFace: faces === 'two' ? 'ccw' : faces,
        ...(preferAsync ? { preferAsync: true } : {}),
    };
}

/** O desenho dos sprites que projetam (seis vértices por par da lista; sem buffer de vértices). */
const SPRITE_PIPELINE = 'shadow_sprite';

/** O pipeline dos sprites, preparado quando a primeira fonte aparece (a cena sem sprites que projetam não o compila). */
function spritePipeline(preferAsync: boolean): PipelineDescriptor {
    return {
        id: SPRITE_PIPELINE,
        role: 'render',
        shader: shadowDepth,
        entryPoints: ['shadow_sprite_vs', 'shadow_sprite_fs'],
        colorTargets: [{ format: 'r8unorm', writeMask: 0 }],
        topology: 'triangle-list',
        cullMode: 'none',
        ...(preferAsync ? { preferAsync: true } : {}),
    };
}

/** As etapas das páginas (ver `shadow_pages.wgsl`). */
const PAGE_STEPS = [
    'sp_clear_main',
    'sp_instances_main',
    'sp_update_main',
    'sp_rank_main',
    'sp_free_main',
    'sp_allocate_main',
    'sp_fill_main',
    'sp_pairs_count_main',
    'sp_pairs_base_main',
    'sp_pairs_main',
    'sp_clusters_main',
    'sp_cluster_box_main',
    'sp_requests_main',
] as const;
/** A etapa das listas dos grupos em aglomerados (despachada por grupo, com a região dele). */
const CLUSTERS_STEP = PAGE_STEPS.indexOf('sp_clusters_main');
/** A etapa da caixa da geometria de um grupo em aglomerados pelas dos aglomerados (por grupo, com a região dele). */
const CLUSTER_BOX_STEP = PAGE_STEPS.indexOf('sp_cluster_box_main');
/** A etapa dos pedidos do quadro anterior no referencial deste (antes da tabela). */
const REQUESTS_STEP = PAGE_STEPS.indexOf('sp_requests_main');

/** Opções do `ShadowFlow`. */
export interface ShadowFlowOptions {
    /** Compila os pipelines em segundo plano; o estágio entra no quadro quando prontos. */
    readonly preferAsync?: boolean;
}

/** A caixa de uma geometria: o kernel ligado aos vértices dela (o grupo vem da região do despacho). */
interface BoundsKernel {
    readonly kernel: string;
    readonly generation: string;
}

/**
 * ShadowFlow — os mapas de sombra virtuais das luzes que projetam sombra (spec 034, T060; spec 013: todas as vistas de
 * sombra vivas, no atlas único da cena): as páginas que a imagem pediu no quadro anterior (a série dos pedidos) são
 * alocadas no atlas e só as novas e as tocadas por quem se moveu ou se deformou são desenhadas; as demais seguem do
 * quadro anterior. Sem texturas (T060h): o atlas é um buffer por páginas (um alvo só, com o carimbo de cada página e a
 * época da C2, T060a) com as tabelas das vistas no começo, refeitas no lugar a cada quadro; os pedidos e os retângulos,
 * séries de buffer de duas fatias.
 *
 * Cada vista (um referencial: a de uma luz direcional, a de uma luz de foco, cada face do cubo de uma pontual) tem a sua
 * faixa da tabela e dos pedidos e a sua seção do trabalho;
 * as páginas físicas e o orçamento do quadro são comuns, repartidos na GPU (a reserva grossa de cada vista primeiro,
 * depois os níveis seguintes em rodízio; a vista cujo cache recomeça não tira as páginas das outras). As etapas por vista
 * percorrem as vistas vivas com teto constante, e um passe de desenho só serve a todas: cada página suja leva a vista.
 *
 * No quadro: a caixa de cada geometria (um despacho por geometria, ligado aos vértices dela), as etapas das páginas
 * (`shadow_pages.wgsl`: os retângulos das instâncias no plano da luz e quem se moveu, a tabela, as páginas livres, a
 * alocação do mais grosso ao mais fino até o orçamento do quadro, com o carimbo das páginas escritas, e os pares
 * instância × página suja, e o fundo das sujas) e o desenho — um desenho indireto por grupo de instâncias (geometria,
 * orientação) com uma instância por par, do tamanho de uma página, a profundidade no atlas pelo mínimo atômico; a malha
 * grande vai em aglomerados (um desenho com uma instância por par aglomerado × página que a forma do aglomerado toca,
 * pelo pipeline da geometria). A CPU não acompanha a luz nem as páginas: escreve só os
 * grupos quando mudam e os parâmetros do quadro.
 */
export class ShadowFlow extends Flow<ShadowSlots, 'idle'> {
    readonly type = 'ShadowFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.resource(Geometry, 'vertices'),
        use.resource(Geometry, 'indices'),
        use.resource(Geometry, 'indirect'),
        // As malhas das superfícies pedidas por vista de luz.
        use.resource(Geometry, 'view:vertices'),
        use.resource(Geometry, 'view:indices'),
        use.resource(Geometry, 'view:indirect'),
        // As partículas dos corpos, como os solvers e o campo de fluido as deixam.
        use.pool(SPHSchema.name),
        use.pool(PBFSchema.name),
        use.pool(MPMFluidSchema.name),
        use.pool(XPBDSoftSchema.name),
        use.pool(FEMSchema.name),
        use.pool(MPMSoftSchema.name),
    ];
    readonly slots: ShadowSlots;
    override readonly pipelines: readonly PipelineDescriptor[];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', TransitionContext<ShadowSlots>>;

    private readonly core: EngineCore;
    private readonly preferAsync: boolean;
    private readonly world: World;
    private readonly resources: ResourceDirectory;
    private readonly work: ShadowWork;
    private readonly workContext: WorkContext;
    /** O início dos pares de cada grupo (por desenho) e o grupo de cada caixa (por despacho). */
    private readonly groupDraws: PerStepUniforms;
    private readonly boundsGroups: PerStepUniforms;
    /** Os kernels das caixas por buffer de vértices e os grupos do quadro (grupo, kernel). */
    private readonly bounds = new Map<object, BoundsKernel>();
    private boundsGroupsOf: { readonly group: number; readonly kernel: string }[] = [];
    /** Os kernels das caixas dos aglomerados por buffer de índices e os pipelines do desenho deles (id → usado). */
    private readonly clusterBounds = new Map<AnyBufferSpec, BoundsKernel>();
    private readonly clusterPipelines = new Set<string>();
    /** Os grupos em aglomerados no quadro (por índice do grupo). */
    private clusterPlans = new Map<number, ClusterPlan>();
    /** O kernel das caixas dos aglomerados de cada grupo em aglomerados (refeito com as caixas). */
    private clusterKernels = new Map<number, string>();
    /** Os grupos escritos (chave) e a contagem das instâncias. */
    private groupsKey = '';
    private instanceCount = 0;
    private groupCount = 0;
    /** Parâmetros escritos (chave) e o recomeço pedido para o quadro (grupos mudados). */
    private regroup = false;
    /**
     * A cena das sombras espera ser refeita (as vistas vivas, os grupos, os aglomerados, as ligações, o plano do
     * quadro): só os eventos a marcam — e o que ainda não ficou pronto (um buffer por alocar, um pipeline por compilar)
     * a mantém marcada até ficar.
     */
    private sceneDirty = true;
    /** Os pools dos materiais com esfera de sombra vistos nos corpos (um material deles enviado muda o raio). */
    private readonly occluderPools = new Set<string>();
    /** Os parâmetros esperam escrita: a cena refeita, o recomeço atendido ou a continuidade das séries mudada. */
    private paramsDirty = true;
    /** As vistas vivas com o referencial alocado e os slots delas (da última vez que a cena foi refeita). */
    private live: LiveShadowView[] = [];
    private views: ReturnType<typeof shadowViewSlots> | undefined;
    /** O recomeço e a validade dos pedidos escritos nos parâmetros, e as vistas que recomeçam neles. */
    private writtenReset = false;
    private writtenRequestsValid = false;
    private resetMask = 0;
    /** O que o `dispatch` grava (sem ele, o quadro fica com o atlas de antes). */
    private plan: FramePlan | undefined;
    /** As etapas das páginas prontas no quadro (buscadas pelo nome a cada `dispatch`). */
    private readonly stepsNow: PreparedCompute[] = [];
    /** Os cancelamentos das escutas do barramento. */
    private readonly offs: readonly (() => void)[];
    /** Há o que desenhar neste quadro (vistas vivas, grupos). */
    private active = false;
    /** Os grupos de desenho do quadro (os grupos da C2, cada um com a malha de cada vista). */
    private units: DrawUnit[] = [];
    /** O maior índice de vista viva mais um (o que as etapas por vista percorrem). */
    private viewSpan = 0;
    /**
     * A geração da faixa de cada vista no atlas com que as páginas dela foram desenhadas, e a do quadro preparado: outra
     * geração (a faixa mudou de dono, o atlas foi refeito) recomeça o cache da vista.
     */
    private drawnGenerations = new Map<number, number>();
    private frameGenerations = new Map<number, number>();
    /** O cache recomeça no próximo quadro desenhado (grupos ou aglomerados mudados); vale até um quadro o atender. */
    private reset = true;
    /** Grupos cuja contagem de índices vem da geometria (malha adaptativa): o registro e a fonte. */
    private readonly indirectSources = new Map<number, AnyBufferSpec>();
    /** As fontes privadas ligadas (outras = religa). */
    private boundSources = '';
    /** As fontes de sprites que projetam no quadro, a região de cada uma e os kernels por buffer de pontos. */
    private spriteSources: SpriteSource[] = [];
    private readonly spriteRegions: PerStepUniforms;
    private readonly spriteKernels = new Map<object, SpriteKernels>();
    private spritesKey = '';
    private spritePrepared = false;
    /**
     * As geometrias com vistas da luz pedidas (a chave de cada vista de sombra pedida) e as vistas que já têm malha
     * produzida (o mapa desenha a malha da vista nelas).
     */
    private readonly viewed = new Map<Geometry, Map<number, string>>();
    private readonly lightViews = new Map<Geometry, Set<number>>();

    constructor(ctx: FlowContext, options: ShadowFlowOptions = {}) {
        super();
        this.core = ctx.core;
        this.world = ctx.world;
        this.resources = ctx.resources;
        this.work = new ShadowWork();
        this.workContext = { core: ctx.core, resources: ctx.resources, work: this.work };
        this.groupDraws = new PerStepUniforms(this.workContext, {
            id: 'shadow_group_draw',
            schema: ShadowGroupDrawSchema,
        });
        this.boundsGroups = new PerStepUniforms(this.workContext, {
            id: 'shadow_bounds_geometry',
            schema: ShadowBoundsGeometrySchema,
        });
        this.spriteRegions = new PerStepUniforms(this.workContext, {
            id: 'shadow_sprite_source',
            schema: ShadowSpriteSourceSchema,
        });
        this.groupDraws.reserve(1);
        this.boundsGroups.reserve(1);
        this.spriteRegions.reserve(1);
        this.slots = slotsOf(ctx.world, this.work);
        const async = options.preferAsync === true;
        this.preferAsync = async;
        this.pipelines = [
            ...PAGE_STEPS.map(
                (entry): PipelineDescriptor => ({
                    id: entry,
                    role: 'compute',
                    shader: shadowPages,
                    entryPoints: [entry],
                    ...(async ? { preferAsync: true } : {}),
                }),
            ),
            depthPipeline('ccw', async),
            depthPipeline('cw', async),
            depthPipeline('two', async),
        ];
        // A cena das sombras muda com: um mapa enviado (a faixa dada ou tirada) ou um material de sprites (o raio); o
        // atlas, uma geometria, um material ou um corpo com objetos próprios alocados ou enviados; um recurso que entra
        // ou sai; e a malha de uma geometria que o produtor passou a refazer no quadro, ou parou de refazer.
        this.offs = [
            ctx.events.on('poolWritten', (e) => {
                if (
                    e.schema.name === ShadowMap.schema.name
                    || e.schema.name === PointSpriteMaterial.schema.name
                    || this.occluderPools.has(e.schema.name)
                )
                    this.sceneDirty = true;
            }),
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (
                    r instanceof LightViewAtlas
                    || r instanceof Geometry
                    || (r instanceof Material && r.particleOccluder !== undefined)
                    || r instanceof ParticleBody
                )
                    this.sceneDirty = true;
            }),
            ctx.events.on('resourcesChanged', () => {
                this.sceneDirty = true;
            }),
            ctx.events.on('producedChanged', (e) => {
                if (e.resource instanceof Geometry) this.sceneDirty = true;
            }),
        ];
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.sceneDirty = true;
            },
        };
        // O mapa que projeta, as séries ou os grupos trocados: as ligações e os grupos são refeitos.
        const regrouped = {
            to: 'idle' as const,
            run: (): void => {
                this.regroup = true;
                this.sceneDirty = true;
            },
        };
        this.transitions = {
            '*': {
                // O trabalho já está na cena: as fontes privadas ligam ao que a C2 alocou.
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.bindPrivate(c);
                        this.sceneDirty = true;
                    },
                },
                slotLost: changed,
                slotChanged: regrouped,
                // Um pipeline pronto (o de um grupo em aglomerados, o dos sprites): o plano do quadro o inclui.
                pipelinesCompiled: changed,
                bindGroupReplaced: 'ignore',
                poolReallocated: changed,
                entitiesChanged: regrouped,
                canvasReconfigured: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: a cena só com um evento; a continuidade das séries, por comparação.
                        if (this.sceneDirty) this.syncScene(c);
                        const s = c.bound.slots;
                        if (s.rects?.age(1) !== 1) this.reset = true;
                        if (
                            this.reset !== this.writtenReset
                            || (s.requests.age(1) === 1) !== this.writtenRequestsValid
                        )
                            this.paramsDirty = true;
                        if (this.paramsDirty) this.writeParams(c);
                    },
                },
            },
        };
    }

    /** As caixas, as etapas das páginas e o desenho das páginas sujas: grava o plano montado por evento. */
    dispatch(frame: Frame, bound: BoundFlow<ShadowSlots>): void {
        const plan = this.plan;
        if (!this.active || plan === undefined) return;
        // As etapas das páginas prontas agora, pelo nome.
        const steps = this.stepsNow;
        steps.length = 0;
        for (const id of PAGE_STEPS) {
            const p = bound.pipelines.get(id);
            if (p?.role !== 'compute' || !p.ready) return;
            steps.push(p);
        }
        const spriteDraw = plan.spriteDraw ? bound.pipelines.get(SPRITE_PIPELINE) : undefined;
        if (plan.spriteDraw && (spriteDraw?.role !== 'render' || !spriteDraw.ready)) return;
        const work = this.work.pipelines;
        // A contagem de índices do quadro da malha adaptativa (o registro indireto da geometria, escrito pela GPU).
        for (const copy of plan.copies) frame.copy(copy.source, copy.target, 4, 0, copy.offset);
        frame.compute('ShadowFlow.pages', (pass) => {
            const run = (step: PreparedCompute, invocations: number): void => {
                pass.bind.setPipeline(step.spec);
                step.bindTo(pass.bind);
                pass.dispatch.invocations(invocations, WORKGROUP_SIZE);
            };
            const once = (step: PreparedCompute, workgroups: number): void => {
                pass.bind.setPipeline(step.spec);
                step.bindTo(pass.bind);
                pass.dispatch.workgroups(workgroups);
            };
            // Pelas páginas sujas do quadro (os despachos escritos pela alocação): sem página suja, nada roda.
            const dirty = (step: PreparedCompute, offset: number): void => {
                pass.bind.setPipeline(step.spec);
                step.bindTo(pass.bind);
                pass.dispatch.workgroupsIndirect(plan.dispatch, offset);
            };
            // O início do quadro (os contadores, as caixas vazias) e as caixas das geometrias, cada uma no seu grupo.
            run(steps[0]!, plan.clear);
            // O grupo em aglomerados pronto tem a caixa pelas dos aglomerados (abaixo), sem varrer os vértices.
            for (const b of plan.bounds) {
                work.use(pass.bind, b.kernel, { draw: [b.region] });
                pass.dispatch.workgroups(1);
            }
            // As caixas dos aglomerados das malhas grandes: uma invocação por aglomerado.
            for (const k of plan.clusters) {
                work.use(pass.bind, k.kernel, { draw: [k.region] });
                pass.dispatch.invocations(k.count, WORKGROUP_SIZE);
            }
            const box = steps[CLUSTER_BOX_STEP]!;
            for (const k of plan.clusters) {
                pass.bind.setPipeline(box.spec);
                box.bindTo(pass.bind, { draw: [k.region] });
                pass.dispatch.workgroups(1);
            }
            // As etapas por vista: uma invocação por (vista, página virtual da faixa) ou por (vista, instância).
            run(steps[1]!, plan.instances);
            // Os retângulos das fontes de sprites (um grupo por fonte e vista), entre as dinâmicas antes da tabela.
            for (const part of plan.sprites) {
                work.use(pass.bind, part.rect, { draw: [part.region] });
                pass.dispatch.workgroups(plan.span);
            }
            run(steps[REQUESTS_STEP]!, plan.entries);
            run(steps[2]!, plan.entries);
            // As filas: um grupo de trabalho por vista e nível.
            once(steps[3]!, plan.levels);
            once(steps[4]!, 1);
            once(steps[5]!, 1);
            // O fundo das sujas: um grupo por posição da lista.
            dirty(steps[6]!, 0);
            dirty(steps[7]!, 16);
            once(steps[8]!, 1);
            dirty(steps[9]!, 16);
            // As listas dos grupos em aglomerados: uma invocação por aglomerado, com a região do grupo.
            const clusters = steps[CLUSTERS_STEP]!;
            for (const k of plan.clusters) {
                pass.bind.setPipeline(clusters.spec);
                clusters.bindTo(pass.bind, { draw: [k.region] });
                pass.dispatch.invocations(k.count, WORKGROUP_SIZE);
            }
            // Os pares (sprite, página suja) de cada fonte: uma invocação por ponto.
            for (const part of plan.sprites) {
                work.use(pass.bind, part.pairs, { draw: [part.region] });
                pass.dispatch.invocations(part.count, WORKGROUP_SIZE);
            }
        });
        // A profundidade vai ao atlas pelo fragmento; o anexo só dá a janela do desenho (uma página). Um passe de
        // desenho para todas as vistas: o par (instância × página suja) leva a vista da página.
        frame.render(plan.target, 'ShadowFlow', (pass) => {
            // Os grupos nas páginas sujas; as demais seguem no atlas (a série por páginas).
            let current: PreparedRender | undefined;
            for (const d of plan.draws) {
                // O pipeline ainda sem compilar (ou sem as fontes): o grupo fica fora do quadro.
                const pipeline = bound.pipelines.get(d.pipeline);
                if (pipeline?.role !== 'render' || !pipeline.ready) continue;
                if (pipeline !== current) {
                    pass.bind.setPipeline(pipeline.spec);
                    current = pipeline;
                }
                pipeline.bindTo(pass.bind, { draw: [d.region] });
                // A malha grande: um desenho só, os vértices pelos índices (o pipeline da geometria).
                if (d.vertices === undefined) {
                    pass.draw.indirect(plan.args, d.args);
                    continue;
                }
                // A série (spec 043): a fatia atual do quadro.
                const now = d.series?.buffer(0);
                pass.geometry.vertex(0, now?.subkind === 'vertex' ? now : d.vertices);
                if (d.indices === undefined) {
                    pass.draw.indirect(plan.args, d.args);
                    continue;
                }
                pass.geometry.index(d.indices);
                pass.draw.indexedIndirect(plan.args, d.args);
            }
            // Os sprites: um desenho só, um par da lista por instância (o registro depois dos grupos).
            if (spriteDraw?.role === 'render') {
                pass.bind.setPipeline(spriteDraw.spec);
                spriteDraw.bindTo(pass.bind);
                pass.draw.indirect(plan.args, plan.spriteArgs);
            }
        });
        bound.slots.atlas.written();
        bound.slots.rects?.written();
        bound.slots.clusterBoxes?.written();
        // As páginas das vistas do quadro foram desenhadas na geração de agora das faixas delas: as que recomeçavam
        // deixam de recomeçar (os parâmetros são reescritos).
        this.drawnGenerations = this.frameGenerations;
        if (this.resetMask !== 0) this.paramsDirty = true;
        // O recomeço pedido foi atendido: a partir do quadro seguinte, as séries seguem.
        this.reset = false;
    }

    /**
     * O plano do quadro (o que o `dispatch` grava), montado com a cena: `undefined` enquanto algo não está pronto (um
     * pipeline por compilar, um buffer por alocar) — o quadro fica com o atlas de antes.
     */
    private buildPlan(ctx: Ctx): FramePlan | undefined {
        const bound = ctx.bound;
        const view = this.resources.textureViewOf(this.work, RASTER);
        const args = this.resources.bufferOf(this.work, ARGS);
        const dispatch = this.resources.bufferOf(this.work, DISPATCH);
        const scratch = this.resources.bufferOf(this.work, SCRATCH);
        if (view === undefined || args?.subkind !== 'indirect') return undefined;
        if (dispatch?.subkind !== 'indirect') return undefined;
        const c = this.work.capacity;
        const { countBase } = layoutOf(c);
        // Os grupos em aglomerados escritos como prontos: o kernel das caixas (refeito com os buffers) e o pipeline do
        // desenho também prontos agora; o que ainda não está pronto mantém a cena marcada até ficar.
        const clusters: { kernel: string; region: number; count: number }[] = [];
        const copies: { source: AnyBufferSpec; target: AnyBufferSpec; offset: number }[] = [];
        for (const [group, plan] of this.clusterPlans) {
            if (!plan.ready) {
                this.sceneDirty = true;
                continue;
            }
            const k = this.clusterKernels.get(group);
            if (
                k === undefined
                || this.work.pipelines.compute(k) === undefined
                || bound.pipelines.get(plan.pipeline)?.ready !== true
            ) {
                this.sceneDirty = true;
                return undefined;
            }
            clusters.push({
                kernel: k,
                region: this.boundsGroups.offset(group),
                count: plan.count,
            });
            // No grupo em aglomerados, a contagem vai à palavra dele no `sp_scratch` (o registro dos aglomerados
            // desenha um aglomerado por instância).
            if (plan.countSource !== undefined && scratch !== undefined)
                copies.push({
                    source: plan.countSource,
                    target: scratch,
                    offset: (countBase + group) * 4,
                });
        }
        for (const [record, source] of this.indirectSources) {
            if (this.clusterPlans.get(record)?.ready === true) continue;
            copies.push({ source, target: args, offset: record * INDIRECT_WORDS * 4 });
        }
        // Os sprites que projetam: o desenho e, por fonte, os kernels e os pontos.
        const sprites: { rect: string; pairs: string; region: number; count: number }[] = [];
        const spriteDraw = this.spriteSources.length > 0;
        if (spriteDraw) {
            for (let i = 0; i < this.spriteSources.length; i++) {
                const src = this.spriteSources[i]!;
                const k = this.spriteKernels.get(src.points.key);
                if (
                    k === undefined
                    || this.work.pipelines.compute(k.rect) === undefined
                    || this.work.pipelines.compute(k.pairs) === undefined
                ) {
                    this.sceneDirty = true;
                    return undefined;
                }
                sprites.push({
                    rect: k.rect,
                    pairs: k.pairs,
                    region: this.spriteRegions.offset(i),
                    count: Math.max(1, src.count),
                });
            }
        }
        const draws: DrawStep[] = [];
        this.units.forEach((unit, index) => {
            const group = unit.group;
            if (!drawsTriangles(group.key)) return;
            const unitVertices = this.unitVertices(unit);
            if (unitVertices === undefined) return;
            const vertices = unitVertices.buffer;
            const region = this.groupDraws.offset(index);
            const at = index * INDIRECT_WORDS * 4;
            const plan = this.clusterPlans.get(index);
            if (plan?.ready === true) {
                draws.push({
                    pipeline: plan.pipeline,
                    region,
                    args: at,
                    vertices: undefined,
                    series: undefined,
                    indices: undefined,
                });
                return;
            }
            const indices = this.unitBuffer(unit, 'indices');
            draws.push({
                pipeline: group.key.endsWith('|two')
                    ? 'shadow_depth:two'
                    : group.representative.get(Transform).mirrored
                      ? 'shadow_depth:cw'
                      : 'shadow_depth:ccw',
                region,
                args: at,
                vertices,
                series: unitVertices.series,
                indices: indices?.subkind === 'index' ? indices : undefined,
            });
        });
        const span = this.viewSpan;
        const entries = span * SHADOW_MAX_LEVELS * c.pagesPerLevel * c.pagesPerLevel;
        return {
            target: { colorAttachments: [{ view, loadOp: 'clear', storeOp: 'discard' }] },
            args,
            dispatch,
            clear: Math.max(STATE_WORDS, c.atlasPages * c.atlasPages, this.groupCount, entries),
            instances: Math.max(1, span * this.instanceCount),
            entries: Math.max(1, entries),
            levels: span * SHADOW_MAX_LEVELS,
            span,
            bounds: this.boundsGroupsOf
                .filter((b) => this.clusterPlans.get(b.group)?.ready !== true)
                .map((b) => ({ kernel: b.kernel, region: this.boundsGroups.offset(b.group) })),
            clusters,
            sprites,
            spriteDraw,
            spriteArgs: c.groups * INDIRECT_WORDS * 4,
            copies,
            draws,
        };
    }

    /** O trabalho é do `ShadowWork` (a C2 o libera com ele); as escutas são soltas. */
    override dispose(): void {
        for (const off of this.offs) off();
        this.plan = undefined;
        this.bounds.clear();
        this.clusterBounds.clear();
        this.clusterPipelines.clear();
        this.boundsGroupsOf = [];
        this.clusterKernels = new Map();
        this.clusterPlans = new Map();
        this.indirectSources.clear();
        this.spriteKernels.clear();
        this.spriteSources = [];
        this.units = [];
        this.viewed.clear();
        this.lightViews.clear();
        super.dispose();
    }

    /**
     * A cena das sombras, quando um evento a marca: as vistas vivas, as capacidades, os grupos, as caixas, as ligações
     * privadas e o plano do quadro. O que ainda não está pronto a mantém marcada.
     */
    private syncScene(ctx: Ctx): void {
        this.sceneDirty = false;
        this.paramsDirty = true;
        this.plan = undefined;
        const s = ctx.bound.slots;
        const atlas = s.lightViewAtlas.resource as LightViewAtlas;
        // As vistas de sombra vivas (a ordem das faixas) com o referencial alocado.
        const live: LiveShadowView[] = [];
        const slots = new Map<number, { slot: number; face: number }>();
        for (const view of liveShadowViews(this.world, atlas)) {
            const matrix = s.matrices.slotOf(view.entity);
            // O referencial ainda sem slot no pool: a vista entra no quadro em que ele existir.
            if (matrix === undefined) {
                this.sceneDirty = true;
                continue;
            }
            live.push(view);
            // O referencial da faixa: o da vista do quadro dela (a luz direcional); o primeiro nas luzes locais.
            slots.set(view.view, { slot: matrix + (view.sceneView ?? 0), face: view.face });
        }
        this.live = live;
        const groups = s.casters.groups;
        const sprites = this.collectSprites(ctx);
        this.active = live.length > 0 && (groups.length > 0 || sprites.length > 0);
        if (!this.active) {
            // Sem grupos, nenhum kernel das caixas fica ligado: a geometria de mesmo conteúdo que volta (o mesmo buffer de
            // vértices pela chave de conteúdo, outro objeto de GPU) não reaproveita o grupo de ligação do que morreu.
            this.releaseBounds();
            return;
        }
        const instances = Math.max(1, ...groups.map((g) => g.first + g.count));
        const { pagesPerLevel, atlasPages } = atlas.data;
        const views = shadowViewSlots(slots);
        this.views = views;
        this.viewSpan = views.viewSpan;
        this.requestLightViews(ctx, live);
        this.units = this.unitsOf(groups, views.liveMask);
        const clusters = this.planClusters(ctx);
        const points = sprites.reduce((n, src) => n + src.count, 0);
        this.ensureCapacity(
            this.units.length,
            instances,
            clusters,
            {
                sprites: sprites.length,
                // Com piso: poucos sprites grandes ocupam, cada um, várias páginas em vários níveis — pela média por
                // ponto a lista de dois sistemas de uma partícula enchia com o primeiro e o segundo ficava sem sombra.
                spriteList: Math.min(
                    SPRITE_LIST_MAX,
                    Math.max(SPRITE_LIST_MIN, points * SPRITE_ENTRIES_PER_POINT),
                ),
            },
            { pagesPerLevel, atlasPages, views: views.viewSpan },
        );
        this.writeGroups(instances);
        this.writeSprites(sprites);
        if (!this.bindPrivate(ctx)) {
            // O trabalho ainda por alocar (a C2 o aloca no envio do quadro): tenta de novo no próximo.
            this.active = false;
            this.sceneDirty = true;
            return;
        }
        // Depois das fontes privadas ligadas (as do trabalho realocado neste quadro).
        if (sprites.length > 0 && !this.spritePrepared) {
            ctx.prepare(spritePipeline(this.preferAsync));
            this.spritePrepared = true;
        }
        this.plan = this.buildPlan(ctx);
    }

    /**
     * A vista da luz (spec 041, R20) por vista de sombra (spec 013, R11): cada geometria que projeta e se refaz por vista
     * recebe o pedido da malha de cada uma das primeiras `SHADOW_MESH_VIEWS` vistas vivas (`source`: a entidade do mapa;
     * o produtor lê o referencial dela); a que deixou de projetar e a vista que saiu soltam o pedido. O mapa passa a
     * desenhar a malha de uma vista quando o produtor a escreveu pela primeira vez (antes, e nas vistas além do teto, a
     * malha de sempre); a troca recomeça o cache (o conteúdo dos grupos muda).
     */
    private requestLightViews(ctx: Ctx, live: readonly LiveShadowView[]): void {
        // Só as vistas ortográficas (a luz direcional): o critério da malha da vista é o do plano da luz.
        const wanted = live
            .filter((v) => v.map.views[v.face]?.projection === 'orthographic')
            .slice(0, SHADOW_MESH_VIEWS);
        const casting = new Set<Geometry>();
        for (const group of ctx.bound.slots.casters.groups) {
            if (!drawsTriangles(group.key)) continue;
            const geometry = group.representative.get(Geometry);
            if (casting.has(geometry)) continue;
            casting.add(geometry);
            const requested = this.viewed.get(geometry) ?? new Map<number, string>();
            const produced = this.lightViews.get(geometry) ?? new Set<number>();
            for (const { view, entity, sceneView } of wanted) {
                const key = lightViewKey(view);
                // O pedido novo ou mudado (outra luz na mesma faixa): a malha de antes não vale.
                if (
                    geometry.requestView({
                        key,
                        kind: 'light',
                        source: entity,
                        index: sceneView ?? 0,
                    })
                ) {
                    this.regroup = true;
                    produced.delete(view);
                }
                if (!geometry.views.some((v) => v.key === key)) {
                    requested.delete(view);
                    produced.delete(view);
                    continue;
                }
                requested.set(view, key);
                if (this.resources.isProduced(geometry, geometryViewDescriptor(key, 'vertices')))
                    produced.add(view);
            }
            // As vistas que saíram (ou passaram do teto): o pedido é solto.
            for (const [view, key] of [...requested]) {
                if (wanted.some((w) => w.view === view)) continue;
                geometry.releaseView(key);
                requested.delete(view);
                produced.delete(view);
            }
            if (requested.size > 0) this.viewed.set(geometry, requested);
            else this.viewed.delete(geometry);
            if (produced.size > 0) this.lightViews.set(geometry, produced);
            else this.lightViews.delete(geometry);
        }
        for (const [geometry, requested] of [...this.viewed]) {
            if (casting.has(geometry)) continue;
            for (const key of requested.values()) geometry.releaseView(key);
            this.viewed.delete(geometry);
            this.lightViews.delete(geometry);
        }
    }

    /**
     * Os grupos de desenho do quadro: cada grupo da C2 com a malha de sempre em todas as vistas ou, na geometria com
     * malha produzida para algumas vistas, um grupo de desenho por malha de vista e, havendo outras vistas vivas
     * (`liveMask`), um com a malha de sempre para elas — em sequência, na ordem dos grupos da C2.
     */
    private unitsOf(groups: readonly DrawGroup[], liveMask: number): DrawUnit[] {
        const units: DrawUnit[] = [];
        for (const group of groups) {
            const produced = drawsTriangles(group.key)
                ? this.lightViews.get(group.representative.get(Geometry))
                : undefined;
            if (produced === undefined || produced.size === 0) {
                units.push({ group, meshView: undefined, mask: ALL_VIEWS, more: false });
                continue;
            }
            const views = [...produced].sort((a, b) => a - b);
            const own = views.reduce((mask, v) => mask | (1 << v), 0);
            const rest = liveMask & ~own;
            views.forEach((meshView, i) => {
                units.push({
                    group,
                    meshView,
                    mask: 1 << meshView,
                    more: rest !== 0 || i + 1 < views.length,
                });
            });
            if (rest !== 0) units.push({ group, meshView: undefined, mask: rest, more: false });
        }
        return units;
    }

    /** O descritor da parte que o grupo desenha da geometria: o da malha da vista dele, ou o de sempre. */
    private unitDesc(unit: DrawUnit, part: GeometryViewPart): string {
        return unit.meshView === undefined
            ? part
            : geometryViewDescriptor(lightViewKey(unit.meshView), part);
    }

    /**
     * Os vértices que o grupo desenha (a malha dele ou a da vista): o buffer de agora, a chave de quem liga (o buffer
     * compartilhado da geometria da CPU, ou a geometria de série, spec 043) e a fonte (na série, a fatia atual pelo anel).
     */
    private unitVertices(unit: DrawUnit):
        | {
              readonly buffer: VertexBufferSpec;
              readonly key: object;
              readonly source: BindingSource;
              readonly series: ChannelInfo | undefined;
          }
        | undefined {
        const buffer = this.unitBuffer(unit, 'vertices');
        if (buffer?.subkind !== 'vertex') return undefined;
        const geometry = unit.group.representative.get(Geometry);
        const desc = this.unitDesc(unit, 'vertices');
        const series = this.resources.channelOf(geometry, desc);
        if (series?.allocated !== true)
            return { buffer, key: buffer, source: buffer, series: undefined };
        const source = sourceOfDescriptor(this.resources, geometry, desc);
        return source === undefined ? undefined : { buffer, key: geometry, source, series };
    }

    /** O buffer da parte que o grupo desenha da geometria (`unitDesc`). */
    private unitBuffer(unit: DrawUnit, part: GeometryViewPart): AnyBufferSpec | undefined {
        return this.resources.bufferOf(
            unit.group.representative.get(Geometry),
            this.unitDesc(unit, part),
        );
    }

    /**
     * Os grupos em aglomerados: a geometria indexada em `uint32` de pelo menos `CLUSTER_MIN_TRIANGLES` (na malha
     * adaptativa, a capacidade; a contagem do quadro vem do registro indireto dela), num grupo que projeta com até
     * `CLUSTER_MAX_INSTANCES` instâncias. Cada um tem o
     * pipeline do desenho ligado aos vértices e aos índices da geometria (preparado aqui; os que saíram são liberados) e
     * fica pronto quando o pipeline e o kernel das caixas estão prontos — até lá, o grupo vai inteiro a cada página,
     * como os outros. Devolve os aglomerados e as palavras das listas.
     */
    private planClusters(ctx: Ctx): { clusters: number; clusterList: number } {
        const adaptive = this.core.capabilities().features.includes('indirect-first-instance');
        const plans = new Map<number, ClusterPlan>();
        const used = new Set<string>();
        let clusters = 0;
        let clusterList = 0;
        this.units.forEach((unit, index) => {
            const group = unit.group;
            const buffers = this.clusterBuffersOf(unit, adaptive);
            if (buffers === undefined) return;
            const { vertices, indices, countSource } = buffers;
            const triangles = Math.floor(indices.count / 3);
            const count = Math.ceil(triangles / CLUSTER_TRIS);
            const faces = group.key.endsWith('|two')
                ? 'two'
                : group.representative.get(Transform).mirrored
                  ? 'cw'
                  : 'ccw';
            const id = `shadow_cluster:${faces}:${this.idOf(vertices.key)}:${this.idOf(indices)}`;
            if (!this.clusterPipelines.has(id)) {
                ctx.bind(
                    new Map<BindingKey, BindingSource>([
                        [
                            { pipeline: id, resource: shadowResources.drawClusterVertices },
                            vertices.source,
                        ],
                        [{ pipeline: id, resource: shadowResources.drawClusterIndices }, indices],
                    ]),
                );
                ctx.prepare(clusterPipeline(id, faces, this.preferAsync));
                this.clusterPipelines.add(id);
            }
            used.add(id);
            const kernel = this.clusterKernels.get(index);
            const ready =
                ctx.bound.pipelines.get(id)?.ready === true
                && kernel !== undefined
                && this.work.pipelines.compute(kernel) !== undefined;
            plans.set(index, {
                first: clusters,
                count,
                indexCount: triangles * 3,
                countSource,
                pipeline: id,
                ready,
            });
            clusters += count;
            clusterList += count * CLUSTER_SLOTS;
        });
        for (const id of [...this.clusterPipelines]) {
            if (used.has(id)) continue;
            ctx.release(id);
            this.clusterPipelines.delete(id);
        }
        this.clusterPlans = plans;
        return { clusters, clusterList };
    }

    /**
     * Os vértices e os índices da geometria do grupo, se ele vai em aglomerados (ver `planClusters`), e o registro
     * indireto com a contagem do quadro (a malha adaptativa com 'indirect-first-instance'); senão, `undefined`.
     */
    private clusterBuffersOf(
        unit: DrawUnit,
        adaptive: boolean,
    ):
        | {
              vertices: { readonly key: object; readonly source: BindingSource };
              indices: IndexBufferSpec;
              countSource: AnyBufferSpec | undefined;
          }
        | undefined {
        const group = unit.group;
        if (!drawsTriangles(group.key) || group.count > CLUSTER_MAX_INSTANCES) return undefined;
        const geometry = group.representative.get(Geometry);
        const vertices = this.unitVertices(unit);
        const indices = this.unitBuffer(unit, 'indices');
        if (vertices === undefined || indices?.subkind !== 'index') return undefined;
        if (geometry.indexFormat !== 'uint32') return undefined;
        const indirect = this.unitBuffer(unit, 'indirect');
        const countSource = adaptive && indirect?.subkind === 'indirect' ? indirect : undefined;
        const triangles = Math.floor(indices.count / 3);
        if (triangles < CLUSTER_MIN_TRIANGLES || Math.ceil(triangles / CLUSTER_TRIS) > CLUSTER_MAX)
            return undefined;
        return { vertices, indices, countSource };
    }

    /** Capacidades do trabalho (por dobra); mudadas, a C2 realoca e o cache recomeça. */
    private ensureCapacity(
        groups: number,
        instances: number,
        clusters: { clusters: number; clusterList: number },
        sprites: { sprites: number; spriteList: number },
        atlas: { pagesPerLevel: number; atlasPages: number; views: number },
    ): void {
        const c = this.work.capacity;
        const grow = (have: number, need: number): number => {
            let n = Math.max(1, have);
            while (n < need) n *= 2;
            return n;
        };
        const next: Capacity = {
            groups: grow(c.groups, groups),
            instances: grow(c.instances, instances),
            clusters: grow(c.clusters, clusters.clusters),
            clusterList: grow(c.clusterList, clusters.clusterList),
            sprites: grow(c.sprites, sprites.sprites),
            spriteList: grow(c.spriteList, sprites.spriteList),
            pagesPerLevel: atlas.pagesPerLevel,
            atlasPages: atlas.atlasPages,
            // As faixas vivas mudam só por evento (uma luz ou uma vista do quadro que entra ou sai): a capacidade as
            // acompanha nos dois sentidos — a vista que sai devolve a memória das faixas dela.
            views: grow(1, atlas.views),
        };
        if (
            next.groups === c.groups
            && next.instances === c.instances
            && next.clusters === c.clusters
            && next.clusterList === c.clusterList
            && next.sprites === c.sprites
            && next.spriteList === c.spriteList
            && next.pagesPerLevel === c.pagesPerLevel
            && next.atlasPages === c.atlasPages
            && next.views === c.views
        )
            return;
        this.work.capacity = next;
        this.work.refresh();
        this.groupsKey = '';
        this.regroup = true;
    }

    /**
     * Os grupos de desenho (primeira instância, contagem, lista, registro, as vistas e os bits) e a palavra de grupo de
     * cada instância (o primeiro grupo de desenho das instâncias dela; sem sombra, fora do desenho), os argumentos dos
     * desenhos e as regiões por grupo — escritos quando os grupos mudam.
     */
    private writeGroups(instances: number): void {
        const units = this.units;
        // As regiões por grupo antes da chave (crescer as realoca).
        this.groupDraws.reserve(units.length);
        this.boundsGroups.reserve(units.length);
        // Os grupos (o conteúdo: muda o que é desenhado — o cache recomeça) e os buffers (realocados voltam vazios: os
        // grupos são reescritos, as páginas seguem valendo).
        // A geometria desenhada pela malha de uma vista (`v`): a troca muda o que é desenhado.
        const content = units
            .map(
                (u) =>
                    `${u.group.key}:${u.group.first}:${u.group.count}:${u.meshView ?? ''}:${u.mask}`,
            )
            .join(';');
        // A geometria escrita pela GPU deforma só nos quadros em que o produtor a escreve (`produced`, spec 031): a
        // superfície parada (a malha adaptativa com a câmera parada) não suja as páginas a cada quadro.
        const deforming = units.map((u) => this.deformingNow(u));
        const moving = deforming.map((d) => (d ? 1 : 0)).join('');
        const plans = [...this.clusterPlans]
            .map(([g, p]) => `${g}:${p.first}:${p.count}:${p.pipeline}:${p.ready}`)
            .join(';');
        const target = this.resources.bufferOf(this.work, GROUPS);
        const argsBuffer = this.resources.bufferOf(this.work, ARGS);
        const key = [
            target === undefined ? 0 : this.idOf(target),
            argsBuffer === undefined ? 0 : this.idOf(argsBuffer),
            this.groupDraws.generation,
            this.boundsGroups.generation,
            content,
            plans,
            moving,
        ].join(';');
        this.indirectSources.clear();
        // Sem 'indirect-first-instance' a malha adaptativa fica no nível máximo: a contagem é a da capacidade.
        const adaptive = this.core.capabilities().features.includes('indirect-first-instance');
        units.forEach((unit, index) => {
            if (!adaptive) return;
            const source = this.unitBuffer(unit, 'indirect');
            if (source?.subkind === 'indirect' && drawsTriangles(unit.group.key))
                this.indirectSources.set(index, source);
        });
        if (key === this.groupsKey && !this.regroup) return;
        this.regroup = false;
        const c = this.work.capacity;
        const instanceBase = c.groups * GROUP_WORDS;
        const words = new Uint32Array(instanceBase + c.instances);
        // As posições da lista sem instância de grupo (a lista da C2 tem buracos) ficam fora do desenho.
        words.fill(SKIP, instanceBase);
        const args = new Uint32Array((c.groups + 1) * INDIRECT_WORDS);
        // O registro dos sprites: seis vértices por par (a contagem de instâncias pela GPU).
        args.set([6, 0, 0, 0, 0], c.groups * INDIRECT_WORDS);
        const { clusterListBase, countBase } = layoutOf(c);
        units.forEach((unit, index) => {
            const group = unit.group;
            const geometry = group.representative.get(Geometry);
            // Fora do desenho só o que não projeta; a geometria ainda sem vértices fica com a caixa vazia (zerada a cada
            // quadro) até o kernel dela rodar.
            const skip = !drawsTriangles(group.key);
            const plan = this.clusterPlans.get(index);
            // O grupo em aglomerados pronto: a lista dele (a palavra 2, nunca 0) e o desenho de um aglomerado por
            // instância; os outros, a malha inteira por instância.
            const list = plan?.ready === true ? clusterListBase + plan.first * CLUSTER_SLOTS : 0;
            const bits =
                (deforming[index] === true ? GROUP_DEFORMING : 0) | (unit.more ? GROUP_MORE : 0);
            words.set(
                [group.first, group.count, list, index, unit.mask, bits],
                index * GROUP_WORDS,
            );
            // A palavra das instâncias aponta o primeiro grupo de desenho delas (os seguintes, pelo bit `more`).
            if (units[index - 1]?.group !== group) {
                const word = index | (skip ? SKIP : 0);
                for (let j = 0; j < group.count; j++)
                    words[instanceBase + group.first + j] = word >>> 0;
            }
            const indices = this.unitBuffer(unit, 'indices');
            const count = indices?.subkind === 'index' ? indices.count : geometry.vertexCount;
            args.set([list !== 0 ? CLUSTER_TRIS * 3 : count, 0, 0, 0, 0], index * INDIRECT_WORDS);
            const countWord =
                plan?.ready === true && plan.countSource !== undefined ? countBase + index : 0;
            this.writeRegions(index, list, plan, countWord);
        });
        this.resources.writeNow(this.work, GROUPS, words);
        this.resources.writeNow(this.work, ARGS, args);
        this.groupDraws.flush(units.length);
        this.boundsGroups.flush(units.length);
        this.groupsKey = key;
        this.groupCount = units.length;
        this.instanceCount = instances;
        this.boundsDirty = true;
        // O conteúdo dos grupos ou os aglomerados deles mudados (um grupo passou a ir em aglomerados, o trecho dele nas
        // caixas mudou de lugar, a malha dele é outra): o cache recomeça — as caixas dos aglomerados são refeitas (as
        // carimbadas nesses lugares eram de outra malha) e as páginas, redesenhadas com elas.
        if (content !== this.groupsContent || plans !== this.groupsPlans) this.reset = true;
        this.groupsContent = content;
        this.groupsPlans = plans;
    }

    /**
     * As regiões do grupo `index`: a do desenho (a lista dos aglomerados, se pronto) e a das caixas e das listas (os
     * aglomerados dele).
     */
    private writeRegions(
        index: number,
        list: number,
        plan: ClusterPlan | undefined,
        countWord: number,
    ): void {
        const count = plan?.count ?? 0;
        const indexCount = plan?.indexCount ?? 0;
        this.groupDraws.write(index, {
            group: index,
            listBase: list,
            listCap: count * CLUSTER_SLOTS,
            indexCount,
            countWord,
        });
        this.boundsGroups.write(index, {
            group: index,
            clusterFirst: plan?.first ?? 0,
            clusterCount: count,
            indexCount,
            countWord,
        });
    }

    /**
     * A malha do grupo se deforma neste quadro? A escrita pela GPU, só quando o produtor a escreveu agora (as marcas de
     * produção vêm do `framePrepare` dele, que a ordem do quadro põe antes deste); a enviada pela CPU, nunca (a mudança dela
     * troca o conteúdo e recomeça o cache).
     */
    private deformingNow(unit: DrawUnit): boolean {
        const geometry = unit.group.representative.get(Geometry);
        // A malha da vista: deformada no quadro em que o produtor a refez (só os aglomerados cuja caixa mudou sujam).
        if (unit.meshView !== undefined)
            return this.resources.isProduced(geometry, this.unitDesc(unit, 'vertices'));
        return (
            this.resources.hasGpuWriter(geometry, 'vertices')
            && this.resources.isProduced(geometry, 'vertices')
        );
    }

    /** O conteúdo dos grupos escrito (as chaves, primeiras instâncias e contagens). */
    private groupsContent = '';
    /** Os grupos em aglomerados escritos (o trecho de cada um nas caixas, o pipeline e se está pronto). */
    private groupsPlans = '';

    /** As caixas das geometrias precisam de kernels novos (grupos ou buffers mudados). */
    private boundsDirty = true;

    /**
     * Liga as fontes privadas (parâmetros, trabalho, regiões) aos pipelines e refaz os kernels das caixas quando os
     * buffers mudam. Devolve se tudo está alocado.
     */
    private bindPrivate(ctx: Ctx): boolean {
        const R = shadowResources;
        const buffer = (descId: string): AnyBufferSpec | undefined =>
            this.resources.bufferOf(this.work, descId);
        const params = buffer(PARAMS);
        const scratch = buffer(SCRATCH);
        const groups = buffer(GROUPS);
        const args = buffer(ARGS);
        const pairs = buffer(PAIRS);
        const dispatch = buffer(DISPATCH);
        const spriteList = buffer(SPRITES);
        if (
            params === undefined
            || scratch === undefined
            || groups === undefined
            || args === undefined
            || pairs === undefined
            || dispatch === undefined
            || spriteList === undefined
        )
            return false;
        const key = [
            params,
            scratch,
            groups,
            args,
            pairs,
            dispatch,
            spriteList,
            this.groupDraws.generation,
            this.boundsGroups.generation,
            this.spriteRegions.generation,
        ]
            .map((b) => (typeof b === 'number' ? b : this.idOf(b)))
            .join(':');
        const src = (b: AnyBufferSpec): BindingSource => b as BindingSource;
        if (key !== this.boundSources) {
            ctx.bind(
                new Map<WgslResource, BindingSource>([
                    [R.params, src(params)],
                    [R.scratch, src(scratch)],
                    [R.scratchRead, src(scratch)],
                    [R.groups, src(groups)],
                    [R.args, src(args)],
                    [R.pairs, src(pairs)],
                    [R.dispatch, src(dispatch)],
                    [R.pairsRead, src(pairs)],
                    [R.group, this.groupDraws.source()],
                    // A região do grupo nas listas dos aglomerados (`sp_clusters_main`).
                    [R.geometry, this.boundsGroups.source()],
                    [R.spriteSource, this.spriteRegions.source()],
                    [R.spriteList, src(spriteList)],
                    [R.spriteListRead, src(spriteList)],
                ]),
            );
            this.boundSources = key;
            this.boundsDirty = true;
        }
        if (this.boundsDirty) this.rebuildBounds(params, scratch, key);
        this.rebuildSprites(key, [
            [R.params, src(params)],
            [R.scratch, src(scratch)],
            [R.args, src(args)],
            [R.spriteList, src(spriteList)],
            [R.spriteSource, this.spriteRegions.source()],
        ]);
        return true;
    }

    /** Solta os kernels das caixas (a C2 libera os pipelines e as ligações deles). */
    private releaseBounds(): void {
        for (const b of this.bounds.values()) this.work.pipelines.release(b.kernel);
        for (const b of this.clusterBounds.values()) this.work.pipelines.release(b.kernel);
        for (const k of this.spriteKernels.values()) {
            this.work.pipelines.release(k.rect);
            this.work.pipelines.release(k.pairs);
        }
        this.spriteKernels.clear();
        this.spriteSources = [];
        this.spritesKey = '';
        this.bounds.clear();
        this.clusterBounds.clear();
        this.boundsGroupsOf = [];
        this.clusterKernels = new Map();
        this.boundsDirty = true;
    }

    /** Ids estáveis dos buffers (para a chave das ligações). */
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

    /**
     * Um kernel da caixa por geometria, ligado aos vértices dela (o grupo pela região do despacho): o mesmo buffer de
     * vértices e os mesmos buffers do trabalho reaproveitam o kernel; o dos vértices que saíram é liberado.
     */
    private rebuildBounds(params: AnyBufferSpec, scratch: AnyBufferSpec, generation: string): void {
        this.boundsDirty = false;
        const used = new Set<object>();
        const usedIndices = new Set<AnyBufferSpec>();
        this.boundsGroupsOf = [];
        this.clusterKernels = new Map();
        this.units.forEach((unit, index) => {
            const group = unit.group;
            const vertices = this.unitVertices(unit);
            if (vertices === undefined) {
                // A geometria ainda sem buffer (alocado no envio do quadro): tenta de novo no próximo.
                if (drawsTriangles(group.key)) this.boundsDirty = true;
                return;
            }
            used.add(vertices.key);
            let b = this.bounds.get(vertices.key);
            if (b?.generation !== generation) {
                if (b !== undefined) this.work.pipelines.release(b.kernel);
                b = {
                    generation,
                    kernel: this.work.pipelines.kernel({
                        discriminator: `shadow_bounds:${this.idOf(vertices.key)}`,
                        shader: shadowPages,
                        entryPoint: 'sp_bounds_main',
                        bindings: new Map<WgslResource, BindingSource>([
                            [vertexBoundsResource, vertices.source],
                            [shadowResources.scratch, scratch as BindingSource],
                            [shadowResources.params, params as BindingSource],
                            [shadowResources.geometry, this.boundsGroups.source()],
                        ]),
                    }),
                };
                this.bounds.set(vertices.key, b);
            }
            this.boundsGroupsOf.push({ group: index, kernel: b.kernel });
            // Os aglomerados da malha grande: o kernel das caixas ligado aos vértices e aos índices dela.
            const indices = this.unitBuffer(unit, 'indices');
            if (!this.clusterPlans.has(index) || indices?.subkind !== 'index') return;
            usedIndices.add(indices);
            const tag = `${generation}:${this.idOf(vertices.key)}`;
            let k = this.clusterBounds.get(indices);
            if (k?.generation !== tag) {
                if (k !== undefined) this.work.pipelines.release(k.kernel);
                k = {
                    generation: tag,
                    kernel: this.work.pipelines.kernel({
                        discriminator: `shadow_cluster_bounds:${this.idOf(indices)}`,
                        shader: shadowPages,
                        entryPoint: 'sp_cluster_bounds_main',
                        bindings: new Map<WgslResource, BindingSource>([
                            [vertexBoundsResource, vertices.source],
                            [shadowResources.clusterIndices, indices],
                            [shadowResources.scratch, scratch as BindingSource],
                            [shadowResources.params, params as BindingSource],
                            [shadowResources.geometry, this.boundsGroups.source()],
                        ]),
                    }),
                };
                this.clusterBounds.set(indices, k);
            }
            this.clusterKernels.set(index, k.kernel);
        });
        for (const [i, k] of [...this.clusterBounds]) {
            if (usedIndices.has(i)) continue;
            this.work.pipelines.release(k.kernel);
            this.clusterBounds.delete(i);
        }
        // Os vértices que saíram (a geometria removida): o kernel ligado a eles sai da C2.
        for (const [v, b] of [...this.bounds]) {
            if (used.has(v)) continue;
            this.work.pipelines.release(b.kernel);
            this.bounds.delete(v);
        }
    }

    /**
     * As fontes de sprites que projetam: cada instância de um grupo de vértices como sprites (a matriz de mundo dela; a
     * geometria escrita pela GPU se move sozinha) e cada corpo de partículas cujo material projeta e tem a esfera de
     * sombra (`Material.particleOccluder`: o sprite, o cartão, a malha por partícula; o trecho do corpo no pool, sempre
     * em movimento). O raio é o da esfera do material.
     */
    private collectSprites(ctx: Ctx): SpriteSource[] {
        const out: SpriteSource[] = [];
        const s = ctx.bound.slots;
        for (const group of s.casters.groups) {
            if (!group.key.startsWith(SPRITE_SHADOW)) continue;
            const entry = group.representative;
            const geometry = entry.get(Geometry);
            const buffer = this.resources.bufferOf(geometry, 'vertices');
            const material = entry.resources.find((r) => r instanceof Material);
            const occluder = material?.particleOccluder;
            // O raio vem do dado do material: a escrita dele refaz as fontes.
            const pooled = material?.getDescriptors()[0]?.schema?.name;
            if (pooled !== undefined) this.occluderPools.add(pooled);
            if (buffer === undefined || buffer.subkind === 'staging' || occluder === undefined)
                continue;
            // A geometria de série (spec 043): a chave é ela e a fonte, a fatia atual pelo anel.
            const series = this.resources.channelOf(geometry, 'vertices')?.allocated === true;
            const source = series
                ? sourceOfDescriptor(this.resources, geometry, 'vertices')
                : buffer;
            if (source === undefined) continue;
            const points = { key: series ? geometry : buffer, source };
            const dynamic = this.resources.hasGpuWriter(geometry, 'vertices');
            for (let j = 0; j < group.count; j++)
                out.push({
                    points,
                    first: 0,
                    count: geometry.vertexCount,
                    strideWords: 8,
                    posOffsetWords: 0,
                    instance: group.first + j,
                    dynamic,
                    radius: occluder.radius,
                    // O tipo e a fração de vida no uv do vértice (as palavras 6 e 7).
                    kinds:
                        occluder.kinds === undefined
                            ? undefined
                            : { offsetWords: 6, of: occluder.kinds },
                });
        }
        for (const entry of s.sprites.entries) {
            // O corpo com geometria (a superfície de um corpo mole) é desenhado como malha.
            if (entry.resources.some((r) => r instanceof Geometry)) continue;
            // A esfera de cada partícula pelo material (o sprite, o cartão, a malha, a cabeça do rastro; spec 047, T042).
            const material = entry.get(Material);
            const occluder = material.particleOccluder;
            if (occluder === undefined) continue;
            const pooled = material.getDescriptors()[0]?.schema?.name;
            if (pooled !== undefined) this.occluderPools.add(pooled);
            if (!material.castsShadow) continue;
            const body = entry.get(ParticleBody);
            const poolKey = this.resources.poolKeyForResource(body);
            const pool = poolKey === undefined ? undefined : this.resources.poolBufferSpec(poolKey);
            if (poolKey === undefined || pool === undefined) continue;
            const schema = body.particleSchema;
            out.push({
                points: { key: pool, source: pool },
                first: this.resources.poolRangeOf(poolKey, entry.entityId)?.first ?? 0,
                count: body.count,
                strideWords: schema.stride / 4,
                posOffsetWords: schema.offsetOf('pos') / 4,
                instance: NONE.value,
                dynamic: true,
                radius: occluder.radius,
            });
        }
        return out;
    }

    /** As regiões das fontes de sprites (escritas quando mudam; o lugar de cada uma na série dos retângulos). */
    private writeSprites(sources: SpriteSource[]): void {
        this.spriteSources = sources;
        if (sources.length === 0) return;
        this.spriteRegions.reserve(sources.length);
        const rectsFirst = this.work.capacity.instances;
        const key = [
            this.spriteRegions.generation,
            rectsFirst,
            ...sources.map(
                (src) =>
                    `${this.idOf(src.points)}:${src.first}:${src.count}:${src.strideWords}:`
                    + `${src.posOffsetWords}:${src.instance}:${src.dynamic}:${src.radius}:`
                    + (src.kinds?.of.map((k) => `${k.radius}/${k.coverage}/${k.fades}`).join(',')
                        ?? ''),
            ),
        ].join(';');
        if (key === this.spritesKey) return;
        sources.forEach((src, i) => {
            this.spriteRegions.write(i, {
                first: src.first,
                count: src.count,
                strideWords: src.strideWords,
                posOffsetWords: src.posOffsetWords,
                instance: src.instance,
                rectSlot: rectsFirst + i,
                dynamic: src.dynamic ? 1 : 0,
                radius: src.radius,
                kindOffsetWords: src.kinds?.offsetWords ?? NONE.value,
                kindRadii: kindVector(src.kinds?.of, (k) => k.radius),
                kindCoverage: kindVector(src.kinds?.of, (k) => k.coverage),
                kindFades: kindVector(src.kinds?.of, (k) => (k.fades ? 1 : 0)),
            });
        });
        this.spriteRegions.flush(sources.length);
        this.spritesKey = key;
    }

    /**
     * Os kernels das fontes de sprites, um par (retângulo, pares) por buffer de pontos, ligados a ele e aos buffers do
     * trabalho (`shared`): refeitos quando estes mudam; os dos pontos que saíram são liberados.
     */
    private rebuildSprites(
        generation: string,
        shared: readonly (readonly [WgslResource, BindingSource])[],
    ): void {
        const used = new Set<object>();
        for (const src of this.spriteSources) {
            used.add(src.points.key);
            const k = this.spriteKernels.get(src.points.key);
            if (k?.generation === generation) continue;
            if (k !== undefined) {
                this.work.pipelines.release(k.rect);
                this.work.pipelines.release(k.pairs);
            }
            const bindings = new Map<WgslResource, BindingSource>([
                ...shared,
                [shadowResources.spritePoints, src.points.source],
            ]);
            const id = this.idOf(src.points.key);
            this.spriteKernels.set(src.points.key, {
                generation,
                rect: this.work.pipelines.kernel({
                    discriminator: `shadow_sprite_rect:${id}`,
                    shader: shadowPages,
                    entryPoint: 'ss_rect_main',
                    bindings,
                }),
                pairs: this.work.pipelines.kernel({
                    discriminator: `shadow_sprite_pairs:${id}`,
                    shader: shadowPages,
                    entryPoint: 'ss_pairs_main',
                    bindings,
                }),
            });
        }
        for (const [points, k] of [...this.spriteKernels]) {
            if (used.has(points)) continue;
            this.work.pipelines.release(k.rect);
            this.work.pipelines.release(k.pairs);
            this.spriteKernels.delete(points);
        }
    }

    /**
     * Os parâmetros, quando marcados: as vistas vivas (o slot do referencial de cada uma e as que recomeçam: a faixa de
     * outra geração), o recomeço de todas (séries interrompidas, grupos mudados), os pedidos e as seções.
     */
    private writeParams(ctx: Ctx): void {
        this.paramsDirty = false;
        const s = ctx.bound.slots;
        const requestsValid = s.requests.age(1) === 1;
        this.writtenReset = this.reset;
        this.writtenRequestsValid = requestsValid;
        const views = this.views;
        if (!this.active || views === undefined) return;
        const atlas = s.lightViewAtlas.resource as LightViewAtlas;
        const c = this.work.capacity;
        const layout = layoutOf(c);
        // As vistas cuja faixa mudou de dono (ou cujo atlas foi refeito) desde o último desenho.
        const generations = new Map<number, number>();
        let resetMask = 0;
        for (const { view } of this.live) {
            const generation = atlas.generationOf(view);
            generations.set(view, generation);
            if (this.drawnGenerations.get(view) !== generation) resetMask |= 1 << view;
        }
        this.frameGenerations = generations;
        this.resetMask = resetMask >>> 0;
        // O recomeço vale até um quadro ser desenhado com ele (`dispatch`): o quadro que não desenha (um pipeline ainda
        // por compilar) não o perde.
        this.resources.writeNow(
            this.work,
            PARAMS,
            ShadowPagesParamsSchema.pack({
                ...views,
                resetMask: this.resetMask,
                groupCount: this.groupCount,
                instanceCount: this.instanceCount,
                budget: atlas.data.budget,
                reset: this.reset ? 1 : 0,
                requestsValid: requestsValid ? 1 : 0,
                physical: c.atlasPages * c.atlasPages,
                pagesBase: atlas.data.pagesBase,
                entries: layout.entries,
                rectStride: c.instances + c.sprites,
                keepBase: layout.keepBase,
                freeBase: layout.freeBase,
                dirtyBase: layout.dirtyBase,
                boundsBase: layout.boundsBase,
                groupBoxBase: layout.groupBoxBase,
                groupPairsBase: layout.groupPairsBase,
                instanceGroupBase: c.groups * GROUP_WORDS,
                viewBase: layout.viewBase,
                viewStride: layout.viewStride,
                workBase: layout.workBase,
                needBase: layout.needBase,
                requestBase: layout.requestBase,
                dynamicBase: layout.dynamicBase,
                dynamicCap: DYNAMIC_CAP,
                rectsBase: layout.rectsBase,
                movedBase: layout.movedBase,
                spriteRecord: c.groups,
                spriteCap: c.spriteList,
            }),
        );
    }
}
