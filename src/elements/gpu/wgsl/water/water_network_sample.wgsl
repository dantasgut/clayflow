// A leitura da rede de água de um relevo (spec 050, fase C): o campo do `WaterNetwork` — por célula do domínio, o chão
// escavado, o nível da água, a vazão e o receptor (a vizinha para onde a célula escoa), e o relevo de antes da água — e
// o que se deriva dele num ponto do plano: o quanto a água escavou ali, o nível da água parada (o lago, o mar) e o rio
// mais perto, como curva.
//
// O rio entre as células: a água de uma célula vem das vizinhas que escoam para ela e vai para o receptor dela. O
// trecho que passa pela célula c, vindo da doadora d, é a curva de Bézier de segundo grau do meio do caminho d–c ao
// meio do caminho c–receptor, com o centro de c como ponto de controle: os trechos se emendam com a mesma tangente, e
// todos os que chegam a c terminam no mesmo ponto (a confluência). O nível ao longo da curva é interpolado do mesmo
// jeito, e só desce.
// Requer: water_network (os parâmetros), water_network_field.

// As oito vizinhas, na ordem das direções do receptor (a oposta da direção k é (k + 4) % 8).
const WATER_NETWORK_DIRECTIONS = array<vec2i, 8>(vec2i(1, 0), vec2i(1, 1), vec2i(0, 1), vec2i(-1, 1), vec2i(-1, 0),
    vec2i(-1, -1), vec2i(0, -1), vec2i(1, -1));

// A profundidade (m) de água parada a partir da qual a célula é lago (e não leito de rio).
const WATER_NETWORK_STANDING: f32 = 0.3;

// Uma célula do domínio.
struct WaterNetworkCell {
    bed: f32,
    level: f32,
    flow: f32,
    receiver: i32,
    relief: f32,
}

fn water_network_index(c: vec2i) -> u32 {
    let q = clamp(c, vec2i(0), vec2i(i32(water_network.width) - 1, i32(water_network.height) - 1));
    return 2u * (u32(q.y) * water_network.width + u32(q.x));
}

// A célula (coluna, linha); fora do domínio, a da borda mais perto.
fn water_network_cell(c: vec2i) -> WaterNetworkCell {
    let i = water_network_index(c);
    let a = water_network_field[i];
    return WaterNetworkCell(a.x, a.y, a.z, i32(a.w), water_network_field[i + 1u].x);
}

fn water_network_inside(c: vec2i) -> bool {
    return c.x >= 0 && c.y >= 0 && c.x < i32(water_network.width) && c.y < i32(water_network.height);
}

// A rede já foi calculada: o programa que grava o campo marca o segundo `vec4f` da primeira célula (o campo nasce zerado).
fn water_network_ready() -> bool {
    return water_network_field[1].w > 0.5;
}

// A posição do ponto `xz` na grade (em células, a partir da célula (0, 0)).
fn water_network_coord(xz: vec2f) -> vec2f {
    return (xz - water_network.origin) / water_network.cell;
}

// O centro da célula `c` no plano.
fn water_network_center(c: vec2i) -> vec2f {
    return water_network.origin + vec2f(c) * water_network.cell;
}

// Quanto da rede vale no ponto: 0 enquanto ela não foi calculada e fora do domínio, 1 dentro, com uma faixa de 8 células
// de transição na borda.
fn water_network_weight(xz: vec2f) -> f32 {
    if (!water_network_ready()) { return 0.0; }
    let g = water_network_coord(xz);
    let size = vec2f(f32(water_network.width - 1u), f32(water_network.height - 1u));
    let edge = min(min(g.x, g.y), min(size.x - g.x, size.y - g.y));
    return smoothstep(0.0, 8.0, edge);
}

// Os pesos da cúbica de Catmull–Rom na fração `t` (os quatro pontos em volta): a interpolação passa pelos valores das
// células e tem a primeira derivada contínua — o relevo escavado não ganha as facetas da grade, e o fundo de um vale
// estreito fica na cota que a rede calculou.
fn water_network_spline(t: f32) -> vec4f {
    let t2 = t * t;
    let t3 = t2 * t;
    return 0.5 * vec4f(-t3 + 2.0 * t2 - t, 3.0 * t3 - 5.0 * t2 + 2.0, -3.0 * t3 + 4.0 * t2 + t, t3 - t2);
}

// O quanto a água escavou o relevo no ponto (m ≥ 0): o relevo de antes menos o chão escavado, interpolado.
fn water_network_cut(xz: vec2f) -> f32 {
    let g = water_network_coord(xz);
    let base = vec2i(floor(g));
    let f = g - vec2f(base);
    let wx = water_network_spline(f.x);
    let wy = water_network_spline(f.y);
    var sum = 0.0;
    for (var j = 0; j < 4; j++) {
        for (var i = 0; i < 4; i++) {
            let c = water_network_cell(base + vec2i(i - 1, j - 1));
            sum += wx[i] * wy[j] * (c.relief - c.bed);
        }
    }
    return max(sum, 0.0) * water_network_weight(xz);
}

// A água parada no ponto: o nível dela (m) e a profundidade no domínio grosso (0 = não há: o chão escoa). O nível é o
// da célula mais perto com água parada entre as quatro em volta — o plano de um lago não se inclina na margem.
fn water_network_standing(xz: vec2f) -> vec2f {
    if (!water_network_ready()) { return vec2f(water_network.sea, 0.0); }
    let g = water_network_coord(xz);
    let base = vec2i(floor(g));
    var level = -3.0e38;
    var depth = 0.0;
    for (var j = 0; j < 2; j++) {
        for (var i = 0; i < 2; i++) {
            let c = water_network_cell(base + vec2i(i, j));
            let d = c.level - c.bed;
            if (d > WATER_NETWORK_STANDING && c.level > level) {
                level = c.level;
                depth = d;
            }
        }
    }
    return vec2f(level, depth);
}

// A célula é leito de rio: escoa (não é lago nem mar) com vazão de rio.
fn water_network_runs(c: WaterNetworkCell) -> bool {
    return c.flow >= water_network.river_flow && c.level - c.bed <= WATER_NETWORK_STANDING && c.level > water_network.sea;
}

// A largura (m) do leito de um rio de vazão `flow` (m³/s): a geometria hidráulica de Leopold & Maddock, largura ∝ √Q.
fn water_network_width(flow: f32) -> f32 {
    return water_network.channel_width * sqrt(max(flow, 0.0));
}

// A profundidade (m) do leito de um rio de vazão `flow`: ∝ Q^0,36.
fn water_network_depth(flow: f32) -> f32 {
    return water_network.channel_depth * pow(max(flow, 0.0), 0.36);
}

// O rio mais perto de um ponto.
struct WaterNetworkRiver {
    // A distância (m) do ponto à margem do leito: negativa dentro dele; 3e38 sem rio por perto.
    edge: f32,
    // O nível da água no rio (m), a largura e a profundidade do leito (m) e a vazão (m³/s) no ponto mais perto.
    level: f32,
    width: f32,
    depth: f32,
    flow: f32,
    // A direção da correnteza no plano (unitária) e a declividade do nível (m/m).
    direction: vec2f,
    slope: f32,
}

// O ponto da curva de Bézier (a, b, c) mais perto de `p`: o parâmetro e a distância.
fn water_network_nearest(p: vec2f, a: vec2f, b: vec2f, c: vec2f) -> vec2f {
    var best = 0.0;
    var least = 3.0e38;
    for (var k = 0u; k <= 8u; k++) {
        let t = f32(k) / 8.0;
        let q = mix(mix(a, b, t), mix(b, c, t), t);
        let d = dot(q - p, q - p);
        if (d < least) {
            least = d;
            best = t;
        }
    }
    // Dois passos de Newton na distância ao quadrado.
    for (var k = 0u; k < 3u; k++) {
        let q = mix(mix(a, b, best), mix(b, c, best), best);
        let d1 = 2.0 * (mix(b, c, best) - mix(a, b, best));
        let d2 = 2.0 * (a - 2.0 * b + c);
        let f = dot(q - p, d1);
        let g = dot(d1, d1) + dot(q - p, d2);
        if (abs(g) > 1e-12) { best = clamp(best - f / g, 0.0, 1.0); }
    }
    let q = mix(mix(a, b, best), mix(b, c, best), best);
    return vec2f(best, length(q - p));
}

// O trecho de rio pela célula `at` (a célula `c`), vindo de (`start`, nível `start_level`, vazão `start_flow`): compara
// com o melhor até aqui.
fn water_network_reach(p: vec2f, at: vec2i, c: WaterNetworkCell, start: vec2f, start_level: f32, start_flow: f32,
    best: ptr<function, WaterNetworkRiver>) {
    let here = water_network_center(at);
    var to = here;
    var to_level = c.level;
    if (c.receiver >= 0) {
        let next = at + WATER_NETWORK_DIRECTIONS[u32(c.receiver)];
        to = 0.5 * (here + water_network_center(next));
        to_level = 0.5 * (c.level + water_network_cell(next).level);
    }
    let n = water_network_nearest(p, start, here, to);
    let t = n.x;
    let flow = mix(start_flow, c.flow, t);
    let width = water_network_width(flow);
    let edge = n.y - 0.5 * width;
    if (edge >= (*best).edge) { return; }
    let tangent = 2.0 * (mix(here, to, t) - mix(start, here, t));
    let run = max(length(tangent), 1e-6);
    let level = mix(mix(start_level, c.level, t), mix(c.level, to_level, t), t);
    let fall = 2.0 * (mix(c.level, to_level, t) - mix(start_level, c.level, t));
    *best = WaterNetworkRiver(edge, level, width, water_network_depth(flow), flow, tangent / run, max(-fall / run, 0.0));
}

// O rio mais perto do ponto `xz`, entre os trechos das células a até duas células dele.
fn water_network_river(xz: vec2f) -> WaterNetworkRiver {
    var best = WaterNetworkRiver(3.0e38, 0.0, 0.0, 0.0, 0.0, vec2f(1.0, 0.0), 0.0);
    if (!water_network_ready()) { return best; }
    let near = vec2i(round(water_network_coord(xz)));
    for (var j = -2; j <= 2; j++) {
        for (var i = -2; i <= 2; i++) {
            let at = near + vec2i(i, j);
            if (!water_network_inside(at)) { continue; }
            let c = water_network_cell(at);
            if (!water_network_runs(c)) { continue; }
            let here = water_network_center(at);
            var fed = false;
            for (var k = 0u; k < 8u; k++) {
                let side = at + WATER_NETWORK_DIRECTIONS[k];
                if (!water_network_inside(side)) { continue; }
                let d = water_network_cell(side);
                if (d.receiver != i32((k + 4u) % 8u) || d.flow < water_network.river_flow) { continue; }
                fed = true;
                water_network_reach(xz, at, c, 0.5 * (here + water_network_center(side)), 0.5 * (c.level + d.level),
                    d.flow, &best);
            }
            // A nascente do rio: nenhuma doadora com vazão de rio — o trecho começa no centro da célula.
            if (!fed) { water_network_reach(xz, at, c, here, c.level, c.flow, &best); }
        }
    }
    return best;
}

// O chão com o leito do rio escavado: dentro do leito, o nível da água menos a profundidade (um fundo que só desce ao
// longo do rio, mais raso junto às margens); na margem (uma faixa da largura do leito, pelo menos 2 m), do nível da
// água até o chão `ground` de fora. Devolve (o chão, a marca: 1 no leito, de 1 a 0 pela margem, 0 no seco; o nível da
// água do rio ou −3e38 longe dele).
// Numa queda (o trecho de declividade acima de `fall_slope`) o leito só escava: o nível da rede desce ali numa rampa
// entre os centros de duas células, e a rampa posta como chão enchia de rocha o pé do paredão (um monte de vários
// metros debaixo da queda, onde a água batia em vez de cair no poço). Antes da face do paredão a rampa corta a rocha
// (o nicho da queda); depois dela o chão é o do relevo, e a água cai livre.
fn water_network_channel(xz: vec2f, ground: f32) -> vec3f {
    let river = water_network_river(xz);
    let bank = max(2.0, river.width);
    if (river.edge >= bank) {
        // Longe do rio, o fundo de um lago (o chão abaixo da água parada da rede) também é leito: a marca cresce nos
        // primeiros 30 cm de água (sem ela o fundo do lago saía pintado de capim).
        let lake = water_network_standing(xz);
        if (lake.y > 0.0 && lake.x > water_network.sea + 1e-3 && lake.x > ground) {
            return vec3f(ground, smoothstep(0.0, 0.3, lake.x - ground), lake.x);
        }
        return vec3f(ground, 0.0, -3.0e38);
    }
    let falls = river.slope > water_network.fall_slope;
    if (river.edge <= 0.0) {
        // O fundo: plano no meio, subindo até o nível da água no último quarto de cada lado.
        let inward = min(1.0, -river.edge / max(0.25 * river.width, 1e-3));
        let bed = river.level - river.depth * smoothstep(0.0, 1.0, inward);
        return vec3f(select(bed, min(bed, ground), falls), 1.0, river.level);
    }
    let out = smoothstep(0.0, 1.0, river.edge / bank);
    let brim = select(river.level, min(river.level, ground), falls);
    return vec3f(mix(brim, ground, out), 1.0 - river.edge / bank, river.level);
}

// A superfície da água doce no ponto (rios e lagos): (a altura da superfície, a profundidade da água ali ou 0 onde não
// há água, a velocidade da correnteza em x e em z). No lago, o plano no nível dele; no rio, o nível ao longo da curva,
// de margem a margem e por baixo delas; onde não há água, a superfície mergulha (fica debaixo do chão): 1 m por metro a
// partir da margem do rio, e 50 m abaixo do nível do mar longe de qualquer água.
fn water_network_surface(xz: vec2f) -> vec4f {
    let dry = vec4f(water_network.sea - 50.0, 0.0, 0.0, 0.0);
    if (!water_network_ready()) { return dry; }
    let river = water_network_river(xz);
    let lake = water_network_standing(xz);
    let bank = max(2.0, river.width);
    var out = dry;
    if (river.edge < 3.0e37) {
        // A velocidade média pela vazão e pela seção do leito (largura × profundidade): Q = v · A.
        let speed = river.flow / max(river.width * river.depth, 1e-3);
        let sink = max(river.edge - bank, 0.0);
        out = vec4f(river.level - sink, select(0.0, river.depth, river.edge <= 0.0), river.direction * speed);
        if (river.edge > 0.0) { out = vec4f(out.x, 0.0, 0.0, 0.0); }
    }
    // O lago (acima do nível do mar: o mar é do `Ocean`) vale sobre o rio que entra nele.
    if (lake.y > 0.0 && lake.x > water_network.sea + 1e-3 && lake.x >= out.x) {
        out = vec4f(lake.x, lake.y, 0.0, 0.0);
    }
    return out;
}

// A profundidade (m) da água da rede sobre o chão `ground` (o chão com o leito, de `water_network_channel`): o nível
// (o do rio dentro do leito, o da água parada) menos o chão; zero sem água. Numa queda, no máximo a profundidade do
// leito: o nível da rede desce ali numa rampa entre duas células e o chão, depois da face do degrau, é o do relevo (a
// água cai livre) — a diferença inteira seria uma coluna de vários metros de água parada no ar ao pé do paredão.
fn water_network_over(xz: vec2f, ground: f32) -> f32 {
    if (!water_network_ready()) { return 0.0; }
    var depth = 0.0;
    let river = water_network_river(xz);
    if (river.edge <= 0.0) {
        depth = river.level - ground;
        if (river.slope > water_network.fall_slope) { depth = min(depth, river.depth); }
    }
    let still = water_network_standing(xz);
    if (still.y > 0.0) { depth = max(depth, still.x - ground); }
    return max(depth, 0.0);
}

// O nível da água no ponto (m), ou −3e38 onde não há água: o do rio dentro do leito, o do lago ou do mar onde a água
// fica parada.
fn water_network_level(xz: vec2f) -> f32 {
    if (!water_network_ready()) { return -3.0e38; }
    var level = -3.0e38;
    let river = water_network_river(xz);
    if (river.edge <= 0.0) { level = river.level; }
    let still = water_network_standing(xz);
    if (still.y > 0.0) { level = max(level, still.x); }
    return level;
}
