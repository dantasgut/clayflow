import type { EmitterShape, EmitterShapeGpu, SpawnSample } from './EmitterShape';
import type { ParticleSystem } from '../ParticleSystem';

/** Opções de uma `EventEmitterShape`. */
export interface EventEmitterShapeOptions {
    /** As partículas que nascem em cada evento (padrão 4). */
    readonly perEvent?: number;
    /** A fração da velocidade da partícula que tocou (depois do contato) que as novas herdam (padrão 0,5). */
    readonly inherit?: number;
    /** A velocidade do espalhamento, numa direção sorteada (m/s; padrão 1). */
    readonly spread?: number;
}

/**
 * A forma de evento (spec 047, T025): a fonte faz nascer partículas onde as do sistema `from` tocaram um collider no
 * passo anterior (o sistema precisa de `events`) — `perEvent` em cada ponto de impacto, com a fração `inherit` da
 * velocidade da que tocou mais o espalhamento `spread` numa direção sorteada. Uma `EmitFunction` na fonte soma a posição
 * e a velocidade que ela der. A posição é a do impacto (no mundo), não a do `Transform` da fonte.
 */
export class EventEmitterShape implements EmitterShape {
    readonly perEvent: number;
    readonly inherit: number;
    readonly spread: number;

    constructor(
        readonly from: ParticleSystem,
        options: EventEmitterShapeOptions = {},
    ) {
        if (from.eventCapacity === 0)
            throw new RangeError('EventEmitterShape: o sistema de origem precisa de events.');
        this.perEvent = options.perEvent ?? 4;
        if (!Number.isInteger(this.perEvent) || this.perEvent < 1)
            throw new RangeError(`EventEmitterShape: perEvent ${this.perEvent} inválido.`);
        this.inherit = options.inherit ?? 0.5;
        this.spread = options.spread ?? 1;
    }

    /** Na CPU não há evento: o ponto na origem, parado. */
    sample(): SpawnSample {
        return { position: [0, 0, 0], velocity: [0, 0, 0] };
    }

    /** Na GPU: o espalhamento numa direção sorteada (`s.x`); o ponto e a velocidade herdada vêm do evento. */
    gpu(): EmitterShapeGpu {
        return { kind: 4, a: [0, 0, 0], b: [0, 0, 0], s: [this.spread, 0] };
    }
}
