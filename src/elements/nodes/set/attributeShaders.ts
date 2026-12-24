import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import type {
    AttributeDomain,
    AttributeLayout,
    AttributeSpec,
    AttributeType,
} from '../../../scene/graph/AttributeLayout';
import type { SetNodeContext } from '../../../scene/graph/SetNode';
import type { BindingSource } from '../../../scene/flows/FlowBinding';
import { bindPoints, type BindablePoint } from '../../../scene/shaders/bindPoints';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';

// Os módulos WGSL dos atributos de um grafo de geometria (spec 049, D2 e D4): a variável de cada atributo (o valor do
// elemento em avaliação, à mão das regras), o buffer de atributos de um domínio e o carregador — gerado do layout do
// grafo — que os programas dos nós chamam antes de avaliar uma regra.

/** O tipo WGSL do valor de um atributo numa regra. */
export const VALUE_TYPE: Readonly<Record<AttributeType, string>> = Object.freeze({
    f32: 'f32',
    vec3f: 'vec3f',
    color: 'vec3f',
    i32: 'i32',
    // Verdadeiro ou falso é 1,0 ou 0,0 nas regras, como nos nós de condição (`condition.compare`).
    bool: 'f32',
});

/** O valor nulo de cada tipo (o da regra pronta, sem nada ligado). */
export const ZERO: Readonly<Record<string, string>> = Object.freeze({
    f32: '0.0',
    vec3f: 'vec3f(0.0)',
    i32: '0i',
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

/**
 * A conversão do campo guardado para o valor da regra, e de volta: o verdadeiro ou falso é guardado como `u32` e vale
 * 1,0 ou 0,0 na regra (verdadeiro acima de 0,5).
 */
const load = (a: AttributeSpec, field: string): string =>
    a.type === 'bool' ? `f32(${field} != 0u)` : field;
export const storeConversion = (type: AttributeType, value: string): string =>
    type === 'bool' ? `select(0u, 1u, ${value} > 0.5)` : value;

/** O ponto em que o programa de um nó carrega os atributos do elemento `i`; pronto: nada a carregar. */
export const attributesLoad: Readonly<Record<AttributeDomain, BindablePoint>> = Object.freeze(
    Object.fromEntries(
        (['point', 'face', 'instance', 'cell'] as const).map((domain) => [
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

/**
 * O programa `shader` de um nó com os atributos da geometria na porta `port` à mão das regras (spec 049, FR-009): o
 * carregador do layout do grafo no lugar do pronto, e o buffer de atributos de entrada ligado. Sem atributos no
 * domínio, o programa como está (o pronto não carrega nada). O programa chama `set_load_<domínio>_attributes(i)` com o
 * índice do elemento antes de avaliar a regra.
 */
export function withAttributes(
    shader: WgslModule,
    c: SetNodeContext,
    port: string,
    domain: AttributeDomain,
): { shader: WgslModule; bindings: (readonly [WgslResource, BindingSource])[] } {
    const loader = attributesLoader(c.layout, domain);
    const buffer = c.attributes('input', port, domain);
    if (loader === undefined || buffer === undefined) return { shader, bindings: [] };
    return {
        shader: bindPoints(shader, new Map([[attributesLoad[domain], loader.module]])),
        bindings: [[loader.resource, buffer.buffer]],
    };
}

/**
 * O ponto em que o programa de um nó carrega os atributos por ponto interpolados num lugar da malha — os três vértices
 * `corners` com os pesos `weights` (spec 049: a regra avaliada dentro de um triângulo). Pronto: nada a carregar.
 */
export const attributesMix: BindablePoint = Object.freeze({
    name: 'set_mix_point_attributes',
    ready: wgslModule({
        name: 'set_mix_point_attributes_ready',
        source: '// Sem atributos por ponto no grafo: nada a carregar (spec 049).\nfn set_mix_point_attributes(corners: vec3u, weights: vec3f) {}',
    }),
});

const mixers = new Map<string, { module: WgslModule; resource: WgslResource }>();

/**
 * O módulo gerado que carrega os atributos por ponto interpolados nas variáveis das regras (os de número, vetor e cor
 * pela soma pesada; os inteiros e os de verdadeiro ou falso, os do primeiro vértice — a mesma regra do transporte),
 * com o recurso do buffer que ele lê; `undefined` sem atributos por ponto.
 */
export function attributesMixer(
    layout: AttributeLayout,
): { module: WgslModule; resource: WgslResource } | undefined {
    const schema = layout.schema('point');
    if (schema === undefined) return undefined;
    let mixer = mixers.get(schema.name);
    if (mixer === undefined) {
        const resource = attributeBuffer(schema, 'point', 'in');
        const list = layout.domain('point');
        const source = [
            '// Os atributos por ponto interpolados nos três vértices `corners`, nas variáveis que as regras leem (spec 049;',
            '// gerado do layout).',
            'fn set_mix_point_attributes(corners: vec3u, weights: vec3f) {',
            `    let x = ${resource.name}[corners.x];`,
            `    let y = ${resource.name}[corners.y];`,
            `    let z = ${resource.name}[corners.z];`,
            ...list.map((a) =>
                a.type === 'i32' || a.type === 'bool'
                    ? `    ${attributeVariableName('point', a.name)} = ${load(a, `x.${a.name}`)};`
                    : `    ${attributeVariableName('point', a.name)} = x.${a.name} * weights.x + y.${a.name} * weights.y + z.${a.name} * weights.z;`,
            ),
            '}',
        ].join('\n');
        mixer = {
            resource,
            module: wgslModule({
                name: `set_mix_point_attributes_${schema.name}`,
                source,
                requires: [
                    resource,
                    ...list.map((a) => attributeVariable('point', a.name, a.type)),
                ],
                structs: [schema],
            }),
        };
        mixers.set(schema.name, mixer);
    }
    return mixer;
}

/**
 * O programa `shader` de um nó com os atributos por ponto da malha na porta `port` interpolados à mão das regras: o
 * programa chama `set_mix_point_attributes(vértices, pesos)` antes de avaliar a regra. Sem atributos por ponto, o
 * programa como está.
 */
export function withMixedAttributes(
    shader: WgslModule,
    c: SetNodeContext,
    port: string,
): { shader: WgslModule; bindings: (readonly [WgslResource, BindingSource])[] } {
    const mixer = attributesMixer(c.layout);
    const buffer = c.attributes('input', port, 'point');
    if (mixer === undefined || buffer === undefined) return { shader, bindings: [] };
    return {
        shader: bindPoints(shader, new Map([[attributesMix, mixer.module]])),
        bindings: [[mixer.resource, buffer.buffer]],
    };
}
