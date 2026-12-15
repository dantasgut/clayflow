// O pool de uma partícula da lista comum do contato entre solvers (P7): os inícios de cada pool em `contact_ranges`.
// E o pano permeável (C21): a velocidade de Darcy de um par e o sorteio do vazamento.
// Requer: `contact_ranges`, time, random.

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

// A velocidade com que o fluido atravessa o pano permeável entre as partículas `a` e `b` (os termos delas em
// `contact_pressure`: o de pressão, o volume e a permeância; C21): k p, k a permeância do nó de corpo mole e p a pressão
// da partícula de fluido (q / V²); −1 quando o par não é de fluido com pano permeável.
fn contact_permeable(a: vec4f, b: vec4f) -> f32 {
    if (a.x >= 0.0 && a.y > 0.0 && b.z > 0.0) { return b.z * a.x / (a.y * a.y); }
    if (b.x >= 0.0 && b.y > 0.0 && a.z > 0.0) { return a.z * b.x / (b.y * b.y); }
    return -1.0;
}

// O sorteio do vazamento da partícula `i` em `p` na rodada (C21): uniforme em [0, 1), pelo hash do índice dela, do
// quadro e da posição (a mesma partícula no mesmo lugar tira o mesmo número — o passe das faces também).
fn contact_leak_chance(i: u32, p: vec3f) -> f32 {
    return random_unit(hash3(vec3u(i, time.frame, bitcast<u32>(p.x) ^ bitcast<u32>(p.y))));
}
