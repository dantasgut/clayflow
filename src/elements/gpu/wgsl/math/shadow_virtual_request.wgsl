// Pedidos de páginas do mapa de sombra virtual (spec 034, T060; spec 042, T086): qualquer ponto que vai ler a sombra pede
// as páginas dele na fatia de agora da série dos pedidos do atlas (`shadow_requests`: uma faixa por vista a partir de
// `m.requestBase`, duas palavras por página virtual — a menor e a maior profundidade dos pontos que a pediram,
// `sv_request_word`); o estágio de sombra do quadro seguinte as aloca e desenha. Quem pede hoje: a profundidade da cena
// depois do desenho (`shadow_request.wgsl`, o nível da câmera); qualquer kernel pode pedir pelo mesmo módulo, com o nível
// pela largura dele (`sv_level_for`). A série é esvaziada no começo do quadro pelo estágio de sombra
// (`sp_requests_clear`): os pedidos de todos acumulam na mesma fatia.
// Requer: shadow_virtual, shadow_requests.

/** As páginas do nível `k` em volta de `q` (± `margin`) pedidas por um ponto de profundidade `z` (na ordem de `sv_order`). */
fn sv_request_page(m: ShadowMatrix, k: u32, q: vec2f, margin: f32, z: u32) {
    let lo = sv_page_of(m, k, q - margin);
    let hi = sv_page_of(m, k, q + margin);
    // A margem é menor que uma página: no máximo 2 × 2 páginas.
    for (var dy = 0; dy < 2; dy++) {
        for (var dx = 0; dx < 2; dx++) {
            let g = lo + vec2i(dx, dy);
            if (any(g > hi)) { continue; }
            if (!sv_in_window(m, k, g)) { continue; }
            let w = sv_request_word(m, sv_slot(m, k, g));
            // A faixa já contém a maior parte dos pontos: a escrita atômica só quando a alarga.
            if (z < atomicLoad(&shadow_requests[w])) { atomicMin(&shadow_requests[w], z); }
            if (z > atomicLoad(&shadow_requests[w + 1u])) { atomicMax(&shadow_requests[w + 1u], z); }
        }
    }
}

/**
 * O ponto de coordenadas `l` (`sv_light`) na vista `m` pede as páginas do nível `k`: as que a penumbra pode tocar (o
 * ponto ± 2 texels: o raio da grade 3 × 3 girada e o deslocamento dentro do texel, menor que uma página) e a mesma região
 * dois níveis acima (a reserva para o que aparecer ao lado no quadro seguinte).
 */
fn sv_request_at(m: ShadowMatrix, l: vec3f, k: u32) {
    let z = sv_order(l.z);
    sv_request_page(m, k, l.xy, 2.0 * sv_texel(m, k), z);
    let coarse = min(k + 2u, sv_levels(m) - 1u);
    if (coarse != k) { sv_request_page(m, coarse, l.xy, 2.0 * sv_texel(m, coarse), z); }
}
