import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';

/**
 * Schema do RigidBody integrado pelo LCPFlow (11 vec4f = 176B). A posição em duas partes (spec 044): `pos` e `pos_pred`
 * são a parte local ao bloco `block` (a CPU escreve a posição inteira; o empacotamento divide); o passo normaliza a
 * parte local e muda o bloco.
 * Fonte única do struct WGSL `RigidBody` (gerado deste schema pela montagem dos shaders) — lido pelo kernel rb_predict.
 */
export const LCPSchema = new StructSchema(
    'LCPSchema',
    {
        pos: FieldType.vec4f,
        vel: FieldType.vec4f,
        omega: FieldType.vec4f,
        rot: FieldType.vec4f,
        I_inv: FieldType.vec4f,
        pos_pred: FieldType.vec4f,
        rot_pred: FieldType.vec4f,
        mat_props: FieldType.vec4f,
        body_shape: FieldType.vec4f,
        _rb_pad: FieldType.vec4f,
        block: FieldType.vec4i,
    },
    { wgslName: 'RigidBody', blocks: { pos: 'block', pos_pred: 'block' } },
);
