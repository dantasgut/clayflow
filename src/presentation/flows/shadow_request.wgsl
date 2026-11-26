// Pedidos de páginas do mapa de sombra virtual (spec 034, T060), depois do desenho principal: a profundidade da cena
// deste quadro diz quais páginas a imagem usa — o estágio de sombra do quadro seguinte as aloca e desenha (a série dos
// pedidos, atraso 1). Por pixel: o ponto do mundo, o nível dele (`sv_level`, o mesmo da leitura) e as páginas que a
// penumbra pode tocar (o ponto ± 2 texels), e a mesma região dois níveis acima (a reserva grossa para o que aparecer na
// borda da vista no quadro seguinte). Cada pedido guarda a faixa de profundidade (espaço da luz) dos pontos que pediram a
// página (`sv_request_word`): o estágio de sombra leva o pedido ao referencial do quadro dele quando a luz muda de
// direção. `shadow_request_clear_main` esvazia os pedidos antes.
// Os pedidos de todas as vistas de sombra vivas num passe (spec 013): os pedidos são um buffer só, uma faixa por vista
// (`m.requestBase`); cada pixel pede as páginas dele em cada vista viva (`sr.liveMask`, o slot do referencial de cada
// uma em `sr.views0..3`), com teto constante de vistas (`SV_MAX_VIEWS`). O esvaziamento percorre só as faixas vivas.
// Requer: shadow_virtual, WORKGROUP_SIZE, `shadow_matrices`, `sr_cameras`, `sr` e `sr_requests` (a profundidade da cena,
// sem ou com amostras, nas entradas `shadow_request_single` e `shadow_request_ms`).

/** O referencial da vista `v` no quadro (o da face dela, no referencial de várias vistas: a luz pontual). */
fn shadow_request_view(v: u32) -> ShadowMatrix {
    let q = (v >> 2u) & 3u;
    let row = select(select(select(sr.views0, sr.views1, q == 1u), sr.views2, q == 2u), sr.views3, q == 3u);
    let face = (select(sr.faces0, sr.faces1, v >= 8u) >> ((v & 7u) * 4u)) & 0xFu;
    return sv_face(shadow_matrices[row[v & 3u]], face);
}

/** Uma invocação por palavra da faixa de cada vista (`sr.stripWords` por vista, até `sr.viewSpan` vistas). */
@compute @workgroup_size(WORKGROUP_SIZE)
fn shadow_request_clear_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let strip = max(sr.stripWords, 1u);
    let v = i / strip;
    let e = i % strip;
    if (v >= sr.viewSpan || ((sr.liveMask >> v) & 1u) == 0u) { return; }
    let m = shadow_request_view(v);
    // A vista sem níveis (a luz com a sombra desligada) não tem faixa a esvaziar.
    if (sv_levels(m) == 0u || e >= SV_MAX_LEVELS * m.pagesPerLevel * m.pagesPerLevel * 2u) { return; }
    let w = m.requestBase + e;
    if (w >= arrayLength(&sr_requests)) { return; }
    // A menor profundidade no topo da ordem, a maior no fundo (0: sem pedido).
    if ((e & 1u) == 0u) {
        atomicStore(&sr_requests[w], 0xFFFFFFFFu);
    } else {
        atomicStore(&sr_requests[w], 0u);
    }
}

/** As páginas do nível `k` em volta de `q` (± `margin`) pedidas por um ponto de profundidade `z` (na ordem de `sv_order`). */
fn shadow_request_page(m: ShadowMatrix, k: u32, q: vec2f, margin: f32, z: u32) {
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
            if (z < atomicLoad(&sr_requests[w])) { atomicMin(&sr_requests[w], z); }
            if (z > atomicLoad(&sr_requests[w + 1u])) { atomicMax(&sr_requests[w + 1u], z); }
        }
    }
}

fn shadow_request_at(pixel: vec2u, depth: f32, dims: vec2u) {
    if (depth >= 1.0) { return; }
    let size = vec2f(dims);
    let cam = sr_cameras[active_camera.slot];
    let ndc = pixel_to_ndc(vec2f(pixel) + 0.5, size);
    let h = cam.inverseUnjitteredViewProjection * vec4f(ndc, depth, 1.0);
    let world = h.xyz / h.w;
    for (var v = 0u; v < SV_MAX_VIEWS; v++) {
        if (v >= sr.viewSpan) { break; }
        if (((sr.liveMask >> v) & 1u) == 0u) { continue; }
        let m = shadow_request_view(v);
        if (sv_levels(m) == 0u) { continue; }
        let l = sv_light(m, world);
        let q = l.xy;
        // Na vista em perspectiva: só o que está no tronco dela (do plano próximo ao alcance, dentro da abertura, com a
        // margem da penumbra) — na pontual, o ponto perto da aresta entre duas faces pede páginas nas duas.
        if (m.kind == 1u && (l.z < m.near || l.z > m.far || any(abs(q) > vec2f(1.25)))) { continue; }
        let z = sv_order(l.z);
        let k = sv_level_at(m, world, l);
        // A margem da penumbra (o raio da grade 3 × 3 girada e o deslocamento dentro do texel), menor que uma página.
        shadow_request_page(m, k, q, 2.0 * sv_texel(m, k), z);
        let coarse = min(k + 2u, sv_levels(m) - 1u);
        if (coarse != k) { shadow_request_page(m, coarse, q, 2.0 * sv_texel(m, coarse), z); }
    }
}
