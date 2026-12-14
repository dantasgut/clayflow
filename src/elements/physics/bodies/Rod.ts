import type { MechanicalMaterial } from '../material/MechanicalMaterial';
import type { ParticlePositions } from './ParticleBody';
import type { BodyMotion } from './PhysicsBody';
import { SoftBody } from './SoftBody';

/** Opções de uma `Rod`: a linha da haste ou da corda e o que ela é feita. */
export interface RodOptions {
    /** Os pontos da linha, em ordem (mundo): `x, y, z` por ponto; ao menos dois. */
    readonly position: ParticlePositions;
    /** O raio da seção (m; padrão 5 mm): com a densidade, a massa; com o módulo de Young, o esticamento. */
    readonly radius?: number;
    /** O material mecânico: a densidade e o módulo de Young. */
    readonly material?: MechanicalMaterial;
    /**
     * A massa por comprimento (kg/m), no lugar da densidade do material vezes a área da seção. Sem as duas, a de um fio
     * de náilon de raio `radius` (1150 kg/m³).
     */
    readonly linearDensity?: number;
    /** Os pontos presos (índices): não se movem nem respondem a força. */
    readonly pinned?: ArrayLike<number>;
    /** Como a haste se move (`dynamic`, `kinematic` ou `static`; spec 045, T043). */
    readonly motion?: BodyMotion;
    /** A maior velocidade de um ponto (m/s; spec 045, T038). */
    readonly maxSpeed?: number;
}

/** O raio padrão da seção (m). */
const DEFAULT_RADIUS = 0.005;
/** A densidade de uma corda de náilon (kg/m³), sem material nem massa por comprimento. */
const NYLON_DENSITY = 1150;

/**
 * Rod — uma haste ou uma corda (spec 045, T060, T072): o autor dá a linha de pontos, o raio e o material; a haste
 * traduz para o corpo mole do XPBD — a massa de cada ponto, a massa por comprimento (densidade · π r²) vezes metade dos
 * segmentos em volta dele; e a haste de Cosserat ao longo da cadeia, resolvida inteira pelo solver direto: cada segmento
 * com um referencial material e a inércia de um cilindro de raio r e comprimento l (m (3r² + l²)/12 para dobrar,
 * m r²/2 para torcer); o estiramento e o cisalhamento com as complacências l/(E A) e l/(G A); a flexão e a torção em cada
 * junta com l̄/(4 E I) e l̄/(4 G J) (I = π r⁴/4, J = 2I, G = E / 2(1 + ν), l̄ a média dos dois segmentos). Sem material,
 * inextensível e sem resistir a dobrar nem a torcer (a corda ideal). O segmento com os dois pontos presos tem a
 * orientação fixa: prender os dois primeiros pontos engasta a haste.
 */
export class Rod extends SoftBody {
    /** O comprimento da linha em repouso (m). */
    readonly length: number;
    /** A massa por comprimento (kg/m). */
    readonly linearDensity: number;
    /** O raio da seção (m). */
    readonly radius: number;

    constructor(options: RodOptions) {
        const { position } = options;
        const count = position.length / 3;
        if (!Number.isInteger(count) || count < 2)
            throw new RangeError(
                `Rod: position tem ${position.length} valores — são 3 (x, y, z) por ponto, ao menos dois pontos.`,
            );
        const radius = options.radius ?? DEFAULT_RADIUS;
        if (!(radius > 0)) throw new RangeError(`Rod: radius ${radius} deve ser > 0.`);
        const section = Math.PI * radius * radius;
        const linear =
            options.linearDensity ?? (options.material?.density ?? NYLON_DENSITY) * section;
        if (!(linear > 0)) throw new RangeError(`Rod: linearDensity ${linear} deve ser > 0.`);
        const mass = new Float64Array(count);
        const rest: number[] = [];
        let length = 0;
        for (let i = 0; i + 1 < count; i++) {
            const segment = Math.hypot(
                position[3 * i + 3]! - position[3 * i]!,
                position[3 * i + 4]! - position[3 * i + 1]!,
                position[3 * i + 5]! - position[3 * i + 2]!,
            );
            if (!(segment > 0)) throw new RangeError(`Rod: o segmento ${i} tem comprimento zero.`);
            rest.push(segment);
            length += segment;
            mass[i]! += (linear * segment) / 2;
            mass[i + 1]! += (linear * segment) / 2;
        }
        for (const i of Array.from(options.pinned ?? [])) {
            if (!(i >= 0 && i < count)) throw new RangeError(`Rod: o ponto preso ${i} não existe.`);
            mass[i] = 0;
        }
        const material = options.material;
        const m = material?.options();
        const pinned = new Set(Array.from(options.pinned ?? []));
        const inertia: number[] = [];
        const stretch: number[] = [];
        const bend: number[] = [];
        const second = (Math.PI * radius ** 4) / 4;
        const shear = m === undefined ? 0 : m.youngModulus / (2 * (1 + m.poissonRatio));
        for (const [k, l] of rest.entries()) {
            const segment = linear * l;
            const clamped = pinned.has(k) && pinned.has(k + 1);
            inertia.push(
                ...(clamped
                    ? [0, 0, 0]
                    : [
                          12 / (segment * (3 * radius * radius + l * l)),
                          12 / (segment * (3 * radius * radius + l * l)),
                          2 / (segment * radius * radius),
                      ]),
            );
            stretch.push(
                ...(m === undefined
                    ? [0, 0, 0]
                    : [
                          l / (shear * section),
                          l / (shear * section),
                          l / (m.youngModulus * section),
                      ]),
            );
            if (m !== undefined && k + 1 < rest.length) {
                const mean = (l + rest[k + 1]!) / 2;
                bend.push(
                    mean / (4 * m.youngModulus * second),
                    mean / (4 * m.youngModulus * second),
                    mean / (4 * shear * 2 * second),
                );
            }
        }
        super({
            solver: 'XPBD',
            position,
            mass,
            rod: {
                chain: rest.map((_, i) => i).concat(rest.length),
                inertia,
                stretch,
                ...(m === undefined ? {} : { bend }),
            },
            ...(material === undefined ? {} : { material }),
            ...(options.motion === undefined ? {} : { motion: options.motion }),
            ...(options.maxSpeed === undefined ? {} : { maxSpeed: options.maxSpeed }),
        });
        this.length = length;
        this.linearDensity = linear;
        this.radius = radius;
    }
}
