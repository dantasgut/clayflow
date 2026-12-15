import type { EmitterShape, EmitterShapeGpu, SpawnSample } from './EmitterShape';
import type { FluidBody } from '../../physics/bodies/FluidBody';

/** Opções de uma `FluidExitEmitterShape`. */
export interface FluidExitEmitterShapeOptions {
    /** As partículas que nascem em cada gota que sai (1 a 8; padrão 4). */
    readonly perExit?: number;
    /** A fração da velocidade de saída da gota que elas herdam (padrão 1). */
    readonly inherit?: number;
    /** A velocidade do espalhamento, numa direção sorteada (m/s; padrão 0,5). */
    readonly spread?: number;
}

/**
 * A saída de um fluido (spec 047, C33): a fonte faz nascer partículas onde as gotas do fluido `fluid` saíram do
 * domínio aberto (o registro que o passe de retirada do solver grava antes de estacionar a gota), no passo da saída —
 * `perExit` por gota, com a fração `inherit` da velocidade de saída mais o espalhamento `spread`. A gota que sai do
 * tanque vira borrifo.
 */
export class FluidExitEmitterShape implements EmitterShape {
    readonly perExit: number;
    readonly inherit: number;
    readonly spread: number;

    constructor(
        readonly fluid: FluidBody,
        options: FluidExitEmitterShapeOptions = {},
    ) {
        this.perExit = options.perExit ?? 4;
        if (!Number.isInteger(this.perExit) || this.perExit < 1 || this.perExit > 8)
            throw new RangeError(`FluidExitEmitterShape: perExit ${this.perExit} fora de 1 a 8.`);
        this.inherit = options.inherit ?? 1;
        this.spread = options.spread ?? 0.5;
    }

    /** Na CPU não há saída: o ponto na origem, parado. */
    sample(): SpawnSample {
        return { position: [0, 0, 0], velocity: [0, 0, 0] };
    }

    /** Na GPU: `s.x` o espalhamento; o ponto e a velocidade vêm da saída gravada. */
    gpu(): EmitterShapeGpu {
        return { kind: 7, a: [0, 0, 0], b: [0, 0, 0], s: [this.spread, 0] };
    }
}
