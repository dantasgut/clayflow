// O pool de uma partícula da lista comum do contato entre solvers (P7): os inícios de cada pool em `contact_ranges`.
// Requer: `contact_ranges`.

// Pools que entram no contato, no máximo (os inícios de cada um em `contact_ranges`).
const CONTACT_KINDS: u32 = 8u;

// O pool da partícula `i` da lista comum: quantos inícios de pool ficam antes dela.
fn contact_kind_of(i: u32) -> u32 {
    var kind = 0u;
    for (var k = 1u; k < CONTACT_KINDS; k++) {
        if (i >= contact_ranges.base[k / 4u][k % 4u]) { kind = k; }
    }
    return kind;
}
