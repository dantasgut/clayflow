import { describe, expect, it } from 'vitest';
import { renderScene } from '../../../../presentation/flows/__tests__/helpers/renderHarness';
import { EnvironmentMap } from '../EnvironmentMap';
import { EnvironmentFlow } from '../EnvironmentFlow';
import { ENVIRONMENT_BASE_SIZE, ENVIRONMENT_LIGHT_SIZE } from '../shaders';

// A imagem do mundo como fonte de luz (spec 042, T055): os descritores da luz preparada, as contribuições só com a luz
// ligada e preparada, e a preparação gravada uma vez por imagem.

function image(): EnvironmentMap {
    return new EnvironmentMap({ width: 4, height: 2, pixels: new Float32Array(4 * 2 * 4).fill(1) });
}

/** O valor de uma meia precisão normal. */
function halfValue(h: number): number {
    return (1 + (h & 0x3ff) / 1024) * 2 ** (((h >> 10) & 0x1f) - 15);
}

const prefilter = (computes: readonly string[]): string[] =>
    computes.filter((c) => c.startsWith('EnvironmentFlow'));

describe('EnvironmentMap como fonte de luz (spec 042, T055)', () => {
    it('descritores: a base e as faixas da luz, rgba16float, alocadas a pedido', () => {
        const byId = new Map(
            image()
                .getDescriptors()
                .map((d) => [d.id, d]),
        );
        expect(byId.get('base')).toMatchObject({
            role: 'storage-texture',
            allocation: 'onDemand',
            textureShape: {
                format: 'rgba16float',
                width: ENVIRONMENT_BASE_SIZE[0],
                height: ENVIRONMENT_BASE_SIZE[1],
            },
        });
        expect(byId.get('light')).toMatchObject({
            role: 'storage-texture',
            allocation: 'onDemand',
            textureShape: {
                format: 'rgba16float',
                width: ENVIRONMENT_LIGHT_SIZE[0],
                height: ENVIRONMENT_LIGHT_SIZE[1],
            },
        });
    });

    it('a imagem acima da meia precisão é guardada com escala; a que cabe, sem (spec 042, T058)', () => {
        expect(image().data.scale).toBe(1);
        const pixels = new Float32Array(4 * 2 * 4).fill(1);
        pixels[0] = 655040;
        // O canal alfa não conta para a escala.
        pixels[3] = 1e9;
        const map = new EnvironmentMap({ width: 4, height: 2, pixels });
        expect(map.data.scale).toBeCloseTo(10, 6);
        // O maior texel fica no topo da meia precisão (0x7bff) e os demais divididos pela escala.
        expect(map.image[0]).toBe(0x7bff);
        expect(halfValue(map.image[1]!)).toBeCloseTo(0.1, 4);
    });

    it('a luz nas superfícies só entra ligada e com as faixas gravadas', () => {
        const map = image();
        const built = (): string[] =>
            map
                .getSceneContributions()
                .filter((c) => c.build(() => undefined) !== undefined)
                .map((c) => c.point.name)
                .sort();
        expect(built()).toEqual(['scene_background', 'scene_environment']);
        map.setAmbient(true);
        expect(built()).toEqual(['scene_background', 'scene_environment']);
        map.setPrepared(true);
        expect(built()).toEqual([
            'scene_ambient',
            'scene_ambient_lighting',
            'scene_background',
            'scene_direct_lighting',
            'scene_environment',
        ]);
        map.setAmbient(false);
        expect(built()).toEqual(['scene_background', 'scene_environment']);
    });

    it('o estágio grava a base e as faixas uma vez por imagem e marca a imagem; desligada, nada', async () => {
        const s = await renderScene();
        s.scene.flows.register((ctx) => new EnvironmentFlow(ctx), {
            type: 'environment',
            phase: 'shadow',
        });
        const map = image();
        s.scene.world.insert(map);
        s.step();
        s.step();
        expect(prefilter(s.computes())).toEqual([]);
        expect(map.prepared).toBe(false);
        map.setAmbient(true);
        const seen: string[] = [];
        for (let k = 0; k < 6; k++) {
            s.step();
            seen.push(...prefilter(s.computes()));
        }
        expect(seen).toEqual(['EnvironmentFlow.base', 'EnvironmentFlow.light']);
        expect(map.prepared).toBe(true);
        s.step();
        expect(prefilter(s.computes())).toEqual([]);
    });
});
