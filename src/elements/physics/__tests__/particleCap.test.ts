/**
 * Teto de partículas da busca de vizinhança (spec 008, R10; E4): a busca tem o tamanho do pool — a base
 * (`NEIGHBOR_SEARCH_BASE_PARTICLES`), dobrando até caber — e o teto é o que a lista de vizinhos ocupa numa ligação de
 * storage do adaptador; além dele, erro que nomeia o estágio, o pool, a contagem e o teto.
 */
import { describe, expect, it } from 'vitest';
import { SPHFlow } from '../flows/SPHFlow';
import { PBFFlow } from '../flows/PBFFlow';
import { FluidBody } from '../bodies/FluidBody';
import {
    NEIGHBOR_SEARCH_BASE_PARTICLES,
    NeighborSearchPipeline,
} from '../../gpu/NeighborSearchPipeline';
import { solverScene } from './helpers/solverScene';

const BASE = NEIGHBOR_SEARCH_BASE_PARTICLES;
/** O teto do adaptador mínimo do WebGPU (128 MiB por ligação), com 128 vizinhos de 4 bytes. */
const MIN_CEILING = Math.floor(134_217_728 / (128 * 4));

async function scene(algorithm: 'SPH' | 'PBF', count: number) {
    const s = await solverScene();
    const options = {
        type: `${algorithm}Flow`,
        phase: 'physics' as const,
        bodyType: `${algorithm}Schema`,
    };
    if (algorithm === 'SPH') s.scene.flows.register((ctx) => new SPHFlow(ctx), options);
    else s.scene.flows.register((ctx) => new PBFFlow(ctx), options);
    s.scene.world.insert(new FluidBody({ algorithm, position: new Float32Array(count * 3) }));
    return s;
}

describe('teto de partículas (spec 008; E4)', () => {
    it('a capacidade da busca: a base, dobrando até caber, até o teto do adaptador', () => {
        const of = (count: number, limit?: number): number =>
            NeighborSearchPipeline.capacityFor('X', count, 128, limit);
        expect(of(1)).toBe(BASE);
        expect(of(BASE)).toBe(BASE);
        expect(of(BASE + 1)).toBe(2 * BASE);
        expect(of(MIN_CEILING)).toBe(MIN_CEILING);
        // Um adaptador com 4 GiB por ligação comporta 8 milhões de partículas.
        expect(of(3_000_000, 4_294_967_292)).toBe(32 * BASE);
        expect(() => of(MIN_CEILING + 1)).toThrow(
            new RegExp(`X: o pool chegou a ${MIN_CEILING + 1} partículas.*teto.*${MIN_CEILING}`),
        );
    });

    it.each(['SPH', 'PBF'] as const)(
        '%s: pool além da base simula com a busca maior',
        async (algorithm) => {
            const s = await scene(algorithm, BASE + 1);
            expect(() => s.step(1 / 60)).not.toThrow();
        },
    );

    it('na base, simula', async () => {
        const s = await scene('SPH', BASE);
        expect(() => s.step(1 / 60)).not.toThrow();
    });
});
