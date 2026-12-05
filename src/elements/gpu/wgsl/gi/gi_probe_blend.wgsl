// Acúmulo dos raios nas sondas (spec 033, R5; DDGI): por texel dos mapas octaédricos das sondas atualizadas, a média
// dos raios do quadro ponderada pelo cosseno (irradiância de cada rebatimento, E/π), por um lóbulo estreito (radiância
// especular) ou pela potência 50 do cosseno (visibilidade: distância média e média do quadrado), misturada ao valor
// anterior pela histerese — 0 na sonda nova ou que mudou de célula (endereçamento circular), a adaptativa da sonda
// (`gi_response`: a de resposta quando a luz muda de verdade, sem disparar com o ruído dos raios). A histerese da sonda
// sai de um passe antes do acúmulo (`gi_blend_response_main`, uma invocação por sonda — spec 034, T049): o estado da
// resposta é lido e gravado uma vez, e todos os texels da sonda misturam com a mesma histerese (antes, o texel 0 gravava
// o estado enquanto os outros texels o liam no mesmo despacho). Os mapas vivem em buffers (half empacotado); a cópia
// para os atlas filtrados é `gi_probe_atlas`.
// Requer: WORKGROUP_SIZE, gi_common, gi_response, gi, gi_probes (escrita), gi_rays_read, gi_generations, gi_radiance_map,
// gi_visibility_map, gi_probe_hysteresis, gi_probe_stamps, gi_probe_clock.

fn gi_blend_index(gid3: vec3u, nwg: vec3u) -> u32 {
    return gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
}

/**
 * A radiância ou a irradiância de um texel da sonda em meia precisão. O teto é o do formato do acúmulo (spec 042,
 * T058): os mapas são copiados para atlas `rgba16float` lidos com filtro, e um valor com escala à parte não se filtra.
 */
fn gi_pack_rgb(c: vec3f) -> vec2u {
    let v = clamp(c, vec3f(0.0), vec3f(65000.0));
    return vec2u(pack2x16float(v.rg), pack2x16float(vec2f(v.b, 1.0)));
}

/**
 * A sonda recomeça o histórico? Sem o carimbo da época atual na série das sondas (spec 034, T060b: a primeira vez, ou
 * depois de uma invalidação — os buffers realocados) ou noutra célula de mundo (o endereçamento circular).
 */
fn gi_probe_reset(index: u32) -> bool {
    return gi_probe_stamps[index] != gi_probe_clock.x || any(gi_probes[index].coord.xyz != gi_probe_cell(index));
}

/** Rebatimentos no máximo (os da `GlobalIllumination`). */
const GI_BLEND_MAX_BOUNCES: u32 = 8u;

/**
 * A histerese de cada sonda atualizada no quadro, numa invocação por sonda: 0 ao recomeçar; senão a adaptativa
 * (`gi_response`) pelo maior canal da média dos raios da face da frente no último rebatimento — a de resposta quando a
 * luz muda de verdade. Grava o estado seguinte da resposta na sonda e a histerese em `gi_probe_hysteresis[slot]`.
 */
@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_blend_response_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let slot = gi_blend_index(gid3, nwg);
    if (slot >= gi.rays.w) { return; }
    let index = (gi.rays.z + slot) % gi_probe_count();
    let rays = gi.rays.x;
    let last = min(gi.bounces.x, GI_BLEND_MAX_BOUNCES) - 1u;
    var value = 0.0;
    var n = 0.0;
    for (var k = 0u; k < rays; k++) {
        let base = (slot * rays + k) * gi.bounces.x;
        if (gi_rays[base].w < 0.0) { continue; }
        value += gi_response_value(gi_rays[base + last].rgb);
        n += 1.0;
    }
    let state = select(gi_probes[index].response, vec4f(0.0), gi_probe_reset(index));
    let response = gi_response(state, value / max(n, 1.0), gi.tuning.x, gi.bounces.z > 0u, 0.0);
    gi_probes[index].response = response.state;
    gi_probe_hysteresis[slot] = response.h;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_blend_irradiance_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gi_blend_index(gid3, nwg);
    let texels = GI_IRRADIANCE_TEXELS * GI_IRRADIANCE_TEXELS;
    if (i >= gi.rays.w * texels) { return; }
    let slot = i / texels;
    let t = i % texels;
    let index = (gi.rays.z + slot) % gi_probe_count();
    let dir = gi_texel_dir(vec2u(t % GI_IRRADIANCE_TEXELS, t / GI_IRRADIANCE_TEXELS), GI_IRRADIANCE_TEXELS);
    let rays = gi.rays.x;
    let bounces = min(gi.bounces.x, GI_BLEND_MAX_BOUNCES);
    let last = bounces - 1u;
    // Um passo pelos raios: todos os rebatimentos e a especular do último.
    var sums: array<vec3f, GI_BLEND_MAX_BOUNCES>;
    var wsum = 0.0;
    var spec = vec3f(0.0);
    var ssum = 0.0;
    for (var k = 0u; k < rays; k++) {
        let base = (slot * rays + k) * gi.bounces.x;
        let front = gi_rays[base].w >= 0.0;
        if (!front) { continue; }
        let c = dot(dir, gi_ray_dir(k));
        let w = max(c, 0.0);
        let ws = pow(w, 8.0);
        for (var b = 0u; b < bounces; b++) { sums[b] += gi_rays[base + b].rgb * w; }
        let l = gi_rays[base + last].rgb;
        spec += l * ws;
        ssum += ws;
        wsum += w;
    }
    let h = gi_probe_hysteresis[slot];
    let probes = gi_probe_count();
    // Por sonda (uma página da série): os rebatimentos dela juntos.
    for (var b = 0u; b < bounces; b++) {
        let at = (index * gi.bounces.x + b) * texels + t;
        let old = unpack_half_rgb(gi_generations[at]);
        let fresh = select(old, sums[b] / wsum, wsum > 0.0);
        gi_generations[at] = gi_pack_rgb(mix(fresh, old, h));
    }
    let sat = index * texels + t;
    let sold = unpack_half_rgb(gi_radiance_map[sat]);
    let svalue = select(sold, spec / ssum, ssum > 0.0);
    gi_radiance_map[sat] = gi_pack_rgb(mix(svalue, sold, h));
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_blend_visibility_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gi_blend_index(gid3, nwg);
    let texels = GI_VISIBILITY_TEXELS * GI_VISIBILITY_TEXELS;
    if (i >= gi.rays.w * texels) { return; }
    let slot = i / texels;
    let t = i % texels;
    let index = (gi.rays.z + slot) % gi_probe_count();
    let dir = gi_texel_dir(vec2u(t % GI_VISIBILITY_TEXELS, t / GI_VISIBILITY_TEXELS), GI_VISIBILITY_TEXELS);
    let rays = gi.rays.x;
    let bounces = gi.bounces.x;
    let spacing = gi_cascade(gi_probe_local(index).w).w;
    // Distância limitada pela diagonal da célula: além dela a visibilidade não muda o peso.
    let limit = spacing * 1.75;
    var sum = vec2f(0.0);
    var wsum = 0.0;
    for (var k = 0u; k < rays; k++) {
        let r = gi_rays[(slot * rays + k) * bounces];
        let w = pow(max(dot(dir, gi_ray_dir(k)), 0.0), 50.0);
        let d = min(abs(r.w), limit);
        sum += vec2f(d, d * d) * w;
        wsum += w;
    }
    let old = unpack2x16float(gi_visibility_map[index * texels + t]);
    let value = select(old, sum / wsum, wsum > 0.0);
    let h = select(gi.tuning.x, 0.0, gi_probe_reset(index));
    gi_visibility_map[index * texels + t] = pack2x16float(mix(value, old, h));
}
