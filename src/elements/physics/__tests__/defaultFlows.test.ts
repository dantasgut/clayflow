import { describe, expect, it, type Mock } from 'vitest';
import { DEFAULT_SOLVER_REGISTRATIONS } from '../flows/defaultFlows';
import { XPBDFlow } from '../flows/XPBDFlow';
import { SoftBody } from '../bodies/SoftBody';
import { DistanceConstraint } from '../constraints/DistanceConstraint';
import { PairBody } from '../../particles/pairs/PairBody';
import { PairDomain } from '../../particles/pairs/PairDomain';
import { PairFlow } from '../../particles/pairs/PairFlow';
import { PairInteraction } from '../../particles/pairs/PairInteraction';
import { Species } from '../../particles/pairs/Species';
import { countPasses } from './helpers/recordingFrame';
import { solverScene } from './helpers/solverScene';

describe('DEFAULT_SOLVER_REGISTRATIONS — XPBD', () => {
    it('o XPBD padrão é instanciado pela C2 no primeiro corpo e resolve as restrições de distância', async () => {
        const { scene, step } = await solverScene();
        const regs = DEFAULT_SOLVER_REGISTRATIONS.map((r) =>
            scene.flows.register(r.factory, r.options),
        );
        const a = new SoftBody({ algorithm: 'XPBD', position: [0, 1, 0], mass: 0 });
        const b = new SoftBody({ algorithm: 'XPBD', position: [0.1, 1, 0], mass: 1 });
        scene.world.insert(a);
        scene.world.insert(b);
        scene.world.insert(
            new DistanceConstraint({
                a: { body: a, index: 0 },
                b: { body: b, index: 0 },
                restLength: 0.1,
            }),
        );
        const xpbd = regs.find((r) => r.options.type === 'XPBDFlow')!;
        expect(xpbd.flow).toBeInstanceOf(XPBDFlow);
        expect(countPasses(step(), 'XPBDFlow.distance_solve')).toBeGreaterThan(0);
    });
});

describe('DEFAULT_SOLVER_REGISTRATIONS — pares (spec 047, T078)', () => {
    it('o estágio dos pares é instanciado no primeiro `PairBody` e dá os passos do quadro do domínio', async () => {
        const { scene, step, core, writes } = await solverScene();
        const regs = DEFAULT_SOLVER_REGISTRATIONS.map((r) =>
            scene.flows.register(r.factory, r.options),
        );
        const argon = new Species({ mass: 1 });
        const domain = new PairDomain({
            species: [argon],
            size: [6, 6, 6],
            periodic: true,
            timeStep: 0.005,
            stepsPerFrame: 3,
        });
        scene.world.insert(domain);
        scene.world.insert(
            new PairInteraction({
                a: argon,
                b: argon,
                kind: 'lennardJones',
                epsilon: 1,
                sigma: 1,
                cutoff: 2.5,
            }),
        );
        scene.world.insert(
            new PairBody({ domain, species: argon, positions: [0, 0, 0, 1.2, 0, 0] }),
        );
        const pairs = regs.find((r) => r.options.type === 'PairFlow')!;
        expect(pairs.flow).toBeInstanceOf(PairFlow);
        // Dois quadros: a grade é criada no primeiro (por evento) e os passos gravados a partir do seguinte.
        step(1 / 60);
        step(1 / 60);
        const frame = step(1 / 60);
        // A grade uma vez; as forças do começo; três passos (a posição e as forças de cada um); a medida.
        expect(countPasses(frame, 'pair_bin')).toBe(1);
        expect(countPasses(frame, 'PairFlow.grid.scatter')).toBe(1);
        expect(countPasses(frame, 'pair_prime')).toBe(1);
        expect(countPasses(frame, 'pair_move')).toBe(3);
        expect(countPasses(frame, 'pair_forces')).toBe(3);
        expect(countPasses(frame, 'pair_check')).toBe(1);
        // Sem passo de física no quadro, nada é gravado.
        expect(countPasses(step(0), 'pair_bin')).toBe(0);
        // Em regime o estágio não refaz nada na CPU: quadros seguidos não criam nem escrevem a tabela de pares.
        const created = (core.create as Mock).mock.calls.length;
        const written = writes.length;
        for (let k = 0; k < 4; k++) step(1 / 60);
        expect((core.create as Mock).mock.calls.length).toBe(created);
        expect(writes.length - written).toBeLessThanOrEqual(4);
        // O passo estável do Lennard-Jones (o período da oscilação do par sobre 40) e o do domínio abaixo dele.
        expect((pairs.flow as PairFlow).stableStep).toBeCloseTo(0.0147, 3);
    });
});
