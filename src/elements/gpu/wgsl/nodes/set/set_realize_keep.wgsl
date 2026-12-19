// Nó `set.realizeCopies` (spec 049), predicado da compactação estável: ficam as cópias da peça `realize_copies.piece`,
// em ordem.
// Requer: realize_copies, set_instances_in.

fn compact_keep(i: u32) -> bool {
    return set_instances_in[i].piece == realize_copies.piece;
}

fn compact_value(i: u32) -> u32 {
    return i;
}
