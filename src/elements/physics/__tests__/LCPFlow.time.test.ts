import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RigidBody } from '../bodies/RigidBody';
import { paramsOffset, type RecordedPass } from './helpers/recordingFrame';
import { lcpScene } from './helpers/lcpScene';
import { RBSimParamsSchema } from '../schemas/simParams';
import { RB_COLORS } from '../schemas/simState';

async function setup(substeps = 4) {
    const s = await lcpScene({ substeps });
    s.scene.world.insert(
        new RigidBody({ shape: 'sphere', radius: 0.5, mass: 1, position: [0, 4, 0] }),
    );
    return s;
}

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

describe('LCPFlow — avanço governado pelo Time (slots)', () => {
    it('steps = 2, substeps = 4: os contatos uma vez por passo; a velocidade, o solve, a posição e o relaxamento por substep', async () => {
        const { step, scene } = await setup(4);
        const passes = step(2 / 60);
        expect(scene.time.steps).toBe(2);
        const count = (label: string): number => passes.filter((p) => p.label === label).length;
        expect(count('LCPFlow.predict')).toBe(2);
        // Uma vez por passo: a coloração dos pares, a montagem, a restituição, a partida a quente e as ilhas.
        expect(count('LCPFlow.colorRound')).toBe(2 * 16);
        expect(count('LCPFlow.buildLcp')).toBe(2);
        expect(count('LCPFlow.restitution')).toBe(2);
        expect(count('LCPFlow.warmStore')).toBe(2);
        expect(count('LCPFlow.islands')).toBe(2);
        expect(count('LCPFlow.commit')).toBe(2);
        // A cada substep.
        expect(count('LCPFlow.gravity')).toBe(8);
        expect(count('LCPFlow.warmApply')).toBe(8);
        expect(count('LCPFlow.solveContacts')).toBe(8);
        expect(count('LCPFlow.position')).toBe(8);
        expect(count('LCPFlow.relaxContacts')).toBe(8);
        // Uma iteração (padrão) = um despacho por cor, o da cor de sobra e a aplicação por corpo.
        const solve = passes.find((p) => p.label === 'LCPFlow.solveContacts')!;
        expect(solve.dispatches).toHaveLength(RB_COLORS + 2);
    });

    it('cada trecho liga o offset da sua região; parâmetros escritos uma vez por quadro', async () => {
        const { step, writes } = await setup(2);
        writes.length = 0;
        const passes = step(2 / 60);
        const offsetOf = (p: RecordedPass): number => paramsOffset(p)!;
        const sim = passes.filter((p) => p.label.startsWith('LCPFlow.'));
        // Por passo: a região do passo e, por substep, a dele e uma por cor do solve — 1 + 2 × (1 + cores) regiões de
        // 256 B.
        const perSubstep = 1 + RB_COLORS;
        const perStep = 1 + 2 * perSubstep;
        const region = (stepIndex: number, substep?: number): number =>
            256 * (stepIndex * perStep + (substep === undefined ? 0 : 1 + substep * perSubstep));
        const stepLabels = [
            'LCPFlow.predict',
            'LCPFlow.buildLcp',
            'LCPFlow.restitution',
            'LCPFlow.commit',
        ];
        const substepLabels = ['LCPFlow.gravity', 'LCPFlow.warmApply', 'LCPFlow.position'];
        for (const label of stepLabels)
            expect(sim.filter((p) => p.label === label).map(offsetOf)).toEqual([
                region(0),
                region(1),
            ]);
        for (const label of substepLabels)
            expect(sim.filter((p) => p.label === label).map(offsetOf)).toEqual([
                region(0, 0),
                region(0, 1),
                region(1, 0),
                region(1, 1),
            ]);
        // O solve por cores liga a região de cada cor do substep (a primeira logo depois da do substep).
        expect(sim.filter((p) => p.label === 'LCPFlow.solveContacts').map(offsetOf)).toEqual([
            region(0, 0) + 256,
            region(0, 1) + 256,
            region(1, 0) + 256,
            region(1, 1) + 256,
        ]);
        // A publicação da pose (spec 007) roda uma vez no fim do quadro, sem região de parâmetros por passo.
        expect(sim.at(-1)!.label).toBe('LCPFlow.publishPose');
        const paramWrites = writes.filter((w) =>
            (w.spec as { discriminator: string }).discriminator.startsWith('lcp_sim_params:'),
        );
        expect(paramWrites).toHaveLength(1);
        // As regiões de todos os passos que um quadro pode ter (o teto de 4 passos do relógio × `perStep` regiões) numa escrita
        // (a última até o fim do registro, spec 039: `writeRegions`), feita por evento: o quadro seguinte não escreve.
        expect(paramWrites[0]!.bytes.byteLength).toBe(
            (4 * perStep - 1) * 256 + Math.ceil(RBSimParamsSchema.stride / 4) * 4,
        );
        writes.length = 0;
        step(1 / 60);
        step(3 / 60);
        expect(
            writes.filter((w) =>
                (w.spec as { discriminator: string }).discriminator.startsWith('lcp_sim_params:'),
            ),
        ).toHaveLength(0);
    });

    it('região de substep tem stepDt/substeps em gravity.w e stepDt em dt_frame', async () => {
        const { step, writes } = await setup(4);
        writes.length = 0;
        step(1 / 60);
        const w = writes.find((x) =>
            (x.spec as { discriminator: string }).discriminator.startsWith('lcp_sim_params:'),
        )!;
        const f32 = new Float32Array(w.bytes.buffer, w.bytes.byteOffset, w.bytes.byteLength / 4);
        expect(f32[3]).toBeCloseTo(1 / 60, 6);
        expect(f32[8]).toBeCloseTo(1 / 60, 6);
        expect(f32[64 + 3]).toBeCloseTo(1 / 240, 6);
        expect(f32[64 + 8]).toBeCloseTo(1 / 60, 6);
    });

    it('steps = 0 não grava passes de simulação nem readback', async () => {
        const s = await setup();
        s.scene.time.pausePhysics();
        // Só o índice das formas, que é gravado quando a cena de colisão muda (aqui, o primeiro quadro), não a cada
        // quadro parado.
        expect(s.step(1 / 60).map((p) => p.label)).toEqual(['CollisionIndexFlow.table']);
        expect(s.step(1 / 60)).toHaveLength(0);
        expect(s.copies()).toBe(0);
    });

    it('sem corpos, o LCP não é instanciado', async () => {
        const s = await lcpScene();
        expect(s.flow).toBeDefined();
        expect(s.scene.flows.resolve('LCPSchema')?.flow).toBeUndefined();
        expect(s.step()).toHaveLength(0);
    });
});
