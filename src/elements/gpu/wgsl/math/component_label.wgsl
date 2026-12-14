// A rotulagem por componente conexo (spec 046, R12; spec 045, T091): cada nó fica com o menor índice do componente
// dele, por rodadas — em cada rodada, cada ligação dá às duas pontas o menor dos rótulos delas, e cada nó salta para o
// rótulo do nó que o rótulo dele aponta (o salto de ponteiro encurta as cadeias à metade). As leituras são de uma cópia
// feita antes de cada metade da rodada: o resultado não depende da ordem das invocações. A mesma conta serve às ilhas
// dos corpos rígidos e aos pedaços dos corpos que partem; quem a usa troca `{{P}}` (o prefixo), `{{LABEL}}` (os rótulos,
// `atomic<u32>`) e `{{BEFORE}}` (a cópia, `u32`).

/** O começo: o nó `i` é o componente dele. */
fn {{P}}_label_begin(i: u32) {
    atomicStore(&{{LABEL}}[i], i);
}

/** A cópia do rótulo do nó `i` antes de cada metade da rodada. */
fn {{P}}_label_copy(i: u32) {
    {{BEFORE}}[i] = atomicLoad(&{{LABEL}}[i]);
}

/** A ligação (`i`, `j`): as duas pontas ficam com o menor dos rótulos delas na cópia. Devolve se algum rótulo baixou. */
fn {{P}}_label_link(i: u32, j: u32) -> bool {
    let least = min({{BEFORE}}[i], {{BEFORE}}[j]);
    let a = atomicMin(&{{LABEL}}[i], least);
    let b = atomicMin(&{{LABEL}}[j], least);
    return a > least || b > least;
}

/** O salto: o nó `i` passa ao rótulo do nó que o rótulo dele aponta. Devolve se o rótulo baixou. */
fn {{P}}_label_jump(i: u32) -> bool {
    let to = {{BEFORE}}[{{BEFORE}}[i]];
    return atomicMin(&{{LABEL}}[i], to) > to;
}
