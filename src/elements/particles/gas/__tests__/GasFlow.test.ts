import { describe, expect, it, type Mock } from 'vitest';
import { FogVolume } from '../../../media/FogVolume';
import { solverScene } from '../../../physics/__tests__/helpers/solverScene';
import { GasFlow } from '../GasFlow';
import { GasVolume } from '../GasVolume';

// O estágio do gás não refaz os programas a cada quadro (spec 047; nada na CPU por quadro). As duas fatias do estado do
// gás trocam de lugar a cada quadro; a chave que decide refazer os programas não pode depender da ordem delas — no
// catálogo web a fumaça rodava a 21 quadros por segundo com a CPU inteira refazendo a identificação dos programas.

describe('GasFlow: os programas são feitos uma vez', () => {
    it('depois de pronto, quadros seguidos não criam nada na GPU', async () => {
        const { scene, core, step } = await solverScene();
        scene.flows.register((ctx) => new GasFlow(ctx), { type: 'gas', phase: 'physics' });
        const fog = new FogVolume({
            shape: { box: [2, 3, 2] },
            center: [0, 1.5, 0],
            density: { grid: { size: [9, 13, 9], full: true } },
        });
        scene.world.insert(fog);
        scene.world.insert(new GasVolume({ volume: fog, voxel: 0.25 }));
        const created = (): number => (core.create as Mock).mock.calls.length;
        // Os primeiros quadros alocam e ligam; daí em diante nada novo.
        for (let k = 0; k < 6; k++) step(1 / 60);
        const settled = created();
        const passes: number[] = [];
        for (let k = 0; k < 6; k++) {
            passes.push(step(1 / 60).length);
            expect(created()).toBe(settled);
        }
        // E o passo é gravado em todos eles (as duas ordens das fatias têm programas).
        expect(Math.min(...passes)).toBeGreaterThan(0);
    });
});
