import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';

/**
 * Schema dos nós soft body integrados pelo FEMFlow (4 vec4 e o raio = 80B).
 * Layout idêntico ao XPBDSoftSchema (mesmo struct WGSL `Particle`); schema
 * separado para que softs FEM coexistam em pool distinta de softs XPBD
 * com solvers distintos no mesmo frame. FEM agrega esses nós em tetraedros
 * via FEMElement (estrutura separada gerenciada pelo FEMFlow).
 */
export const FEMSchema = new StructSchema(
    'FEMSchema',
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
