// O material no ponto atingido por um raio, antes de avaliado (spec 033 R3; comum na spec 034; avaliado fora do traçado
// na spec 039): as constantes do `StandardMaterial` da entidade (copiadas na instância pela estrutura de raios) e,
// quando ela tem uma função `material`, o índice dela nas funções da estrutura de raios e o slot dos parâmetros — quem
// traça grava a referência na onda dos acertos (`ray_wave_put_surface`), e o kernel da classe avalia a função. A amostra de superfície traz o ponto, a normal interpolada, o uv, o tempo simulado de quem traça e a
// largura do cone do raio no ponto (`width`, metros; 0 = sem filtragem) com as derivadas do uv pela densidade do uv no
// triângulo (isotrópicas) — os nós da biblioteca filtram por elas (spec 034, H6); a geometria diferencial fica zerada
// (as funções que dependem dela ou das derivadas de tela cruas valem só no desenho).
// Entidade sem `StandardMaterial`: cinza médio fosco. Quem consome: a iluminação global, os fótons e a refração.
// Os atributos por vértice de uma geometria de grafo (spec 049) chegam ao material no acerto como no desenho: os dos três
// vértices do triângulo pelas baricêntricas, e os da instância (as cópias) no lugar deles quando há.
// Requer: ray_scene, ray_bvh_read, material_point_types, closure, ray_hit_attributes_of (`ray_hit_attributes` ou `ray_hit_plain`).

/**
 * O material no acerto antes de avaliado: o índice da função `material` na composição (0 = as constantes), o slot dos
 * parâmetros dela, a amostra de superfície e as constantes do `StandardMaterial` — o que a onda dos acertos grava.
 */
struct RayHitSurface {
    index: u32,
    slot: u32,
    sample: SurfaceSample,
    material: StandardMaterial,
    /** A radiância que a superfície emite sem função `material`: a esfera de uma partícula que emite luz (spec 047). */
    emission: vec3f,
}

/** A referência do material no acerto de malha `hit` (tempo simulado `time`, largura do cone `width`). */
fn ray_hit_surface(hit: RayHit, time: f32, width: f32) -> RayHitSurface {
    let inst = ray_instance_at(ray_scene_info.instanceFirst + hit.instance * RAY_INSTANCE_WORDS);
    let m = StandardMaterial(vec4f(inst.material0.rgb, 1.0), inst.material0.w, bitcast<f32>(inst.material1.x), 0.0, 0.0);
    let duv = select(0.0, width * ray_scene_uv_density(hit), width > 0.0);
    let attributes = ray_hit_attributes_of(hit, inst);
    // A posição de mundo absoluta para o material; a do quadro, a que a onda guarda (spec 044).
    let reference = frame_reference[0];
    let world = hit.position + block_absolute(reference.block.xyz, reference.origin.xyz);
    let s = SurfaceSample(
        world,
        hit.normal,
        hit.uv,
        time,
        vec3f(0.0),
        vec4f(0.0),
        vec3f(0.0),
        width,
        vec2f(duv, 0.0),
        vec2f(0.0, duv),
        vec3f(0.0),
        vec3f(0.0),
        world,
        vec3f(0.0),
        vec3f(0.0),
        hit.position,
        WorldPoint(reference.block.xyz, reference.origin.xyz + hit.position),
        attributes[0],
        attributes[1],
    );
    // A esfera de uma partícula que emite luz: a radiância dela está na segunda palavra da esfera.
    var emission = vec3f(0.0);
    if ((inst.ids.w & RAY_INSTANCE_EMITTER) != 0u) {
        let blas = ray_blas_a(ray_scene_info.blasFirst + inst.ids.x * RAY_BLAS_WORDS);
        if (blas.w == RAY_KIND_SPHERES) {
            emission = ray_sphere_at(ray_scene_info.sphereFirst + (blas.y + hit.primitive) * RAY_SPHERE_WORDS + 1u).rgb;
        }
    }
    return RayHitSurface(inst.ids.w & 0xFFFFu, inst.material1.y, s, m, emission);
}

