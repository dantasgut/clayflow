import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { PointCloudGeometry } from '../geometry/PointCloudGeometry';
import { DiffuseMaterial, type DiffuseMaterialOptions } from '../material/DiffuseMaterial';
import type { FluidBody } from '../physics/bodies/FluidBody';
import { ShallowWater } from '../water/ShallowWater';
import { Transform } from '../scene/Transform';
import { DiffuseParticleSchema } from './DiffuseSchemas';
import { ParticleSystem } from './ParticleSystem';

/** Faixa [mínimo, máximo] de um potencial de geração (Φ normaliza para [0, 1] entre eles). */
export type PotentialRange = readonly [number, number];

/**
 * A geração das secundárias a partir da água ampla (um `ShallowWater` com `dispersion` como origem; spec 050, T078).
 */
export interface BreakingFoamOptions {
    /**
     * Partículas por joule que a frente quebrada dissipa. Padrão 0,05 (uma frente de 1 m de degrau sobre 0,5 m de água
     * dissipa uns 9 kW por metro de crista: 450 partículas por segundo por metro).
     */
    readonly rate?: number;
    /** A fração das partículas que nasce como borrifo, lançada da crista. Padrão 0,08. */
    readonly spray?: number;
    /** A vida de uma partícula (s): [onde a quebra é fraca, onde é forte]. Padrão [1,4, 4,8]. */
    readonly life?: readonly [number, number];
    /** A velocidade com que as bolhas sobem (m/s). Padrão 0,25. */
    readonly rise?: number;
    /** A potência dissipada numa célula (W) a partir da qual a vida é a maior. Padrão 600. */
    readonly fullPower?: number;
}

/** Opções das partículas secundárias de um fluido. */
export interface DiffuseParticlesOptions {
    /**
     * De onde nascem: um corpo de fluido de partículas (SPH, PBF ou MPM fluido) — ou a água ampla, um `ShallowWater`
     * com a dispersão e a quebra (`dispersion`): ali nascem onde a frente quebrada dissipa energia, como bolhas
     * debaixo da superfície que sobem e viram espuma levada pela água, e como borrifo da crista (`breaking`). Com a
     * água ampla valem `maxParticles`, `airDrag`, `breaking` e `appearance`; os potenciais e os limiares de vizinhança
     * são os do fluido de partículas.
     */
    readonly source: FluidBody | ShallowWater;
    /** A geração a partir da água ampla (só com um `ShallowWater` em `source`). */
    readonly breaking?: BreakingFoamOptions;
    /** Capacidade do anel (partículas vivas no máximo). Default 65 536. */
    readonly maxParticles?: number;
    /** Ar aprisionado: Σ |v_ij| (1 − v̂_ij·x̂_ij) W, em m/s. Default [5, 20]. */
    readonly trappedAir?: PotentialRange;
    /** Crista de onda: Σ (1 − n̂_i·n̂_j) W. Default [2, 8]. */
    readonly waveCrest?: PotentialRange;
    /** Energia cinética por massa ½ v², em J/kg. Default [2, 20]. */
    readonly kinetic?: PotentialRange;
    /** Partículas geradas por segundo por partícula de fluido com ar aprisionado pleno. Default 20. */
    readonly trappedAirRate?: number;
    /** Partículas geradas por segundo por partícula de fluido em crista plena. Default 20. */
    readonly waveCrestRate?: number;
    /** Vida da espuma (s; spray e bolha envelhecem `sprayAging` vezes mais devagar). Default 1,5. */
    readonly lifetime?: number;
    /** Envelhecimento relativo do spray e das bolhas (0: não envelhecem). Default 0,25. */
    readonly sprayAging?: number;
    /** Arrasto do ar sobre o spray (1/s). Default 0,4. */
    readonly airDrag?: number;
    /** Empuxo das bolhas em múltiplos de g (para cima). Default 0,8. */
    readonly buoyancy?: number;
    /** Arrasto das bolhas para a velocidade do fluido (fração por passo). Default 0,5. */
    readonly bubbleDrag?: number;
    /** Vizinhos do fluido abaixo dos quais é spray. Default 6. */
    readonly sprayNeighbors?: number;
    /** Vizinhos do fluido acima dos quais é bolha. Default 20. */
    readonly bubbleNeighbors?: number;
    /**
     * Aparência (cores, raios da mancha e espessura óptica por tipo). Os raios são da ordem do espaçamento das
     * partículas do fluido de origem; com a água ampla, o padrão é meia célula dela (a espuma).
     */
    readonly appearance?: DiffuseMaterialOptions;
}

/** Dado das partículas secundárias (os parâmetros de geração e de dinâmica). */
export interface DiffuseParticlesData {
    /** Capacidade do anel. */
    maxParticles: number;
    /** Faixas dos potenciais: ar aprisionado, crista, energia cinética. */
    trappedAir: number[];
    waveCrest: number[];
    kinetic: number[];
    /** Ganhos de geração (1/s). */
    trappedAirRate: number;
    waveCrestRate: number;
    /** Dinâmica. */
    lifetime: number;
    sprayAging: number;
    airDrag: number;
    buoyancy: number;
    bubbleDrag: number;
    /** Limiares de vizinhança da classificação. */
    sprayNeighbors: number;
    bubbleNeighbors: number;
    /** A geração a partir da água ampla: a taxa por joule, a fração de borrifo, as vidas, a subida e a potência cheia. */
    breaking: { rate: number; spray: number; life: number[]; rise: number; fullPower: number };
}

function range(name: string, r: PotentialRange): number[] {
    if (!(r[0] >= 0 && r[1] > r[0]))
        throw new RangeError(`DiffuseParticles: faixa ${name} [${r[0]}, ${r[1]}] inválida.`);
    return [r[0], r[1]];
}

function nonNegative(name: string, v: number): number {
    if (!(v >= 0) || !Number.isFinite(v))
        throw new RangeError(`DiffuseParticles: ${name} deve ser ≥ 0 (recebeu ${v}).`);
    return v;
}

/**
 * Partículas secundárias de um fluido de partículas (spec 010; Ihmsen et al. 2012, "Unified Spray, Foam and Bubbles
 * for Particle-Based Fluids"): onde o fluido aprisiona ar, forma cristas e tem energia, nascem partículas leves que a
 * vizinhança do fluido classifica — **spray** (fora da água: balística com arrasto do ar; o que bate num sólido se
 * desfaz), **espuma** (na superfície: levada pelo fluido, se dissolve) e **bolhas** (dentro: empuxo e arrasto para o
 * fluido). O detalhe do respingo menor que o espaçamento das partículas do fluido. Tudo na GPU (`DiffuseFlow`),
 * determinístico; desenhadas pela nuvem de pontos e pelo `DiffuseMaterial` que a entidade já traz. Geradas só do corpo
 * de origem; o spray e as bolhas sentem os campos de força da cena.
 *
 *     app.world.insert(new DiffuseParticles({ source: agua }));
 *
 * Com a água ampla como origem (um `ShallowWater` com `dispersion`; spec 050, T078) nascem da quebra das ondas — da
 * energia que a frente quebrada dissipa —, e a superfície das águas rasas faz o papel da vizinhança: abaixo dela,
 * bolha que sobe; nela, espuma levada pela água; acima, borrifo.
 */
export class DiffuseParticles extends Entity<DiffuseParticlesData> implements Resource {
    state: ResourceState = ResourceState.Uninitialized;
    /** A origem: o corpo de fluido de partículas, ou a água ampla. */
    readonly source: FluidBody | ShallowWater;
    /**
     * O sistema das secundárias (spec 047, T009): um corpo de partículas em pool (`DiffuseParticle`), com a vida e o anel
     * dele; leia com `resources.read(secundarias.system, 'body')` e `'life'`.
     */
    readonly system: ParticleSystem;

    constructor(options: DiffuseParticlesOptions) {
        super();
        const max = options.maxParticles ?? 65_536;
        if (!Number.isInteger(max) || max < 1 || max > 4_194_304)
            throw new RangeError(`DiffuseParticles: maxParticles ${max} fora de [1, 4 194 304].`);
        this.source = options.source;
        this.data = {
            maxParticles: max,
            trappedAir: range('trappedAir', options.trappedAir ?? [5, 20]),
            waveCrest: range('waveCrest', options.waveCrest ?? [2, 8]),
            kinetic: range('kinetic', options.kinetic ?? [2, 20]),
            trappedAirRate: nonNegative('trappedAirRate', options.trappedAirRate ?? 20),
            waveCrestRate: nonNegative('waveCrestRate', options.waveCrestRate ?? 20),
            lifetime: nonNegative('lifetime', options.lifetime ?? 1.5),
            sprayAging: nonNegative('sprayAging', options.sprayAging ?? 0.25),
            airDrag: nonNegative('airDrag', options.airDrag ?? 0.4),
            buoyancy: nonNegative('buoyancy', options.buoyancy ?? 0.8),
            bubbleDrag: nonNegative('bubbleDrag', options.bubbleDrag ?? 0.5),
            sprayNeighbors: nonNegative('sprayNeighbors', options.sprayNeighbors ?? 6),
            bubbleNeighbors: nonNegative('bubbleNeighbors', options.bubbleNeighbors ?? 20),
            breaking: {
                rate: nonNegative('breaking.rate', options.breaking?.rate ?? 0.05),
                spray: Math.min(1, nonNegative('breaking.spray', options.breaking?.spray ?? 0.08)),
                life: range('breaking.life', options.breaking?.life ?? [1.4, 4.8]),
                rise: nonNegative('breaking.rise', options.breaking?.rise ?? 0.25),
                fullPower: nonNegative('breaking.fullPower', options.breaking?.fullPower ?? 600),
            },
        };
        this.system = new ParticleSystem({ capacity: max }, DiffuseParticleSchema);
        this.add(this.system);
        this.add(new PointCloudGeometry({ maxPoints: max }));
        // A mancha de cada partícula é do tamanho do volume de água de onde ela nasce: com a água ampla, a célula.
        const cell = options.source instanceof ShallowWater ? options.source.cell : undefined;
        this.add(
            new DiffuseMaterial(
                cell === undefined
                    ? options.appearance
                    : {
                          foamRadius: 0.5 * cell,
                          sprayRadius: 0.25 * cell,
                          bubbleRadius: 0.35 * cell,
                          ...options.appearance,
                      },
            ),
        );
        this.add(new Transform());
    }

    /** O corpo de fluido de partículas de origem (`undefined` com a água ampla). */
    get fluid(): FluidBody | undefined {
        return this.source instanceof ShallowWater ? undefined : this.source;
    }

    /** A água ampla de origem (`undefined` com um fluido de partículas). */
    get water(): ShallowWater | undefined {
        return this.source instanceof ShallowWater ? this.source : undefined;
    }

    /** As partículas são as do sistema (`system`). */
    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
