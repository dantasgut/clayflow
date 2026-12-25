import { attributeTag } from '../../../scene/graph/compileSetGraph';
import { defineNode } from '../../../scene/graph/NodeDefinition';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { cellNeighborReady } from '../set/cellNeighbor';
import { cellFrame } from '../set/shaders';

// Os nós da rede de água de um relevo (spec 050, fase C): regras por célula de um campo em grade, cada uma lendo as
// oito vizinhas como estavam antes do nó que a avalia — dentro de uma repetição, uma passada. Os atributos por célula
// têm nome fixo: `water` (o nível da água, m), `receiver` (a direção para onde a célula escoa, −1 nas saídas), `flow`
// (a vazão, m³/s) e `bed` (o chão escavado, m). As mesmas contas da referência (`terrain/reference/hydrology.ts`).

const WATER = cellNeighborReady('water', 'f32');
const RECEIVER = cellNeighborReady('receiver', 'i32');
const FLOW = cellNeighborReady('flow', 'f32');
const BED = cellNeighborReady('bed', 'f32');

const common = wgslModule({
    name: 'node_terrain_flow',
    source: /* wgsl */ `
// As oito vizinhas, na ordem das direções do receptor (a oposta da direção k é (k + 4) % 8).
const FLOW_DIRECTIONS = array<vec2i, 8>(vec2i(1, 0), vec2i(1, 1), vec2i(0, 1), vec2i(-1, 1), vec2i(-1, 0),
    vec2i(-1, -1), vec2i(0, -1), vec2i(1, -1));

// O nível da água de uma célula que as passadas de enchimento ainda não alcançaram.
const FLOW_UNFILLED: f32 = 1e30;

// A célula é saída da água: está na borda do domínio ou abaixo do nível do mar.
fn flow_outlet(ground: f32, sea: f32) -> bool {
    let c = cell_coord;
    return c.x == 0 || c.y == 0 || c.x == cell_extent.x - 1 || c.y == cell_extent.y - 1 || ground <= sea;
}

// A vizinha na direção k existe (a célula não está na borda daquele lado).
fn flow_inside(k: u32) -> bool {
    let c = cell_coord + FLOW_DIRECTIONS[k];
    return c.x >= 0 && c.y >= 0 && c.x < cell_extent.x && c.y < cell_extent.y;
}

// A distância (m) até a vizinha na direção k.
fn flow_reach(k: u32) -> f32 {
    return cell_size * length(vec2f(FLOW_DIRECTIONS[k]));
}
`,
    requires: [cellFrame],
});

const waterCode = wgslModule({
    name: 'node_terrain_water',
    source: /* wgsl */ `
// O nível da água antes do enchimento: o das saídas nelas (o chão, ou o mar sobre ele), "sem teto" nas demais.
fn node_terrain_water_seed(ground: f32, sea: f32) -> f32 {
    return select(FLOW_UNFILLED, max(ground, sea), flow_outlet(ground, sea));
}

// Uma passada do enchimento das depressões (Planchon & Darboux, 2001): o chão da célula ou, mais alto, o menor nível
// das vizinhas mais a declividade mínima \`slope\` (m/m) vezes a distância.
fn node_terrain_water_fill(ground: f32, sea: f32, slope: f32) -> f32 {
    if (flow_outlet(ground, sea)) { return max(ground, sea); }
    var low = FLOW_UNFILLED;
    for (var k = 0u; k < 8u; k++) {
        low = min(low, cell_neighbor_water(FLOW_DIRECTIONS[k]) + slope * flow_reach(k));
    }
    return max(ground, low);
}

// O receptor da célula: a direção da vizinha para onde o nível da água mais cai por metro; −1 nas saídas e onde
// nenhuma vizinha é mais baixa.
fn node_terrain_receiver(ground: f32, sea: f32) -> i32 {
    if (flow_outlet(ground, sea)) { return -1; }
    let here = cell_neighbor_water(vec2i(0));
    var best = 0.0;
    var to = -1;
    for (var k = 0u; k < 8u; k++) {
        let drop = (here - cell_neighbor_water(FLOW_DIRECTIONS[k])) / length(vec2f(FLOW_DIRECTIONS[k]));
        if (drop > best) {
            best = drop;
            to = i32(k);
        }
    }
    return to;
}
`,
    requires: [common, WATER],
});

const flowCode = wgslModule({
    name: 'node_terrain_discharge',
    source: /* wgsl */ `
// A água que cai na célula e escoa (m³/s): a chuva \`rain\` (m/s) sobre a área dela.
fn node_terrain_runoff(rain: f32) -> f32 {
    return rain * cell_size * cell_size;
}

// A nascente em \`at\` (x, z) com a vazão \`flow\` (m³/s): entra na célula que a contém.
fn node_terrain_spring(position: vec3f, at: vec2f, flow: f32) -> f32 {
    // Uma célula só: o ponto na divisa de duas é da de baixo.
    let d = position.xz - at;
    let inside = all(d >= vec2f(-0.5 * cell_size)) && all(d < vec2f(0.5 * cell_size));
    return select(0.0, flow, inside);
}

// Uma passada da vazão acumulada: a própria (\`base\`) mais a das vizinhas que escoam para cá, como estavam.
fn node_terrain_accumulate(base: f32) -> f32 {
    var sum = base;
    for (var k = 0u; k < 8u; k++) {
        if (!flow_inside(k)) { continue; }
        if (cell_neighbor_receiver(FLOW_DIRECTIONS[k]) == i32((k + 4u) % 8u)) {
            sum += cell_neighbor_flow(FLOW_DIRECTIONS[k]);
        }
    }
    return sum;
}
`,
    requires: [common, RECEIVER, FLOW],
});

const bedCode = wgslModule({
    name: 'node_terrain_bed',
    source: /* wgsl */ `
// A declividade de equilíbrio do rio com a vazão \`flow\` (a lei da potência do rio em regime): ks · Q^(−θ), até \`limit\`.
fn terrain_equilibrium_slope(flow: f32, steepness: f32, concavity: f32, limit: f32) -> f32 {
    return min(limit, steepness * pow(max(flow, 1e-9), -concavity));
}

// Uma passada do perfil de equilíbrio: a cota do receptor mais a declividade de equilíbrio vezes a distância; nas
// saídas, o nível da água.
fn node_terrain_profile(steepness: f32, concavity: f32, limit: f32) -> f32 {
    let to = cell_neighbor_receiver(vec2i(0));
    if (to < 0) { return cell_neighbor_water(vec2i(0)); }
    let k = u32(to);
    return cell_neighbor_bed(FLOW_DIRECTIONS[k])
        + terrain_equilibrium_slope(cell_neighbor_flow(vec2i(0)), steepness, concavity, limit) * flow_reach(k);
}

// Uma passada do talude: nenhuma célula mais alta que uma vizinha mais a declividade \`talus\` vezes a distância.
fn node_terrain_talus(talus: f32) -> f32 {
    var low = cell_neighbor_bed(vec2i(0));
    for (var k = 0u; k < 8u; k++) {
        low = min(low, cell_neighbor_bed(FLOW_DIRECTIONS[k]) + talus * flow_reach(k));
    }
    return low;
}
`,
    requires: [common, WATER, RECEIVER, FLOW, BED],
});

const READS_WATER = attributeTag('cell', 'water', 'f32');
const READS_RECEIVER = attributeTag('cell', 'receiver', 'i32');
const READS_FLOW = attributeTag('cell', 'flow', 'f32');
const READS_BED = attributeTag('cell', 'bed', 'f32');

/**
 * Os nós da rede de água de um relevo: regras por célula de um campo em grade (`set.cells`), para `storeAttribute` nos
 * atributos `water`, `receiver`, `flow` e `bed`. `waterNetwork(...)` (`elements/water`) monta o grafo inteiro.
 *
 * - `waterSeed(ground, sea)`: o nível da água antes do enchimento.
 * - `waterFill(ground, sea, slope)`: uma passada do enchimento das depressões (lê `water` das vizinhas).
 * - `receiver(ground, sea)`: a direção de maior declive do nível da água (lê `water`).
 * - `runoff(rain)`: a chuva (m/s) sobre a célula, em m³/s.
 * - `spring(position)`: a vazão (m³/s) de uma nascente em `at`, na célula que a contém.
 * - `accumulate(base)`: uma passada da vazão acumulada (lê `receiver` e `flow`).
 * - `profile()`: uma passada do perfil de equilíbrio do rio (lê `receiver`, `flow`, `water` e `bed`).
 * - `talus()`: uma passada do talude das encostas (lê `bed`).
 */
export const terrain = {
    waterSeed: defineNode({
        name: 'terrain.waterSeed',
        inputs: { ground: 'f32', sea: 'f32' },
        outputs: { value: 'f32' },
        params: { sea: { type: 'f32', default: 0 } },
        code: waterCode,
        fn: 'node_terrain_water_seed',
    }),
    waterFill: defineNode({
        name: 'terrain.waterFill',
        inputs: { ground: 'f32', sea: 'f32', slope: 'f32' },
        outputs: { value: 'f32' },
        params: { sea: { type: 'f32', default: 0 }, slope: { type: 'f32', default: 1e-5 } },
        code: waterCode,
        fn: 'node_terrain_water_fill',
        tags: [READS_WATER],
    }),
    receiver: defineNode({
        name: 'terrain.receiver',
        inputs: { ground: 'f32', sea: 'f32' },
        outputs: { value: 'i32' },
        params: { sea: { type: 'f32', default: 0 } },
        code: waterCode,
        fn: 'node_terrain_receiver',
        tags: [READS_WATER],
    }),
    runoff: defineNode({
        name: 'terrain.runoff',
        inputs: { rain: 'f32' },
        outputs: { value: 'f32' },
        params: { rain: { type: 'f32', default: 3e-8 } },
        code: flowCode,
        fn: 'node_terrain_runoff',
    }),
    spring: defineNode({
        name: 'terrain.spring',
        inputs: { position: 'vec3f', at: 'vec2f', flow: 'f32' },
        outputs: { value: 'f32' },
        params: { at: { type: 'vec2f', default: [0, 0] }, flow: { type: 'f32', default: 1 } },
        code: flowCode,
        fn: 'node_terrain_spring',
    }),
    accumulate: defineNode({
        name: 'terrain.accumulate',
        inputs: { base: 'f32' },
        outputs: { value: 'f32' },
        code: flowCode,
        fn: 'node_terrain_accumulate',
        tags: [READS_RECEIVER, READS_FLOW],
    }),
    profile: defineNode({
        name: 'terrain.profile',
        inputs: { steepness: 'f32', concavity: 'f32', limit: 'f32' },
        outputs: { value: 'f32' },
        params: {
            steepness: { type: 'f32', default: 0.015 },
            concavity: { type: 'f32', default: 0.5 },
            limit: { type: 'f32', default: 2 },
        },
        code: bedCode,
        fn: 'node_terrain_profile',
        tags: [READS_WATER, READS_RECEIVER, READS_FLOW, READS_BED],
    }),
    talus: defineNode({
        name: 'terrain.talus',
        inputs: { talus: 'f32' },
        outputs: { value: 'f32' },
        params: { talus: { type: 'f32', default: 0.7 } },
        code: bedCode,
        fn: 'node_terrain_talus',
        tags: [READS_BED],
    }),
} as const;
