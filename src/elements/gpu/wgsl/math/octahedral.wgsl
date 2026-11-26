// A direção unitária no quadrado [−1, 1]² pelo octaedro (Meyer et al. 2010; Cigolle et al. 2014): uma codificação só
// para todo sistema que guarda direções — as sondas e os raios da luz global, o pedido de reflexo, os fins de caminho.

fn oct_sign(v: vec2f) -> vec2f {
    return select(vec2f(-1.0), vec2f(1.0), v >= vec2f(0.0));
}

/** Direção unitária → [−1, 1]². */
fn oct_encode(n: vec3f) -> vec2f {
    let l1 = abs(n.x) + abs(n.y) + abs(n.z);
    var p = n.xy / l1;
    if (n.z < 0.0) { p = (1.0 - abs(p.yx)) * oct_sign(p); }
    return p;
}

/** [−1, 1]² → direção unitária. */
fn oct_decode(p: vec2f) -> vec3f {
    var n = vec3f(p, 1.0 - abs(p.x) - abs(p.y));
    if (n.z < 0.0) {
        let xy = (1.0 - abs(n.yx)) * oct_sign(n.xy);
        n = vec3f(xy, n.z);
    }
    return normalize(n);
}

/** A direção unitária numa palavra: 16 + 16 bits sem sinal. */
fn oct_pack(n: vec3f) -> u32 {
    let q = vec2u(round(clamp(oct_encode(n) * 0.5 + 0.5, vec2f(0.0), vec2f(1.0)) * 65535.0));
    return q.x | (q.y << 16u);
}

/** A direção unitária da palavra de `oct_pack`. */
fn oct_unpack(word: u32) -> vec3f {
    return oct_decode(vec2f(f32(word & 0xFFFFu), f32(word >> 16u)) / 65535.0 * 2.0 - 1.0);
}
