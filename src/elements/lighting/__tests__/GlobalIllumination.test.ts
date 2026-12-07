import { describe, expect, it, vi } from 'vitest';
import { composeWgsl } from '../../../scene/shaders/composeWgsl';
import { discOf, renderScene } from '../../../presentation/flows/__tests__/helpers/renderHarness';
import { registerPresentationDefaults } from '../../../presentation/flows/defaults';
import { BoxGeometry } from '../../geometry/BoxGeometry';
import { StandardMaterial } from '../../material/StandardMaterial';
import { RayScene } from '../../raytrace/RayScene';
import { Camera } from '../../scene/Camera';
import { DirectionalLight } from '../../scene/DirectionalLight';
import { HemisphereLight } from '../../scene/HemisphereLight';
import { Transform } from '../../scene/Transform';
import { GI_PROFILE_DEFAULTS, GI_QUALITY, GlobalIllumination } from '../GlobalIllumination';
import { Renderer } from '../../render/Renderer';
import { screenTile } from '../ProbeFlow';
import { giFrame, giProbeTrace, giScreenTrace, giWaveDirect } from '../shaders';
import { refractionChain } from '../refraction/shaders';
import { hitShade } from '../../raytrace/hitShade';
import { MaterialFunction } from '../../extension/MaterialFunction';
import { GI_SCREEN_TILE_MIN } from '../schemas';

// Iluminação global (spec 033, T024): validação, qualidades, contribuição, troca do hemisfério por evento e o estágio
// das sondas gravando um passe por quadro.

describe('GlobalIllumination (spec 033, T024)', () => {
    it('valores padrão pela qualidade; validação dos intervalos', () => {
        const gi = new GlobalIllumination();
        expect(gi.data).toMatchObject({
            bounces: 3,
            raysPerProbe: 64,
            probeFraction: 0.125,
            cascades: 3,
            screenRays: 16,
            screenTile: 8,
            screenFraction: 0.5,
        });
        expect(() => new GlobalIllumination({ screenFraction: 0.3 })).toThrow(RangeError);
        expect(new GlobalIllumination({ quality: 'low' }).data.raysPerProbe).toBe(
            GI_QUALITY.low.raysPerProbe,
        );
        expect(() => new GlobalIllumination({ bounces: 0 })).toThrow(RangeError);
        expect(() => new GlobalIllumination({ bounces: 9 })).toThrow(RangeError);
        expect(() => new GlobalIllumination({ raysPerProbe: 100 })).toThrow(RangeError);
        expect(() => new GlobalIllumination({ probeFraction: 0 })).toThrow(RangeError);
        expect(() => new GlobalIllumination({ hysteresis: 0.5 })).toThrow(RangeError);
        expect(() => new GlobalIllumination({ cascades: 5 })).toThrow(RangeError);
        expect(() => new GlobalIllumination({ screenRays: 3 })).toThrow(RangeError);
        expect(() => new GlobalIllumination({ screenTile: 2 })).toThrow(RangeError);
        gi.quality = 'high';
        expect(gi.data.raysPerProbe).toBe(GI_QUALITY.high.raysPerProbe);
        expect(gi.data).toMatchObject({ screenGather: true, screenRays: 32, screenTile: 4 });
    });

    it('coleta final na tela: o ladrilho dobra a cada dobro da altura (a mesma resolução angular), nunca abaixo do menor', () => {
        expect(screenTile(4, 1080)).toBe(4);
        expect(screenTile(4, 480)).toBe(GI_SCREEN_TILE_MIN);
        expect(screenTile(4, 2160)).toBe(8);
        expect(screenTile(8, 4320)).toBe(32);
    });

    it('as funções `material` nos acertos fora dos raios das sondas: um kernel por função, nenhum seletor', () => {
        // Spec 039: o seletor composto (um `switch` por função, expandido no traçado) quebrava o compilador da Apple pelo
        // naga; cada função tem o kernel de material dela, e os kernels dos raios só gravam o acerto na onda.
        const fns = [
            'closure_diffuse(m.albedo.rgb, 0.0)',
            'closure_add(closure_diffuse(m.albedo.rgb, 0.0), closure_emission(vec3f(4.0), 1.0))',
        ].map((body) => {
            const f = new MaterialFunction({
                code: `fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> Closure {\n    return ${body};\n}`,
            });
            return { ...f.composite!, returnsClosure: f.returnsClosure };
        });
        for (const f of fns) {
            const source = composeWgsl(hitShade(f)).spec.source;
            expect(source).not.toContain('switch');
            expect(source.match(/\bmaterial_fn_[0-9a-f]+\(s, m,/g)).toHaveLength(1);
        }
        for (const kernel of [giProbeTrace, giScreenTrace]) {
            const source = composeWgsl(kernel).spec.source;
            expect(source).not.toMatch(/\bmaterial_fn_|\bray_hit_material\(|switch \(index\)/);
            expect(source).toContain('ray_wave_put_surface(');
        }
    });

    it('descritores: parâmetros, estado das sondas (só GPU), três atlas e o amostrador; contribui a scene_lighting', () => {
        const gi = new GlobalIllumination();
        const byId = new Map(gi.getDescriptors().map((d) => [d.id, d]));
        expect(byId.get('params')?.role).toBe('uniform');
        expect(byId.get('probes')).toMatchObject({ role: 'storage-rw', upload: 'never' });
        for (const id of ['irradiance', 'radiance', 'visibility'])
            expect(byId.get(id)).toMatchObject({
                role: 'storage-texture',
                textureShape: { format: 'rgba16float' },
            });
        // A normal das sondas de tela vai empacotada no w da textura de posição.
        expect(byId.has('screenNormal')).toBe(false);
        for (const id of ['screenProbe', 'screenIrradiance'])
            expect(byId.get(id)).toMatchObject({
                role: 'storage-texture',
                textureShape: { sizeFromCanvas: true, canvasDivisor: GI_SCREEN_TILE_MIN },
            });
        // A luz indireta no desenho e, para os meios participantes (R12), a radiância média.
        expect(gi.getSceneContributions().map((c) => c.point.name)).toEqual([
            'scene_indirect_lighting',
            'scene_ambient',
        ]);
    });

    it('com ela na cena, os estágios padrão desligam a luz do hemisfério (fica o ambiente dos raios) e garantem a RayScene; sem ela, a religam', async () => {
        const s = await renderScene();
        const defaults = registerPresentationDefaults(s.scene.flows, {
            world: s.scene.world,
            events: s.scene.events,
        });
        const world = s.scene.world;
        const inWorld = (r: object): boolean => world.entityIdOfResource(r as never) !== undefined;
        expect(inWorld(defaults.ambient)).toBe(true);
        expect(defaults.ambient.lighting).toBe(true);
        const gi = new GlobalIllumination();
        world.insert(gi);
        // O hemisfério fica como o céu e o chão que os raios veem ao escapar (spec 034): retirado, a refração e as sondas
        // viam preto fora da cena.
        expect(inWorld(defaults.ambient)).toBe(true);
        expect(defaults.ambient.lighting).toBe(false);
        expect(world.queryBySchemaName(RayScene.schema.name)).toHaveLength(1);
        world.remove(gi);
        expect(defaults.ambient.lighting).toBe(true);
        expect(world.queryBySchemaName(HemisphereLight.schema.name)).toHaveLength(1);
        // O hemisfério que a cena retirou fica fora: a entrada e a saída da GI não o devolvem.
        world.remove(defaults.ambient);
        const again = new GlobalIllumination();
        world.insert(again);
        expect(inWorld(defaults.ambient)).toBe(false);
        world.remove(again);
        expect(inWorld(defaults.ambient)).toBe(false);
    });

    it('os rebatimentos, as cascatas, o espaçamento e a coleta na tela vêm do renderizador quando a cena não os fixa (spec 042, T067)', () => {
        const renderer = new Renderer();
        const free = new GlobalIllumination();
        const fixed = new GlobalIllumination({
            bounces: 2,
            cascades: 1,
            probeSpacing: 0.25,
            screenGather: false,
        });
        const byQuality = new GlobalIllumination({ quality: 'low' });
        for (const gi of [free, fixed, byQuality]) renderer.adopt(gi);
        // O perfil traz os valores de antes: a cena sem nada fixado não muda.
        expect(free.data).toMatchObject(GI_PROFILE_DEFAULTS);
        expect(fixed.authored).toEqual(
            new Set(['bounces', 'cascades', 'probeSpacing', 'screenGather']),
        );

        renderer.globalIllumination.bounces = 5;
        renderer.globalIllumination.cascades = 2;
        renderer.globalIllumination.probeSpacing = 0.5;
        renderer.globalIllumination.screenGather = false;
        expect(free.data).toMatchObject({
            bounces: 5,
            cascades: 2,
            probeSpacing: 0.5,
            screenGather: false,
        });
        expect(fixed.data).toMatchObject({
            bounces: 2,
            cascades: 1,
            probeSpacing: 0.25,
            screenGather: false,
        });
        // A qualidade da autoria fixa só os valores da qualidade: os outros seguem o renderizador.
        expect(byQuality.data).toMatchObject({
            bounces: 5,
            cascades: 2,
            probeSpacing: 0.5,
            raysPerProbe: GI_QUALITY.low.raysPerProbe,
        });
        free.validate();
    });

    it('o kernel da luz direta é preparado com os orçamentos do transporte e de novo quando eles mudam (spec 042, T068)', async () => {
        // Arrange
        const s = await renderScene();
        const defaults = registerPresentationDefaults(s.scene.flows, {
            world: s.scene.world,
            events: s.scene.events,
        });
        const world = s.scene.world;
        world.insert(new Camera().add(new Transform({ position: [0, 1, 5, 1] })));
        world.insert(new DirectionalLight({ direction: [0, -1, 0, 0] }));
        world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
        world.insert(new GlobalIllumination());
        const direct = (): (Record<string, number> | undefined)[] =>
            s
                .creates()
                .filter(
                    (spec) =>
                        (spec as { entryPoint?: string }).entryPoint === 'gi_wave_direct_main',
                )
                .map((spec) => (spec as { constants?: Record<string, number> }).constants);
        s.step();
        s.step();
        expect(direct()).toEqual([
            { GI_SCATTER_SAMPLES: 1, RAY_EXACT_LIGHTS: 8, RAY_LIGHT_CANDIDATES: 8 },
        ]);

        // Act
        s.resetCounts();
        defaults.renderer.transport.lightCandidates = 4;
        defaults.renderer.transport.scatterSamples = 2;
        s.step();
        s.step();

        // Assert: um kernel novo com os valores novos; a luz direta continua rodando.
        expect(direct().at(-1)).toEqual({
            GI_SCATTER_SAMPLES: 2,
            RAY_EXACT_LIGHTS: 8,
            RAY_LIGHT_CANDIDATES: 4,
        });
        expect(s.computes()).toContain('ProbeFlow.direct');
    });

    it('os cinco orçamentos do transporte são constantes de preparação no WGSL, com os valores de antes', () => {
        const sources = [giWaveDirect, refractionChain].map((m) => composeWgsl(m).spec.source);
        expect(sources[0]).toContain('override GI_SCATTER_SAMPLES: u32 = 1u;');
        expect(sources[0]).toContain('override RAY_EXACT_LIGHTS: u32 = 8u;');
        expect(sources[0]).toContain('override RAY_LIGHT_CANDIDATES: u32 = 8u;');
        expect(sources[1]).toContain('override REFRACTION_CHAIN_SLOTS: u32 = 8u;');
        expect(sources[1]).toContain('override REFRACTION_SCATTER_STEPS: u32 = 4u;');
        expect(sources[1]).toContain('override RAY_LIGHT_CANDIDATES: u32 = 8u;');
        for (const source of sources)
            expect(source).not.toMatch(
                /const (RAY_EXACT_LIGHTS|RAY_LIGHT_CANDIDATES|REFRACTION_CHAIN_SLOTS|REFRACTION_SCATTER_STEPS|GI_SCATTER_SAMPLES)\b/,
            );
    });

    it('a GI e a sombra da cena seguem o renderizador dos estágios padrão; desligada nos caminhos de luz, nada roda (T079)', async () => {
        const s = await renderScene();
        const defaults = registerPresentationDefaults(s.scene.flows, {
            world: s.scene.world,
            events: s.scene.events,
        });
        const world = s.scene.world;
        const renderer = defaults.renderer;
        renderer.profile = 'low';
        world.insert(new Camera().add(new Transform({ position: [0, 1, 5, 1] })));
        const light = new DirectionalLight({ direction: [0, -1, 0, 0], castShadow: true });
        world.insert(light);
        world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
        const gi = new GlobalIllumination();
        world.insert(gi);
        expect(gi.data.raysPerProbe).toBe(GI_QUALITY.low.raysPerProbe);
        expect(light.shadowMap?.data).toMatchObject({ size: [1024, 1024], penumbraSamples: 4 });
        renderer.profile = 'medium';
        expect(gi.data.screenTile).toBe(GI_QUALITY.medium.screenTile);
        expect(light.shadowMap?.data.size).toEqual([2048, 2048]);
        renderer.lightPaths.globalIllumination = false;
        s.step();
        s.step();
        expect(s.computes().filter((c) => c === 'ProbeFlow.trace')).toHaveLength(0);
        renderer.lightPaths.globalIllumination = true;
        s.step();
        expect(s.computes().filter((c) => c === 'ProbeFlow.trace')).toHaveLength(1);
    });

    it('parada, a CPU não escreve nada (a contagem da série das sondas é o relógio da cena menos a base dela); a cena mudada reescreve os parâmetros e volta', async () => {
        // Arrange
        const s = await renderScene();
        registerPresentationDefaults(s.scene.flows, {
            world: s.scene.world,
            events: s.scene.events,
        });
        const world = s.scene.world;
        world.insert(new Camera().add(new Transform({ position: [0, 1, 5, 1] })));
        world.insert(new DirectionalLight({ direction: [0, -1, 0, 0] }));
        const box = new Transform();
        world.insert(new BoxGeometry().add(new StandardMaterial()).add(box));
        const gi = new GlobalIllumination();
        world.insert(gi);
        for (let i = 0; i < 6; i++) s.step();
        const calls = vi.mocked(s.core.write).mock.calls;
        let from = 0;
        const sizes = (): number[] =>
            calls
                .slice(from)
                .filter(([spec]) => discOf(spec).startsWith('params:GlobalIllumination'))
                .map(([, data]) => data.byteLength);
        const changed = (): number => gi.data.params[0]!.bounces![2]!;

        // Act
        from = calls.length;
        for (let i = 0; i < 4; i++) s.step();

        // Assert: nenhuma escrita — a base da contagem só é reescrita quando a série quebra ou pula um quadro.
        expect(sizes()).toEqual([]);
        // O preparo não roda (os passos do filtro, escritos com ele, não são regravados).
        expect(
            calls.slice(from).filter(([spec]) => discOf(spec).startsWith('gi_screen_filter_step')),
        ).toHaveLength(0);
        expect(s.scene.resourceSystem.readiness.pending).toEqual([]);
        expect(changed()).toBe(0);

        // Act: um objeto se move (o envio do pool das transformações marca a cena mudada por um quadro).
        box.data.position = [1, 0, 0, 1];
        s.step();
        const during = changed();
        s.step();

        // Assert
        expect(during).toBe(1);
        expect(changed()).toBe(0);
    });

    it('o kernel do quadro: o rodízio das sondas sem estourar 32 bits, igual a (quadros × atualizadas) mod sondas', () => {
        // Arrange: o espelho de `gi_frame_mulmod` (os produtos parciais em u32).
        const mulmod = (a: number, b: number, p: number): number => {
            const x = a % p;
            const y = b % p;
            const high = (Math.imul(x, y >>> 9) >>> 0) % p;
            return ((Math.imul(high, 512) >>> 0) + (Math.imul(x, y & 511) >>> 0)) % p;
        };
        const probes = 16 * 8 * 16 * 4;

        // Act + Assert
        for (const [frames, updated] of [
            [0, 512],
            [1, 512],
            [7, 1024],
            [123_456, 2048],
            [4_000_000_000, 8191],
        ] as const) {
            const exact = Number((BigInt(frames) * BigInt(updated)) % BigInt(probes));
            expect(mulmod(frames, updated, probes)).toBe(exact);
        }
        const common = giFrame.origin.requires.map((m) => m.source ?? '').join('\n');
        expect(common).toContain('return ((x * (y >> 9u)) % p * 512u + x * (y & 511u)) % p;');
        expect(common).toContain('let n = time.frame - g.rays.y;');
    });

    it('o estágio das sondas grava os passes das etapas uma vez por quadro (traçado, guia, traçado de tela, transmitância, sombreamento, luz direta, acúmulo, atlas, tela)', async () => {
        const s = await renderScene();
        registerPresentationDefaults(s.scene.flows, {
            world: s.scene.world,
            events: s.scene.events,
        });
        const world = s.scene.world;
        world.insert(new Camera().add(new Transform({ position: [0, 1, 5, 1] })));
        world.insert(new DirectionalLight({ direction: [0, -1, 0, 0] }));
        world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
        world.insert(new GlobalIllumination());
        s.step();
        s.step();
        expect(s.computes().filter((c) => c.startsWith('ProbeFlow.'))).toEqual([
            'ProbeFlow.frame',
            'ProbeFlow.change',
            'ProbeFlow.trace',
            'ProbeFlow.guide',
            'ProbeFlow.screenTrace',
            'ProbeFlow.through',
            'ProbeFlow.shade',
            'ProbeFlow.direct',
            'ProbeFlow.blend',
            'ProbeFlow.atlas',
            'ProbeFlow.screen',
        ]);
        expect(s.createdWhileRecording()).toBe(0);
        const gi = world
            .queryBySchemaName(GlobalIllumination.schema.name)
            .flatMap((id) => world.resourcesOf(id))
            .find((r) => r instanceof GlobalIllumination)!;
        // Cascatas centradas na câmera, na GPU (spec 042): a CPU só passa o espaçamento das sondas; o kernel põe o canto
        // de cada cascata meia grade antes da célula da câmera ativa.
        expect(gi.data.params[0].cascade0).toEqual([0, 0, 0, 1]);
        // Spec 044: a posição absoluta da câmera, em duas partes.
        expect(giFrame.camera.source).toContain(
            'gi_frame_write(cameras[active_camera.slot].block.xyz, cameras[active_camera.slot].origin.xyz);',
        );
        const common = giFrame.camera.requires.map((m) => m.source ?? '').join('\n');
        expect(common).toContain('g.cascade0 = gi_frame_corner(center, cell, 0u, half, spacing);');
        expect(common).toContain('g.extra = vec4f(g.extra.xyz, time.simulated);');
        gi.data.enabled = false;
        s.step();
        expect(s.computes().filter((c) => c === 'ProbeFlow.trace')).toHaveLength(0);
    });
});
