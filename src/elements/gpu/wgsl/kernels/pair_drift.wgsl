// A posição no passo dos pares (spec 047, T078 e T079): o avanço pela velocidade e os limites do domínio — no eixo
// periódico a partícula que sai por um lado entra pelo outro, e a distância entre duas é a da imagem mais próxima; no
// eixo com parede, ela reflete.
// Requer: pair (os parâmetros).

/** O eixo `k` é periódico? */
fn pair_periodic(k: u32) -> bool {
    return (pair.flags.x & (1u << k)) != 0u;
}

/** O vetor `d` entre duas partículas pela imagem mais próxima (nos eixos periódicos). */
fn pair_min_image(d: vec3f) -> vec3f {
    var out = d;
    for (var k = 0u; k < 3u; k++) {
        if (pair_periodic(k)) { out[k] -= pair.box_size[k] * round(out[k] / pair.box_size[k]); }
    }
    return out;
}

/** A posição `p` (a partir do canto mínimo) de volta à caixa nos eixos periódicos. */
fn pair_wrap(p: vec3f) -> vec3f {
    var out = p;
    for (var k = 0u; k < 3u; k++) {
        if (pair_periodic(k)) { out[k] -= pair.box_size[k] * floor(out[k] / pair.box_size[k]); }
    }
    return out;
}

/** A posição e a velocidade depois dos limites: a volta nos eixos periódicos, o reflexo nas paredes. */
struct PairMoved {
    pos: vec3f,
    vel: vec3f,
}

fn pair_bound(pos: vec3f, vel: vec3f) -> PairMoved {
    var p = pos - pair.box_min.xyz;
    var v = vel;
    for (var k = 0u; k < 3u; k++) {
        let side = pair.box_size[k];
        if (pair_periodic(k)) {
            p[k] -= side * floor(p[k] / side);
            // O arredondamento pode deixar a posição em cima do lado de lá: ela é do começo.
            if (p[k] >= side) { p[k] = 0.0; }
        } else if (p[k] < 0.0) {
            p[k] = min(-p[k], side);
            v[k] = abs(v[k]);
        } else if (p[k] > side) {
            p[k] = max(2.0 * side - p[k], 0.0);
            v[k] = -abs(v[k]);
        }
    }
    return PairMoved(p + pair.box_min.xyz, v);
}
