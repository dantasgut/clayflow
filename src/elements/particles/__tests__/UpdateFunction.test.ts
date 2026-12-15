/** O ponto `particle_update` (spec 047, T019, T031): a função do autor montada no passo de um layout. */
import { describe, expect, it } from 'vitest';
import { composeWgsl } from '../../../scene/shaders/composeWgsl';
import { bindPoints } from '../../../scene/shaders/bindPoints';
import { particleAttributes } from '../ParticleAttributes';
import { emitUpdateFor, updatePoint } from '../shaders';
import { UpdateFunction } from '../UpdateFunction';

const CODE = `fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange {
    var c = particle_keep(p);
    c.attributes.size = p.attributes.size * data.grow;
    return c;
}`;

describe('o ponto particle_update (spec 047, T019)', () => {
    it('a função do autor, com parâmetros, montada no passo do layout dela', () => {
        const fn = new UpdateFunction({ code: CODE, params: { grow: 'f32' }, values: { grow: 2 } });
        expect(fn.point).toBe(updatePoint);
        const host = emitUpdateFor(particleAttributes(['size']));
        const src = composeWgsl(bindPoints(host, new Map([[updatePoint, fn.module]]))).spec.source;
        expect(src).toContain('fn particle_update_fn(p: ParticleView, data: UpdateFnParams');
        expect(src).toContain('struct ParticleAttributes');
        expect(src).toContain('fn emit_update_main');
        // Um layout por programa: a vista e a mudança uma vez só.
        expect(src.match(/struct ParticleView \{/g)?.length).toBe(1);
    });

    it('a pronta deixa a partícula como está', () => {
        const src = composeWgsl(emitUpdateFor(particleAttributes())).spec.source;
        expect(src).toContain('return particle_keep(p);');
    });

    it('a assinatura errada é recusada', () => {
        expect(
            () =>
                new UpdateFunction({
                    code: 'fn particle_update_fn(p: ParticleView) -> ParticleChange { return particle_keep(p); }',
                }),
        ).toThrow();
    });
});
