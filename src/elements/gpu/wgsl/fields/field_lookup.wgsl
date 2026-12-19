// Leitura do campo dos fluidos (spec 033, R11) no buffer das consultas (`field_data`): a palavra que a tabela de blocos
// comum lê (`brick_lookup`, na instância `_field`: a busca de um bloco, o bloco e os limites; os voxels ficam no atlas,
// T060f) e o nível da superfície.
// Requer: fluid_field, field_common, field_data (leitura).

/** Uma palavra do buffer das consultas. */
fn brick_load_field(w: u32) -> u32 {
    return field_data[w];
}

/** Nível da superfície do quadro (o do uniform antes do primeiro ajuste). */
fn field_iso() -> f32 {
    let iso = bitcast<f32>(field_data[FIELD_ISO_WORD]);
    return select(fluid_field.tuning.w, iso, iso > 0.0);
}
