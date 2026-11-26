// Injeção nos froxels (spec 033, R12): por froxel, num ponto sorteado dentro dele (jitter do quadro), a extinção dos
// volumes e a luz espalhada para a câmera — de cada luz do pool (a sombra pelo ponto `light_visibility`, o meio até a
// fonte por `light_transmission`: a atmosfera, a água e a própria névoa) pela fase de Henyey-Greenstein, mais a luz
// ambiente isotrópica (a grade grossa `froxel_ambient`: o hemisfério ou a luz rebatida das sondas) e a emissão. O
// resultado do quadro (espalhado rgb, extinção) vai a `froxel_current_out`; o acúmulo no histórico é do passe seguinte
// (`media_froxel_resolve`, com o recorte pela vizinhança, spec 034 T058). O ponto sorteado segue a sequência de Halton
// do quadro deslocada por froxel. O meio contínuo da cena (`scene_medium`, spec 041 R21: a atmosfera) soma a luz que
// espalha no mesmo ponto; a extinção guardada (a) é só a dos volumes (cinza), a do meio (por canal) é da integração. A
// sombra da fonte que o meio leu no ponto (`SceneMedium.light`: o sol da atmosfera) serve à névoa dos volumes nele.
// Requer: WORKGROUP_SIZE, froxels, cameras, media_common, media_volumes, lights, light_incoming, light_visibility,
// light_transmission, scene_medium, media_froxel_state, froxel_ambient, froxel_sampler, froxel_current_out.

/** Fase de Henyey-Greenstein (cosseno entre a direção para a luz e a do raio da câmera). */
fn froxel_phase(cos_theta: f32, g: f32) -> f32 {
    let d = 1.0 + g * g - 2.0 * g * cos_theta;
    return (1.0 - g * g) / (4.0 * PI * d * sqrt(max(d, 1e-8)));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn froxel_inject_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let dims = froxels.grid.xyz;
    if (i >= dims.x * dims.y * dims.z) { return; }
    // O meio contínuo não conta neste quadro e não há névoa (R21): a integração grava a grade longe.
    if (!froxel_medium_state().x) { return; }
    let cell = vec3u(i % dims.x, (i / dims.x) % dims.y, i / (dims.x * dims.y));
    let cam = cameras[active_camera.slot];
    // A sequência do quadro (Halton) girada por froxel (Cranley-Patterson): cada froxel percorre os seus pontos sem
    // que a grade inteira deslize junto de um quadro para o outro.
    let jitter = fract(froxels.frame.xyz + froxel_rotation(cell));
    let uv = (vec2f(cell.xy) + jitter.xy) / vec2f(dims.xy);
    let ndc = uv_to_ndc(uv);
    let z = froxel_slice_depth(f32(cell.z) + jitter.z);
    let p = froxel_world(cam, froxel_view_point(ndc, z, froxel_projection(cam)));
    let ray = normalize(p - cam.position.xyz);
    // O trecho do raio da câmera nesta fatia (o meio homogêneo de borda nítida entra pela fração exata dentro dele).
    let stretch = distance(p, cam.position.xyz) / z;
    let t0 = froxel_slice_depth(f32(cell.z)) * stretch;
    let t1 = froxel_slice_depth(f32(cell.z) + 1.0) * stretch;

    var sigma_t = 0.0;
    var sigma_s = vec3f(0.0);
    var g_sum = 0.0;
    var emission = vec3f(0.0);
    let count = fog_count();
    for (var k = 0u; k < count; k++) {
        let v = fog_record(k);
        if (v.albedo.a < 0.5) { continue; }
        var d: f32;
        if (v.shape.y == FOG_DENSITY_CONSTANT && v.center.w <= 0.0) {
            let span = fog_span(v, cam.position.xyz, ray, t1);
            d = v.optics.x * max(span.y - max(span.x, t0), 0.0) / (t1 - t0);
        } else {
            d = fog_density(v, p);
        }
        if (d <= 0.0) { continue; }
        sigma_t += d;
        let s = v.albedo.rgb * d;
        sigma_s += s;
        g_sum += v.optics.y * (s.r + s.g + s.b);
        emission += v.emission.rgb * d;
    }
    // O meio contínuo (`scene_medium`: a atmosfera do `Sky`, spec 041 R21) no mesmo ponto: a luz que ele espalha para a
    // câmera (as fontes dele com a sombra delas, e a múltipla). A extinção dele é analítica e entra na integração.
    // A parte lisa dele no centro do froxel (sem ruído), as sombras no ponto sorteado.
    let center = froxel_world(cam, froxel_view_point(uv_to_ndc((vec2f(cell.xy) + 0.5) / vec2f(dims.xy)),
        froxel_slice_depth(f32(cell.z) + 0.5), froxel_projection(cam)));
    let medium = scene_medium(p, center, normalize(center - cam.position.xyz));
    var scattered = medium.radiance;
    if (sigma_t > 0.0) {
        let g = g_sum / max(sigma_s.r + sigma_s.g + sigma_s.b, 1e-12);
        var incoming = textureSampleLevel(froxel_ambient, froxel_sampler,
            vec3f(uv, (f32(cell.z) + jitter.z) / f32(dims.z)), 0.0).rgb;
        let lights_n = min(froxels.counts.y, arrayLength(&lights));
        for (var l = 0u; l < lights_n; l++) {
            let inc = light_incoming(lights[l], p);
            if (all(inc.radiance <= vec3f(0.0))) { continue; }
            // A sombra da fonte que o meio já leu neste ponto (o sol da atmosfera) não é refeita.
            var visibility = medium.visibility;
            if (l != medium.light) { visibility = light_visibility(l, p, vec3f(0.0)); }
            let radiance = inc.radiance * visibility * light_transmission(l, p);
            incoming += radiance * froxel_phase(dot(inc.l, ray), g);
        }
        scattered += sigma_s * incoming + emission;
    }
    textureStore(froxel_current_out, cell, vec4f(scattered, sigma_t));
}
