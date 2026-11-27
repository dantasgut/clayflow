// A regra de dividir ou sortear numa interface do caminho da refração (spec 042, R6; só para testes): o espelho f64 da
// tomada de vaga da cadeia (`refraction_chain.wgsl`). Cada pixel tem um número fixo de vagas (do perfil); cada caminho
// vivo ocupa uma. Numa interface, os lobos que saem dela (a reflexão e a transmissão; com a dispersão aberta, a
// transmissão de cada canal) são seguidos todos enquanto o pixel tem vaga — qualquer caminho pode dividir, não só o
// principal. A vaga é tomada num contador do pixel que só cresce dentro do quadro (na GPU, uma soma atômica: dois
// caminhos do mesmo pixel na mesma rodada nunca tomam a mesma). Sem vaga para todos, seguem os lobos de mais energia
// nas vagas que há e os outros terminam como truncados: a energia deles vai à luz de todas as direções, como no teto de
// interfaces, e é medida. Nenhum lobo delta (a interface lisa) é escolhido por sorteio: o sorteio que escolhia um deles
// fazia o mesmo pixel mostrar a reflexão num quadro e a transmissão no outro — os pontos que trocam. O sorteio fica só
// para os lobos contínuos (a microfaceta áspera, a transmissão parcial).

/** O contador de vagas de um pixel: quantas já foram tomadas no quadro, de `total`. */
export interface SlotCounter {
    readonly total: number;
    taken: number;
}

/**
 * Toma `count` vagas seguidas do pixel, tudo ou nada (os canais da dispersão se abrem juntos ou não se abrem): devolve o
 * índice da primeira, ou −1 sem vagas bastantes — e então o contador fica como estava. É a soma atômica da GPU: soma
 * `count`, e desfaz se passou do total.
 */
export function takeSlots(counter: SlotCounter, count: number): number {
    const first = counter.taken;
    if (first + count > counter.total) return -1;
    counter.taken = first + count;
    return first;
}

/** Um lobo que sai de uma interface: a energia que leva (a luminância do peso dele). */
export interface Lobe {
    readonly energy: number;
}

/** O que acontece com cada lobo de uma interface: segue na vaga dada, ou é truncado. */
export interface LobeFate {
    /** A vaga em que o lobo segue: `'own'` (a do caminho que chegou), o índice de uma vaga tomada, ou `'truncated'`. */
    readonly slot: number | 'own' | 'truncated';
}

/**
 * Os destinos dos lobos de uma interface lisa (delta), sem sorteio: o de mais energia segue na vaga do próprio caminho;
 * os outros, do mais forte para o mais fraco, tomam cada um uma vaga do pixel enquanto há; os que sobram são
 * truncados. Lobo sem energia não toma vaga. Devolve o destino de cada lobo, na ordem em que vieram, e a energia
 * truncada.
 */
export function splitLobes(
    lobes: readonly Lobe[],
    counter: SlotCounter,
): { fates: LobeFate[]; truncated: number } {
    const order = lobes
        .map((lobe, index) => ({ lobe, index }))
        .filter((e) => e.lobe.energy > 0)
        .sort((a, b) => b.lobe.energy - a.lobe.energy || a.index - b.index);
    const fates: LobeFate[] = lobes.map(() => ({ slot: 'truncated' }));
    let truncated = 0;
    order.forEach((e, rank) => {
        if (rank === 0) {
            fates[e.index] = { slot: 'own' };
            return;
        }
        const slot = takeSlots(counter, 1);
        if (slot < 0) truncated += e.lobe.energy;
        else fates[e.index] = { slot };
    });
    return { fates, truncated };
}

/**
 * A interface decide por sorteio? Só a de lobo contínuo: a microfaceta áspera (α acima do limiar da interface lisa) ou
 * a transmissão parcial do material (o peso da transmissão entre 0 e 1). A interface lisa nunca.
 */
export function usesRoulette(
    alpha: number,
    smoothAlpha: number,
    transmissionWeight: number,
): boolean {
    return alpha > smoothAlpha || (transmissionWeight > 0 && transmissionWeight < 1);
}
