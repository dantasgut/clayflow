import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';

/**
 * Schema do RigidBody integrado pelo LCPFlow (13 vec4 = 208 B). A posição em duas partes (spec 044): `pos` e `pos_pred`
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
        /**
         * Os eixos principais de inércia no referencial do corpo: a parte vetorial do quatérnio (a real é a positiva que o
         * normaliza); zero = os eixos do corpo. `I_inv` é a diagonal nesses eixos.
         */
        inertia_axes: FieldType.vec4f,
        /**
         * x = o tempo parado (sono), y = a resistência ao rolamento (m), z = o atrito estático, w = as regras de
         * combinação do material (`combineRules`; spec 045, R4).
         */
        _rb_pad: FieldType.vec4f,
        /**
         * O centro de massa no referencial do corpo, a partir da origem da forma: `pos` é a posição do centro de massa, e
         * a da entidade (o `Transform`) é `pos − rot · com`.
         */
        com: FieldType.vec4f,
        /**
         * O quanto o corpo andou desde o começo do passo (a soma dos subpassos): a posição do momento é a do começo
         * (`pos_pred`) mais isto, arredondada uma vez — somar cada subpasso direto na posição perderia os deslocamentos
         * menores que o passo do f32 dela, longe do centro do bloco. Em `w`, o tempo do fim do passo (a cópia da
         * superfície animada que a fase estreita lê).
         */
        step_shift: FieldType.vec4f,
        block: FieldType.vec4i,
        /** O slot do alvo do corpo cinemático (`KinematicControl`; spec 045, T049); sem uso nos outros. */
        control: FieldType.u32,
        _ctl0: FieldType.u32,
        _ctl1: FieldType.u32,
        _ctl2: FieldType.u32,
    },
    { wgslName: 'RigidBody', blocks: { pos: 'block', pos_pred: 'block' } },
);
