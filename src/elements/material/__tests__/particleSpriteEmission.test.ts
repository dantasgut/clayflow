import { describe, expect, it } from 'vitest';
import { composeWgsl } from '../../../scene/shaders/composeWgsl';
import { particleAttributes } from '../../particles/ParticleAttributes';
import { particleSpriteOf } from '../shaders';

// A partícula que emite luz aparece acesa (spec 047, T070): o desenho do sprite soma a luz que ela emite à luz da cena.
// Sem isso as brasas iluminavam o quarto e apareciam pretas contra a parede clara (achado nas cenas do catálogo web).

describe('o sprite desenha a luz que a partícula emite', () => {
    it('a cor do fragmento é a luz da cena mais a emitida, com e sem atributos', () => {
        for (const layout of [particleAttributes(), particleAttributes(['temperature'])]) {
            const source = composeWgsl(particleSpriteOf(layout.look)).spec.source;
            expect(source).toContain('scene_lighting(c, p, n, v) + closure_emitted(c, n, v)');
            expect(source).toContain('fn closure_emitted(');
            expect(source).toContain('out.emitted = particle_emitted(');
        }
    });
});
