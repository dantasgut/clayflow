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
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { POINT_PARAMS } from '../../../scene/shaders/WgslPoint';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import { MeshVertexSchema } from '../../geometry/MeshVertexSchema';
import { setCount } from '../../gpu/compute/shaders';
import { MESH, MeshTriangleSchema, POINTS, SetPointSchema } from './schemas';
import { setCommon, setResources as R } from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// Atributos com nome na geometria de um grafo (spec 049, US1): ler um atributo numa regra e guardar o valor de uma
// regra como atributo. O registro de cada domínio é gerado pelo layout do grafo (`AttributeLayout`), então os programas
// daqui são gerados por layout: o que carrega os atributos do elemento nas variáveis que as regras leem, e o do nó que
// guarda.

/** O tipo WGSL do valor de um atributo numa regra. */
const VALUE_TYPE: Readonly<Record<AttributeType, string>> = Object.freeze({
    f32: 'f32',
    vec3f: 'vec3f',
    color: 'vec3f',
    i32: 'i32',
    bool: 'bool',
});

/** O valor nulo de cada tipo (o da regra pronta, sem nada ligado). */
const ZERO: Readonly<Record<string, string>> = Object.freeze({
    f32: '0.0',
    vec3f: 'vec3f(0.0)',
    i32: '0i',
    bool: 'false',
});

/** O nome da variável em que o atributo `name` do domínio `domain` fica à mão das regras. */
export function attributeVariableName(domain: AttributeDomain, name: string): string {
    return `attr_${domain}_${name}`;
}

const variables = new Map<string, WgslModule>();

/**
 * O módulo da variável do atributo (`var<private>`): o programa do nó a carrega com o valor do elemento antes de
 * avaliar a regra; o nó de leitura a devolve. Uma por (domínio, nome, tipo).
 */
export function attributeVariable(
    domain: AttributeDomain,
    name: string,
    type: AttributeType,
): WgslModule {
    const wgsl = VALUE_TYPE[type];
    const key = `${domain}:${name}:${wgsl}`;
    let module = variables.get(key);
    if (module === undefined) {
        const variable = attributeVariableName(domain, name);
        module = wgslModule({
            name: `${variable}_${wgsl}`,
            source: `// O atributo '${name}' (${domain}) do elemento em avaliação (spec 049).\nvar<private> ${variable}: ${wgsl};`,
        });
        variables.set(key, module);
    }
    return module;
}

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

const buffers = new Map<string, WgslResource>();

/** O recurso do buffer de atributos de um domínio (um registro do layout por elemento), de entrada ou de saída. */
export function attributeBuffer(
    schema: StructSchema,
    domain: AttributeDomain,
    side: 'in' | 'out',
): WgslResource {
    const key = `${schema.name}:${domain}:${side}`;
    let resource = buffers.get(key);
    if (resource === undefined) {
        resource = wgslResource({
            name: `${domain}_attributes_${side}`,
            binding: { storage: side === 'in' ? 'read' : 'read_write' },
            type: { schema, array: true },
            frequency: 'stage',
            provider: 'private',
        });
        buffers.set(key, resource);
    }
    return resource;
}

/** A conversão do campo guardado para o valor da regra, e de volta (o verdadeiro ou falso é guardado como `u32`). */
const load = (a: AttributeSpec, field: string): string =>
    a.type === 'bool' ? `${field} != 0u` : field;
const store = (type: AttributeType, value: string): string =>
    type === 'bool' ? `select(0u, 1u, ${value})` : value;

/** O ponto em que o programa de um nó carrega os atributos do elemento `i`; pronto: nada a carregar. */
export const attributesLoad: Readonly<Record<AttributeDomain, BindablePoint>> = Object.freeze(
    Object.fromEntries(
        (['point', 'face', 'instance'] as const).map((domain) => [
            domain,
            Object.freeze({
                name: `set_load_${domain}_attributes`,
                ready: wgslModule({
                    name: `set_load_${domain}_attributes_ready`,
                    source: `// Sem atributos por ${domain} no grafo: nada a carregar (spec 049).\nfn set_load_${domain}_attributes(i: u32) {}`,
                }),
            }),
        ]),
    ) as Record<AttributeDomain, BindablePoint>,
);

const loaders = new Map<string, { module: WgslModule; resource: WgslResource }>();

/**
 * O módulo gerado que carrega os atributos do elemento `i` do domínio nas variáveis das regras, com o recurso do buffer
 * de entrada que ele lê; `undefined` sem atributos no domínio.
 */
export function attributesLoader(
    layout: AttributeLayout,
    domain: AttributeDomain,
): { module: WgslModule; resource: WgslResource } | undefined {
    const schema = layout.schema(domain);
    if (schema === undefined) return undefined;
    let loader = loaders.get(`${schema.name}:${domain}`);
    if (loader === undefined) {
        const resource = attributeBuffer(schema, domain, 'in');
        const list = layout.domain(domain);
        const source = [
            `// Os atributos por ${domain} do elemento \`i\`, nas variáveis que as regras leem (spec 049; gerado do layout).`,
            `fn set_load_${domain}_attributes(i: u32) {`,
            `    let a = ${resource.name}[i];`,
            ...list.map(
                (a) => `    ${attributeVariableName(domain, a.name)} = ${load(a, `a.${a.name}`)};`,
            ),
            '}',
        ].join('\n');
        loader = {
            resource,
            module: wgslModule({
                name: `set_load_${domain}_attributes_${schema.name}`,
                source,
                requires: [resource, ...list.map((a) => attributeVariable(domain, a.name, a.type))],
                structs: [schema],
            }),
        };
        loaders.set(`${schema.name}:${domain}`, loader);
    }
    return loader;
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

/** A geometria em que um atributo é guardado: a malha (por ponto ou por face) ou a nuvem de pontos (por ponto). */
export type AttributeCarrier = 'mesh' | 'points';

/**
 * O contexto do elemento `i` de cada (geometria, domínio): a posição, a normal e a coordenada de textura que a regra
 * recebe. Por face: o centro, a normal da face ((b − a) × (c − a), unitária; zero na face degenerada) e a média.
 */
const CONTEXT: Readonly<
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
        const context = CONTEXT[`${carrier}.${spec.domain}`]!;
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
 * @param carrier A geometria: `'mesh'` (porta `mesh`; por ponto ou por face) ou `'points'` (porta `points`; por ponto).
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
    const geometry = carrier === 'mesh' ? MESH : POINTS;
    const elements = geometry.domains[domain];
    if (elements === undefined || CONTEXT[`${carrier}.${domain}`] === undefined)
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
            const context = CONTEXT[`${carrier}.${domain}`]!;
            const sources = new Map<WgslResource, string>([
                [R.verticesIn, 'vertices'],
                [R.trianglesIn, 'triangles'],
                [R.pointsIn, 'points'],
            ]);
            k.kernel(
                'store',
                fused === undefined
                    ? shader
                    : bindPoints(shader, new Map([[value.at, fused.module]])),
                'store_attribute_main',
                [
                    ...(fused === undefined ? [] : [[fused.resource, fused.params] as const]),
                    [storeParams, k.params],
                    [R.countsRead, c.counts],
                    ...context.requires.map(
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

/** O tipo do campo com que o atributo é guardado (para quem lê o buffer na CPU: referência e testes). */
export { attributeFieldType };
