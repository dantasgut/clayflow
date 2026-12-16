import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';
import { sharedConstant } from '../../../../scene/shaders/SharedConstant';

/**
 * A reação de quem toca um corpo rígido (P7): o impulso que os solvers de partículas — fluidos e corpos moles — somam em
 * cada corpo, em ponto fixo (`REACTION_SCALE` palavras por N·s), no mesmo slot do corpo no pool do
 * solver rígido. `linear`: o impulso; `angular`: o impulso angular em torno do centro do corpo; `touching`: a massa das
 * partículas que tocaram o corpo no quadro, por eixo; `start`: a velocidade com que o corpo saiu do estágio no quadro
 * anterior (os bits dos `f32`) e, em `w`, o quadro em que ela vale — com ela, o impulso do solver rígido no quadro, que
 * entra junto com o das partículas quando a massa que toca passa da do corpo (C9). O `RigidReactionFlow` aplica a soma
 * à velocidade do corpo e a zera, no fim da física de cada quadro.
 */
export const RigidReactionSchema = new StructSchema('RigidReaction', {
    linear: FieldType.vec4i,
    angular: FieldType.vec4i,
    touching: FieldType.vec4i,
    start: FieldType.vec4i,
});

/**
 * A escala do ponto fixo das somas da reação (palavras por N·s, por N·m·s e por kg): resolução de 1,5e-5, até ±16 000
 * por corpo e por quadro. Comum a quem soma (`contact_reaction.wgsl`) e a quem aplica (`rb_reaction_main.wgsl`).
 */
export const REACTION_SCALE = sharedConstant('REACTION_SCALE', 65536, 'f32');

/** As palavras do registro da reação de um corpo (o esquema `RigidReaction`). */
export const REACTION_STRIDE = sharedConstant(
    'REACTION_STRIDE',
    RigidReactionSchema.stride / 4,
    'u32',
);
