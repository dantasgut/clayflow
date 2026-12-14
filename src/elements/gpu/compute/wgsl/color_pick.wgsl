// A escolha da cor de uma restrição ou aresta na coloração na GPU (spec 046, R11; spec 045, T074/T103): a menor cor que
// nenhum dos nós dela já tem, pelas marcas dos nós (um bit por cor, em até duas palavras: as cores 0–31 e 32–63), com o
// teto — a que não acha cor abaixo dele fica no teto (a cor de sobra). A mesma conta para o modo global da coloração de
// arestas (`gc_rounds.wgsl`, até 32 cores: a segunda palavra cheia) e para o modo por corpo (`constraint_color.wgsl`).

/** A menor cor livre nas marcas `lo` (cores 0–31) e `hi` (32–63), ou `cap` se nenhuma abaixo dele. */
fn color_pick(lo: u32, hi: u32, cap: u32) -> u32 {
    if (~lo != 0u) { return min(countTrailingZeros(~lo), cap); }
    if (~hi != 0u) { return min(32u + countTrailingZeros(~hi), cap); }
    return cap;
}

/**
 * A restrição `k` (de cor `c`, com a anterior de cor `prev`; sem anterior em `k = 0`) começa a faixa da cor dela, nas
 * restrições ordenadas por cor de um corpo? As de cor do teto (sem cor) não começam faixa. Os solvers por corpo (XPBD e
 * FEM) acham assim o começo de cada cor no grupo de trabalho do corpo.
 */
fn color_begins(k: u32, c: u32, prev: u32, cap: u32) -> bool {
    return c < cap && (k == 0u || prev != c);
}
