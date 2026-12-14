// Fronteira sólida dos fluidos de partículas (Akinci et al. 2012; a fronteira como meio-espaço, Koschier e Bender 2017;
// spec 034). Soma, sobre as mesmas fronteiras da adesão (os planos mínimos do domínio com paredes e os colliders), o
// volume do núcleo dentro do sólido e o gradiente dele, `term` = (Σ −B'(d) n, Σ B(d)), e o sólido mais próximo ao
// alcance do núcleo (`nearest`: normal para fora dele, distância; normal zero sem). A densidade da partícula ganha
// ρ₀ Σ B (o sólido conta como fluido em repouso) e a pressão dela empurra para fora pelo gradiente. Cada fronteira como
// meio-espaço local; nos cantos côncavos as fronteiras somam.
// O núcleo é o do solver, fixado na criação do pipeline pela constante `FLUID_BOUNDARY_KERNEL` (0: a spline cúbica do
// SPH, `cubic_half_space`; 1: o poly6 do PBF, `poly6_half_space`) — sem ramo em execução.
// Requer: collider_set (e por ele sph_kernels).

override FLUID_BOUNDARY_KERNEL: u32 = 0u;

/** (B, B') do núcleo do solver a distância com sinal `d` de uma fronteira plana. */
fn fluid_half_space(d: f32, h: f32) -> vec2f {
    if (FLUID_BOUNDARY_KERNEL == 1u) { return poly6_half_space(d, h); }
    return cubic_half_space(d, h);
}

/** A soma da fronteira (`term`) e o sólido mais próximo ao alcance (`nearest`). */
struct ColliderBoundary {
    term: vec4f,
    nearest: vec4f,
}

fn fluid_boundary_add(b: ptr<function, ColliderBoundary>, hit: ColliderHit, h: f32, reach: f32) {
    if (hit.dist >= reach) { return; }
    let k = fluid_half_space(hit.dist, h);
    (*b).term += vec4f(-k.y * hit.normal, k.x);
    if (hit.dist < (*b).nearest.w) { (*b).nearest = vec4f(hit.normal, hit.dist); }
}

/** A fronteira no ponto `p` para o núcleo de comprimento `h` e alcance `reach`. */
fn fluid_boundary(p: vec3f, h: f32, reach: f32, bound_min: vec3f, bound_max: vec3f) -> ColliderBoundary {
    var b = ColliderBoundary(vec4f(0.0), vec4f(0.0, 0.0, 0.0, 3.0e38));
    for (var k = 0u; k < FLUID_WALLS; k++) { fluid_boundary_add(&b, fluid_wall(k, p, bound_min, bound_max), h, reach); }
    var near = collision_near_begin(p, reach);
    while (collision_near_next(&near)) {
        fluid_boundary_add(&b, collider_set_contact(near.shape, p).hit, h, reach);
    }
    return b;
}

/**
 * A superfície física do sólido mais próximo de `p` ao alcance `near` (o ancoramento da gota, T066d): a do collider, ou
 * a padrão (entrada 0) quando a parede do domínio está mais perto. A mesma conta para o SPH e o PBF.
 */
fn fluid_boundary_surface(p: vec3f, near: f32, lo: vec3f, hi: vec3f) -> u32 {
    if (collider_set_distance_within(p, near) < fluid_wall_distance(p, lo, hi)) {
        return collider_set_surface(p, near);
    }
    return 0u;
}
