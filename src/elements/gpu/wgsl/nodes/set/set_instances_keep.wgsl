// Nó `set.instancesOutput` (spec 049), predicado da compactação estável de uma peça: ficam as cópias dessa peça, em
// ordem. A peça é uma constante do módulo gerado (`INSTANCES_PIECE`).
// Requer: set_instances_in.

fn compact_keep(i: u32) -> bool {
    return set_instances_in[i].piece == INSTANCES_PIECE;
}

fn compact_value(i: u32) -> u32 {
    return i;
}
