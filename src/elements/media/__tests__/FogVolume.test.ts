import { describe, expect, it } from 'vitest';
import { renderScene } from '../../../presentation/flows/__tests__/helpers/renderHarness';
import { registerPresentationDefaults } from '../../../presentation/flows/defaults';
import { composeWgsl } from '../../../scene/shaders/composeWgsl';
import { BoxGeometry } from '../../geometry/BoxGeometry';
import { StandardMaterial } from '../../material/StandardMaterial';
import {
    rayMediaScatterPoint,
    rayMediaTransmittancePoint,
    rayVolumeScatterPoint,
    rayVolumeTransmittancePoint,
} from '../../raytrace/points';
import { Camera } from '../../scene/Camera';
import { DirectionalLight } from '../../scene/DirectionalLight';
import { lightTransmissionPoint, lightVolumeVisibilityPoint } from '../../scene/points/lighting';
import {
    sceneFogPoint,
    sceneNearFogPoint,
    sceneNearMediumDepthPoint,
} from '../../scene/points/media';
import { Transform } from '../../scene/Transform';
import { DensityFunction } from '../../extension/DensityFunction';
import { FogVolume } from '../FogVolume';
import { Froxels } from '../Froxels';
import { FOG_DENSITY, FOG_SHAPE, FROXEL_GRID } from '../schemas';
import {
    froxelAmbient,
    froxelInject,
    froxelIntegrate,
    froxelResolve,
    mediaLookup,
} from '../shaders';

// Névoa volumétrica (spec 033, T055): a validação do `FogVolume` (forma, densidade constante, por função, por grafo ou
// por grade, albedo, anisotropia, emissão), as contribuições dos `Froxels` só com névoa (`scene_fog`,
// `ray_volume_transmittance`, `light_transmission`), os kernels montando e o estágio gravando um passe por quadro sem
// recompilar ao mudar valores.

const NOISE =
    'fn density_fn(w: WorldPoint, time: f32, data: DensityFnParams) -> f32 { let p = world_point_value(w); return 0.5 + 0.5 * sin(p.x * data.k + time); }';

describe('FogVolume (spec 033, T055)', () => {
    it('valores: forma, densidade constante, albedo, anisotropia, emissão, borda', () => {
        const fog = new FogVolume({
            shape: { box: [20, 6, 20] },
            center: [0, 3, 0],
            density: 0.05,
            albedo: [0.95, 0.9, 0.8],
            anisotropy: 0.6,
            emission: [0.1, 0, 0],
            edge: 0.5,
        });
        expect(fog.data.shape).toBe(FOG_SHAPE.box);
        expect(fog.data.density).toBe(FOG_DENSITY.constant);
        expect(fog.data.extent).toEqual([10, 3, 10]);
        expect(fog.data.extinction).toBe(0.05);
        expect(fog.getDescriptors()).toEqual([]);
        const sphere = new FogVolume({ shape: { sphere: 2 } });
        expect(sphere.data.shape).toBe(FOG_SHAPE.sphere);
        expect(sphere.data.extent).toEqual([2, 2, 2]);
    });

    it('validação dos intervalos', () => {
        expect(() => new FogVolume({ density: -1 })).toThrow(/extinção/);
        expect(() => new FogVolume({ albedo: [1.2, 0, 0] })).toThrow(/albedo/);
        expect(() => new FogVolume({ anisotropy: 1 })).toThrow(/anisotropia/);
        expect(() => new FogVolume({ emission: [-1, 0, 0] })).toThrow(/emissão/);
        expect(() => new FogVolume({ shape: { sphere: 0 } })).toThrow(/medidas/);
        expect(() => new FogVolume({ edge: -0.1 })).toThrow(/borda/);
        expect(
            () => new FogVolume({ density: { grid: { size: [2, 2, 2], values: [1, 2] } } }),
        ).toThrow(/pede 8 valores/);
    });

    it('densidade por função (código) e por grade: a função anexada, a grade como descritor', () => {
        const fog = new FogVolume({
            density: { code: NOISE, params: { k: 'f32' }, values: { k: 3 } },
            extinction: 0.2,
        });
        expect(fog.data.density).toBe(FOG_DENSITY.function);
        expect(fog.data.extinction).toBe(0.2);
        expect(fog.densityFunction).toBeInstanceOf(DensityFunction);
        expect(fog.densityFunction!.values.k).toBe(3);
        expect(
            () => new DensityFunction({ code: 'fn density_fn(p: vec3f) -> f32 { return 1.0; }' }),
        ).toThrow(/fog_density/);
        const values = Array.from({ length: 27 }, (_, i) => i / 27);
        const grid = new FogVolume({ density: { grid: { size: [3, 3, 3], values } } });
        expect(grid.data.density).toBe(FOG_DENSITY.grid);
        expect(grid.getDescriptors()).toMatchObject([
            { id: 'grid', role: 'storage-rw', count: 27 },
        ]);
    });

    it('a grade com temperatura e cor (spec 047, T048): cinco palavras por célula, vazia para quem a escreve na GPU', () => {
        const values = Array.from({ length: 8 }, (_, i) => i);
        const temperature = values.map((v) => 300 + 100 * v);
        const color = values.flatMap((v) => [v / 8, 0.5, 1]);
        const fog = new FogVolume({
            density: { grid: { size: [2, 2, 2], values, temperature, color } },
            incandescence: 3,
        });
        expect(fog.data.gridWords).toBe(5);
        expect(fog.data.incandescence).toBe(3);
        expect(fog.getDescriptors()).toMatchObject([{ id: 'grid', count: 40 }]);
        // A célula 3: densidade, temperatura, cor.
        expect([...fog.data.grid.subarray(15, 20)]).toEqual([3, 600, 3 / 8, 0.5, 1]);
        // Só a temperatura: a cor branca. Sem valores: a grade vazia do tamanho pedido.
        const warm = new FogVolume({ density: { grid: { size: [2, 2, 2], temperature } } });
        expect([...warm.data.grid.subarray(5, 10)]).toEqual([0, 400, 1, 1, 1]);
        const empty = new FogVolume({ density: { grid: { size: [3, 2, 2], full: true } } });
        expect(empty.data.grid).toHaveLength(60);
        expect(empty.data.grid[4]).toBe(1);
        const plain = new FogVolume({ density: { grid: { size: [3, 2, 2] } } });
        expect(plain.data.gridWords).toBe(1);
        expect(plain.data.grid).toHaveLength(12);
        // Os tamanhos das listas são conferidos, e a incandescência não pode ser negativa.
        expect(
            () => new FogVolume({ density: { grid: { size: [2, 2, 2], temperature: [1, 2] } } }),
        ).toThrow(/temperaturas/);
        expect(
            () => new FogVolume({ density: { grid: { size: [2, 2, 2], color: values } } }),
        ).toThrow(/cores/);
        expect(() => new FogVolume({ incandescence: -1 })).toThrow(/incandescência/);
    });

    it('Froxels: descritores (grade 160 × 90 × 128) e contribuições só com névoa', () => {
        const froxels = new Froxels();
        const descriptors = froxels.getDescriptors();
        expect(descriptors.map((d) => d.id)).toEqual([
            'params',
            'media',
            'scatter',
            'current',
            'history',
            'reach',
            'dispatch',
            'reachMax',
            'open',
            'ambient',
            'sampler',
            'frameParams',
            'frame',
        ]);
        expect(descriptors[2]!.textureShape).toMatchObject({
            dimension: '3d',
            width: FROXEL_GRID[0],
            height: FROXEL_GRID[1],
            depthOrArrayLayers: FROXEL_GRID[2],
        });
        expect(FROXEL_GRID).toEqual([160, 90, 128]);
        const contributions = froxels.getSceneContributions();
        expect(contributions.map((c) => c.point)).toEqual([
            sceneFogPoint,
            sceneNearFogPoint,
            rayVolumeTransmittancePoint,
            rayMediaTransmittancePoint,
            rayVolumeScatterPoint,
            rayMediaScatterPoint,
            lightTransmissionPoint,
            lightVolumeVisibilityPoint,
            sceneNearMediumDepthPoint,
        ]);
        expect(contributions.map((c) => c.build(() => undefined))).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
        ]);
        froxels.setActive(true);
        const modules = contributions.map((c) => c.build(() => undefined)!);
        expect(composeWgsl(modules[0]!).spec.source).toContain(
            'fn scene_fog(p: vec3f) -> SceneFog',
        );
        // Os meios perto da câmera (spec 041, R21): a mesma leitura; sem o meio contínuo na grade, alcance 0.
        expect(composeWgsl(modules[1]!).spec.source).toContain(
            'fn scene_near_fog(p: vec3f) -> SceneNearFog',
        );
        expect(composeWgsl(modules[2]!).spec.source).toContain(
            'fn ray_volume_transmittance(origin: vec3f, dir: vec3f, t_max: f32, time: f32) -> vec3f',
        );
        // O espalhamento nos raios (T058): a amostra no trecho com o peso, o albedo e a anisotropia.
        // Só a névoa, para a pilha da refração (T075): a transmitância dos volumes de névoa, sem os da cena.
        expect(composeWgsl(modules[3]!).spec.source).toContain(
            'fn ray_media_transmittance(origin: vec3f, dir: vec3f, t_max: f32) -> vec3f',
        );
        expect(composeWgsl(modules[4]!).spec.source).toContain(
            'fn ray_volume_scatter(p: vec3f) -> RayVolumeScatter',
        );
        // O mesmo só da névoa, para quem espalha no meio próprio (spec 042, T090).
        expect(composeWgsl(modules[5]!).spec.source).toContain(
            'fn ray_media_scatter(p: vec3f) -> RayVolumeScatter',
        );
        expect(composeWgsl(modules[6]!).spec.source).toContain(
            'fn light_transmission(light: u32, p: vec3f) -> vec3f',
        );
        // Até onde a grade integra o meio contínuo no quadro (spec 041, T074): só com ele na grade.
        expect(contributions[8]!.build(() => undefined)).toBeUndefined();
        froxels.setMedium(true);
        expect(composeWgsl(contributions[8]!.build(() => undefined)!).spec.source).toContain(
            'fn scene_near_medium_depth(camera: u32) -> f32',
        );
        froxels.setMedium(false);
        // Com uma função de densidade: a composição troca a pronta pelo `switch`.
        const fn = new DensityFunction({ code: NOISE, params: { k: 'f32' } });
        froxels.setDensityFunctions([fn.composite!]);
        const withFn = composeWgsl(contributions[2]!.build(() => undefined)!).spec.source;
        expect(withFn).toContain(`case 1u: { return ${fn.composite!.functionName}(`);
    });

    it('kernels: injeção, acúmulo, integração e a leitura montam (o histórico é um canal: sem paridade)', () => {
        for (const m of [
            froxelAmbient,
            froxelInject,
            froxelResolve,
            froxelIntegrate,
            mediaLookup,
        ]) {
            expect(() => composeWgsl(m)).not.toThrow();
        }
        const inject = composeWgsl(froxelInject).spec.source;
        expect(inject).toContain('fn froxel_inject_main(');
        expect(inject).toContain('light_visibility(l, p, vec3f(0.0))');
        // A luz ambiente vem da grade grossa (o kernel dela consulta `scene_ambient`).
        expect(inject).toContain('textureSampleLevel(froxel_ambient');
        expect(composeWgsl(froxelAmbient).spec.source).toContain('scene_ambient(p)');
        // O acúmulo recorta o histórico reprojetado pela vizinhança do quadro antes de misturar (T058).
        const resolve = composeWgsl(froxelResolve).spec.source;
        expect(resolve).toContain(
            'let clipped = clamp(history, max(mean - FROXEL_CLIP * sd, vec4f(0.0)), mean + FROXEL_CLIP * sd);',
        );
        expect(resolve).toContain('textureStore(froxel_history_out, cell, out);');
    });

    it('o estágio: um passe por quadro com névoa, sem recompilar ao mudar valores; sem névoa, nada', async () => {
        const s = await renderScene();
        registerPresentationDefaults(s.scene.flows, {
            world: s.scene.world,
            events: s.scene.events,
        });
        const world = s.scene.world;
        world.insert(new Camera().add(new Transform({ position: [0, 1, 5, 1] })));
        world.insert(new DirectionalLight({ direction: [0, -1, 0, 0] }));
        world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
        s.step();
        expect(s.computes().filter((c) => c === 'FroxelFlow')).toHaveLength(0);
        const fog = new FogVolume({ density: 0.1 });
        world.insert(fog);
        s.step();
        s.step();
        expect(s.computes().filter((c) => c === 'FroxelFlow')).toHaveLength(1);
        const froxels = world.findResource(Froxels.schema, Froxels)!;
        expect(froxels.data.active).toBe(1);
        const revision = froxels.data.revision;
        fog.data.extinction = 0.3;
        fog.data.albedo = [0.5, 0.5, 0.5];
        s.step();
        expect(froxels.data.revision).toBe(revision);
        expect(s.core.readback).not.toHaveBeenCalled();
        world.remove(fog);
        s.step();
        expect(s.computes().filter((c) => c === 'FroxelFlow')).toHaveLength(0);
        expect(froxels.data.active).toBe(0);
    });
});
