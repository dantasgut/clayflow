import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { BindablePoint } from '../../../scene/shaders/bindPoints';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { POINT_PARAMS } from '../../../scene/shaders/WgslPoint';
import { wgslResource, type WgslResourceType } from '../../../scene/shaders/WgslResource';
import type { PointTarget } from '../../../scene/graph/SetNode';
import { SetCountSchema } from '../../../scene/graph/SetCountSchema';
import { MeshVertexSchema } from '../../geometry/MeshVertexSchema';
import { AtomicAllocCounterSchema, HashGridParamsSchema } from '../../gpu/compute/schemas';
import {
    countToArgsResources,
    fixedPoint,
    hashGridResources,
    setCount,
    setCountResources,
    spatialHash,
} from '../../gpu/compute/shaders';
import { SCAN_GROUP } from '../../gpu/shaders/constants';
import { noise, sampling } from '../../gpu/shaders/math';
import { attributesLoad, attributesMix } from './attributeShaders';
import { originWrite, SetOriginSchema } from './origin';
import commonSource from '../../gpu/wgsl/nodes/set/set_common.wgsl?raw';
import cellsSource from '../../gpu/wgsl/nodes/set/set_cells.wgsl?raw';
import cellsMeshSource from '../../gpu/wgsl/nodes/set/set_cells_mesh.wgsl?raw';
import cellsMeshCommonSource from '../../gpu/wgsl/nodes/set/set_cells_mesh_common.wgsl?raw';
import cellsMeshTrianglesSource from '../../gpu/wgsl/nodes/set/set_cells_mesh_triangles.wgsl?raw';
import cellFrameSource from '../../gpu/wgsl/nodes/set/set_cell_frame.wgsl?raw';
import gridSource from '../../gpu/wgsl/nodes/set/set_grid.wgsl?raw';
import displaceReadySource from '../../gpu/wgsl/nodes/set/set_displace_ready.wgsl?raw';
import cullSource from '../../gpu/wgsl/nodes/set/set_cull.wgsl?raw';
import displaceSource from '../../gpu/wgsl/nodes/set/set_displace.wgsl?raw';
import normalsSource from '../../gpu/wgsl/nodes/set/set_normals.wgsl?raw';
import densityReadySource from '../../gpu/wgsl/nodes/set/set_density_ready.wgsl?raw';
import distributeSampleSource from '../../gpu/wgsl/nodes/set/set_distribute_sample.wgsl?raw';
import distributeSource from '../../gpu/wgsl/nodes/set/set_distribute.wgsl?raw';
import distributeCountSource from '../../gpu/wgsl/nodes/set/set_distribute_count.wgsl?raw';
import distributePointsSource from '../../gpu/wgsl/nodes/set/set_distribute_points.wgsl?raw';
import spacedSource from '../../gpu/wgsl/nodes/set/set_spaced.wgsl?raw';
import spacedItemsSource from '../../gpu/wgsl/nodes/set/set_spaced_items.wgsl?raw';
import spacedKeepSource from '../../gpu/wgsl/nodes/set/set_spaced_keep.wgsl?raw';
import acceptedSource from '../../gpu/wgsl/nodes/set/set_accepted.wgsl?raw';
import realizeCountSource from '../../gpu/wgsl/nodes/set/set_realize_count.wgsl?raw';
import realizeSource from '../../gpu/wgsl/nodes/set/set_realize.wgsl?raw';
import sequenceSource from '../../gpu/wgsl/nodes/set/set_sequence.wgsl?raw';
import compactSource from '../../gpu/wgsl/nodes/set/set_compact.wgsl?raw';
import meshOutputSource from '../../gpu/wgsl/nodes/set/set_mesh_output.wgsl?raw';
import pointsOutputSource from '../../gpu/wgsl/nodes/set/set_points_output.wgsl?raw';
import {
    CellGridSchema,
    CellsParamsSchema,
    CellsMeshParamsSchema,
    SetCellSchema,
    CullParamsSchema,
    DisplaceParamsSchema,
    DistributeParamsSchema,
    GridParamsSchema,
    MeshOutputParamsSchema,
    MeshTriangleSchema,
    NormalsParamsSchema,
    PointsOutputParamsSchema,
    RealizeParamsSchema,
    SequenceParamsSchema,
    SetAcceptedParamsSchema,
    SetInstanceSchema,
    SetPointSchema,
    SpacedParamsSchema,
} from './schemas';

// Recursos e módulos dos nós de conjunto (spec 031, R10). Tudo privado da instância do nó e de frequência `stage`: os
// conjuntos (buffers do `GraphFlow`), os registros `SetCount` (os de leitura de `set_count`, os de escrita de
// `CountToArgs`), os uniforms dos nós (escritos em `update`) e os buffers próprios. Ligados pelo objeto do recurso.

const storage = (name: string, access: 'read' | 'read_write', type: WgslResourceType) =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: 'private',
    });

const params = (name: string, schema: StructSchema) =>
    wgslResource({
        name,
        binding: { uniform: true },
        type: { schema },
        frequency: 'stage',
        provider: 'private',
    });

/** Recursos dos nós de conjunto. */
export const setResources = Object.freeze({
    verticesIn: storage('mesh_vertices_in', 'read', { schema: MeshVertexSchema, array: true }),
    trianglesIn: storage('mesh_triangles_in', 'read', { schema: MeshTriangleSchema, array: true }),
    verticesOut: storage('mesh_vertices_out', 'read_write', {
        schema: MeshVertexSchema,
        array: true,
    }),
    trianglesOut: storage('mesh_triangles_out', 'read_write', {
        schema: MeshTriangleSchema,
        array: true,
    }),
    pointsIn: storage('set_points_in', 'read', { schema: SetPointSchema, array: true }),
    pointsOut: storage('set_points_out', 'read_write', { schema: SetPointSchema, array: true }),
    instancesIn: storage('set_instances_in', 'read', { schema: SetInstanceSchema, array: true }),
    instancesOut: storage('set_instances_out', 'read_write', {
        schema: SetInstanceSchema,
        array: true,
    }),
    cellsIn: storage('set_cells_in', 'read', { schema: SetCellSchema, array: true }),
    cellsOut: storage('set_cells_out', 'read_write', { schema: SetCellSchema, array: true }),
    cellGridIn: storage('cell_grid_in', 'read', { schema: CellGridSchema, array: true }),
    cellGridOut: storage('cell_grid_out', 'read_write', { schema: CellGridSchema, array: true }),
    cellsParams: params('cells_params', CellsParamsSchema),
    cellsMesh: params('cells_mesh', CellsMeshParamsSchema),
    u32In: storage('set_u32_in', 'read', { wgsl: 'u32', array: true }),
    u32Out: storage('set_u32_out', 'read_write', { wgsl: 'u32', array: true }),
    /** Registros `SetCount` do grafo, em leitura (`set_count_level`, kernels despachados pelo mesmo registro). */
    countsRead: setCountResources.counts,
    /** Registros `SetCount` do grafo, em leitura e escrita (kernels de uma invocação que derivam contagens). */
    countsWrite: countToArgsResources.counts,
    grid: params('grid', GridParamsSchema),
    displace: params('displace', DisplaceParamsSchema),
    normals: params('normals', NormalsParamsSchema),
    cull: params('cull', CullParamsSchema),
    normalsAccum: storage('normals_accum', 'read_write', { wgsl: 'atomic<i32>', array: true }),
    distribute: params('distribute', DistributeParamsSchema),
    distributeRecords: storage('distribute_records', 'read_write', {
        schema: SetCountSchema,
        array: true,
    }),
    distributeList: storage('distribute_list', 'read', { wgsl: 'u32', array: true }),
    acceptedParams: params('set_accepted_params', SetAcceptedParamsSchema),
    accepted: storage('set_accepted', 'read_write', { schema: AtomicAllocCounterSchema }),
    realize: params('realize', RealizeParamsSchema),
    realizeTable: storage('realize_table', 'read', { wgsl: 'vec2f', array: true }),
    sequence: params('sequence', SequenceParamsSchema),
    meshOutput: params('mesh_output', MeshOutputParamsSchema),
    pointsOutput: params('points_output', PointsOutputParamsSchema),
    targetVertices: storage('target_vertices', 'read_write', {
        schema: MeshVertexSchema,
        array: true,
    }),
    targetIndices: storage('target_indices', 'read_write', { wgsl: 'u32', array: true }),
    targetEdges: storage('target_edges', 'read_write', { wgsl: 'u32', array: true }),
    targetIndirect: storage('target_indirect', 'read_write', { wgsl: 'u32', array: true }),
});
const R = setResources;

/** Índice linear da invocação nos despachos de conjunto e hash → [0, 1). */
export const setCommon = wgslModule({
    name: 'set_common',
    source: commonSource,
    requires: [SCAN_GROUP.module],
});

/** Entrada `center` de `set.cells` (spec 050): o centro do campo por regra; pronto, o do parâmetro `center`. */
export const cellsCenter: BindablePoint = Object.freeze({
    name: 'cells_center',
    ready: wgslModule({
        name: 'cells_center_ready',
        source: '// O centro pronto do nó `set.cells` (spec 050): o do parâmetro `center` (chega em `position`).\nfn cells_center(position: vec3f, normal: vec3f, uv: vec2f, index: u32) -> vec3f {\n    return position;\n}',
    }),
});

/** `set.cells` (spec 050). */
export const setCells = wgslModule({
    name: 'set_cells',
    source: cellsSource,
    requires: [setCommon, R.cellsParams, R.cellGridOut, cellsCenter.ready],
    structs: [CellsParamsSchema, CellGridSchema],
});

/** A altura da amostra `index` do campo, para `set.cellsMesh`: pronto, zero (o campo sem o atributo de altura). */
export const cellsMeshHeight: BindablePoint = Object.freeze({
    name: 'cells_mesh_height',
    ready: wgslModule({
        name: 'cells_mesh_height_ready',
        source: '// Sem o atributo de altura no campo: a malha fica plana (spec 050).\nfn cells_mesh_height(index: u32) -> f32 {\n    return 0.0;\n}',
    }),
});

/** O deslocamento horizontal da amostra `index` do campo, para `set.cellsMesh`: pronto, nenhum. */
export const cellsMeshShift: BindablePoint = Object.freeze({
    name: 'cells_mesh_shift',
    ready: wgslModule({
        name: 'cells_mesh_shift_ready',
        source: '// Sem atributo de deslocamento no campo: o vértice fica no ponto da grade (spec 050).\nfn cells_mesh_shift(index: u32) -> vec3f {\n    return vec3f(0.0);\n}',
    }),
});

/** A coordenada de textura da amostra `index` do campo, para `set.cellsMesh`: pronta, o ponto do plano. */
export const cellsMeshMark: BindablePoint = Object.freeze({
    name: 'cells_mesh_mark',
    ready: wgslModule({
        name: 'cells_mesh_mark_ready',
        source: '// Sem atributo de marcas no campo: a coordenada de textura é o ponto do plano (spec 050).\nfn cells_mesh_mark(index: u32, plane: vec2f) -> vec2f {\n    return plane;\n}',
    }),
});

/** Os retângulos e as contagens da malha em anéis (spec 050). */
const cellsMeshCommon = wgslModule({
    name: 'set_cells_mesh_common',
    source: cellsMeshCommonSource,
});

/** `set.cellsMesh` (spec 050): os vértices da malha em anéis de um campo de vários níveis. */
export const setCellsMesh = wgslModule({
    name: 'set_cells_mesh',
    source: cellsMeshSource,
    requires: [
        setCommon,
        cellsMeshCommon,
        R.cellsMesh,
        R.cellGridIn,
        R.verticesOut,
        cellsMeshHeight.ready,
        cellsMeshShift.ready,
        cellsMeshMark.ready,
    ],
    structs: [CellsMeshParamsSchema, CellGridSchema, MeshVertexSchema],
});

/** `set.cellsMesh`: os triângulos (os índices não dependem do campo). */
export const setCellsMeshTriangles = wgslModule({
    name: 'set_cells_mesh_triangles',
    source: cellsMeshTrianglesSource,
    requires: [setCommon, cellsMeshCommon, R.cellsMesh, R.trianglesOut],
    structs: [CellsMeshParamsSchema, MeshTriangleSchema],
});

/** A célula em avaliação e o índice das vizinhas (spec 050). */
export const cellFrame = wgslModule({ name: 'set_cell_frame', source: cellFrameSource });

/** `set.grid`. */
export const setGrid = wgslModule({
    name: 'set_grid',
    source: gridSource,
    requires: [setCommon, R.grid, R.verticesOut, R.trianglesOut],
    structs: [GridParamsSchema, MeshVertexSchema, MeshTriangleSchema],
});

/**
 * Alvo dos grafos de ponto de uma entrada `fn(position: vec3f, normal: vec3f, uv: vec2f) -> f32` de um nó de conjunto
 * (spec 031, FR-018): os argumentos `position`, `normal` e `uv` (nós `graphArgument`) e os parâmetros do grafo.
 */
function vertexFieldTarget(name: string, fn: string, alias: string): PointTarget {
    return Object.freeze({
        name,
        required: {
            name: fn,
            params: ['vec3f', 'vec3f', 'vec2f', POINT_PARAMS],
            returns: 'f32',
            names: ['position', 'normal', 'uv', 'data'],
        },
        context: 'compute' as const,
        paramsAlias: alias,
    });
}

/** Entrada `height` de `set.displace`: `displace_height(position, normal, uv) -> f32`, pronto = 0. */
export const displaceHeight: BindablePoint = Object.freeze({
    name: 'displace_height',
    ready: wgslModule({ name: 'displace_height_ready', source: displaceReadySource }),
});

/** Alvo do grafo de ponto da entrada `height` de `set.displace`. */
export const displaceHeightTarget = vertexFieldTarget(
    'set.displace.height',
    'displace_height_graph',
    'DisplaceHeightParams',
);

/** Entrada `selection` de `set.displace` (spec 049): `displace_selection(position, normal, uv) -> f32`, pronto = 1 (todos). */
export const displaceSelection: BindablePoint = Object.freeze({
    name: 'displace_selection',
    ready: wgslModule({
        name: 'displace_selection_ready',
        source: '// A seleção pronta do nó `set.displace` (spec 049): todos os vértices (verdadeiro acima de 0,5).\nfn displace_selection(position: vec3f, normal: vec3f, uv: vec2f) -> f32 {\n    return 1.0;\n}',
    }),
});

/** Alvo do grafo de ponto da entrada `selection` de `set.displace`. */
export const displaceSelectionTarget = vertexFieldTarget(
    'set.displace.selection',
    'displace_selection_graph',
    'DisplaceSelectionParams',
);

/** Entrada `selection` de `set.cullTriangles` (spec 050): `cull_selection(position, normal, uv) -> f32`, pronto = 0 (nenhum). */
export const cullSelection: BindablePoint = Object.freeze({
    name: 'cull_selection',
    ready: wgslModule({
        name: 'cull_selection_ready',
        source: '// A seleção pronta do nó `set.cullTriangles` (spec 050): nenhum vértice (verdadeiro acima de 0,5).\nfn cull_selection(position: vec3f, normal: vec3f, uv: vec2f) -> f32 {\n    return 0.0;\n}\n',
    }),
});

/** Alvo do grafo de ponto da entrada `selection` de `set.cullTriangles`. */
export const cullSelectionTarget = vertexFieldTarget(
    'set.cullTriangles.selection',
    'cull_selection_graph',
    'CullSelectionParams',
);

/** `set.cullTriangles`. */
export const setCull = wgslModule({
    name: 'set_cull',
    source: cullSource,
    requires: [
        setCommon,
        setCount,
        cullSelection.ready,
        R.cull,
        R.verticesIn,
        R.trianglesIn,
        R.trianglesOut,
    ],
    structs: [CullParamsSchema, MeshVertexSchema, MeshTriangleSchema],
});

/** `set.displace`. */
export const setDisplace = wgslModule({
    name: 'set_displace',
    source: displaceSource,
    requires: [
        setCommon,
        setCount,
        displaceHeight.ready,
        displaceSelection.ready,
        attributesLoad.point.ready,
        R.displace,
        R.verticesIn,
        R.verticesOut,
    ],
    structs: [DisplaceParamsSchema, MeshVertexSchema],
});

/** `set.recomputeNormals` (acumulação em ponto fixo e normalização). */
export const setNormals = wgslModule({
    name: 'set_normals',
    source: normalsSource,
    requires: [
        setCommon,
        setCount,
        fixedPoint,
        R.normals,
        R.verticesIn,
        R.trianglesIn,
        R.verticesOut,
        R.normalsAccum,
    ],
    structs: [NormalsParamsSchema, MeshVertexSchema, MeshTriangleSchema],
});

/** Entrada `density` de `set.distributeOnMesh`: `distribute_density(position, normal, uv) -> f32`, pronto = 1. */
export const distributeDensity: BindablePoint = Object.freeze({
    name: 'distribute_density',
    ready: wgslModule({ name: 'distribute_density_ready', source: densityReadySource }),
});

/** Alvo do grafo de ponto da entrada `density` de `set.distributeOnMesh`. */
export const distributeDensityTarget = vertexFieldTarget(
    'set.distributeOnMesh.density',
    'distribute_density_graph',
    'DistributeDensityParams',
);

/** Candidato (t, k) de `set.distributeOnMesh`. */
export const setDistributeSample = wgslModule({
    name: 'set_distribute_sample',
    source: distributeSampleSource,
    requires: [setCommon, noise, sampling, R.distribute, R.verticesIn, R.trianglesIn],
    structs: [DistributeParamsSchema, MeshVertexSchema, MeshTriangleSchema],
});

/** Predicado da compactação de `set.distributeOnMesh` (aceite por densidade). */
export const setDistributePredicate = wgslModule({
    name: 'set_distribute',
    source: distributeSource,
    requires: [setDistributeSample, distributeDensity.ready, attributesMix.ready],
});

/** Candidatos de `set.distributeOnMesh` no registro próprio do nó. */
export const setDistributeCount = wgslModule({
    name: 'set_distribute_count',
    source: distributeCountSource,
    requires: [R.distribute, R.countsWrite, R.distributeRecords],
    structs: [DistributeParamsSchema, SetCountSchema],
});

/** Pontos aceitos de `set.distributeOnMesh`. */
export const setDistributePoints = wgslModule({
    name: 'set_distribute_points',
    source: distributePointsSource,
    requires: [
        setCommon,
        setCount,
        setDistributeSample,
        R.distributeList,
        R.pointsOut,
        originWrite.point.ready,
    ],
    structs: [SetPointSchema, SetOriginSchema],
});

/** Recursos da distância mínima de `set.distributeSpaced` (spec 049). */
export const spacedResources = Object.freeze({
    params: params('spaced', SpacedParamsSchema),
    records: storage('spaced_records', 'read', { schema: SetCountSchema, array: true }),
    list: storage('spaced_list', 'read', { wgsl: 'u32', array: true }),
    itemsOut: storage('spaced_items_out', 'read_write', { wgsl: 'vec4f', array: true }),
    items: storage('spaced_items', 'read', { wgsl: 'vec4f', array: true }),
    cellStart: storage('spaced_cell_start', 'read', { wgsl: 'u32', array: true }),
    cellCount: storage('spaced_cell_count', 'read', { wgsl: 'u32', array: true }),
    cellItems: storage('spaced_cell_items', 'read', { wgsl: 'u32', array: true }),
    stateIn: storage('spaced_state_in', 'read', { wgsl: 'u32', array: true }),
    stateOut: storage('spaced_state_out', 'read_write', { wgsl: 'u32', array: true }),
});

/** Os lugares dos candidatos aceitos de `set.distributeSpaced` como itens da grade de células. */
export const setSpacedItems = wgslModule({
    name: 'set_spaced_items',
    source: spacedItemsSource,
    requires: [
        setCommon,
        setDistributeSample,
        spacedResources.params,
        spacedResources.records,
        spacedResources.list,
        spacedResources.itemsOut,
    ],
    structs: [SpacedParamsSchema, SetCountSchema],
});

/** Uma rodada da distância mínima de `set.distributeSpaced`. */
export const setSpaced = wgslModule({
    name: 'set_spaced',
    source: spacedSource,
    requires: [
        setCommon,
        noise,
        spatialHash,
        hashGridResources.grid,
        spacedResources.params,
        spacedResources.records,
        spacedResources.list,
        spacedResources.items,
        spacedResources.cellStart,
        spacedResources.cellCount,
        spacedResources.cellItems,
        spacedResources.stateIn,
        spacedResources.stateOut,
    ],
    structs: [SpacedParamsSchema, SetCountSchema, HashGridParamsSchema],
});

/** Predicado da compactação final de `set.distributeSpaced` (os que ficam). */
export const setSpacedKeep = wgslModule({
    name: 'set_spaced_keep',
    source: spacedKeepSource,
    requires: [spacedResources.stateIn, spacedResources.list],
});

/** Total aceito de uma compactação → contagem do registro de saída. */
export const setAccepted = wgslModule({
    name: 'set_accepted_count',
    source: acceptedSource,
    requires: [R.acceptedParams, R.accepted, R.countsWrite],
    structs: [SetAcceptedParamsSchema, AtomicAllocCounterSchema, SetCountSchema],
});

/** Contagens de `set.realizeInstances`. */
export const setRealizeCount = wgslModule({
    name: 'set_realize_count',
    source: realizeCountSource,
    requires: [R.realize, R.countsWrite],
    structs: [RealizeParamsSchema, SetCountSchema],
});

/** `set.realizeInstances` (vértices e triângulos). */
export const setRealize = wgslModule({
    name: 'set_realize',
    source: realizeSource,
    requires: [
        setCommon,
        setCount,
        R.realize,
        R.realizeTable,
        R.pointsIn,
        R.verticesOut,
        R.trianglesOut,
    ],
    structs: [RealizeParamsSchema, SetPointSchema, MeshVertexSchema, MeshTriangleSchema],
});

/** `set.sequence`. */
export const setSequence = wgslModule({
    name: 'set_sequence',
    source: sequenceSource,
    requires: [setCommon, R.sequence, R.u32Out],
    structs: [SequenceParamsSchema],
});

/** Predicado da compactação de `set.compact` (não nulos). */
export const setCompactPredicate = wgslModule({
    name: 'set_compact',
    source: compactSource,
    requires: [R.u32In],
});

/** `set.meshOutput`. */
export const setMeshOutput = wgslModule({
    name: 'set_mesh_output',
    source: meshOutputSource,
    requires: [
        setCommon,
        setCount,
        R.meshOutput,
        R.trianglesIn,
        R.targetIndices,
        R.targetEdges,
        R.targetIndirect,
    ],
    structs: [MeshOutputParamsSchema, MeshTriangleSchema],
});

/** `set.pointsOutput`. */
export const setPointsOutput = wgslModule({
    name: 'set_points_output',
    source: pointsOutputSource,
    requires: [
        setCommon,
        setCount,
        R.pointsOutput,
        R.pointsIn,
        R.targetVertices,
        R.targetIndices,
        R.targetIndirect,
    ],
    structs: [PointsOutputParamsSchema, SetPointSchema, MeshVertexSchema],
});
