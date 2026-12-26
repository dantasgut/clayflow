import { describe, expect, it } from 'vitest';
import { PointCloudGeometry } from '../../../elements/geometry/PointCloudGeometry';
import { DiffuseMaterial } from '../../../elements/material/DiffuseMaterial';
import { Camera } from '../../../elements/scene/Camera';
import { Transform } from '../../../elements/scene/Transform';
import { DiffuseCompositeFlow, DiffuseDrawFlow } from '../DiffuseDrawFlow';
import { registerStages, renderScene } from './helpers/renderHarness';

// O desenho das partículas secundárias por acúmulo (spec 050): a nuvem com `DiffuseMaterial` fica fora do desenho
// principal; um estágio soma as manchas em dois alvos (mistura aditiva, teste de profundidade sem gravar) e outro
// compõe com um triângulo de tela cheia — nenhuma partícula é sombreada.

describe('DiffuseDrawFlow — as secundárias por acúmulo (spec 050)', () => {
    async function scene(samples: 1 | 4) {
        const s = await renderScene();
        registerStages(s.scene, { forward: 'scene', samples });
        s.scene.flows.register((ctx) => new DiffuseDrawFlow(ctx), {
            type: 'diffuseDraw',
            phase: 'forward',
        });
        s.scene.flows.register((ctx) => new DiffuseCompositeFlow(ctx), {
            type: 'diffuseComposite',
            phase: 'forward',
        });
        const world = s.scene.world;
        world.insert(new Camera().add(new Transform({ position: [0, 0, 5, 1] })));
        return s;
    }

    for (const samples of [1, 4] as const)
        it(`a soma das manchas e a composição (${samples} amostra(s))`, async () => {
            const s = await scene(samples);
            s.scene.world.insert(
                new PointCloudGeometry({ maxPoints: 10 })
                    .add(new DiffuseMaterial())
                    .add(new Transform()),
            );
            s.step();
            s.step();
            const passes = s.step();
            // O desenho principal não desenha a nuvem.
            expect(passes.find((p) => p.label === 'ForwardFlow')?.vertexDraws ?? []).toEqual([]);
            const sum = passes.find((p) => p.label === 'DiffuseDrawFlow.accumulate')!;
            // Um quad por ponto, num desenho.
            expect(sum.vertexDraws.map((d) => d.indexCount)).toEqual([60]);
            const pipeline = sum.vertexDraws[0]!.pipeline;
            expect(pipeline.fragment?.entryPoint).toBe('fs_accum');
            expect(pipeline.depthStencil).toMatchObject({
                depthWriteEnabled: false,
                depthCompare: 'greater',
            });
            expect(pipeline.multisample?.count ?? 1).toBe(samples);
            for (const target of pipeline.fragment!.targets)
                expect(target?.blend?.color).toMatchObject({ srcFactor: 'one', dstFactor: 'one' });
            // A frente do aglomerado: a mancha mais próxima (o máximo no alfa do segundo alvo).
            expect(pipeline.fragment!.targets[1]?.blend?.alpha?.operation).toBe('max');
            const composite = passes.find((p) => p.label === 'DiffuseDrawFlow.composite')!;
            expect(composite.vertexDraws.map((d) => d.indexCount)).toEqual([3]);
            expect(composite.vertexDraws[0]!.pipeline.fragment?.entryPoint).toBe(
                'diffuse_composite_fs',
            );
        });

    it('sem secundárias na cena, nada é gravado', async () => {
        const s = await scene(1);
        s.step();
        const passes = s.step();
        expect(passes.filter((p) => p.label.startsWith('DiffuseDrawFlow'))).toEqual([]);
    });
});
