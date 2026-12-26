import { describe, expect, it } from 'vitest';
import { BoxGeometry } from '../../../elements/geometry/BoxGeometry';
import { PointCloudGeometry } from '../../../elements/geometry/PointCloudGeometry';
import { DiffuseMaterial } from '../../../elements/material/DiffuseMaterial';
import { PointSpriteMaterial } from '../../../elements/material/PointSpriteMaterial';
import { StandardMaterial } from '../../../elements/material/StandardMaterial';
import { Camera } from '../../../elements/scene/Camera';
import { Transform } from '../../../elements/scene/Transform';
import { GlobalIllumination } from '../../../elements/lighting/GlobalIllumination';
import { registerPresentationDefaults } from '../defaults';
import { registerStages, renderScene } from './helpers/renderHarness';

// Passe de profundidade dos opacos (spec 033): no mesmo passe de render, cada grupo de triângulos primeiro só com o
// vértice (fragmento vazio, grava a profundidade) e depois com a cor, que compara `less-equal` — um fragmento sombreado
// por pixel. Os sprites entram com o recorte deles na profundidade (`fs_depth` do material de pontos) e a cor com o
// teste igual, sem gravar (o fragmento que descarta só é testado antes de sombrear se não grava): os sprites empilhados
// sombreiam um fragmento por pixel. O arame fica fora.

describe('ForwardFlow — passe de profundidade (spec 033)', () => {
    it('cada grupo de triângulos: primeiro o de profundidade (fragmento vazio), depois o de cor', async () => {
        const s = await renderScene();
        registerStages(s.scene, { forward: 'scene', depthPrepass: true });
        const world = s.scene.world;
        world.insert(new Camera().add(new Transform({ position: [0, 0, 5, 1] })));
        world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
        world.insert(
            new BoxGeometry()
                .add(new StandardMaterial())
                .add(new Transform({ position: [2, 0, 0, 1] })),
        );
        s.step();
        s.step();
        const draws = s.draws('ForwardFlow');
        const depth = draws.filter((d) => d.pipeline.fragment?.entryPoint === 'fs_depth');
        const color = draws.filter((d) => d.pipeline.fragment?.entryPoint !== 'fs_depth');
        // As duas caixas num grupo: um desenho de profundidade e um de cor.
        expect(depth).toHaveLength(1);
        expect(depth[0]!.instanceCount).toBe(2);
        expect(color.map((d) => d.instanceCount)).toEqual([2]);
        expect(draws.indexOf(depth[0]!)).toBeLessThan(
            draws.findIndex((d) => d.pipeline.fragment?.entryPoint !== 'fs_depth'),
        );
        expect(depth[0]!.pipeline.depthStencil).toMatchObject({
            depthWriteEnabled: true,
            depthCompare: 'greater',
        });
        const boxColor = color.find((d) => d.instanceCount === 2)!;
        expect(boxColor.pipeline.depthStencil).toMatchObject({ depthCompare: 'greater-equal' });
    });

    it('sprites: o recorte na profundidade primeiro, depois a cor com o teste igual, sem gravar', async () => {
        for (const material of [new PointSpriteMaterial(), new DiffuseMaterial()]) {
            const s = await renderScene();
            registerStages(s.scene, { forward: 'scene', depthPrepass: true });
            const world = s.scene.world;
            world.insert(new Camera().add(new Transform({ position: [0, 0, 5, 1] })));
            world.insert(
                new PointCloudGeometry({ maxPoints: 10 }).add(material).add(new Transform()),
            );
            s.step();
            const draws = s.step().find((p) => p.label === 'ForwardFlow')!.vertexDraws;
            expect(draws.map((d) => d.pipeline.fragment?.entryPoint)).toEqual([
                'fs_depth',
                'fs_main',
            ]);
            expect(draws.map((d) => d.indexCount)).toEqual([60, 60]);
            expect(draws[0]!.pipeline.depthStencil).toMatchObject({
                depthWriteEnabled: true,
                depthCompare: 'greater',
            });
            expect(draws[1]!.pipeline.depthStencil).toMatchObject({
                depthWriteEnabled: false,
                depthCompare: 'equal',
            });
        }
    });

    it('sprites sem o passe: só a cor, com o teste comum e a profundidade gravada', async () => {
        const s = await renderScene();
        registerStages(s.scene, { forward: 'scene' });
        const world = s.scene.world;
        world.insert(new Camera().add(new Transform({ position: [0, 0, 5, 1] })));
        world.insert(
            new PointCloudGeometry({ maxPoints: 10 })
                .add(new DiffuseMaterial())
                .add(new Transform()),
        );
        s.step();
        const draws = s.step().find((p) => p.label === 'ForwardFlow')!.vertexDraws;
        expect(draws.map((d) => d.pipeline.fragment?.entryPoint)).toEqual(['fs_main']);
        expect(draws[0]!.pipeline.depthStencil).toMatchObject({
            depthWriteEnabled: true,
            depthCompare: 'greater',
        });
    });

    it('desligado: só o de cor, com o teste comum', async () => {
        const s = await renderScene();
        registerStages(s.scene, { forward: 'scene' });
        const world = s.scene.world;
        world.insert(new Camera().add(new Transform({ position: [0, 0, 5, 1] })));
        world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
        s.step();
        s.step();
        const draws = s.draws('ForwardFlow');
        expect(draws).toHaveLength(1);
        expect(draws[0]!.pipeline.depthStencil).toMatchObject({ depthCompare: 'greater' });
    });

    it('padrão: segue os FrameTargets — liga com a luz rebatida (evento), desliga quando ela sai, sem recompilar', async () => {
        const s = await renderScene();
        const defaults = registerPresentationDefaults(s.scene.flows, {
            world: s.scene.world,
            events: s.scene.events,
        });
        const world = s.scene.world;
        world.insert(new Camera().add(new Transform({ position: [0, 0, 5, 1] })));
        world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
        const depthDraws = (): number =>
            s.draws('ForwardFlow').filter((d) => d.pipeline.fragment?.entryPoint === 'fs_depth')
                .length;
        s.step();
        s.step();
        expect(defaults.targets.data.depthPrepass).toBe(0);
        expect(depthDraws()).toBe(0);
        // Sem o passe, a cor compara `less-equal` (o mesmo que `less` fora dos empates exatos).
        const gi = new GlobalIllumination();
        world.insert(gi);
        s.step();
        s.step();
        expect(defaults.targets.data.depthPrepass).toBe(1);
        expect(depthDraws()).toBe(1);
        world.remove(gi);
        s.step();
        s.step();
        expect(defaults.targets.data.depthPrepass).toBe(0);
        expect(depthDraws()).toBe(0);
    });
});
