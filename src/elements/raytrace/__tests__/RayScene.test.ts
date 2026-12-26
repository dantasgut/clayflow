import { describe, expect, it } from 'vitest';
import { BoxGeometry } from '../../geometry/BoxGeometry';
import { SphereGeometry } from '../../geometry/SphereGeometry';
import { StandardMaterial } from '../../material/StandardMaterial';
import { Transform } from '../../scene/Transform';
import { Camera } from '../../scene/Camera';
import { CameraFlow } from '../../scene/flows/CameraFlow';
import { TransformFlow } from '../../scene/flows/TransformFlow';
import {
    renderScene,
    waterMaterial,
} from '../../../presentation/flows/__tests__/helpers/renderHarness';
import { RayScene } from '../RayScene';
import { RaySceneFlow } from '../RaySceneFlow';
import { RAY_WORDS } from '../schemas';
import { MaterialFunction } from '../../extension/MaterialFunction';
import { PointSpriteMaterial } from '../../material/PointSpriteMaterial';
import { FluidBody } from '../../physics/bodies/FluidBody';
import { composeWgsl } from '../../../scene/shaders/composeWgsl';
import { giProbeTrace } from '../../lighting/shaders';
import { hitShade } from '../hitShade';

// Estrutura de raios (spec 033, T007): descritores, uma hierarquia de baixo por conteúdo de geometria, construção uma
// vez, hierarquia de cima a cada quadro, crescimento das capacidades.

type Harness = Awaited<ReturnType<typeof renderScene>> & { flow: () => RaySceneFlow };

/** A estrutura de cima fica no referencial da câmera ativa (spec 044): a cena tem uma. */
function withCamera(s: Awaited<ReturnType<typeof renderScene>>): void {
    s.scene.flows.register((ctx) => new TransformFlow(ctx), {
        type: 'transform',
        phase: 'transform',
    });
    s.scene.flows.register((ctx) => new CameraFlow(ctx), { type: 'camera', phase: 'transform' });
    s.scene.world.insert(new Camera().add(new Transform({ position: [0, 0, 10, 1] })));
}

async function sceneWith(count: number, shared = true): Promise<Harness> {
    const s = await renderScene();
    withCamera(s);
    let flow: RaySceneFlow | undefined;
    s.scene.flows.register((ctx) => (flow = new RaySceneFlow(ctx)), {
        type: 'rayScene',
        phase: 'transform',
    });
    s.scene.world.insert(new RayScene());
    for (let i = 0; i < count; i++) {
        const geometry = shared
            ? new BoxGeometry()
            : new BoxGeometry({ size: [1 + i * 0.01, 1, 1] });
        s.scene.world.insert(
            geometry.add(new StandardMaterial()).add(new Transform({ position: [i * 3, 0, 0, 1] })),
        );
    }
    return { ...s, flow: () => flow! };
}

const count = (labels: readonly string[], label: string): number =>
    labels.filter((l) => l === label).length;

describe('RayScene e RaySceneFlow (spec 033, T007)', () => {
    it('descritores: o uniform da estrutura e os dois pools de palavras, escritos só pela GPU', () => {
        const scene = new RayScene();
        const byId = new Map(scene.getDescriptors().map((d) => [d.id, d]));
        expect(byId.get('info')).toMatchObject({ role: 'uniform' });
        for (const id of ['geometry', 'bvh']) {
            expect(byId.get(id)).toMatchObject({
                storage: 'pool',
                upload: 'never',
                role: 'storage-rw',
            });
        }
        const d = scene.data;
        expect(byId.get('bvh')?.count).toBe(
            RAY_WORDS.node * d.nodes + RAY_WORDS.blas * d.blas + RAY_WORDS.instance * d.instances,
        );
        expect(byId.get('geometry')?.count).toBe(
            RAY_WORDS.vertex * d.vertices
                + RAY_WORDS.triangle * d.triangles
                + RAY_WORDS.sphere * d.spheres,
        );
    });

    it('reserve cresce por potências de dois e só quando passa da capacidade', () => {
        const scene = new RayScene();
        const before = scene.data.triangles;
        expect(
            scene.reserve({
                vertices: 1,
                triangles: before,
                spheres: 1,
                nodes: 1,
                blas: 1,
                instances: 1,
            }),
        ).toBe(false);
        expect(
            scene.reserve({
                vertices: 1,
                triangles: before + 1,
                spheres: 1,
                nodes: 1,
                blas: 1,
                instances: 1,
            }),
        ).toBe(true);
        expect(scene.data.triangles).toBe(before * 2);
    });

    it('conteúdo compartilhado: uma hierarquia de baixo construída uma vez; a de cima a cada quadro', async () => {
        const s = await sceneWith(3);
        s.step();
        // Um passe para as hierarquias de baixo e um para a de cima.
        expect(count(s.computes(), 'RaySceneFlow.blas')).toBe(1);
        expect(count(s.computes(), 'RaySceneFlow.tlas')).toBe(1);
        expect(s.flow().lastFrame).toMatchObject({
            built: 1,
            refit: 0,
            instances: 3,
            tlasRebuilt: true,
        });
        s.step();
        // Malha parada: nada de baixo é refeito; a de cima acompanha as matrizes.
        expect(count(s.computes(), 'RaySceneFlow.blas')).toBe(0);
        expect(count(s.computes(), 'RaySceneFlow.tlas')).toBe(1);
        expect(s.flow().lastFrame).toMatchObject({
            built: 0,
            refit: 0,
            instances: 3,
            tlasRebuilt: false,
        });
        expect(s.createdWhileRecording()).toBe(0);
    });

    it('conteúdos diferentes: uma hierarquia por conteúdo; uma entidade nova constrói só a sua', async () => {
        const s = await sceneWith(2, false);
        s.step();
        expect(s.flow().lastFrame.built).toBe(2);
        s.scene.world.insert(
            new BoxGeometry({ size: [7, 1, 1] }).add(new StandardMaterial()).add(new Transform()),
        );
        s.step();
        expect(s.flow().lastFrame.built).toBe(1);
    });

    it('corpos de sprites: esferas reajustadas a cada quadro, topologia nova a cada 8; a água fica de fora', async () => {
        const s = await sceneWith(1);
        const sprites = new FluidBody({
            algorithm: 'SPH',
            position: [0, 0, 0, 0.1, 0, 0, 0.2, 0, 0],
        }).add(new PointSpriteMaterial({ radius: 0.05, color: [1, 0.5, 0.25, 1] }));
        s.scene.world.insert(sprites);
        s.scene.world.insert(
            new FluidBody({ algorithm: 'SPH', position: [5, 0, 0] }).add(waterMaterial()),
        );
        s.step();
        // A caixa e as esferas construídas; a água não entra.
        expect(s.flow().lastFrame).toMatchObject({ built: 2, refit: 0, instances: 2 });
        const ray = s.scene.world.findResource(RayScene.schema, RayScene)!;
        expect(ray.data.spheres).toBeGreaterThanOrEqual(3);
        const frames = Array.from({ length: 9 }, () => {
            s.step();
            return { ...s.flow().lastFrame };
        });
        // Partículas andam: reajuste por quadro; a cada 8 reajustes, a topologia de novo.
        expect(frames.slice(0, 8).every((f) => f.built === 0 && f.refit === 1)).toBe(true);
        expect(frames[8]).toMatchObject({ built: 1, refit: 0 });
        s.scene.world.remove(sprites);
        s.step();
        expect(s.flow().lastFrame).toMatchObject({ built: 0, refit: 0, instances: 1 });
        expect(s.createdWhileRecording()).toBe(0);
    });

    it('a malha desenhada como sprites entra como esferas (uma por vértice) quando projeta sombra, e fica de fora quando não (spec 042, T084)', async () => {
        // Arrange: a caixa de triângulos e uma esfera cujo material a desenha como sprites (os vértices), sem sombra.
        const s = await sceneWith(1);
        const silent = new PointSpriteMaterial({ radius: 0.03 });
        silent.castsShadow = false;
        s.scene.world.insert(
            new SphereGeometry({ radius: 0.25 })
                .add(silent)
                .add(new Transform({ position: [0, 2, 0, 1] })),
        );
        // Act
        s.step();
        // Assert: só a caixa — a esfera de sprites sem sombra não existe para os raios.
        expect(s.flow().lastFrame).toMatchObject({ built: 1, instances: 1 });
        // A que projeta sombra: uma hierarquia de esferas e uma instância a mais (nunca como triângulos).
        const casting = new PointSpriteMaterial({ radius: 0.03 });
        casting.castsShadow = true;
        s.scene.world.insert(
            new SphereGeometry({ radius: 0.25 })
                .add(casting)
                .add(new Transform({ position: [0, 3, 0, 1] })),
        );
        s.step();
        s.step();
        expect(s.flow().lastFrame.instances).toBe(2);
    });

    it('a malha com a função de folha que a luz atravessa em linha reta liga a contribuição a light_transmission (spec 050)', async () => {
        // Arrange: a caixa opaca da cena e a estrutura sem nenhuma folha.
        const s = await sceneWith(1);
        s.step();
        const ray = s.scene.world.findResource(RayScene.schema, RayScene)!;
        const contribution = ray.getSceneContributions()[0]!;
        expect(ray.data.lightThrough).toBe(0);
        expect(contribution.build(() => undefined)).toBeUndefined();
        // Act: uma malha cuja função `material` declara o meio da folha.
        const sheet = new BoxGeometry({ size: [4, 0.01, 4] })
            .add(new StandardMaterial())
            .add(new Transform({ position: [0, 2, 0, 1] }))
            .add(
                new MaterialFunction({
                    code: 'fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> SurfaceParams {\n    return SurfaceParams(m.albedo, 0.5, 0.0, vec3f(0.0));\n}',
                    straightLight: { ior: 1.333, extinction: [0.6, 0.25, 0.48] },
                }),
            );
        s.scene.world.insert(sheet);
        s.step();
        // Assert: a estrutura contribui para `light_transmission` com o raio pelas folhas.
        expect(ray.data.lightThrough).toBe(1);
        expect(contribution.point.name).toBe('light_transmission');
        expect(contribution.build(() => undefined)?.name).toBe('ray_light_transmission');
        // Sem a folha, a contribuição sai.
        s.scene.world.remove(sheet);
        s.step();
        expect(ray.data.lightThrough).toBe(0);
    });

    it('sem RayScene na cena o estágio não grava nada', async () => {
        const s = await renderScene();
        withCamera(s);
        s.scene.flows.register((ctx) => new RaySceneFlow(ctx), {
            type: 'rayScene',
            phase: 'transform',
        });
        s.scene.world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
        s.step();
        expect(s.computes().filter((c) => c.startsWith('RaySceneFlow')).length).toBe(0);
    });

    it('crescer além da capacidade reconstrói tudo (os pools foram realocados)', async () => {
        const s = await sceneWith(1, false);
        s.step();
        s.scene.world.insert(
            new SphereGeometry({ latSegments: 64, lonSegments: 128 })
                .add(new StandardMaterial())
                .add(new Transform()),
        );
        s.step();
        expect(s.flow().lastFrame.built).toBe(2);
    });

    it('muitas geometrias: as capacidades crescem e o uniform aponta a raiz da hierarquia de cima', async () => {
        const s = await sceneWith(40, false);
        s.step();
        const scene = s.scene.world
            .queryBySchemaName(RayScene.schema.name)
            .flatMap((id) => s.scene.world.resourcesOf(id))
            .find((r) => r instanceof RayScene)!;
        expect(scene.data.instanceCount).toBe(40);
        expect(scene.data.blas).toBeGreaterThanOrEqual(40);
        expect(scene.data.tlasRoot).toBeGreaterThan(0);
        expect(scene.data.nodes).toBeGreaterThanOrEqual(scene.data.tlasRoot + 2 * 40 - 1);
    });

    it('funções `material` nos acertos (T025): uma por código, renomeadas pelo hash, compostas num kernel; as de derivada de tela ficam de fora', async () => {
        const s = await renderScene();
        withCamera(s);
        s.scene.flows.register((ctx) => new RaySceneFlow(ctx), {
            type: 'rayScene',
            phase: 'transform',
        });
        const rayScene = new RayScene();
        s.scene.world.insert(rayScene);
        const fn = (body: string): MaterialFunction =>
            new MaterialFunction({
                code: `fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> Closure {\n    ${body}\n}`,
            });
        const diffuse = 'return closure_diffuse(m.albedo.rgb, 0.0);';
        const glow =
            'return closure_add(closure_diffuse(m.albedo.rgb, 0.0), closure_emission(vec3f(2.0), 1.0));';
        const screen = 'let w = fwidth(s.uv.x);\n    return closure_diffuse(vec3f(w), 0.0);';
        // Duas entidades com o mesmo código (uma função), uma com outro código e uma que lê derivadas de tela.
        for (const body of [diffuse, diffuse, glow, screen])
            s.scene.world.insert(
                new BoxGeometry().add(new StandardMaterial()).add(new Transform()).add(fn(body)),
            );
        s.step();
        const fns = rayScene.materialFunctions;
        expect(fns).toHaveLength(2);
        expect(new Set(fns.map((f) => f.functionName)).size).toBe(2);
        expect(fns.every((f) => /^material_fn_[0-9a-f]+$/.test(f.functionName))).toBe(true);
        // Cada uma num kernel de material próprio (spec 039: fora do traçado); o dos raios das sondas, sem nenhuma.
        for (const f of fns) {
            const source = composeWgsl(hitShade(f)).spec.source;
            expect(source).toContain(`fn ${f.functionName}(`);
            expect(source).not.toContain('fwidth');
        }
        expect(composeWgsl(giProbeTrace).spec.source).not.toMatch(/\bmaterial_fn_/);
    });

    it('as esferas das partículas que emitem luz entram entre as emissoras, com a radiância na esfera (spec 047, T068)', async () => {
        // Arrange: a caixa da cena e dois corpos de sprites — um que emite e um que não.
        const s = await sceneWith(1);
        const ray = s.scene.world.findResource(RayScene.schema, RayScene)!;
        const glowing = new PointSpriteMaterial({ radius: 0.05, emission: 3 });
        s.scene.world.insert(
            new FluidBody({ algorithm: 'SPH', position: [0, 0, 0, 0.1, 0, 0] }).add(glowing),
        );
        s.scene.world.insert(
            new FluidBody({ algorithm: 'SPH', position: [2, 0, 0] }).add(
                new PointSpriteMaterial({ radius: 0.05 }),
            ),
        );
        // Act
        s.step();
        // Assert: três instâncias, uma só emissora (as esferas que emitem); duas palavras por esfera.
        expect(RAY_WORDS.sphere).toBe(2);
        expect(ray.data.instanceCount).toBe(3);
        expect(ray.data.emitterCount).toBe(1);
        expect(glowing.particleEmitter).toEqual({ intensity: 3, from: 'color' });
        expect(new PointSpriteMaterial({ emission: 2, emissionFrom: 1 }).particleEmitter).toEqual({
            intensity: 2,
            from: 'temperature',
        });
        expect(new PointSpriteMaterial().particleEmitter).toBeUndefined();
        // O material deixa de emitir: a instância sai das emissoras.
        glowing.data.emission = 0;
        s.step();
        s.step();
        expect(ray.data.emitterCount).toBe(0);
    });

    it('as instâncias cujo material pode emitir são contadas e vêm primeiro (spec 042, T033)', async () => {
        // Arrange: uma caixa só com as constantes, uma com função difusa e uma com função que declara a emissão.
        const s = await renderScene();
        withCamera(s);
        s.scene.flows.register((ctx) => new RaySceneFlow(ctx), {
            type: 'rayScene',
            phase: 'transform',
        });
        const rayScene = new RayScene();
        s.scene.world.insert(rayScene);
        const fn = (body: string, lobes: readonly ('diffuse' | 'emission')[]): MaterialFunction =>
            new MaterialFunction({
                code: `fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> Closure {\n    ${body}\n}`,
                lobes,
            });
        const box = (): BoxGeometry => new BoxGeometry();
        s.scene.world.insert(box().add(new StandardMaterial()).add(new Transform()));
        s.scene.world.insert(
            box()
                .add(new StandardMaterial())
                .add(new Transform())
                .add(fn('return closure_diffuse(m.albedo.rgb, 0.0);', ['diffuse'])),
        );
        s.scene.world.insert(
            box()
                .add(new StandardMaterial())
                .add(new Transform())
                .add(
                    fn(
                        'return closure_add(closure_diffuse(m.albedo.rgb, 0.0), closure_emission(vec3f(2.0), 1.0));',
                        ['diffuse', 'emission'],
                    ),
                ),
        );
        // Act
        s.step();
        // Assert: três instâncias, uma só de material que pode emitir.
        expect(rayScene.data.instanceCount).toBe(3);
        expect(rayScene.data.emitterCount).toBe(1);
    });
});
