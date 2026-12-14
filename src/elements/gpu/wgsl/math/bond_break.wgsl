// A ruptura das ligações entre partículas (spec 045, T089, T090): cada ligação guarda a deformação de ruptura do
// material (a tensão de ruptura sobre o módulo de Young). 0 nunca rompe; negativa, rompida — o solver e a energia a
// pulam, e a energia que ela tinha ao romper entra na série como dissipada.

const BOND_BROKEN: f32 = -1.0;

/** A ligação de limite `limit` já rompeu. */
fn bond_broken(limit: f32) -> bool {
    return limit < 0.0;
}

/** O par (p, q), de comprimento de repouso `rest`, esticado além do limite `limit`. */
fn bond_over(p: vec3f, q: vec3f, rest: f32, limit: f32) -> bool {
    return limit > 0.0 && rest > 0.0 && length(q - p) - rest > limit * rest;
}
