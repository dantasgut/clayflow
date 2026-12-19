import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import {
    ParticleBody,
    type ParticleBodyData,
    type ParticleFields,
} from '../../physics/bodies/ParticleBody';
import { SOFT_ENERGY_ALGORITHM } from '../../physics/energy/schemas';
import { particleLifeData, particleLifeDescriptor } from '../ParticleLife';
import type { PairDomain } from './PairDomain';
import { PAIR_STEPS_PER_PERIOD } from './pairTable';
import {
    PAIR_BOND_RIGID,
    PAIR_EXCLUSION_LIMIT,
    PairAngleSchema,
    PairBondRangeSchema,
    PairBondSchema,
    PairExclusionSchema,
    PairParticleSchema,
    PairTorsionSchema,
} from './schemas';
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
    /** As ligações de distância de dentro do corpo (spec 047, T088). */
    readonly bonds?: PairBonds;
    /** As ligações de ângulo de dentro do corpo. */
    readonly angles?: PairAngles;
    /** As ligações de torção de dentro do corpo. */
    readonly torsions?: PairTorsions;
    /**
     * Até quantas ligações de distância duas partículas do corpo se excluem (não interagem pelo par; T091): 1, as
     * ligadas; 2, também as pontas de um ângulo; 3, também as de uma torção; 0, nenhuma. Padrão 2.
     */
    readonly exclusionReach?: number;
}

/** Um valor por ligação, ou o mesmo para todas. */
export type PerLink = number | ArrayLike<number>;

/** As ligações de distância de um corpo: os índices das partículas no corpo, aos pares. */
export interface PairBonds {
    readonly pairs: ArrayLike<number>;
    /** A distância de repouso. */
    readonly restLength: PerLink;
    /** A rigidez de ½·k·(d − d₀)². Sem uso nas rígidas. Padrão 0. */
    readonly stiffness?: PerLink;
    /** Rígidas: a distância é mantida como restrição. Padrão `false`. */
    readonly rigid?: boolean;
}

/** As ligações de ângulo de um corpo: os índices (ponta, vértice, ponta), de três em três. */
export interface PairAngles {
    readonly triples: ArrayLike<number>;
    /** O ângulo de repouso (rad). */
    readonly restAngle: PerLink;
    /** A rigidez de ½·k·(θ − θ₀)². */
    readonly stiffness: PerLink;
}

/** As ligações de torção de um corpo: os índices das quatro partículas em cadeia, de quatro em quatro. */
export interface PairTorsions {
    readonly quads: ArrayLike<number>;
    /** A fase φ₀ (rad). Padrão 0. */
    readonly phase?: PerLink;
    /** A rigidez k de k·(1 + cos(n·φ − φ₀)). */
    readonly stiffness: PerLink;
    /** A multiplicidade n. Padrão 1. */
    readonly multiplicity?: PerLink;
}

/** O valor da ligação `n` de `value` (um por ligação ou o mesmo para todas). */
const per = (value: PerLink | undefined, n: number, fallback: number): number =>
    value === undefined ? fallback : typeof value === 'number' ? value : (value[n] ?? fallback);

/** Os índices de `list` (de `width` em `width`), conferidos contra as `count` partículas do corpo. */
function indices(
    name: string,
    list: ArrayLike<number>,
    width: number,
    count: number,
): Uint32Array[] {
    if (list.length % width !== 0)
        throw new RangeError(`PairBody: ${name} pede ${width} índices por ligação.`);
    const columns = Array.from({ length: width }, () => new Uint32Array(list.length / width));
    for (let n = 0; n < list.length; n++) {
        const index = list[n]!;
        if (!(Number.isInteger(index) && index >= 0 && index < count))
            throw new RangeError(
                `PairBody: ${name} tem o índice ${index}, fora do corpo (${count}).`,
            );
        columns[n % width]![Math.floor(n / width)] = index;
    }
    return columns;
}

/** Dado de um `PairBody`. */
export interface PairBodyData extends ParticleBodyData {
    life: ParticleFields;
    range: ParticleFields;
    chunks: ParticleFields;
    bonds: ParticleFields;
    angles: ParticleFields;
    torsions: ParticleFields;
    exclusions: ParticleFields;
    bondRange: ParticleFields;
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
        const color = new Float32Array(4 * count);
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
            color.set([...species.color, 1], 4 * i);
        }
        // As ligações de dentro do corpo (T088): os índices locais, que a C2 troca pelos slots.
        const b = options.bonds;
        const [bi, bj] = indices('bonds.pairs', b?.pairs ?? [], 2, count) as [
            Uint32Array,
            Uint32Array,
        ];
        const bondCount = bi.length;
        const a = options.angles;
        const [ai, aj, ak] = indices('angles.triples', a?.triples ?? [], 3, count);
        const angleCount = ai!.length;
        const t = options.torsions;
        const [ti, tj, tk, tl] = indices('torsions.quads', t?.quads ?? [], 4, count);
        const torsionCount = ti!.length;
        const fill = (n: number, value: (k: number) => number): Float32Array =>
            Float32Array.from({ length: n }, (_, k) => value(k));
        const bonds = {
            i: bi,
            j: bj,
            rest: fill(bondCount, (k) => per(b?.restLength, k, 1)),
            stiffness: fill(bondCount, (k) => per(b?.stiffness, k, 0)),
            flags: new Uint32Array(bondCount).fill(b?.rigid === true ? PAIR_BOND_RIGID.value : 0),
        };
        // As exclusões (T091): por partícula, as outras a até `exclusionReach` ligações de distância dela.
        const reach = options.exclusionReach ?? 2;
        if (!(Number.isInteger(reach) && reach >= 0))
            throw new RangeError(`PairBody: exclusionReach ${reach} deve ser um inteiro ≥ 0.`);
        const linked: number[][] = Array.from({ length: count }, () => []);
        for (let k = 0; k < bondCount; k++) {
            linked[bi[k]!]!.push(bj[k]!);
            linked[bj[k]!]!.push(bi[k]!);
        }
        const first = new Uint32Array(count);
        const counts = new Uint32Array(count);
        const others: number[] = [];
        for (let start = 0; start < count && reach > 0 && bondCount > 0; start++) {
            const seen = new Set<number>([start]);
            let front = [start];
            for (let step = 0; step < reach; step++) {
                const next: number[] = [];
                for (const i of front)
                    for (const j of linked[i]!)
                        if (!seen.has(j)) {
                            seen.add(j);
                            next.push(j);
                        }
                front = next;
            }
            seen.delete(start);
            if (seen.size > PAIR_EXCLUSION_LIMIT.value)
                throw new RangeError(
                    `PairBody: a partícula ${start} tem ${seen.size} exclusões (o limite é ${PAIR_EXCLUSION_LIMIT.value}).`,
                );
            first[start] = others.length;
            counts[start] = seen.size;
            others.push(...[...seen].sort((x, y) => x - y));
        }
        this.counts = {
            bonds: bondCount,
            angles: angleCount,
            torsions: torsionCount,
            exclusions: others.length,
        };
        this.data = {
            ...this.bodyData({ pos, vel, aux, color, excl_first: first, excl_count: counts }),
            ...this.energyRange(SOFT_ENERGY_ALGORITHM.PAIR),
            life: particleLifeData(count),
            bonds,
            angles: {
                i: ai!,
                j: aj!,
                k: ak!,
                rest: fill(angleCount, (k) => per(a?.restAngle, k, Math.PI)),
                stiffness: fill(angleCount, (k) => per(a?.stiffness, k, 0)),
            },
            torsions: {
                i: ti!,
                j: tj!,
                k: tk!,
                l: tl!,
                phase: fill(torsionCount, (k) => per(t?.phase, k, 0)),
                stiffness: fill(torsionCount, (k) => per(t?.stiffness, k, 0)),
                multiplicity: fill(torsionCount, (k) => per(t?.multiplicity, k, 1)),
            },
            exclusions: { other: Uint32Array.from(others) },
            // A faixa das ligações rígidas (T090): o começo (resolvido pela C2) e quantas; as cores, da GPU.
            bondRange: { first: [0], count: [bondCount], colors: [0] },
        };
        this.rigid = b?.rigid === true ? bondCount : 0;
        // O passo estável das ligações (T082): o período da vibração mais rápida sobre 40, pelas massas e rigidezes.
        let fastest = Infinity;
        const mass = (i: number): number => vel[4 * i + 3]!;
        const reduced = (i: number, j: number): number => (mass(i) * mass(j)) / (mass(i) + mass(j));
        for (let k = 0; k < bondCount; k++)
            if (bonds.stiffness[k]! > 0 && bonds.flags[k] === 0)
                fastest = Math.min(
                    fastest,
                    2 * Math.PI * Math.sqrt(reduced(bi[k]!, bj[k]!) / bonds.stiffness[k]!),
                );
        // O ângulo: a ponta mais leve gira em torno do vértice com o braço da ligação (o de repouso da mais curta do
        // corpo, na falta da própria).
        const arm = bondCount > 0 ? Math.min(...bonds.rest) : 1;
        for (let k = 0; k < angleCount; k++) {
            const stiffness = per(a?.stiffness, k, 0);
            if (stiffness > 0)
                fastest = Math.min(
                    fastest,
                    2 * Math.PI * Math.sqrt((reduced(ai![k]!, ak![k]!) * arm * arm) / stiffness),
                );
        }
        this.stableStep = fastest / PAIR_STEPS_PER_PERIOD;
        options.domain.limitStep(this.stableStep);
    }

    /** As ligações de dentro do corpo e as exclusões derivadas delas, por tipo. */
    readonly counts: {
        readonly bonds: number;
        readonly angles: number;
        readonly torsions: number;
        readonly exclusions: number;
    };

    /** As ligações rígidas do corpo (cada uma tira um grau de liberdade). */
    readonly rigid: number;

    /** O passo estável das ligações do corpo (`Infinity` sem ligação que vibra). */
    readonly stableStep: number;

    /** As partículas (com as exclusões de cada uma resolvidas pela C2). */
    protected override bodyDescriptor(): GPUDescriptor {
        const base = super.bodyDescriptor();
        return this.counts.exclusions === 0
            ? base
            : { ...base, slotRefs: { ...base.slotRefs, excl_first: 'self:exclusions' } };
    }

    /** As partículas, o registro do corpo, o sono, a vida, a série de energia, as ligações e as exclusões. */
    override getDescriptors(): readonly GPUDescriptor[] {
        const link = (
            id: string,
            schema: StructSchema,
            count: number,
            refs: readonly string[],
            role: 'storage-ro' | 'storage-rw' = 'storage-ro',
        ): GPUDescriptor[] =>
            count === 0
                ? []
                : [
                      {
                          id,
                          role,
                          schema,
                          storage: 'pool',
                          upload: 'initial',
                          count,
                          slotRefs: Object.fromEntries(refs.map((r) => [r, 'self:body'])),
                      },
                  ];
        return [
            this.bodyDescriptor(),
            this.recordDescriptor(),
            ...this.sleepDescriptors(),
            particleLifeDescriptor(this.particleSchema, this.count),
            ...this.energyDescriptors(0),
            ...link('bonds', PairBondSchema, this.counts.bonds, ['i', 'j'], 'storage-rw'),
            ...link('angles', PairAngleSchema, this.counts.angles, ['i', 'j', 'k']),
            ...link('torsions', PairTorsionSchema, this.counts.torsions, ['i', 'j', 'k', 'l']),
            ...link('exclusions', PairExclusionSchema, this.counts.exclusions, ['other']),
            ...(this.rigid > 0
                ? [
                      {
                          id: 'bondRange',
                          role: 'storage-rw',
                          schema: PairBondRangeSchema,
                          storage: 'pool',
                          upload: 'initial',
                          count: 1,
                          slotRefs: { first: 'self:bonds' },
                      } satisfies GPUDescriptor,
                  ]
                : []),
        ];
    }

    /** A cor da espécie de cada partícula, no registro dela. */
    override get colorField(): string | undefined {
        return 'color';
    }

    /**
     * A temperatura do sistema pela energia cinética da série de energia do corpo (T081): T = 2·K / (g·k_B), com g os
     * graus de liberdade — três por partícula menos um por ligação rígida. Com `boltzmann = 1` (unidades reduzidas) a
     * temperatura sai em energia.
     */
    temperature(kinetic: number, boltzmann: number = BOLTZMANN): number {
        return (2 * kinetic) / ((3 * this.count - this.rigid) * boltzmann);
    }
}
