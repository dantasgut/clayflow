import { EffectParticleSchema } from './EmitterSchemas';
import { ParticleEmitter } from './ParticleEmitter';
import type { ParticleEmitterOptions } from './ParticleEmitter';

/**
 * Emissor cuja simulação roda inteira na GPU (spec 009; spec 047: uma `ParticleSource` com o sistema implícito): o
 * `EmitterFlow` cria `rate` partículas por segundo (contadas a cada passo da física), integra gravidade e campos e mata
 * as que passam de `lifetime`, no anel de `maxParticles` do sistema dele. A criação é a forma do emissor (`shape`: ponto,
 * esfera ou cone; padrão ponto na origem) ou uma `EmitFunction` anexada, no espaço do objeto do emissor: a partícula
 * nasce no mundo pelo `Transform` da entidade (a posição, a rotação e a escala, e as dos pais) e daí em diante segue no
 * mundo — a gravidade, os campos e os colisores (spec 044); `seed` muda o sorteio. Desenho: um material de pontos
 * (`PointSpriteMaterial`) na mesma entidade; as partículas ficam em `resources.read(emissor.system, 'body')` e a vida
 * delas em `'life'`.
 */
export class ComputeParticleEmitter extends ParticleEmitter {
    /** O esquema das partículas (as do sistema: `EffectParticle`). */
    static readonly schema = EffectParticleSchema;

    constructor(options: ParticleEmitterOptions = {}) {
        super(options);
    }
}
