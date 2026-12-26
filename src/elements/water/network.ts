import { defineNode, type NodeDefinition } from '../../scene/graph/NodeDefinition';
import { NodeGraph, graphArgument } from '../../scene/graph/NodeGraph';
import { SetGraph } from '../../scene/graph/SetGraph';
import { defineSetNode } from '../../scene/graph/SetNode';
import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import type { BindablePoint } from '../../scene/shaders/bindPoints';
import { bindPoints } from '../../scene/shaders/bindPoints';
import { wgslModule, type WgslModule } from '../../scene/shaders/WgslModule';
import { wgslResource } from '../../scene/shaders/WgslResource';
import type { AttributeLayout } from '../../scene/graph/AttributeLayout';
import { attributeInput, nodes, storeAttribute } from '../nodes';
import { attributeBuffer } from '../nodes/set/attributeShaders';
import { CELLS } from '../nodes/set/schemas';
import { setCommon } from '../nodes/set/shaders';
import { SetNodeKernels } from '../nodes/set/SetNodeKernels';
import { waterNetworkSample } from './shaders';
import { WaterNetwork, type ReliefRule, type WaterNetworkOptions } from './WaterNetwork';

// A rede de água de um relevo (spec 050, US2), montada como grafo de geometria: o campo em grade do domínio, as
// regras por célula da rede (`nodes.terrain.*`) em repetições com teto de passadas por quadro, e o nó que grava o
// resultado no `WaterNetwork`. E os nós com que o grafo do relevo (e o material dele) leem a rede.

const StoreParams = new StructSchema(
    'WaterNetworkStore',
    { count: FieldType.u32 },
    { addressSpace: 'uniform' },
);

const storeParams = wgslResource({
    name: 'water_network_store',
    binding: { uniform: true },
    type: { schema: StoreParams },
    frequency: 'stage',
    provider: 'private',
});

const storeOut = wgslResource({
    name: 'water_network_out',
    binding: { storage: 'read_write' },
    type: { wgsl: 'vec4f', array: true },
    frequency: 'stage',
    provider: 'private',
});

/** Os dois `vec4f` de uma célula, lidos dos atributos por célula do grafo: pronto, nulos. */
const storeSource: BindablePoint = Object.freeze({
    name: 'water_network_source',
    ready: wgslModule({
        name: 'water_network_source_ready',
        source: '// Sem os atributos da rede no grafo (spec 050).\nfn water_network_first(i: u32) -> vec4f {\n    return vec4f(0.0);\n}\nfn water_network_second(i: u32) -> vec4f {\n    return vec4f(0.0);\n}',
    }),
});

const sources = new Map<string, WgslModule>();

/** A leitura dos atributos da rede (`bed`, `water`, `flow`, `receiver`, `relief`) por célula, para o layout do grafo. */
function sourceOf(layout: AttributeLayout): WgslModule {
    const schema = layout.schema('cell')!;
    let module = sources.get(schema.name);
    if (module === undefined) {
        const buffer = attributeBuffer(schema, 'cell', 'in');
        const at = `${buffer.name}[i]`;
        module = wgslModule({
            name: `water_network_source_${schema.name}`,
            source: [
                '// Os atributos da rede de água por célula (spec 050; gerado do layout).',
                'fn water_network_first(i: u32) -> vec4f {',
                `    return vec4f(${at}.bed, ${at}.water, ${at}.flow, f32(${at}.receiver));`,
                '}',
                'fn water_network_second(i: u32) -> vec4f {',
                // O w marca o campo como gravado (os leitores conferem o da primeira célula).
                `    return vec4f(${at}.relief, 0.0, 0.0, 1.0);`,
                '}',
            ].join('\n'),
            requires: [buffer],
            structs: [schema],
        });
        sources.set(schema.name, module);
    }
    return module;
}

const storeKernel = wgslModule({
    name: 'water_network_store_kernel',
    source: /* wgsl */ `
// Nó \`water.networkOutput\` (spec 050): grava no campo do \`WaterNetwork\` os atributos por célula que o grafo calculou.
@compute @workgroup_size(SCAN_GROUP)
fn water_network_store_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= water_network_store.count) { return; }
    water_network_out[2u * i] = water_network_first(i);
    water_network_out[2u * i + 1u] = water_network_second(i);
}
`,
    requires: [setCommon, storeParams, storeOut, storeSource.ready],
    structs: [StoreParams],
});

const NETWORK_ATTRIBUTES = ['bed', 'water', 'flow', 'receiver', 'relief'] as const;

/**
 * `waterNetworkOutput`: grava no campo do `WaterNetwork` da entidade dona do grafo os atributos por célula `bed`,
 * `water`, `flow`, `receiver` e `relief` do campo em grade, e marca a rede como calculada. Sem `WaterNetwork` na
 * entidade, ou com a grade de outro tamanho, não grava nada.
 */
export const waterNetworkOutput = defineSetNode({
    name: 'water.networkOutput',
    inputs: { cells: CELLS },
    attributes: { reads: NETWORK_ATTRIBUTES.map((name) => ({ name, domain: 'cell' as const })) },
    create: (c) => {
        const k = new SetNodeKernels(c, StoreParams);
        const network = c.resources.find((r): r is WaterNetwork => r instanceof WaterNetwork);
        const target =
            network === undefined ? undefined : c.work.resources.bufferOf(network, 'field');
        const attributes = c.attributes('input', 'cells', 'cell');
        const schema = c.layout.schema('cell');
        const count = c.input('cells', 'cells').capacity;
        const ready =
            network !== undefined
            && target !== undefined
            && target.subkind !== 'staging'
            && attributes !== undefined
            && schema !== undefined
            && network.cells === count;
        if (ready)
            k.kernel(
                'store',
                bindPoints(storeKernel, new Map([[storeSource, sourceOf(c.layout)]])),
                'water_network_store_main',
                [
                    [storeParams, k.params],
                    [storeOut, target],
                    [attributeBuffer(schema, 'cell', 'in'), attributes.buffer],
                ],
            );
        return {
            update: () => {
                k.write({ count });
                // Valores novos: a rede volta a ser calculada (o campo de antes vale até o novo ser gravado).
                if (network !== undefined) network.ready = false;
            },
            record: (frame) => {
                if (!ready) return;
                k.direct(frame, 'water.network', 'store', count);
                network.ready = true;
            },
            produces: () => (ready ? [{ resource: network, descId: 'field' }] : []),
            dispose: () => {
                k.dispose();
            },
        };
    },
});

export type { ReliefRule };

/**
 * O grafo que calcula a rede de água do relevo `relief` (a regra de altura; no domínio, o lado da célula é o da rede:
 * o detalhe menor que ela fica de fora) com as opções de `network`: o relevo por célula; o enchimento das depressões; o
 * receptor e a vazão; com a erosão, o perfil de equilíbrio dos rios, o relevo escavado até ele e o talude das encostas,
 * e de novo o enchimento, o receptor e a vazão sobre o chão escavado; e a gravação no `WaterNetwork`. As repetições têm
 * as passadas que o caminho mais longo do domínio pede (quatro vezes o lado, em células) e o teto por quadro das opções.
 */
export function waterNetworkGraph(network: WaterNetwork, relief: ReliefRule): NodeGraph {
    const o = network.options;
    const n = o.resolution;
    const long = 4 * n;
    const perFrame = o.passesPerFrame;
    const sea = { sea: o.seaLevel };
    type Nodes = ConstructorParameters<typeof NodeGraph>[0]['nodes'];
    const graph: { -readonly [K in keyof Nodes]: Nodes[K] } = { ...relief.nodes };
    const links: (readonly [string, string])[] = [...relief.links];
    let last = 'net_cells.cells';
    /** Guarda `value` no atributo `name` do campo que vem de `last`. */
    const store = (id: string, name: string, type: 'f32' | 'i32', value: string): void => {
        graph[id] = storeAttribute(name, type, 'cell', 'cells');
        links.push([last, `${id}.cells`], [value, `${id}.value`]);
        last = `${id}.cells`;
    };
    /** Repete `times` vezes a regra `value` no atributo `name`. */
    const repeat = (id: string, name: string, value: string, times: number): void => {
        graph[`${id}_open`] = nodes.set.cellsRepeatBegin;
        graph[`${id}_close`] = nodes.set.cellsRepeatEnd.with({ times, perFrame });
        links.push([last, `${id}_open.cells`]);
        const open = `${id}_open.cells`;
        last = open;
        store(id, name, 'f32', value);
        links.push([last, `${id}_close.cells`], [open, `${id}_close.begin`]);
        last = `${id}_close.cells`;
    };
    graph.net_cells = nodes.set.cells.with({
        resolution: [n, n],
        cell: network.cell,
        center: [...o.center],
    });
    graph.net_rain = nodes.terrain.runoff.with({ rain: network.rainRate });
    // A água que cada célula recebe: a chuva e as nascentes que caem nela.
    let base = 'net_rain.value';
    if (o.springs.length > 0) graph.net_spring_at = graphArgument('position');
    o.springs.forEach((spring, k) => {
        graph[`net_spring${k}`] = nodes.terrain.spring.with({
            at: [...spring.at],
            flow: spring.flow,
        });
        graph[`net_base${k}`] = nodes.math.add;
        links.push(
            ['net_spring_at.value', `net_spring${k}.position`],
            [base, `net_base${k}.a`],
            [`net_spring${k}.value`, `net_base${k}.b`],
        );
        base = `net_base${k}.value`;
    });
    store('net_relief', 'relief', 'f32', relief.output);
    /** O enchimento, o receptor e a vazão sobre o chão do atributo `ground`. */
    const drain = (tag: string, ground: string): void => {
        graph[`${tag}_ground`] = attributeInput(ground, 'f32', 'cell').with({});
        graph[`${tag}_seed`] = nodes.terrain.waterSeed.with(sea);
        graph[`${tag}_fill`] = nodes.terrain.waterFill.with({ ...sea, slope: o.minSlope });
        graph[`${tag}_to`] = nodes.terrain.receiver.with(sea);
        graph[`${tag}_sum`] = nodes.terrain.accumulate;
        links.push(
            [`${tag}_ground.value`, `${tag}_seed.ground`],
            [`${tag}_ground.value`, `${tag}_fill.ground`],
            [`${tag}_ground.value`, `${tag}_to.ground`],
            [base, `${tag}_sum.base`],
        );
        store(`${tag}_water0`, 'water', 'f32', `${tag}_seed.value`);
        repeat(`${tag}_water`, 'water', `${tag}_fill.value`, long);
        store(`${tag}_receiver`, 'receiver', 'i32', `${tag}_to.value`);
        store(`${tag}_flow0`, 'flow', 'f32', base);
        repeat(`${tag}_flow`, 'flow', `${tag}_sum.value`, long);
    };
    drain('net_a', 'relief');
    if (o.erosion) {
        graph.net_level = attributeInput('water', 'f32', 'cell').with({});
        graph.net_profile = nodes.terrain.profile.with({
            steepness: o.steepness,
            concavity: o.concavity,
            limit: 2 * o.talus,
        });
        graph.net_before = attributeInput('relief', 'f32', 'cell').with({});
        graph.net_reached = attributeInput('bed', 'f32', 'cell').with({});
        graph.net_lower = nodes.math.min;
        graph.net_slide = nodes.terrain.talus.with({ talus: o.talus });
        links.push(['net_before.value', 'net_lower.a'], ['net_reached.value', 'net_lower.b']);
        // A resistência da rocha: o perfil não desce mais que ela abaixo do relevo, em cada passada — rio acima do
        // ponto que resistiu, o perfil parte da cota que ficou (a queda fica onde a rocha é dura).
        let profile = 'net_profile.value';
        if (o.resistance !== undefined) {
            Object.assign(graph, o.resistance.nodes);
            links.push(...o.resistance.links);
            store('net_hard', 'hard', 'f32', o.resistance.output);
            graph.net_hardness = attributeInput('hard', 'f32', 'cell').with({});
            graph.net_floor = nodes.math.sub;
            graph.net_hold = nodes.math.max;
            links.push(
                ['net_before.value', 'net_floor.a'],
                ['net_hardness.value', 'net_floor.b'],
                ['net_profile.value', 'net_hold.a'],
                ['net_floor.value', 'net_hold.b'],
            );
            profile = 'net_hold.value';
        }
        store('net_bed0', 'bed', 'f32', 'net_level.value');
        repeat('net_bed', 'bed', profile, long);
        store('net_carved', 'bed', 'f32', 'net_lower.value');
        // O talude também respeita a rocha: o paredão duro não desmorona até os 35°.
        let slide = 'net_slide.value';
        if (o.resistance !== undefined) {
            graph.net_stand = nodes.math.max;
            links.push(['net_slide.value', 'net_stand.a'], ['net_floor.value', 'net_stand.b']);
            slide = 'net_stand.value';
        }
        repeat('net_talus', 'bed', slide, Math.max(64, n / 4));
        drain('net_b', 'bed');
    } else {
        graph.net_same = attributeInput('relief', 'f32', 'cell').with({});
        store('net_bed0', 'bed', 'f32', 'net_same.value');
    }
    graph.net_out = waterNetworkOutput;
    links.push([last, 'net_out.cells']);
    return new NodeGraph({ nodes: graph, links });
}

/**
 * A rede de água de um relevo (spec 050, US2): o `WaterNetwork` com o grafo que a calcula, para pôr na cena —
 * `app.world.insert(waterNetwork(relief, { rain: 1.2 }))`. O relevo e os rios que a leem: `terrain({ water: … })`.
 */
export function waterNetwork(relief: ReliefRule, options: WaterNetworkOptions = {}): WaterNetwork {
    const network = new WaterNetwork(options);
    network.add(new SetGraph({ graph: waterNetworkGraph(network, relief) }));
    return network;
}

/** Os nós de regra que leem uma rede de água. */
export interface WaterNetworkNodes {
    /** `cut(position)`: o quanto a água escavou o relevo no ponto (m ≥ 0). */
    readonly cut: NodeDefinition;
    /**
     * `channel(position, ground)`: o chão com o leito do rio escavado — (o chão, a marca: 1 no leito, de 1 a 0 pela
     * margem, 0 no seco; o nível da água do rio, ou −3·10³⁸ longe dele).
     */
    readonly channel: NodeDefinition;
    /** `standing(position)`: a água parada no ponto — (o nível, a profundidade no domínio grosso; 0 = não há), em x e y. */
    readonly standing: NodeDefinition;
    /**
     * `surface(position, eye)`: a altura da superfície da água doce no ponto (rio ou lago, até uma margem além da água
     * que cresce com a distância à vista `eye`: `slack` metros por metro); 50 m abaixo do nível do mar onde não há água
     * e dentro da caixa excluída (`skip_min`, `skip_max`: x e z).
     */
    readonly surface: NodeDefinition;
    /** `dry(position, eye)`: 1 onde `surface` não tem água (o vértice a apagar da malha), 0 onde tem. */
    readonly dry: NodeDefinition;
    /** `level(position)`: o nível da água no ponto (o do rio dentro do leito, o do lago), ou −3·10³⁸ sem água. */
    readonly level: NodeDefinition;
    /**
     * `over(position, ground)`: a profundidade da água da rede sobre o chão `ground` (o de `channel`) — o nível menos o
     * chão, zero sem água; numa queda, no máximo a profundidade do leito (a água cai livre, não enche o desnível).
     */
    readonly over: NodeDefinition;
    /** `stream(at)`: no ponto do plano `at`, (a velocidade da correnteza em x, a profundidade da água, a velocidade em z). */
    readonly stream: NodeDefinition;
}

const readers = new WeakMap<WaterNetwork, WaterNetworkNodes>();
let serial = 0;

const readerCode = wgslModule({
    name: 'node_water_network',
    source: /* wgsl */ `
fn node_water_network_cut(position: vec3f) -> f32 {
    return water_network_cut(position.xz);
}

fn node_water_network_channel(position: vec3f, ground: f32) -> vec3f {
    return water_network_channel(position.xz, ground);
}

fn node_water_network_over(position: vec3f, ground: f32) -> f32 {
    return water_network_over(position.xz, ground);
}

fn node_water_network_standing(position: vec3f) -> vec3f {
    return vec3f(water_network_standing(position.xz), 0.0);
}

// A folha da água doce no ponto: o nível do rio até margin metros além da margem dele (a malha passa um pouco da
// água e o terreno a corta), o do lago, e o marco "sem água" (50 m abaixo do nível do mar) no resto e dentro da caixa
// excluída (onde outra água é desenhada: um trecho de águas rasas). A margem acompanha a célula da malha, que cresce com
// a distância à vista (slack metros por metro).
fn node_water_network_sheet(position: vec3f, eye: vec3f, slack: f32, skip_min: vec2f, skip_max: vec2f) -> f32 {
    let none = water_network.sea - 50.0;
    if (all(position.xz > skip_min) && all(position.xz < skip_max)) { return none; }
    if (!water_network_ready()) { return none; }
    let margin = max(0.5, slack * distance(position.xz, eye.xz));
    var level = none;
    let river = water_network_river(position.xz);
    if (river.edge <= margin) { level = river.level; }
    let lake = water_network_standing(position.xz);
    if (lake.y > 0.0 && lake.x > water_network.sea + 1e-3 && lake.x >= level) { level = lake.x; }
    return level;
}

fn node_water_network_surface(position: vec3f, eye: vec3f, slack: f32, skip_min: vec2f, skip_max: vec2f) -> f32 {
    return node_water_network_sheet(position, eye, slack, skip_min, skip_max);
}

// 1 onde a folha da água doce não tem água (o vértice sai da malha), 0 onde tem.
fn node_water_network_dry(position: vec3f, eye: vec3f, slack: f32, skip_min: vec2f, skip_max: vec2f) -> f32 {
    let level = node_water_network_sheet(position, eye, slack, skip_min, skip_max);
    return select(0.0, 1.0, level <= water_network.sea - 49.0);
}

fn node_water_network_level(position: vec3f) -> f32 {
    return water_network_level(position.xz);
}

fn node_water_network_stream(at: vec2f) -> vec3f {
    let s = water_network_surface(at);
    return vec3f(s.z, s.y, s.w);
}
`,
    requires: [waterNetworkSample],
});

/**
 * Os nós que leem a rede `network` numa regra (o relevo que a água escavou, o leito dos rios, os lagos). O grafo que
 * os usa é refeito no quadro em que a rede termina de ser calculada.
 */
export function waterNetworkNodes(network: WaterNetwork): WaterNetworkNodes {
    let known = readers.get(network);
    if (known === undefined) {
        const id = serial++;
        known = Object.freeze({
            cut: defineNode({
                name: `water.network.cut.${id}`,
                inputs: { position: 'vec3f' },
                outputs: { value: 'f32' },
                code: readerCode,
                fn: 'node_water_network_cut',
                subject: network,
            }),
            channel: defineNode({
                name: `water.network.channel.${id}`,
                inputs: { position: 'vec3f', ground: 'f32' },
                outputs: { value: 'vec3f' },
                code: readerCode,
                fn: 'node_water_network_channel',
                subject: network,
            }),
            over: defineNode({
                name: `water.network.over.${id}`,
                inputs: { position: 'vec3f', ground: 'f32' },
                outputs: { value: 'f32' },
                code: readerCode,
                fn: 'node_water_network_over',
                subject: network,
            }),
            surface: defineNode({
                name: `water.network.surface.${id}`,
                inputs: {
                    position: 'vec3f',
                    eye: 'vec3f',
                    slack: 'f32',
                    skip_min: 'vec2f',
                    skip_max: 'vec2f',
                },
                outputs: { value: 'f32' },
                params: {
                    slack: { type: 'f32', default: 0.03 },
                    skip_min: { type: 'vec2f', default: [0, 0] },
                    skip_max: { type: 'vec2f', default: [0, 0] },
                },
                code: readerCode,
                fn: 'node_water_network_surface',
                subject: network,
            }),
            dry: defineNode({
                name: `water.network.dry.${id}`,
                inputs: {
                    position: 'vec3f',
                    eye: 'vec3f',
                    slack: 'f32',
                    skip_min: 'vec2f',
                    skip_max: 'vec2f',
                },
                outputs: { value: 'f32' },
                params: {
                    slack: { type: 'f32', default: 0.03 },
                    skip_min: { type: 'vec2f', default: [0, 0] },
                    skip_max: { type: 'vec2f', default: [0, 0] },
                },
                code: readerCode,
                fn: 'node_water_network_dry',
                subject: network,
            }),
            level: defineNode({
                name: `water.network.level.${id}`,
                inputs: { position: 'vec3f' },
                outputs: { value: 'f32' },
                code: readerCode,
                fn: 'node_water_network_level',
                subject: network,
            }),
            stream: defineNode({
                name: `water.network.stream.${id}`,
                inputs: { at: 'vec2f' },
                outputs: { value: 'vec3f' },
                code: readerCode,
                fn: 'node_water_network_stream',
            }),
            standing: defineNode({
                name: `water.network.standing.${id}`,
                inputs: { position: 'vec3f' },
                outputs: { value: 'vec3f' },
                code: readerCode,
                fn: 'node_water_network_standing',
                subject: network,
            }),
        });
        readers.set(network, known);
    }
    return known;
}
