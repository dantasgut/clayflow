import { wgslModule, type WgslModule } from '../../scene/shaders/WgslModule';
import { PARTICLE_ALIVE } from '../../elements/particles/shaders';
import { wgslResource, type WgslResource } from '../../scene/shaders/WgslResource';
import { sky, skySun, skySunTrack, skySunVisibility } from '../../elements/scene/sky/shaders';
import { CLOUD_TILE, cloudResources, cloudTiles } from '../../elements/media/clouds/shaders';
import { SCENE_FOG_BACKGROUND, sceneFogReady } from '../../elements/scene/points/media';
import { refractionScreen } from '../../elements/lighting/refraction/shaders';
import skyCompositeSource from './sky_composite.wgsl?raw';
import skyCompositeCommonSource from './sky_composite_common.wgsl?raw';
import skyCompositeTilesSource from './sky_composite_tiles.wgsl?raw';
import skyReactiveSource from './sky_reactive.wgsl?raw';
import skyReactiveDrawSource from './sky_reactive_draw.wgsl?raw';
import skyReactiveRectSource from './sky_reactive_rect.wgsl?raw';
import skyReactiveTilesSource from './sky_reactive_tiles.wgsl?raw';
import skyOverflowSource from './sky_overflow.wgsl?raw';
import skyOverflowCommonSource from './sky_overflow_common.wgsl?raw';
import skyOverflowVisibilitySource from './sky_overflow_visibility.wgsl?raw';
import bloomSource from './effects/bloom.wgsl?raw';
import { sharedConstant } from '../../scene/shaders/SharedConstant';
import { OVERFLOW_UNIT } from '../app/FrameTargets';
import { slot } from '../../scene/flows/slots';
import { TemporalAntialiasing } from '../../elements/scene/TemporalAntialiasing';
import shadowDepthSource from './shadow_depth.wgsl?raw';
import drawCullSource from './draw_cull.wgsl?raw';
import cullTestSource from './cull_test.wgsl?raw';
import particleCullSource from './particle_cull.wgsl?raw';
import particleDepthKeysSource from './particle_depth_keys.wgsl?raw';
import particleTrailUpdateSource from './particle_trail_update.wgsl?raw';
import particleWeightedCompositeSource from './particle_weighted_composite.wgsl?raw';
import diffuseCompositeSource from './diffuse_composite.wgsl?raw';
import drawCullBoundsSource from './draw_cull_bounds.wgsl?raw';
import drawCullHzbSingleSource from './draw_cull_hzb_single.wgsl?raw';
import drawCullHzbMsSource from './draw_cull_hzb_ms.wgsl?raw';
import shadowPagesSource from './shadow_pages.wgsl?raw';
import shadowPagesConstantsSource from './shadow_pages_constants.wgsl?raw';
import shadowPagesViewsSource from './shadow_pages_views.wgsl?raw';
import shadowRequestSource from './shadow_request.wgsl?raw';
import shadowRequestSingleSource from './shadow_request_single.wgsl?raw';
import shadowRequestMsSource from './shadow_request_ms.wgsl?raw';
import effectsSource from './effects/effects.wgsl?raw';
import fullscreenSource from './effects/fullscreen.wgsl?raw';
import presentSource from './effects/present.wgsl?raw';
import exposureMeterSource from './effects/exposure_meter.wgsl?raw';
import presentSingleSource from './effects/present_single.wgsl?raw';
import presentMsSource from './effects/present_ms.wgsl?raw';
import uiSource from './ui.wgsl?raw';
import temporalResolveSource from './effects/temporal_resolve.wgsl?raw';
import temporalPresentSource from './effects/temporal_present.wgsl?raw';
import { NONE, WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { pageAlloc } from '../../elements/gpu/shaders/pageAlloc';
import { vertexBounds } from '../../elements/gpu/shaders/vertexBounds';
import { Camera } from '../../elements/scene/Camera';
import { ShadowMap } from '../../elements/scene/ShadowMap';
import { shadowVirtualRequest } from '../../elements/scene/points/shaders';
import {
    color,
    constants,
    shadowVirtual,
    xformRigid,
    present,
    temporal as temporalPieces,
    viewSpace,
    xformProjective,
    positionBlock,
    random,
} from '../../elements/gpu/shaders/math';
import {
    activeCameraResource,
    camerasResource,
    instancesResource,
    renderablesResource,
    shadowMatricesResource,
    timeResource,
    worldsResource,
} from '../../elements/scene/resources';
import { RenderableSchema, RenderInstanceSchema } from '../../elements/scene/Renderable';
import { particlePoolResource } from '../../elements/material/renderResources';
import { diffuseAccumConstants } from '../../elements/material/shaders';
import { closure } from '../../elements/material/pbr/shaders';
import { sceneLightingReady } from '../../elements/scene/points/lighting';
import { Transform } from '../../elements/scene/Transform';
import {
    DrawCullParamsSchema,
    DrawCullStepSchema,
    EffectParamsSchema,
    PresentationParamsSchema,
    ScreenParamsSchema,
    ShadowBoundsGeometrySchema,
    ShadowGroupDrawSchema,
    ShadowInstanceSchema,
    ShadowPagesParamsSchema,
    ShadowRequestParamsSchema,
    ShadowSpriteSourceSchema,
    TemporalResolveParamsSchema,
    UiQuadSchema,
} from './renderSchemas';

const privateStorage = (
    name: string,
    access: 'read' | 'read_write',
    wgsl: 'u32' | 'atomic<u32>' | 'f32',
    frequency: 'stage' | 'draw' = 'stage',
) =>
    wgslResource({
        name,
        binding: { storage: access },
        type: { wgsl, array: true },
        frequency,
        provider: 'private',
    });

const privateUniform = (
    name: string,
    schema: typeof ShadowPagesParamsSchema,
    frequency: 'stage' | 'draw',
) =>
    wgslResource({
        name,
        binding: { uniform: true },
        type: { schema },
        frequency,
        provider: 'private',
    });

/** Slots das séries do mapa virtual no estágio de sombra (spec 037): os pedidos, o atlas (com a tabela), os retângulos. */
export const shadowPageChannels = Object.freeze({
    requests: 'requests',
    atlas: 'atlas',
    rects: 'rects',
    clusterBoxes: 'clusterBoxes',
    matrices: 'matricesSeries',
});

/** Recursos das páginas do mapa de sombra virtual (spec 034, T060), privados do `ShadowFlow` salvo as séries. */
export const shadowResources = {
    /** Parâmetros do quadro (`ShadowPagesParams`). */
    params: privateUniform('sp', ShadowPagesParamsSchema, 'stage'),
    /** O espaço de trabalho do quadro, em palavras (contadores, filas, sujas, dinâmicas, caixas, retângulos). */
    scratch: privateStorage('sp_scratch', 'read_write', 'atomic<u32>'),
    /** O mesmo, lido no desenho. */
    scratchRead: privateStorage('sp_scratch_read', 'read', 'u32'),
    /** Os grupos (primeira instância, contagem, deformação, registro dos argumentos) e o grupo de cada instância. */
    groups: privateStorage('sp_groups', 'read', 'u32'),
    /** Os argumentos dos desenhos indiretos (5 palavras por registro; a contagem de instâncias por atômico). */
    args: privateStorage('sp_args', 'read_write', 'atomic<u32>'),
    /** Os pares instância × página suja, por grupo. */
    /**
     * Os despachos indiretos das etapas pelas páginas sujas do quadro (dois registros de quatro palavras, escritos pela
     * alocação): o fundo delas e os pares instância × página suja.
     */
    dispatch: privateStorage('sp_dispatch', 'read_write', 'u32'),
    pairs: privateStorage('sp_pairs', 'read_write', 'u32'),
    /** Os pares, lidos no desenho. */
    pairsRead: privateStorage('sp_pairs_read', 'read', 'u32'),
    /** Os índices da malha grande em aglomerados (a caixa de cada aglomerado), ligados ao kernel da geometria. */
    clusterIndices: privateStorage('sp_cluster_indices', 'read', 'u32', 'draw'),
    /** Os vértices (8 palavras cada) e os índices da malha grande no desenho, ligados ao pipeline da geometria. */
    drawClusterVertices: privateStorage('shadow_cluster_vertices', 'read', 'f32', 'draw'),
    drawClusterIndices: privateStorage('shadow_cluster_indices', 'read', 'u32', 'draw'),
    /** O grupo da geometria da caixa (por despacho). */
    geometry: privateUniform('sp_geometry', ShadowBoundsGeometrySchema, 'draw'),
    /** O início dos pares do grupo (por desenho). */
    group: privateUniform('shadow_group', ShadowGroupDrawSchema, 'draw'),
    /** Os pontos de uma fonte de sprites que projetam (vértices ou partículas), ligados ao kernel da fonte. */
    spritePoints: privateStorage('ss_points', 'read', 'f32', 'draw'),
    /** A fonte de sprites do despacho (`ShadowSpriteSource`). */
    spriteSource: privateUniform('ss_source', ShadowSpriteSourceSchema, 'draw'),
    /** A lista dos pares (sprite, página suja): o centro no espaço da luz, o raio e a página (5 palavras cada). */
    spriteList: privateStorage('ss_list', 'read_write', 'u32'),
    /** A mesma, lida no desenho. */
    spriteListRead: privateStorage('ss_list_read', 'read', 'u32'),
    /**
     * O atlas (T060h): a tabela de páginas no começo, refeita no lugar a cada quadro (cada entrada lida e escrita pela
     * mesma invocação), e as páginas físicas depois; no desenho, a profundidade pelo mínimo atômico.
     */
    atlas: wgslResource({
        name: 'sp_atlas',
        binding: { storage: 'read_write' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.atlas, lag: 0 },
    }),
    atlasDepth: wgslResource({
        name: 'sp_atlas_depth',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<u32>', array: true },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.atlas, lag: 0 },
    }),
    /** Os pedidos de agora (a fatia que o quadro escreve): esvaziados no começo do quadro (spec 042, T086). */
    requestsNow: wgslResource({
        name: 'sp_requests_now',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<u32>', array: true },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.requests, lag: 0 },
    }),
    /** Os pedidos do quadro anterior (duas palavras por página virtual: a faixa de profundidade de quem pediu). */
    requestsPrevious: wgslResource({
        name: 'sp_requests_previous',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.requests, lag: 1 },
    }),
    /** O referencial do quadro anterior (a série `ShadowMatrix`, atraso 1): o dos pedidos do quadro anterior. */
    matricesPrevious: wgslResource({
        name: 'sp_matrices_previous',
        binding: { storage: 'read' },
        type: { schema: ShadowMap.matrixSchema, array: true },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.matrices, lag: 1 },
    }),
    /** Os retângulos das instâncias: os de agora (escritos) e os do quadro anterior. */
    rects: wgslResource({
        name: 'sp_rects_out',
        binding: { storage: 'read_write' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.rects, lag: 0 },
    }),
    rectsPrevious: wgslResource({
        name: 'sp_rects_previous',
        binding: { storage: 'read' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.rects, lag: 1 },
    }),
    /** Os carimbos das páginas do atlas (a série por páginas: a época em que cada uma foi escrita). */
    atlasStamps: wgslResource({
        name: 'sp_atlas_stamps',
        binding: { storage: 'read_write' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.atlas, part: 'stamps' },
    }),
    /** O relógio da série do atlas (`vec4u`: a época). */
    atlasClock: wgslResource({
        name: 'sp_atlas_clock',
        binding: { uniform: true },
        type: { wgsl: 'vec4u' },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.atlas, part: 'clock' },
    }),
    /**
     * As caixas dos aglomerados das malhas grandes (6 `f32` cada, no espaço do objeto), série por páginas (uma página
     * por aglomerado): a caixa carimbada na época atual segue; refeita só quando a geometria se deforma, o cache
     * recomeça ou a série é interrompida.
     */
    clusterBoxes: wgslResource({
        name: 'sp_cluster_boxes',
        binding: { storage: 'read_write' },
        type: { wgsl: 'f32', array: true },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.clusterBoxes, lag: 0 },
    }),
    clusterStamps: wgslResource({
        name: 'sp_cluster_stamps',
        binding: { storage: 'read_write' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.clusterBoxes, part: 'stamps' },
    }),
    clusterClock: wgslResource({
        name: 'sp_cluster_clock',
        binding: { uniform: true },
        type: { wgsl: 'vec4u' },
        frequency: 'stage',
        provider: { slot: shadowPageChannels.clusterBoxes, part: 'clock' },
    }),
    /** Lista de instâncias dos grupos de profundidade (slot `casters`). */
    instances: wgslResource({
        name: 'instances',
        binding: { storage: 'read' },
        type: { schema: ShadowInstanceSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'casters', part: 'instances' },
    }),
} as const;

const shadowPagesConstants = wgslModule({
    name: 'shadow_pages_constants',
    source: shadowPagesConstantsSource,
});

/** As vistas de sombra do quadro no estágio (spec 013): o referencial de cada uma e a palavra de uma página no atlas. */
const shadowPagesViews = wgslModule({
    name: 'shadow_pages_views',
    source: shadowPagesViewsSource,
    requires: [shadowVirtual, shadowMatricesResource, shadowResources.params],
    structs: [ShadowMap.matrixSchema],
});

/** Os kernels das páginas (uma entrada por etapa; a caixa por geometria em `sp_bounds_main`). */
export const shadowPages = wgslModule({
    name: 'shadow_pages',
    source: shadowPagesSource,
    requires: [
        shadowVirtual,
        shadowPagesConstants,
        shadowPagesViews,
        pageAlloc,
        xformRigid,
        positionBlock,
        random,
        WORKGROUP_SIZE.module,
        NONE.module,
        shadowMatricesResource,
        worldsResource,
        shadowResources.params,
        shadowResources.scratch,
        shadowResources.groups,
        shadowResources.args,
        shadowResources.dispatch,
        shadowResources.pairs,
        vertexBounds,
        shadowResources.clusterIndices,
        shadowResources.geometry,
        shadowResources.atlas,
        shadowResources.requestsNow,
        shadowResources.requestsPrevious,
        shadowResources.matricesPrevious,
        shadowResources.rects,
        shadowResources.rectsPrevious,
        shadowResources.atlasStamps,
        shadowResources.atlasClock,
        shadowResources.clusterBoxes,
        shadowResources.clusterStamps,
        shadowResources.clusterClock,
        shadowResources.instances,
        shadowResources.spritePoints,
        shadowResources.spriteSource,
        shadowResources.spriteList,
    ],
    structs: [ShadowMap.matrixSchema, ShadowInstanceSchema],
});

/** Os slots das séries do descarte no desenho principal (spec 034, T060d): a hierarquia e as medidas. */
export const drawCullChannels = Object.freeze({ hzb: 'hzb', stats: 'cullStats' });

const vec4Storage = (name: string, access: 'read' | 'read_write') =>
    wgslResource({
        name,
        binding: { storage: access },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: 'private',
    });

/** Recursos do descarte do desenho principal (spec 034, T060d), privados do `ForwardFlow` salvo a série da hierarquia. */
export const drawCullResources = {
    /** Parâmetros do quadro (`DrawCullParams`). */
    params: privateUniform('dc', DrawCullParamsSchema, 'stage'),
    /** Por despacho: o grupo da caixa, a lista, o nível. */
    step: privateUniform('dc_step', DrawCullStepSchema, 'draw'),
    /** Os grupos (primeira posição, contagem, bits). */
    groups: privateStorage('dc_groups', 'read', 'u32'),
    /** O modelo dos argumentos de cada grupo (5 palavras: a contagem de índices ou de vértices na primeira). */
    template: privateStorage('dc_template', 'read', 'u32'),
    /** O grupo de cada posição da lista de instâncias (`DC_SKIP` nos buracos). */
    slotGroup: privateStorage('dc_slot_group', 'read', 'u32'),
    /** A caixa da geometria de cada grupo (mínimo e máximo, dois `vec4f`), escrita e lida. */
    bounds: vec4Storage('dc_bounds', 'read_write'),
    boundsRead: vec4Storage('dc_bounds_read', 'read'),
    /** Os níveis de cima da soma de prefixos (as somas dos grupos de 256). */
    scanLevels: privateStorage('dc_scan_levels', 'read_write', 'u32'),
    /** As marcas das duas fases (a soma de prefixos inclusiva no lugar). */
    flagsA: privateStorage('dc_flags_a', 'read_write', 'u32'),
    flagsB: privateStorage('dc_flags_b', 'read_write', 'u32'),
    /** As listas densas (a 1 a partir de 0, a 2 a partir de `N`): o registro `Renderable` de cada instância desenhada. */
    visible: privateStorage('dc_visible', 'read_write', 'u32'),
    /** Os argumentos dos desenhos indiretos das duas listas (5 palavras por grupo). */
    args: privateStorage('dc_args', 'read_write', 'u32'),
    /** A hierarquia de profundidade (série de duas fatias): a deste quadro, escrita, e a do anterior. */
    hzb: wgslResource({
        name: 'dc_hzb',
        binding: { storage: 'read_write' },
        type: { wgsl: 'f32', array: true },
        frequency: 'stage',
        provider: { slot: drawCullChannels.hzb, lag: 0 },
    }),
    hzbPrevious: wgslResource({
        name: 'dc_hzb_previous',
        binding: { storage: 'read' },
        type: { wgsl: 'f32', array: true },
        frequency: 'stage',
        provider: { slot: drawCullChannels.hzb, lag: 1 },
    }),
    /** As medidas e o estado do quadro (série de duas fatias): as deste quadro, escritas, e as do anterior. */
    stats: wgslResource({
        name: 'dc_stats',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<u32>', array: true },
        frequency: 'stage',
        provider: { slot: drawCullChannels.stats, lag: 0 },
    }),
    statsPrevious: wgslResource({
        name: 'dc_stats_previous',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: drawCullChannels.stats, lag: 1 },
    }),
    /** Os despachos indiretos da hierarquia e da fase 2 (o modelo, ou zero) e o modelo deles. */
    dispatch: privateStorage('dc_dispatch', 'read_write', 'u32'),
    dispatchTemplate: privateStorage('dc_dispatch_template', 'read', 'u32'),
    /** A profundidade da cena (sem e com amostras). */
    depth: wgslResource({
        name: 'dc_depth',
        binding: { texture: { sample: 'depth' } },
        frequency: 'stage',
        provider: 'private',
    }),
    depthMs: wgslResource({
        name: 'dc_depth',
        binding: { texture: { sample: 'depth', multisampled: true } },
        frequency: 'stage',
        provider: 'private',
    }),
} as const;

/**
 * O teste do descarte pela GPU (spec 034, T060d): o tronco da vista e a hierarquia de profundidade (a série do
 * `ForwardFlow`, deste quadro e do anterior), comum ao desenho principal e às partículas (`cull_test.wgsl`).
 */
export const cullTest = wgslModule({
    name: 'cull_test',
    source: cullTestSource,
    requires: [viewSpace],
});

/**
 * O descarte do desenho principal pela GPU (spec 034, T060d): a política da oclusão, as fases do tronco e da oclusão, as
 * listas densas por grupo, os argumentos dos desenhos indiretos e os níveis de cima da hierarquia (`draw_cull.wgsl`).
 */
export const drawCull = wgslModule({
    name: 'draw_cull',
    source: drawCullSource,
    requires: [
        positionBlock,
        activeCameraResource,
        WORKGROUP_SIZE.module,
        NONE.module,
        cullTest,
        camerasResource,
        worldsResource,
        renderablesResource,
        instancesResource,
        drawCullResources.params,
        drawCullResources.step,
        drawCullResources.groups,
        drawCullResources.template,
        drawCullResources.slotGroup,
        drawCullResources.boundsRead,
        drawCullResources.flagsA,
        drawCullResources.flagsB,
        drawCullResources.scanLevels,
        drawCullResources.visible,
        drawCullResources.args,
        drawCullResources.hzb,
        drawCullResources.hzbPrevious,
        drawCullResources.stats,
        drawCullResources.statsPrevious,
        drawCullResources.dispatch,
        drawCullResources.dispatchTemplate,
    ],
    structs: [Camera.matricesSchema, Transform.worldSchema, RenderableSchema, RenderInstanceSchema],
});

/** Recursos do descarte das partículas (spec 034, T060d), privados do `ParticleFlow` salvo o estado do descarte. */
export const particleCullResources = {
    /** O corpo (palavras: primeiro slot, stride, `pos`, material, câmera, bits, a hierarquia e se ela vale), um por corpo. */
    body: privateStorage('pc_body', 'read', 'u32'),
    /** A vida das partículas do corpo (o pool `ParticleLife` do schema dele, em palavras; spec 047, T012). */
    life: privateStorage('pc_life', 'read', 'u32'),
    /** As medidas do descarte do desenho principal deste quadro (o estado: a hierarquia montada pela GPU). */
    cullState: wgslResource({
        name: 'pc_cull_state',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: drawCullChannels.stats, lag: 0 },
    }),
} as const;

/**
 * O predicado da compactação estável das partículas de um corpo (spec 034, T060d): o tronco da vista e a hierarquia de
 * profundidade deste quadro (`particle_cull.wgsl`). `look`: o módulo do desenho do layout dos atributos do corpo (spec
 * 047, T035) — o raio de cada partícula; `bounds`: o tamanho do material (`ParticleDraw.bounds`: o sprite, o cartão).
 * Memorizado pelos dois módulos.
 */
export function particleCullOf(look: WgslModule, bounds: WgslModule): WgslModule {
    let byBounds = particleCulls.get(look);
    if (byBounds === undefined) {
        byBounds = new WeakMap();
        particleCulls.set(look, byBounds);
    }
    let out = byBounds.get(bounds);
    if (out === undefined) {
        out = wgslModule({
            name: `particle_cull:${look.name}:${bounds.name}`,
            source: particleCullSource,
            requires: [
                positionBlock,
                NONE.module,
                activeCameraResource,
                cullTest,
                camerasResource,
                bounds,
                particlePoolResource,
                particleCullResources.body,
                particleCullResources.life,
                particleCullResources.cullState,
                PARTICLE_ALIVE.module,
                drawCullResources.hzb,
                look,
            ],
            structs: [Camera.matricesSchema],
        });
        byBounds.set(bounds, out);
    }
    return out;
}

const particleCulls = new WeakMap<WgslModule, WeakMap<WgslModule, WgslModule>>();

/** Recursos das chaves da ordenação das partículas transparentes (spec 047, T038), privados do descarte. */
export const particleSortResources = {
    /** A lista do descarte do corpo (as partículas visíveis). */
    list: privateStorage('ps_list', 'read', 'u32'),
    /** O contador da compactação (a palavra 0: quantas a lista tem). */
    count: privateStorage('ps_count', 'read', 'u32'),
    /** As chaves: uma por entrada da lista. */
    keys: privateStorage('ps_keys', 'read_write', 'u32'),
} as const;

/**
 * As chaves da ordenação de trás para a frente das partículas de um corpo transparente (spec 047, T038;
 * `particle_depth_keys.wgsl`): a distância à câmera de cada entrada da lista do descarte.
 */
export const particleDepthKeys = wgslModule({
    name: 'particle_depth_keys',
    source: particleDepthKeysSource,
    requires: [
        positionBlock,
        NONE.module,
        WORKGROUP_SIZE.module,
        activeCameraResource,
        camerasResource,
        particlePoolResource,
        particleCullResources.body,
        particleSortResources.list,
        particleSortResources.count,
        particleSortResources.keys,
    ],
    structs: [Camera.matricesSchema],
});

/** A caixa da geometria de um grupo (um despacho por geometria, ligado aos vértices dela). */
export const drawCullBounds = wgslModule({
    name: 'draw_cull_bounds',
    source: drawCullBoundsSource,
    requires: [vertexBounds, drawCullResources.step, drawCullResources.bounds],
});

/** O nível 0 da hierarquia pela profundidade da cena (sem e com amostras) e os 4 de cima de cada bloco. */
export const drawCullHzb = {
    single: wgslModule({
        name: 'draw_cull_hzb_single',
        source: drawCullHzbSingleSource,
        requires: [drawCull, drawCullResources.depth],
    }),
    multisampled: wgslModule({
        name: 'draw_cull_hzb_ms',
        source: drawCullHzbMsSource,
        requires: [drawCull, drawCullResources.depthMs],
    }),
} as const;

/** Profundidade das páginas sujas (o vértice na página e o mínimo atômico no fragmento, T060h). */
export const shadowDepth = wgslModule({
    name: 'shadow_depth',
    source: shadowDepthSource,
    requires: [
        shadowVirtual,
        shadowPagesConstants,
        shadowPagesViews,
        viewSpace,
        positionBlock,
        shadowMatricesResource,
        worldsResource,
        shadowResources.params,
        shadowResources.scratchRead,
        shadowResources.pairsRead,
        shadowResources.group,
        shadowResources.instances,
        shadowResources.atlasDepth,
        shadowResources.drawClusterVertices,
        shadowResources.drawClusterIndices,
        shadowResources.spriteListRead,
    ],
});

/** Recursos dos pedidos de páginas (o `ShadowRequestFlow`). */
export const shadowRequestResources = {
    params: privateUniform('sr', ShadowRequestParamsSchema, 'stage'),
    cameras: wgslResource({
        name: 'sr_cameras',
        binding: { storage: 'read' },
        type: { schema: Camera.matricesSchema, array: true },
        frequency: 'stage',
        provider: { pool: Camera.matricesSchema.name },
    }),
    /** A profundidade da cena (sem amostras e com amostras). */
    depth: wgslResource({
        name: 'scene_depth',
        binding: { texture: { sample: 'depth' } },
        frequency: 'stage',
        provider: 'private',
    }),
    depthMs: wgslResource({
        name: 'scene_depth',
        binding: { texture: { sample: 'depth', multisampled: true } },
        frequency: 'stage',
        provider: 'private',
    }),
} as const;

const shadowRequestCommon = wgslModule({
    name: 'shadow_request',
    source: shadowRequestSource,
    requires: [
        activeCameraResource,
        shadowVirtual,
        shadowVirtualRequest,
        viewSpace,
        shadowMatricesResource,
        shadowRequestResources.params,
        shadowRequestResources.cameras,
    ],
    structs: [ShadowMap.matrixSchema, Camera.matricesSchema],
});

/** Pedidos de páginas pela profundidade da cena (sem e com amostras). */
export const shadowRequest = {
    single: wgslModule({
        name: 'shadow_request_single',
        source: shadowRequestSingleSource,
        requires: [shadowRequestCommon, shadowRequestResources.depth],
    }),
    multisampled: wgslModule({
        name: 'shadow_request_ms',
        source: shadowRequestMsSource,
        requires: [shadowRequestCommon, shadowRequestResources.depthMs],
    }),
} as const;

/**
 * Recursos do pós-processamento (spec 031, R1), todos privados do `PostFlow`: a textura de origem e os parâmetros por
 * passe (`{ pipeline, resource }`), o amostrador comum à cadeia.
 */
export const effectResources = {
    /** Textura de origem do passe (a cena ou o pingue-pongue anterior). */
    source: wgslResource({
        name: 'src_tex',
        binding: { texture: { sample: 'f32' } },
        frequency: 'draw',
        provider: 'private',
    }),
    /** Amostrador linear da origem. */
    sampler: wgslResource({
        name: 'src_smp',
        binding: { sampler: 'filtering' },
        frequency: 'draw',
        provider: 'private',
    }),
    /** Parâmetros do efeito (`EffectParams`). */
    params: wgslResource({
        name: 'params',
        binding: { uniform: true },
        type: { schema: EffectParamsSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    /**
     * A radiância acima do teto da cor da cena (`FrameTargets.overflow`, spec 041), em unidades de `OVERFLOW_UNIT`: lida
     * pelos passes de efeito que a declaram (`EffectStage.overflow`).
     */
    overflow: wgslResource({
        name: 'post_overflow_tex',
        binding: { texture: { sample: 'f32' } },
        frequency: 'draw',
        provider: 'private',
    }),
} as const;

/** Triângulo de tela cheia (`VsOut`, `vs_fullscreen`) dos passes de tela. */
export const fullscreen = wgslModule({
    name: 'fullscreen',
    source: fullscreenSource,
    requires: [viewSpace],
});

/** Recursos do histórico de posições dos rastros (spec 047, T041), privados da parte do trabalho que o grava. */
export const particleTrailUpdateResources = {
    /** O corpo (palavras: primeiro slot, stride, `pos`, bloco, vida, recomeço, intervalo). */
    body: privateStorage('pt_body', 'read', 'u32'),
    /** A vida das partículas do corpo (o pool `ParticleLife` dele, em palavras). */
    life: privateStorage('pt_life', 'read', 'u32'),
    /** A fatia anterior da série. */
    previous: wgslResource({
        name: 'pt_prev',
        binding: { storage: 'read' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    /** A fatia deste quadro. */
    out: wgslResource({
        name: 'pt_out',
        binding: { storage: 'read_write' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
} as const;

/** O kernel que grava a fatia nova do histórico de posições (`particle_trail_update.wgsl`). */
export const particleTrailUpdate = wgslModule({
    name: 'particle_trail_update',
    source: particleTrailUpdateSource,
    requires: [
        positionBlock,
        NONE.module,
        WORKGROUP_SIZE.module,
        timeResource,
        particlePoolResource,
        particleTrailUpdateResources.body,
        particleTrailUpdateResources.life,
        particleTrailUpdateResources.previous,
        particleTrailUpdateResources.out,
    ],
});

/** Os alvos da mistura ponderada das partículas transparentes (spec 047, T038), privados do `ParticleFlow`. */
export const particleWeightedResources = {
    /** O acúmulo: a cor pré-multiplicada e a opacidade, com o peso. */
    accum: wgslResource({
        name: 'pw_accum',
        binding: { texture: { sample: 'f32' } },
        frequency: 'stage',
        provider: 'private',
    }),
    /** A transmitância que sobrou (o produto de 1 − opacidade). */
    reveal: wgslResource({
        name: 'pw_reveal',
        binding: { texture: { sample: 'f32' } },
        frequency: 'stage',
        provider: 'private',
    }),
} as const;

/** A composição da mistura ponderada sobre a cor da cena (`particle_weighted_composite.wgsl`). */
export const particleWeightedComposite = wgslModule({
    name: 'particle_weighted_composite',
    source: particleWeightedCompositeSource,
    requires: [fullscreen, particleWeightedResources.accum, particleWeightedResources.reveal],
});

/** Os alvos do acúmulo das partículas secundárias (spec 050), privados do estágio que as desenha. */
export const diffuseAccumResources = {
    /** O acúmulo: a cor vezes a espessura óptica (rgb) e a espessura óptica somada (a). */
    accum: wgslResource({
        name: 'dc_accum',
        binding: { texture: { sample: 'f32' } },
        frequency: 'stage',
        provider: 'private',
    }),
    /** O momento da distância (r: a distância vezes a espessura óptica, somada) e a frente (a: o maior inverso da distância). */
    moment: wgslResource({
        name: 'dc_moment',
        binding: { texture: { sample: 'f32' } },
        frequency: 'stage',
        provider: 'private',
    }),
} as const;

/** A composição das partículas secundárias sobre a cor da cena, iluminada uma vez por pixel (`diffuse_composite.wgsl`). */
export const diffuseComposite = wgslModule({
    name: 'diffuse_composite',
    source: diffuseCompositeSource,
    requires: [
        fullscreen,
        viewSpace,
        diffuseAccumConstants,
        closure,
        sceneLightingReady,
        sceneFogReady,
        activeCameraResource,
        camerasResource,
        diffuseAccumResources.accum,
        diffuseAccumResources.moment,
    ],
    structs: [Camera.matricesSchema],
});

/**
 * Base do pós-processamento: recursos da textura de origem, do amostrador e dos parâmetros, `vs_fullscreen` e os
 * fragmentos dos efeitos padrão. Efeitos próprios declaram um módulo com `requires: [effectsBase]` e o seu fragmento.
 */
export const effectsBase = wgslModule({
    name: 'effects_base',
    source: effectsSource,
    requires: [
        fullscreen,
        color,
        effectResources.source,
        effectResources.sampler,
        effectResources.params,
    ],
});

/** Recursos da apresentação (spec 011), privados do `PostFlow`. */
export const presentResources = {
    /** Parâmetros (`PresentationParams`), empacotados do `ToneMapping` da cena. */
    params: wgslResource({
        name: 'presentation',
        binding: { uniform: true },
        type: { schema: PresentationParamsSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    /** A cor multiamostrada da cena (`FrameTargets.samples`), para o resolve mapeado por amostra. */
    samples: wgslResource({
        name: 'src_ms',
        binding: { texture: { sample: 'f32', multisampled: true } },
        frequency: 'draw',
        provider: 'private',
    }),
} as const;

/**
 * A exposição automática (spec 042, T057): a série `exposure` do trabalho do `PostFlow` (spec 037) — a escrita do
 * quadro (pela medida), a do quadro lida pela apresentação e a do quadro anterior (a adaptação) —, e a cor da cena
 * que a medida lê.
 */
export const exposureResources = Object.freeze({
    out: wgslResource({
        name: 'exposure_out',
        binding: { storage: 'read_write' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'exposure', lag: 0 },
    }),
    now: wgslResource({
        name: 'exposure_now',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'exposure', lag: 0 },
    }),
    previous: wgslResource({
        name: 'exposure_prev',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'exposure', lag: 1 },
    }),
    scene: wgslResource({
        name: 'exposure_scene',
        binding: { texture: { sample: 'f32' } },
        frequency: 'stage',
        provider: 'private',
    }),
});

/** Mapeamento e saída da apresentação (comum às duas entradas). */
const presentCommon = wgslModule({
    name: 'present_common',
    source: presentSource,
    requires: [present, presentResources.params, exposureResources.now],
});

/** A medida e a adaptação da exposição automática (`exposure_meter_main`). */
export const exposureMeter = wgslModule({
    name: 'exposure_meter',
    source: exposureMeterSource,
    requires: [
        WORKGROUP_SIZE.module,
        color,
        presentResources.params,
        timeResource,
        exposureResources.scene,
        exposureResources.out,
        exposureResources.previous,
    ],
});

/** Apresentação de uma imagem resolvida (a cor da cena sem MSAA, ou a saída do último efeito). */
export const presentSingle = wgslModule({
    name: 'present_single',
    source: presentSingleSource,
    requires: [fullscreen, presentCommon, effectResources.source],
});

/** Apresentação com resolve mapeado por amostra (MSAA, sem efeitos). */
export const presentMultisampled = wgslModule({
    name: 'present_ms',
    source: presentMsSource,
    requires: [fullscreen, presentCommon, presentResources.samples],
});

/** Recursos da resolução temporal (spec 034), privados do `PostFlow`. */
export const temporalResources = {
    /** Parâmetros (`TemporalResolveParams`). */
    params: wgslResource({
        name: 'taa_params',
        binding: { uniform: true },
        type: { schema: TemporalResolveParamsSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    /** A luz que chega a cada pixel neste quadro (`FrameTargets.light`: r direta, g total). */
    light: wgslResource({
        name: 'taa_light',
        binding: { texture: { sample: 'f32' } },
        frequency: 'draw',
        provider: 'private',
    }),
    /** Os vetores de movimento (`FrameTargets.motion`). */
    motion: wgslResource({
        name: 'taa_motion',
        binding: { texture: { sample: 'f32' } },
        frequency: 'draw',
        provider: 'private',
    }),
    /** A máscara reativa (`FrameTargets.reactive`): 1 = o histórico do pixel recomeça. */
    reactive: wgslResource({
        name: 'taa_reactive',
        binding: { texture: { sample: 'f32' } },
        frequency: 'draw',
        provider: 'private',
    }),
    /** A profundidade da cena (`FrameTargets.depth`, sem MSAA). */
    depth: wgslResource({
        name: 'taa_depth',
        binding: { texture: { sample: 'depth' } },
        frequency: 'draw',
        provider: 'private',
    }),
} as const;

/**
 * Os slots das séries da resolução temporal (spec 037): os canais temporais do `TemporalAntialiasing` — a cor, o estado
 * (distância à câmera, movimento e quadros: a desoclusão e a contagem exata) e a luz que chegava a cada pixel.
 */
export const temporalSlots = Object.freeze({
    taaHistory: slot.channel(TemporalAntialiasing.schema, 'history', { optional: true }),
    taaState: slot.channel(TemporalAntialiasing.schema, 'state', { optional: true }),
    taaLight: slot.channel(TemporalAntialiasing.schema, 'light', { optional: true }),
});

/** As séries lidas pela resolução (atraso 1: o quadro anterior) ou pela nitidez (0: o quadro, recém-resolvido). */
const taaSeries = (lag: 0 | 1) => {
    const read = (name: string, channel: keyof typeof temporalSlots) =>
        wgslResource({
            name,
            binding: { texture: { sample: 'f32' } },
            frequency: 'draw',
            provider: { slot: channel, lag },
        });
    return Object.freeze({
        history: read('taa_history', 'taaHistory'),
        historyDistance: read('taa_history_distance', 'taaState'),
        historyLight: read('taa_history_light', 'taaLight'),
    });
};
const taaPrevious = taaSeries(1);
const taaCurrent = taaSeries(0);

/** Resolução temporal: a cor deslocada do quadro mais o histórico reprojetado e recortado (spec 034, R3). */
export const temporalResolve = wgslModule({
    name: 'temporal_resolve',
    source: temporalResolveSource,
    requires: [
        activeCameraResource,
        fullscreen,
        color,
        viewSpace,
        xformProjective,
        temporalPieces,
        camerasResource,
        temporalResources.params,
        effectResources.source,
        taaPrevious.history,
        taaPrevious.historyDistance,
        temporalResources.light,
        taaPrevious.historyLight,
        temporalResources.depth,
        temporalResources.motion,
        temporalResources.reactive,
        effectResources.sampler,
    ],
});

/** Nitidez adaptativa ao movimento depois da resolução (spec 034): o mesmo módulo, outra entrada. */
export const temporalSharpen = wgslModule({
    name: 'temporal_sharpen',
    source: temporalResolveSource,
    requires: [
        activeCameraResource,
        fullscreen,
        color,
        viewSpace,
        xformProjective,
        temporalPieces,
        camerasResource,
        temporalResources.params,
        effectResources.source,
        taaCurrent.history,
        taaCurrent.historyDistance,
        temporalResources.light,
        taaCurrent.historyLight,
        temporalResources.depth,
        temporalResources.motion,
        temporalResources.reactive,
        effectResources.sampler,
    ],
});

/** Nitidez e apresentação no mesmo passe, sem efeitos de pós (spec 034, G2): a imagem resolvida vai direto ao canvas. */
export const temporalPresent = wgslModule({
    name: 'temporal_present',
    source: temporalPresentSource,
    requires: [temporalSharpen, presentCommon],
});

/** Recursos da UI (spec 031, R1), privados do `UIFlow` (`UiGpuPipeline`). */
export const uiResources = {
    /** Tamanho da tela em pixels. */
    screen: wgslResource({
        name: 'screen',
        binding: { uniform: true },
        type: { schema: ScreenParamsSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    /** Quads achatados da árvore. */
    quads: wgslResource({
        name: 'quads',
        binding: { storage: 'read' },
        type: { schema: UiQuadSchema, array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    /** Atlas da fonte (ou um texel branco). */
    atlas: wgslResource({
        name: 'atlas',
        binding: { texture: { sample: 'f32' } },
        frequency: 'stage',
        provider: 'private',
    }),
    /** Amostrador do atlas. */
    sampler: wgslResource({
        name: 'atlas_smp',
        binding: { sampler: 'filtering' },
        frequency: 'stage',
        provider: 'private',
    }),
} as const;

/** Quads de UI (painéis e glifos). */
export const ui = wgslModule({
    name: 'ui',
    source: uiSource,
    requires: [
        viewSpace,
        uiResources.screen,
        uiResources.quads,
        uiResources.atlas,
        uiResources.sampler,
    ],
});

// Composição das nuvens na tela (spec 041, R13): as nuvens e a névoa na frente delas sobre a cor da cena.

const skyCompositeDepthResource = (multisampled: boolean): WgslResource =>
    wgslResource({
        name: 'sky_composite_depth_tex',
        binding: { texture: { sample: 'depth', ...(multisampled ? { multisampled: true } : {}) } },
        frequency: 'stage',
        provider: 'private',
    });

const SKY_COMPOSITE_DEPTH = {
    single: skyCompositeDepthResource(false),
    multisampled: skyCompositeDepthResource(true),
} as const;

const skyCompositeDepthModule = (r: WgslResource, name: string): WgslModule =>
    wgslModule({
        name,
        requires: [r],
        source: `fn sky_composite_depth(px: vec2i) -> f32 {
    return textureLoad(sky_composite_depth_tex, px, 0);
}

fn sky_composite_depth_size() -> vec2u {
    return textureDimensions(sky_composite_depth_tex);
}`,
    });

const SKY_COMPOSITE_DEPTH_MODULES = {
    single: skyCompositeDepthModule(SKY_COMPOSITE_DEPTH.single, 'sky_composite_depth'),
    multisampled: skyCompositeDepthModule(
        SKY_COMPOSITE_DEPTH.multisampled,
        'sky_composite_depth_ms',
    ),
} as const;

/** A nuvem aumentada da `CloudLayer` no pixel (a luz e a transmitância). */
const SKY_COMPOSITE_CLOUD = wgslModule({
    name: 'sky_composite_cloud',
    requires: [cloudResources.view],
    source: 'fn sky_composite_cloud(px: vec2u) -> vec4f {\n    return textureLoad(cloud_view_tex, px, 0);\n}',
});

/** A regra e a nuvem passa-baixa, comuns ao passe de desenho e ao compute por blocos. */
const SKY_COMPOSITE_COMMON = wgslModule({
    name: 'sky_composite_common',
    source: skyCompositeCommonSource,
    requires: [SKY_COMPOSITE_CLOUD],
});

function skyCompositeModule(multisampled: boolean): WgslModule {
    return wgslModule({
        name: `sky_composite${multisampled ? '_ms' : ''}`,
        source: skyCompositeSource,
        requires: [
            skySun,
            refractionScreen,
            SKY_COMPOSITE_COMMON,
            SKY_COMPOSITE_CLOUD,
            sky,
            constants,
            camerasResource,
            multisampled
                ? SKY_COMPOSITE_DEPTH_MODULES.multisampled
                : SKY_COMPOSITE_DEPTH_MODULES.single,
        ],
    });
}

/** A cor da cena e a luz que chega lidas e escritas no mesmo despacho (a composição por blocos; T074). */
const SKY_COMPOSITE_RW = {
    color: wgslResource({
        name: 'sky_composite_color',
        binding: { storageTexture: { format: 'rgba16float', access: 'read_write' } },
        frequency: 'stage',
        provider: 'private',
    }),
    light: wgslResource({
        name: 'sky_composite_light',
        binding: { storageTexture: { format: 'rgba16float', access: 'read_write' } },
        frequency: 'stage',
        provider: 'private',
    }),
} as const;

/** O pixel da composição por blocos (`sky_composite_tile`): só a cor, ou a cor e a luz que chega. */
const SKY_COMPOSITE_TILE = {
    plain: wgslModule({
        name: 'sky_composite_tile',
        requires: [SKY_COMPOSITE_COMMON, sky, constants],
        source: `/** A cor do pixel composta: o produto pela transmitância e a soma da luz, cada um acima da precisão. */
fn sky_composite_tile(px: vec2u, size: vec2i, cloud: vec4f, color: vec3f) -> vec3f {
    var c = color;
    if (cloud.a <= 1.0 - SKY_COMPOSITE_EPS) { c *= cloud.a; }
    let white = max(max(sky_sun_illuminance().r, sky_sun_illuminance().g), sky_sun_illuminance().b) / PI;
    if (any(abs(cloud.rgb) >= vec3f(SKY_COMPOSITE_EPS * white))) { c += cloud.rgb; }
    return c;
}`,
    }),
    light: wgslModule({
        name: 'sky_composite_tile_light',
        requires: [SKY_COMPOSITE_COMMON, SKY_COMPOSITE_RW.light],
        source: `/**
 * A cor do pixel composta e a luz que chega levada à das nuvens passa-baixa (luz·Tc' + Y(Sc'), ver
 * sky_composite.wgsl): o produto quando a transmitância do pixel ou a passa-baixa passa da precisão; a soma sempre.
 */
fn sky_composite_tile(px: vec2u, size: vec2i, cloud: vec4f, color: vec3f) -> vec3f {
    let low = sky_composite_cloud_low(vec2i(px), size);
    var c = color;
    var l = textureLoad(sky_composite_light, px);
    if (min(cloud.a, low.a) <= 1.0 - SKY_COMPOSITE_EPS) {
        c *= cloud.a;
        l = vec4f(l.rg * low.a, 0.0, l.a);
    }
    // O brilho como o do fundo na luz que chega (o Y do YCoCg).
    let y = clamp(dot(low.rgb, vec3f(0.25, 0.5, 0.25)), 0.0, 60000.0);
    textureStore(sky_composite_light, px, vec4f(l.rg + y, l.b, l.a));
    return c + cloud.rgb;
}`,
    }),
} as const;

/** A composição por compute sobre a lista dos blocos com nuvem (com ou sem a luz que chega). */
const SKY_COMPOSITE_TILES = [false, true].map((light) =>
    wgslModule({
        name: `sky_composite_tiles${light ? '_light' : ''}`,
        source: skyCompositeTilesSource,
        requires: [
            SKY_COMPOSITE_COMMON,
            CLOUD_TILE.module,
            cloudTiles.list,
            cloudTiles.argsRead,
            SKY_COMPOSITE_RW.color,
            light ? SKY_COMPOSITE_TILE.light : SKY_COMPOSITE_TILE.plain,
        ],
    }),
);

/**
 * Módulos da composição das nuvens: o passe de desenho (pelas amostras da profundidade) e a profundidade da cena; o
 * compute por blocos (com ou sem a luz que chega), a cor e a luz lidas e escritas e a lista dos blocos (privados).
 */
export const skyComposite = {
    module: skyCompositeModule,
    depth: SKY_COMPOSITE_DEPTH,
    tiles: (light: boolean): WgslModule => SKY_COMPOSITE_TILES[light ? 1 : 0]!,
    color: SKY_COMPOSITE_RW.color,
    light: SKY_COMPOSITE_RW.light,
    list: cloudTiles.list,
    args: cloudTiles.argsRead,
} as const;

// Máscara reativa do disco do sol (spec 041): onde o disco está ou estava no quadro anterior, no fundo.

/** A profundidade da cena (sem MSAA: a máscara só existe sem ele), privada do estágio. */
const skyReactiveDepth = wgslResource({
    name: 'sky_reactive_depth_tex',
    binding: { texture: { sample: 'depth' } },
    frequency: 'stage',
    provider: 'private',
});

/**
 * O que as nuvens fazem no pixel do disco do sol (spec 041): a luz delas (rgb) e a transmitância (a) da nuvem aumentada
 * da `CloudLayer`; sem camada, nada na frente (`(0, 0, 0, 1)`).
 */
const SKY_DISK_COVER = {
    clouds: wgslModule({
        name: 'sky_disk_cover_clouds',
        requires: [cloudResources.view],
        source: 'fn sky_disk_cover(px: vec2u) -> vec4f {\n    return textureLoad(cloud_view_tex, px, 0);\n}',
    }),
    clear: wgslModule({
        name: 'sky_disk_cover_clear',
        source: 'fn sky_disk_cover(px: vec2u) -> vec4f {\n    return vec4f(0.0, 0.0, 0.0, 1.0);\n}',
    }),
} as const;

/** O lado do bloco da marcação da máscara reativa por compute (pixels; spec 041, T074). */
export const SKY_REACTIVE_TILE = sharedConstant('SKY_REACTIVE_TILE', 8, 'u32');

/**
 * As palavras da marcação por compute (`Sky.diskWork`): os grupos do despacho indireto, a origem do retângulo dos discos e
 * os discos — escritas pelo passe do retângulo, lidas (e o despacho) pelo da marcação.
 */
const skyReactiveWork = {
    write: wgslResource({
        name: 'sky_reactive_work',
        binding: { storage: 'read_write' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    read: wgslResource({
        name: 'sky_reactive_work_read',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
} as const;

/** A máscara reativa lida e escrita no mesmo despacho (`FrameTargets.reactive` com storage de leitura e escrita). */
const skyReactiveMask = wgslResource({
    name: 'sky_reactive_mask',
    binding: { storageTexture: { format: 'r8unorm', access: 'read_write' } },
    frequency: 'stage',
    provider: 'private',
});

/** As funções da máscara reativa do disco (com ou sem as nuvens na frente do disco). */
const skyReactiveCommon = [false, true].map((clouds) =>
    wgslModule({
        name: clouds ? 'sky_reactive_clouds' : 'sky_reactive',
        source: skyReactiveSource,
        requires: [
            activeCameraResource,
            viewSpace,
            color,
            sky,
            skySun,
            skySunTrack.previous,
            camerasResource,
            skyReactiveDepth,
            clouds ? SKY_DISK_COVER.clouds : SKY_DISK_COVER.clear,
        ],
    }),
);
const skyReactiveVariants = [false, true].map((clouds) => {
    const common = skyReactiveCommon[clouds ? 1 : 0]!;
    const suffix = clouds ? '_clouds' : '';
    return {
        draw: wgslModule({
            name: `sky_reactive_draw${suffix}`,
            source: skyReactiveDrawSource,
            requires: [common],
        }),
        rect: wgslModule({
            name: `sky_reactive_rect${suffix}`,
            source: skyReactiveRectSource,
            requires: [common, SKY_REACTIVE_TILE.module, skyReactiveWork.write],
        }),
        tiles: wgslModule({
            name: `sky_reactive_tiles${suffix}`,
            source: skyReactiveTilesSource,
            requires: [common, SKY_REACTIVE_TILE.module, skyReactiveWork.read, skyReactiveMask],
        }),
    };
});

/**
 * Módulos da máscara reativa do disco (com ou sem as nuvens na frente do disco): o passe de desenho (`draw`), e o
 * caminho por compute — o retângulo dos discos (`rect`) e a marcação por blocos pelo despacho indireto (`tiles`) —, e
 * os recursos privados (a profundidade da cena, a máscara lida e escrita, as palavras do despacho).
 */
export const skyReactive = {
    module: (clouds: boolean): { draw: WgslModule; rect: WgslModule; tiles: WgslModule } =>
        skyReactiveVariants[clouds ? 1 : 0]!,
    depth: skyReactiveDepth,
    mask: skyReactiveMask,
    work: skyReactiveWork,
} as const;

/** A unidade do alvo da radiância acima do teto da cor (`FrameTargets.overflow`, spec 041). */
export const OVERFLOW_UNIT_CONSTANT = sharedConstant('OVERFLOW_UNIT', OVERFLOW_UNIT, 'f32');

// O disco do sol acima do teto da cor (spec 041): o excesso para o espalhamento da lente.

const skyOverflowDepthResource = (multisampled: boolean): WgslResource =>
    wgslResource({
        name: 'sky_overflow_depth_tex',
        binding: { texture: { sample: 'depth', ...(multisampled ? { multisampled: true } : {}) } },
        frequency: 'stage',
        provider: 'private',
    });

const SKY_OVERFLOW_DEPTH = {
    single: skyOverflowDepthResource(false),
    multisampled: skyOverflowDepthResource(true),
} as const;

const skyOverflowDepthModule = (multisampled: boolean): WgslModule =>
    wgslModule({
        name: multisampled ? 'sky_overflow_depth_ms' : 'sky_overflow_depth',
        requires: [multisampled ? SKY_OVERFLOW_DEPTH.multisampled : SKY_OVERFLOW_DEPTH.single],
        source: `fn sky_overflow_depth(px: vec2i) -> f32 {
    return textureLoad(sky_overflow_depth_tex, px, 0);
}

fn sky_overflow_depth_size() -> vec2u {
    return textureDimensions(sky_overflow_depth_tex);
}`,
    });

/** Módulos do excesso do disco do sol: o shader (pelas amostras da profundidade e com ou sem nuvens) e a profundidade. */
const skyOverflowCommon = [false, true].map((multisampled) =>
    wgslModule({
        name: multisampled ? 'sky_overflow_common_ms' : 'sky_overflow_common',
        source: skyOverflowCommonSource,
        requires: [
            skySun,
            activeCameraResource,
            viewSpace,
            constants,
            sky,
            camerasResource,
            skyOverflowDepthModule(multisampled),
        ],
    }),
);

const skyOverflowModules = [false, true].map((multisampled) =>
    wgslModule({
        name: `sky_overflow${multisampled ? '_ms' : ''}`,
        source: skyOverflowSource,
        requires: [
            skySun,
            activeCameraResource,
            skyOverflowCommon[multisampled ? 1 : 0]!,
            sceneFogReady,
            SCENE_FOG_BACKGROUND.module,
            OVERFLOW_UNIT_CONSTANT.module,
            skySunVisibility.current,
        ],
    }),
);

const skyOverflowVisibilityModules = [false, true].flatMap((multisampled) =>
    [false, true].map((clouds) =>
        wgslModule({
            name: `sky_overflow_visibility${multisampled ? '_ms' : ''}${clouds ? '_clouds' : ''}`,
            source: skyOverflowVisibilitySource,
            requires: [
                skyOverflowCommon[multisampled ? 1 : 0]!,
                clouds ? SKY_DISK_COVER.clouds : SKY_DISK_COVER.clear,
                skySunVisibility.previous,
                skySunVisibility.out,
            ],
        }),
    ),
);
export const skyOverflow = {
    module: (multisampled: boolean): WgslModule => skyOverflowModules[multisampled ? 1 : 0]!,
    /** A fração visível do disco (compute, um grupo), com ou sem as nuvens na frente dele. */
    visibility: (multisampled: boolean, clouds: boolean): WgslModule =>
        skyOverflowVisibilityModules[(multisampled ? 2 : 0) + (clouds ? 1 : 0)]!,
    depth: SKY_OVERFLOW_DEPTH,
} as const;

// O espalhamento da lente (spec 041): a pirâmide do `Bloom`.

/** O nível de baixo já somado (a subida) ou o último da subida (o passe principal). */
const bloomLower = wgslResource({
    name: 'bloom_lo_tex',
    binding: { texture: { sample: 'f32' } },
    frequency: 'draw',
    provider: 'private',
});

/** O excesso acima do teto da cor (radiância absoluta), quando a cena o tem; sem ele, nada. */
const bloomOverflowRead = wgslModule({
    name: 'bloom_overflow_read',
    requires: [effectResources.overflow, effectResources.sampler, OVERFLOW_UNIT_CONSTANT.module],
    source: `fn bloom_overflow(uv: vec2f) -> vec3f {
    return textureSampleLevel(post_overflow_tex, src_smp, uv, 0.0).rgb * OVERFLOW_UNIT;
}`,
});
const bloomOverflowNone = wgslModule({
    name: 'bloom_overflow_none',
    source: 'fn bloom_overflow(uv: vec2f) -> vec3f {\n    return vec3f(0.0);\n}',
});

const bloomVariants = [false, true].map((overflow) =>
    wgslModule({
        name: overflow ? 'bloom_overflow' : 'bloom',
        source: bloomSource,
        requires: [effectsBase, bloomLower, overflow ? bloomOverflowRead : bloomOverflowNone],
    }),
);

/** Módulos do `Bloom`: o shader (com ou sem o excesso da radiância) e o nível de baixo lido pela subida. */
export const bloomModules = {
    module: (overflow: boolean): WgslModule => bloomVariants[overflow ? 1 : 0]!,
    lower: bloomLower,
} as const;
