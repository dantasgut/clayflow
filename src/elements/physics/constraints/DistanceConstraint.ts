import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { ParticleBody } from '../bodies/ParticleBody';
import { Constraint } from './Constraint';

/** Partícula de um corpo: o corpo (`FluidBody`/`SoftBody` na cena) e o índice dela no corpo. */
export interface ParticleRef {
    /** Partículas por campo. */
    readonly body: ParticleBody;
    /** Índice da partícula no corpo. */
    readonly index: number;
}

/** Dado de um `DistanceConstraint` (layout de `DistanceConstraint.schema`; `i`/`j` resolvidos pela C2). */
export interface DistanceConstraintData {
    /** Primeira partícula (slot resolvido pela C2). */
    i: ParticleRef;
    /** Segunda partícula (slot resolvido pela C2). */
    j: ParticleRef;
    /** Comprimento de repouso. */
    rest_length: number;
    /** Compliance (m/N; 0 = rígida). */
    compliance: number;
    /**
     * Cor da restrição (spec 034, T061b): as da mesma cor não compartilham partícula e são resolvidas em paralelo; a
     * `XPBD_SERIAL_COLOR`, uma a uma.
     */
    color: number;
    /** O multiplicador acumulado no substep (escrito pela GPU; 0 na criação). */
    lambda: number;
    /** A deformação de ruptura (spec 045, T089): 0 nunca rompe; negativa, rompida (escrita pela GPU). */
    break_strain: number;
    /** A energia elástica que a ligação soltou ao romper (J; escrita pela GPU). */
    released: number;
}

/**
 * A marca das restrições avulsas (spec 034, T061b): as que ligam partículas de qualquer corpo, resolvidas uma a uma por
 * uma invocação (`distance_solve.wgsl`); fora das cores dos corpos (de 0 a `XPBD_EDGE_COLORS − 1`).
 */
export const XPBD_SERIAL_COLOR = 255;

/**
 * O teto das cores das arestas de um corpo (spec 045, T074): a coloração na GPU, em paralelo, usa algumas cores a mais
 * que a gulosa sequencial — a malha de cubos em tetraedros (nós de grau 14) pede mais de 15. A fila de cores do grupo de
 * trabalho do corpo tem este tamanho.
 */
export const XPBD_EDGE_COLORS = 63;

/** Valores do construtor do `DistanceConstraint`. */
export interface DistanceConstraintValues {
    /** Primeira partícula. */
    readonly a: ParticleRef;
    /** Segunda partícula. */
    readonly b: ParticleRef;
    /** Comprimento de repouso (m). Default 1. */
    readonly restLength?: number;
    /** Compliance (m/N; 0 = rígida). Default 0. */
    readonly compliance?: number;
    /** A deformação em que a ligação rompe (spec 045, T089): esticada além de `breakStrain · restLength`. Default 0, nunca. */
    readonly breakStrain?: number;
}

/**
 * Restrição de distância entre duas partículas (XPBD), no struct WGSL `DistanceConstraint` (20 bytes): `i`/`j` são os
 * slots das partículas no pool, resolvidos pela C2 a partir de `{ body, index }` (spec 008: o slot de um corpo é da
 * C2) — os dois corpos precisam estar no mesmo pool e na cena antes da restrição. Restrições internas de um corpo vão
 * em `SoftBody({ edges })`.
 */
export class DistanceConstraint extends Constraint<DistanceConstraintData> {
    /** StructSchema do DistanceConstraint (24 bytes: i/j/rest_length/compliance/color/lambda). */
    static readonly schema = new StructSchema('DistanceConstraint', {
        i: FieldType.u32,
        j: FieldType.u32,
        rest_length: FieldType.f32,
        compliance: FieldType.f32,
        color: FieldType.u32,
        /**
         * O multiplicador acumulado nas iterações do substep (XPBD; spec 045, T051): zerado no começo de cada substep
         * pelo solver. Com ele, a complacência declarada vale com qualquer número de iterações.
         */
        lambda: FieldType.f32,
        /**
         * A deformação de ruptura (spec 045, T089): a ligação esticada além de `break_strain · rest_length` rompe na
         * GPU (passa a negativa e não é mais resolvida). 0 nunca rompe.
         */
        break_strain: FieldType.f32,
        /** A energia elástica da ligação no momento da ruptura (J): entra na série como dissipada. */
        released: FieldType.f32,
    });

    constructor(values: DistanceConstraintValues) {
        super();
        if (values.a.body.particleSchema !== values.b.body.particleSchema) {
            throw new Error(
                `DistanceConstraint: as partículas estão em pools diferentes ('${values.a.body.particleSchema.name}' e `
                    + `'${values.b.body.particleSchema.name}'); a restrição liga partículas do mesmo algoritmo.`,
            );
        }
        this.data = {
            i: values.a,
            j: values.b,
            rest_length: values.restLength ?? 1,
            compliance: values.compliance ?? 0,
            // A avulsa pode ligar partículas de qualquer cor: uma a uma.
            color: XPBD_SERIAL_COLOR,
            lambda: 0,
            break_strain: values.breakStrain ?? 0,
            released: 0,
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'constraint',
                role: 'storage-rw',
                schema: DistanceConstraint.schema,
                storage: 'pool',
                slotRefs: { i: 'ref:body', j: 'ref:body' },
            },
        ];
    }
}
