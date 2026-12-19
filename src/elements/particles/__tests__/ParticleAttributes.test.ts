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

    it('o desenho (T035): sem cor, tamanho, rotação nem temperatura, os valores de quem chama — o mesmo módulo, sem a arena', () => {
        const none = particleAttributes().look;
        expect(none.source).toContain('fn particle_look_color(slot: u32, color: vec4f) -> vec4f');
        expect(none.source).not.toContain('particle_look[');
        expect(none.requires ?? []).toHaveLength(0);
        expect(none.source).toContain(
            'fn particle_look_temperature(slot: u32, kelvin: f32) -> f32',
        );
        // Um layout sem nenhum dos lidos pelo desenho desenha como o sistema sem atributos.
        expect(particleAttributes(['charge', 'species']).look).toBe(none);
        // A temperatura é lida (spec 047, T049: o depósito no volume): com ela, o módulo do layout.
        const warm = particleAttributes(['charge', 'temperature']).look;
        expect(warm).not.toBe(none);
        expect(warm.source).toContain('return particle_look[slot].temperature;');
        expect(warm.source).toContain('return color;');
    });

    it('o desenho (T035): os atributos que o layout tem são lidos da arena; os outros ficam com o valor de quem chama', () => {
        const sized = particleAttributes(['size']).look;
        expect(sized.source).toContain('let size = particle_look[slot].size;');
        expect(sized.source).toContain('return select(radius, size, size > 0.0);');
        expect(sized.source).toContain('return color;');
        expect(sized.source).toContain('return 0.0;');
        const all = particleAttributes(['color', 'size', 'rotation']).look;
        expect(all.source).toContain('return particle_look[slot].color;');
        expect(all.source).toContain('return particle_look[slot].rotation;');
        expect(all).not.toBe(sized);
        expect(particleAttributes(['color', 'size', 'rotation']).look).toBe(all);
    });
});
