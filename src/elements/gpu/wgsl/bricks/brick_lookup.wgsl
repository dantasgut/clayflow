// Leitura da tabela de blocos de um dono (spec 033, R11; spec 047, T057 — instanciado por dono, `brickTable`): a busca
// de um bloco (sondagem com passo ímpar tirado da chave até achar a chave ou um balde vazio), o bloco e os limites.
// Requer: NONE, brick_common, a instância de `brick_layout` do dono e, dele, `brick_load(palavra) -> u32`.

/** Índice do bloco de coordenadas `b`, ou `NONE`. */
fn brick_find(b: vec3i) -> u32 {
    let key = brick_key(b);
    if (key == BRICK_EMPTY) { return NONE; }
    let table = brick_layout();
    var slot = brick_bucket(b);
    let step = brick_step(b);
    for (var k = 0u; k < table.probes; k++) {
        let w = brick_key_word(slot);
        let found = brick_load(w);
        if (found == key) { return brick_load(w + 1u); }
        if (found == BRICK_EMPTY) { return NONE; }
        slot = (slot + step) & table.mask;
    }
    return NONE;
}

/** O superbloco `s` tem algum bloco? */
fn brick_super_present(s: vec3i) -> bool {
    let key = brick_key(s);
    if (key == BRICK_EMPTY) { return false; }
    let probes = brick_layout().probes;
    var slot = brick_super_bucket(s);
    let step = brick_step(s);
    for (var k = 0u; k < probes; k++) {
        let found = brick_load(brick_super_word(slot));
        if (found == key) { return true; }
        if (found == BRICK_EMPTY) { return false; }
        slot = (slot + step) & brick_super_mask();
    }
    return true;
}

/** Coordenadas (xyz) e a palavra do dono (w) do bloco `brick`. */
fn brick_at(brick: u32) -> vec4i {
    let w = brick_word(brick);
    return vec4i(bitcast<i32>(brick_load(w)), bitcast<i32>(brick_load(w + 1u)), bitcast<i32>(brick_load(w + 2u)),
        bitcast<i32>(brick_load(w + 3u)));
}

/** Limite `k` dos blocos em voxels (0–2 o menor, 3–5 o maior). */
fn brick_bound(k: u32) -> i32 {
    return brick_unordered(brick_load(k));
}
