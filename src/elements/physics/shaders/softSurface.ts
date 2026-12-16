import { NONE } from '../../../scene/shaders/engineConstants';
import { positionBlock } from '../../gpu/shaders/math';
import { worldsResource } from '../../scene/resources';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResourceType } from '../../../scene/shaders/WgslResource';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import softFaceNormalsSource from '../../gpu/wgsl/kernels/soft_face_normals.wgsl?raw';
import softVertexWriteSource from '../../gpu/wgsl/kernels/soft_vertex_write.wgsl?raw';
import softParticleSource from '../../gpu/wgsl/kernels/soft_particle.wgsl?raw';
import { MeshVertexSchema } from '../../geometry/MeshVertexSchema';
import { SoftSurfaceParamsSchema } from '../schemas/softSurface';

// Kernels da superfície de corpo mole (spec 008): normais de face e escrita dos vértices.

const buffer = (
    name: string,
    access: 'read' | 'read_write',
    type: WgslResourceType,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: 'private',
    });

/**
 * Recursos da superfície de corpo mole (spec 031), ligados pelo estágio por corpo: os parâmetros (uma região por
 * corpo, offset dinâmico), os índices e a adjacência da geometria, as normais de face (escritas por um kernel, lidas
 * pelo outro) e o vertex buffer da geometria. O pool de partículas vem pelo fornecedor de pool (`softSurfaceShadersFor`).
 */
export const softSurfaceResources = Object.freeze({
    surface: wgslResource({
        name: 'surface',
        binding: { uniform: true },
        type: { schema: SoftSurfaceParamsSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    indices: buffer('indices', 'read', { wgsl: 'u32', array: true }),
    adjacency: buffer('adjacency', 'read', { wgsl: 'u32', array: true }),
    faceNormalsWrite: buffer('face_normals', 'read_write', { wgsl: 'vec4f', array: true }),
    faceNormalsRead: buffer('face_normals', 'read', { wgsl: 'vec4f', array: true }),
    vertices: buffer('vertices', 'read_write', { schema: MeshVertexSchema, array: true }),
});

const R = softSurfaceResources;

/** Os kernels da superfície de um pool de partículas: as normais de face e a escrita dos vértices. */
export interface SoftSurfaceShaders {
    readonly normals: WgslModule;
    readonly vertices: WgslModule;
}

const shaders = new Map<string, SoftSurfaceShaders>();

/**
 * Os kernels da superfície dos corpos do pool `poolKey` (C27): o pool de partículas, lido em `vec4f`, pelo fornecedor de
 * pool — a C2 religa o grupo quando o pool cresce (um corpo que entra com a cena andando), e o grafo do quadro sabe
 * que o estágio lê o pool depois do solver.
 */
export function softSurfaceShadersFor(poolKey: string): SoftSurfaceShaders {
    let s = shaders.get(poolKey);
    if (s !== undefined) return s;
    const particles = wgslResource({
        name: 'particles',
        binding: { storage: 'read' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: { pool: poolKey },
    });
    // A partícula no espaço do objeto da entidade (spec 044): comum às normais de face e à escrita dos vértices.
    const softParticle = wgslModule({
        name: `soft_particle_${poolKey}`,
        source: softParticleSource,
        requires: [positionBlock, NONE.module, R.surface, particles, worldsResource],
    });
    s = {
        // Normal (ponderada pela área) de cada triângulo.
        normals: wgslModule({
            name: `soft_face_normals_${poolKey}`,
            source: softFaceNormalsSource,
            requires: [
                softParticle,
                WORKGROUP_SIZE.module,
                R.surface,
                particles,
                R.indices,
                R.faceNormalsWrite,
            ],
        }),
        // Posição e normal média de cada vértice no vertex buffer da geometria.
        vertices: wgslModule({
            name: `soft_vertex_write_${poolKey}`,
            source: softVertexWriteSource,
            requires: [
                softParticle,
                WORKGROUP_SIZE.module,
                R.surface,
                particles,
                R.adjacency,
                R.faceNormalsRead,
                R.vertices,
            ],
        }),
    };
    shaders.set(poolKey, s);
    return s;
}
