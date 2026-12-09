// Se o meio contínuo (spec 041, R21: a atmosfera) conta nos froxels neste quadro e no anterior, pelo canal do alcance
// (`Froxels.reach`, spec 037): a redução da profundidade do fim do quadro anterior decide pelo quadro seguinte — a maior
// distância vista × a extinção do meio na câmera (a profundidade ótica do ar no caminho mais longo) acima de 10⁻³, ou
// névoa dos volumes na cena. Sem o alcance do quadro anterior (o canal recomeçou: `froxels.counts.w`, bit 1), conta.
// O texel da decisão é `(0, grade.y)`; os da grade guardam o alcance de cada coluna (`media_froxel_reach.wgsl`), e a
// célula além dele não é refeita pela injeção (`froxel_cell_hidden`, com o corte valendo no quadro: `froxels.counts.z`,
// bit 0): ela grava `FROXEL_HIDDEN` na extinção, e o acúmulo e a integração a tratam como vazia e sem histórico.
// Requer: froxels, froxel_reach_prev.

/** A extinção gravada na célula que a injeção não refez (atrás da geometria): nenhuma extinção real é negativa. */
const FROXEL_HIDDEN: f32 = -1024.0;

/**
 * A célula está além do alcance da coluna dela (atrás do que a câmera via no quadro anterior, com a margem das colunas
 * vizinhas)? A fatia anterior inteira além dele: a leitura da grade é linear entre as fatias. Só com o corte valendo.
 */
fn froxel_cell_hidden(cell: vec3u, slice_before: f32) -> bool {
    if ((froxels.counts.z & 1u) == 0u || cell.z == 0u) { return false; }
    return slice_before > 1.02 * textureLoad(froxel_reach_prev, cell.xy, 0).x;
}

/** (conta neste quadro, contava no anterior). */
fn froxel_medium_state() -> vec2<bool> {
    if ((froxels.counts.w & 2u) == 0u) { return vec2<bool>(true, true); }
    let r = textureLoad(froxel_reach_prev, vec2u(0u, froxels.grid.y), 0);
    return vec2<bool>(r.y > 0.5 || froxels.counts.x > 0u, r.z > 0.5);
}
