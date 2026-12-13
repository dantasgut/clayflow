// Os pontos de amostra de uma forma (spec 046, R6): a esfera, o centro; a cápsula, as pontas e o meio do eixo; a caixa,
// os oito cantos; o casco, os vértices (até dezesseis, espaçados); o cilindro e o cone, o centro de cada tampa, quatro
// pontos de cada borda e o vértice — cada um com o raio da forma em volta (o da esfera e da cápsula; o arredondamento
// das demais). A fase estreita contra o colisor de superfície e o tempo de impacto contra ele os usam.
// Requer: `collision_world`, `collision_narrow` (o eixo da cápsula), `sat` (os vértices).

// Pontos de amostra de uma forma, no máximo.
const COLLISION_SDF_SAMPLES: u32 = 16u;

// Os pontos de amostra da forma no mundo (o raio em volta de cada um em `w`) e quantos são.
fn collision_sdf_samples(s: CollisionWorldShape, points: ptr<function, array<vec4f, COLLISION_SDF_SAMPLES>>) -> u32 {
    if (s.kind == COLLISION_SHAPE_SPHERE) {
        (*points)[0] = vec4f(s.pos, s.dims.x);
        return 1u;
    }
    if (s.kind == COLLISION_SHAPE_CAPSULE) {
        let e = collision_capsule_axis(s);
        (*points)[0] = vec4f(e[0], s.dims.y);
        (*points)[1] = vec4f(e[1], s.dims.y);
        (*points)[2] = vec4f(s.pos, s.dims.y);
        return 3u;
    }
    if (s.kind == COLLISION_SHAPE_BOX || s.kind == COLLISION_SHAPE_CONVEX) {
        let total = sat_vertex_count(s);
        let count = min(total, COLLISION_SDF_SAMPLES);
        for (var k = 0u; k < count; k++) {
            (*points)[k] = vec4f(sat_vertex(s, (k * total) / count), s.dims.w);
        }
        return count;
    }
    // O cilindro e o cone: a base (y = −h; o raio da base) e o topo (o raio do cilindro; o vértice no cone).
    let h = s.dims.x;
    let top = select(s.dims.y, 0.0, s.kind == COLLISION_SHAPE_CONE);
    var count = 0u;
    for (var side = 0u; side < 2u; side++) {
        let y = select(-h, h, side == 1u);
        let r = select(s.dims.y, top, side == 1u);
        (*points)[count] = vec4f(s.pos + quat_rotate_vec(s.rot, vec3f(0.0, y, 0.0)), s.dims.w);
        count += 1u;
        if (r <= 0.0) { continue; }
        for (var k = 0u; k < 4u; k++) {
            let angle = f32(k) * 1.5707963268;
            (*points)[count] = vec4f(
                s.pos + quat_rotate_vec(s.rot, vec3f(r * cos(angle), y, r * sin(angle))), s.dims.w,
            );
            count += 1u;
        }
    }
    return count;
}

