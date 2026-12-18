/**
 * O material de cartão das partículas (spec 047, T037): o layout do pool, os valores padrão e o que ele declara ao
 * estágio que desenha os corpos de partículas.
 */
import { describe, expect, it } from 'vitest';
import { ParticleBillboardMaterial } from '../ParticleBillboardMaterial';
import { PointSpriteMaterial } from '../PointSpriteMaterial';
import { StandardMaterial } from '../StandardMaterial';
import { particleAttributes } from '../../particles/ParticleAttributes';

describe('ParticleBillboardMaterial (spec 047, T037)', () => {
    it('o pool: cor, meia-altura, razão, rugosidade e corte em 32 bytes; `radius` no mesmo lugar do sprite', () => {
        const schema = ParticleBillboardMaterial.schema;
        expect(schema.name).toBe('ParticleBillboardMaterial');
        expect(schema.stride).toBe(32);
        expect(schema.offsetOf('color')).toBe(0);
        expect(schema.offsetOf('radius')).toBe(PointSpriteMaterial.schema.offsetOf('radius'));
        expect(schema.offsetOf('aspect')).toBe(20);
        expect(schema.offsetOf('roughness')).toBe(24);
        expect(schema.offsetOf('cutoff')).toBe(28);
    });

    it('os valores padrão: cartão quadrado branco de 5 cm de meia-altura, recortado na meia opacidade', () => {
        const m = new ParticleBillboardMaterial();
        expect(m.data).toEqual({
            color: [1, 1, 1, 1],
            radius: 0.05,
            aspect: 1,
            roughness: 0.5,
            cutoff: 0.5,
        });
        expect(new ParticleBillboardMaterial({ aspect: 2, cutoff: 0 }).data.aspect).toBe(2);
    });

    it('só desenha corpos de partículas: sem pipeline de malha, na família dos pontos, com sombra', () => {
        const m = new ParticleBillboardMaterial();
        expect(m.getPipelineDescriptors()).toHaveLength(0);
        expect(m.drawsParticles).toBe(true);
        expect(m.family).toBe('points');
        expect(m.castsShadow).toBe(true);
    });

    it('o desenho declarado: o shader do cartão, o pool dele, o tamanho girado para o recorte e a função `material`', () => {
        const draw = new ParticleBillboardMaterial().particleDraw;
        expect(draw.schema).toBe(ParticleBillboardMaterial.schema);
        expect(draw.materialFunction).toBe(true);
        const look = particleAttributes().look;
        const shader = draw.shader(look);
        // O mesmo layout dá o mesmo módulo (memorizado).
        expect(draw.shader(look)).toBe(shader);
        expect(shader.source).toContain('material_eval(');
        expect(shader.source).toContain('particle_look_rotation(');
        // O recorte cobre a meia-diagonal do retângulo girado.
        expect(draw.bounds.source).toContain('length(vec2f(materials[slot].aspect, 1.0))');
    });

    it('o sprite declara o desenho dele, sem função `material`; o material de malha não declara nenhum', () => {
        const sprite = new PointSpriteMaterial().particleDraw;
        expect(sprite.name).toBe('particle_sprite');
        expect(sprite.materialFunction).toBe(false);
        expect(sprite.bounds.source).toContain('return 1.0;');
        expect(new StandardMaterial().particleDraw).toBeUndefined();
    });
});
