import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { wgslResource } from '../../../scene/shaders/WgslResource';

/**
 * As paredes do domínio das partículas como os solvers as leem (spec 050, P4): os cantos da caixa, relativos à âncora
 * do domínio (`low.xyz`, `high.xyz`), e se o domínio é aberto (`low.w` = 1: sem paredes; o que sai é retirado).
 */
export const ParticleWallsSchema = new StructSchema(
    'ParticleWalls',
    {
        low: FieldType.vec4f,
        high: FieldType.vec4f,
    },
    { addressSpace: 'uniform' },
);

/** O id do descritor das paredes no Resource de trabalho do estágio. */
export const PARTICLE_WALLS = 'particle_walls';

/**
 * O recurso das paredes nos programas dos solvers: o uniforme do trabalho do estágio, escrito do `ParticlePhysics` ou,
 * com um `ParticleRegion` na cena, copiado do descritor `walls` dele a cada quadro (escrito na GPU).
 */
export const particleWalls = wgslResource({
    name: 'particle_walls',
    binding: { uniform: true },
    type: { schema: ParticleWallsSchema },
    frequency: 'stage',
    provider: { slot: 'work', descriptor: PARTICLE_WALLS },
});
