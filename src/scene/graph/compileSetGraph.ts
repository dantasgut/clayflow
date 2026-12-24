import type { ExtensionParamType, ExtensionParamValue } from '../contracts/ExtensionParams';
import { FieldType } from '../descriptors/FieldType';
import { StructSchema } from '../descriptors/StructSchema';
import { POINT_PARAMS } from '../shaders/WgslPoint';
import { wgslModule, type WgslModule } from '../shaders/WgslModule';
import { wgslResource, type WgslResource } from '../shaders/WgslResource';
import {
    ATTRIBUTE_DOMAINS,
    AttributeLayout,
    type AttributeDomain,
    type AttributeSpec,
    type AttributeType,
} from './AttributeLayout';
import type { NodeGraph } from './NodeGraph';
import { NodeGraphError } from './NodeGraphError';
import type { PointTarget, SetNodeDefinition, SetPointInput, SetType } from './SetNode';

/** Um conjunto do plano: o schema do elemento, a capacidade, o registro `SetCount` e a origem da contagem. */
export interface PlannedSet {
    /** `nó.porta.conjunto` de quem o produz. */
    readonly key: string;
    readonly schema: StructSchema;
    readonly capacity: number;
    readonly slot: number;
    readonly count: 'cpu' | 'gpu' | 'same';
}

/** Grafo de ponto fundido numa entrada de ponto: o módulo que implementa `at`, o uniform dos parâmetros e os nomes. */
export interface FusedPointPlan {
    readonly graph: NodeGraph;
    readonly module: WgslModule;
    readonly resource: WgslResource;
    readonly schema: StructSchema;
    /** Nomes dos valores no `SetGraph` (`nó_parâmetro`), na ordem dos campos do struct. */
    readonly params: readonly string[];
}

/** Um nó de conjunto do plano: os conjuntos ligados às entradas, os de saída e os grafos de ponto fundidos. */
export interface PlannedNode {
    readonly id: string;
    readonly definition: SetNodeDefinition;
    readonly inputs: ReadonlyMap<string, PlannedSet>;
    readonly outputs: ReadonlyMap<string, PlannedSet>;
    readonly points: ReadonlyMap<string, FusedPointPlan>;
    /** Os atributos já guardados na geometria que sai de cada porta de saída (`domínio.nome`). */
    readonly available: ReadonlyMap<string, ReadonlySet<string>>;
    /** Os buffers de atributos das portas de entrada, por `porta.domínio` (spec 049). */
    readonly attributeInputs: ReadonlyMap<string, PlannedSet>;
    /** Os buffers de atributos das portas de saída, por `porta.domínio`: próprios, ou os de uma entrada. */
    readonly attributeOutputs: ReadonlyMap<string, PlannedSet>;
}

/**
 * A marca do nó de ponto cujo valor muda com o tempo (spec 050: as ondas do mar): o grafo de conjunto que o usa numa
 * regra é refeito a cada quadro.
 */
export const ANIMATED_TAG = 'time:animated';

/** Prefixo da marca de um nó de ponto que lê um atributo: `attribute:<domínio>:<nome>:<tipo>` (spec 049). */
export const ATTRIBUTE_TAG = 'attribute:';

/** A marca do nó de ponto que lê o atributo `name` do domínio `domain`. */
export function attributeTag(domain: AttributeDomain, name: string, type: AttributeType): string {
    return `${ATTRIBUTE_TAG}${domain}:${name}:${type}`;
}

/** Os atributos que um grafo de ponto lê, pelas marcas dos nós dele. */
function attributeReads(
    graph: NodeGraph,
): { domain: AttributeDomain; name: string; type: string }[] {
    const out: { domain: AttributeDomain; name: string; type: string }[] = [];
    for (const tag of graph.tags()) {
        if (!tag.startsWith(ATTRIBUTE_TAG)) continue;
        const [domain, name, type] = tag.slice(ATTRIBUTE_TAG.length).split(':');
        out.push({ domain: domain as AttributeDomain, name: name!, type: type! });
    }
    return out;
}

/** Plano de execução de um grafo de conjunto. */
export interface SetGraphPlan {
    /** Nós em ordem topológica. */
    readonly nodes: readonly PlannedNode[];
    /** Conjuntos a alocar (as saídas dos nós), na ordem dos nós. */
    readonly sets: readonly PlannedSet[];
    /** Registros `SetCount`. */
    readonly slots: number;
    /** Contagens conhecidas na CPU, por registro. */
    readonly cpuCounts: ReadonlyMap<number, number>;
    /** Algum nó depende do tempo. */
    readonly animated: boolean;
    /** Os atributos do grafo por domínio (spec 049): a união do que os nós guardam. */
    readonly attributes: AttributeLayout;
    /** As marcas dos nós de ponto das regras (spec 049): o que as regras leem fora do grafo (a imagem, a cena). */
    readonly tags: ReadonlySet<string>;
    /** A ordem de gravação (spec 050): os nós um a um e, nas repetições, o trecho que roda várias vezes. */
    readonly schedule: readonly ScheduleStep[];
}

/**
 * Um passo da gravação: o nó `node` (índice em `nodes`) uma vez, ou uma repetição — o nó que abre, os do trecho (em
 * ordem) e o que fecha, que diz quantas voltas e leva o resultado de cada uma à entrada do trecho.
 */
export type ScheduleStep =
    | { readonly kind: 'node'; readonly node: number }
    | {
          readonly kind: 'repeat';
          readonly begin: number;
          readonly body: readonly number[];
          readonly end: number;
      };

/**
 * A ordem de gravação de `nodes` (em ordem topológica) com as repetições: para cada nó que fecha uma repetição, o
 * trecho são os nós que dependem do que abre e de que o que fecha depende. Os outros nós que a ordem topológica pôs no
 * meio vão para antes (os que não dependem do trecho) ou para depois (os que leem um nó do trecho: veem a última volta).
 *
 * @throws NodeGraphError (`target`) se uma repetição está dentro de outra ou divide nós com outra.
 */
export function scheduleOf(
    nodes: readonly PlannedNode[],
    sourcesOf: (id: string) => ReadonlyMap<string, string>,
): ScheduleStep[] {
    const index = new Map(nodes.map((n, k) => [n.id, k]));
    const sources = nodes.map((n) => sourcesOf(n.id));
    const parents = sources.map((ports) => [...ports.values()].map((s) => index.get(s)!));
    /** Os nós de que `k` depende (com ele). */
    const ancestors = (k: number): Set<number> => {
        const seen = new Set<number>([k]);
        const stack = [k];
        while (stack.length > 0)
            for (const p of parents[stack.pop()!]!) {
                if (seen.has(p)) continue;
                seen.add(p);
                stack.push(p);
            }
        return seen;
    };
    const zoneOf = new Map<number, number>();
    const zones: { begin: number; body: number[]; end: number }[] = [];
    nodes.forEach((node, end) => {
        const port = node.definition.repeat?.begin;
        if (port === undefined) return;
        const begin = index.get(sources[end]!.get(port)!)!;
        const upstream = ancestors(end);
        const body: number[] = [];
        for (let k = begin + 1; k < end; k++)
            if (upstream.has(k) && ancestors(k).has(begin)) body.push(k);
        for (const k of [begin, ...body, end]) {
            if (zoneOf.has(k))
                throw new NodeGraphError(
                    'target',
                    `SetGraph: '${nodes[k]!.id}' está em duas repetições ('${node.id}' e '${nodes[zones[zoneOf.get(k)!]!.end]!.id}'): repetição dentro de repetição não é aceita`,
                    [nodes[k]!.id, node.id],
                );
            zoneOf.set(k, zones.length);
        }
        zones.push({ begin, body, end });
    });
    if (zones.length === 0) return nodes.map((_, node) => ({ kind: 'node' as const, node }));
    const schedule: ScheduleStep[] = [];
    const emitted = new Set<number>();
    const emit = (k: number): void => {
        if (emitted.has(k)) return;
        const z = zoneOf.get(k);
        if (z === undefined) {
            for (const p of parents[k]!) emit(p);
            emitted.add(k);
            schedule.push({ kind: 'node', node: k });
            return;
        }
        // A repetição inteira de uma vez: antes dela, tudo de que o trecho depende de fora.
        const zone = zones[z]!;
        const members = [zone.begin, ...zone.body, zone.end];
        for (const m of members) emitted.add(m);
        for (const m of members) for (const p of parents[m]!) if (zoneOf.get(p) !== z) emit(p);
        schedule.push({ kind: 'repeat', ...zone });
    };
    nodes.forEach((_, k) => emit(k));
    return schedule;
}

const isPointInput = (t: SetType | SetPointInput): t is SetPointInput => 'kind' in t;

/** Módulos de grafos de ponto fundidos, por alvo e código (o mesmo grafo em vários grafos de conjunto: um módulo). */
const fused = new Map<string, Omit<FusedPointPlan, 'graph' | 'params'>>();

/** FNV-1a de 32 bits em hexadecimal. */
function fnv(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

/**
 * Compila o grafo de ponto ligado à entrada de ponto `input` (spec 031, FR-018): a função do alvo (um `let` por nó), o
 * struct dos parâmetros (uniform, um campo por `nó_parâmetro`) e a função `at` que o kernel chama — a do alvo com os
 * parâmetros do uniform. Memorizado por alvo e código. A função do alvo e o nome do struct dos parâmetros levam o nome da
 * entrada (`<fn>_point`, `<fn>_Params`): duas entradas de ponto do mesmo alvo no mesmo kernel não se chocam (N1).
 */
function fusePoint(graph: NodeGraph, input: SetPointInput): FusedPointPlan {
    const target: PointTarget = {
        ...input.target,
        required: { ...input.target.required, name: `${input.fn}_point` },
        paramsAlias: `${input.fn}_Params`,
    };
    const code = graph.compile(target);
    const params = graph.params();
    const key = `${input.target.name}|${input.fn}|${JSON.stringify(params)}|${code}`;
    let entry = fused.get(key);
    if (entry === undefined) {
        const hash = fnv(key);
        const fields: Record<string, FieldType> = {};
        for (const [name, type] of Object.entries(params)) fields[name] = fieldOf(type);
        if (Object.keys(fields).length === 0) fields._unused = FieldType.u32;
        const schema = new StructSchema(`${input.target.paramsAlias}_${hash}`, fields, {
            addressSpace: 'uniform',
        });
        const resource = wgslResource({
            name: `${input.fn}_params`,
            binding: { uniform: true },
            type: { schema },
            frequency: 'stage',
            provider: 'private',
        });
        const sig = target.required;
        const names =
            sig.names ?? sig.params.map((t, k) => (t === POINT_PARAMS ? 'data' : `a${k}`));
        const args = sig.params
            .map((t, k) => (t === POINT_PARAMS ? undefined : `${names[k]}: ${t}`))
            .filter((a): a is string => a !== undefined);
        const call = sig.params.map((t, k) =>
            t === POINT_PARAMS ? `${input.fn}_params` : names[k]!,
        );
        const source = [
            `// Grafo de ponto fundido na entrada '${input.fn}' (spec 031, FR-018).`,
            `alias ${target.paramsAlias} = ${schema.name};`,
            code,
            `fn ${input.fn}(${args.join(', ')}) -> ${sig.returns} {`,
            `    return ${sig.name}(${call.join(', ')});`,
            '}',
        ].join('\n');
        const module = wgslModule({
            name: `${input.fn}_graph_${hash}`,
            source,
            requires: [...input.at.ready.requires, ...graph.modules(), resource],
        });
        entry = { module, resource, schema };
        fused.set(key, entry);
    }
    return { ...entry, graph, params: Object.keys(params) };
}

function fieldOf(type: ExtensionParamType): FieldType {
    return (FieldType as unknown as Record<string, FieldType>)[type]!;
}

/**
 * Plano de um grafo de conjunto (spec 031, R10): nós em ordem topológica; para cada saída, a capacidade pela regra do
 * nó (valores atuais e capacidades das entradas) e o registro `SetCount` — próprio, ou o da entrada que a regra `same`
 * nomeia; as contagens da CPU; e os grafos de ponto das entradas de ponto, compilados e fundidos.
 *
 * @param valuesOf Valores atuais do nó (pelo nome do parâmetro).
 * @throws NodeGraphError capacidade inválida ou ausente, grafo de ponto que não compila contra o alvo da entrada.
 */
export function compileSetGraph(
    graph: NodeGraph,
    valuesOf: (id: string) => Readonly<Record<string, ExtensionParamValue>>,
): SetGraphPlan {
    const produced = new Map<string, PlannedSet>();
    const nodes: PlannedNode[] = [];
    const sets: PlannedSet[] = [];
    const cpuCounts = new Map<number, number>();
    let slots = 0;
    let animated = false;
    const tags = new Set<string>();
    // Os atributos de todo o grafo (spec 049): a união do que os nós guardam. O mesmo nome com tipos diferentes no mesmo
    // domínio é recusado aqui.
    const stored: AttributeSpec[] = [];
    for (const id of graph.setOrder()) stored.push(...graph.node(id).set!.attributes.stores);
    const attributes = AttributeLayout.of(stored);
    // Os atributos guardados em cada fio (`nó.porta` de saída → `domínio.nome`) e os buffers deles (`nó.porta.@domínio`).
    const flowing = new Map<string, ReadonlySet<string>>();
    const producedAttributes = new Map<string, PlannedSet>();
    for (const id of graph.setOrder()) {
        const def = graph.node(id).set!;
        animated ||= def.animated;
        const inputs = new Map<string, PlannedSet>();
        const points = new Map<string, FusedPointPlan>();
        const arriving = new Set<string>();
        const attributeInputs = new Map<string, PlannedSet>();
        const fusedReads: { domain: AttributeDomain; name: string; type: string }[] = [];
        for (const [port, type] of Object.entries(def.inputs)) {
            if (isPointInput(type)) {
                const sub = graph.pointGraphFor(`${id}.${port}`);
                if (sub !== undefined) {
                    points.set(port, fusePoint(sub, type));
                    for (const tag of sub.tags()) tags.add(tag);
                    fusedReads.push(...attributeReads(sub));
                }
                continue;
            }
            const src = graph.sourceOf(`${id}.${port}`)!;
            for (const set of Object.keys(type.sets))
                inputs.set(`${port}.${set}`, produced.get(`${src}.${set}`)!);
            for (const a of flowing.get(src) ?? []) arriving.add(a);
            for (const domain of ATTRIBUTE_DOMAINS) {
                const buffer = producedAttributes.get(`${src}.@${domain}`);
                if (buffer !== undefined) attributeInputs.set(`${port}.${domain}`, buffer);
            }
        }
        // O atributo lido — pelo nó ou por uma regra ligada a ele — tem de ter sido guardado antes, num fio que chega ao nó.
        const reads: { domain: AttributeDomain; name: string; type?: string }[] = [
            ...def.attributes.reads,
            ...fusedReads,
        ];
        for (const read of reads) {
            if (!arriving.has(`${read.domain}.${read.name}`))
                throw new NodeGraphError(
                    'unconnected-input',
                    `SetGraph: '${id}' (${def.name}) lê o atributo '${read.name}' (${read.domain}), que nenhum nó antes dele guarda`,
                    [id, read.name],
                );
            const known = attributes.get(read.name, read.domain)!;
            if (read.type !== undefined && read.type !== known.type)
                throw new NodeGraphError(
                    'type-mismatch',
                    `SetGraph: '${id}' (${def.name}) lê o atributo '${read.name}' (${read.domain}) como ${read.type}, e ele é guardado como ${known.type}`,
                    [id, read.name],
                );
        }
        const leaving = new Set(arriving);
        for (const a of def.attributes.stores) leaving.add(`${a.domain}.${a.name}`);
        const available = new Map<string, ReadonlySet<string>>();
        for (const port of Object.keys(def.outputs)) {
            available.set(port, leaving);
            flowing.set(`${id}.${port}`, leaving);
        }
        const values = valuesOf(id);
        const capacities = def.capacity({
            values,
            input: (port, set) => {
                const s = inputs.get(`${port}.${set}`);
                if (s === undefined)
                    throw new NodeGraphError(
                        'target',
                        `${def.name}: '${port}.${set}' não é conjunto de entrada`,
                        [id],
                    );
                return s.capacity;
            },
        });
        const outputs = new Map<string, PlannedSet>();
        for (const [port, type] of Object.entries(def.outputs)) {
            const from = def.through[port];
            for (const [set, schema] of Object.entries(type.sets)) {
                const local = `${port}.${set}`;
                const shared = from !== undefined ? `${from}.${set}` : def.shares[local];
                if (shared !== undefined) {
                    // A própria geometria da entrada (ou um conjunto dela): o mesmo conjunto, sem buffer novo.
                    const same = inputs.get(shared)!;
                    outputs.set(local, same);
                    produced.set(`${id}.${local}`, same);
                    continue;
                }
                const capacity = capacities[local];
                if (capacity === undefined || !Number.isInteger(capacity) || capacity < 1) {
                    throw new NodeGraphError(
                        'target',
                        `SetGraph: capacidade de '${id}.${local}' (${def.name}) inválida: ${String(capacity)}`,
                        [id, local],
                    );
                }
                const rule = def.counts[local] ?? 'cpu';
                const same = typeof rule === 'object' ? inputs.get(rule.same)! : undefined;
                const planned: PlannedSet = {
                    key: `${id}.${local}`,
                    schema,
                    capacity,
                    slot: same?.slot ?? slots++,
                    count: same !== undefined ? 'same' : (rule as 'cpu' | 'gpu'),
                };
                if (planned.count === 'cpu') cpuCounts.set(planned.slot, capacity);
                outputs.set(local, planned);
                produced.set(`${id}.${local}`, planned);
                sets.push(planned);
            }
        }
        // Os buffers de atributos das saídas: o da entrada quando a geometria só passa (a mesma quantidade de elementos
        // e nada guardado no domínio); próprio quando o nó guarda no domínio, cria a geometria ou muda a quantidade.
        const attributeOutputs = new Map<string, PlannedSet>();
        for (const [port, type] of Object.entries(def.outputs)) {
            for (const domain of ATTRIBUTE_DOMAINS) {
                const elements = type.domains[domain];
                const schema = attributes.schema(domain);
                if (elements === undefined || schema === undefined) continue;
                const element = outputs.get(`${port}.${elements}`)!;
                const rule = def.counts[`${port}.${elements}`];
                // A contagem igual à de um conjunto da entrada só traz os atributos dela quando esse conjunto é o dos
                // elementos do mesmo domínio (pontos tirados das faces de uma malha não herdam o buffer dos vértices).
                const same = typeof rule === 'object' ? rule.same.split('.') : undefined;
                const sameInput = same === undefined ? undefined : def.inputs[same[0]!];
                const sameDomain =
                    sameInput !== undefined
                    && !isPointInput(sameInput)
                    && sameInput.domains[domain] === same![1];
                const source =
                    def.through[port]
                    ?? def.shares[`${port}.${elements}`]?.split('.')[0]
                    ?? (sameDomain ? same![0] : undefined);
                const arrives =
                    source === undefined ? undefined : attributeInputs.get(`${source}.${domain}`);
                const stores =
                    def.attributes.stores.some((a) => a.domain === domain)
                    || def.attributes.owns.includes(domain);
                let planned = arrives;
                if (planned === undefined || stores) {
                    planned = {
                        key: `${id}.${port}.@${domain}`,
                        schema,
                        capacity: element.capacity,
                        slot: element.slot,
                        count: 'same',
                    };
                    sets.push(planned);
                }
                attributeOutputs.set(`${port}.${domain}`, planned);
                producedAttributes.set(`${id}.${port}.@${domain}`, planned);
            }
        }
        nodes.push({
            id,
            definition: def,
            inputs,
            outputs,
            points,
            available,
            attributeInputs,
            attributeOutputs,
        });
    }
    // Uma regra que muda com o tempo: o grafo é refeito a cada quadro.
    if (tags.has(ANIMATED_TAG)) animated = true;
    const schedule = scheduleOf(
        nodes,
        (id) =>
            new Map(
                Object.entries(graph.node(id).set!.inputs)
                    .filter(([, type]) => !isPointInput(type))
                    .map(([port]) => [port, graph.sourceOf(`${id}.${port}`)!.split('.')[0]!]),
            ),
    );
    return {
        nodes,
        sets,
        slots: Math.max(1, slots),
        cpuCounts,
        animated,
        attributes,
        tags,
        schedule,
    };
}
