// A geometria das formas de colisão (spec 046, R2 e R6), sem recursos: a pose e as medidas chegam por argumento. Por
// forma, no referencial dela (centrada na origem; o eixo da cápsula, do cilindro e do cone é o y):
//   - a distância com sinal de um ponto à superfície e a direção para fora (`shape_distance`);
//   - o ponto mais distante numa direção, a função de suporte (`shape_support`);
//   - a meia medida da caixa envolvente da forma rodada (`shape_half`).
// As medidas (`dims`): caixa, as meias medidas e o raio de arredondamento (`w`); esfera, o raio (`x`); cápsula, a meia
// altura do eixo (`x`) e o raio (`y`); cilindro, a meia altura (`x`), o raio (`y`) e o raio de arredondamento (`w`);
// cone, a meia altura (`x`), o raio da base (`y`; a base em y = −h, o vértice em y = +h) e o arredondamento (`w`).
// O arredondamento alarga a forma: a superfície fica a `w` da forma de cantos vivos.
// Requer: `collision_layout` (os tipos), `collider_hit` (`ColliderHit`), `sdf`.

// Caixa: a distância exata e a direção — a da face mais próxima, ou, fora por mais de um eixo (uma aresta, um canto,
// a caixa achatada), a do ponto mais perto da caixa. A direção não vem normalizada.
fn shape_hit_box(local: vec3f, dims: vec4f) -> ColliderHit {
    let half = dims.xyz;
    let d = sdf_box(local, half);
    let out = max(abs(local) - half, vec3f(0.0));
    var g = sdf_gradient_rb(local, d, 1u, vec4f(half, 0.0));
    if (u32(out.x > 0.0) + u32(out.y > 0.0) + u32(out.z > 0.0) > 1u) { g = sign(local) * out; }
    return ColliderHit(d - dims.w, g);
}

fn shape_hit_sphere(local: vec3f, radius: f32) -> ColliderHit {
    let len = length(local);
    let n = select(vec3f(0.0, 1.0, 0.0), local / len, len > 1e-8);
    return ColliderHit(len - radius, n);
}

// Cápsula: a esfera de raio `radius` varrida no segmento de −h a +h do eixo y.
fn shape_hit_capsule(local: vec3f, half_height: f32, radius: f32) -> ColliderHit {
    let offset = local - vec3f(0.0, clamp(local.y, -half_height, half_height), 0.0);
    let len = length(offset);
    let n = select(vec3f(1.0, 0.0, 0.0), offset / len, len > 1e-8);
    return ColliderHit(len - radius, n);
}

// Tronco de cone de eixo y: o raio `r1` em y = −h e `r2` em y = +h (o cilindro: r1 = r2; o cone: r2 = 0). A distância
// exata no plano (raio, altura) — à tampa mais próxima ou à lateral — e a direção do ponto mais perto da superfície
// para o ponto (para fora).
fn shape_hit_capped(local: vec3f, half_height: f32, r1: f32, r2: f32, round: f32) -> ColliderHit {
    let rho = length(local.xz);
    let q = vec2f(rho, local.y);
    let k1 = vec2f(r2, half_height);
    let k2 = vec2f(r2 - r1, 2.0 * half_height);
    // À tampa do lado do ponto e à lateral.
    let cap = vec2f(q.x - min(q.x, select(r2, r1, q.y < 0.0)), abs(q.y) - half_height);
    let side = q - k1 + k2 * clamp(dot(k1 - q, k2) / dot(k2, k2), 0.0, 1.0);
    let inside = side.x < 0.0 && cap.y < 0.0;
    let by_cap = dot(cap, cap) < dot(side, side);
    let d = sqrt(min(dot(cap, cap), dot(side, side)));
    // A direção no plano: do ponto mais perto para o ponto; sobre a superfície, a normal da feição.
    let away = select(side, vec2f(cap.x, cap.y * select(1.0, -1.0, q.y < 0.0)), by_cap);
    var n2 = select(normalize(vec2f(2.0 * half_height, r1 - r2)), vec2f(0.0, select(1.0, -1.0, q.y < 0.0)), by_cap);
    if (d > 1e-8) { n2 = select(away, -away, inside) / d; }
    let radial = select(vec2f(1.0, 0.0), local.xz / rho, rho > 1e-8);
    return ColliderHit(select(d, -d, inside) - round, vec3f(radial.x * n2.x, n2.y, radial.y * n2.x));
}

// A distância com sinal do ponto `local` à forma e a direção para fora (no referencial da forma; não normalizada).
fn shape_distance(kind: u32, dims: vec4f, local: vec3f) -> ColliderHit {
    if (kind == COLLISION_SHAPE_BOX) { return shape_hit_box(local, dims); }
    if (kind == COLLISION_SHAPE_CAPSULE) { return shape_hit_capsule(local, dims.x, dims.y); }
    if (kind == COLLISION_SHAPE_CYLINDER) { return shape_hit_capped(local, dims.x, dims.y, dims.y, dims.w); }
    if (kind == COLLISION_SHAPE_CONE) { return shape_hit_capped(local, dims.x, dims.y, 0.0, dims.w); }
    return shape_hit_sphere(local, dims.x);
}

// O ponto da forma mais distante na direção `dir` (no referencial da forma; `dir` não nulo).
fn shape_support(kind: u32, dims: vec4f, dir: vec3f) -> vec3f {
    let unit = normalize(dir);
    let up = select(-1.0, 1.0, dir.y >= 0.0);
    let rho = length(dir.xz);
    let radial = select(vec2f(1.0, 0.0), dir.xz / rho, rho > 1e-8);
    if (kind == COLLISION_SHAPE_BOX) {
        return select(vec3f(-1.0), vec3f(1.0), dir >= vec3f(0.0)) * dims.xyz + dims.w * unit;
    }
    if (kind == COLLISION_SHAPE_CAPSULE) { return vec3f(0.0, up * dims.x, 0.0) + dims.y * unit; }
    if (kind == COLLISION_SHAPE_CYLINDER) {
        return vec3f(radial.x * dims.y, up * dims.x, radial.y * dims.y) + dims.w * unit;
    }
    if (kind == COLLISION_SHAPE_CONE) {
        // O vértice ou a borda da base: o que vai mais longe na direção.
        let apex = dims.x * dir.y;
        let rim = dims.y * rho - dims.x * dir.y;
        let core = select(vec3f(radial.x * dims.y, -dims.x, radial.y * dims.y), vec3f(0.0, dims.x, 0.0), apex >= rim);
        return core + dims.w * unit;
    }
    return dims.x * unit;
}

// A meia medida, por eixo, da caixa envolvente da forma rodada pelo quatérnio `rot`.
fn shape_half(kind: u32, dims: vec4f, rot: vec4f) -> vec3f {
    if (kind == COLLISION_SHAPE_BOX) {
        return abs(quat_rotate_vec(rot, vec3f(1.0, 0.0, 0.0))) * dims.x
            + abs(quat_rotate_vec(rot, vec3f(0.0, 1.0, 0.0))) * dims.y
            + abs(quat_rotate_vec(rot, vec3f(0.0, 0.0, 1.0))) * dims.z + vec3f(dims.w);
    }
    let axis = quat_rotate_vec(rot, vec3f(0.0, 1.0, 0.0));
    if (kind == COLLISION_SHAPE_CAPSULE) { return abs(axis) * dims.x + vec3f(dims.y); }
    if (kind == COLLISION_SHAPE_CYLINDER || kind == COLLISION_SHAPE_CONE) {
        // O disco de raio r perpendicular ao eixo alcança r·√(1 − eixo²) em cada eixo do mundo.
        return abs(axis) * dims.x + dims.y * sqrt(max(vec3f(1.0) - axis * axis, vec3f(0.0))) + vec3f(dims.w);
    }
    return vec3f(abs(dims.x));
}
