// Nó `set.subdivide` (spec 049), predicado da compactação estável das arestas: fica a aresta que é a dona da sua chave
// (uma por aresta partilhada, em ordem).
// Requer: subdivide_owner.

fn compact_keep(i: u32) -> bool {
    return subdivide_owner[i] == i;
}

fn compact_value(i: u32) -> u32 {
    return i;
}
