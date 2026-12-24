import { FieldType } from '../../../scene/descriptors/FieldType';
import { stepClock } from '../../gpu/shaders/stepClock';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { poolArenaReader } from '../../../scene/shaders/poolArena';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResourceType } from '../../../scene/shaders/WgslResource';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { linalg, noise, xformAffine, positionBlock } from '../../gpu/shaders/math';
import surfaceColliderLevelsSource from '../../gpu/wgsl/kernels/surface_collider_levels.wgsl?raw';
import surfaceColliderBuildSource from '../../gpu/wgsl/kernels/surface_collider_build.wgsl?raw';
import surfaceColliderCommonSource from '../../gpu/wgsl/kernels/surface_collider_common.wgsl?raw';
import surfaceColliderPointsSource from '../../gpu/wgsl/kernels/surface_collider_points.wgsl?raw';
import surfaceColliderMeshSignSource from '../../gpu/wgsl/kernels/surface_collider_mesh_sign.wgsl?raw';
import surfaceColliderMeshPointsSource from '../../gpu/wgsl/kernels/surface_collider_mesh_points.wgsl?raw';
import surfaceMeshBuildSource from '../../gpu/wgsl/kernels/surface_mesh_build.wgsl?raw';
import surfaceColliderMeshGatherSource from '../../gpu/wgsl/kernels/surface_collider_mesh_gather.wgsl?raw';
import surfaceMeshBoxesSource from '../../gpu/wgsl/kernels/surface_mesh_boxes.wgsl?raw';
import { lbvhResources, rayCommon, rayReduce } from '../../gpu/shaders/lbvh';
import { collisionTreeResources } from './collision';
import { MeshCollider } from '../colliders/MeshCollider';
import { MeshVertexSchema } from '../../geometry/MeshVertexSchema';
import { surfaceAt, surfaceResources } from '../../geometry/shaders';
import { SurfaceParamsSchema } from '../../geometry/SurfaceSchemas';
import { transformsResource } from '../../scene/resources';
import { transformLocal } from '../../scene/flows/shaders';
import { Transform } from '../../scene/Transform';

/**
 * Parâmetros de uma passada da construção de um colisor de superfície (spec 010; uma região por passada, offset
 * dinâmico): amostragem, as cópias que o colisor comporta e se a superfície é animada (as cópias do quadro e os tempos
 * delas saem do relógio da cena, `surface_collider_common.wgsl`), grade e modo, faixa do campo, o slot do `Transform` (o TRS calculado
 * na GPU, ou a matriz do pool de mundo com função ou hierarquia) e, no jump flooding, o passo e a metade lida.
 */
export const SurfaceBakeParamsSchema = new StructSchema(
    'SurfaceBakeParams',
    {
        nu: FieldType.u32,
        nv: FieldType.u32,
        samples: FieldType.u32,
        tris: FieldType.u32,
        copies: FieldType.u32,
        mode: FieldType.u32,
        nx: FieldType.u32,
        ny: FieldType.u32,
        nz: FieldType.u32,
        cells: FieldType.u32,
        band: FieldType.u32,
        field_first: FieldType.u32,
        copy_stride: FieldType.u32,
        transform_slot: FieldType.u32,
        use_world_pool: FieldType.u32,
        pass_step: FieldType.u32,
        parity: FieldType.u32,
        margin: FieldType.f32,
        /** A superfície muda no tempo (animada, com espaço na cena, ou movida por função ou hierarquia). */
        animated: FieldType.u32,
        /** O colisor de malha com o contato pelos triângulos (spec 046, T072): a faixa deles no fim do campo. */
        contact: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

const bakeBuffer = (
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
 * Recursos da construção de um colisor de superfície (spec 031): privados do `SurfaceColliderFlow`; o uniforme de cada
 * passada (`bake`, uma região por passada) muda entre despachos (`draw`).
 */
export const surfaceBakeResources = Object.freeze({
    bake: wgslResource({
        name: 'bake',
        binding: { uniform: true },
        type: { schema: SurfaceBakeParamsSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    points: bakeBuffer('bake_points', 'read_write', { wgsl: 'vec4f', array: true }),
    bounds: bakeBuffer('bake_bounds', 'read_write', { wgsl: 'atomic<u32>', array: true }),
    cells: bakeBuffer('bake_cells', 'read_write', { wgsl: 'atomic<u32>', array: true }),
    ids: bakeBuffer('bake_ids', 'read_write', { wgsl: 'atomic<u32>', array: true }),
    field: bakeBuffer('bake_field', 'read_write', { wgsl: 'f32', array: true }),
    // As matrizes de mundo do fim do quadro anterior pela arena da GPU (T060i; a série, spec 043): o campo é assado
    // antes de a composição gravar as deste quadro.
    worlds: poolArenaReader({
        name: 'bake_worlds',
        pool: `${Transform.worldSchema.name}@1`,
        schema: Transform.worldSchema,
        arena: 'gpu',
    }),
});
const B = surfaceBakeResources;

/** Codificação em ordem total, tempos das cópias, triângulos da amostragem, ponto mais próximo de um triângulo. */
export const surfaceColliderCommon = wgslModule({
    name: 'surface_collider_common',
    source: surfaceColliderCommonSource,
    requires: [NONE.module, stepClock, B.bake],
    structs: [SurfaceBakeParamsSchema],
});

/** Passada 1 da construção: a superfície amostrada por `surface_at` no tempo de cada cópia, com a caixa. */
export const surfaceColliderPoints = wgslModule({
    name: 'surface_collider_points',
    source: surfaceColliderPointsSource,
    // `noise` e `linalg` ficam à mão das funções do usuário (como no `surface_eval`).
    requires: [
        noise,
        linalg,
        surfaceAt,
        surfaceColliderCommon,
        WORKGROUP_SIZE.module,
        surfaceResources.params,
        B.points,
        B.bounds,
    ],
    structs: [SurfaceBakeParamsSchema, SurfaceParamsSchema],
});

/** Os vértices dos triângulos de um colisor de malha (P2), ligados por colisor. */
export const meshColliderVertices = bakeBuffer('mesh_vertices', 'read', {
    schema: MeshCollider.vertexSchema,
    array: true,
});

/** A geometria de grafo (a fonte do colisor de malha, spec 049): os vértices, os índices e o registro indireto dela. */
export const meshSourceResources = Object.freeze({
    vertices: bakeBuffer('mesh_src_vertices', 'read', { schema: MeshVertexSchema, array: true }),
    indices: bakeBuffer('mesh_src_indices', 'read', { wgsl: 'u32', array: true }),
    indirect: bakeBuffer('mesh_src_indirect', 'read', { wgsl: 'u32', array: true }),
    out: bakeBuffer('mesh_vertices_out', 'read_write', {
        schema: MeshCollider.vertexSchema,
        array: true,
    }),
});

/**
 * Passada 0 da construção de um colisor de malha com fonte numa geometria de grafo (spec 049): os triângulos dela, na
 * contagem viva da GPU, como os vértices do colisor.
 */
export const surfaceColliderMeshGather = wgslModule({
    name: 'surface_collider_mesh_gather',
    source: surfaceColliderMeshGatherSource,
    requires: [
        surfaceColliderCommon,
        WORKGROUP_SIZE.module,
        meshSourceResources.vertices,
        meshSourceResources.indices,
        meshSourceResources.indirect,
        meshSourceResources.out,
    ],
    structs: [SurfaceBakeParamsSchema, MeshVertexSchema, MeshCollider.vertexSchema],
});

/** Passada 1 da construção de um colisor de malha (P2): os vértices dos triângulos como amostras, com a caixa. */
export const surfaceColliderMeshPoints = wgslModule({
    name: 'surface_collider_mesh_points',
    source: surfaceColliderMeshPointsSource,
    requires: [
        surfaceColliderCommon,
        WORKGROUP_SIZE.module,
        meshColliderVertices,
        B.points,
        B.bounds,
    ],
    structs: [SurfaceBakeParamsSchema, MeshCollider.vertexSchema],
});

/** Demais passadas: rascunho, cabeçalho, altura ou distância (semeadura, jump flooding, sinal). */
export const surfaceColliderBuild = wgslModule({
    name: 'surface_collider_build',
    source: surfaceColliderBuildSource,
    requires: [
        positionBlock,
        linalg,
        xformAffine,
        transformLocal,
        surfaceColliderCommon,
        WORKGROUP_SIZE.module,
        B.points,
        B.bounds,
        B.cells,
        B.ids,
        B.field,
        B.worlds,
        transformsResource,
    ],
    structs: [SurfaceBakeParamsSchema, Transform.schema, Transform.worldSchema],
});

/**
 * A construção de um colisor de malha (P2): as passadas comuns (`surfaceColliderBuild`) mais o sinal da distância pela
 * paridade das faces cruzadas (`scb_mesh_clear`, `scb_mesh_parity`, `scb_mesh_finish`).
 */
export const surfaceColliderMeshBuild = wgslModule({
    name: 'surface_collider_mesh_sign',
    source: surfaceColliderMeshSignSource,
    requires: [surfaceColliderBuild],
});

/**
 * A faixa dos triângulos de um colisor de malha com o contato pelos triângulos (spec 046, T072): os vértices, os nós da
 * árvore (montada pela peça `PairTree`), as normais vizinhas de cada aresta e o cabeçalho, no fim do campo.
 */
export const surfaceMeshBuild = wgslModule({
    name: 'surface_mesh_build',
    source: surfaceMeshBuildSource,
    requires: [
        surfaceColliderCommon,
        WORKGROUP_SIZE.module,
        B.field,
        meshColliderVertices,
        rayCommon,
        collisionTreeResources.nodes,
    ],
    structs: [SurfaceBakeParamsSchema, MeshCollider.vertexSchema],
});

/** As caixas dos triângulos para o construtor da árvore e a caixa do conjunto. */
export const surfaceMeshBoxes = wgslModule({
    name: 'surface_mesh_boxes',
    source: surfaceMeshBoxesSource,
    requires: [
        WORKGROUP_SIZE.module,
        meshColliderVertices,
        rayCommon,
        rayReduce,
        lbvhResources.build,
        lbvhResources.aabbs,
    ],
    structs: [MeshCollider.vertexSchema],
});

/** Parâmetros da cópia dos níveis de altura (spec 050): o início do campo, as amostras, os níveis, o dono e a folga. */
export const SurfaceLevelsCopyParamsSchema = new StructSchema(
    'SurfaceLevelsCopyParams',
    {
        first: FieldType.u32,
        samples: FieldType.u32,
        levels: FieldType.u32,
        world_slot: FieldType.u32,
        margin: FieldType.f32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
        _pad2: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/** Recursos da cópia dos níveis de altura para o campo do colisor (spec 050). */
export const surfaceLevelsResources = Object.freeze({
    params: wgslResource({
        name: 'levels_copy',
        binding: { uniform: true },
        type: { schema: SurfaceLevelsCopyParamsSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    levels: bakeBuffer('levels_in', 'read', { wgsl: 'f32', array: true }),
});

/** O colisor de níveis de altura (spec 050): os níveis gravados pelo grafo, levados ao campo, e o cabeçalho. */
export const surfaceColliderLevels = wgslModule({
    name: 'surface_collider_levels',
    source: surfaceColliderLevelsSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        xformAffine,
        positionBlock,
        surfaceLevelsResources.params,
        surfaceLevelsResources.levels,
        B.field,
        B.worlds,
    ],
    structs: [SurfaceLevelsCopyParamsSchema],
});
