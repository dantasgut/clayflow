import type { MechanicalMaterial } from '../material/MechanicalMaterial';
import type { ParticlePositions } from './ParticleBody';
import type { BodyMotion } from './PhysicsBody';
import { SoftBody } from './SoftBody';
import { type BodyFill, positionsOf } from './fill';

/** Opções de um `GranularBody`: os grãos e o material. */
export interface GranularBodyOptions {
    /** As posições dos grãos (mundo): `x, y, z` por grão, no espaçamento do domínio (`ParticlePhysics`). Ou `fill`. */
    readonly position?: ParticlePositions;
    /** O volume a preencher de grãos no espaçamento do domínio (spec 045, T063), no lugar de `position`. */
    readonly fill?: BodyFill;
    /** O material mecânico: a densidade e, com a fase G, o ângulo de atrito interno e a coesão. */
    readonly material?: MechanicalMaterial;
    /** Como o monte se move (`dynamic` ou `static`; spec 045, T043). */
    readonly motion?: BodyMotion;
}

/**
 * GranularBody — um material granular, areia ou neve (spec 045, T061): o autor dá os grãos e o material; o monte
 * traduz para o MPM sólido (`MPMSoftSchema`), um ponto material por grão no espaçamento do domínio. O modelo granular —
 * o retorno ao cone de Drucker-Prager pelo ângulo de atrito interno e a coesão do material — entra na fase G (T081, T083);
 * até lá o monte é um sólido elástico do MPM, e o material que declara o ângulo de atrito ou a coesão é erro na criação
 * (a tabela de suporte, `material/support.ts`).
 */
export class GranularBody extends SoftBody {
    constructor(options: GranularBodyOptions) {
        if (options.motion === 'kinematic')
            throw new Error(
                "GranularBody: o monte não é cinemático (motion: 'dynamic' ou 'static'); mova à mão um RigidBody.",
            );
        super({
            solver: 'MPM',
            position: positionsOf('GranularBody', options.position, options.fill),
            ...(options.material === undefined ? {} : { material: options.material }),
            ...(options.motion === undefined ? {} : { motion: options.motion }),
        });
    }
}
