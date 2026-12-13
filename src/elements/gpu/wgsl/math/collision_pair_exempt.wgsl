// A tabela dos pares de corpos que não colidem entre si (spec 046, R6): os ligados por junta. Duas palavras por
// entrada — o menor corpo mais um e o maior mais um; zero = vazia —, por endereço de dispersão com sondagem linear
// limitada. Quem a escreve é o solver dono das juntas (`rb_joint_pairs.wgsl`); a fase larga a consulta.
// Requer: `hash_address`.

// Sondagens, no máximo (a tabela tem quatro entradas por junta: as sequências são curtas).
const COLLISION_EXEMPT_PROBES: u32 = 32u;

// A entrada inicial do par (lo, hi) numa tabela de `entries` entradas (potência de 2).
fn collision_pair_exempt_home(lo: u32, hi: u32, entries: u32) -> u32 {
    return hash_knuth(hash_knuth(lo) ^ hi) & (entries - 1u);
}
