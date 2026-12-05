/**
 * Os orçamentos do transporte de luz (spec 042, R16): quanto trabalho cada caminho e cada ponto gasta. Vêm do perfil do
 * `Renderer` (`RENDER_PROFILES[perfil].transport`) e chegam aos kernels como constantes de preparação (os `override` de
 * mesmo papel no WGSL): mudar um deles prepara de novo os kernels que o leem, sem custo por quadro.
 */
export interface TransportBudget {
    /** Vagas por pixel na cadeia da refração e do reflexo (`REFRACTION_CHAIN_SLOTS`): inteiro em 5–8. */
    readonly pathSlots: number;
    /** Luzes até as quais um ponto soma todas; acima, escolhe uma (`RAY_EXACT_LIGHTS`): inteiro em 1–32. */
    readonly exactLights: number;
    /** Candidatas na escolha de uma luz entre muitas (`RAY_LIGHT_CANDIDATES`): inteiro em 1–32. */
    readonly lightCandidates: number;
    /** Pontos do espalhamento por trecho de um caminho da refração num meio (`REFRACTION_SCATTER_STEPS`): 1–16. */
    readonly scatterSteps: number;
    /** Pontos do espalhamento por raio da iluminação global num meio (`GI_SCATTER_SAMPLES`): 1–8. */
    readonly scatterSamples: number;
}

/** Os valores de antes da spec 042 passarem ao perfil (os do perfil alto). */
export const TRANSPORT_BUDGET: TransportBudget = Object.freeze({
    pathSlots: 8,
    exactLights: 8,
    lightCandidates: 8,
    scatterSteps: 4,
    scatterSamples: 1,
});

/** O intervalo aceito de cada orçamento (inteiros, extremos incluídos). */
export const TRANSPORT_RANGES: Readonly<Record<keyof TransportBudget, readonly [number, number]>> =
    Object.freeze({
        pathSlots: [5, 8],
        exactLights: [1, 32],
        lightCandidates: [1, 32],
        scatterSteps: [1, 16],
        scatterSamples: [1, 8],
    });

/**
 * Valida um orçamento.
 * @throws RangeError com o campo fora do intervalo.
 */
export function validateTransport(budget: TransportBudget): void {
    for (const k of Object.keys(TRANSPORT_RANGES) as (keyof TransportBudget)[]) {
        const [lo, hi] = TRANSPORT_RANGES[k];
        const v = budget[k];
        if (!Number.isInteger(v) || v < lo || v > hi)
            throw new RangeError(`transport.${k} ${v} fora de ${lo}–${hi}`);
    }
}
