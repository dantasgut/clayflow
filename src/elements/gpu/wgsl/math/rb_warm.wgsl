// A busca e a gravação na tabela de partida a quente do solver de corpos (spec 046, R13; constituição VII): uma série do
// canal temporal (spec 037) de duas fatias — a atual (`warm_table`, gravada no fim de cada passo) e a anterior
// (`warm_previous`, a do quadro de antes, em palavras: uma entrada `RBWarmEntry` tem `RB_WARM_WORDS`). Cada passo lê os
// impulsos guardados na montagem (o primeiro passo do quadro, da anterior; os outros, da atual, gravada pelo passo de
// antes) e só depois a atual é zerada e regravada.
// Requer: `lcp_state` (a mistura e o endereço), `warm_table`, `warm_previous`.

// Palavras de uma entrada `RBWarmEntry`: a chave, as duas formas, a feição, os três impulsos e uma folga.
const RB_WARM_WORDS: u32 = 8u;

// Os impulsos guardados para a identidade (`a`, `b`, `feature`) na fatia atual (zero se ausentes).
fn rb_warm_find(capacity: u32, a: u32, b: u32, feature: u32) -> vec3f {
    let key = rb_warm_key(a, b, feature);
    let home = rb_warm_home(key, capacity);
    for (var p = 0u; p < RB_WARM_PROBES; p++) {
        let s = (home + p) & (capacity - 1u);
        let k = atomicLoad(&warm_table[s].key);
        if (k == 0u) { break; }
        if (k == key && warm_table[s].shape_a == a && warm_table[s].shape_b == b && warm_table[s].feature == feature) {
            return vec3f(warm_table[s].lambda_n, warm_table[s].lambda_tx, warm_table[s].lambda_ty);
        }
    }
    return vec3f(0.0);
}

// O mesmo na fatia anterior.
fn rb_warm_find_previous(capacity: u32, a: u32, b: u32, feature: u32) -> vec3f {
    let key = rb_warm_key(a, b, feature);
    let home = rb_warm_home(key, capacity);
    for (var p = 0u; p < RB_WARM_PROBES; p++) {
        let w = ((home + p) & (capacity - 1u)) * RB_WARM_WORDS;
        let k = warm_previous[w];
        if (k == 0u) { break; }
        if (k == key && warm_previous[w + 1u] == a && warm_previous[w + 2u] == b && warm_previous[w + 3u] == feature) {
            return bitcast<vec3f>(vec3u(warm_previous[w + 4u], warm_previous[w + 5u], warm_previous[w + 6u]));
        }
    }
    return vec3f(0.0);
}

// Guarda os impulsos da identidade (`a`, `b`, `feature`) na fatia atual: na primeira entrada vazia a partir do
// Repetições da troca atômica numa entrada vazia (a falha espúria da versão fraca).
const RB_WARM_RETRIES: u32 = 8u;

// endereço dela (cada identidade é gravada uma vez por passo; nenhuma entrada é sobrescrita).
fn rb_warm_store(capacity: u32, a: u32, b: u32, feature: u32, held: vec3f) {
    let key = rb_warm_key(a, b, feature);
    let home = rb_warm_home(key, capacity);
    for (var p = 0u; p < RB_WARM_PROBES; p++) {
        let s = (home + p) & (capacity - 1u);
        var r = atomicCompareExchangeWeak(&warm_table[s].key, 0u, key);
        // Falha espúria da versão fraca: repete enquanto a entrada continua vazia, até `RB_WARM_RETRIES` vezes (spec
        // 046, R15: nenhum laço sem teto; sem a entrada, a identidade só começa o passo seguinte sem a partida a quente).
        for (var tries = 0u; tries < RB_WARM_RETRIES && !r.exchanged && r.old_value == 0u; tries++) {
            r = atomicCompareExchangeWeak(&warm_table[s].key, 0u, key);
        }
        if (r.exchanged) {
            warm_table[s].shape_a = a;
            warm_table[s].shape_b = b;
            warm_table[s].feature = feature;
            warm_table[s].lambda_n = held.x;
            warm_table[s].lambda_tx = held.y;
            warm_table[s].lambda_ty = held.z;
            return;
        }
    }
}
