// A amostra trilinear de uma fatia do estado do gás (spec 047, T058; instanciada por fatia — a do passo e a anterior):
// zero onde não há bloco.
// Requer: NONE, brick_common, gas_common, a busca de blocos da fatia (`brick_find`) e `gas_word(palavra) -> f32`.

/** A palavra `c` do voxel global `cell` (zero sem bloco). */
fn gas_cell_word(cell: vec3i, c: u32) -> f32 {
    let brick = brick_find(cell >> vec3u(3u));
    if (brick == NONE) { return 0.0; }
    return gas_word(brick_interior_at(brick, cell & vec3i(7)) * GAS_WORDS + c);
}

/**
 * As palavras `c` e `c + 1` interpoladas no ponto `q` da rede (o valor do voxel n fica em q = n: quem chama desconta o
 * lugar da grandeza no voxel). Os oito voxels no mesmo bloco (o caso comum) custam uma busca.
 */
fn gas_lerp_pair(q: vec3f, c: u32) -> vec2f {
    let base = vec3i(floor(q));
    let f = q - vec3f(base);
    let b = base >> vec3u(3u);
    let same = all(((base + vec3i(1)) >> vec3u(3u)) == b);
    var brick = NONE;
    if (same) {
        brick = brick_find(b);
        if (brick == NONE) { return vec2f(0.0); }
    }
    var sum = vec2f(0.0);
    for (var k = 0u; k < 8u; k++) {
        let o = vec3i(i32(k & 1u), i32((k >> 1u) & 1u), i32(k >> 2u));
        let cell = base + o;
        var at = brick;
        if (!same) { at = brick_find(cell >> vec3u(3u)); }
        if (at == NONE) { continue; }
        let w = mix(vec3f(1.0) - f, f, vec3f(o));
        let i = brick_interior_at(at, cell & vec3i(7)) * GAS_WORDS + c;
        sum += vec2f(gas_word(i), gas_word(i + 1u)) * (w.x * w.y * w.z);
    }
    return sum;
}

/** A velocidade (m/s) no ponto `g` (voxels): cada componente interpolada na face dela. */
fn gas_velocity(g: vec3f) -> vec3f {
    return vec3f(
        gas_lerp_pair(g - vec3f(0.0, 0.5, 0.5), 0u).x,
        gas_lerp_pair(g - vec3f(0.5, 0.0, 0.5), 1u).x,
        gas_lerp_pair(g - vec3f(0.5, 0.5, 0.0), 2u).x,
    );
}

/** A densidade (x) e o calor (y: densidade × kelvins acima da ambiente) no ponto `g` (voxels). */
fn gas_scalars(g: vec3f) -> vec2f {
    return gas_lerp_pair(g - vec3f(0.5), GAS_DENSITY);
}
