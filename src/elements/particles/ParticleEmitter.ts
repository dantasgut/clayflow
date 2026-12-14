import type { EmitterShape } from './shapes/EmitterShape';
import { ParticleSource, type ParticleSourceData } from './ParticleSource';
import { ParticleSystem } from './ParticleSystem';

/**
 * Opções comuns a todos os particle emitters: uma fonte com o sistema dela (spec 047, T006).
 */
export interface ParticleEmitterOptions {
    /** Capacidade de partículas: a do sistema implícito. Default: 1024. */
    readonly maxParticles?: number;
    /** Partículas emitidas por segundo. Default: 100. */
    readonly rate?: number;
    /** Lifetime de cada partícula em segundos antes de morrer. Default: 2.0. */
    readonly lifetime?: number;
    /** Shape de emissão (sphere, cone, box, point). Default: ponto na origem. */
    readonly shape?: EmitterShape;
    /** Semente do sorteio da emissão na GPU (padrão 1). */
    readonly seed?: number;
}

/** Dado de um `ParticleEmitter`. */
export interface ParticleEmitterData extends ParticleSourceData {
    /** Capacidade de partículas (a do sistema; fixa na criação). */
    maxParticles: number;
}

/**
 * ParticleEmitter é o nome aceito de uma `ParticleSource` com o sistema implícito (spec 047, T006): o emissor cria o
 * `ParticleSystem` dele (`system`, capacidade `maxParticles`, o anel que substitui a mais velha) na mesma entidade, e
 * faz nascer nele. O desenho é o do sistema: o material de pontos da entidade.
 */
export class ParticleEmitter extends ParticleSource<ParticleEmitterData> {
    /** O sistema implícito do emissor. */
    readonly system: ParticleSystem;

    constructor(options: ParticleEmitterOptions = {}) {
        const system = new ParticleSystem({ capacity: options.maxParticles ?? 1024 });
        super({ ...options, target: system });
        this.system = system;
        this.data = { ...this.data, maxParticles: system.count };
        this.add(system);
    }
}
