/**
 * Sample retornado por `EmitterShape.sample()` — posição + velocidade
 * iniciais para uma partícula recém-spawned.
 */
export interface SpawnSample {
    /** Posição inicial em world coords. */
    readonly position: readonly [number, number, number];
    /** Velocidade inicial em world units / segundo. */
    readonly velocity: readonly [number, number, number];
}

/**
 * Shape de emissão — define o volume de onde partículas spawnam e
 * a direção inicial. Implementações: SphereEmitterShape (esfera),
 * ConeEmitterShape (cone direcional), etc.
 */
export interface EmitterShape {
    /**
     * Sampleia um novo spawn point. `rng` é uma função pseudo-random
     * (default: Math.random). Retorna position + velocity para a partícula.
     */
    sample(rng: () => number): SpawnSample;
    /** A forma para a emissão na GPU (`ComputeParticleEmitter`, spec 009): tipo e vetores lidos por `emit_fn_ready`. */
    gpu(): EmitterShapeGpu;
}

/**
 * Forma pronta na GPU (spec 009; spec 047, T022–T025): 0 ponto, 1 esfera, 2 cone, 3 caixa, 4 evento, 5 subemissor,
 * 6 malha, 7 saída de fluido, 8 volume; `a`, `b`, `c`,
 * `s` como em
 * `emit_fn_ready.wgsl` (`c`, o terceiro vetor, só nas formas que o usam).
 */
export interface EmitterShapeGpu {
    readonly kind: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
    readonly a: readonly [number, number, number];
    readonly b: readonly [number, number, number];
    readonly c?: readonly [number, number, number];
    readonly s: readonly [number, number];
}
