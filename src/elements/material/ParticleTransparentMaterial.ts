import {
    BILLBOARD_DRAW,
    ParticleBillboardMaterial,
    type ParticleBillboardMaterialData,
} from './ParticleBillboardMaterial';
import type { ParticleDraw, ParticleOccluder } from './Material';

const TRANSPARENT_DRAW: ParticleDraw = {
    ...BILLBOARD_DRAW,
    name: 'particle_transparent',
    transparent: true,
};

/**
 * Material transparente das partículas (spec 047, T038) — o cartão do `ParticleBillboardMaterial` misturado com o que
 * está atrás pela opacidade (a da cor do material vezes a da partícula, ou a que a `MaterialFunction` da entidade
 * devolve em cada pixel): fumaça, poeira, faíscas que somem. As partículas do corpo são desenhadas de trás para a
 * frente (a lista já recortada, ordenada na GPU pela distância à câmera a cada quadro), depois de tudo o que é opaco,
 * sem escrever profundidade. O pool é o do cartão; nenhum pixel é recortado (`cutoff` 0). Não projeta sombra por
 * padrão.
 */
export class ParticleTransparentMaterial extends ParticleBillboardMaterial {
    constructor(values: Partial<Omit<ParticleBillboardMaterialData, 'cutoff'>> = {}) {
        super({ ...values, cutoff: 0 });
        this.castsShadow = false;
    }

    /** O transparente não entra nas sombras nem na estrutura de raios (a esfera seria opaca). */
    override get particleOccluder(): ParticleOccluder | undefined {
        return undefined;
    }

    /** Num corpo de partículas: um cartão misturado por partícula, de trás para a frente. */
    override get particleDraw(): ParticleDraw {
        return TRANSPARENT_DRAW;
    }
}
