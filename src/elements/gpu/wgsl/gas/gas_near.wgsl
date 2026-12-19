// Os vizinhos de um voxel do gás pelos blocos em volta do bloco dele (spec 047, T058; `gas_links`).
// Requer: NONE, brick_common, gas_common, gas_links (leitura).

/** O índice do voxel `v` (−8..15 em cada eixo: o bloco ou um dos 26 em volta) visto do bloco `brick`, ou `NONE`. */
fn gas_near(brick: u32, v: vec3i) -> u32 {
    let d = v >> vec3u(3u);
    if (all(d == vec3i(0))) { return brick_interior_at(brick, v); }
    let nb = gas_links[brick * GAS_LINKS + u32((d.x + 1) + 3 * ((d.y + 1) + 3 * (d.z + 1)))];
    if (nb == NONE) { return NONE; }
    return brick_interior_at(nb, v & vec3i(7));
}
