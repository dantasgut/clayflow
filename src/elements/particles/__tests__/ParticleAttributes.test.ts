/** Os atributos do autor (spec 047, T018, T031): o layout, o pool por layout e o módulo de leitura e escrita gerado. */
import { describe, expect, it } from 'vitest';
import { particleAttributes, READY_PARTICLE_ATTRIBUTES } from '../ParticleAttributes';

describe('os atributos do autor (spec 047, T018)', () => {
    it('sem atributos: o layout vazio, sem pool, com a vista e os acessores sem efeito', () => {
        const none = particleAttributes();
        expect(none.schema).toBeUndefined();
        expect(none.hash).toBe('none');
        expect(none.io.source).toContain('struct ParticleView');
        expect(none.io.source).toContain('fn particle_attributes_born(slot: u32, color: vec4f) {}');
    });

    it('os prontos pelo nome, com o tipo deles; o mesmo layout é o mesmo objeto (o mesmo pool)', () => {
        const a = particleAttributes(['color', 'size', 'charge']);
        expect(a.fields).toEqual({ color: 'vec4f', size: 'f32', charge: 'f32' });
        expect(particleAttributes({ color: 'vec4f', size: 'f32', charge: 'f32' })).toBe(a);
        expect(a.schema?.name).toBe(`ParticleAttributes:${a.hash}`);
        expect(a.schema?.wgslName).toBe('ParticleAttributes');
        // A cor da fonte e a carga dos campos.
        expect(a.io.source).toContain('a.color = color;');
        expect(a.io.source).toContain('return a.charge;');
        expect(Object.keys(READY_PARTICLE_ATTRIBUTES)).toContain('species');
    });

    it('os do autor: nome → tipo; a leitura e a escrita pela arena da GPU', () => {
        const a = particleAttributes({ turn: 'u32', spin: 'vec3f' });
        expect(a.io.source).toContain('particle_attributes[slot]');
        expect(a.io.source).toContain('return 0.0;');
    });

    it('o que não vale é recusado: pronto desconhecido, tipo diferente do pronto, nome, tipo, repetido', () => {
        expect(() => particleAttributes(['hue' as never])).toThrow(/desconhecido/);
        expect(() => particleAttributes({ color: 'vec3f' })).toThrow(/é vec4f/);
        expect(() => particleAttributes({ Bad: 'f32' })).toThrow(/nome/);
        expect(() => particleAttributes({ m: 'mat3x3f' as never })).toThrow(/tipo/);
        expect(() => particleAttributes({ _none: 'f32' })).toThrow(/nome/);
    });
});
