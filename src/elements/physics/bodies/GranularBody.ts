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
    /** O material mecânico: a densidade e a lei do grão (o ângulo de atrito interno e a coesão, ou os limites da neve). */
    readonly material?: MechanicalMaterial;
    /** Como o monte se move (`dynamic` ou `static`; spec 045, T043). */
    readonly motion?: BodyMotion;
}

/**
 * GranularBody — um material granular, areia ou neve (spec 045, T061, T083): o autor dá os grãos e o material; o monte
 * traduz para o MPM sólido (`MPMSoftSchema`), um ponto material por grão no espaçamento do domínio. A lei vem do
 * material: a areia pelo ângulo de atrito interno e a coesão (o retorno ao cone de Drucker-Prager, Klár et al. 2016;
 * `MechanicalMaterial.SAND`), a neve pelos limites críticos (Stomakhin et al. 2013; `MechanicalMaterial.SNOW`). O
 * material sem nenhuma das duas deixa o monte um sólido elástico do MPM.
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
