import { poolArenaReader, type ArenaReader } from '../../scene/shaders/poolArena';
import { wgslResource } from '../../scene/shaders/WgslResource';
import { InstanceWorldSchema } from '../geometry/GraphInstances';
import { InstancePieceSchema } from '../geometry/InstancedPiece';
import { SurfaceDiffSchema } from '../geometry/SurfaceSchemas';
import { VertexAttributesSchema } from '../geometry/VertexAttributesSchema';
import { DiffuseMaterialSchema } from './DiffuseMaterialSchema';
import { ForwardFrameParamsSchema, ParticleDrawParamsSchema } from './forwardSchemas';
import { PointSpriteMaterialSchema } from './PointSpriteMaterialSchema';
import { ParticleBillboardMaterialSchema } from './ParticleBillboardMaterialSchema';
import { ParticleMeshMaterialSchema } from './ParticleMeshMaterialSchema';
import { ParticleTrailMaterialSchema } from './ParticleTrailMaterialSchema';
import { StandardMaterialSchema } from './StandardMaterialSchema';
import { MeshVertexSchema } from '../geometry/MeshVertexSchema';
import { WireframeMaterialSchema } from './WireframeMaterialSchema';

// Recursos dos desenhos de material (spec 031): câmeras, mundo, registros e instâncias vêm de `scene/resources`; aqui,
// o que é de cada família — parâmetros do estágio (`stage`), o pool do material do shader (pela arena) e os vértices
// da geometria de cada pipeline de sprites e arame (`draw`).

/** Parâmetros do quadro do forward (câmera ativa, tamanho do alvo, função de projeção, tempo). */
export const forwardFrameResource = wgslResource({
    name: 'forward_frame',
    binding: { uniform: true },
    type: { schema: ForwardFrameParamsSchema },
    frequency: 'stage',
    provider: 'private',
});

/**
 * As instâncias desenhadas (spec 034, T060d): o registro `Renderable` de cada instância, na lista que o descarte pela GPU
 * monta (densa por grupo, na ordem da lista de instâncias); o desenho lê `draw_visible[instance_index]`. Sem o descarte,
 * a cópia da lista de instâncias nas mesmas posições.
 */
export const drawVisibleResource = wgslResource({
    name: 'draw_visible',
    binding: { storage: 'read' },
    type: { wgsl: 'u32', array: true },
    frequency: 'stage',
    provider: 'private',
});

/** Geometria diferencial das superfícies (spec 010; o estágio liga o pool ou um substituto). */
export const surfaceDiffReadResource = wgslResource({
    name: 'surface_diff',
    binding: { storage: 'read' },
    type: { schema: SurfaceDiffSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

/** Os atributos por vértice das geometrias de grafo (spec 049; o estágio liga o pool ou um substituto). */
export const vertexAttributesReadResource = wgslResource({
    name: 'vertex_attributes',
    binding: { storage: 'read' },
    type: { schema: VertexAttributesSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

// O pool do material lido pela arena de pools (T060i): `materials[i]` nos shaders; o pipeline com pool próprio no mesmo
// layout troca a região (`pools` no descritor).
const materials = (schema: typeof StandardMaterialSchema): ArenaReader =>
    poolArenaReader({ name: 'materials', pool: schema.name, schema });

/** Pool `StandardMaterial` (desenho forward). */
export const standardMaterialsResource = materials(StandardMaterialSchema);
/** Pool `PointSpriteMaterial` (sprites nos vértices e nas partículas). */
export const pointSpriteMaterialsResource = materials(PointSpriteMaterialSchema);
/** Pool `ParticleBillboardMaterial` (os cartões das partículas; spec 047, T037). */
export const particleBillboardMaterialsResource = materials(ParticleBillboardMaterialSchema);
/** Pool `ParticleMeshMaterial` (as malhas das partículas; spec 047, T040). */
export const particleMeshMaterialsResource = materials(ParticleMeshMaterialSchema);
/** Pool `ParticleTrailMaterial` (os rastros das partículas; spec 047, T041). */
export const particleTrailMaterialsResource = materials(ParticleTrailMaterialSchema);
/** Pool `DiffuseMaterial` (partículas secundárias de fluido). */
export const diffuseMaterialsResource = materials(DiffuseMaterialSchema);
/** Pool `WireframeMaterial` (arame). */
export const wireframeMaterialsResource = materials(WireframeMaterialSchema);

const vertices = (name: string): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: 'read' },
        type: { schema: MeshVertexSchema, array: true },
        frequency: 'draw',
        provider: 'private',
    });

/** Vértices da geometria de um pipeline de sprites (`array<MeshVertex>`), lidos como storage. */
export const pointVerticesResource = vertices('point_vertices');
/**
 * Vértices do fim do quadro anterior da geometria de um pipeline de sprites (spec 043: a fatia anterior da série dos
 * vértices que a GPU reescreve; nas outras, os mesmos `vertices`).
 */
export const pointPreviousVerticesResource = vertices('point_previous_vertices');
/** Vértices da geometria de um pipeline de arame. */
export const wireVerticesResource = vertices('wire_vertices');
/** Arestas da geometria de um pipeline de arame (índices aos pares). */
export const wireEdgesResource = wgslResource({
    name: 'wire_edges',
    binding: { storage: 'read' },
    type: { wgsl: 'u32', array: true },
    frequency: 'draw',
    provider: 'private',
});

/** Pool do corpo de partículas desenhado (`array<vec4f>`; um pipeline por pool). */
export const particlePoolResource = wgslResource({
    name: 'particles',
    binding: { storage: 'read' },
    type: { wgsl: 'vec4f', array: true },
    frequency: 'stage',
    provider: 'private',
});

/**
 * As partículas desenhadas do corpo (spec 034, T060d): o índice de cada uma no corpo, na lista que o descarte pela GPU
 * monta (compactação estável: a ordem do corpo); o sprite lê `particle_list[instance_index]`. Ligada por pipeline (um
 * por corpo).
 */
export const particleListResource = wgslResource({
    name: 'particle_list',
    binding: { storage: 'read' },
    type: { wgsl: 'u32', array: true },
    frequency: 'stage',
    provider: 'private',
});

/**
 * O histórico de posições das partículas do corpo (spec 047, T041): a fatia deste quadro da série, por partícula o
 * bloco e o relógio e depois os pontos. Ligado por pipeline (um por corpo e por fatia).
 */
export const particleTrailResource = wgslResource({
    name: 'particle_trail',
    binding: { storage: 'read' },
    type: { wgsl: 'vec4f', array: true },
    frequency: 'stage',
    provider: 'private',
});

/** Região do corpo desenhado (offset dinâmico). */
export const particleDrawResource = wgslResource({
    name: 'particle_draw',
    binding: { uniform: true },
    type: { schema: ParticleDrawParamsSchema },
    frequency: 'draw',
    provider: 'private',
});

/** As matrizes das cópias de um grafo de geometria (spec 049; privado do pipeline de cada peça instanciada). */
export const instanceWorldsReadResource = wgslResource({
    name: 'instance_worlds',
    binding: { storage: 'read' },
    type: { schema: InstanceWorldSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

/** O registro da peça instanciada: o `Renderable` dela e a base das matrizes dela (privado do pipeline). */
export const instancePieceResource = wgslResource({
    name: 'forward_instance_piece',
    binding: { uniform: true },
    type: { schema: InstancePieceSchema },
    frequency: 'stage',
    provider: 'private',
});
