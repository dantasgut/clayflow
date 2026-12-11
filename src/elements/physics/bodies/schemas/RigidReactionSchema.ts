import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';

/**
 * A reação de quem toca um corpo rígido (P7): o impulso que os solvers de partículas — fluidos e corpos moles — somam em
 * cada corpo, em ponto fixo (`contact_reaction.wgsl`: `CONTACT_REACTION_SCALE` por N·s), no mesmo slot do corpo no pool do
 * solver rígido. `linear`: o impulso; `angular`: o impulso angular em torno do centro do corpo; `touching`: a massa das
 * partículas que tocaram o corpo no quadro, por eixo. O `RigidReactionFlow` aplica a soma à velocidade do corpo e a
 * zera, no fim da física de cada quadro.
 */
export const RigidReactionSchema = new StructSchema('RigidReaction', {
    linear: FieldType.vec4i,
    angular: FieldType.vec4i,
    touching: FieldType.vec4i,
});
