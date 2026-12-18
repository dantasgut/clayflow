import type { ExtensionCodeOptions } from '../../../scene/contracts/ExtensionFunction';
import {
    hydrogenCheck,
    hydrogenEnergy,
    hydrogenMeanRadius,
    hydrogenNorm,
} from '../reference/hydrogen';
import { hydrogenOrbital } from '../shaders';
import { DensityFieldFunction } from './DensityFieldFunction';

/** Um estado do átomo de hidrogênio: os números quânticos principal, orbital e magnético. */
export interface HydrogenState {
    readonly n: number;
    readonly l: number;
    readonly m: number;
}

/** Opções de um `HydrogenOrbital`. */
export interface HydrogenOrbitalOptions extends HydrogenState {
    /** O raio de Bohr nas unidades da cena (a escala do orbital). Padrão 1. */
    readonly bohr?: number;
    /**
     * O orbital real (os da química: 2p_x, 3d_xy…) em vez do complexo: para m > 0 a combinação em cosseno, para m < 0 a
     * em seno; a fase só vale 0 ou π (os lobos de sinais opostos). Padrão `false`.
     */
    readonly real?: boolean;
}

const ORBITAL = `
fn density_field_fn(x: vec3f, time: f32, data: DensityFieldFnParams) -> vec2f {
    return hydrogen_psi(x, data.n, data.l, data.m, data.norm, data.bohr, data.real);
}`;

/**
 * A função de onda ψ_nlm do átomo de hidrogênio como campo de densidade (spec 047, T101): a mesma conta serve as três
 * saídas — as partículas que a amostram (anexado à entidade de um `ParticleSystem` com `sample`), o volume
 * (`fog()`, a densidade de um `FogVolume`) e a referência em CPU (`reference/hydrogen.ts`). O núcleo fica no centro da
 * amostragem. `n` até 8.
 */
export class HydrogenOrbital extends DensityFieldFunction {
    /** Os números quânticos do estado. */
    readonly quantum: HydrogenState;
    readonly bohr: number;
    readonly real: boolean;

    constructor(options: HydrogenOrbitalOptions) {
        const { n, l, m } = options;
        hydrogenCheck(n, l, m);
        const bohr = options.bohr ?? 1;
        if (!(Number.isFinite(bohr) && bohr > 0))
            throw new RangeError(`HydrogenOrbital: bohr ${bohr} deve ser > 0.`);
        const real = options.real ?? false;
        super({
            code: ORBITAL,
            params: { n: 'u32', l: 'u32', m: 'i32', real: 'u32', norm: 'f32', bohr: 'f32' },
            values: { n, l, m, real: real ? 1 : 0, norm: hydrogenNorm(n, l, m, bohr), bohr },
            requires: [hydrogenOrbital],
        });
        this.quantum = { n, l, m };
        this.bohr = bohr;
        this.real = real;
    }

    /** O raio médio do elétron, (a/2)·(3n² − l·(l + 1)): a escala do salto do caminhante e do volume. */
    get meanRadius(): number {
        return hydrogenMeanRadius(this.quantum.n, this.quantum.l, this.bohr);
    }

    /**
     * O mesmo campo como densidade de um meio (spec 047, T104): as opções de `FogVolume({ density })` — a densidade
     * relativa é `gain`·|ψ|², com o núcleo em `center` (no mundo).
     */
    fog(gain: number, center: readonly [number, number, number] = [0, 0, 0]): ExtensionCodeOptions {
        const { n, l, m } = this.quantum;
        return {
            code: `
fn density_fn(p: WorldPoint, time: f32, data: DensityFnParams) -> f32 {
    let psi = hydrogen_psi(world_point_value(p) - data.center, data.n, data.l, data.m, data.norm, data.bohr, data.real);
    return data.gain * dot(psi, psi);
}`,
            params: {
                n: 'u32',
                l: 'u32',
                m: 'i32',
                real: 'u32',
                norm: 'f32',
                bohr: 'f32',
                gain: 'f32',
                center: 'vec3f',
            },
            values: {
                n,
                l,
                m,
                real: this.real ? 1 : 0,
                norm: hydrogenNorm(n, l, m, this.bohr),
                bohr: this.bohr,
                gain,
                center: [...center],
            },
            requires: [hydrogenOrbital],
        };
    }
}

/** Opções de um `OrbitalMix`. */
export interface OrbitalMixOptions {
    /** Os dois estados. */
    readonly a: HydrogenState;
    readonly b: HydrogenState;
    /** O peso do estado `b` na mistura, de 0 a 1 (a probabilidade dele). Padrão 0,5. */
    readonly weight?: number;
    /** O raio de Bohr nas unidades da cena. Padrão 1. */
    readonly bohr?: number;
    /**
     * Unidades atômicas de tempo por segundo simulado: a mistura oscila com a frequência angular
     * |E_b − E_a|·`rate` rad/s (as energias em Hartree, −1/(2n²)). Padrão 1.
     */
    readonly rate?: number;
}

const MIX = `
fn density_field_fn(x: vec3f, time: f32, data: DensityFieldFnParams) -> vec2f {
    let a = hydrogen_psi(x, data.na, data.la, data.ma, data.norm_a, data.bohr, 0u);
    let b = hydrogen_psi(x, data.nb, data.lb, data.mb, data.norm_b, data.bohr, 0u);
    // Cada estado gira com a energia dele: e^(−i·E·t).
    let ta = -data.energy_a * data.rate * time;
    let tb = -data.energy_b * data.rate * time;
    let ra = vec2f(cos(ta), sin(ta));
    let rb = vec2f(cos(tb), sin(tb));
    return data.weight_a * vec2f(a.x * ra.x - a.y * ra.y, a.x * ra.y + a.y * ra.x)
        + data.weight_b * vec2f(b.x * rb.x - b.y * rb.y, b.x * rb.y + b.y * rb.x);
}`;

/**
 * A combinação de dois estados do hidrogênio (spec 047, T103): ψ = √(1 − w)·ψ_a·e^(−i·E_a·t) + √w·ψ_b·e^(−i·E_b·t). A
 * densidade oscila no tempo com a frequência da diferença das energias, e os caminhantes a seguem.
 */
export class OrbitalMix extends DensityFieldFunction {
    /** A frequência angular da oscilação da densidade (rad por segundo simulado). */
    readonly frequency: number;

    constructor(options: OrbitalMixOptions) {
        const { a, b } = options;
        hydrogenCheck(a.n, a.l, a.m);
        hydrogenCheck(b.n, b.l, b.m);
        const weight = options.weight ?? 0.5;
        if (!(weight >= 0 && weight <= 1))
            throw new RangeError(`OrbitalMix: weight ${weight} em [0, 1].`);
        const bohr = options.bohr ?? 1;
        if (!(Number.isFinite(bohr) && bohr > 0))
            throw new RangeError(`OrbitalMix: bohr ${bohr} deve ser > 0.`);
        const rate = options.rate ?? 1;
        if (!Number.isFinite(rate)) throw new RangeError('OrbitalMix: rate deve ser finita.');
        super({
            code: MIX,
            params: {
                na: 'u32',
                la: 'u32',
                ma: 'i32',
                nb: 'u32',
                lb: 'u32',
                mb: 'i32',
                norm_a: 'f32',
                norm_b: 'f32',
                energy_a: 'f32',
                energy_b: 'f32',
                weight_a: 'f32',
                weight_b: 'f32',
                bohr: 'f32',
                rate: 'f32',
            },
            values: {
                na: a.n,
                la: a.l,
                ma: a.m,
                nb: b.n,
                lb: b.l,
                mb: b.m,
                norm_a: hydrogenNorm(a.n, a.l, a.m, bohr),
                norm_b: hydrogenNorm(b.n, b.l, b.m, bohr),
                energy_a: hydrogenEnergy(a.n),
                energy_b: hydrogenEnergy(b.n),
                weight_a: Math.sqrt(1 - weight),
                weight_b: Math.sqrt(weight),
                bohr,
                rate,
            },
            requires: [hydrogenOrbital],
        });
        this.frequency = Math.abs(hydrogenEnergy(b.n) - hydrogenEnergy(a.n)) * Math.abs(rate);
    }
}
