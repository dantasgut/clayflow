import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';

/**
 * Schema da partícula PBF (5 vec4f = 80B).
 * Fonte única do struct WGSL `PBFParticle` (gerado deste schema pela montagem dos shaders) (pos.w=lambda, curl=vorticity).
 * `contact`: o sólido mais próximo ao alcance do núcleo (normal para fora dele, distância com sinal em w; sem sólido,
 * normal zero) — escrito pela fronteira sólida a cada iteração do solver e lido pelo campo dos fluidos (spec 034).
 * `pressure`: a pressão do subpasso (Pa), a soma da de cada iteração pelo λ dela (−λρ₀/dt²: a correção de posição do PBF,
 * V Σ(λᵢ+λⱼ)∇W, é a do termo de pressão do SPH, −dt² V/ρ₀ Σ(pᵢ+pⱼ)∇W) — lida pelo contato com os outros solvers (C10).
 */
export const PBFSchema = new StructSchema(
    'PBFSchema',
    {
        pos: FieldType.vec4f,
        vel: FieldType.vec4f,
        posOld: FieldType.vec4f,
        curl: FieldType.vec4f,
        contact: FieldType.vec4f,
        // A posição em duas partes (spec 044): o bloco das posições; o passo leva a partícula à âncora do domínio.
        block: FieldType.vec4i,
        pressure: FieldType.f32,
        /**
         * 1 quando um sólido que se move tocou a partícula de um corpo que dorme no subpasso (C29): a atualização da
         * velocidade guarda o empurrão da colisão, e a marca do sono vê o movimento — o toque acorda o fluido.
         */
        wake: FieldType.u32,
    },
    { wgslName: 'PBFParticle', blocks: { pos: 'block', posOld: 'block' } },
);
