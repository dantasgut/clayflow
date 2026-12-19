// As interações prontas entre pares (spec 047, T077 e T083), pela linha da tabela do par de espécies (`PairEntry`):
//   - Lennard-Jones: U = 4ε((σ/r)¹² − (σ/r)⁶), deslocada para valer zero no corte (a energia não salta quando um par
//     cruza o corte);
//   - a força elétrica de curto alcance: U = k·q_a·q_b·(1/r − 1/corte);
//   - a troca de calor: a temperatura de cada lado anda para a do outro, na condutância do par vezes um peso que cai a
//     zero no corte (1 − r²/corte²) — o que um ganha o outro perde.
// `r` vai de `b` até `a`; `d2` = |r|². A força devolvida é a que age em `a`.
// Requer: pair_force_point_types, PairEntry, PAIR_KIND_*.

fn pair_builtin(e: PairEntry, a: PairSide, b: PairSide, r: vec3f, d2: f32) -> PairResult {
    var out = PairResult(vec3f(0.0), 0.0, 0.0);
    let kinds = e.ids.x;
    if ((kinds & PAIR_KIND_LENNARD_JONES) != 0u && d2 < e.lj.z) {
        let s2 = e.lj.y * e.lj.y / d2;
        let s6 = s2 * s2 * s2;
        out.force += (24.0 * e.lj.x * s6 * (2.0 * s6 - 1.0) / d2) * r;
        out.energy += 4.0 * e.lj.x * s6 * (s6 - 1.0) - e.lj.w;
    }
    if ((kinds & PAIR_KIND_COULOMB) != 0u && d2 < e.electric.y) {
        let d = sqrt(d2);
        let qq = e.electric.x * a.charge * b.charge;
        out.force += (qq / (d2 * d)) * r;
        out.energy += qq * (1.0 / d - e.electric.z);
    }
    if ((kinds & PAIR_KIND_HEAT) != 0u && d2 < e.reach.x) {
        out.heat += e.electric.w * (1.0 - d2 / e.reach.x) * (b.temperature - a.temperature);
    }
    return out;
}
