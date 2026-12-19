import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import {
    ParticleBody,
    type ParticleBodyData,
    type ParticleFields,
} from '../../physics/bodies/ParticleBody';
import { SOFT_ENERGY_ALGORITHM } from '../../physics/energy/schemas';
import { particleLifeData, particleLifeDescriptor } from '../ParticleLife';
import type { PairDomain } from './PairDomain';
import { PairParticleSchema } from './schemas';
import type { Species } from './Species';
import { BOLTZMANN } from './Thermostat';

/** Opções de um `PairBody`. */
export interface PairBodyOptions {
    /** O domínio (as espécies e a caixa). */
    readonly domain: PairDomain;
    /** A espécie de todas as partículas, ou a de cada uma. */
    readonly species: Species | readonly Species[];
    /** As posições (`x, y, z` por partícula), dentro da caixa do domínio. */
    readonly positions: ArrayLike<number>;
    /** As velocidades (`x, y, z` por partícula). Padrão: paradas. */
    readonly velocities?: ArrayLike<number>;
    /** A temperatura de cada partícula (a que a troca de calor entre pares muda). Padrão 0. */
    readonly temperatures?: ArrayLike<number>;
}

/** Dado de um `PairBody`. */
export interface PairBodyData extends ParticleBodyData {
    life: ParticleFields;
    range: ParticleFields;
    chunks: ParticleFields;
}

/**
 * Um corpo de partículas que interagem aos pares (spec 047, US5): átomos, moléculas, grãos carregados — cada partícula
 * de uma espécie do `PairDomain`, com a massa e a carga dela. O `PairFlow` as integra (Verlet de velocidade) pelas
 * `PairInteraction` da cena. Desenho: um material de partículas na mesma entidade (`PointSpriteMaterial`). O estado se
 * lê com `resources.read(corpo, 'body')`; a energia (cinética e dos pares), com um `EnergyMeter` na cena, por
 * `resources.read(corpo, 'energy')` — `kinetic` e `elastic`.
 */
export class PairBody extends ParticleBody<PairBodyData> {
    constructor(options: PairBodyOptions) {
        const count = options.positions.length / 3;
        if (!Number.isInteger(count))
            throw new RangeError('PairBody: positions pede x, y, z por partícula.');
        super('PairBody', PairParticleSchema, count);
        for (const [name, values, per] of [
            ['velocities', options.velocities, 3],
            ['temperatures', options.temperatures, 1],
        ] as const)
            if (values !== undefined && values.length !== count * per)
                throw new RangeError(
                    `PairBody: ${name} pede ${count * per} valores, recebeu ${values.length}.`,
                );
        const list = options.species;
        if (Array.isArray(list) && list.length !== count)
            throw new RangeError(
                `PairBody: species pede ${count} espécies, recebeu ${list.length}.`,
            );
        const pos = new Float32Array(4 * count);
        const vel = new Float32Array(4 * count);
        const aux = new Float32Array(4 * count);
        for (let i = 0; i < count; i++) {
            const species = (Array.isArray(list) ? list[i] : list) as Species;
            for (let k = 0; k < 3; k++) {
                pos[4 * i + k] = options.positions[3 * i + k]!;
                vel[4 * i + k] = options.velocities?.[3 * i + k] ?? 0;
            }
            pos[4 * i + 3] = options.domain.indexOf(species);
            vel[4 * i + 3] = species.mass;
            aux[4 * i] = options.temperatures?.[i] ?? 0;
            aux[4 * i + 2] = species.charge;
        }
        this.data = {
            ...this.bodyData({ pos, vel, aux }),
            ...this.energyRange(SOFT_ENERGY_ALGORITHM.PAIR),
            life: particleLifeData(count),
        };
    }

    /** As partículas, o registro do corpo, o sono, a vida e a série de energia. */
    override getDescriptors(): readonly GPUDescriptor[] {
        return [
            this.bodyDescriptor(),
            this.recordDescriptor(),
            ...this.sleepDescriptors(),
            particleLifeDescriptor(this.particleSchema, this.count),
            ...this.energyDescriptors(0),
        ];
    }

    /**
     * A temperatura do sistema pela energia cinética da série de energia do corpo (T081): T = 2·K / (3·N·k_B). Com
     * `boltzmann = 1` (unidades reduzidas) a temperatura sai em energia.
     */
    temperature(kinetic: number, boltzmann: number = BOLTZMANN): number {
        return (2 * kinetic) / (3 * this.count * boltzmann);
    }
}
