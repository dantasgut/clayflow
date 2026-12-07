import { poolArenaReader, poolArenaWriter } from '../../scene/shaders/poolArena';
import { wgslResource } from '../../scene/shaders/WgslResource';
import { Camera } from './Camera';
import { Light } from './Light';
import { RenderableSchema, RenderInstanceSchema } from './Renderable';
import { ShadowMap } from './ShadowMap';
import { Transform } from './Transform';
import { Time } from '../../scene/time/Time';

// Recursos de cena compartilhados (spec 031, R1): cada um declarado uma vez e requerido pelos módulos que o usam. O
// fornecedor é o pool da C2 com a chave do schema.

/** Intenções de transformação (pool `Transform`), leitura. */
export const transformsResource = wgslResource({
    name: 'transforms',
    binding: { storage: 'read' },
    type: { schema: Transform.schema, array: true },
    frequency: 'stage',
    provider: { pool: Transform.schema.name },
});

/** Matrizes de mundo (pool `WorldTransform`, arena da GPU), leitura e escrita — o estágio de transformação. */
export const worldsWriteResource = poolArenaWriter({
    name: 'worlds',
    pool: Transform.worldSchema.name,
    schema: Transform.worldSchema,
});

/** Matrizes de mundo (pool `WorldTransform`, arena da GPU), leitura. */
export const worldsResource = poolArenaReader({
    name: 'worlds',
    pool: Transform.worldSchema.name,
    schema: Transform.worldSchema,
    arena: 'gpu',
});

/**
 * Inversas das matrizes de mundo (pool `WorldInverse`, spec 037, sob demanda; arena da GPU), leitura e escrita — o
 * estágio de transformação.
 */
export const worldInversesWriteResource = poolArenaWriter({
    name: 'world_inverses',
    pool: Transform.worldInverseSchema.name,
    schema: Transform.worldInverseSchema,
});

/**
 * Inversas das matrizes de mundo (pool `WorldInverse`, arena da GPU), leitura. Quem lê pede o pool
 * (`ensurePoolAllocated`) numa transição; o estágio de transformação passa a escrevê-lo.
 */
export const worldInversesResource = poolArenaReader({
    name: 'world_inverses',
    pool: Transform.worldInverseSchema.name,
    schema: Transform.worldInverseSchema,
    arena: 'gpu',
});

/** Parâmetros das câmeras (pool `Camera`), leitura. */
export const cameraParamsResource = wgslResource({
    name: 'camera_params',
    binding: { storage: 'read' },
    type: { schema: Camera.schema, array: true },
    frequency: 'stage',
    provider: { pool: Camera.schema.name },
});

/**
 * Matrizes de mundo do fim do quadro anterior (a série do pool `WorldTransform`, spec 043: a região `WorldTransform@1`
 * da arena da GPU), leitura — os vetores de movimento do desenho e quem lê as matrizes antes de a composição gravar.
 */
export const previousWorldsResource = poolArenaReader({
    name: 'previous_worlds',
    pool: `${Transform.worldSchema.name}@1`,
    schema: Transform.worldSchema,
    arena: 'gpu',
});

/** Matrizes das câmeras (pool `CameraMatrices`, arena da GPU), leitura e escrita — o estágio de câmera. */
export const cameraMatricesWriteResource = poolArenaWriter({
    name: 'camera_matrices',
    pool: Camera.matricesSchema.name,
    schema: Camera.matricesSchema,
});

/** As matrizes das câmeras no referencial absoluto (pool `CameraAbsolute`, arena da GPU; spec 044), escrita. */
export const cameraAbsoluteWriteResource = poolArenaWriter({
    name: 'camera_absolute',
    pool: Camera.absoluteSchema.name,
    schema: Camera.absoluteSchema,
});

/** O referencial do quadro (pool `FrameReference`, arena da GPU; spec 044), leitura: `frame_reference[0]`. */
export const frameReferenceResource = poolArenaReader({
    name: 'frame_reference',
    pool: Camera.frameReferenceSchema.name,
    schema: Camera.frameReferenceSchema,
    arena: 'gpu',
});

/** O referencial do quadro, escrita (o estágio da câmera). */
export const frameReferenceWriteResource = poolArenaWriter({
    name: 'frame_reference',
    pool: Camera.frameReferenceSchema.name,
    schema: Camera.frameReferenceSchema,
});

/** Matrizes das câmeras (pool `CameraMatrices`, arena da GPU), leitura no desenho. */
export const camerasResource = poolArenaReader({
    name: 'cameras',
    pool: Camera.matricesSchema.name,
    schema: Camera.matricesSchema,
    arena: 'gpu',
});

/**
 * A câmera ativa da cena (uniform `CameraView`, resolver `Camera.view`): `cameras[active_camera.slot]` são as matrizes
 * dela. O único lugar de onde um shader tira a câmera ativa (spec 042); o estágio da câmera o escreve por evento.
 */
export const activeCameraResource = wgslResource({
    name: 'active_camera',
    binding: { uniform: true },
    type: { schema: Camera.viewSchema },
    frequency: 'frame',
    provider: { consumer: 'Camera.view' },
});

/**
 * O relógio da cena (uniform `Time`, resolver `Time`): o quadro (`time.frame`), o tempo simulado
 * (`time.simulated`), a duração do quadro e os passos da física. O relógio único dos shaders (spec 042).
 */
export const timeResource = wgslResource({
    name: 'time',
    binding: { uniform: true },
    type: { schema: Time.schema },
    frequency: 'frame',
    provider: { consumer: Time.schema.name },
});

/**
 * As luzes do quadro (pool `LightFrame`, arena da GPU), leitura: a posição já no referencial da câmera (spec 044),
 * escrita pelo estado das luzes. É o que quem ilumina lê.
 */
export const lightsResource = poolArenaReader({
    name: 'lights',
    pool: Light.frameSchema.name,
    schema: Light.frameSchema,
    arena: 'gpu',
});

/** As luzes do quadro, escrita (só o estado das luzes). */
export const lightsWriteResource = poolArenaWriter({
    name: 'lights',
    pool: Light.frameSchema.name,
    schema: Light.frameSchema,
});

/** O dado das luzes da aplicação (pool `Light`, arena da CPU; no WGSL `LightSource`), leitura: só o estado das luzes. */
export const lightSourcesResource = poolArenaReader({
    name: 'light_sources',
    pool: Light.schema.name,
    schema: Light.schema,
});

/** Referencial do mapa de sombra virtual no quadro (pool `ShadowMatrix`, a fatia do quadro), leitura. */
export const shadowMatricesResource = wgslResource({
    name: 'shadow_matrices',
    binding: { storage: 'read' },
    type: { schema: ShadowMap.matrixSchema, array: true },
    frequency: 'frame',
    provider: { pool: ShadowMap.matrixSchema.name },
});

/** Mapas de sombra (pool `ShadowMap`), leitura. */
export const shadowMapsResource = poolArenaReader({
    name: 'shadow_maps',
    pool: ShadowMap.schema.name,
    schema: ShadowMap.schema,
});

/** Registros de desenho por entidade (pool `Renderable`, mantido pela C2), leitura. */
export const renderablesResource = poolArenaReader({
    name: 'renderables',
    pool: RenderableSchema.name,
    schema: RenderableSchema,
});

/** Lista de instâncias dos grupos de desenho (pool `RenderInstance`), leitura. */
export const instancesResource = poolArenaReader({
    name: 'instances',
    pool: RenderInstanceSchema.name,
    schema: RenderInstanceSchema,
});

/**
 * O atlas único dos mapas de sombra virtuais da cena (resolver `LightViewAtlas.atlas`, registrado pelos elementos; spec
 * 013): as tabelas de páginas das vistas (uma faixa por vista, a partir de `ShadowMatrix.tableBase`) e as páginas
 * físicas depois (as profundidades em bits de `f32`, a partir de `ShadowMatrix.pagesBase`). Uma ligação só, qualquer que
 * seja o número de luzes com sombra. Lido pelas contribuições de sombra (`light_visibility`, `light_thickness`).
 */
export const lightViewAtlasResource = wgslResource({
    name: 'light_view_atlas',
    binding: { storage: 'read' },
    type: { wgsl: 'u32', array: true },
    frequency: 'frame',
    provider: { consumer: 'LightViewAtlas.atlas' },
});

/**
 * Os pedidos de páginas do atlas das sombras (resolver `LightViewAtlas.requests`: a fatia de agora da série, spec 037),
 * escrita atômica: uma faixa por vista a partir de `ShadowMatrix.requestBase`, duas palavras por página virtual. Quem
 * vai ler a sombra de um ponto pede as páginas dele (`shadow_virtual_request`; spec 042, T086).
 */
export const shadowRequestsResource = wgslResource({
    name: 'shadow_requests',
    binding: { storage: 'read_write' },
    type: { wgsl: 'atomic<u32>', array: true },
    frequency: 'frame',
    provider: { consumer: 'LightViewAtlas.requests' },
});
