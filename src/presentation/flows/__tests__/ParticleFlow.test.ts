/**
 * Desenho de corpos de partículas (spec 008, US1; spec 034 T060d): por corpo com `PointSpriteMaterial`, a lista das
 * partículas visíveis montada na GPU (compactação estável pelo tronco e pela hierarquia de profundidade) e um desenho
 * indireto dos argumentos dela; o pool e a lista ligados por pipeline (um por corpo) e a região do corpo por offset
 * dinâmico; parâmetros escritos quando os corpos mudam (não por quadro); corpo com outro material fica fora com aviso
 * único; nenhuma leitura de volta.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FluidBody } from '../../../elements/physics/bodies/FluidBody';
import { SoftBody } from '../../../elements/physics/bodies/SoftBody';
import { PointSpriteMaterial } from '../../../elements/material/PointSpriteMaterial';
import { ParticleBillboardMaterial } from '../../../elements/material/ParticleBillboardMaterial';
import { ParticleTransparentMaterial } from '../../../elements/material/ParticleTransparentMaterial';
import { ParticleMeshMaterial } from '../../../elements/material/ParticleMeshMaterial';
import { BoxGeometry } from '../../../elements/geometry/BoxGeometry';
import { ParticleTrailMaterial } from '../../../elements/material/ParticleTrailMaterial';
import { MaterialFunction } from '../../../elements/extension/MaterialFunction';
import { StandardMaterial } from '../../../elements/material/StandardMaterial';
import { ParticleSystem } from '../../../elements/particles/ParticleSystem';
import { ParticleEmitter } from '../../../elements/particles/ParticleEmitter';
import { Camera } from '../../../elements/scene/Camera';
import { Transform } from '../../../elements/scene/Transform';
import { discOf, registerStages, renderScene } from './helpers/renderHarness';

/** Uma função `material` de código: um xadrez pelo uv do cartão. */
const CHECKER = `fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> SurfaceParams {
    let checker_marker = floor(s.uv * 4.0);
    let on = (checker_marker.x + checker_marker.y) % 2.0;
    return SurfaceParams(vec4f(m.albedo.rgb * on, 1.0), m.roughness, 0.0, vec3f(0.0));
}`;

const line = (n: number): number[] => Array.from({ length: n }, (_, i) => [i * 0.05, 0, 0]).flat();

async function scene() {
    const s = await renderScene();
    registerStages(s.scene, { forward: 'scene', particles: true });
    s.scene.world.insert(new Camera().add(new Transform()));
    return s;
}

const drawsOf = (s: Awaited<ReturnType<typeof scene>>) =>
    s
        .step()
        .filter((p) => p.label === 'ParticleFlow')
        .flatMap((p) => p.vertexDraws);

afterEach(() => {
    vi.restoreAllMocks();
});

describe('ParticleFlow (spec 008)', () => {
    it('um desenho indireto por corpo, da lista montada na GPU; região por offset dinâmico', async () => {
        const s = await scene();
        s.scene.world.insert(
            new FluidBody({ algorithm: 'SPH', position: line(10_000) }).add(
                new PointSpriteMaterial(),
            ),
        );
        s.scene.world.insert(
            new FluidBody({ algorithm: 'SPH', position: line(5) }).add(new PointSpriteMaterial()),
        );
        s.scene.world.insert(
            new SoftBody({ algorithm: 'XPBD', position: line(7) }).add(new PointSpriteMaterial()),
        );
        const draws = drawsOf(s);
        // Os argumentos de cada corpo: o registro `SetCount` do descarte dele, no byte do desenho.
        expect(
            draws.map((d) => [
                discOf(d.indirect!.buffer).startsWith('particle_cull:'),
                d.indirect!.offset,
            ]),
        ).toEqual([
            [true, 16],
            [true, 16],
            [true, 16],
        ]);
        expect(new Set(draws.map((d) => d.indirect!.buffer)).size).toBe(3);
        // Por corpo: a compactação estável (marcas, soma, espalhamento), a contagem copiada e os argumentos.
        const computes = s.computes();
        expect(computes.filter((c) => c === 'Compaction.flags')).toHaveLength(3);
        expect(computes.filter((c) => c === 'Compaction.scatter')).toHaveLength(3);
        expect(computes.filter((c) => c === 'CountToArgs')).toHaveLength(3);
        // A região do corpo é o único grupo com offset dinâmico (frequência `draw`, spec 031).
        expect(
            draws.map(
                (d) =>
                    [...d.bindGroups.values()].find((g) => g.offsets !== undefined)?.offsets?.[0],
            ),
        ).toEqual([0, 256, 512]);
        // Um pipeline por corpo (o pool e a lista dele ligados ao pipeline).
        expect(new Set(draws.map((d) => d.pipeline)).size).toBe(3);
    });

    it('parâmetros escritos quando os corpos mudam, não por quadro; nenhuma leitura de volta', async () => {
        const s = await scene();
        s.scene.world.insert(
            new FluidBody({ algorithm: 'PBF', position: line(4) }).add(new PointSpriteMaterial()),
        );
        s.step();
        s.resetCounts();
        s.step();
        s.step();
        expect(s.writes().filter((w) => discOf(w).startsWith('particle_draw_params'))).toHaveLength(
            0,
        );
        s.scene.world.insert(
            new FluidBody({ algorithm: 'PBF', position: line(3) }).add(new PointSpriteMaterial()),
        );
        s.step();
        expect(s.writes().filter((w) => discOf(w).startsWith('particle_draw_params'))).toHaveLength(
            1,
        );
        expect(s.core.readback).not.toHaveBeenCalled();
    });

    it('corpo removido sai do desenho', async () => {
        const s = await scene();
        const a = new FluidBody({ algorithm: 'SPH', position: line(2) }).add(
            new PointSpriteMaterial(),
        );
        s.scene.world.insert(a);
        s.scene.world.insert(
            new FluidBody({ algorithm: 'SPH', position: line(3) }).add(new PointSpriteMaterial()),
        );
        expect(drawsOf(s)).toHaveLength(2);
        s.scene.world.remove(a);
        expect(drawsOf(s)).toHaveLength(1);
    });

    it('corpo com outro material: fora do desenho, aviso único', async () => {
        const s = await scene();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        s.scene.world.insert(
            new FluidBody({ algorithm: 'SPH', position: line(2) }).add(new StandardMaterial()),
        );
        expect(drawsOf(s)).toHaveLength(0);
        s.step();
        expect(warn.mock.calls.filter((c) => String(c[0]).includes('ParticleFlow'))).toHaveLength(
            1,
        );
    });

    it('a cor e o raio de cada partícula vêm dos atributos do sistema, no desenho e no recorte (spec 047, T035)', async () => {
        const s = await scene();
        s.scene.world.insert(
            new ParticleSystem({ capacity: 64, attributes: ['color', 'size'] }).add(
                new PointSpriteMaterial(),
            ),
        );
        s.scene.world.insert(new ParticleSystem({ capacity: 64 }).add(new PointSpriteMaterial()));
        const draws = drawsOf(s);
        expect(draws).toHaveLength(2);
        const [withAttributes, plain] = draws.map((d) => JSON.stringify(d.pipeline));
        // O sistema com os atributos lê a cor e o tamanho da arena da GPU; o outro, não (a cor do registro e o raio do
        // material).
        expect(withAttributes).toContain('particle_look_at_color(');
        expect(withAttributes).toContain('particle_look_at_size(');
        expect(plain).not.toContain('particle_look_at_');
        expect(plain).toContain('fn particle_look_color');
        // A cor do registro da partícula de efeito entra nos parâmetros do corpo (a palavra 6: o deslocamento do campo).
        expect(plain).toContain('particle_draw.colorOffsetVec4');
    });

    it('as partículas do emissor são desenhadas aqui, pela lista recortada, e não pelo desenho principal (spec 047, T036)', async () => {
        const s = await scene();
        s.scene.world.insert(
            new ParticleEmitter({ maxParticles: 128 }).add(new PointSpriteMaterial()),
        );
        const passes = s.step();
        const mine = passes.filter((p) => p.label === 'ParticleFlow').flatMap((p) => p.vertexDraws);
        expect(mine).toHaveLength(1);
        expect(discOf(mine[0]!.indirect!.buffer).startsWith('particle_cull:')).toBe(true);
        // Nenhum outro passe desenha o emissor (a nuvem de pontos inteira saiu do desenho principal).
        const others = passes
            .filter((p) => p.label !== 'ParticleFlow' && p.label !== 'ParticleFlow.motion')
            .flatMap((p) => p.vertexDraws)
            .filter((d) => JSON.stringify(d.pipeline).includes('particle_sprite'));
        expect(others).toHaveLength(0);
    });

    it('o cartão: outro shader e outro pool de material, pelo mesmo recorte; a função `material` da entidade entra nele (spec 047, T037)', async () => {
        const s = await scene();
        s.scene.world.insert(
            new ParticleSystem({ capacity: 64, attributes: ['size', 'rotation'] }).add(
                new ParticleBillboardMaterial({ aspect: 2 }),
            ),
        );
        s.scene.world.insert(
            new ParticleSystem({ capacity: 64 })
                .add(new ParticleBillboardMaterial())
                .add(new MaterialFunction({ code: CHECKER })),
        );
        s.scene.world.insert(new ParticleSystem({ capacity: 64 }).add(new PointSpriteMaterial()));
        for (let k = 0; k < 4; k++) {
            s.step();
            for (let i = 0; i < 30; i++) await Promise.resolve();
        }
        const passes = s.step();
        const draws = passes
            .filter((p) => p.label === 'ParticleFlow')
            .flatMap((p) => p.vertexDraws);
        expect(draws).toHaveLength(3);
        const [card, graph, sprite] = draws.map((d) => JSON.stringify(d.pipeline));
        // O cartão lê o pool dele, gira pelo atributo da partícula e avalia o fechamento pelo ponto do material.
        expect(card).toContain('ParticleBillboardMaterial');
        expect(card).toContain('particle_look_at_rotation(');
        expect(card).toContain('fn material_eval');
        expect(card).not.toContain('checker_marker');
        // Com a função da entidade, o código dela está no shader e o slot dos parâmetros vem da região do corpo.
        expect(graph).toContain('checker_marker');
        expect(graph).toContain('particle_draw.fnSlot');
        // O sprite não muda.
        expect(sprite).not.toContain('ParticleBillboardMaterial');
        // Os três passam pelo recorte na GPU (o desenho indireto da lista de cada corpo).
        for (const d of draws)
            expect(discOf(d.indirect!.buffer).startsWith('particle_cull:')).toBe(true);
    });

    it('o transparente: depois dos opacos, misturado, sem profundidade nem movimento, com a lista ordenada na GPU (spec 047, T038)', async () => {
        const s = await scene();
        // O transparente entra antes do opaco na cena e é desenhado depois dele.
        s.scene.world.insert(
            new ParticleSystem({ capacity: 64 }).add(new ParticleTransparentMaterial()),
        );
        s.scene.world.insert(new ParticleSystem({ capacity: 64 }).add(new PointSpriteMaterial()));
        for (let k = 0; k < 6; k++) {
            s.step();
            for (let i = 0; i < 30; i++) await Promise.resolve();
        }
        const passes = s.step();
        const draws = passes
            .filter((p) => p.label === 'ParticleFlow')
            .flatMap((p) => p.vertexDraws);
        expect(draws).toHaveLength(2);
        const [opaque, blended] = draws.map(
            (d) => d.pipeline as unknown as Record<string, unknown>,
        );
        const text = (o: unknown): string => JSON.stringify(o);
        expect(text(opaque)).not.toContain('ParticleBillboardMaterial');
        expect(text(blended)).toContain('ParticleBillboardMaterial');
        expect(text(blended)).toContain('one-minus-src-alpha');
        expect(text(blended)).toContain('"depthWriteEnabled":false');
        expect(text(opaque)).toContain('"depthWriteEnabled":true');
        // As chaves de profundidade e a ordenação da lista são gravadas no quadro, num passe de compute só.
        expect(s.computes().filter((l) => l === 'ParticleCulling.sort')).toHaveLength(1);
        // Dentro do orçamento da ordenação, a mistura ponderada não é gravada.
        expect(passes.some((p) => p.label === 'ParticleFlow.weighted')).toBe(false);
        // O passe de movimento, se há, não desenha o transparente.
        const motion = passes
            .filter((p) => p.label === 'ParticleFlow.motion')
            .flatMap((p) => p.vertexDraws);
        expect(motion.length).toBeLessThanOrEqual(1);
    });

    it('o transparente além do orçamento da ordenação: a mistura ponderada em dois alvos e a composição sobre a cena (spec 047, T038)', async () => {
        const s = await renderScene();
        const { frameTargets } = registerStages(s.scene, { forward: 'scene', particles: true });
        s.scene.world.insert(new Camera().add(new Transform()));
        // O primeiro corpo cabe no orçamento (64 partículas); o segundo não.
        frameTargets!.data.particleSortBudget = 64;
        s.scene.world.insert(
            new ParticleSystem({ capacity: 64 }).add(new ParticleTransparentMaterial()),
        );
        s.scene.world.insert(
            new ParticleSystem({ capacity: 64 }).add(new ParticleTransparentMaterial()),
        );
        for (let k = 0; k < 8; k++) {
            s.step();
            for (let i = 0; i < 30; i++) await Promise.resolve();
        }
        const passes = s.step();
        const of = (label: string) => passes.filter((p) => p.label === label);
        // O que cabe é ordenado e desenhado com os opacos; o outro vai aos alvos da mistura ponderada.
        expect(of('ParticleFlow').flatMap((p) => p.vertexDraws)).toHaveLength(1);
        expect(s.computes().filter((l) => l === 'ParticleCulling.sort')).toHaveLength(1);
        const weighted = of('ParticleFlow.weighted');
        expect(weighted).toHaveLength(1);
        expect(weighted[0]!.vertexDraws).toHaveLength(1);
        const pipeline = JSON.stringify(weighted[0]!.vertexDraws[0]!.pipeline);
        expect(pipeline).toContain('fs_weighted');
        expect(pipeline).toContain('r8unorm');
        expect(weighted[0]!.target.colorAttachments).toHaveLength(2);
        // A composição: um triângulo de tela cheia sobre a cor da cena, depois do acúmulo.
        const labels = passes.map((p) => p.label);
        expect(labels.indexOf('ParticleFlow.weightedComposite')).toBeGreaterThan(
            labels.indexOf('ParticleFlow.weighted'),
        );
        // O orçamento volta a caber os dois: a mistura ponderada sai do quadro.
        frameTargets!.data.particleSortBudget = 1024;
        for (let k = 0; k < 8; k++) {
            s.step();
            for (let i = 0; i < 30; i++) await Promise.resolve();
        }
        const after = s.step();
        expect(after.some((p) => p.label === 'ParticleFlow.weighted')).toBe(false);
        expect(
            after.filter((p) => p.label === 'ParticleFlow').flatMap((p) => p.vertexDraws),
        ).toHaveLength(2);
    });

    it('a malha por partícula: um desenho indexado indireto com os buffers da geometria e os índices dela por instância (spec 047, T040)', async () => {
        const s = await scene();
        const cube = new BoxGeometry({ size: [1, 1, 1] });
        s.scene.world.insert(cube);
        s.scene.world.insert(
            new ParticleSystem({ capacity: 64, attributes: ['rotation'] }).add(
                new ParticleMeshMaterial({ geometry: cube, radius: 0.1 }),
            ),
        );
        s.scene.world.insert(new ParticleSystem({ capacity: 64 }).add(new PointSpriteMaterial()));
        for (let k = 0; k < 6; k++) {
            s.step();
            for (let i = 0; i < 30; i++) await Promise.resolve();
        }
        const passes = s.step();
        const pass = passes.filter((p) => p.label === 'ParticleFlow');
        // O sprite continua um desenho de vértices; a malha é um desenho indexado, pela lista recortada.
        expect(pass.flatMap((p) => p.vertexDraws)).toHaveLength(1);
        const indexed = pass.flatMap((p) => p.draws);
        expect(indexed).toHaveLength(1);
        const text = JSON.stringify(indexed[0]);
        expect(text).toContain('particle_cull:');
        expect(text).toContain('ParticleMeshMaterial');
        expect(text).toContain('particle_look_at_rotation(');
        // O raio do recorte é a escala vezes o raio da esfera que envolve o cubo (meia diagonal).
        const material = new ParticleMeshMaterial({ geometry: cube });
        expect(material.data.bound).toBeCloseTo(Math.sqrt(3) / 2, 6);
        expect(material.particleDraw.geometry).toBe(cube);
    });

    it('o rastro: o histórico gravado a cada quadro antes do desenho, com os pontos do material no shader (spec 047, T041)', async () => {
        const s = await scene();
        s.scene.world.insert(
            new ParticleSystem({ capacity: 64 }).add(new ParticleTrailMaterial({ points: 8 })),
        );
        for (let k = 0; k < 8; k++) {
            s.step();
            for (let i = 0; i < 30; i++) await Promise.resolve();
        }
        const pipelines: string[] = [];
        for (let k = 0; k < 4; k++) {
            const passes = s.step();
            for (let i = 0; i < 30; i++) await Promise.resolve();
            // O histórico é gravado antes do desenho, uma vez por quadro.
            expect(s.computes().filter((l) => l === 'ParticleTrails.update')).toHaveLength(1);
            const draws = passes
                .filter((p) => p.label === 'ParticleFlow')
                .flatMap((p) => p.vertexDraws);
            expect(draws).toHaveLength(1);
            const text = JSON.stringify(draws[0]!.pipeline);
            expect(text).toContain('ParticleTrailMaterial');
            // Os pontos do material são a constante do shader.
            expect(text).toContain('"TRAIL_POINTS":8');
            pipelines.push(
                (draws[0]!.pipeline as unknown as { discriminator: string }).discriminator,
            );
        }
        // O desenho usa um dos dois pipelines do corpo (um por fatia). A alternância das fatias a cada quadro é da C2
        // e é conferida na GPU (o caso `rastro` do smoke `particleEffects`: sem ela a fita não teria comprimento).
        expect(new Set(pipelines).size).toBeLessThanOrEqual(2);
        for (const id of pipelines) expect(id).toContain('particle_trail:');
    });
});
