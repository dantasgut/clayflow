/**
 * Os materiais de desenho das partículas da fase C da spec 047 (T038, T040, T041): o que cada um declara ao estágio que
 * desenha os corpos de partículas, e os valores e os limites deles.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry } from '../../geometry/BoxGeometry';
import { ParticleBillboardMaterial } from '../ParticleBillboardMaterial';
import { ParticleMeshMaterial } from '../ParticleMeshMaterial';
import { ParticleTrailMaterial } from '../ParticleTrailMaterial';
import { ParticleTransparentMaterial } from '../ParticleTransparentMaterial';
import { PointSpriteMaterial } from '../PointSpriteMaterial';
import { StandardMaterial } from '../StandardMaterial';

describe('ParticleTransparentMaterial (spec 047, T038)', () => {
    it('é o cartão misturado: o mesmo pool e shader, sem recorte, sem sombra por padrão', () => {
        const m = new ParticleTransparentMaterial({ color: [1, 1, 1, 0.5] });
        const card = new ParticleBillboardMaterial();
        expect(ParticleTransparentMaterial.schema).toBe(ParticleBillboardMaterial.schema);
        expect(m.data.cutoff).toBe(0);
        expect(m.castsShadow).toBe(false);
        expect(m.particleDraw.transparent).toBe(true);
        expect(card.particleDraw.transparent).toBe(false);
        expect(m.particleDraw.shader).toBe(card.particleDraw.shader);
        expect(m.particleDraw.name).not.toBe(card.particleDraw.name);
    });
});

describe('ParticleMeshMaterial (spec 047, T040)', () => {
    it('o pool em 32 bytes com `radius` no lugar do raio do sprite e o raio da esfera que envolve a malha', () => {
        const schema = ParticleMeshMaterial.schema;
        expect(schema.stride).toBe(32);
        expect(schema.offsetOf('radius')).toBe(16);
        expect(schema.offsetOf('bound')).toBe(28);
        const cube = new BoxGeometry({ size: [2, 2, 2] });
        expect(new ParticleMeshMaterial({ geometry: cube }).data.bound).toBeCloseTo(
            Math.sqrt(3),
            6,
        );
        expect(new ParticleMeshMaterial({ geometry: cube, boundingRadius: 5 }).data.bound).toBe(5);
    });

    it('declara a malha ao desenho e o recorte pela escala vezes o raio dela', () => {
        const cube = new BoxGeometry();
        const m = new ParticleMeshMaterial({ geometry: cube, radius: 0.2, metallic: 1 });
        expect(m.data).toMatchObject({ radius: 0.2, roughness: 0.5, metallic: 1 });
        expect(m.particleDraw.geometry).toBe(cube);
        expect(m.particleDraw.materialFunction).toBe(true);
        expect(m.particleDraw.bounds.source).toContain('materials[slot].bound');
        expect(m.getPipelineDescriptors()).toHaveLength(0);
        expect(m.family).toBe('points');
    });
});

describe('ParticleTrailMaterial (spec 047, T041)', () => {
    it('os valores padrão e o intervalo entre os pontos pela duração', () => {
        const m = new ParticleTrailMaterial();
        expect(m.data).toEqual({
            color: [1, 1, 1, 1],
            radius: 0.02,
            duration: 0.5,
            emission: 0,
            reach: 2,
        });
        expect(m.points).toBe(16);
        const trail = m.particleDraw.trail!;
        expect(trail.points).toBe(16);
        expect(trail.interval()).toBeCloseTo(0.5 / 15, 9);
        // A duração muda em execução: o intervalo acompanha.
        m.data.duration = 3;
        expect(trail.interval()).toBeCloseTo(0.2, 9);
    });

    it('os pontos: inteiro de 2 a 64', () => {
        expect(new ParticleTrailMaterial({ points: 2 }).points).toBe(2);
        expect(() => new ParticleTrailMaterial({ points: 1 })).toThrow(RangeError);
        expect(() => new ParticleTrailMaterial({ points: 65 })).toThrow(RangeError);
        expect(() => new ParticleTrailMaterial({ points: 2.5 })).toThrow(RangeError);
    });

    it('o recorte cobre o alcance da fita atrás da partícula', () => {
        const m = new ParticleTrailMaterial();
        expect(m.particleDraw.bounds.source).toContain('materials[slot].reach');
        expect(m.particleDraw.materialFunction).toBe(false);
        expect(m.getPipelineDescriptors()).toHaveLength(0);
    });
});

describe('a esfera de cada partícula para a sombra e para os raios (spec 047, T042)', () => {
    it('o sprite: o raio dele; o cartão: a esfera de mesma área de frente; a malha: a que a envolve; o rastro: a cabeça', () => {
        expect(new PointSpriteMaterial({ radius: 0.1 }).particleOccluder.radius).toBe(0.1);
        expect(
            new ParticleBillboardMaterial({ radius: 0.2, aspect: 4 }).particleOccluder?.radius,
        ).toBeCloseTo(0.4, 9);
        const cube = new BoxGeometry({ size: [2, 2, 2] });
        expect(
            new ParticleMeshMaterial({ geometry: cube, radius: 0.5 }).particleOccluder.radius,
        ).toBeCloseTo(0.5 * Math.sqrt(3), 6);
        const trail = new ParticleTrailMaterial({ radius: 0.03, color: [1, 0, 0, 1] });
        expect(trail.particleOccluder).toEqual({ radius: 0.03, color: [1, 0, 0, 1] });
    });

    it('o transparente e o material de malha comum não têm esfera; o rastro e o transparente não projetam por padrão', () => {
        expect(new ParticleTransparentMaterial().particleOccluder).toBeUndefined();
        expect(new StandardMaterial().particleOccluder).toBeUndefined();
        expect(new ParticleTrailMaterial().castsShadow).toBe(false);
        expect(new ParticleTransparentMaterial().castsShadow).toBe(false);
        expect(new ParticleBillboardMaterial().castsShadow).toBe(true);
        expect(new ParticleMeshMaterial({ geometry: new BoxGeometry() }).castsShadow).toBe(true);
    });
});
