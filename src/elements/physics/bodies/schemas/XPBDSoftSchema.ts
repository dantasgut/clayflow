import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';

/**
 * Schema do SoftBody integrado pelo XPBDFlow soft (4 vec4 e o raio = 80B).
 * Fonte única do struct WGSL `Particle` (gerado deste schema pela montagem dos shaders): pos.w = o inverso da massa;
 * vel.w = a marca da partícula grampeada no limite de velocidade do corpo no passo (spec 045, T038).
 */
export const XPBDSoftSchema = new StructSchema(
    'XPBDSoftSchema',
    {
        pos: FieldType.vec4f,
        pred: FieldType.vec4f,
        vel: FieldType.vec4f,
        // A posição em duas partes (spec 044): o bloco das posições; o passo leva a partícula à âncora do domínio.
        block: FieldType.vec4i,
        // O raio de contato da partícula contra as de outros solvers (P7; `SoftBody`: metade da maior aresta dela).
        radius: FieldType.f32,
        /**
         * A velocidade do centro de massa do corpo da partícula (m/s; C23), gravada uma vez por quadro: a colisão decide o
         * quique por ela e pela do nó (`soft_body_momentum.wgsl`).
         */
        body_vel: FieldType.vec4f,
    },
    { wgslName: 'Particle', blocks: { pos: 'block', pred: 'block' } },
);
