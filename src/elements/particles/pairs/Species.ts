/** Valores de uma `Species`. */
export interface SpeciesValues {
    /** A massa de uma partícula da espécie. */
    readonly mass: number;
    /** A carga (para a força elétrica). Padrão 0. */
    readonly charge?: number;
    /** O raio (a distância de maior aproximação: entra no passo estável da força elétrica). Padrão 0,5. */
    readonly radius?: number;
}

/**
 * Uma espécie de partícula (spec 047, US5): a massa, a carga e o raio. As espécies de um domínio são as da lista dele
 * (`PairDomain.species`); as interações (`PairInteraction`) valem por par de espécies, e cada partícula de um
 * `PairBody` é de uma.
 */
export class Species {
    readonly mass: number;
    readonly charge: number;
    readonly radius: number;

    constructor(values: SpeciesValues) {
        this.mass = values.mass;
        this.charge = values.charge ?? 0;
        this.radius = values.radius ?? 0.5;
        if (!(Number.isFinite(this.mass) && this.mass > 0))
            throw new RangeError(`Species: mass ${this.mass} deve ser > 0.`);
        if (!Number.isFinite(this.charge)) throw new RangeError('Species: charge deve ser finita.');
        if (!(Number.isFinite(this.radius) && this.radius > 0))
            throw new RangeError(`Species: radius ${this.radius} deve ser > 0.`);
    }
}
