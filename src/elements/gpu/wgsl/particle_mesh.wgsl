// Malhas de partículas (spec 047, T040): uma cópia da malha do material por partícula — a instância do desenho
// indexado é a posição na lista do descarte (`particle_list`), e o vértice da malha (o buffer de vértices dela: posição,
// normal, uv) é posto no centro da partícula, na escala do atributo `size` (ou do `radius` do material) e girado em
// torno do eixo y pelo atributo `rotation`. A superfície é a do desenho de malhas: o fechamento pelo ponto
// `material_eval` (as constantes do material vezes a cor da partícula, ou a função `material` da entidade) sob a luz da
// cena (`scene_lighting`). Com o antisserrilhado temporal, `fs_motion` grava o deslocamento (a partícula andou
// `vel · dt`) com o teste de profundidade igual.
// Requer: structs CameraMatrices, ParticleMeshMaterial, ParticleDrawParams, StandardMaterial; material_point_types;
// closure; closure_eval; material_eval; scene_lighting; scene_fog; o módulo do desenho do layout dos atributos.

struct MeshIn {
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
    @location(2) uv: vec2f,
}

struct MeshOut {
    // Invariante: o passe de cor e o de movimento (teste igual) chegam à mesma profundidade bit a bit.
    @builtin(position) @invariant clip_position: vec4f,
    @location(0) normal: vec3f,
    // O ponto no referencial do quadro e na malha (unidades do objeto).
    @location(1) position: vec3f,
    @location(2) object_position: vec3f,
    @location(3) uv: vec2f,
    @location(4) motion_previous: vec4f,
    @location(5) motion_current: vec4f,
    // A cor (a da partícula vezes a do material).
    @location(6) @interpolate(flat) color: vec4f,
}

@vertex
fn vs_main(in: MeshIn, @builtin(instance_index) instance: u32) -> MeshOut {
    var out: MeshOut;
    let slot = particle_draw.first + particle_list[instance];
    let material = materials[particle_draw.materialSlot];
    let camera = cameras[active_camera.slot];
    // A partícula em duas partes (spec 044): no referencial da câmera pela diferença exata.
    var block = vec3i(0);
    if (particle_draw.blockOffsetVec4 != NONE) {
        block = bitcast<vec4i>(particles[slot * particle_draw.strideVec4 + particle_draw.blockOffsetVec4]).xyz;
    }
    let center = relative_point(block, particles[slot * particle_draw.strideVec4 + particle_draw.posOffsetVec4].xyz,
        camera.block.xyz, camera.origin.xyz);
    var tint = vec4f(1.0);
    if (particle_draw.colorOffsetVec4 != NONE) {
        tint = particles[slot * particle_draw.strideVec4 + particle_draw.colorOffsetVec4];
    }
    out.color = material.color * particle_look_color(slot, tint);
    // A malha na escala da partícula, girada em torno do eixo y.
    let scale = particle_look_radius(slot, material.radius);
    let angle = particle_look_rotation(slot);
    let c = cos(angle);
    let s = sin(angle);
    let turned = vec3f(c * in.position.x + s * in.position.z, in.position.y, c * in.position.z - s * in.position.x);
    let offset = turned * scale;
    out.normal = vec3f(c * in.normal.x + s * in.normal.z, in.normal.y, c * in.normal.z - s * in.normal.x);
    out.object_position = in.position;
    out.uv = in.uv;
    out.position = center + offset;
    // Posição não finita (explosão numérica): o vértice sai do volume de recorte e a malha não é desenhada.
    if (!all(abs(center) < vec3f(1e30))) {
        out.clip_position = vec4f(2.0, 2.0, 2.0, 1.0);
        return out;
    }
    out.clip_position = camera.viewProjection * vec4f(out.position, 1.0);
    var velocity = vec3f(0.0);
    if (particle_draw.velOffsetVec4 != NONE) {
        velocity = particles[slot * particle_draw.strideVec4 + particle_draw.velOffsetVec4].xyz;
    }
    // O tempo simulado que o quadro avançou: os passos da física dados nele (o relógio da cena, spec 042).
    let previous = out.position - velocity * (f32(time.steps) * time.stepDt);
    out.motion_current = camera.unjitteredViewProjection * vec4f(out.position, 1.0);
    out.motion_previous = camera.previousViewProjection * vec4f(previous, 1.0);
    return out;
}

// Passe de movimento (spec 034): o deslocamento do ponto do pixel na tela desde o quadro anterior, com a profundidade
// do passe principal (teste igual).
@fragment
fn fs_motion(in: MeshOut) -> @location(0) vec4f {
    return motion_from_clips(in.motion_previous, in.motion_current);
}

@fragment
fn fs_main(in: MeshOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
    let camera = cameras[active_camera.slot];
    let material = materials[particle_draw.materialSlot];
    let n = normalize(in.normal) * select(-1.0, 1.0, front);
    // A largura do pixel no ponto e as tangentes do uv (das derivadas de tela), em fluxo uniforme.
    let footprint = max(length(dpdx(in.position)), length(dpdy(in.position)));
    let duvdx = dpdx(in.uv);
    let duvdy = dpdy(in.uv);
    let dpdx_world = dpdx(in.position);
    let dpdy_world = dpdy(in.position);
    let uv_det = duvdx.x * duvdy.y - duvdx.y * duvdy.x;
    let uv_inv = select(0.0, 1.0 / uv_det, abs(uv_det) > 1e-24);
    let dpdu = (dpdx_world * duvdy.y - dpdy_world * duvdx.y) * uv_inv;
    let dpdv = (dpdy_world * duvdx.x - dpdx_world * duvdy.x) * uv_inv;
    let dodx = dpdx(in.object_position);
    let dody = dpdy(in.object_position);
    let dodu = (dodx * duvdy.y - dody * duvdx.y) * uv_inv;
    let dodv = (dody * duvdx.x - dodx * duvdy.x) * uv_inv;
    let sample = SurfaceSample(
        in.position + camera_absolute_offset(active_camera.slot),
        n,
        in.uv,
        time.simulated,
        // Sem a geometria diferencial da malha: a métrica de um plano, sem curvatura.
        vec3f(1.0, 0.0, 1.0),
        vec4f(0.0),
        vec3f(0.0),
        footprint,
        duvdx,
        duvdy,
        dpdu,
        dpdv,
        in.object_position,
        dodu,
        dodv,
        in.position,
        WorldPoint(camera.block.xyz, camera.origin.xyz + in.position),
        vec4f(0.0),
        vec4f(0.0),
    );
    let c = material_eval(sample, StandardMaterial(in.color, material.roughness, material.metallic, 0.0, 0.0),
        particle_draw.fnSlot);
    let v = normalize(camera.position.xyz - in.position);
    let fog = scene_fog(in.position);
    let lit = scene_lighting(c, in.position, n, v) + closure_emitted(c, n, v);
    return vec4f(min(lit * fog.transmittance + fog.scattered, vec3f(65504.0)), c.opacity);
}
