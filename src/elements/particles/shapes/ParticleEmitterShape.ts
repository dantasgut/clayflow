import type { EmitterShape, EmitterShapeGpu, SpawnSample } from './EmitterShape';
import type { ParticleSystem } from '../ParticleSystem';
import type { FluidBody } from '../../physics/bodies/FluidBody';

/** Opções de uma `ParticleEmitterShape`. */
export interface ParticleEmitterShapeOptions {
    /** As partículas por segundo que cada partícula viva da origem faz nascer (padrão 10). */
    readonly rate?: number;
    /** A fração da velocidade da partícula de origem que as novas herdam (padrão 0). */
    readonly inherit?: number;
    /** A velocidade do espalhamento, numa direção sorteada (m/s; padrão 0). */
    readonly spread?: number;
}

/**
 * O subemissor (spec 047, T024; C33): cada partícula viva do sistema `from` — ou do fluido `from` — faz nascer `rate` partículas por segundo no
 * sistema alvo da fonte, a partir da posição dela, com a fração `inherit` da velocidade dela mais o espalhamento
 * `spread` numa direção sorteada — o rastro, a fagulha que solta faíscas. A contagem de cada partícula sai do relógio da
 * cena (a fase dela sorteada pela semente): a mesma em qualquer taxa de quadros. As novas tomam o lugar no anel do alvo
 * pela política dele. A posição é a da partícula de origem, não a do `Transform` da fonte.
 */
export class ParticleEmitterShape implements EmitterShape {
    readonly rate: number;
    readonly inherit: number;
    readonly spread: number;

    constructor(
        readonly from: ParticleSystem | FluidBody,
        options: ParticleEmitterShapeOptions = {},
    ) {
        this.rate = options.rate ?? 10;
        if (!(this.rate >= 0) || !Number.isFinite(this.rate))
            throw new RangeError(`ParticleEmitterShape: rate ${this.rate} inválido.`);
        this.inherit = options.inherit ?? 0;
        this.spread = options.spread ?? 0;
    }

    /** Na CPU não há partícula de origem: o ponto na origem, parado. */
    sample(): SpawnSample {
        return { position: [0, 0, 0], velocity: [0, 0, 0] };
    }

    /** Na GPU: `s.x` a taxa por partícula (por segundo; o estágio a passa a por passo), `s.y` o espalhamento. */
    gpu(): EmitterShapeGpu {
        return { kind: 5, a: [this.inherit, 0, 0], b: [0, 0, 0], s: [this.rate, this.spread] };
    }
}
