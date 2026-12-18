import { Entity } from '../../../scene/contracts/Entity';
import type { Resource } from '../../../scene/contracts/Resource';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

/** A constante de Boltzmann no SI (J/K). */
export const BOLTZMANN = 1.380649e-23;

/** Valores de um `Thermostat`. */
export interface ThermostatValues {
    /** A temperatura alvo. */
    readonly temperature: number;
    /** O atrito (1/tempo): as velocidades perdem a memória em 1/atrito. Padrão 1. */
    readonly friction?: number;
    /**
     * A constante de Boltzmann nas unidades do domínio (a energia por unidade de temperatura): a do SI por padrão; 1
     * nas unidades reduzidas, em que a temperatura já é uma energia.
     */
    readonly boltzmann?: number;
}

/** Dado de um `Thermostat`. */
export interface ThermostatData {
    temperature: number;
    friction: number;
    boltzmann: number;
}

/**
 * O controle de temperatura das partículas que interagem aos pares (spec 047, T080): o termostato de Langevin dentro do
 * passo de Verlet (o esquema BAOAB de Leimkuhler e Matthews, 2013) — a cada passo as velocidades perdem uma fração pelo
 * atrito e ganham um sorteio gaussiano na medida que leva o sistema à temperatura alvo. Um por cena, inserido nela; sem
 * ele o passo conserva a energia.
 */
export class Thermostat extends Entity<ThermostatData> implements Resource {
    static readonly schema = new StructSchema('Thermostat', {});

    state: ResourceState = ResourceState.Uninitialized;

    constructor(values: ThermostatValues) {
        super();
        this.data = {
            temperature: values.temperature,
            friction: values.friction ?? 1,
            boltzmann: values.boltzmann ?? BOLTZMANN,
        };
        for (const [name, value] of Object.entries(this.rawData))
            if (!(Number.isFinite(value) && value >= 0))
                throw new RangeError(`Thermostat: ${name} ${value} deve ser ≥ 0.`);
    }

    /** A energia térmica alvo, k_B · T. */
    get energy(): number {
        return this.rawData.boltzmann * this.rawData.temperature;
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
