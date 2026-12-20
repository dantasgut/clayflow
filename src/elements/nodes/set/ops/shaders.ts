import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';
import { SetCountSchema } from '../../../../scene/graph/SetCountSchema';
import { setPointInput } from '../../../../scene/graph/SetNode';
import type { BindablePoint } from '../../../../scene/shaders/bindPoints';
import { wgslModule, type WgslModule } from '../../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResource } from '../../../../scene/shaders/WgslResource';
import { MeshVertexSchema } from '../../../geometry/MeshVertexSchema';
import { AtomicAllocCounterSchema } from '../../../gpu/compute/schemas';
import { setCount } from '../../../gpu/compute/shaders';
import { Transform } from '../../../scene/Transform';
import { constants } from '../../../gpu/shaders/math';
import boxSource from '../../../gpu/wgsl/nodes/set/set_box.wgsl?raw';
import cylinderSource from '../../../gpu/wgsl/nodes/set/set_cylinder.wgsl?raw';
import discSource from '../../../gpu/wgsl/nodes/set/set_disc.wgsl?raw';
import sphereSource from '../../../gpu/wgsl/nodes/set/set_sphere.wgsl?raw';
import transformSource from '../../../gpu/wgsl/nodes/set/set_transform.wgsl?raw';
import deleteFacesSource from '../../../gpu/wgsl/nodes/set/set_delete_faces.wgsl?raw';
import deleteKeepFaceSource from '../../../gpu/wgsl/nodes/set/set_delete_keep_face.wgsl?raw';
import deleteKeepPointSource from '../../../gpu/wgsl/nodes/set/set_delete_keep_point.wgsl?raw';
import deleteKeepRemappedSource from '../../../gpu/wgsl/nodes/set/set_delete_keep_remapped.wgsl?raw';
import deleteTrianglesSource from '../../../gpu/wgsl/nodes/set/set_delete_triangles.wgsl?raw';
import deleteVerticesSource from '../../../gpu/wgsl/nodes/set/set_delete_vertices.wgsl?raw';
import joinSource from '../../../gpu/wgsl/nodes/set/set_join.wgsl?raw';
import joinCountSource from '../../../gpu/wgsl/nodes/set/set_join_count.wgsl?raw';
import meshFacesToPointsSource from '../../../gpu/wgsl/nodes/set/set_mesh_faces_to_points.wgsl?raw';
import meshToPointsSource from '../../../gpu/wgsl/nodes/set/set_mesh_to_points.wgsl?raw';
import subdivideSource from '../../../gpu/wgsl/nodes/set/set_subdivide.wgsl?raw';
import subdivideCountSource from '../../../gpu/wgsl/nodes/set/set_subdivide_count.wgsl?raw';
import subdivideEdgeSource from '../../../gpu/wgsl/nodes/set/set_subdivide_edge.wgsl?raw';
import subdivideEdgesSource from '../../../gpu/wgsl/nodes/set/set_subdivide_edges.wgsl?raw';
import subdivideKeepSource from '../../../gpu/wgsl/nodes/set/set_subdivide_keep.wgsl?raw';
import keepSource from '../../../gpu/wgsl/nodes/set/set_instance_keep.wgsl?raw';
import onPointsSource from '../../../gpu/wgsl/nodes/set/set_instance_on_points.wgsl?raw';
import realizeCopiesSource from '../../../gpu/wgsl/nodes/set/set_realize_copies.wgsl?raw';
import realizeCopiesCountSource from '../../../gpu/wgsl/nodes/set/set_realize_copies_count.wgsl?raw';
import realizeKeepSource from '../../../gpu/wgsl/nodes/set/set_realize_keep.wgsl?raw';
import instancesKeepSource from '../../../gpu/wgsl/nodes/set/set_instances_keep.wgsl?raw';
import instancesOutputSource from '../../../gpu/wgsl/nodes/set/set_instances_output.wgsl?raw';
import { elementFieldTarget } from '../attributes';
import { attributesLoad } from '../attributeShaders';
import { originWrite, SetOriginSchema } from '../origin';
import { MeshTriangleSchema, SetInstanceSchema, SetPointSchema } from '../schemas';
import { setCommon, setResources as R } from '../shaders';

// Os recursos e os módulos WGSL dos nós de geometria da spec 049: as primitivas e o transformar, as operações de malha
// (juntar, apagar, subdividir, malha em pontos) e as cópias. Os nós ficam em `primitives3d.ts`, `meshOps.ts` e
// `instances.ts`.

export const uniform = { addressSpace: 'uniform' } as const;

export const params = (name: string, schema: StructSchema): WgslResource =>
    wgslResource({
        name,
        binding: { uniform: true },
        type: { schema },
        frequency: 'stage',
        provider: 'private',
    });

/** Parâmetros de `set.box`. */
export const BoxParamsSchema = new StructSchema('BoxParams', { size: FieldType.vec4f }, uniform);
/** Parâmetros de `set.sphere`. */
export const SphereParamsSchema = new StructSchema(
    'SphereParams',
    { segments: FieldType.u32, rings: FieldType.u32, radius: FieldType.f32 },
    uniform,
);
/** Parâmetros de `set.cylinder` e de `set.cone`. */
export const CylinderParamsSchema = new StructSchema(
    'CylinderParams',
    {
        segments: FieldType.u32,
        caps: FieldType.u32,
        radius_top: FieldType.f32,
        radius_bottom: FieldType.f32,
        height: FieldType.f32,
    },
    uniform,
);
/** Parâmetros de `set.disc`. */
export const DiscParamsSchema = new StructSchema(
    'DiscParams',
    { segments: FieldType.u32, radius: FieldType.f32 },
    uniform,
);
/** Parâmetros de `set.transform`. */
export const TransformParamsSchema = new StructSchema(
    'SetTransformParams',
    {
        translation: FieldType.vec4f,
        rotation: FieldType.vec4f,
        scale: FieldType.vec4f,
        vertices_slot: FieldType.u32,
    },
    uniform,
);

export const boxParams = params('box', BoxParamsSchema);
export const sphereParams = params('sphere', SphereParamsSchema);
export const cylinderParams = params('cylinder', CylinderParamsSchema);
export const discParams = params('disc', DiscParamsSchema);
export const transformParams = params('transform_params', TransformParamsSchema);

export const primitive = (
    name: string,
    source: string,
    resource: WgslResource,
    schema: StructSchema,
): WgslModule =>
    wgslModule({
        name,
        source,
        requires: [constants, setCommon, resource, R.verticesOut, R.trianglesOut],
        structs: [schema, MeshVertexSchema, MeshTriangleSchema],
    });

export const setBox = primitive('set_box', boxSource, boxParams, BoxParamsSchema);
export const setSphere = primitive('set_sphere', sphereSource, sphereParams, SphereParamsSchema);
export const setCylinder = primitive(
    'set_cylinder',
    cylinderSource,
    cylinderParams,
    CylinderParamsSchema,
);
export const setDisc = primitive('set_disc', discSource, discParams, DiscParamsSchema);
export const setTransform = wgslModule({
    name: 'set_transform',
    source: transformSource,
    requires: [setCommon, setCount, transformParams, R.verticesIn, R.verticesOut],
    structs: [TransformParamsSchema, MeshVertexSchema],
});

export const words = (name: string, access: 'read' | 'read_write', wgsl = 'u32'): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type: { wgsl, array: true },
        frequency: 'stage',
        provider: 'private',
    });

/** Parâmetros de `set.joinGeometry`: os registros de contagem das duas entradas e da saída. */
export const JoinParamsSchema = new StructSchema(
    'JoinParams',
    {
        a_vertices_slot: FieldType.u32,
        a_triangles_slot: FieldType.u32,
        b_vertices_slot: FieldType.u32,
        b_triangles_slot: FieldType.u32,
        vertices_slot: FieldType.u32,
        triangles_slot: FieldType.u32,
    },
    uniform,
);

export const joinParams = params('join', JoinParamsSchema);
export const verticesInB = wgslResource({
    name: 'mesh_vertices_in_b',
    binding: { storage: 'read' },
    type: { schema: MeshVertexSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});
export const trianglesInB = wgslResource({
    name: 'mesh_triangles_in_b',
    binding: { storage: 'read' },
    type: { schema: MeshTriangleSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

export const setJoinCount = wgslModule({
    name: 'set_join_count',
    source: joinCountSource,
    requires: [joinParams, R.countsWrite],
    structs: [JoinParamsSchema, SetCountSchema],
});
export const setJoin = wgslModule({
    name: 'set_join',
    source: joinSource,
    requires: [
        setCommon,
        setCount,
        joinParams,
        R.verticesIn,
        R.trianglesIn,
        verticesInB,
        trianglesInB,
        R.verticesOut,
        R.trianglesOut,
        originWrite.point.ready,
        originWrite.face.ready,
    ],
    structs: [JoinParamsSchema, MeshVertexSchema, MeshTriangleSchema, SetOriginSchema],
});

/** Parâmetros de `set.deleteGeometry`: os registros de contagem da saída. */
export const DeleteParamsSchema = new StructSchema(
    'DeleteParams',
    { vertices_slot: FieldType.u32, triangles_slot: FieldType.u32 },
    uniform,
);

export const deleteParams = params('delete_params', DeleteParamsSchema);
export const deleteKept = words('delete_kept', 'read');
export const deleteRemap = words('delete_remap', 'read_write');

/** A entrada `selection` de `set.deleteGeometry`: pronta, todos os elementos selecionados. */
export const deleteSelection: BindablePoint = Object.freeze({
    name: 'delete_selection',
    ready: wgslModule({
        name: 'delete_selection_ready',
        source: '// A regra pronta de `selection` do nó `set.deleteGeometry` (spec 049): todos selecionados.\nfn delete_selection(position: vec3f, normal: vec3f, uv: vec2f, index: u32) -> f32 {\n    return 1.0;\n}',
    }),
});
export const deleteSelectionTarget = elementFieldTarget(
    'set.deleteGeometry.selection',
    'delete_selection_graph',
    'DeleteSelectionParams',
    'f32',
);

export const deleteKeepPoint = wgslModule({
    name: 'set_delete_keep_point',
    source: deleteKeepPointSource,
    requires: [R.verticesIn, attributesLoad.point.ready, deleteSelection.ready],
    structs: [MeshVertexSchema],
});
export const deleteKeepFace = wgslModule({
    name: 'set_delete_keep_face',
    source: deleteKeepFaceSource,
    requires: [R.verticesIn, R.trianglesIn, attributesLoad.face.ready, deleteSelection.ready],
    structs: [MeshVertexSchema, MeshTriangleSchema],
});
export const deleteKeepRemapped = wgslModule({
    name: 'set_delete_keep_remapped',
    source: deleteKeepRemappedSource,
    requires: [R.trianglesIn, deleteRemap],
    structs: [MeshTriangleSchema],
});
export const setDeleteVertices = wgslModule({
    name: 'set_delete_vertices',
    source: deleteVerticesSource,
    requires: [
        setCommon,
        setCount,
        deleteParams,
        R.verticesIn,
        R.verticesOut,
        deleteKept,
        deleteRemap,
        originWrite.point.ready,
    ],
    structs: [DeleteParamsSchema, MeshVertexSchema, SetOriginSchema],
});
export const setDeleteTriangles = wgslModule({
    name: 'set_delete_triangles',
    source: deleteTrianglesSource,
    requires: [
        setCommon,
        setCount,
        deleteParams,
        R.trianglesIn,
        R.trianglesOut,
        deleteKept,
        deleteRemap,
        originWrite.face.ready,
    ],
    structs: [DeleteParamsSchema, MeshTriangleSchema, SetOriginSchema],
});
export const setDeleteFaces = wgslModule({
    name: 'set_delete_faces',
    source: deleteFacesSource,
    requires: [
        setCommon,
        setCount,
        deleteParams,
        R.trianglesIn,
        R.trianglesOut,
        deleteKept,
        originWrite.face.ready,
    ],
    structs: [DeleteParamsSchema, MeshTriangleSchema, SetOriginSchema],
});

/** Parâmetros de `set.subdivide`: os registros de contagem e a máscara da tabela das arestas (tamanho − 1). */
export const SubdivideParamsSchema = new StructSchema(
    'SubdivideParams',
    {
        vertices_in_slot: FieldType.u32,
        triangles_in_slot: FieldType.u32,
        vertices_slot: FieldType.u32,
        triangles_slot: FieldType.u32,
        table_mask: FieldType.u32,
    },
    uniform,
);

export const subdivideParams = params('subdivide', SubdivideParamsSchema);
export const subdivideTable = words('subdivide_table', 'read_write', 'atomic<u32>');
export const subdivideOwner = words('subdivide_owner', 'read_write');
export const subdivideOwnerRead = words('subdivide_owner', 'read');
export const subdivideList = words('subdivide_list', 'read');
export const subdivideEdgeVertex = words('subdivide_edge_vertex', 'read_write');
export const subdivideRecords = wgslResource({
    name: 'subdivide_records',
    binding: { storage: 'read_write' },
    type: { schema: SetCountSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

export const subdivideEdge = wgslModule({
    name: 'set_subdivide_edge',
    source: subdivideEdgeSource,
    requires: [R.trianglesIn],
    structs: [MeshTriangleSchema],
});
export const setSubdivideEdges = wgslModule({
    name: 'set_subdivide_edges',
    source: subdivideEdgesSource,
    requires: [setCommon, setCount, subdivideParams, subdivideEdge, subdivideTable, subdivideOwner],
    structs: [SubdivideParamsSchema],
});
export const subdivideKeep = wgslModule({
    name: 'set_subdivide_keep',
    source: subdivideKeepSource,
    requires: [subdivideOwnerRead],
});
export const setSubdivideCount = wgslModule({
    name: 'set_subdivide_count',
    source: subdivideCountSource,
    requires: [subdivideParams, R.countsWrite, subdivideRecords, R.accepted],
    structs: [SubdivideParamsSchema, SetCountSchema, AtomicAllocCounterSchema],
});
export const setSubdivide = wgslModule({
    name: 'set_subdivide',
    source: subdivideSource,
    requires: [
        setCommon,
        setCount,
        subdivideParams,
        subdivideEdge,
        R.verticesIn,
        R.verticesOut,
        R.trianglesOut,
        subdivideList,
        subdivideOwnerRead,
        subdivideEdgeVertex,
        originWrite.point.ready,
        originWrite.face.ready,
    ],
    structs: [SubdivideParamsSchema, MeshVertexSchema, MeshTriangleSchema, SetOriginSchema],
});

/** Parâmetros de `set.meshToPoints`: o registro de contagem dos elementos (vértices ou triângulos). */
export const MeshToPointsParamsSchema = new StructSchema(
    'MeshToPointsParams',
    { elements_slot: FieldType.u32 },
    uniform,
);

export const meshToPointsParams = params('mesh_to_points', MeshToPointsParamsSchema);
export const setMeshToPoints = wgslModule({
    name: 'set_mesh_to_points',
    source: meshToPointsSource,
    requires: [setCommon, setCount, meshToPointsParams, R.verticesIn, R.pointsOut],
    structs: [MeshToPointsParamsSchema, MeshVertexSchema, SetPointSchema],
});
export const setMeshFacesToPoints = wgslModule({
    name: 'set_mesh_faces_to_points',
    source: meshFacesToPointsSource,
    requires: [
        setCommon,
        setCount,
        meshToPointsParams,
        R.verticesIn,
        R.trianglesIn,
        R.pointsOut,
        originWrite.point.ready,
    ],
    structs: [
        MeshToPointsParamsSchema,
        MeshVertexSchema,
        MeshTriangleSchema,
        SetPointSchema,
        SetOriginSchema,
    ],
});

/** Parâmetros de `set.instanceOnPoints`: o registro de contagem das cópias e se a cópia se alinha à normal. */
export const InstanceParamsSchema = new StructSchema(
    'InstanceParams',
    { instances_slot: FieldType.u32, align: FieldType.u32 },
    { addressSpace: 'uniform' },
);

export const instanceParams = wgslResource({
    name: 'instance_params',
    binding: { uniform: true },
    type: { schema: InstanceParamsSchema },
    frequency: 'stage',
    provider: 'private',
});
export const instanceList = wgslResource({
    name: 'instance_list',
    binding: { storage: 'read' },
    type: { wgsl: 'u32', array: true },
    frequency: 'stage',
    provider: 'private',
});
export const I = {
    params: instanceParams,
    list: instanceList,
    instancesIn: R.instancesIn,
    instancesOut: R.instancesOut,
};

export const ARGS = 'position: vec3f, normal: vec3f, uv: vec2f, index: u32';

/** Uma entrada de regra de `set.instanceOnPoints`: o ponto vinculável (pronto com o valor padrão) e o alvo do grafo. */
export function rule(name: string, returns: string, ready: string, what: string) {
    const fn = `instance_${name}`;
    const at: BindablePoint = Object.freeze({
        name: fn,
        ready: wgslModule({
            name: `${fn}_ready`,
            source: `// A regra pronta de \`${name}\` do nó \`set.instanceOnPoints\` (spec 049): ${what}.\nfn ${fn}(${ARGS}) -> ${returns} {\n    return ${ready};\n}`,
        }),
    });
    const target = elementFieldTarget(
        `set.instanceOnPoints.${name}`,
        `${fn}_graph`,
        `Instance${name[0]!.toUpperCase()}${name.slice(1)}Params`,
        returns,
    );
    return { at, input: setPointInput(target, at, fn) };
}

export const PIECE = rule('piece', 'f32', '0.0', 'a primeira peça');
export const ROTATION = rule('rotation', 'vec3f', 'vec3f(0.0)', 'sem giro');
export const SCALE = rule('scale', 'vec3f', 'vec3f(1.0)', 'o tamanho da peça');
export const SELECTION = rule(
    'selection',
    'f32',
    '1.0',
    'todos os pontos (verdadeiro acima de 0,5)',
);

export const keepPredicate = wgslModule({
    name: 'set_instance_keep',
    source: keepSource,
    requires: [R.pointsIn, attributesLoad.point.ready, SELECTION.at.ready],
    structs: [SetPointSchema],
});
export const onPoints = wgslModule({
    name: 'set_instance_on_points',
    source: onPointsSource,
    requires: [
        setCommon,
        setCount,
        I.params,
        R.pointsIn,
        I.list,
        I.instancesOut,
        attributesLoad.point.ready,
        PIECE.at.ready,
        ROTATION.at.ready,
        SCALE.at.ready,
    ],
    structs: [InstanceParamsSchema, SetPointSchema, SetInstanceSchema],
});

/** Parâmetros de `set.realizeCopies`: a peça, os registros de contagem e as capacidades da malha de saída. */
export const RealizeCopiesParamsSchema = new StructSchema(
    'RealizeCopiesParams',
    {
        piece: FieldType.u32,
        piece_vertices_slot: FieldType.u32,
        piece_triangles_slot: FieldType.u32,
        vertices_slot: FieldType.u32,
        triangles_slot: FieldType.u32,
        vertex_capacity: FieldType.u32,
        triangle_capacity: FieldType.u32,
    },
    uniform,
);

export const realizeCopiesParams = params('realize_copies', RealizeCopiesParamsSchema);
export const realizeCopiesList = words('realize_copies_list', 'read');
export const realizeCopiesRecords = wgslResource({
    name: 'realize_copies_records',
    binding: { storage: 'read_write' },
    type: { schema: SetCountSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

/** Predicado da compactação de `set.realizeCopies` (as cópias da peça). */
export const realizeCopiesKeep = wgslModule({
    name: 'set_realize_keep',
    source: realizeKeepSource,
    requires: [realizeCopiesParams, R.instancesIn],
    structs: [RealizeCopiesParamsSchema, SetInstanceSchema],
});
/** Contagens de `set.realizeCopies`. */
export const setRealizeCopiesCount = wgslModule({
    name: 'set_realize_copies_count',
    source: realizeCopiesCountSource,
    requires: [realizeCopiesParams, R.countsWrite, realizeCopiesRecords],
    structs: [RealizeCopiesParamsSchema, SetCountSchema],
});
/** Vértices e triângulos de `set.realizeCopies`. */
export const setRealizeCopies = wgslModule({
    name: 'set_realize_copies',
    source: realizeCopiesSource,
    requires: [
        setCommon,
        setCount,
        realizeCopiesParams,
        R.instancesIn,
        realizeCopiesList,
        R.verticesIn,
        R.trianglesIn,
        R.verticesOut,
        R.trianglesOut,
        originWrite.point.ready,
        originWrite.face.ready,
    ],
    structs: [
        RealizeCopiesParamsSchema,
        SetInstanceSchema,
        MeshVertexSchema,
        MeshTriangleSchema,
        SetOriginSchema,
    ],
});

// As cópias como instâncias: a saída `set.instancesOutput`.
/**
 * Parâmetros de `set.instancesOutput` por peça: o registro de contagem das cópias da peça, o primeiro slot da faixa dela
 * no pool `Transform` e a capacidade da faixa.
 */
export const InstancesOutputParamsSchema = new StructSchema(
    'InstancesOutputParams',
    {
        count_slot: FieldType.u32,
        first: FieldType.u32,
        capacity: FieldType.u32,
        attr_first: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

export const instancesOutputParams = wgslResource({
    name: 'instances_output',
    binding: { uniform: true },
    type: { schema: InstancesOutputParamsSchema },
    frequency: 'stage',
    provider: 'private',
});
export const instancesList = wgslResource({
    name: 'instances_list',
    binding: { storage: 'read' },
    type: { wgsl: 'u32', array: true },
    frequency: 'stage',
    provider: 'private',
});
/** O pool `Transform` onde o grafo escreve a intenção das cópias (a faixa da peça). */
export const instancesTransforms = wgslResource({
    name: 'instances_transforms',
    binding: { storage: 'read_write' },
    type: { schema: Transform.schema, array: true },
    frequency: 'stage',
    provider: 'private',
});
export const instancesOutputModule = wgslModule({
    name: 'set_instances_output',
    source: instancesOutputSource,
    requires: [
        setCommon,
        setCount,
        instancesOutputParams,
        R.instancesIn,
        instancesList,
        instancesTransforms,
    ],
    structs: [InstancesOutputParamsSchema, SetInstanceSchema, Transform.schema],
});

export const instancesKeeps = new Map<number, WgslModule>();
/** O predicado de compactação das cópias da peça `piece`. */
export function instancesKeepOf(piece: number): WgslModule {
    let m = instancesKeeps.get(piece);
    if (m === undefined) {
        m = wgslModule({
            name: `set_instances_keep_${piece}`,
            source: `const INSTANCES_PIECE: u32 = ${piece}u;\n${instancesKeepSource}`,
            requires: [R.instancesIn],
            structs: [SetInstanceSchema],
        });
        instancesKeeps.set(piece, m);
    }
    return m;
}
