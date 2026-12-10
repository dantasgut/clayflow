import type { GPUDescriptor, SlotRef } from '../../../scene/descriptors/GPUDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { RigidBody } from '../bodies/RigidBody';
import { Constraint } from './Constraint';
import { anchorWorld } from './anchors';

/** Dado de um `SpringConstraint` (layout de `SpringConstraint.schema`; `bodyA`/`bodyB` resolvidos pela C2). */
export interface SpringConstraintData {
    /** Primeiro corpo (slot resolvido pela C2). */
    bodyA: SlotRef;
    /** Segundo corpo (slot resolvido pela C2). */
    bodyB: SlotRef;
    /** Rigidez (N/m). */
    stiffness: number;
    /** Amortecimento (N·s/m). */
    damping: number;
    /** Comprimento de repouso (m). */
    restLength: number;
    /** Preenchimento do layout. */
    _pad0: number;
    /** Preenchimento do layout. */
    _pad1: number;
    /** Preenchimento do layout. */
    _pad2: number;
    /** Ponto de fixação no primeiro corpo (no espaço dele). */
    anchorA: number[];
    /** Ponto de fixação no segundo corpo (no espaço dele). */
    anchorB: number[];
}

/** Valores do construtor do `SpringConstraint`. */
export interface SpringConstraintValues {
    /** Primeiro corpo (na cena antes da mola; massa 0 = fixo no mundo). */
    readonly a: RigidBody;
    /** Segundo corpo. */
    readonly b: RigidBody;
    /** Ponto de fixação em cada corpo, no espaço dele. Default: o centro. */
    readonly anchorA?: readonly [number, number, number];
    readonly anchorB?: readonly [number, number, number];
    /** Rigidez (N/m). Default 100. */
    readonly stiffness?: number;
    /** Amortecimento (N·s/m). Default 1. */
    readonly damping?: number;
    /** Comprimento de repouso (m). Default: a distância inicial entre os dois pontos de fixação. */
    readonly restLength?: number;
}

/**
 * Mola entre dois corpos rígidos (P4): a força F = −k·(|d| − repouso)·d̂ − c·(v_rel·d̂)·d̂ nos pontos de fixação, com o
 * torque que ela faz em cada corpo, aplicada pelo `LCPFlow` a cada substep. Os dois corpos precisam estar na cena antes
 * da mola; um corpo de massa 0 prende a mola ao mundo. Estável com k·dt² bem abaixo da massa (dt do substep).
 */
export class SpringConstraint extends Constraint<SpringConstraintData> {
    /** StructSchema do SpringConstraint (os corpos, k, c, o repouso e os pontos de fixação). */
    static readonly schema = new StructSchema('SpringConstraint', {
        bodyA: FieldType.u32,
        bodyB: FieldType.u32,
        stiffness: FieldType.f32,
        damping: FieldType.f32,
        restLength: FieldType.f32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
        _pad2: FieldType.u32,
        anchorA: FieldType.vec4f,
        anchorB: FieldType.vec4f,
    });

    constructor(values: SpringConstraintValues) {
        super();
        const anchorA = values.anchorA ?? [0, 0, 0];
        const anchorB = values.anchorB ?? [0, 0, 0];
        const pa = anchorWorld(values.a, anchorA);
        const pb = anchorWorld(values.b, anchorB);
        const stiffness = values.stiffness ?? 100;
        const damping = values.damping ?? 1;
        if (!(stiffness >= 0))
            throw new RangeError(`SpringConstraint: stiffness ${stiffness} < 0.`);
        if (!(damping >= 0)) throw new RangeError(`SpringConstraint: damping ${damping} < 0.`);
        this.data = {
            bodyA: { body: values.a, index: 0 },
            bodyB: { body: values.b, index: 0 },
            stiffness,
            damping,
            restLength:
                values.restLength ?? Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]),
            _pad0: 0,
            _pad1: 0,
            _pad2: 0,
            anchorA: [...anchorA, 0],
            anchorB: [...anchorB, 0],
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'constraint',
                role: 'storage-rw',
                schema: SpringConstraint.schema,
                storage: 'pool',
                slotRefs: { bodyA: 'ref:body', bodyB: 'ref:body' },
            },
        ];
    }
}
