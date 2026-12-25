import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { setType } from '../../../scene/graph/SetNode';
import { MeshVertexSchema } from '../../geometry/MeshVertexSchema';

// Elementos e tipos de porta dos nós de conjunto (spec 031, R10) e os parâmetros dos kernels deles (um uniform por
// instância de nó, escrito pela CPU em `update`, com os índices dos registros `SetCount` e os valores do nó).

/** Triângulo de uma malha de conjunto: três índices de vértice (12 B, `array<MeshTriangle>` sem offsets à mão). */
export const MeshTriangleSchema = new StructSchema('MeshTriangle', {
    a: FieldType.u32,
    b: FieldType.u32,
    c: FieldType.u32,
});

/** Ponto de um conjunto de pontos: posição e normal em `f32` escalares (24 B). */
export const SetPointSchema = new StructSchema('SetPoint', {
    px: FieldType.f32,
    py: FieldType.f32,
    pz: FieldType.f32,
    nx: FieldType.f32,
    ny: FieldType.f32,
    nz: FieldType.f32,
});

/** Elemento de um conjunto u32 (4 B — o layout de `array<u32>` das primitivas). */
export const SetU32Schema = new StructSchema('SetU32', { value: FieldType.u32 });

/** Porta de malha: vértices `MeshVertex` e triângulos `MeshTriangle`; atributos por ponto (vértice) e por face. */
export const MESH = setType(
    'mesh',
    { vertices: MeshVertexSchema, triangles: MeshTriangleSchema },
    { point: 'vertices', face: 'triangles' },
);

/** Porta de pontos: `SetPoint` (posição e normal); atributos por ponto. */
export const POINTS = setType('points', { points: SetPointSchema }, { point: 'points' });

/**
 * Registro de uma cópia (spec 049): a posição (no referencial do grafo), a peça, a rotação (quatérnio unitário x, y, z,
 * w), a escala por eixo e o ponto de origem.
 */
export const SetInstanceSchema = new StructSchema('SetInstance', {
    px: FieldType.f32,
    py: FieldType.f32,
    pz: FieldType.f32,
    piece: FieldType.u32,
    rx: FieldType.f32,
    ry: FieldType.f32,
    rz: FieldType.f32,
    rw: FieldType.f32,
    sx: FieldType.f32,
    sy: FieldType.f32,
    sz: FieldType.f32,
    source: FieldType.u32,
});

/** Porta de cópias: `SetInstance`; atributos por cópia. */
export const INSTANCES = setType(
    'instances',
    { instances: SetInstanceSchema },
    { instance: 'instances' },
);

/** Célula de um campo em grade (spec 050): um valor por célula; os outros são atributos com nome, por célula. */
export const SetCellSchema = new StructSchema('SetCell', { value: FieldType.f32 });

/**
 * A grade de um nível de um campo (spec 050): a largura e a altura em amostras, o lado da célula (m), o canto de menor
 * x e z (no referencial do dono do grafo), se o nível mudou na última gravação (`fresh`), a geração dos valores do
 * grafo com que foi gravado e o número do nível. A amostra (x, y) fica em origem + (x, y) · célula.
 */
export const CellGridSchema = new StructSchema('CellGrid', {
    width: FieldType.u32,
    height: FieldType.u32,
    cell: FieldType.f32,
    fresh: FieldType.u32,
    origin_x: FieldType.f32,
    origin_z: FieldType.f32,
    generation: FieldType.u32,
    level: FieldType.u32,
});

/** Porta de campo em grade: as células e as grades (um registro por nível); atributos por célula. */
export const CELLS = setType(
    'cells',
    { cells: SetCellSchema, grid: CellGridSchema },
    { cell: 'cells' },
);

/** Porta de conjunto u32 (entrada e saída das primitivas: soma de prefixos, ordenação, compactação, redução). */
export const U32S = setType('u32s', { values: SetU32Schema });

const uniform = { addressSpace: 'uniform' } as const;

/** Parâmetros de `set.grid`. */
export const GridParamsSchema = new StructSchema(
    'GridParams',
    { nu: FieldType.u32, nv: FieldType.u32, size_u: FieldType.f32, size_v: FieldType.f32 },
    uniform,
);

/** Parâmetros de `set.cells`: a grade do nível mais fino, os níveis, o centro dado e a geração dos valores. */
export const CellsParamsSchema = new StructSchema(
    'CellsParams',
    {
        width: FieldType.u32,
        height: FieldType.u32,
        cell: FieldType.f32,
        levels: FieldType.u32,
        center_x: FieldType.f32,
        center_z: FieldType.f32,
        generation: FieldType.u32,
        always: FieldType.u32,
        reach: FieldType.f32,
        ground: FieldType.f32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
    },
    uniform,
);

/** Parâmetros da cópia dos atributos por célula (`set.cellsRepeatBegin`, `set.cellsRepeatEnd`). */
export const CellCopyParamsSchema = new StructSchema(
    'CellCopyParams',
    { elements_slot: FieldType.u32 },
    uniform,
);

/** Parâmetros de `set.cellsMesh`: as células por lado de um nível e os níveis. */
export const CellsMeshParamsSchema = new StructSchema(
    'CellsMeshParams',
    { cells: FieldType.u32, levels: FieldType.u32 },
    uniform,
);

/** Parâmetros de `set.mesh` (as contagens da malha dada). */
export const MeshSourceParamsSchema = new StructSchema(
    'MeshSourceParams',
    { vertices: FieldType.u32, triangles: FieldType.u32 },
    uniform,
);

/** Parâmetros de `set.displace`. */
export const DisplaceParamsSchema = new StructSchema(
    'DisplaceParams',
    { vertices_slot: FieldType.u32, scale: FieldType.f32 },
    uniform,
);

/** Parâmetros de `set.cullTriangles`. */
export const CullParamsSchema = new StructSchema(
    'CullParams',
    { vertices_slot: FieldType.u32, triangles_slot: FieldType.u32 },
    uniform,
);

/** Parâmetros de `set.recomputeNormals`. */
export const NormalsParamsSchema = new StructSchema(
    'NormalsParams',
    { vertices_slot: FieldType.u32, triangles_slot: FieldType.u32 },
    uniform,
);

/** Parâmetros de `set.distributeOnMesh`. */
export const DistributeParamsSchema = new StructSchema(
    'DistributeParams',
    {
        triangles_slot: FieldType.u32,
        points_slot: FieldType.u32,
        per_triangle: FieldType.u32,
        seed: FieldType.u32,
        triangle_capacity: FieldType.u32,
    },
    uniform,
);

/** Parâmetros da distância mínima de `set.distributeSpaced`: a distância, a semente e a capacidade de candidatos. */
export const SpacedParamsSchema = new StructSchema(
    'SpacedParams',
    { distance: FieldType.f32, seed: FieldType.u32, capacity: FieldType.u32 },
    uniform,
);

/** Parâmetros da contagem aceita por compactação (`set_accepted`): registro de saída e capacidade. */
export const SetAcceptedParamsSchema = new StructSchema(
    'SetAcceptedParams',
    { slot: FieldType.u32, capacity: FieldType.u32 },
    uniform,
);

/** Parâmetros de `set.realizeInstances`. */
export const RealizeParamsSchema = new StructSchema(
    'RealizeParams',
    {
        points_slot: FieldType.u32,
        vertices_slot: FieldType.u32,
        triangles_slot: FieldType.u32,
        segments: FieldType.u32,
        rings: FieldType.u32,
        radius: FieldType.f32,
        vertex_capacity: FieldType.u32,
        triangle_capacity: FieldType.u32,
    },
    uniform,
);

/** Parâmetros de `set.meshOutput` (capacidades do alvo; os vértices copiados = o menor entre conjunto e alvo). */
export const MeshOutputParamsSchema = new StructSchema(
    'MeshOutputParams',
    {
        vertices_slot: FieldType.u32,
        triangles_slot: FieldType.u32,
        vertex_capacity: FieldType.u32,
        triangle_capacity: FieldType.u32,
        edge_capacity: FieldType.u32,
    },
    uniform,
);

/** Parâmetros de `set.pointsOutput`. */
export const PointsOutputParamsSchema = new StructSchema(
    'PointsOutputParams',
    { points_slot: FieldType.u32, vertex_capacity: FieldType.u32, index_capacity: FieldType.u32 },
    uniform,
);

/** Parâmetros de `set.sequence`. */
export const SequenceParamsSchema = new StructSchema(
    'SequenceParams',
    { count: FieldType.u32, start: FieldType.u32, step: FieldType.u32 },
    uniform,
);
