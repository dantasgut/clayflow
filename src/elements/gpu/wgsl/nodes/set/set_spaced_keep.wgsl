// Nó `set.distributeSpaced` (spec 049), predicado da compactação estável final: fica o candidato que as rodadas
// decidiram manter (estado 1); a saída é o índice do candidato (t · K + k), na ordem.
// Requer: spaced_state_in, spaced_list.

fn compact_keep(i: u32) -> bool {
    return spaced_state_in[i] == 1u;
}

fn compact_value(i: u32) -> u32 {
    return spaced_list[i];
}
