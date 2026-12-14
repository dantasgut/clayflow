// Os pares de corpos ligados por junta (spec 046, R6): corpos ligados por uma junta não colidem entre si — a junta já
// os prende, e as formas deles podem se sobrepor no ponto da junta. A tabela (`collision_pair_exempt`: duas palavras
// por entrada — o menor corpo mais um, o maior mais um; zero = vazia) é refeita a cada quadro com juntas, numa
// invocação só (as juntas uma a uma, com o orçamento delas); a fase larga a consulta (`collision_pair_exempt_has`, em
// `collision_pair.wgsl`).
// Requer: `hash_address`, `pool_live`, `rb_joints_pool`, `rb_joint_live`, `collision_pair_exempt` (escrita).

// Juntas percorridas, no máximo (o mesmo orçamento do solve das juntas).
const RB_JOINT_PAIR_BUDGET: u32 = 16384u;

@compute @workgroup_size(1)
fn rb_joint_pairs_main() {
    let entries = arrayLength(&collision_pair_exempt) / 2u;
    let count = min(arrayLength(&rb_joints_pool), RB_JOINT_PAIR_BUDGET);
    for (var k = 0u; k < RB_JOINT_PAIR_BUDGET; k++) {
        if (k >= count) { break; }
        if (!pool_live(rb_joint_live[k >> 5u], k)) { continue; }
        // Os corpos da junta quebrada (spec 045, T092) voltam a colidir.
        if (rb_joints_pool[k].broken != 0u) { continue; }
        let a = rb_joints_pool[k].bodyA;
        let b = rb_joints_pool[k].bodyB;
        if (a == b) { continue; }
        let lo = min(a, b);
        let hi = max(a, b);
        let home = collision_pair_exempt_home(lo, hi, entries);
        for (var p = 0u; p < COLLISION_EXEMPT_PROBES; p++) {
            let at = 2u * ((home + p) & (entries - 1u));
            let held = collision_pair_exempt[at];
            if (held == lo + 1u && collision_pair_exempt[at + 1u] == hi + 1u) { break; }
            if (held == 0u) {
                collision_pair_exempt[at] = lo + 1u;
                collision_pair_exempt[at + 1u] = hi + 1u;
                break;
            }
        }
    }
}
