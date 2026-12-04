// A escolha entre muitas fontes (spec 042, R8), num lugar só: até `RAY_EXACT_LIGHTS` luzes, quem transporta luz soma
// todas; acima, escolhe uma entre `RAY_LIGHT_CANDIDATES` candidatas uniformes nos slots, pelo peso que der a cada uma (a
// resposta sem sombra: amostragem por importância reamostrada) — custo fixo com qualquer número de luzes, sem viés. Quem
// usa: `light_choice_begin`, e por candidata `light_choice_candidate` (o slot dela) e `light_choice_offer` (o peso); no
// fim, a luz da escolhida vezes `light_choice_scale`.
// Requer: NONE, random.

// Os dois tetos vêm do perfil do renderizador (`transport.exactLights`, `transport.lightCandidates`; spec 042, T068),
// na preparação de cada kernel; os valores aqui são os do perfil alto.
override RAY_EXACT_LIGHTS: u32 = 8u;
override RAY_LIGHT_CANDIDATES: u32 = 8u;

/** O estado da escolha: a luz escolhida até aqui e o peso dela, a soma dos pesos e o do sorteio. */
struct LightChoice {
    light: u32,
    weight: f32,
    total: f32,
    state: u32,
    count: u32,
}

fn light_choice_begin(seed: u32, count: u32) -> LightChoice {
    return LightChoice(NONE, 0.0, 0.0, pcg_hash(seed), count);
}

/** O slot da candidata `k` (uniforme nos `count` slots usados). */
fn light_choice_candidate(choice: ptr<function, LightChoice>, k: u32) -> u32 {
    (*choice).state = pcg_hash((*choice).state + k);
    return (*choice).state % (*choice).count;
}

/** Oferece a candidata `i` com o peso `w` (a medida da contribuição dela sem sombra): fica com ela na proporção do peso. */
fn light_choice_offer(choice: ptr<function, LightChoice>, i: u32, w: f32) {
    let scaled = w * f32((*choice).count);
    (*choice).total += scaled;
    (*choice).state = pcg_hash((*choice).state);
    if (scaled > 0.0 && f32((*choice).state & 0xFFFFu) / 65536.0 * (*choice).total < scaled) {
        (*choice).light = i;
        (*choice).weight = w;
    }
}

/** O que multiplica a contribuição da escolhida (0 sem escolhida): a soma dos pesos pelo peso dela e pelas candidatas. */
fn light_choice_scale(choice: LightChoice) -> f32 {
    if (choice.light == NONE || choice.weight <= 0.0) { return 0.0; }
    return choice.total / (choice.weight * f32(RAY_LIGHT_CANDIDATES));
}

/** O mesmo quando cada uma das `count` fontes se ofereceu uma vez (sem sorteio de candidatas): a soma dos pesos pelo dela. */
fn light_choice_scale_every(choice: LightChoice) -> f32 {
    if (choice.light == NONE || choice.weight <= 0.0) { return 0.0; }
    return choice.total / (choice.weight * f32(choice.count));
}
