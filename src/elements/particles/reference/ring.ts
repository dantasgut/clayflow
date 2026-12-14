// Referência do anel de um sistema de partículas (spec 047, T007), na mesma representação da GPU: a contagem de cada
// fonte por passo em ponto fixo (`emit_clock.wgsl`: a parte inteira da taxa por passo e a fração em 2⁻³², acumuladas
// desde a base), a cabeça do anel avançada pela contagem depois de cada fonte (`emit_advance_main`), o slot ocupado
// substituído e contado (`'oldest'`) ou a nova não nascida e contada (`'wait'`), e a vida em passos (a partícula nasce,
// envelhece no mesmo passo e morre quando a idade chega à duração; `emit_update.wgsl`).

/** Uma fonte: a taxa por passo em ponto fixo (`EmitterSourceRate`). */
export interface RingSource {
    /** A parte inteira da taxa por passo. */
    readonly whole: number;
    /** A fração da taxa por passo, em 2⁻³². */
    readonly fraction: number;
    /** A vida das partículas, em passos (a partícula vive `life` passos, contando o do nascimento). */
    readonly life: number;
}

/** O estado do anel e das vidas depois de `steps` passos. */
export interface RingState {
    readonly head: number;
    readonly emitted: number;
    readonly replaced: number;
    readonly unborn: number;
    readonly alive: number;
}

/** A taxa por passo em ponto fixo, como o `EmitterFlow` a escreve (a fração para cima, com a folga da precisão dupla). */
export function ringRate(ratePerStep: number): { whole: number; fraction: number } {
    const scaled = Math.ceil((ratePerStep - Math.floor(ratePerStep)) * 2 ** 32 - 1e-6);
    const carry = scaled >= 2 ** 32 ? 1 : 0;
    return {
        whole: Math.min(Math.floor(ratePerStep) + carry, 0xffff_ffff),
        fraction: carry === 1 ? 0 : Math.max(0, scaled),
    };
}

/** As partículas devidas nos `m` primeiros passos de uma fonte desde a base (sem acumulado na base). */
function total(s: RingSource, m: number): number {
    return m * s.whole + Number((BigInt(m) * BigInt(s.fraction)) >> 32n);
}

/**
 * O anel de `capacity` slots com a política `policy` e as fontes `sources` (na ordem dos passes de criação), depois de
 * `steps` passos.
 */
export function ringRun(
    capacity: number,
    policy: 'oldest' | 'wait',
    sources: readonly RingSource[],
    steps: number,
): RingState {
    const age = new Int32Array(capacity);
    const life = new Int32Array(capacity);
    const alive = new Uint8Array(capacity);
    let head = 0;
    let emitted = 0;
    let replaced = 0;
    let unborn = 0;
    for (let g = 0; g < steps; g++) {
        for (const s of sources) {
            const n =
                s.whole >= capacity ? capacity : Math.min(total(s, g + 1) - total(s, g), capacity);
            for (let k = 0; k < n; k++) {
                const slot = (head + k) % capacity;
                if (alive[slot] === 1) {
                    if (policy === 'wait') {
                        unborn++;
                        continue;
                    }
                    replaced++;
                }
                alive[slot] = 1;
                age[slot] = 0;
                life[slot] = s.life;
            }
            head = (head + n) % capacity;
            emitted += n;
        }
        // O passo: a viva envelhece um passo e morre ao chegar à duração.
        for (let i = 0; i < capacity; i++) {
            if (alive[i] === 0) continue;
            age[i]!++;
            if (age[i]! >= life[i]!) alive[i] = 0;
        }
    }
    let count = 0;
    for (let i = 0; i < capacity; i++) count += alive[i]!;
    return { head, emitted, replaced, unborn, alive: count };
}
