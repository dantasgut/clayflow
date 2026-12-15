import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';

/**
 * Schema da partícula SPH (6 vec4 = 96B).
 * Fonte única do struct WGSL `SPHParticle` (gerado deste schema pela montagem dos shaders) (pos.w=ρ, vel.w=p).
 * `force`: a aceleração do passo das forças, usada pela integração e zerada pela colisão; `boundary`: o coeficiente da
 * pressão da fronteira sólida do subpasso (`sph_forces`), que a colisão devolve ao corpo rígido dono do sólido (P7).
 * `contact`: o sólido mais próximo ao alcance do núcleo (normal para fora dele, distância com sinal em w; sem sólido,
 * normal zero) — escrito pela fronteira sólida a cada passo e lido pelo campo dos fluidos (a gota que molha).
 */
export const SPHSchema = new StructSchema(
    'SPHSchema',
    {
        pos: FieldType.vec4f,
        vel: FieldType.vec4f,
        force: FieldType.vec3f,
        boundary: FieldType.f32,
        color: FieldType.vec4f,
        contact: FieldType.vec4f,
        // A posição em duas partes (spec 044): o bloco das posições; o passo leva a partícula à âncora do domínio.
        block: FieldType.vec4i,
    },
    { wgslName: 'SPHParticle', blocks: { pos: 'block' } },
);
