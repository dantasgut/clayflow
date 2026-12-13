// A combinação de uma propriedade dos dois materiais de um contato (spec 045, R4; `combineMaterial` na CPU): a regra é
// a de maior código entre as dos dois lados (`MATERIAL_COMBINE`: média, média geométrica, menor, maior, produto). O
// atrito usa por padrão a média geométrica; a restituição, o maior.

const MATERIAL_COMBINE_AVERAGE: u32 = 0u;
const MATERIAL_COMBINE_GEOMETRIC: u32 = 1u;
const MATERIAL_COMBINE_MIN: u32 = 2u;
const MATERIAL_COMBINE_MAX: u32 = 3u;
const MATERIAL_COMBINE_MULTIPLY: u32 = 4u;

// `a` e `b` pela regra de maior código entre `rule_a` e `rule_b`.
fn material_combine(rule_a: u32, rule_b: u32, a: f32, b: f32) -> f32 {
    let rule = max(rule_a, rule_b);
    if (rule == MATERIAL_COMBINE_AVERAGE) { return 0.5 * (a + b); }
    if (rule == MATERIAL_COMBINE_GEOMETRIC) { return sqrt(max(a * b, 0.0)); }
    if (rule == MATERIAL_COMBINE_MIN) { return min(a, b); }
    if (rule == MATERIAL_COMBINE_MAX) { return max(a, b); }
    return a * b;
}

// As regras (atrito, restituição) gravadas num registro de corpo (`combineRules`): a parte de cada uma é o código + 1
// (o atrito nos três bits de baixo, a restituição acima), e o zero — o registro cru — vale a regra padrão: a média
// geométrica no atrito, o maior na restituição.
fn material_rules(packed: u32) -> vec2u {
    let f = packed & 7u;
    let r = packed >> 3u;
    return vec2u(
        select(f - 1u, MATERIAL_COMBINE_GEOMETRIC, f == 0u),
        select(r - 1u, MATERIAL_COMBINE_MAX, r == 0u),
    );
}

// As regras do material (os códigos de `friction_combine` e `restitution_combine`) na forma gravada.
fn material_rules_pack(friction: u32, restitution: u32) -> u32 {
    return friction + 1u + 8u * (restitution + 1u);
}
