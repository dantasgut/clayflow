import { describe, expect, it } from 'vitest';
import {
    GAS_REFERENCE_WORDS,
    gasBrickKey,
    gasReferenceDeposit,
    gasReferenceEmpty,
    gasReferenceStep,
    type GasReferenceParams,
    type GasReferenceParticle,
    type GasReferenceState,
} from '../gas';

// A referência em CPU do passo do gás (spec 047, T064): as propriedades do método, na representação da GPU.

const params = (over: Partial<GasReferenceParams> = {}): GasReferenceParams => ({
    size: [16, 16, 16],
    voxel: 0.0625,
    dt: 1 / 60,
    lift: [0, 9.81 / 293, 0],
    fall: [0, 0, 0],
    vorticity: 2,
    dissipation: 0,
    cooling: 0,
    thresholdDensity: 0.001,
    thresholdHeat: 0.5,
    iterations: 16,
    relaxation: 1.7,
    ...over,
});

/** 27 partículas num cubo de 3 voxels em volta de (8, 6, 8), a 400 K acima da temperatura ambiente. */
const embers = (): GasReferenceParticle[] => {
    const out: GasReferenceParticle[] = [];
    for (let k = 0; k < 27; k++)
        out.push({
            g: [
                7.3 + (k % 3) * 0.7,
                5.3 + (Math.floor(k / 3) % 3) * 0.7,
                7.3 + Math.floor(k / 9) * 0.7,
            ],
            warmth: 400,
        });
    return out;
};

/** A soma de uma palavra do estado e a altura média pesada por ela (voxels). */
function total(state: GasReferenceState, word: number): { sum: number; height: number } {
    let sum = 0;
    let moment = 0;
    for (const brick of state.bricks.values())
        for (let i = 0; i < 512; i++) {
            const value = brick.cells[i * GAS_REFERENCE_WORDS + word]!;
            sum += value;
            moment += value * (brick.coords[1] * 8 + ((i >> 3) & 7) + 0.5);
        }
    return { sum, height: sum === 0 ? 0 : moment / sum };
}

describe('gás: referência em CPU (spec 047, T064)', () => {
    it('o depósito soma nas fontes a fumaça do passo e marca os blocos tocados', () => {
        const p = params();
        const state = gasReferenceEmpty();
        gasReferenceDeposit(state, p, embers(), 0.001);
        let smoke = 0;
        let heat = 0;
        for (const brick of state.bricks.values()) {
            expect(brick.flags & 1).toBe(1);
            for (let i = 0; i < 512; i++) {
                smoke += brick.sources[i * 2]! / 65536;
                heat += brick.sources[i * 2 + 1]! / 256;
            }
        }
        // Por partícula: a quantidade por segundo × o tempo do passo, sobre o volume do voxel.
        const each = (0.001 * p.dt) / p.voxel ** 3;
        expect(smoke).toBeCloseTo(27 * each, 3);
        expect(heat).toBeCloseTo(27 * each * 400, 0);
        // As partículas fora da caixa (a menos de meio voxel da face) não depositam.
        const outside = gasReferenceEmpty();
        gasReferenceDeposit(outside, p, [{ g: [0.2, 5, 5] }, { g: [8, 24.1, 8] }], 0.001);
        expect(outside.bricks.size).toBe(0);
    });

    it('a tabela do passo guarda os blocos com conteúdo e os vizinhos deles dentro da grade', () => {
        const p = params();
        const state = gasReferenceEmpty();
        gasReferenceDeposit(state, p, [{ g: [4, 4, 4] }], 0.001);
        expect([...state.bricks.keys()]).toEqual([gasBrickKey([0, 0, 0])]);
        const next = gasReferenceStep(state, p);
        // O bloco (0, 0, 0) e os de coordenadas 0 ou 1 em cada eixo (os negativos ficam fora da grade).
        expect(next.bricks.size).toBe(8);
        expect(next.bricks.has(gasBrickKey([1, 1, 1]))).toBe(true);
        expect(next.bricks.has(gasBrickKey([2, 0, 0]))).toBe(false);
        // Um passo sem conteúdo acima do limiar: os blocos saem.
        const empty = gasReferenceStep(gasReferenceStep(gasReferenceEmpty(), p), p);
        expect(empty.bricks.size).toBe(0);
    });

    it('conserva a fumaça e o calor, sobe pelo empuxo e fica sem divergência', () => {
        const p = params();
        let state = gasReferenceEmpty();
        const fed: number[] = [];
        for (let k = 0; k < 6; k++) {
            gasReferenceDeposit(state, p, embers(), 0.002);
            let sources = 0;
            for (const brick of state.bricks.values())
                for (let i = 0; i < 512; i++) sources += brick.sources[i * 2]! / 65536;
            fed.push(sources);
            state = gasReferenceStep(state, p);
        }
        const smoke = total(state, 3);
        const heat = total(state, 4);
        const given = fed.reduce((a, b) => a + b, 0);
        // A soma da densidade é o que as fontes deram (ponto fixo: 2⁻¹⁶ por parcela), e o calor, 400 K por unidade.
        expect(Math.abs(smoke.sum / given - 1)).toBeLessThan(2e-3);
        expect(Math.abs(heat.sum / (400 * given) - 1)).toBeLessThan(5e-3);
        expect(state.stats.mass).toBeCloseTo(smoke.sum, 6);
        // O gás quente sobe: a velocidade para cima e a fumaça acima de onde nasceu (6 voxels).
        expect(state.stats.speed).toBeGreaterThan(0.05);
        expect(smoke.height).toBeGreaterThan(6.05);
        // A projeção: a divergência que sobra é uma fração mínima da velocidade.
        expect(state.stats.residual).toBeLessThan(1e-3 * state.stats.speed);
        // Sem fonte, a soma segue igual.
        const before = total(state, 3).sum;
        for (let k = 0; k < 3; k++) state = gasReferenceStep(state, p);
        expect(Math.abs(total(state, 3).sum / before - 1)).toBeLessThan(2e-3);
    });

    it('a dissipação e o resfriamento tiram a parte do passo', () => {
        const p = params({ dissipation: 3, cooling: 6, lift: [0, 0, 0], vorticity: 0 });
        let state = gasReferenceEmpty();
        gasReferenceDeposit(state, p, embers(), 0.002);
        state = gasReferenceStep(state, p);
        const smoke = total(state, 3).sum;
        const heat = total(state, 4).sum;
        state = gasReferenceStep(state, p);
        // Parado (sem empuxo), o passo só dissipa: e^(−taxa · dt).
        expect(total(state, 3).sum / smoke).toBeCloseTo(Math.exp(-3 / 60), 3);
        expect(total(state, 4).sum / heat).toBeCloseTo(Math.exp(-6 / 60), 3);
    });
});
