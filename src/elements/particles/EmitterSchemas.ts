import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/**
 * Parâmetros de um passo de um emissor (spec 009; uma região por passo, offset dinâmico): o anel (início, criadas no
 * passo, índice global, capacidade), o tempo e o passo, a semente, o slot do registro da função, a gravidade, a vida e
 * a forma pronta (tipo e vetores).
 */
export const EmitterParamsSchema = new StructSchema(
    'EmitterParams',
    {
        /** O slot do anel no passo global `base_step` (a base do emissor, escrita por evento; `emit_clock.wgsl`). */
        base_head: FieldType.u32,
        /** A parte inteira da taxa por passo (`rate × stepDt`). */
        rate_whole: FieldType.u32,
        /** O total emitido até a base. */
        base_emitted: FieldType.u32,
        capacity: FieldType.u32,
        /** O passo do quadro desta região: o tempo e a contagem das partículas saem dele e do relógio da cena. */
        step: FieldType.u32,
        /** A fração da taxa por passo, em 2⁻³². */
        rate_fraction: FieldType.u32,
        seed: FieldType.u32,
        record_slot: FieldType.u32,
        gravity: FieldType.vec3f,
        lifetime: FieldType.f32,
        shape_kind: FieldType.u32,
        /** O passo global da base (`time.stepCount` quando ela foi escrita). */
        base_step: FieldType.u32,
        /** A fração acumulada da taxa na base, em 2⁻³². */
        base_acc: FieldType.u32,
        /**
         * O slot da matriz de mundo da entidade do emissor (pool `WorldTransform`, spec 044); `NONE` sem `Transform`. As
         * partículas nascem por ela e a nuvem de pontos é desenhada por ela.
         */
        transform_slot: FieldType.u32,
        shape_a: FieldType.vec4f,
        shape_b: FieldType.vec4f,
        shape_s: FieldType.vec4f,
    },
    { addressSpace: 'uniform' },
);
