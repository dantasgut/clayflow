import { defineNode, type NodeDefinition } from '../../../scene/graph/NodeDefinition';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import type { AttributeChannel, AttributeChannels } from '../../geometry/AttributeChannels';
import { VertexAttributesSchema } from '../../geometry/VertexAttributesSchema';
import { VALUE_TYPE } from './attributeShaders';
import type { Resource } from '../../../scene/contracts/Resource';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { positionBlock, xformAffine } from '../../gpu/shaders/math';
import { worldsResource } from '../../scene/resources';
import { rayReferencePoint, rayScene } from '../../raytrace/shaders';

// Nós de regra que leem outra geometria (spec 049, US6, FR-021): lançar um raio contra ela e achar o ponto mais perto
// dela. A geometria é a da entidade que tem o Resource dado — as instâncias dela na estrutura de raios da cena (a mesma
// da luz, da sombra e dos reflexos: nenhuma estrutura a mais) — e as contas valem no espaço local do grafo que pergunta:
// a origem e a direção entram no espaço do dono do grafo e voltam nele. A estrutura é a do quadro anterior (o grafo roda
// antes de ela ser refeita): o que o outro grafo escreveu neste quadro chega no seguinte.

/** A marca dos nós que consultam a estrutura de raios: o referencial dela é o da câmera ativa, ou o da origem sem câmera. */
export const SCENE_REFERENCE_TAG = 'scene:rayReference';

/** O que o motor preenche num parâmetro do nó de consulta (o grafo não o conhece: depende das entidades). */
export type QueryRuntime = 'first' | 'count' | 'owner' | 'attributes';

/** Os atributos por vértice da geometria consultada (o pool de todas as geometrias de grafo). */
const queryAttributes = wgslResource({
    name: 'query_attributes',
    binding: { storage: 'read' },
    type: { schema: VertexAttributesSchema, array: true },
    frequency: 'stage',
    provider: { pool: VertexAttributesSchema.name },
});

const BASE = /* wgsl */ `
// A matriz do espaço local do grafo (o dono) para o referencial da estrutura de raios do quadro anterior: a câmera e a
// matriz de mundo do dono são lidas como o quadro anterior as deixou (o estágio da câmera vem depois do grafo), o
// mesmo referencial em que a estrutura foi feita.
fn graph_query_frame(owner: u32) -> mat4x4f {
    let r = ray_reference();
    let w = worlds[owner];
    return world_relative(w.world, w.block, r.block, r.origin);
}

fn graph_query_normal(m: mat4x4f, n: vec3f) -> vec3f {
    return normalize(transpose(mat3x3f(m[0].xyz, m[1].xyz, m[2].xyz)) * n);
}
`;

/** As expressões dos canais a partir de `attrs.a` e `attrs.b`. */
const channelExpression = (c: AttributeChannel): string => {
    const part = `attrs.${'ab'[c.half]}.${'xyzw'.slice(c.first, c.first + c.size)}`;
    if (c.type === 'i32') return `i32(round(${part}))`;
    if (c.type === 'bool') return `select(0.0, 1.0, ${part} > 0.5)`;
    return part;
};

/** O programa dos nós de consulta; com `channels`, os atributos da geometria consultada no ponto achado. */
function sourceOf(channels: AttributeChannels | undefined): string {
    const list = channels?.list ?? [];
    const fields = list.map((c) => `    ${c.name}: ${VALUE_TYPE[c.type]},`).join('\n');
    const values = list.map(channelExpression).join(', ');
    const sep = list.length > 0 ? ', ' : '';
    const attributes =
        channels === undefined
            ? ''
            : `
struct QueryAttributes { a: vec4f, b: vec4f }

// Os atributos da geometria consultada no ponto achado: o triângulo e as baricêntricas dão os três vértices, e o primeiro
// slot dela no pool os registros deles. Sem atributos na geometria (\`first\` = NONE), zero.
fn graph_query_attributes(instance: u32, primitive: u32, bary: vec2f, first: u32) -> QueryAttributes {
    if (first == NONE || instance == NONE) { return QueryAttributes(vec4f(0.0), vec4f(0.0)); }
    let ids = ray_instance_ids_at(ray_scene_info.instanceFirst + instance * RAY_INSTANCE_WORDS);
    let bw = ray_scene_info.blasFirst + ids.x * RAY_BLAS_WORDS;
    if (ray_blas_a(bw).w != RAY_KIND_TRIANGLES) { return QueryAttributes(vec4f(0.0), vec4f(0.0)); }
    let base = ray_blas_b(bw).x;
    let tri = ray_triangle_at(ray_scene_info.triangleFirst + (ray_blas_a(bw).y + primitive) * RAY_TRIANGLE_WORDS);
    let w = vec3f(1.0 - bary.x - bary.y, bary.x, bary.y);
    let va = query_attributes[first + tri.x - base];
    let vb = query_attributes[first + tri.y - base];
    let vc = query_attributes[first + tri.z - base];
    return QueryAttributes(va.a * w.x + vb.a * w.y + vc.a * w.z, va.b * w.x + vb.b * w.y + vc.b * w.z);
}
`;
    const zero =
        channels === undefined ? '' : `${sep}${list.map((c) => ZERO_OF[c.type]).join(', ')}`;
    const attrs = (instance: string, primitive: string, bary: string): string =>
        channels === undefined
            ? ''
            : `    let attrs = graph_query_attributes(${instance}, ${primitive}, ${bary}, attributes_first);\n`;
    const extra = channels === undefined ? ', attributes_first: u32' : ', attributes_first: u32';
    return `${BASE}${attributes}
struct QueryRayHit {
    hit: f32,
    distance: f32,
    position: vec3f,
    normal: vec3f,
    uv: vec2f,
${fields}
}

struct QueryNearest {
    found: f32,
    distance: f32,
    position: vec3f,
    normal: vec3f,
    uv: vec2f,
${fields}
}

fn node_query_raycast(origin: vec3f, direction: vec3f, reach: f32, first: u32, count: u32, owner: u32${extra}) -> QueryRayHit {
    let m = graph_query_frame(owner);
    let o = (m * vec4f(origin, 1.0)).xyz;
    let d = (m * vec4f(direction, 0.0)).xyz;
    ray_scene_only = vec2u(first, count);
    let h = ray_scene_resolve(ray_scene_trace(o, d, reach, false, NONE), o, d);
    ray_scene_only = vec2u(0u);
    if (h.instance == NONE) { return QueryRayHit(0.0, reach, origin + direction * reach, vec3f(0.0, 1.0, 0.0), vec2f(0.0)${zero}); }
${attrs('h.instance', 'h.primitive', 'h.bary')}    return QueryRayHit(1.0, h.t, origin + direction * h.t, graph_query_normal(m, h.normal), h.uv${sep}${values});
}

fn node_query_nearest(point: vec3f, reach: f32, first: u32, count: u32, owner: u32${extra}) -> QueryNearest {
    let m = graph_query_frame(owner);
    let p = (m * vec4f(point, 1.0)).xyz;
    let stretch = max(length(m[0].xyz), max(length(m[1].xyz), length(m[2].xyz)));
    ray_scene_only = vec2u(first, count);
    let h = ray_scene_closest(p, reach * stretch);
    ray_scene_only = vec2u(0u);
    if (h.instance == NONE) { return QueryNearest(0.0, reach, point, vec3f(0.0, 1.0, 0.0), vec2f(0.0)${zero}); }
    let local = (affine_inverse(m) * vec4f(h.position, 1.0)).xyz;
${attrs('h.instance', 'h.primitive', 'h.bary')}    return QueryNearest(1.0, length(local - point), local, graph_query_normal(m, h.normal), h.uv${sep}${values});
}
`;
}

const ZERO_OF: Readonly<Record<string, string>> = {
    f32: '0.0',
    vec3f: 'vec3f(0.0)',
    color: 'vec3f(0.0)',
    i32: '0',
    bool: '0.0',
};

const RUNTIME = {
    first: { type: 'u32', default: 0 },
    count: { type: 'u32', default: 0 },
    owner: { type: 'u32', default: 0 },
    attributes_first: { type: 'u32', default: 0 },
} as const;

const codeOf = (
    name: string,
    channels: AttributeChannels | undefined,
): ReturnType<typeof wgslModule> =>
    wgslModule({
        name,
        source: sourceOf(channels),
        requires: [
            rayScene,
            rayReferencePoint.ready,
            worldsResource,
            xformAffine,
            positionBlock,
            ...(channels === undefined ? [] : [queryAttributes]),
        ],
    });

const cache = new Map<string, NodeDefinition>();
const ids = new WeakMap<Resource, number>();
let next = 0;

function nodeFor(
    kind: 'raycast' | 'nearest',
    target: Resource,
    channels: AttributeChannels | undefined,
): NodeDefinition {
    let id = ids.get(target);
    if (id === undefined) {
        id = next++;
        ids.set(target, id);
    }
    const suffix =
        channels === undefined
            ? ''
            : `.${channels.list.map((c) => `${c.name}.${c.type}`).join('.')}`;
    const key = `${kind}:${id}${suffix}`;
    let node = cache.get(key);
    if (node === undefined) {
        const extra = Object.fromEntries(
            (channels?.list ?? []).map((c) => [c.name, VALUE_TYPE[c.type]]),
        );
        const common = {
            params: { ...RUNTIME },
            code: codeOf(
                `graph_query_${kind}_${id}${suffix.replace(/[^A-Za-z0-9_]/g, '_')}`,
                channels,
            ),
            subject: target,
            tags: [SCENE_REFERENCE_TAG],
            runtime: {
                first: 'first',
                count: 'count',
                owner: 'owner',
                attributes_first: 'attributes',
            } as Record<string, QueryRuntime>,
        };
        node =
            kind === 'raycast'
                ? defineNode({
                      name: `query.raycast.${id}${suffix}`,
                      inputs: { origin: 'vec3f', direction: 'vec3f', reach: 'f32' },
                      outputs: {
                          hit: 'f32',
                          distance: 'f32',
                          position: 'vec3f',
                          normal: 'vec3f',
                          uv: 'vec2f',
                          ...extra,
                      },
                      defaults: { reach: '1.0e6' },
                      fn: 'node_query_raycast',
                      ...common,
                  })
                : defineNode({
                      name: `query.nearest.${id}${suffix}`,
                      inputs: { point: 'vec3f', reach: 'f32' },
                      outputs: {
                          found: 'f32',
                          distance: 'f32',
                          position: 'vec3f',
                          normal: 'vec3f',
                          uv: 'vec2f',
                          ...extra,
                      },
                      defaults: { reach: '1.0e6' },
                      fn: 'node_query_nearest',
                      ...common,
                  });
        cache.set(key, node);
    }
    return node;
}

/**
 * O raio contra a geometria da entidade que tem `target` (um `GraphGeometry`, uma malha…): `hit` (1 ou 0), a distância
 * (na unidade da direção), o ponto e a normal no espaço local do grafo e o uv do acerto. Com `channels` (os da
 * `GraphGeometry({ attributes })` consultada), uma saída por atributo dela, no ponto do acerto. Fora do registro da
 * serialização dos grafos (o alvo é um objeto da cena).
 */
export function raycast(target: Resource, channels?: AttributeChannels): NodeDefinition {
    return nodeFor('raycast', target, channels);
}

/**
 * O ponto da geometria da entidade que tem `target` mais perto de `point`: `found`, a distância, o ponto, a normal e o
 * uv, e com `channels` os atributos dela naquele ponto.
 */
export function nearest(target: Resource, channels?: AttributeChannels): NodeDefinition {
    return nodeFor('nearest', target, channels);
}
