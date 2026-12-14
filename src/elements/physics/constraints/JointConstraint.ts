import type { GPUDescriptor, SlotRef } from '../../../scene/descriptors/GPUDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { RigidBody } from '../bodies/RigidBody';
import { Constraint } from './Constraint';
import { conjugate, multiply, poseOf, rotate } from './anchors';

/**
 * Os tipos de junta: esférica (um ponto em comum), dobradiça (um ponto e um eixo em comum), fixa (soldada) e deslizante
 * (o segundo corpo só anda ao longo do eixo, sem girar).
 */
export type JointKind = 'ball' | 'hinge' | 'fixed' | 'slider';

/** O motor de uma junta: a velocidade que ele busca e a força máxima com que busca. */
export interface JointMotor {
    /** Velocidade alvo: rad/s em volta do eixo (dobradiça) ou m/s ao longo dele (deslizante). */
    readonly speed: number;
    /** O máximo que o motor faz: torque em N·m (dobradiça) ou força em N (deslizante). */
    readonly maxForce: number;
}

/** O código de cada tipo no layout (`JointConstraint.schema.kind`; o mesmo do kernel `rb_joints.wgsl`). */
export const JOINT_KIND = Object.freeze({ ball: 0, hinge: 1, fixed: 2, slider: 3 } as const);

/** Dado de um `JointConstraint` (layout de `JointConstraint.schema`; `bodyA`/`bodyB` resolvidos pela C2). */
export interface JointConstraintData {
    /** Primeiro corpo (slot resolvido pela C2). */
    bodyA: SlotRef;
    /** Segundo corpo (slot resolvido pela C2). */
    bodyB: SlotRef;
    /** Tipo (`JOINT_KIND`). */
    kind: number;
    /** A junta quebrou (spec 045, T092; 1, escrito pela GPU): não é mais resolvida nem liga os corpos. */
    broken: number;
    /** O ponto da junta no primeiro corpo (no espaço dele). */
    anchorA: number[];
    /** O ponto da junta no segundo corpo (no espaço dele). */
    anchorB: number[];
    /** O eixo da dobradiça no primeiro corpo (no espaço dele, unitário). */
    axisA: number[];
    /** O eixo da dobradiça no segundo corpo (no espaço dele, unitário). */
    axisB: number[];
    /** A rotação de repouso do segundo corpo em relação ao primeiro (quatérnio; a junta fixa a mantém). */
    rest: number[];
    /** Os limites do movimento livre: `[mínimo, máximo, ligado, 0]` (rad na dobradiça, m na deslizante). */
    limits: number[];
    /** O motor: `[velocidade alvo, força máxima, ligado, 0]`. */
    motor: number[];
    /** Os limites de ruptura (spec 045, T092): `[força (N), torque (N·m), 0, 0]`; 0 nunca quebra. */
    breaking: number[];
    /** A carga do subpasso (escrita pela GPU): `[impulso linear, impulso angular, o subpasso, 0]`. */
    load: number[];
}

/** Valores do construtor do `JointConstraint`. */
export interface JointConstraintValues {
    /** Primeiro corpo (na cena antes da junta; massa 0 = fixo no mundo). */
    readonly a: RigidBody;
    /** Segundo corpo. */
    readonly b: RigidBody;
    /** Tipo. Default `'ball'`. */
    readonly kind?: JointKind;
    /** O ponto da junta, no mundo (na pose inicial dos corpos). Default: o centro do primeiro corpo. */
    readonly anchor?: readonly [number, number, number];
    /** O eixo da dobradiça ou da deslizante, no mundo (na pose inicial). Default `[0, 1, 0]`. */
    readonly axis?: readonly [number, number, number];
    /**
     * Os limites do movimento livre, contados a partir da pose inicial: o ângulo em volta do eixo (rad, dentro de
     * ±π) na dobradiça; o deslocamento ao longo do eixo (m) na deslizante. Sem eles, livre.
     */
    readonly limits?: readonly [number, number];
    /** O motor no movimento livre (dobradiça e deslizante). Sem ele, solto. */
    readonly motor?: JointMotor;
    /**
     * A força (N) acima da qual a junta quebra (spec 045, T092): a composição pré-partida de rígidos solda os pedaços
     * por juntas que quebram. Quebrada, a junta não segura mais e os corpos voltam a colidir. Sem ela, nunca quebra.
     */
    readonly breakForce?: number;
    /** O torque (N·m) acima do qual a junta quebra (a dobradiça, a fixa e a deslizante). Sem ele, nunca quebra. */
    readonly breakTorque?: number;
}

/**
 * Junta entre dois corpos rígidos (P4), resolvida pelo `LCPFlow` em cada substep como restrição de velocidade com
 * correção de posição: a esférica mantém um ponto em comum (os corpos giram livres em volta dele); a dobradiça, o ponto
 * e um eixo (giram só em volta do eixo); a fixa, o ponto e a rotação relativa (soldados). O ponto e o eixo são dados no
 * mundo, na pose inicial dos corpos, e guardados no espaço de cada um. Os dois corpos precisam estar na cena antes da
 * junta; um corpo de massa 0 prende a junta ao mundo. A deslizante deixa o segundo corpo andar só ao longo do eixo. A
 * dobradiça e a deslizante aceitam limites do movimento livre e um motor (velocidade alvo com força máxima).
 */
export class JointConstraint extends Constraint<JointConstraintData> {
    /** StructSchema do JointConstraint (os corpos, o tipo, os pontos, os eixos e a rotação de repouso). */
    static readonly schema = new StructSchema('JointConstraint', {
        bodyA: FieldType.u32,
        bodyB: FieldType.u32,
        kind: FieldType.u32,
        broken: FieldType.u32,
        anchorA: FieldType.vec4f,
        anchorB: FieldType.vec4f,
        axisA: FieldType.vec4f,
        axisB: FieldType.vec4f,
        rest: FieldType.vec4f,
        limits: FieldType.vec4f,
        motor: FieldType.vec4f,
        breaking: FieldType.vec4f,
        load: FieldType.vec4f,
    });

    constructor(values: JointConstraintValues) {
        super();
        const a = poseOf(values.a);
        const b = poseOf(values.b);
        const anchor = values.anchor ?? a.position;
        const axis = values.axis ?? [0, 1, 0];
        const length = Math.hypot(axis[0], axis[1], axis[2]);
        if (!(length > 0)) throw new RangeError('JointConstraint: axis nulo.');
        const unit: [number, number, number] = [
            axis[0] / length,
            axis[1] / length,
            axis[2] / length,
        ];
        const kind = values.kind ?? 'ball';
        const free = kind === 'hinge' || kind === 'slider';
        if ((values.limits !== undefined || values.motor !== undefined) && !free) {
            throw new Error(
                `JointConstraint: limits e motor são da dobradiça e da deslizante; a junta '${kind}' não tem movimento livre num eixo.`,
            );
        }
        if (values.limits !== undefined && !(values.limits[0] <= values.limits[1])) {
            throw new RangeError(
                `JointConstraint: limits [${values.limits[0]}, ${values.limits[1]}] com o mínimo acima do máximo.`,
            );
        }
        if (values.motor !== undefined && !(values.motor.maxForce >= 0)) {
            throw new RangeError(`JointConstraint: motor.maxForce ${values.motor.maxForce} < 0.`);
        }
        for (const [name, v] of [
            ['breakForce', values.breakForce],
            ['breakTorque', values.breakTorque],
        ] as const)
            if (v !== undefined && !(v > 0))
                throw new RangeError(
                    `JointConstraint: ${name} ${String(v)} deve ser > 0 (sem ele, nunca quebra).`,
                );
        const local = (
            pose: ReturnType<typeof poseOf>,
            p: readonly [number, number, number],
        ): number[] => [
            ...rotate(conjugate(pose.rotation), [
                p[0] - pose.position[0],
                p[1] - pose.position[1],
                p[2] - pose.position[2],
            ]),
            0,
        ];
        this.data = {
            bodyA: { body: values.a, index: 0 },
            bodyB: { body: values.b, index: 0 },
            kind: JOINT_KIND[kind],
            broken: 0,
            anchorA: local(a, anchor),
            anchorB: local(b, anchor),
            axisA: [...rotate(conjugate(a.rotation), unit), 0],
            axisB: [...rotate(conjugate(b.rotation), unit), 0],
            // q_B = q_A · rest na pose inicial.
            rest: multiply(conjugate(a.rotation), b.rotation),
            limits:
                values.limits === undefined
                    ? [0, 0, 0, 0]
                    : [values.limits[0], values.limits[1], 1, 0],
            motor:
                values.motor === undefined
                    ? [0, 0, 0, 0]
                    : [values.motor.speed, values.motor.maxForce, 1, 0],
            breaking: [values.breakForce ?? 0, values.breakTorque ?? 0, 0, 0],
            load: [0, 0, 0, 0],
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'constraint',
                role: 'storage-rw',
                schema: JointConstraint.schema,
                storage: 'pool',
                slotRefs: { bodyA: 'ref:body', bodyB: 'ref:body' },
            },
        ];
    }
}
