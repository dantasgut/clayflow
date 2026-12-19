// O relógio de uma fonte de partículas (spec 009, 042; spec 047, T026): a base escrita por evento — onde a fonte estava
// num passo global — levada adiante em inteiros, com a mesma conta do kernel (`emit_clock.wgsl`). Comum aos estágios que
// fazem nascer pelas fontes (o das partículas de efeito e o da torneira).

/**
 * A base de uma fonte (escrita por evento; `emit_clock.wgsl`): onde ela estava no passo global `step` — o total emitido
 * e a fração acumulada da taxa (em 2⁻³²) — e a taxa por passo em ponto fixo com que segue dali.
 */
export interface SourceBase {
    readonly step: number;
    readonly emitted: number;
    readonly acc: number;
    readonly whole: number;
    readonly fraction: number;
    readonly capacity: number;
}

/**
 * A base de uma fonte no passo global `step`: a anterior levada até ele com a taxa que valia (a mesma conta do
 * kernel, `emit_clock.wgsl`, em inteiros), com a taxa por passo nova em ponto fixo.
 */
export function sourceRebase(
    previous: SourceBase | undefined,
    step: number,
    ratePerStep: number,
    capacity: number,
    burst: { readonly count: number; readonly step: number } | undefined,
): SourceBase {
    // A fração para cima (com a folga do erro da precisão dupla): uma taxa por passo racional (200 / 60) soma o
    // inteiro exato no passo certo, e o total emitido é o da taxa vezes o tempo.
    const scaled = Math.ceil((ratePerStep - Math.floor(ratePerStep)) * 2 ** 32 - 1e-6);
    const carry = scaled >= 2 ** 32 ? 1 : 0;
    const whole = Math.min(Math.floor(ratePerStep) + carry, 0xffff_ffff);
    const fraction = carry === 1 ? 0 : Math.max(0, scaled);
    if (previous === undefined) return { step, emitted: 0, acc: 0, whole, fraction, capacity };
    const m = BigInt((step - previous.step) >>> 0);
    const acc = m * BigInt(previous.fraction) + BigInt(previous.acc);
    const saturated = previous.whole >= previous.capacity;
    // A rajada que a base passou (spec 047, T026): o índice global das seguintes continua depois dela.
    const crossed =
        burst !== undefined && previous.step <= burst.step && burst.step < step ? burst.count : 0;
    const total =
        (saturated ? m * BigInt(previous.capacity) : m * BigInt(previous.whole) + (acc >> 32n))
        + BigInt(crossed);
    return {
        step,
        emitted: Number((BigInt(previous.emitted) + total) & 0xffff_ffffn),
        acc: saturated ? previous.acc : Number(acc & 0xffff_ffffn),
        whole,
        fraction,
        capacity,
    };
}

/** O passo global da rajada no instante `at` (s): o passo da física em que o tempo simulado chega a ele (o fim do passo). */
export function sourceBurstStep(at: number, stepDt: number): number {
    return Math.max(0, Math.ceil(at / stepDt - 1e-9) - 1);
}

/**
 * O passo global em que a rajada nasce (C37): o dela, ou — se ele passou antes de a fonte rodar (o registro dela no pool
 * e o programa de nascer compilado) — o primeiro passo em que a fonte roda (`firstRun`; `undefined`: ainda não rodou).
 */
export function sourceBurstRunStep(step: number, firstRun: number | undefined): number {
    return firstRun === undefined ? step : Math.max(step, firstRun);
}
