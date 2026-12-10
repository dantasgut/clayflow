// Pedidos de páginas do mapa de sombra virtual (spec 034, T060), depois do desenho principal: a profundidade da cena
// deste quadro diz quais páginas a imagem usa — o estágio de sombra do quadro seguinte as aloca e desenha (a série dos
// pedidos, atraso 1). Por pixel: o ponto do mundo, o nível dele (`sv_level`, o mesmo da leitura) e as páginas que a
// penumbra pode tocar (o ponto ± 2 texels), e a mesma região dois níveis acima (a reserva grossa para o que aparecer na
// borda da vista no quadro seguinte). Cada pedido guarda a faixa de profundidade (espaço da luz) dos pontos que pediram a
// página (`sv_request_word`): o estágio de sombra leva o pedido ao referencial do quadro dele quando a luz muda de
// direção. O pedido em si é o comum (`shadow_virtual_request.wgsl`: `sv_request_at`, com o nível da câmera); a série é
// esvaziada no começo do quadro pelo estágio de sombra (`sp_requests_clear`; spec 042, T086) — os pedidos dos acertos
// de raio e dos meios acumulam na mesma fatia.
// Os pedidos de todas as vistas de sombra vivas num passe (spec 013): os pedidos são um buffer só, uma faixa por vista
// (`m.requestBase`); cada pixel pede as páginas dele em cada vista viva (`sr.liveMask`, o slot do referencial de cada
// uma em `sr.views0..3`), com teto constante de vistas (`SV_MAX_VIEWS`).
// Requer: shadow_virtual, shadow_virtual_request, `shadow_matrices`, `sr_cameras` e `sr` (a profundidade da cena, sem ou
// com amostras, nas entradas `shadow_request_single` e `shadow_request_ms`).

/** O referencial da vista `v` no quadro (o da face dela, no referencial de várias vistas: a luz pontual). */
fn shadow_request_view(v: u32) -> ShadowMatrix {
    let q = (v >> 2u) & 3u;
    let row = select(select(select(sr.views0, sr.views1, q == 1u), sr.views2, q == 2u), sr.views3, q == 3u);
    let face = (select(sr.faces0, sr.faces1, v >= 8u) >> ((v & 7u) * 4u)) & 0xFu;
    return sv_face(shadow_matrices[row[v & 3u]], face);
}

fn shadow_request_at(pixel: vec2u, depth: f32, dims: vec2u) {
    if (depth <= 0.0) { return; }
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
        sv_request_at(m, l, sv_level_at(m, world, l));
    }
}
