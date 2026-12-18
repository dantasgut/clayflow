// Rastros de partículas (spec 047, T041): uma fita voltada à câmera por partícula, pelos pontos do histórico de
// posições dela (`particle_trail`: por partícula, o bloco e o relógio e depois `TRAIL_POINTS` pontos, do mais novo — a
// posição de agora — ao mais velho; gravado a cada quadro por `particle_trail_update.wgsl`, no bloco de agora da
// partícula: a travessia de bloco não quebra a fita). A instância é a partícula na lista do descarte; cada trecho entre
// dois pontos são dois triângulos. A fita afina da meia-largura do material (ou do atributo `size`) na cabeça até zero
// na ponta, tem a cor do material vezes a da partícula, é iluminada pela cena de frente para a câmera e emite a cor
// vezes a emissão do material. Um trecho sem comprimento (a partícula parada, ou recém-nascida) não desenha nada.
// Requer: structs CameraMatrices, ParticleTrailMaterial, ParticleDrawParams; material_point_types; closure;
// closure_eval; scene_lighting; scene_fog; o módulo do desenho do layout dos atributos; particle_trail.

/** Pontos do histórico por partícula (o mesmo do kernel que o grava). */
override TRAIL_POINTS: u32 = 16u;

struct TrailOut {
    // Invariante: o passe de cor e o de movimento (teste igual) chegam à mesma profundidade bit a bit.
    @builtin(position) @invariant clip_position: vec4f,
    @location(0) position: vec3f,
    @location(1) motion_previous: vec4f,
    @location(2) motion_current: vec4f,
    // A cor (a da partícula vezes a do material).
    @location(3) @interpolate(flat) color: vec4f,
}

// O ponto `k` do histórico (0 = a cabeça) da partícula de registro `o`, no referencial da câmera.
fn trail_point(o: u32, k: u32, block: vec3i) -> vec3f {
    return relative_point(block, particle_trail[o + 1u + k].xyz,
        cameras[active_camera.slot].block.xyz, cameras[active_camera.slot].origin.xyz);
}

@vertex
fn vs_main(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> TrailOut {
    var out: TrailOut;
    let index = particle_list[instance];
    let slot = particle_draw.first + index;
    let material = materials[particle_draw.materialSlot];
    let camera = cameras[active_camera.slot];
    let o = index * (TRAIL_POINTS + 1u);
    // O bloco em que o histórico foi gravado (o da partícula neste quadro).
    let block = bitcast<vec3i>(particle_trail[o].xyz);
    var tint = vec4f(1.0);
    if (particle_draw.colorOffsetVec4 != NONE) {
        tint = particles[slot * particle_draw.strideVec4 + particle_draw.colorOffsetVec4];
    }
    out.color = material.color * particle_look_color(slot, tint);
    // O trecho e o canto: dois triângulos por trecho — (k, −), (k, +), (k+1, +) e (k, −), (k+1, +), (k+1, −).
    var ends = array<u32, 6>(0u, 0u, 1u, 0u, 1u, 1u);
    var sides = array<f32, 6>(-1.0, 1.0, 1.0, -1.0, 1.0, -1.0);
    let corner = vertex % 6u;
    let last = TRAIL_POINTS - 1u;
    let k = min(vertex / 6u + ends[corner], last);
    let p = trail_point(o, k, block);
    // A direção da fita no ponto (entre os vizinhos dele) e o lado, perpendicular a ela e à vista.
    let along = trail_point(o, max(k, 1u) - 1u, block) - trail_point(o, min(k + 1u, last), block);
    let across = cross(along, camera.position.xyz - p);
    let width = length(across);
    var side = vec3f(0.0);
    if (width > 1e-12) { side = across / width; }
    let half = particle_look_radius(slot, material.radius) * (1.0 - f32(k) / f32(last));
    out.position = p + side * (sides[corner] * half);
    // Posição não finita (explosão numérica): o vértice sai do volume de recorte.
    if (!all(abs(out.position) < vec3f(1e30))) {
        out.clip_position = vec4f(2.0, 2.0, 2.0, 1.0);
        return out;
    }
    out.clip_position = camera.viewProjection * vec4f(out.position, 1.0);
    var velocity = vec3f(0.0);
    if (particle_draw.velOffsetVec4 != NONE) {
        velocity = particles[slot * particle_draw.strideVec4 + particle_draw.velOffsetVec4].xyz;
    }
    // A fita anda com a partícula (a velocidade dela vale para a fita inteira: uma aproximação).
    let previous = out.position - velocity * (f32(time.steps) * time.stepDt);
    out.motion_current = camera.unjitteredViewProjection * vec4f(out.position, 1.0);
    out.motion_previous = camera.previousViewProjection * vec4f(previous, 1.0);
    return out;
}

// Passe de movimento (spec 034), com a profundidade do passe principal (teste igual).
@fragment
fn fs_motion(in: TrailOut) -> @location(0) vec4f {
    return motion_from_clips(in.motion_previous, in.motion_current);
}

@fragment
fn fs_main(in: TrailOut) -> @location(0) vec4f {
    let camera = cameras[active_camera.slot];
    let material = materials[particle_draw.materialSlot];
    // A fita está de frente para a câmera.
    let n = normalize(camera.inverseView[2].xyz);
    let v = normalize(camera.position.xyz - in.position);
    let c = closure_from_params(SurfaceParams(in.color, 0.5, 0.0, in.color.rgb * material.emission));
    let fog = scene_fog(in.position);
    let lit = scene_lighting(c, in.position, n, v) + closure_emitted(c, n, v);
    return vec4f(min(lit * fog.transmittance + fog.scattered, vec3f(65504.0)), in.color.a);
}
