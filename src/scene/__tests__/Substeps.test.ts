import { describe, expect, it } from 'vitest';
import type { Flow } from '../flows/Flow';
import { MAX_SUBSTEP_SLOTS, planSubstepGroups, slotRange, substepSlots } from '../flows/Substeps';

/** Um estágio de mentira: solver, acoplador ou de fora de grupo. */
function stage(type: string, role?: 'solver' | 'coupler', group = 'particles'): Flow {
    const flow: Record<string, unknown> = { type };
    if (role === 'solver') Object.assign(flow, { substepGroup: group, recordSubstep: () => {} });
    if (role === 'coupler') Object.assign(flow, { substepGroup: group, recordCoupling: () => {} });
    return flow as unknown as Flow;
}

describe('os grupos de subpassos (spec 045, T051b)', () => {
    it('o grupo grava na posição do primeiro membro, com os membros na ordem do quadro', () => {
        const xpbd = stage('XPBDFlow', 'solver');
        const pbf = stage('PBFFlow', 'solver');
        const reaction = stage('RigidReactionFlow');
        const contact = stage('ParticleContactFlow', 'coupler');
        const sleep = stage('BodySleepFlow');
        const plan = planSubstepGroups([xpbd, pbf, reaction, contact, sleep], () => false);
        expect([...plan.keys()]).toEqual([xpbd]);
        expect(plan.get(xpbd)).toEqual([xpbd, pbf, contact]);
    });

    it('fica de fora quando um estágio do meio escreve o que um membro posterior lê', () => {
        const xpbd = stage('XPBDFlow', 'solver');
        const field = stage('FieldFlow');
        const pbf = stage('PBFFlow', 'solver');
        // O PBF lê o que o campo do meio escreve: intercalado, rodaria antes dele.
        const plan = planSubstepGroups([xpbd, field, pbf], (a, b) => a === field && b === pbf);
        expect(plan.size).toBe(0);
    });

    it('o estágio do meio que lê os membros não impede (roda depois do grupo)', () => {
        const xpbd = stage('XPBDFlow', 'solver');
        const reaction = stage('RigidReactionFlow');
        const contact = stage('ParticleContactFlow', 'coupler');
        const plan = planSubstepGroups(
            [xpbd, reaction, contact],
            (a, b) => a === xpbd && b === reaction,
        );
        expect(plan.get(xpbd)).toEqual([xpbd, contact]);
    });

    it('um membro sozinho não forma grupo; grupos diferentes não se misturam', () => {
        const a = stage('A', 'solver', 'um');
        const b = stage('B', 'solver', 'dois');
        const c = stage('C', 'coupler', 'dois');
        const plan = planSubstepGroups([a, b, c], () => false);
        expect([...plan.keys()]).toEqual([b]);
        expect(plan.get(b)).toEqual([b, c]);
    });

    it('só acopladores, sem solver, não formam grupo: cada um grava pelo dispatch (spec 049)', () => {
        // A estrutura de raios e a composição da rodada numa cena sem o estágio de consulta dos grafos.
        const ray = stage('RaySceneFlow', 'coupler', 'geometryRounds');
        const round = stage('TransformRoundFlow', 'coupler', 'geometryRounds');
        expect(planSubstepGroups([ray, round], () => false).size).toBe(0);
    });

    it('as rodadas são as do solver com mais subpassos, com teto', () => {
        expect(substepSlots([8, 2])).toBe(8);
        expect(substepSlots([])).toBe(0);
        expect(substepSlots([0, 0])).toBe(0);
        expect(substepSlots([1000])).toBe(MAX_SUBSTEP_SLOTS);
    });

    it('cada subpasso de cada solver cai numa rodada só, em ordem', () => {
        for (const [count, slots] of [
            [8, 8],
            [2, 8],
            [3, 8],
            [200, MAX_SUBSTEP_SLOTS],
        ] as const) {
            const seen: number[] = [];
            for (let k = 0; k < slots; k++) {
                const [from, to] = slotRange(k, count, slots);
                for (let i = from; i < to; i++) seen.push(i);
            }
            expect(seen).toEqual(Array.from({ length: count }, (_, i) => i));
        }
        // Com 2 subpassos em 8 rodadas, o solver avança na 4ª e na 8ª: o tempo dele acompanha o dos outros.
        expect(slotRange(3, 2, 8)).toEqual([0, 1]);
        expect(slotRange(7, 2, 8)).toEqual([1, 2]);
    });
});
