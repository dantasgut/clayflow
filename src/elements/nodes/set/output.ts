import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { AttributeLayout } from '../../../scene/graph/AttributeLayout';
import { defineSetNode, type SetNodeDefinition } from '../../../scene/graph/SetNode';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import type { AttributeChannel, AttributeChannels } from '../../geometry/AttributeChannels';
import { VertexAttributesSchema } from '../../geometry/VertexAttributesSchema';
import { setCount } from '../../gpu/compute/shaders';
import { attributeBuffer } from './attributeShaders';
import { MeshVertexSchema } from '../../geometry/MeshVertexSchema';
import { MESH, MeshOutputParamsSchema, POINTS, PointsOutputParamsSchema } from './schemas';
import { setCommon, setMeshOutput, setPointsOutput, setResources as R } from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// Nós de saída (spec 031, R10): escrevem o conjunto no Resource alvo do grafo — a `GraphGeometry` da entidade, cujos
// descritores o `GraphFlow` possui — e o desenho segue pelo caminho existente (forward e sombra, registro indireto).

/** Índice `uint32` dos descritores `indices` e `wireEdges` (uma aresta = dois índices). */
const index = Uint32Array.BYTES_PER_ELEMENT;

/**
 * `set.meshOutput`: a malha na `GraphGeometry` alvo — vértices copiados (até a capacidade do alvo), índices dos
 * triângulos (os além da contagem, ou com vértice além dos copiados, degenerados (0, 0, 0): sem
 * `indirect-first-instance` o desenho é direto pela capacidade), arestas de arame (a, b), (b, c), (c, a) por triângulo
 * quando o alvo tem `wireEdges` (zeradas além da contagem) e o registro indireto: byte 0, triângulos · 3 índices;
 * byte 20, arestas · 6 vértices. Sem alvo (entidade sem `GraphGeometry`), não grava nada.
 */
export const meshOutput = defineMeshOutput(undefined);

const withAttributes = new Map<string, SetNodeDefinition>();

/**
 * `set.meshOutput` com atributos (spec 049): além da malha, grava no alvo os atributos por ponto dos canais `channels`
 * (os de `attributeChannels(...)`, os mesmos dados à `GraphGeometry`), para o material lê-los interpolados
 * (`channels.input(nome)`). Os atributos têm de ter sido guardados antes no grafo, com o mesmo tipo. Verdadeiro ou
 * falso e inteiros chegam ao material como número.
 */
export function meshOutputWith(channels: AttributeChannels): SetNodeDefinition {
    const key = channels.list.map((c) => `.${c.name}.${c.type}`).join('');
    let node = withAttributes.get(key);
    if (node === undefined) {
        node = defineMeshOutput(channels);
        withAttributes.set(key, node);
    }
    return node;
}

/** Parâmetros da gravação dos atributos por vértice no alvo. */
export const MeshAttributesParamsSchema = new StructSchema(
    'MeshAttributesParams',
    { vertices_slot: FieldType.u32, first: FieldType.u32, capacity: FieldType.u32 },
    { addressSpace: 'uniform' },
);

const attributesParams = wgslResource({
    name: 'mesh_attributes',
    binding: { uniform: true },
    type: { schema: MeshAttributesParamsSchema },
    frequency: 'stage',
    provider: 'private',
});
const targetAttributes = wgslResource({
    name: 'target_attributes',
    binding: { storage: 'read_write' },
    type: { schema: VertexAttributesSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

const packers = new Map<string, { shader: WgslModule; input: WgslResource }>();

/** O programa gerado que põe os atributos dos canais no registro por vértice do alvo. */
function packKernel(channels: AttributeChannels, layout: AttributeLayout) {
    const schema = layout.schema('point')!;
    const key = `${schema.name}:${channels.list.map((c) => `${c.name}@${c.half}${c.first}`).join()}`;
    let packer = packers.get(key);
    if (packer === undefined) {
        const input = attributeBuffer(schema, 'point', 'in');
        const value = (c: AttributeChannel): string =>
            c.type === 'bool'
                ? `f32(a.${c.name} != 0u)`
                : c.type === 'i32'
                  ? `f32(a.${c.name})`
                  : `a.${c.name}`;
        const source = [
            '// Nó `set.meshOutput` com atributos (spec 049): os atributos por ponto dos canais, de cada vértice, no registro',
            '// por vértice do alvo (a partir do primeiro slot da entidade no pool). Gerado do layout do grafo e dos canais.',
            '@compute @workgroup_size(SCAN_GROUP)',
            'fn mesh_attributes_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {',
            '    let i = set_invocation(gid, nwg);',
            '    if (i >= min(set_count_level(mesh_attributes.vertices_slot, 0u), mesh_attributes.capacity)) { return; }',
            `    let a = ${input.name}[i];`,
            '    var o: VertexAttributes;',
            ...channels.list.map(
                (c) =>
                    `    o.${'ab'[c.half]}.${'xyzw'.slice(c.first, c.first + c.size)} = ${value(c)};`,
            ),
            '    target_attributes[mesh_attributes.first + i] = o;',
            '}',
        ].join('\n');
        packer = {
            input,
            shader: wgslModule({
                name: `set_mesh_attributes_${key.replace(/[^A-Za-z0-9_]/g, '_')}`,
                source,
                requires: [setCommon, setCount, attributesParams, input, targetAttributes],
                structs: [MeshAttributesParamsSchema, schema, VertexAttributesSchema],
            }),
        };
        packers.set(key, packer);
    }
    return packer;
}

function defineMeshOutput(channels: AttributeChannels | undefined): SetNodeDefinition {
    return defineSetNode({
        name: `set.meshOutput${channels === undefined ? '' : `.attributes${channels.list.map((c) => `.${c.name}.${c.type}`).join('')}`}`,
        inputs: { mesh: MESH },
        attributes: {
            reads: (channels?.list ?? []).map((c) => ({
                name: c.name,
                domain: 'point' as const,
                type: c.type,
            })),
        },
        create: (c) => {
            const k = new SetNodeKernels(c, MeshOutputParamsSchema);
            const vin = c.input('mesh', 'vertices');
            const tin = c.input('mesh', 'triangles');
            const vertices = c.target('vertices');
            const indices = c.target('indices');
            const indirect = c.target('indirect');
            const edges = c.target('wireEdges') ?? k.storage('no_edges', 16);
            const vertexCapacity =
                vertices === undefined
                    ? 0
                    : Math.floor(vertices.byteSize / MeshVertexSchema.stride);
            const triangleCapacity =
                indices === undefined ? 0 : Math.floor(indices.byteSize / (3 * index));
            const edgeCapacity =
                c.target('wireEdges') === undefined ? 0 : Math.floor(edges.byteSize / (2 * index));
            const ready = vertices !== undefined && indices !== undefined && indirect !== undefined;
            if (ready) {
                k.kernel('output', setMeshOutput, 'mesh_output_main', [
                    [R.meshOutput, k.params],
                    [R.countsRead, c.counts],
                    [R.trianglesIn, tin.buffer],
                    [R.targetIndices, indices],
                    [R.targetEdges, edges],
                    [R.targetIndirect, indirect],
                ]);
            }
            const copied = Math.min(vin.capacity, vertexCapacity);
            // Os atributos por vértice (spec 049): o pool do alvo, a partir do primeiro slot da entidade.
            const pool = channels === undefined ? undefined : c.targetPool('attributes');
            const attributes = c.attributes('input', 'mesh', 'point');
            const packs =
                ready && channels !== undefined && pool !== undefined && attributes !== undefined;
            const packParams = packs
                ? k.uniform('attributes', MeshAttributesParamsSchema)
                : undefined;
            if (packs && packParams !== undefined) {
                const packer = packKernel(channels, c.layout);
                k.kernel('attributes', packer.shader, 'mesh_attributes_main', [
                    [attributesParams, packParams],
                    [R.countsRead, c.counts],
                    [packer.input, attributes.buffer],
                    [targetAttributes, pool.buffer],
                ]);
            }
            return {
                update: () => {
                    if (packParams !== undefined && pool !== undefined)
                        k.writeTo(packParams, MeshAttributesParamsSchema, {
                            vertices_slot: vin.slot,
                            first: pool.first,
                            capacity: copied,
                        });
                    k.write({
                        vertices_slot: vin.slot,
                        triangles_slot: tin.slot,
                        vertex_capacity: copied,
                        triangle_capacity: triangleCapacity,
                        edge_capacity: edgeCapacity,
                    });
                },
                record: (frame) => {
                    if (!ready) return;
                    // A fatia atual da série dos vértices (spec 043), buscada no quadro: o anúncio da gravação a girou.
                    const target = c.target('vertices') ?? vertices;
                    frame.copy(vin.buffer, target, copied * MeshVertexSchema.stride);
                    k.direct(
                        frame,
                        'set.meshOutput',
                        'output',
                        Math.max(1, triangleCapacity, Math.ceil(edgeCapacity / 3)),
                    );
                    if (packs)
                        k.indirect(frame, 'set.meshOutput.attributes', 'attributes', vin.slot);
                },
                dispose: () => {
                    k.dispose();
                },
                // A malha que chega contra o que cabe no alvo (spec 049, FR-028): o que passa não é gravado.
                limits: () =>
                    ready
                        ? [
                              { name: 'vertices', slot: vin.slot, capacity: vertexCapacity },
                              { name: 'triangles', slot: tin.slot, capacity: triangleCapacity },
                          ]
                        : [],
            };
        },
    });
}

/**
 * `set.pointsOutput`: os pontos como vértices da `GraphGeometry` alvo (posição, normal, uv 0) para o desenho por
 * sprites (`PointSpriteMaterial`: um quad por vértice da capacidade). Os vértices além da contagem vão para fora do
 * volume desenhável (|p| ≥ 1e30, descartados pelo sprite); índices zerados e registro indireto vazio.
 */
export const pointsOutput = defineSetNode({
    name: 'set.pointsOutput',
    inputs: { points: POINTS },
    create: (c) => {
        const k = new SetNodeKernels(c, PointsOutputParamsSchema);
        const pin = c.input('points', 'points');
        const vertices = c.target('vertices');
        const indices = c.target('indices');
        const indirect = c.target('indirect');
        const vertexCapacity =
            vertices === undefined ? 0 : Math.floor(vertices.byteSize / MeshVertexSchema.stride);
        const indexCapacity = indices === undefined ? 0 : Math.floor(indices.byteSize / index);
        const ready = vertices !== undefined && indices !== undefined && indirect !== undefined;
        if (ready) {
            k.kernel('output', setPointsOutput, 'points_output_main', [
                [R.pointsOutput, k.params],
                [R.countsRead, c.counts],
                [R.pointsIn, pin.buffer],
                // A fatia atual da série dos vértices (spec 043), que o bind group acompanha.
                [R.targetVertices, c.targetSource('vertices') ?? vertices],
                [R.targetIndices, indices],
                [R.targetIndirect, indirect],
            ]);
        }
        return {
            update: () => {
                k.write({
                    points_slot: pin.slot,
                    vertex_capacity: vertexCapacity,
                    index_capacity: indexCapacity,
                });
            },
            record: (frame) => {
                if (!ready) return;
                k.direct(
                    frame,
                    'set.pointsOutput',
                    'output',
                    Math.max(1, vertexCapacity, indexCapacity),
                );
            },
            dispose: () => {
                k.dispose();
            },
        };
    },
});
