// A soma das forças das ligações em cada partícula (spec 047, T089): os programas das ligações rodam por ligação e
// somam a força e a parte da energia em cada partícula dela (`pair_push`, quatro palavras por partícula: a força e a
// energia, os bits do f32 trocados por comparação — a ordem das somas não é fixa); o passo de forças as recolhe e zera
// (`pair_take`).
// Requer: pair_bonded.

/** Tentativas da troca por comparação (o orçamento do laço). */
const PAIR_PUSH_TRIES: u32 = 64u;

fn pair_push_word(w: u32, x: f32) {
    if (x == 0.0) { return; }
    var old = atomicLoad(&pair_bonded[w]);
    for (var n = 0u; n < PAIR_PUSH_TRIES; n++) {
        let swap = atomicCompareExchangeWeak(&pair_bonded[w], old, bitcast<u32>(bitcast<f32>(old) + x));
        if (swap.exchanged) { return; }
        old = swap.old_value;
    }
}

/** Soma a força `force` e a energia `energy` na partícula `i`. */
fn pair_push(i: u32, force: vec3f, energy: f32) {
    pair_push_word(4u * i, force.x);
    pair_push_word(4u * i + 1u, force.y);
    pair_push_word(4u * i + 2u, force.z);
    pair_push_word(4u * i + 3u, energy);
}

/** A força (xyz) e a energia (w) somadas na partícula `i`, zerando-as. */
fn pair_take(i: u32) -> vec4f {
    return vec4f(
        bitcast<f32>(atomicExchange(&pair_bonded[4u * i], 0u)),
        bitcast<f32>(atomicExchange(&pair_bonded[4u * i + 1u], 0u)),
        bitcast<f32>(atomicExchange(&pair_bonded[4u * i + 2u], 0u)),
        bitcast<f32>(atomicExchange(&pair_bonded[4u * i + 3u], 0u)),
    );
}
