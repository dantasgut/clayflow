import type { EmitterShape, EmitterShapeGpu, SpawnSample } from './EmitterShape';

/**
 * Caixa de emissão (spec 047, T022): a partícula nasce num ponto sorteado por igual dentro da caixa de centro `center` e
 * meia-extensão `half` (no espaço do objeto da fonte), com a velocidade `velocity`.
 */
export class BoxEmitterShape implements EmitterShape {
    constructor(
        private readonly center: readonly [number, number, number] = [0, 0, 0],
        private readonly half: readonly [number, number, number] = [0.5, 0.5, 0.5],
        private readonly velocity: readonly [number, number, number] = [0, 0, 0],
    ) {
        if (!half.every((h) => h >= 0 && Number.isFinite(h)))
            throw new RangeError('BoxEmitterShape: a meia-extensão precisa ser ≥ 0 e finita.');
    }

    sample(rng: () => number = Math.random): SpawnSample {
        const c = this.center;
        const h = this.half;
        return {
            position: [
                c[0] + (2 * rng() - 1) * h[0],
                c[1] + (2 * rng() - 1) * h[1],
                c[2] + (2 * rng() - 1) * h[2],
            ],
            velocity: this.velocity,
        };
    }

    /** Caixa na GPU: `a` o centro, `b` a meia-extensão, `c` a velocidade. */
    gpu(): EmitterShapeGpu {
        return { kind: 3, a: this.center, b: this.half, c: this.velocity, s: [0, 0] };
    }
}
