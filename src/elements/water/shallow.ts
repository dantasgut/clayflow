import type { AttributeLayout } from '../../scene/graph/AttributeLayout';
import { defineNode, type NodeDefinition } from '../../scene/graph/NodeDefinition';
import { NodeGraph, graphArgument } from '../../scene/graph/NodeGraph';
import { SetGraph } from '../../scene/graph/SetGraph';
import { defineSetNode } from '../../scene/graph/SetNode';
import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { bindPoints, type BindablePoint } from '../../scene/shaders/bindPoints';
import { wgslModule, type WgslModule } from '../../scene/shaders/WgslModule';
import { wgslResource } from '../../scene/shaders/WgslResource';
import { GraphGeometry } from '../geometry/GraphGeometry';
import { attributeChannels } from '../geometry/AttributeChannels';
import { deleteGeometry, meshOutputWith, nodes, storeAttribute } from '../nodes';
import { attributeBuffer } from '../nodes/set/attributeShaders';
import { CELLS } from '../nodes/set/schemas';
import { setCommon } from '../nodes/set/shaders';
import { SetNodeKernels } from '../nodes/set/SetNodeKernels';
import type { ReliefRule } from './network';
import { ShallowWater, type ShallowWaterOptions } from './ShallowWater';
import { WaterWetness } from './WaterWetness';
import {
    shallowWaterFoamResource,
    shallowWaterHeldResource,
    shallowWaterSample,
    shallowWaterSurfResource,
} from './shaders';

// As águas rasas montadas pelo caminho de autoria (spec 050, US5): o grafo que grava o chão, a fonte, o nível imposto e
// a profundidade inicial do `ShallowWater` (regras por célula), os nós que leem a água, e a malha da superfície.

const StoreParams = new StructSchema(
    'ShallowWaterStore',
    { count: FieldType.u32 },
    { addressSpace: 'uniform' },
);

const storeParams = wgslResource({
    name: 'shallow_water_store',
    binding: { uniform: true },
    type: { schema: StoreParams },
    frequency: 'stage',
    provider: 'private',
});

const storeOut = wgslResource({
    name: 'shallow_water_out',
    binding: { storage: 'read_write' },
    type: { wgsl: 'vec4f', array: true },
    frequency: 'stage',
    provider: 'private',
});

/** O chão de uma célula, lido dos atributos por célula do grafo: pronto, nulo. */
const storeSource: BindablePoint = Object.freeze({
    name: 'shallow_water_source',
    ready: wgslModule({
        name: 'shallow_water_source_ready',
        source: '// Sem os atributos das águas rasas no grafo (spec 050).\nfn shallow_water_source(i: u32) -> vec4f {\n    return vec4f(0.0);\n}',
    }),
});

const sources = new Map<string, WgslModule>();

/** A leitura dos atributos `bed`, `source`, `level` e `depth` por célula, para o layout do grafo. */
function sourceOf(layout: AttributeLayout): WgslModule {
    const schema = layout.schema('cell')!;
    let module = sources.get(schema.name);
    if (module === undefined) {
        const buffer = attributeBuffer(schema, 'cell', 'in');
        const at = `${buffer.name}[i]`;
        module = wgslModule({
            name: `shallow_water_source_${schema.name}`,
            source: [
                '// O chão, a fonte, o nível imposto e a profundidade inicial por célula (spec 050; gerado do layout).',
                'fn shallow_water_source(i: u32) -> vec4f {',
                `    return vec4f(${at}.bed, ${at}.source, ${at}.level, ${at}.depth);`,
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
    name: 'shallow_water_store_kernel',
    source: /* wgsl */ `
// Nó \`water.shallowInput\` (spec 050): grava no chão do \`ShallowWater\` os atributos por célula que o grafo calculou.
@compute @workgroup_size(SCAN_GROUP)
fn shallow_water_store_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = set_invocation(gid, nwg);
    if (i >= shallow_water_store.count) { return; }
    shallow_water_out[i] = shallow_water_source(i);
}
`,
    requires: [setCommon, storeParams, storeOut, storeSource.ready],
    structs: [StoreParams],
});

const INPUT_ATTRIBUTES = ['bed', 'source', 'level', 'depth'] as const;

/**
 * `shallowWaterInput`: grava no descritor `ground` do `ShallowWater` da entidade dona do grafo os atributos por célula
 * `bed` (o chão, m), `source` (a fonte de água, m/s), `level` (o nível imposto; −3·10³⁸ = nenhum) e `depth` (a
 * profundidade inicial, m). A cada gravação a água volta à profundidade inicial, em repouso.
 */
export const shallowWaterInput = defineSetNode({
    name: 'water.shallowInput',
    inputs: { cells: CELLS },
    attributes: { reads: INPUT_ATTRIBUTES.map((name) => ({ name, domain: 'cell' as const })) },
    create: (c) => {
        const k = new SetNodeKernels(c, StoreParams);
        const water = c.resources.find((r): r is ShallowWater => r instanceof ShallowWater);
        const target = water === undefined ? undefined : c.work.resources.bufferOf(water, 'ground');
        const attributes = c.attributes('input', 'cells', 'cell');
        const schema = c.layout.schema('cell');
        const count = c.input('cells', 'cells').capacity;
        const ready =
            water !== undefined
            && target !== undefined
            && target.subkind !== 'staging'
            && attributes !== undefined
            && schema !== undefined
            && water.cells === count;
        if (ready)
            k.kernel(
                'store',
                bindPoints(storeKernel, new Map([[storeSource, sourceOf(c.layout)]])),
                'shallow_water_store_main',
                [
                    [storeParams, k.params],
                    [storeOut, target],
                    [attributeBuffer(schema, 'cell', 'in'), attributes.buffer],
                ],
            );
        return {
            update: () => {
                k.write({ count });
            },
            record: (frame) => {
                if (!ready) return;
                k.direct(frame, 'water.shallow', 'store', count);
                water.seeded++;
            },
            produces: () => (ready ? [{ resource: water, descId: 'ground' }] : []),
            dispose: () => {
                k.dispose();
            },
        };
    },
});

/** As regras de um corpo de águas rasas: cada uma, os nós, as ligações e a saída (`f32`), com a posição em `graphArgument('position')`. */
export interface ShallowWaterRules {
    /** O chão (m). */
    readonly bed: ReliefRule;
    /** A profundidade inicial (m). Sem ela, seco. */
    readonly depth?: ReliefRule;
    /** A fonte de água (m/s por célula: chuva, nascente; negativa tira). Sem ela, nenhuma. */
    readonly source?: ReliefRule;
    /** O nível imposto (m; −3·10³⁸ onde não há). Sem ela, nenhum. */
    readonly level?: ReliefRule;
}

/** Sem nível imposto. */
export const NO_LEVEL = -3e38;

/**
 * O grafo que grava o chão, a fonte, o nível imposto e a profundidade inicial do corpo `water` pelas regras `rules` (os
 * nós de cada regra têm de ter nomes diferentes entre si).
 */
export function shallowWaterGraph(water: ShallowWater, rules: ShallowWaterRules): NodeGraph {
    const [width, height] = water.resolution;
    const origin = water.origin;
    const constant = (value: number): ReliefRule => {
        const id = `shallow_const_${String(value).replace(/[^0-9a-z]/gi, '_')}`;
        return {
            nodes: { [id]: nodes.math.value.with({ value }) },
            links: [],
            output: `${id}.value`,
        };
    };
    const used = {
        bed: rules.bed,
        source: rules.source ?? constant(0),
        level: rules.level ?? constant(NO_LEVEL),
        depth: rules.depth ?? constant(0),
    };
    const graph: Record<string, unknown> = {
        shallow_cells: nodes.set.cells.with({
            resolution: [width, height],
            cell: water.cell,
            center: [
                origin[0] + 0.5 * (width - 1) * water.cell,
                origin[1] + 0.5 * (height - 1) * water.cell,
            ],
        }),
        shallow_out: shallowWaterInput,
    };
    const links: (readonly [string, string])[] = [];
    let last = 'shallow_cells.cells';
    for (const name of INPUT_ATTRIBUTES) {
        const rule = used[name];
        Object.assign(graph, rule.nodes);
        links.push(...rule.links);
        graph[`shallow_${name}`] = storeAttribute(name, 'f32', 'cell', 'cells');
        links.push([last, `shallow_${name}.cells`], [rule.output, `shallow_${name}.value`]);
        last = `shallow_${name}.cells`;
    }
    links.push([last, 'shallow_out.cells']);
    return new NodeGraph({
        nodes: graph as ConstructorParameters<typeof NodeGraph>[0]['nodes'],
        links,
    });
}

/**
 * Um corpo de águas rasas (spec 050, US5): o `ShallowWater` com o grafo que grava o chão e a água inicial pelas regras
 * — `app.world.insert(shallowWater({ resolution: [256, 256], cell: 0.5 }, { bed, depth }))`.
 */
export function shallowWater(options: ShallowWaterOptions, rules: ShallowWaterRules): ShallowWater {
    const water = new ShallowWater(options);
    water.add(new SetGraph({ graph: shallowWaterGraph(water, rules) }));
    // A margem molhada: o que a água cobre e a faixa logo acima da linha dela, em qualquer material da cena.
    water.add(new WaterWetness());
    return water;
}

const readerCode = wgslModule({
    name: 'node_shallow_water',
    source: /* wgsl */ `
// A profundidade (m) abaixo da qual a folha da superfície afunda no chão. A lâmina mais fina que isto (a ponta do
// espraiamento, o filme na margem) fica abaixo do desencontro entre o chão das células e a malha do terreno — a folha
// e o chão se cortavam em dentes; ela aparece como chão molhado (\`scene_wetness\`), não como folha.
const NODE_SHALLOW_SHEET: f32 = 0.025;

// O quanto a folha desce onde a água tem a profundidade \`h\`: \`NODE_SHALLOW_SHEET\` na lâmina mais fina que
// ele, nada a partir de quatro vezes isso. A folha encontra o chão ao longo da linha em que a água tem essa
// profundidade — uma curva contínua (a profundidade é contínua), e não a borda das células molhadas, em degraus.
fn node_shallow_water_sink(h: f32) -> f32 {
    return NODE_SHALLOW_SHEET * (1.0 - smoothstep(NODE_SHALLOW_SHEET, 4.0 * NODE_SHALLOW_SHEET, h));
}

// A célula \`k\` tem água.
fn node_shallow_water_sheet(k: u32) -> bool {
    return shallow_water_state[k].x > shallow_water.dry;
}

// O nível médio da água das células molhadas em volta da célula \`c\` (as oito vizinhas), quantas são, e a
// profundidade média delas.
fn node_shallow_water_around(c: vec2i) -> vec3f {
    var sum = 0.0;
    var wet = 0.0;
    var depth = 0.0;
    for (var j = -1; j <= 1; j++) {
        for (var i = -1; i <= 1; i++) {
            let n = c + vec2i(i, j);
            if (n.x < 0 || n.y < 0 || n.x >= i32(shallow_water.width) || n.y >= i32(shallow_water.height)) { continue; }
            let k = shallow_water_index(n);
            if (!node_shallow_water_sheet(k)) { continue; }
            sum += shallow_water_ground[k].x + shallow_water_state[k].x;
            depth += shallow_water_state[k].x;
            wet += 1.0;
        }
    }
    return vec3f(sum / max(wet, 1.0), wet, depth / max(wet, 1.0));
}

// A espessura (m) do rolo da frente quebrada sobre a superfície no ponto (\`ShallowWater.dispersion\`: a frente de um
// ressalto leva um rolo de ar e água, de face a ~30° no alto caindo a ~10° no pé), interpolada das quatro células em
// volta; zero sem a dispersão.
fn node_shallow_water_roller(xz: vec2f) -> f32 {
    if (shallow_water.dispersion == 0u) { return 0.0; }
    let g = (xz - shallow_water.origin) / shallow_water.cell;
    let base = vec2i(floor(g));
    let f = g - vec2f(base);
    let a = shallow_water_surf[shallow_water_index(base)].mark.z;
    let b = shallow_water_surf[shallow_water_index(base + vec2i(1, 0))].mark.z;
    let c = shallow_water_surf[shallow_water_index(base + vec2i(0, 1))].mark.z;
    let d = shallow_water_surf[shallow_water_index(base + vec2i(1, 1))].mark.z;
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// A altura da superfície das águas rasas no ponto (com o rolo da frente quebrada). Na célula seca ao lado da água a folha segue plana, no nível das
// vizinhas molhadas: é o terreno (mais fino que a célula) que a corta na linha da água. Com o vértice seco posto
// debaixo do chão da célula, a folha mergulhava na margem pelo desenho das células e a borda saía em degraus.
fn node_shallow_water_surface(position: vec3f) -> f32 {
    let c = vec2i(round((position.xz - shallow_water.origin) / shallow_water.cell));
    if (c.x >= 0 && c.y >= 0 && c.x < i32(shallow_water.width) && c.y < i32(shallow_water.height)
        && !node_shallow_water_sheet(shallow_water_index(c))) {
        let near = node_shallow_water_around(c);
        // Onde a água das vizinhas está acima do chão desta célula (a frente da lâmina que sobe a praia), a folha
        // fica debaixo do chão dela (como a da lâmina fina): não acaba no ar, na borda da malha.
        if (near.y > 0.0) {
            return min(near.x, shallow_water_ground[shallow_water_index(c)].x - NODE_SHALLOW_SHEET);
        }
    }
    let water = shallow_water_at(position.xz);
    return water.x + node_shallow_water_roller(position.xz) - node_shallow_water_sink(water.y);
}

// 1 onde a célula do ponto está seca e não tem vizinha molhada (o vértice sai da malha), 0 no resto.
fn node_shallow_water_ashore(position: vec3f) -> f32 {
    let c = vec2i(round((position.xz - shallow_water.origin) / shallow_water.cell));
    if (c.x < 0 || c.y < 0 || c.x >= i32(shallow_water.width) || c.y >= i32(shallow_water.height)) { return 1.0; }
    if (node_shallow_water_sheet(shallow_water_index(c))) { return 0.0; }
    return select(1.0, 0.0, node_shallow_water_around(c).y > 0.0);
}

// No ponto do plano \`at\`: (a velocidade em x, a profundidade, a velocidade em z).
fn node_shallow_water_stream(at: vec2f) -> vec3f {
    let s = shallow_water_at(at);
    return vec3f(s.z, s.y, s.w);
}

// 1 se a célula do ponto está segurada pela água de partículas (spec 050, US4), 0 se não.
fn node_shallow_water_held(position: vec3f) -> f32 {
    let c = vec2i(round((position.xz - shallow_water.origin) / shallow_water.cell));
    if (c.x < 0 || c.y < 0 || c.x >= i32(shallow_water.width) || c.y >= i32(shallow_water.height)) { return 0.0; }
    return select(0.0, 1.0, shallow_water_held[u32(c.y) * shallow_water.width + u32(c.x)].x > 0.0);
}

// A face de uma queda (spec 050, US6): 1 quando, entre as quatro células em volta do ponto, uma molhada despeja numa
// de superfície abaixo do chão dela por mais de uma célula e meia (a margem inclinada com um fio de água não é queda).
// A malha da superfície não tem face ali: a água que cai não é uma superfície de altura — é a das partículas.
fn node_shallow_water_drop(position: vec3f) -> f32 {
    let base = vec2i(floor((position.xz - shallow_water.origin) / shallow_water.cell));
    let steep = 1.5 * shallow_water.cell;
    var top = -3.0e38;
    var low = 3.0e38;
    for (var k = 0; k < 4; k++) {
        let c = base + vec2i(k & 1, k >> 1);
        if (c.x < 0 || c.y < 0 || c.x >= i32(shallow_water.width) || c.y >= i32(shallow_water.height)) { continue; }
        let i = shallow_water_index(c);
        let bed = shallow_water_ground[i].x;
        let depth = shallow_water_state[i].x;
        if (depth > shallow_water.dry) { top = max(top, bed); }
        low = min(low, bed + depth);
    }
    return select(0.0, 1.0, low < top - steep);
}

// A distância (m) do ponto à borda do domínio: positiva dentro (até o lado mais próximo), negativa fora.
fn node_shallow_water_inside(position: vec3f) -> f32 {
    let size = vec2f(f32(shallow_water.width - 1u), f32(shallow_water.height - 1u)) * shallow_water.cell;
    let q = position.xz - shallow_water.origin;
    let near = min(q, size - q);
    if (near.x >= 0.0 && near.y >= 0.0) { return min(near.x, near.y); }
    return -length(max(-near, vec2f(0.0)));
}

// O deslocamento (x, 0, z) que leva o ponto de dentro do domínio, a até \`reach\` metros da borda, ao ponto mais
// próximo dela; zero fora do domínio e mais para dentro.
fn node_shallow_water_to_edge(position: vec3f, reach: f32) -> vec3f {
    let size = vec2f(f32(shallow_water.width - 1u), f32(shallow_water.height - 1u)) * shallow_water.cell;
    let q = position.xz - shallow_water.origin;
    let near = min(q, size - q);
    if (near.x < 0.0 || near.y < 0.0 || min(near.x, near.y) > reach) { return vec3f(0.0); }
    if (near.x <= near.y) { return vec3f(select(size.x, 0.0, q.x < size.x - q.x) - q.x, 0.0, 0.0); }
    return vec3f(0.0, 0.0, select(size.y, 0.0, q.y < size.y - q.y) - q.y);
}

// A cobertura de espuma (0 a 1) no ponto, interpolada das quatro células em volta (spec 050, T077).
fn node_shallow_water_foam(position: vec3f) -> f32 {
    let g = (position.xz - shallow_water.origin) / shallow_water.cell;
    let base = vec2i(floor(g));
    let f = g - vec2f(base);
    let a = shallow_water_foam[shallow_water_index(base)].x;
    let b = shallow_water_foam[shallow_water_index(base + vec2i(1, 0))].x;
    let c = shallow_water_foam[shallow_water_index(base + vec2i(0, 1))].x;
    let d = shallow_water_foam[shallow_water_index(base + vec2i(1, 1))].x;
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
`,
    requires: [
        shallowWaterSample,
        shallowWaterHeldResource,
        shallowWaterFoamResource,
        shallowWaterSurfResource,
    ],
    structs: [ShallowWater.surfSchema],
});

/**
 * Os atributos por vértice da malha da superfície das águas rasas que chegam ao material: a espuma (a cobertura, 0 a
 * 1) e a água no ponto — `flow` = (a velocidade em x, a profundidade, a velocidade em z).
 */
export const SHALLOW_WATER_CHANNELS = attributeChannels([
    { name: 'foam', type: 'f32' },
    { name: 'flow', type: 'vec3f' },
]);

/** Os nós de regra que leem um corpo de águas rasas. */
export interface ShallowWaterNodes {
    /** `surface(position)`: a altura da superfície da água no ponto (5 cm debaixo do chão onde está seco). */
    readonly surface: NodeDefinition;
    /** `stream(at)`: no ponto do plano `at`, (a velocidade em x, a profundidade, a velocidade em z). */
    readonly stream: NodeDefinition;
    /** `held(position)`: 1 onde a água do ponto é de partículas (a região da água acionada), 0 onde é do corpo. */
    readonly held: NodeDefinition;
    /** `foam(position)`: a cobertura de espuma da água no ponto (0 a 1). */
    readonly foam: NodeDefinition;
    /** `ashore(position)`: 1 onde o ponto está no seco e longe da água (o vértice sai da malha), 0 no resto. */
    readonly ashore: NodeDefinition;
    /** `drop(position)`: 1 onde o ponto fica na face de uma queda (a malha da superfície não tem face ali), 0 no resto. */
    readonly drop: NodeDefinition;
    /** `inside(position)`: a distância (m) do ponto à borda do domínio — positiva dentro, negativa fora. */
    readonly inside: NodeDefinition;
    /**
     * `toEdge(position, reach)`: o deslocamento (x, 0, z) que leva o ponto de dentro do domínio, a até `reach` metros
     * da borda, ao ponto mais próximo dela (a malha de outra água que acaba na borda deste corpo); zero no resto.
     */
    readonly toEdge: NodeDefinition;
}

const readers = new WeakMap<ShallowWater, ShallowWaterNodes>();
let serial = 0;

/**
 * Os nós que leem o corpo `water` numa regra. O grafo que os usa roda depois do estágio das águas rasas, a cada quadro
 * em que ele avança a água (a malha da superfície sai com a água do próprio quadro).
 */
export function shallowWaterNodes(water: ShallowWater): ShallowWaterNodes {
    let known = readers.get(water);
    if (known === undefined) {
        const id = serial++;
        known = Object.freeze({
            surface: defineNode({
                name: `water.shallow.surface.${id}`,
                inputs: { position: 'vec3f' },
                outputs: { value: 'f32' },
                code: readerCode,
                fn: 'node_shallow_water_surface',
                subject: water,
            }),
            stream: defineNode({
                name: `water.shallow.stream.${id}`,
                inputs: { at: 'vec2f' },
                outputs: { value: 'vec3f' },
                code: readerCode,
                fn: 'node_shallow_water_stream',
                subject: water,
            }),
            held: defineNode({
                name: `water.shallow.held.${id}`,
                inputs: { position: 'vec3f' },
                outputs: { value: 'f32' },
                code: readerCode,
                fn: 'node_shallow_water_held',
                subject: water,
            }),
            foam: defineNode({
                name: `water.shallow.foam.${id}`,
                inputs: { position: 'vec3f' },
                outputs: { value: 'f32' },
                code: readerCode,
                fn: 'node_shallow_water_foam',
                subject: water,
            }),
            ashore: defineNode({
                name: `water.shallow.ashore.${id}`,
                inputs: { position: 'vec3f' },
                outputs: { value: 'f32' },
                code: readerCode,
                fn: 'node_shallow_water_ashore',
                subject: water,
            }),
            drop: defineNode({
                name: `water.shallow.drop.${id}`,
                inputs: { position: 'vec3f' },
                outputs: { value: 'f32' },
                code: readerCode,
                fn: 'node_shallow_water_drop',
                subject: water,
            }),
            inside: defineNode({
                name: `water.shallow.inside.${id}`,
                inputs: { position: 'vec3f' },
                outputs: { value: 'f32' },
                code: readerCode,
                fn: 'node_shallow_water_inside',
                subject: water,
            }),
            toEdge: defineNode({
                name: `water.shallow.toEdge.${id}`,
                inputs: { position: 'vec3f', reach: 'f32' },
                outputs: { value: 'vec3f' },
                code: readerCode,
                fn: 'node_shallow_water_to_edge',
                subject: water,
            }),
        });
        readers.set(water, known);
    }
    return known;
}

/**
 * A superfície de um corpo de águas rasas como malha (spec 050): uma grade com um vértice por célula do corpo, a altura
 * a da superfície da água (refeita a cada quadro), pronta para receber o material e a transformação — no centro do
 * domínio: `shallowWaterSurface(water).add(new StandardMaterial()).add(freshWater()).add(new Transform({ position:
 * [...water.center, 1] }))`.
 */
export function shallowWaterSurface(water: ShallowWater): SetGraph {
    const [width, height] = water.resolution;
    const size: [number, number] = [(width - 1) * water.cell, (height - 1) * water.cell];
    const graph = new NodeGraph({
        nodes: {
            // A grade põe o primeiro eixo ao longo de z: a resolução e o tamanho vão trocados.
            grid: nodes.set.grid.with({ resolution: [height, width], size: [size[1], size[0]] }),
            at: graphArgument('position'),
            // A grade nasce em volta da origem do dono (posto no centro do domínio): o ponto do corpo é o dela mais o
            // centro.
            center: nodes.math.value3.with({ value: [...water.center] }),
            world: nodes.math.add3,
            level: shallowWaterNodes(water).surface,
            lift: nodes.set.displace.with({ scale: 1 }),
            // Onde a água é de partículas (a região da água acionada), a malha tem um buraco: a superfície ali é a
            // das partículas. A regra lê o ponto do corpo antes de a altura entrar (a grade plana).
            held: shallowWaterNodes(water).held,
            // Fora da água (a célula seca sem vizinha molhada) a malha também não existe.
            ashore: shallowWaterNodes(water).ashore,
            away: nodes.math.max,
            // Na face de uma queda a malha não tem face: a água que cai é a das partículas.
            edge: shallowWaterNodes(water).drop,
            fall: deleteGeometry('face'),
            open: deleteGeometry('point'),
            normals: nodes.set.recomputeNormals,
            // A espuma por vértice, para o material (`freshWater({ foam: true })`).
            froth: shallowWaterNodes(water).foam,
            foam: storeAttribute('foam', 'f32'),
            // A velocidade e a profundidade por vértice (a espuma do material anda com a água).
            parts: nodes.math.split3,
            plan: nodes.math.combine2,
            stream: shallowWaterNodes(water).stream,
            flow: storeAttribute('flow', 'vec3f'),
            out: meshOutputWith(SHALLOW_WATER_CHANNELS),
        },
        links: [
            ['at.value', 'world.a'],
            ['center.value', 'world.b'],
            ['world.value', 'level.position'],
            ['level.value', 'lift.height'],
            ['grid.mesh', 'lift.mesh'],
            ['world.value', 'held.position'],
            ['world.value', 'ashore.position'],
            ['held.value', 'away.a'],
            ['ashore.value', 'away.b'],
            ['away.value', 'open.selection'],
            ['lift.mesh', 'open.mesh'],
            ['world.value', 'edge.position'],
            ['edge.value', 'fall.selection'],
            ['open.mesh', 'fall.mesh'],
            ['fall.mesh', 'normals.mesh'],
            ['world.value', 'froth.position'],
            ['froth.value', 'foam.value'],
            ['normals.mesh', 'foam.mesh'],
            ['world.value', 'parts.v'],
            ['parts.x', 'plan.x'],
            ['parts.z', 'plan.y'],
            ['plan.value', 'stream.at'],
            ['stream.value', 'flow.value'],
            ['foam.mesh', 'flow.mesh'],
            ['flow.mesh', 'out.mesh'],
        ],
    });
    return new SetGraph({ graph }).add(
        new GraphGeometry({
            vertexCapacity: width * height,
            indexCapacity: (width - 1) * (height - 1) * 6,
            attributes: SHALLOW_WATER_CHANNELS,
        }),
    );
}
