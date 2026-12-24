import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import {
    attributeFieldType,
    type AttributeDomain,
    type AttributeLayout,
    type AttributeSpec,
    type AttributeType,
} from '../../../scene/graph/AttributeLayout';
import { attributeTag } from '../../../scene/graph/compileSetGraph';
import { defineNode, type NodeDefinition } from '../../../scene/graph/NodeDefinition';
import {
    defineSetNode,
    setPointInput,
    type PointTarget,
    type SetNodeDefinition,
} from '../../../scene/graph/SetNode';
import { bindPoints, type BindablePoint } from '../../../scene/shaders/bindPoints';
import {
    attributeBuffer,
    attributesLoader,
    attributeVariable,
    attributeVariableName,
    storeConversion as store,
    VALUE_TYPE,
    ZERO,
} from './attributeShaders';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { POINT_PARAMS } from '../../../scene/shaders/WgslPoint';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import type { BindingSource } from '../../../scene/flows/FlowBinding';
import { MeshVertexSchema } from '../../geometry/MeshVertexSchema';
import { fixedPoint, setCount } from '../../gpu/compute/shaders';
import { cellNeighborBindings } from './cellNeighbor';
import {
    CELLS,
    CellGridSchema,
    SetCellSchema,
    INSTANCES,
    MESH,
    MeshTriangleSchema,
    POINTS,
    SetInstanceSchema,
    SetPointSchema,
} from './schemas';
import { cellFrame, setCommon, setResources as R } from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// Atributos com nome na geometria de um grafo (spec 049, US1): ler um atributo numa regra e guardar o valor de uma
// regra como atributo. O registro de cada domínio é gerado pelo layout do grafo (`AttributeLayout`), então os programas
// daqui são gerados por layout: o que carrega os atributos do elemento nas variáveis que as regras leem, e o do nó que
// guarda.

const readers = new Map<string, NodeDefinition>();

/**
 * O nó de ponto que lê o atributo `name` (spec 049, FR-002, FR-009): numa regra de um nó de geometria, o valor do
 * elemento em que a regra é avaliada. A marca do nó diz ao compilador do grafo o que é lido; ele recusa a leitura de
 * um atributo que nenhum nó antes guardou, ou com outro tipo.
 */
export function attribute(
    name: string,
    type: AttributeType,
    domain: AttributeDomain = 'point',
): NodeDefinition {
    const key = `${domain}:${name}:${type}`;
    let node = readers.get(key);
    if (node === undefined) {
        const variable = attributeVariableName(domain, name);
        const fn = `read_${variable}`;
        node = defineNode({
            name: `input.attribute.${domain}.${name}.${type}`,
            outputs: { value: VALUE_TYPE[type] },
            code: wgslModule({
                name: `${fn}_${VALUE_TYPE[type]}`,
                source: `fn ${fn}() -> ${VALUE_TYPE[type]} { return ${variable}; }`,
                requires: [attributeVariable(domain, name, type)],
            }),
            fn,
            tags: [attributeTag(domain, name, type)],
        });
        readers.set(key, node);
    }
    return node;
}

/** Parâmetros do nó que guarda um atributo: o registro de contagem dos elementos do domínio. */
export const StoreAttributeParamsSchema = new StructSchema(
    'StoreAttributeParams',
    { elements_slot: FieldType.u32 },
    { addressSpace: 'uniform' },
);

const storeParams = wgslResource({
    name: 'store_attribute',
    binding: { uniform: true },
    type: { schema: StoreAttributeParamsSchema },
    frequency: 'stage',
    provider: 'private',
});

/**
 * A geometria em que um atributo é guardado: a malha (por ponto ou por face), a nuvem de pontos (por ponto) ou as cópias
 * (por cópia) ou o campo em grade (por célula, spec 050).
 */
export type AttributeCarrier = 'mesh' | 'points' | 'instances' | 'cells';

/**
 * O contexto do elemento `i` de cada (geometria, domínio): a posição, a normal e a coordenada de textura que a regra
 * recebe. Por face: o centro, a normal da face ((b − a) × (c − a), unitária; zero na face degenerada) e a média.
 */
export const ELEMENT_CONTEXT: Readonly<
    Record<
        string,
        { code: string; requires: readonly WgslModule[]; structs: readonly StructSchema[] }
    >
> = Object.freeze({
    'mesh.point': {
        code: [
            '    let m = mesh_vertices_in[i];',
            '    let position = vec3f(m.px, m.py, m.pz);',
            '    let normal = vec3f(m.nx, m.ny, m.nz);',
            '    let uv = vec2f(m.u, m.v);',
        ].join('\n'),
        requires: [R.verticesIn],
        structs: [MeshVertexSchema],
    },
    'mesh.face': {
        code: [
            '    let t = mesh_triangles_in[i];',
            '    let va = mesh_vertices_in[t.a];',
            '    let vb = mesh_vertices_in[t.b];',
            '    let vc = mesh_vertices_in[t.c];',
            '    let pa = vec3f(va.px, va.py, va.pz);',
            '    let pb = vec3f(vb.px, vb.py, vb.pz);',
            '    let pc = vec3f(vc.px, vc.py, vc.pz);',
            '    let position = (pa + pb + pc) / 3.0;',
            '    let across = cross(pb - pa, pc - pa);',
            '    let area = length(across);',
            '    var normal = vec3f(0.0);',
            '    if (area > 0.0) { normal = across / area; }',
            '    let uv = (vec2f(va.u, va.v) + vec2f(vb.u, vb.v) + vec2f(vc.u, vc.v)) / 3.0;',
        ].join('\n'),
        requires: [R.verticesIn, R.trianglesIn],
        structs: [MeshVertexSchema, MeshTriangleSchema],
    },
    'instances.instance': {
        code: [
            '    let m = set_instances_in[i];',
            '    let position = vec3f(m.px, m.py, m.pz);',
            '    let rotation = vec4f(m.rx, m.ry, m.rz, m.rw);',
            '    // O eixo +y da cópia girado pela rotação dela.',
            '    let turned = 2.0 * cross(rotation.xyz, vec3f(0.0, 1.0, 0.0));',
            '    let normal = vec3f(0.0, 1.0, 0.0) + rotation.w * turned + cross(rotation.xyz, turned);',
            '    let uv = vec2f(0.0);',
        ].join('\n'),
        requires: [R.instancesIn],
        structs: [SetInstanceSchema],
    },
    // A amostra de um campo em grade (spec 050): o ponto dela no plano y = 0, a normal +y e, como coordenada de
    // textura, a posição na grade em [0, 1]². O nível, a coluna, a linha e o tamanho da grade ficam à mão das
    // leituras das vizinhas.
    'cells.cell': {
        code: [
            '    let layer = cell_grid_in[0].width * cell_grid_in[0].height;',
            '    cell_level = i / layer;',
            '    cell_base = cell_level * layer;',
            '    let grid = cell_grid_in[cell_level];',
            '    // O nível que não mudou de lugar desde a última gravação fica como está.',
            '    if (grid.fresh == 0u) { return; }',
            '    let within = i - cell_base;',
            '    cell_extent = vec2i(i32(grid.width), i32(grid.height));',
            '    cell_size = grid.cell;',
            '    cell_coord = vec2i(i32(within % grid.width), i32(within / grid.width));',
            '    let position = vec3f(grid.origin_x + f32(cell_coord.x) * grid.cell, 0.0, grid.origin_z + f32(cell_coord.y) * grid.cell);',
            '    let normal = vec3f(0.0, 1.0, 0.0);',
            '    let uv = vec2f(cell_coord) / vec2f(max(cell_extent - vec2i(1), vec2i(1)));',
        ].join('\n'),
        requires: [R.cellGridIn, cellFrame],
        structs: [CellGridSchema, SetCellSchema],
    },
    'points.point': {
        code: [
            '    let m = set_points_in[i];',
            '    let position = vec3f(m.px, m.py, m.pz);',
            '    let normal = vec3f(m.nx, m.ny, m.nz);',
            '    let uv = vec2f(0.0);',
        ].join('\n'),
        requires: [R.pointsIn],
        structs: [SetPointSchema],
    },
});

/** O alvo da regra de um elemento: `fn(position, normal, uv, index) -> tipo`, mais os parâmetros do grafo ligado. */
export function elementFieldTarget(
    name: string,
    fn: string,
    alias: string,
    returns: string,
): PointTarget {
    return Object.freeze({
        name,
        required: {
            name: fn,
            params: ['vec3f', 'vec3f', 'vec2f', 'u32', POINT_PARAMS],
            returns,
            names: ['position', 'normal', 'uv', 'index', 'data'],
        },
        context: 'compute' as const,
        paramsAlias: alias,
    });
}

const valuePoints = new Map<string, { at: BindablePoint; target: PointTarget }>();

/** A entrada `value` do nó que guarda, por tipo do valor: pronta, devolve o valor nulo. */
function storeValue(wgsl: string): { at: BindablePoint; target: PointTarget } {
    let entry = valuePoints.get(wgsl);
    if (entry === undefined) {
        entry = {
            at: Object.freeze({
                name: `store_attribute_value_${wgsl}`,
                ready: wgslModule({
                    name: `store_attribute_value_${wgsl}_ready`,
                    source: `// A regra pronta do valor guardado (${wgsl}): o valor nulo (spec 049).\nfn store_attribute_value(position: vec3f, normal: vec3f, uv: vec2f, index: u32) -> ${wgsl} {\n    return ${ZERO[wgsl]!};\n}`,
                }),
            }),
            target: elementFieldTarget(
                `set.storeAttribute.value.${wgsl}`,
                `store_attribute_value_${wgsl}_graph`,
                `StoreAttributeValueParams_${wgsl}`,
                wgsl,
            ),
        };
        valuePoints.set(wgsl, entry);
    }
    return entry;
}

const kernels = new Map<string, WgslModule>();

/** O programa gerado do nó que guarda `spec` na geometria `carrier`, para o layout de registro `schema`. */
function storeKernel(
    spec: AttributeSpec,
    carrier: AttributeCarrier,
    layout: AttributeLayout,
): { shader: WgslModule; attributesIn: WgslResource; attributesOut: WgslResource } {
    const schema = layout.schema(spec.domain)!;
    const loader = attributesLoader(layout, spec.domain)!;
    const out = attributeBuffer(schema, spec.domain, 'out');
    const key = `${schema.name}:${carrier}:${spec.domain}:${spec.name}:${spec.type}`;
    let shader = kernels.get(key);
    if (shader === undefined) {
        const context = ELEMENT_CONTEXT[`${carrier}.${spec.domain}`]!;
        const value = storeValue(VALUE_TYPE[spec.type]);
        const source = [
            `// Nó \`set.storeAttribute\` (spec 049): o atributo '${spec.name}' (${spec.domain}) de cada elemento recebe o valor da`,
            '// regra `value`, avaliada com a posição, a normal, a coordenada de textura, o índice e os atributos do elemento;',
            '// os outros atributos do domínio seguem iguais. Gerado do layout do grafo.',
            '@compute @workgroup_size(SCAN_GROUP)',
            'fn store_attribute_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {',
            '    let i = set_invocation(gid, nwg);',
            '    if (i >= set_count_level(store_attribute.elements_slot, 0u)) { return; }',
            `    set_load_${spec.domain}_attributes(i);`,
            context.code,
            `    var a = ${loader.resource.name}[i];`,
            `    a.${spec.name} = ${store(spec.type, 'store_attribute_value(position, normal, uv, i)')};`,
            `    ${out.name}[i] = a;`,
            '}',
        ].join('\n');
        shader = wgslModule({
            name: `set_store_attribute_${key.replace(/[^A-Za-z0-9_]/g, '_')}`,
            source,
            requires: [
                setCommon,
                setCount,
                loader.module,
                value.at.ready,
                storeParams,
                ...context.requires,
                out,
            ],
            structs: [StoreAttributeParamsSchema, schema, ...context.structs],
        });
        kernels.set(key, shader);
    }
    return { shader, attributesIn: loader.resource, attributesOut: out };
}

const stores = new Map<string, SetNodeDefinition>();

/**
 * `set.storeAttribute`: guarda o valor de uma regra como o atributo `name` da geometria (spec 049, FR-002). A entrada
 * `value` aceita um grafo de ponto com os argumentos `position`, `normal`, `uv` e `index` do elemento (e os atributos já
 * guardados, pelo nó `attribute`), que devolve o tipo do atributo; sem nada ligado, o valor nulo. A geometria passa
 * adiante sem cópia: só o buffer de atributos do domínio é novo.
 *
 * @param carrier A geometria: `'mesh'` (porta `mesh`; por ponto ou por face), `'points'` (porta `points`; por ponto) ou
 *   `'instances'` (porta `instances`; por cópia — a regra recebe a posição da cópia e, como normal, o eixo +y dela).
 * @throws RangeError se a geometria não tem o domínio (por face numa nuvem de pontos).
 */
export function storeAttribute(
    name: string,
    type: AttributeType,
    domain: AttributeDomain = 'point',
    carrier: AttributeCarrier = 'mesh',
): SetNodeDefinition {
    const key = `${carrier}:${domain}:${name}:${type}`;
    const known = stores.get(key);
    if (known !== undefined) return known;
    const geometry = { mesh: MESH, points: POINTS, instances: INSTANCES, cells: CELLS }[carrier];
    const elements = geometry.domains[domain];
    if (elements === undefined || ELEMENT_CONTEXT[`${carrier}.${domain}`] === undefined)
        throw new RangeError(
            `storeAttribute('${name}'): a geometria '${carrier}' não tem o domínio '${domain}'.`,
        );
    const spec: AttributeSpec = { name, type, domain };
    const value = storeValue(VALUE_TYPE[type]);
    const node = defineSetNode({
        name: `set.storeAttribute.${carrier}.${domain}.${name}.${type}`,
        inputs: {
            [carrier]: geometry,
            value: setPointInput(value.target, value.at, 'store_attribute_value'),
        },
        outputs: { [carrier]: geometry },
        through: { [carrier]: carrier },
        attributes: { stores: [spec] },
        create: (c) => {
            const k = new SetNodeKernels(c, StoreAttributeParamsSchema);
            const { shader, attributesIn, attributesOut } = storeKernel(spec, carrier, c.layout);
            const fused = c.point('value');
            const slot = c.input(carrier, elements).slot;
            const context = ELEMENT_CONTEXT[`${carrier}.${domain}`]!;
            const sources = new Map<WgslResource, string>([
                [R.verticesIn, 'vertices'],
                [R.trianglesIn, 'triangles'],
                [R.pointsIn, 'points'],
                [R.instancesIn, 'instances'],
                [R.cellGridIn, 'grid'],
            ]);
            k.kernel(
                'store',
                fused === undefined
                    ? shader
                    : bindPoints(
                          shader,
                          new Map([
                              [value.at, fused.module],
                              // A regra de uma célula lê também as vizinhas (spec 050).
                              ...(domain === 'cell'
                                  ? cellNeighborBindings(fused.module, c.layout)
                                  : []),
                          ]),
                      ),
                'store_attribute_main',
                [
                    ...(fused === undefined ? [] : [[fused.resource, fused.params] as const]),
                    [storeParams, k.params],
                    [R.countsRead, c.counts],
                    ...context.requires
                        .filter((r) => sources.has(r as WgslResource))
                        .map(
                            (r) =>
                                [
                                    r as WgslResource,
                                    c.input(carrier, sources.get(r as WgslResource)!).buffer,
                                ] as const,
                        ),
                    [attributesIn, c.attributes('input', carrier, domain)!.buffer],
                    [attributesOut, c.attributes('output', carrier, domain)!.buffer],
                ],
            );
            return {
                update: () => {
                    k.write({ elements_slot: slot });
                },
                record: (frame) => {
                    k.indirect(frame, 'set.storeAttribute', 'store', slot);
                },
                dispose: () => {
                    k.dispose();
                },
            };
        },
    });
    stores.set(key, node);
    return node;
}

/** Parâmetros de `set.convertDomain`: os registros de contagem dos vértices e dos triângulos. */
export const ConvertDomainParamsSchema = new StructSchema(
    'ConvertDomainParams',
    { vertices_slot: FieldType.u32, triangles_slot: FieldType.u32 },
    { addressSpace: 'uniform' },
);

const convertParams = wgslResource({
    name: 'convert_domain',
    binding: { uniform: true },
    type: { schema: ConvertDomainParamsSchema },
    frequency: 'stage',
    provider: 'private',
});

/** A soma por vértice da conversão de face para ponto: quatro inteiros (x, y, z em ponto fixo e a contagem). */
const convertAccum = wgslResource({
    name: 'convert_accum',
    binding: { storage: 'read_write' },
    type: { wgsl: 'atomic<i32>', array: true },
    frequency: 'stage',
    provider: 'private',
});

/**
 * Escala do ponto fixo da soma de face para ponto: resolução 1/65536 (~1,5e-5) e faixa ±32 768 na soma das faces de um
 * vértice.
 */
const CONVERT_FIXED_SCALE = 65536;

/** Tipos de atributo que a conversão de domínio sabe fazer a média. */
export type AveragedAttributeType = 'f32' | 'vec3f' | 'color';

const converters = new Map<string, WgslModule>();

/** O programa gerado da conversão de `name` entre ponto e face, para o layout do grafo. */
function convertKernel(
    name: string,
    type: AveragedAttributeType,
    from: 'point' | 'face',
    layout: AttributeLayout,
): { shader: WgslModule; resources: Record<'pointIn' | 'faceIn' | 'out', WgslResource> } {
    const point = layout.schema('point')!;
    const face = layout.schema('face')!;
    const to = from === 'point' ? 'face' : 'point';
    const resources = {
        pointIn: attributeBuffer(point, 'point', 'in'),
        faceIn: attributeBuffer(face, 'face', 'in'),
        out: attributeBuffer(to === 'point' ? point : face, to, 'out'),
    };
    const key = `${point.name}:${face.name}:${name}:${VALUE_TYPE[type]}:${from}`;
    let shader = converters.get(key);
    if (shader === undefined) {
        const wgsl = VALUE_TYPE[type];
        const vector = wgsl === 'vec3f';
        const head =
            '(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {';
        const source =
            from === 'point'
                ? [
                      `// Nó \`set.convertDomain\` (spec 049): o atributo '${name}' por face é a média do dos três vértices da face.`,
                      '// Os outros atributos por face seguem iguais. Gerado do layout do grafo.',
                      '@compute @workgroup_size(SCAN_GROUP)',
                      `fn convert_domain_main${head}`,
                      '    let i = set_invocation(gid, nwg);',
                      '    if (i >= set_count_level(convert_domain.triangles_slot, 0u)) { return; }',
                      '    let t = mesh_triangles_in[i];',
                      '    var a = face_attributes_in[i];',
                      `    a.${name} = (point_attributes_in[t.a].${name} + point_attributes_in[t.b].${name} + point_attributes_in[t.c].${name}) / 3.0;`,
                      '    face_attributes_out[i] = a;',
                      '}',
                  ]
                : [
                      `// Nó \`set.convertDomain\` (spec 049): o atributo '${name}' por ponto é a média do das faces que tocam o vértice`,
                      '// (o vértice sem face fica com o valor que tinha). A soma é em ponto fixo por `atomicAdd` de inteiros: a ordem das',
                      '// invocações não muda o resultado. Os outros atributos por ponto seguem iguais. Gerado do layout do grafo.',
                      `const CONVERT_FIXED_SCALE: f32 = ${CONVERT_FIXED_SCALE}.0;`,
                      '',
                      `fn convert_add(k: u32, v: ${wgsl}) {`,
                      ...(vector
                          ? [
                                '    atomicAdd(&convert_accum[4u * k], fixed_from_f32(v.x, CONVERT_FIXED_SCALE));',
                                '    atomicAdd(&convert_accum[4u * k + 1u], fixed_from_f32(v.y, CONVERT_FIXED_SCALE));',
                                '    atomicAdd(&convert_accum[4u * k + 2u], fixed_from_f32(v.z, CONVERT_FIXED_SCALE));',
                            ]
                          : [
                                '    atomicAdd(&convert_accum[4u * k], fixed_from_f32(v, CONVERT_FIXED_SCALE));',
                            ]),
                      '    atomicAdd(&convert_accum[4u * k + 3u], 1i);',
                      '}',
                      '',
                      '// Passo 1 (um por face): o valor da face somado nos três vértices dela.',
                      '@compute @workgroup_size(SCAN_GROUP)',
                      `fn convert_accumulate_main${head}`,
                      '    let i = set_invocation(gid, nwg);',
                      '    if (i >= set_count_level(convert_domain.triangles_slot, 0u)) { return; }',
                      '    let t = mesh_triangles_in[i];',
                      '    if (max(t.a, max(t.b, t.c)) >= set_count_level(convert_domain.vertices_slot, 0u)) { return; }',
                      `    let v = face_attributes_in[i].${name};`,
                      '    convert_add(t.a, v);',
                      '    convert_add(t.b, v);',
                      '    convert_add(t.c, v);',
                      '}',
                      '',
                      '// Passo 2 (um por vértice): a soma dividida pela contagem.',
                      '@compute @workgroup_size(SCAN_GROUP)',
                      `fn convert_domain_main${head}`,
                      '    let i = set_invocation(gid, nwg);',
                      '    if (i >= set_count_level(convert_domain.vertices_slot, 0u)) { return; }',
                      '    var a = point_attributes_in[i];',
                      '    let n = atomicLoad(&convert_accum[4u * i + 3u]);',
                      '    if (n > 0i) {',
                      vector
                          ? `        a.${name} = vec3f(fixed_to_f32(atomicLoad(&convert_accum[4u * i]), CONVERT_FIXED_SCALE), fixed_to_f32(atomicLoad(&convert_accum[4u * i + 1u]), CONVERT_FIXED_SCALE), fixed_to_f32(atomicLoad(&convert_accum[4u * i + 2u]), CONVERT_FIXED_SCALE)) / f32(n);`
                          : `        a.${name} = fixed_to_f32(atomicLoad(&convert_accum[4u * i]), CONVERT_FIXED_SCALE) / f32(n);`,
                      '    }',
                      '    point_attributes_out[i] = a;',
                      '}',
                  ];
        shader = wgslModule({
            name: `set_convert_domain_${key.replace(/[^A-Za-z0-9_]/g, '_')}`,
            source: source.join('\n'),
            requires: [
                setCommon,
                setCount,
                ...(from === 'face' ? [fixedPoint, convertAccum] : []),
                convertParams,
                R.trianglesIn,
                resources.pointIn,
                resources.faceIn,
                resources.out,
            ],
            structs: [ConvertDomainParamsSchema, MeshTriangleSchema, point, face],
        });
        converters.set(key, shader);
    }
    return { shader, resources };
}

const conversions = new Map<string, SetNodeDefinition>();

/**
 * `set.convertDomain`: leva o atributo `name` da malha de um domínio para o outro (spec 049, FR-004), com o mesmo nome:
 * de ponto para face, a média dos três vértices da face; de face para ponto, a média das faces que tocam o vértice (o
 * vértice sem face fica com o valor que tinha). Para número, vetor e cor. A malha passa adiante sem cópia.
 *
 * A soma de face para ponto é em ponto fixo (determinística): resolução ~1,5e-5 e faixa ±32 768 na soma das faces de um
 * vértice.
 */
export function convertDomain(
    name: string,
    type: AveragedAttributeType,
    from: 'point' | 'face',
): SetNodeDefinition {
    const key = `${name}:${type}:${from}`;
    const known = conversions.get(key);
    if (known !== undefined) return known;
    const to = from === 'point' ? 'face' : 'point';
    const node = defineSetNode({
        name: `set.convertDomain.${from}.${name}.${type}`,
        inputs: { mesh: MESH },
        outputs: { mesh: MESH },
        through: { mesh: 'mesh' },
        attributes: { stores: [{ name, type, domain: to }], reads: [{ name, domain: from }] },
        create: (c) => {
            const k = new SetNodeKernels(c, ConvertDomainParamsSchema);
            const { shader, resources } = convertKernel(name, type, from, c.layout);
            const vertices = c.input('mesh', 'vertices');
            const triangles = c.input('mesh', 'triangles');
            const bindings: (readonly [WgslResource, BindingSource])[] = [
                [convertParams, k.params],
                [R.countsRead, c.counts],
                [R.trianglesIn, triangles.buffer],
                [resources.pointIn, c.attributes('input', 'mesh', 'point')!.buffer],
                [resources.faceIn, c.attributes('input', 'mesh', 'face')!.buffer],
                [resources.out, c.attributes('output', 'mesh', to)!.buffer],
            ];
            const accum = from === 'face' ? k.storage('accum', vertices.capacity * 16) : undefined;
            if (accum !== undefined) {
                bindings.push([convertAccum, accum]);
                k.kernel('accumulate', shader, 'convert_accumulate_main', bindings);
            }
            k.kernel('convert', shader, 'convert_domain_main', bindings);
            return {
                update: () => {
                    k.write({ vertices_slot: vertices.slot, triangles_slot: triangles.slot });
                },
                record: (frame) => {
                    if (accum !== undefined) {
                        frame.clear(accum);
                        k.indirect(
                            frame,
                            'set.convertDomain.accumulate',
                            'accumulate',
                            triangles.slot,
                        );
                    }
                    k.indirect(
                        frame,
                        'set.convertDomain',
                        'convert',
                        from === 'point' ? triangles.slot : vertices.slot,
                    );
                },
                dispose: () => {
                    k.dispose();
                },
            };
        },
    });
    conversions.set(key, node);
    return node;
}

/** O tipo do campo com que o atributo é guardado (para quem lê o buffer na CPU: referência e testes). */
export { attributeFieldType };
