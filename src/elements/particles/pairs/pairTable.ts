import { PAIR_KIND, PAIR_SPECIES_LIMIT, PairEntrySchema } from './schemas';
import type { Species } from './Species';

/** A constante de Coulomb no SI (N·m²/C²). */
export const COULOMB = 8.9875517923e9;

/** Uma interação entre duas espécies, como a tabela a recebe. */
export type PairTerm = {
    readonly a: Species;
    readonly b: Species;
    readonly cutoff: number;
} & (
    | { readonly kind: 'lennardJones'; readonly epsilon: number; readonly sigma: number }
    | { readonly kind: 'coulomb'; readonly constant: number }
    | { readonly kind: 'heat'; readonly conductance: number }
    | { readonly kind: 'custom'; readonly key: number }
);

/** Palavras de uma linha da tabela. */
const WORDS = PairEntrySchema.stride / 4;

/** A chave do par de espécies de índices `i` e `j` (a mesma nas duas ordens). */
export function pairKey(i: number, j: number): number {
    return Math.min(i, j) * PAIR_SPECIES_LIMIT.value + Math.max(i, j) + 1;
}

/**
 * A tabela de pares de um domínio (spec 047, T076): uma linha (`PairEntry`) por par ordenado de espécies — as duas
 * ordens de um par com a mesma linha —, com os tipos presentes e os parâmetros de cada um. Devolve as palavras e o
 * maior corte. Interações do mesmo tipo no mesmo par: vale a última.
 */
export function pairTable(
    species: readonly Species[],
    terms: readonly PairTerm[],
): { words: Uint32Array; cutoff: number } {
    const side = PAIR_SPECIES_LIMIT.value;
    const words = new Uint32Array(side * side * WORDS);
    const floats = new Float32Array(words.buffer);
    let cutoff = 0;
    for (const term of terms) {
        const i = species.indexOf(term.a);
        const j = species.indexOf(term.b);
        if (i < 0 || j < 0) continue;
        cutoff = Math.max(cutoff, term.cutoff);
        const cut2 = term.cutoff * term.cutoff;
        for (const row of new Set([i * side + j, j * side + i])) {
            const at = row * WORDS;
            if (term.kind === 'lennardJones') {
                const s6 = (term.sigma / term.cutoff) ** 6;
                floats.set([term.epsilon, term.sigma, cut2, 4 * term.epsilon * s6 * (s6 - 1)], at);
                words[at + 12]! |= PAIR_KIND.lennardJones;
            } else if (term.kind === 'coulomb') {
                floats.set([term.constant, cut2, 1 / term.cutoff], at + 4);
                words[at + 12]! |= PAIR_KIND.coulomb;
            } else if (term.kind === 'heat') {
                floats[at + 7] = term.conductance;
                floats[at + 8] = cut2;
                words[at + 12]! |= PAIR_KIND.heat;
            } else {
                floats[at + 9] = cut2;
                words[at + 13] = term.key;
                words[at + 12]! |= PAIR_KIND.custom;
            }
            floats[at + 10] = Math.max(floats[at + 10]!, cut2);
        }
    }
    return { words, cutoff };
}

/** Passos por período da oscilação mais rápida de um par abaixo dos quais a integração deixa de conservar a energia. */
export const PAIR_STEPS_PER_PERIOD = 40;

/**
 * O passo estável das interações prontas (spec 047, T082): o período da oscilação mais rápida de um par — 2π·√(μ/k),
 * com μ a massa reduzida e k a rigidez do par — dividido por `PAIR_STEPS_PER_PERIOD`. A rigidez: no Lennard-Jones, a
 * curvatura no mínimo do poço, 72·ε/(2^⅓·σ²); na força elétrica, 2·k·|q_a·q_b|/d³ na distância de maior aproximação (a
 * soma dos raios das espécies). As funções do autor e a troca de calor não entram. `Infinity` sem interação rígida.
 */
export function pairStableStep(terms: readonly PairTerm[]): number {
    let stable = Infinity;
    for (const term of terms) {
        let stiffness = 0;
        if (term.kind === 'lennardJones')
            stiffness = (72 * term.epsilon) / (Math.cbrt(2) * term.sigma * term.sigma);
        else if (term.kind === 'coulomb')
            stiffness =
                (2 * term.constant * Math.abs(term.a.charge * term.b.charge))
                / (term.a.radius + term.b.radius) ** 3;
        if (!(stiffness > 0)) continue;
        const reduced = (term.a.mass * term.b.mass) / (term.a.mass + term.b.mass);
        const period = 2 * Math.PI * Math.sqrt(reduced / stiffness);
        stable = Math.min(stable, period / PAIR_STEPS_PER_PERIOD);
    }
    return stable;
}
