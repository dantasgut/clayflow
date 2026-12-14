/**
 * Spec 010: partículas secundárias (spray, espuma, bolhas) — Resource com a nuvem de pontos e o material, validação, e o
 * `DiffuseFlow` gerando e atualizando só com fluido na cena.
 */
import { describe, expect, it } from 'vitest';
import {
    renderScene,
    withCollisionScene,
} from '../../../presentation/flows/__tests__/helpers/renderHarness';
import { PointCloudGeometry } from '../../geometry/PointCloudGeometry';
import { DiffuseMaterial } from '../../material/DiffuseMaterial';
import { FluidBody } from '../../physics/bodies/FluidBody';
import { Transform } from '../../scene/Transform';
import { DiffuseFlow } from '../DiffuseFlow';
import { DiffuseParticleSchema } from '../DiffuseSchemas';
import { DiffuseParticles } from '../DiffuseParticles';

function fluid(): FluidBody {
    return new FluidBody({ algorithm: 'PBF', position: [0, 0, 0, 0.05, 0, 0, 0, 0.05, 0] });
}

describe('DiffuseParticles (spec 010)', () => {
    it('o sistema delas em pool (spec 047), com a nuvem de pontos, o material e o Transform anexados', () => {
        const d = new DiffuseParticles({ source: fluid(), maxParticles: 1024 });
        expect(d.getDescriptors()).toEqual([]);
        expect(d.attached).toContain(d.system);
        expect(d.system.particleSchema).toBe(DiffuseParticleSchema);
        expect(d.system.count).toBe(1024);
        const ids = d.system.getDescriptors().map((x) => x.id);
        expect(ids).toEqual(['body', 'life', 'ring']);
        expect(d.attached.some((r) => r instanceof PointCloudGeometry)).toBe(true);
        expect(d.attached.some((r) => r instanceof DiffuseMaterial)).toBe(true);
        expect(d.attached.some((r) => r instanceof Transform)).toBe(true);
        expect(d.data.trappedAir).toEqual([5, 20]);
    });

    it('validação: capacidade, faixas e valores não negativos', () => {
        const source = fluid();
        expect(() => new DiffuseParticles({ source, maxParticles: 0 })).toThrow(/maxParticles/);
        expect(() => new DiffuseParticles({ source, trappedAir: [5, 5] })).toThrow(/faixa/);
        expect(() => new DiffuseParticles({ source, airDrag: -1 })).toThrow(/airDrag/);
    });

    it('DiffuseFlow: busca de vizinhos, geração e um passo por passo fixo com o fluido na cena', async () => {
        const s = await renderScene();
        withCollisionScene(s.scene);
        s.scene.flows.register((ctx) => new DiffuseFlow(ctx), {
            type: 'diffuse',
            phase: 'physics',
            priority: -50,
        });
        const water = fluid();
        s.scene.world.insert(water);
        s.scene.world.insert(new DiffuseParticles({ source: water, maxParticles: 256 }));
        s.step();
        s.step();
        const labels = s.computes();
        for (const l of [
            'DiffuseFlow.normals',
            'DiffuseFlow.potential',
            'DiffuseFlow.spawn',
            'DiffuseFlow.head',
            'DiffuseFlow.update',
            'DiffuseFlow.collide',
        ])
            expect(labels).toContain(l);
    });
});
