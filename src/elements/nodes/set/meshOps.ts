import type { BindingSource } from '../../../scene/flows/FlowBinding';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { SET_GROUP } from '../../../scene/graph/GraphFlow';
import { SetCountSchema } from '../../../scene/graph/SetCountSchema';
import { defineSetNode, setPointInput, type SetNodeDefinition } from '../../../scene/graph/SetNode';
import type { BindablePoint } from '../../../scene/shaders/bindPoints';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import { MeshVertexSchema } from '../../geometry/MeshVertexSchema';
import { Compaction } from '../../gpu/compute/Compaction';
import { CountToArgs } from '../../gpu/compute/CountToArgs';
import { AtomicAllocCounterSchema } from '../../gpu/compute/schemas';
import { setCount } from '../../gpu/compute/shaders';
import deleteFacesSource from '../../gpu/wgsl/nodes/set/set_delete_faces.wgsl?raw';
import deleteKeepFaceSource from '../../gpu/wgsl/nodes/set/set_delete_keep_face.wgsl?raw';
import deleteKeepPointSource from '../../gpu/wgsl/nodes/set/set_delete_keep_point.wgsl?raw';
import deleteKeepRemappedSource from '../../gpu/wgsl/nodes/set/set_delete_keep_remapped.wgsl?raw';
import deleteTrianglesSource from '../../gpu/wgsl/nodes/set/set_delete_triangles.wgsl?raw';
import deleteVerticesSource from '../../gpu/wgsl/nodes/set/set_delete_vertices.wgsl?raw';
import joinSource from '../../gpu/wgsl/nodes/set/set_join.wgsl?raw';
import joinCountSource from '../../gpu/wgsl/nodes/set/set_join_count.wgsl?raw';
import meshFacesToPointsSource from '../../gpu/wgsl/nodes/set/set_mesh_faces_to_points.wgsl?raw';
import meshToPointsSource from '../../gpu/wgsl/nodes/set/set_mesh_to_points.wgsl?raw';
import subdivideSource from '../../gpu/wgsl/nodes/set/set_subdivide.wgsl?raw';
import subdivideCountSource from '../../gpu/wgsl/nodes/set/set_subdivide_count.wgsl?raw';
import subdivideEdgeSource from '../../gpu/wgsl/nodes/set/set_subdivide_edge.wgsl?raw';
import subdivideEdgesSource from '../../gpu/wgsl/nodes/set/set_subdivide_edges.wgsl?raw';
import subdivideKeepSource from '../../gpu/wgsl/nodes/set/set_subdivide_keep.wgsl?raw';
import { elementFieldTarget } from './attributes';
import { attributesLoad, withAttributes } from './attributeShaders';
import { fusedKernel } from './mesh';
import { OriginTransfer, originWrite, SetOriginSchema } from './originTransfer';
import {
    MESH,
    MeshTriangleSchema,
    POINTS,
    SetAcceptedParamsSchema,
    SetPointSchema,
} from './schemas';
import { setAccepted, setCommon, setResources as R } from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// As operações de malha que mudam a quantidade de elementos (spec 049, US4): juntar, apagar por seleção, subdividir e
// converter em pontos. Cada uma escreve o mapa de origem dos elementos novos, e os atributos da geometria seguem por
// ele (`OriginTransfer`). Todas estáveis: a mesma ordem de elementos a cada execução.

const uniform = { addressSpace: 'uniform' } as const;

const params = (name: string, schema: StructSchema): WgslResource =>
    wgslResource({
        name,
        binding: { uniform: true },
        type: { schema },
        frequency: 'stage',
        provider: 'private',
    });

const words = (name: string, access: 'read' | 'read_write', wgsl = 'u32'): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type: { wgsl, array: true },
        frequency: 'stage',
        provider: 'private',
    });

type Bindings = (readonly [WgslResource, BindingSource])[];

// ── Juntar ──────────────────────────────────────────────────────────────────────────────────────────────────────────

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

const joinParams = params('join', JoinParamsSchema);
const verticesInB = wgslResource({
    name: 'mesh_vertices_in_b',
    binding: { storage: 'read' },
    type: { schema: MeshVertexSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});
const trianglesInB = wgslResource({
    name: 'mesh_triangles_in_b',
    binding: { storage: 'read' },
    type: { schema: MeshTriangleSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

const setJoinCount = wgslModule({
    name: 'set_join_count',
    source: joinCountSource,
    requires: [joinParams, R.countsWrite],
    structs: [JoinParamsSchema, SetCountSchema],
});
const setJoin = wgslModule({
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

/**
 * `set.joinGeometry`: a malha `a` seguida da malha `b` numa só — os vértices e os triângulos de `a`, depois os de `b`
 * (com os índices deslocados). Os atributos das duas seguem (o atributo que uma delas não guardou vale zero nos
 * elementos dela). Para juntar mais de duas, encadeie. Contagem da GPU: a soma das contagens das entradas.
 */
export const joinGeometry = defineSetNode({
    name: 'set.joinGeometry',
    inputs: { a: MESH, b: MESH },
    outputs: { mesh: MESH },
    capacity: (c) => ({
        'mesh.vertices': c.input('a', 'vertices') + c.input('b', 'vertices'),
        'mesh.triangles': c.input('a', 'triangles') + c.input('b', 'triangles'),
    }),
    counts: { 'mesh.vertices': 'gpu', 'mesh.triangles': 'gpu' },
    attributes: { remaps: ['mesh'] },
    create: (c) => {
        const k = new SetNodeKernels(c, JoinParamsSchema);
        const [av, at] = [c.input('a', 'vertices'), c.input('a', 'triangles')];
        const [bv, bt] = [c.input('b', 'vertices'), c.input('b', 'triangles')];
        const [vout, tout] = [c.output('mesh', 'vertices'), c.output('mesh', 'triangles')];
        const transfer = new OriginTransfer(c, k, 'mesh', ['a', 'b'], MESH.domains);
        const args = new CountToArgs(c.work, { discriminator: `${c.id}:args` });
        args.prepare(c.counts, 2);
        k.kernel('count', setJoinCount, 'join_count_main', [
            [joinParams, k.params],
            [R.countsWrite, c.counts],
        ]);
        const { shader, bindings: origin } = transfer.bind(setJoin, 'point', 'face');
        const bindings: Bindings = [
            [joinParams, k.params],
            [R.countsRead, c.counts],
            ...origin,
            [R.verticesIn, av.buffer],
            [verticesInB, bv.buffer],
            [R.verticesOut, vout.buffer],
            [R.trianglesIn, at.buffer],
            [trianglesInB, bt.buffer],
            [R.trianglesOut, tout.buffer],
        ];
        k.kernel('vertices', shader, 'join_vertices_main', bindings);
        k.kernel('triangles', shader, 'join_triangles_main', bindings);
        return {
            update: () => {
                k.write({
                    a_vertices_slot: av.slot,
                    a_triangles_slot: at.slot,
                    b_vertices_slot: bv.slot,
                    b_triangles_slot: bt.slot,
                    vertices_slot: vout.slot,
                    triangles_slot: tout.slot,
                });
                transfer.update();
            },
            record: (frame) => {
                k.single(frame, 'set.joinGeometry.count', 'count');
                args.record(frame, {
                    counts: c.counts,
                    index: vout.slot,
                    workgroupSize: SET_GROUP,
                });
                args.record(frame, {
                    counts: c.counts,
                    index: tout.slot,
                    workgroupSize: SET_GROUP,
                });
                k.indirect(frame, 'set.joinGeometry.vertices', 'vertices', vout.slot);
                k.indirect(frame, 'set.joinGeometry.triangles', 'triangles', tout.slot);
                transfer.record(frame, 'set.joinGeometry');
            },
            dispose: () => {
                args.destroy();
                k.dispose();
            },
        };
    },
});

// ── Apagar por seleção ──────────────────────────────────────────────────────────────────────────────────────────────

/** Parâmetros de `set.deleteGeometry`: os registros de contagem da saída. */
export const DeleteParamsSchema = new StructSchema(
    'DeleteParams',
    { vertices_slot: FieldType.u32, triangles_slot: FieldType.u32 },
    uniform,
);

const deleteParams = params('delete_params', DeleteParamsSchema);
const deleteKept = words('delete_kept', 'read');
const deleteRemap = words('delete_remap', 'read_write');

/** A entrada `selection` de `set.deleteGeometry`: pronta, todos os elementos selecionados. */
export const deleteSelection: BindablePoint = Object.freeze({
    name: 'delete_selection',
    ready: wgslModule({
        name: 'delete_selection_ready',
        source: '// A regra pronta de `selection` do nó `set.deleteGeometry` (spec 049): todos selecionados.\nfn delete_selection(position: vec3f, normal: vec3f, uv: vec2f, index: u32) -> f32 {\n    return 1.0;\n}',
    }),
});
const deleteSelectionTarget = elementFieldTarget(
    'set.deleteGeometry.selection',
    'delete_selection_graph',
    'DeleteSelectionParams',
    'f32',
);

const deleteKeepPoint = wgslModule({
    name: 'set_delete_keep_point',
    source: deleteKeepPointSource,
    requires: [R.verticesIn, attributesLoad.point.ready, deleteSelection.ready],
    structs: [MeshVertexSchema],
});
const deleteKeepFace = wgslModule({
    name: 'set_delete_keep_face',
    source: deleteKeepFaceSource,
    requires: [R.verticesIn, R.trianglesIn, attributesLoad.face.ready, deleteSelection.ready],
    structs: [MeshVertexSchema, MeshTriangleSchema],
});
const deleteKeepRemapped = wgslModule({
    name: 'set_delete_keep_remapped',
    source: deleteKeepRemappedSource,
    requires: [R.trianglesIn, deleteRemap],
    structs: [MeshTriangleSchema],
});
const setDeleteVertices = wgslModule({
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
const setDeleteTriangles = wgslModule({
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
const setDeleteFaces = wgslModule({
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

const deleters = new Map<string, SetNodeDefinition>();

/**
 * `set.deleteGeometry`: apaga os elementos em que a regra `selection` passa de 0,5 (sem regra: todos). A regra recebe a
 * posição, a normal, a coordenada de textura, o índice e os atributos do elemento.
 *
 * - `'point'`: saem os vértices selecionados e as faces que usavam algum deles; os que ficam mantêm a ordem, e os
 *   índices das faces são refeitos.
 * - `'face'`: saem as faces selecionadas; os vértices são os da entrada, sem cópia (os que ficam sem face continuam
 *   na malha).
 *
 * Contagem da GPU, por compactação estável; os atributos dos elementos que ficam seguem com eles.
 */
export function deleteGeometry(domain: 'point' | 'face' = 'point'): SetNodeDefinition {
    const known = deleters.get(domain);
    if (known !== undefined) return known;
    const byPoint = domain === 'point';
    const node = defineSetNode({
        name: `set.deleteGeometry.${domain}`,
        inputs: {
            mesh: MESH,
            selection: setPointInput(deleteSelectionTarget, deleteSelection, 'delete_selection'),
        },
        outputs: { mesh: MESH },
        capacity: (c) => ({
            ...(byPoint ? { 'mesh.vertices': c.input('mesh', 'vertices') } : {}),
            'mesh.triangles': c.input('mesh', 'triangles'),
        }),
        counts: {
            ...(byPoint ? { 'mesh.vertices': 'gpu' as const } : {}),
            'mesh.triangles': 'gpu',
        },
        ...(byPoint ? {} : { shares: { 'mesh.vertices': 'mesh.vertices' } }),
        attributes: { remaps: ['mesh'] },
        create: (c) => {
            const k = new SetNodeKernels(c, DeleteParamsSchema);
            const [vin, tin] = [c.input('mesh', 'vertices'), c.input('mesh', 'triangles')];
            const [vout, tout] = [c.output('mesh', 'vertices'), c.output('mesh', 'triangles')];
            const transfer = new OriginTransfer(
                c,
                k,
                'mesh',
                ['mesh'],
                byPoint ? MESH.domains : { face: 'triangles' },
            );
            const args = new CountToArgs(c.work, { discriminator: `${c.id}:args` });
            args.prepare(c.counts, 2);
            const selection = (
                predicate: WgslModule,
            ): { shader: WgslModule; bindings: Bindings } => {
                const fused = fusedKernel(predicate, deleteSelection, c.point('selection'));
                const loaded = withAttributes(fused.shader, c, 'mesh', domain);
                return { shader: loaded.shader, bindings: [...fused.bindings, ...loaded.bindings] };
            };
            /** Uma compactação estável dos elementos de `input`, com a contagem aceita no registro `output`. */
            const compact = (
                name: string,
                predicate: WgslModule,
                bindings: Bindings,
                input: { capacity: number; slot: number },
                output: { capacity: number; slot: number },
            ) => {
                const list = k.storage(`${name}_list`, input.capacity * 4);
                const counter = k.storage(`${name}_accepted`, AtomicAllocCounterSchema.stride);
                const accepted = k.uniform(`${name}_accepted_params`, SetAcceptedParamsSchema);
                const compaction = new Compaction(c.work, {
                    discriminator: `${c.id}:${name}`,
                    predicate,
                    capacity: input.capacity,
                    stable: true,
                    inputCapacity: input.capacity,
                    bindings: new Map(bindings),
                });
                compaction.prepare(list, counter, 1, c.counts);
                k.kernel(`${name}_accepted`, setAccepted, 'set_accepted_main', [
                    [R.acceptedParams, accepted],
                    [R.accepted, counter],
                    [R.countsWrite, c.counts],
                ]);
                return {
                    list,
                    compaction,
                    update: () => {
                        k.writeTo(accepted, SetAcceptedParamsSchema, {
                            slot: output.slot,
                            capacity: output.capacity,
                        });
                    },
                    record: (frame: Parameters<typeof compaction.record>[0]) => {
                        compaction.record(frame, {
                            count: { counts: c.counts, index: input.slot },
                            out: list,
                            counter,
                        });
                        k.single(frame, `set.deleteGeometry.${name}.accepted`, `${name}_accepted`);
                        args.record(frame, {
                            counts: c.counts,
                            index: output.slot,
                            workgroupSize: SET_GROUP,
                        });
                    },
                };
            };
            const base: Bindings = [
                [deleteParams, k.params],
                [R.countsRead, c.counts],
            ];
            const remap = byPoint ? k.storage('remap', vin.capacity * 4) : undefined;
            let vertices: ReturnType<typeof compact> | undefined;
            let faces: ReturnType<typeof compact>;
            if (remap !== undefined) {
                const keep = selection(deleteKeepPoint);
                vertices = compact(
                    'vertices',
                    keep.shader,
                    [...keep.bindings, [R.verticesIn, vin.buffer]],
                    vin,
                    vout,
                );
                const moved = transfer.bind(setDeleteVertices, 'point');
                k.kernel('vertices', moved.shader, 'delete_vertices_main', [
                    ...base,
                    ...moved.bindings,
                    [R.verticesIn, vin.buffer],
                    [R.verticesOut, vout.buffer],
                    [deleteKept, vertices.list],
                    [deleteRemap, remap],
                ]);
                faces = compact(
                    'triangles',
                    deleteKeepRemapped,
                    [
                        [R.trianglesIn, tin.buffer],
                        [deleteRemap, remap],
                    ],
                    tin,
                    tout,
                );
                const written = transfer.bind(setDeleteTriangles, 'face');
                k.kernel('triangles', written.shader, 'delete_triangles_main', [
                    ...base,
                    ...written.bindings,
                    [R.trianglesIn, tin.buffer],
                    [R.trianglesOut, tout.buffer],
                    [deleteKept, faces.list],
                    [deleteRemap, remap],
                ]);
            } else {
                const keep = selection(deleteKeepFace);
                faces = compact(
                    'triangles',
                    keep.shader,
                    [...keep.bindings, [R.verticesIn, vin.buffer], [R.trianglesIn, tin.buffer]],
                    tin,
                    tout,
                );
                const written = transfer.bind(setDeleteFaces, 'face');
                k.kernel('triangles', written.shader, 'delete_faces_main', [
                    ...base,
                    ...written.bindings,
                    [R.trianglesIn, tin.buffer],
                    [R.trianglesOut, tout.buffer],
                    [deleteKept, faces.list],
                ]);
            }
            return {
                update: () => {
                    k.write({ vertices_slot: vout.slot, triangles_slot: tout.slot });
                    vertices?.update();
                    faces.update();
                    transfer.update();
                },
                record: (frame) => {
                    if (vertices !== undefined && remap !== undefined) {
                        frame.clear(remap);
                        vertices.record(frame);
                        k.indirect(frame, 'set.deleteGeometry.vertices', 'vertices', vout.slot);
                    }
                    faces.record(frame);
                    k.indirect(frame, 'set.deleteGeometry.triangles', 'triangles', tout.slot);
                    transfer.record(frame, 'set.deleteGeometry');
                },
                dispose: () => {
                    vertices?.compaction.destroy();
                    faces.compaction.destroy();
                    args.destroy();
                    k.dispose();
                },
            };
        },
    });
    deleters.set(domain, node);
    return node;
}

// ── Subdividir ──────────────────────────────────────────────────────────────────────────────────────────────────────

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

const subdivideParams = params('subdivide', SubdivideParamsSchema);
const subdivideTable = words('subdivide_table', 'read_write', 'atomic<u32>');
const subdivideOwner = words('subdivide_owner', 'read_write');
const subdivideOwnerRead = words('subdivide_owner', 'read');
const subdivideList = words('subdivide_list', 'read');
const subdivideEdgeVertex = words('subdivide_edge_vertex', 'read_write');
const subdivideRecords = wgslResource({
    name: 'subdivide_records',
    binding: { storage: 'read_write' },
    type: { schema: SetCountSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

const subdivideEdge = wgslModule({
    name: 'set_subdivide_edge',
    source: subdivideEdgeSource,
    requires: [R.trianglesIn],
    structs: [MeshTriangleSchema],
});
const setSubdivideEdges = wgslModule({
    name: 'set_subdivide_edges',
    source: subdivideEdgesSource,
    requires: [setCommon, setCount, subdivideParams, subdivideEdge, subdivideTable, subdivideOwner],
    structs: [SubdivideParamsSchema],
});
const subdivideKeep = wgslModule({
    name: 'set_subdivide_keep',
    source: subdivideKeepSource,
    requires: [subdivideOwnerRead],
});
const setSubdivideCount = wgslModule({
    name: 'set_subdivide_count',
    source: subdivideCountSource,
    requires: [subdivideParams, R.countsWrite, subdivideRecords, R.accepted],
    structs: [SubdivideParamsSchema, SetCountSchema, AtomicAllocCounterSchema],
});
const setSubdivide = wgslModule({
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

/** O tamanho da tabela das arestas: a potência de dois a partir do dobro das arestas (3 por triângulo). */
export function subdivideTableSize(triangles: number): number {
    let size = 16;
    while (size < 6 * triangles) size *= 2;
    return size;
}

/**
 * `set.subdivide`: cada triângulo vira quatro, pelo ponto médio das arestas (um nível; para mais, encadeie). Os vértices
 * da entrada ficam nos mesmos índices; depois vem um vértice por aresta — a aresta partilhada por dois triângulos ganha
 * um vértice só, achada por tabela hash na GPU. O vértice novo fica no meio dos dois da aresta (posição, coordenada de
 * textura e atributos pela média; a normal pela soma normalizada). A malha não muda de forma: para arredondar, mova os
 * vértices depois (`set.setPosition`).
 *
 * Determinística: os vértices novos vêm na ordem da primeira aresta (3 · triângulo + lado) de cada par. Capacidade:
 * vértices + 3 · triângulos, e 4 · triângulos.
 */
export const subdivide = defineSetNode({
    name: 'set.subdivide',
    inputs: { mesh: MESH },
    outputs: { mesh: MESH },
    capacity: (c) => ({
        'mesh.vertices': c.input('mesh', 'vertices') + 3 * c.input('mesh', 'triangles'),
        'mesh.triangles': 4 * c.input('mesh', 'triangles'),
    }),
    counts: { 'mesh.vertices': 'gpu', 'mesh.triangles': 'gpu' },
    attributes: { remaps: ['mesh'] },
    create: (c) => {
        const k = new SetNodeKernels(c, SubdivideParamsSchema);
        const [vin, tin] = [c.input('mesh', 'vertices'), c.input('mesh', 'triangles')];
        const [vout, tout] = [c.output('mesh', 'vertices'), c.output('mesh', 'triangles')];
        const edges = 3 * tin.capacity;
        const tableSize = subdivideTableSize(tin.capacity);
        const table = k.storage('table', tableSize * 4);
        const owner = k.storage('owner', edges * 4);
        const edgeVertex = k.storage('edge_vertex', edges * 4);
        const list = k.storage('list', edges * 4);
        const counter = k.storage('accepted', AtomicAllocCounterSchema.stride);
        const records = k.records('edges', SetCountSchema.stride);
        const transfer = new OriginTransfer(c, k, 'mesh', ['mesh'], MESH.domains);
        const args = new CountToArgs(c.work, { discriminator: `${c.id}:args` });
        // Três conversões por gravação: o registro das arestas e os dois da saída.
        args.prepare(records, 3);
        args.prepare(c.counts, 3);
        const compaction = new Compaction(c.work, {
            discriminator: `${c.id}:compact`,
            predicate: subdivideKeep,
            capacity: edges,
            stable: true,
            inputCapacity: edges,
            bindings: new Map([[subdivideOwnerRead, owner]]),
        });
        compaction.prepare(list, counter, 1, records);
        const counts: Bindings = [
            [subdivideParams, k.params],
            [R.countsWrite, c.counts],
            [subdivideRecords, records],
            [R.accepted, counter],
        ];
        k.kernel('edges_count', setSubdivideCount, 'subdivide_edges_count_main', counts);
        k.kernel('vertices_count', setSubdivideCount, 'subdivide_vertices_count_main', counts);
        const hashing: Bindings = [
            [subdivideParams, k.params],
            [R.countsRead, c.counts],
            [R.trianglesIn, tin.buffer],
            [subdivideTable, table],
            [subdivideOwner, owner],
        ];
        k.kernel('insert', setSubdivideEdges, 'subdivide_insert_main', hashing);
        k.kernel('owner', setSubdivideEdges, 'subdivide_owner_main', hashing);
        const { shader, bindings: origin } = transfer.bind(setSubdivide, 'point', 'face');
        const writing: Bindings = [
            [subdivideParams, k.params],
            [R.countsRead, c.counts],
            ...origin,
            [R.verticesIn, vin.buffer],
            [R.trianglesIn, tin.buffer],
            [R.verticesOut, vout.buffer],
            [R.trianglesOut, tout.buffer],
            [subdivideList, list],
            [subdivideOwnerRead, owner],
            [subdivideEdgeVertex, edgeVertex],
        ];
        k.kernel('vertices', shader, 'subdivide_vertices_main', writing);
        k.kernel('triangles', shader, 'subdivide_triangles_main', writing);
        return {
            update: () => {
                k.write({
                    vertices_in_slot: vin.slot,
                    triangles_in_slot: tin.slot,
                    vertices_slot: vout.slot,
                    triangles_slot: tout.slot,
                    table_mask: tableSize - 1,
                });
                transfer.update();
            },
            record: (frame) => {
                frame.clear(table);
                k.single(frame, 'set.subdivide.edgesCount', 'edges_count');
                args.record(frame, { counts: records, index: 0, workgroupSize: SET_GROUP });
                args.record(frame, {
                    counts: c.counts,
                    index: tout.slot,
                    workgroupSize: SET_GROUP,
                });
                k.indirect(frame, 'set.subdivide.insert', 'insert', tin.slot);
                k.indirect(frame, 'set.subdivide.owner', 'owner', tin.slot);
                compaction.record(frame, {
                    count: { counts: records, index: 0 },
                    out: list,
                    counter,
                });
                k.single(frame, 'set.subdivide.verticesCount', 'vertices_count');
                args.record(frame, {
                    counts: c.counts,
                    index: vout.slot,
                    workgroupSize: SET_GROUP,
                });
                k.indirect(frame, 'set.subdivide.vertices', 'vertices', vout.slot);
                k.indirect(frame, 'set.subdivide.triangles', 'triangles', tout.slot);
                transfer.record(frame, 'set.subdivide');
            },
            dispose: () => {
                compaction.destroy();
                args.destroy();
                k.dispose();
            },
        };
    },
});

// ── Malha em pontos ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Parâmetros de `set.meshToPoints`: o registro de contagem dos elementos (vértices ou triângulos). */
export const MeshToPointsParamsSchema = new StructSchema(
    'MeshToPointsParams',
    { elements_slot: FieldType.u32 },
    uniform,
);

const meshToPointsParams = params('mesh_to_points', MeshToPointsParamsSchema);
const setMeshToPoints = wgslModule({
    name: 'set_mesh_to_points',
    source: meshToPointsSource,
    requires: [setCommon, setCount, meshToPointsParams, R.verticesIn, R.pointsOut],
    structs: [MeshToPointsParamsSchema, MeshVertexSchema, SetPointSchema],
});
const setMeshFacesToPoints = wgslModule({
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

const converters = new Map<string, SetNodeDefinition>();

/**
 * `set.meshToPoints`: a malha como nuvem de pontos.
 *
 * - `'vertices'`: um ponto por vértice (posição e normal), com os atributos por ponto da malha, sem cópia.
 * - `'faces'`: um ponto no centro de cada triângulo, com a normal da face; os atributos por ponto são a média dos
 *   dos três vértices.
 *
 * Contagem igual à dos vértices ou à dos triângulos.
 */
export function meshToPoints(mode: 'vertices' | 'faces' = 'vertices'): SetNodeDefinition {
    const known = converters.get(mode);
    if (known !== undefined) return known;
    const elements = mode === 'vertices' ? 'vertices' : 'triangles';
    const node = defineSetNode({
        name: `set.meshToPoints.${mode}`,
        inputs: { mesh: MESH },
        outputs: { points: POINTS },
        capacity: (c) => ({ 'points.points': c.input('mesh', elements) }),
        counts: { 'points.points': { same: `mesh.${elements}` } },
        attributes: mode === 'faces' ? { remaps: ['points'] } : {},
        create: (c) => {
            const k = new SetNodeKernels(c, MeshToPointsParamsSchema);
            const source = c.input('mesh', elements);
            const base: Bindings = [
                [meshToPointsParams, k.params],
                [R.countsRead, c.counts],
                [R.verticesIn, c.input('mesh', 'vertices').buffer],
                [R.pointsOut, c.output('points', 'points').buffer],
            ];
            let transfer: OriginTransfer | undefined;
            if (mode === 'vertices') {
                k.kernel('points', setMeshToPoints, 'mesh_to_points_vertices_main', base);
            } else {
                transfer = new OriginTransfer(c, k, 'points', ['mesh'], POINTS.domains);
                const { shader, bindings } = transfer.bind(setMeshFacesToPoints, 'point');
                k.kernel('points', shader, 'mesh_to_points_faces_main', [
                    ...base,
                    ...bindings,
                    [R.trianglesIn, c.input('mesh', 'triangles').buffer],
                ]);
            }
            return {
                update: () => {
                    k.write({ elements_slot: source.slot });
                    transfer?.update();
                },
                record: (frame) => {
                    k.indirect(frame, 'set.meshToPoints', 'points', source.slot);
                    transfer?.record(frame, 'set.meshToPoints');
                },
                dispose: () => {
                    k.dispose();
                },
            };
        },
    });
    converters.set(mode, node);
    return node;
}
