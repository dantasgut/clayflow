import { describe, expect, it } from 'vitest';
import type { ScenePointEntry } from '../../../../scene/shaders/WgslPoint';
import { composeWgsl } from '../../../../scene/shaders/composeWgsl';
import { combinePairForces } from '../../../extension/combinePairForces';
import { SOFT_ENERGY_ALGORITHM } from '../../../physics/energy/schemas';
import { PairBody } from '../PairBody';
import { PairDomain } from '../PairDomain';
import { PairInteraction } from '../PairInteraction';
import { COULOMB, pairKey, pairStableStep, pairTable, PAIR_STEPS_PER_PERIOD } from '../pairTable';
import { PAIR_KIND, PAIR_SPECIES_LIMIT, PairEntrySchema, PairParticleSchema } from '../schemas';
import { pairForcePointTypes, pairStep } from '../shaders';
import { Species } from '../Species';

// As espécies, as interações e a tabela por par (spec 047, T076, T077, T082, T084).

const WORDS = PairEntrySchema.stride / 4;
const argon = new Species({ mass: 1 });
const ion = new Species({ mass: 4, charge: 2, radius: 0.3 });
const cation = new Species({ mass: 2, charge: -1, radius: 0.2 });
const domain = (): PairDomain =>
    new PairDomain({ species: [argon, ion, cation], size: [10, 10, 10], timeStep: 0.005 });

const lj = new PairInteraction({
    a: argon,
    b: ion,
    kind: 'lennardJones',
    epsilon: 2,
    sigma: 1.5,
    cutoff: 4,
});

describe('pares: as interações e a tabela por par de espécies (spec 047, T076)', () => {
    it('a espécie e o domínio conferem os valores; o índice da espécie é o lugar dela na lista', () => {
        expect(() => new Species({ mass: 0 })).toThrow(/mass/);
        expect(() => new Species({ mass: 1, radius: 0 })).toThrow(/radius/);
        expect(new Species({ mass: 3 })).toMatchObject({
            mass: 3,
            charge: 0,
            radius: 0.5,
            color: [1, 1, 1],
        });
        expect(new Species({ mass: 1, color: [0.9, 0.2, 0.1] }).color).toEqual([0.9, 0.2, 0.1]);
        expect(() => new Species({ mass: 1, color: [1, -1, 0] })).toThrow(/color/);
        const d = domain();
        expect(d.indexOf(ion)).toBe(1);
        expect(() => d.indexOf(new Species({ mass: 1 }))).toThrow(/domínio/);
        expect(d.data.min).toEqual([-5, -5, -5]);
        expect(d.data.periodic).toEqual([false, false, false]);
        expect(() => new PairDomain({ species: [], size: [1, 1, 1], timeStep: 1 })).toThrow(
            /espécies/,
        );
        expect(
            () => new PairDomain({ species: [argon, argon], size: [1, 1, 1], timeStep: 1 }),
        ).toThrow(/repetida/);
        expect(() => new PairDomain({ species: [argon], size: [1, 1, 1], timeStep: 0 })).toThrow(
            /timeStep/,
        );
        expect(
            () =>
                new PairDomain({
                    species: [argon],
                    size: [1, 1, 1],
                    timeStep: 1,
                    stepsPerFrame: 0,
                }),
        ).toThrow(/stepsPerFrame/);
    });

    it('a tabela: uma linha por par ordenado, as duas ordens iguais, os tipos somados e o deslocamento no corte', () => {
        const d = domain();
        const key = pairKey(d.indexOf(argon), d.indexOf(ion));
        expect(pairKey(1, 0)).toBe(key);
        const terms = [
            lj.term(key),
            new PairInteraction({ a: ion, b: argon, kind: 'coulomb', constant: 3, cutoff: 5 }).term(
                key,
            ),
            new PairInteraction({
                a: argon,
                b: ion,
                kind: 'heat',
                conductance: 0.5,
                cutoff: 2,
            }).term(key),
        ];
        const table = pairTable(d.species, terms);
        expect(table.cutoff).toBe(5);
        expect(table.words.length).toBe(PAIR_SPECIES_LIMIT.value ** 2 * WORDS);
        const floats = new Float32Array(table.words.buffer);
        const row = (i: number, j: number): number => (i * PAIR_SPECIES_LIMIT.value + j) * WORDS;
        for (const at of [row(0, 1), row(1, 0)]) {
            expect(table.words[at + 12]).toBe(
                PAIR_KIND.lennardJones | PAIR_KIND.coulomb | PAIR_KIND.heat,
            );
            const s6 = (1.5 / 4) ** 6;
            expect([...floats.slice(at, at + 4)]).toEqual(
                [2, 1.5, 16, 4 * 2 * s6 * (s6 - 1)].map(Math.fround),
            );
            expect([...floats.slice(at + 4, at + 8)]).toEqual([3, 25, 0.2, 0.5].map(Math.fround));
            // O corte do calor e o maior corte do par.
            expect(floats[at + 8]).toBe(4);
            expect(floats[at + 10]).toBe(25);
        }
        // Os pares sem interação ficam vazios.
        expect(table.words[row(0, 0) + 12]).toBe(0);
        expect(table.words[row(1, 2) + 12]).toBe(0);
        // A espécie que não é do domínio fica de fora.
        const stranger = new Species({ mass: 1 });
        expect(
            pairTable(d.species, [
                { a: stranger, b: argon, cutoff: 9, kind: 'heat', conductance: 1 },
            ]).cutoff,
        ).toBe(0);
    });

    it('a interação confere os valores; a constante de Coulomb padrão é a do SI', () => {
        expect(
            () =>
                new PairInteraction({
                    a: argon,
                    b: argon,
                    kind: 'heat',
                    conductance: 1,
                    cutoff: 0,
                }),
        ).toThrow(/cutoff/);
        expect(
            () =>
                new PairInteraction({
                    a: argon,
                    b: argon,
                    kind: 'lennardJones',
                    epsilon: 1,
                    sigma: 0,
                    cutoff: 2,
                }),
        ).toThrow(/sigma/);
        const term = new PairInteraction({ a: ion, b: cation, kind: 'coulomb', cutoff: 2 }).term(1);
        expect(term).toMatchObject({ kind: 'coulomb', constant: COULOMB });
    });

    it('a função do autor: a chave do par no parâmetro reservado, a linha da tabela e a composição do ponto', () => {
        const custom = new PairInteraction({
            a: argon,
            b: cation,
            cutoff: 3,
            function: {
                code: 'fn pair_force_fn(a: PairSide, b: PairSide, r: vec3f, data: PairForceFnParams) -> PairResult {\n    return PairResult(data.push * r, 0.0, 0.0);\n}',
                params: { push: 'f32' },
                values: { push: 2 },
            },
        });
        expect(custom.fn).toBeDefined();
        expect(custom.fn!.values.pair).toBe(0);
        expect(
            () =>
                new PairInteraction({
                    a: argon,
                    b: argon,
                    cutoff: 1,
                    function: { code: '', params: { pair: 'u32' } },
                }),
        ).toThrow(/reservado/);
        const d = domain();
        const key = pairKey(0, 2);
        const table = pairTable(d.species, [custom.term(key)]);
        const at = (0 * PAIR_SPECIES_LIMIT.value + 2) * WORDS;
        expect(table.words[at + 12]).toBe(PAIR_KIND.custom);
        expect(table.words[at + 13]).toBe(key);
        expect(new Float32Array(table.words.buffer)[at + 9]).toBe(9);
        // O ponto pronto no programa do passo: nenhuma função (a C2 troca pela composição).
        const ready = composeWgsl(pairStep).spec.source;
        expect(ready).toContain(
            'fn pair_force_custom(key: u32, a: PairSide, b: PairSide, r: vec3f) -> PairResult',
        );
        expect(ready).toContain('fn pair_builtin(');
        // A composição: cada função é chamada quando a chave do registro dela é a pedida.
        const entry: ScenePointEntry = { impl: custom.fn!, slot: 5 };
        const combined = combinePairForces([entry], [pairForcePointTypes]);
        expect(combined.source).toContain(`${custom.fn!.loaderName}(5u)`);
        expect(combined.source).toContain('.pair == key');
        expect(combined.source).toContain(`return ${custom.fn!.functionName}(a, b, r,`);
        expect(combinePairForces([entry], [pairForcePointTypes])).toBe(combined);
    });

    it('o passo estável: o período da oscilação mais rápida de um par sobre 40 (T082)', () => {
        // Lennard-Jones de argônio em unidades reduzidas: k = 72/2^⅓, μ = ½ → período 0,588.
        const reduced = new PairInteraction({
            a: argon,
            b: argon,
            kind: 'lennardJones',
            epsilon: 1,
            sigma: 1,
            cutoff: 2.5,
        }).term(1);
        const period = 2 * Math.PI * Math.sqrt(0.5 / (72 / Math.cbrt(2)));
        expect(pairStableStep([reduced])).toBeCloseTo(period / PAIR_STEPS_PER_PERIOD, 12);
        // A força elétrica: k = 2·k_e·|q_a·q_b|/d³ na soma dos raios; o par mais rígido manda.
        const electric = new PairInteraction({
            a: ion,
            b: cation,
            kind: 'coulomb',
            constant: 5,
            cutoff: 2,
        }).term(1);
        const stiffness = (2 * 5 * 2) / 0.5 ** 3;
        const mu = (4 * 2) / 6;
        const fast = (2 * Math.PI * Math.sqrt(mu / stiffness)) / PAIR_STEPS_PER_PERIOD;
        expect(pairStableStep([electric])).toBeCloseTo(fast, 12);
        expect(pairStableStep([reduced, electric])).toBeCloseTo(Math.min(fast, period / 40), 12);
        // Sem interação rígida (só calor, ou a do autor): sem limite.
        expect(
            pairStableStep([{ a: argon, b: argon, cutoff: 1, kind: 'heat', conductance: 1 }]),
        ).toBe(Infinity);
    });

    it('o corpo: a espécie, a massa e a carga de cada partícula no registro; a energia na série dos pares', () => {
        const d = domain();
        const body = new PairBody({
            domain: d,
            species: [argon, ion, cation],
            positions: [0, 0, 0, 1, 2, 3, -1, -2, -3],
            velocities: [0, 0, 0, 0.5, 0, 0, 0, 0, 0],
            temperatures: [10, 20, 30],
        });
        expect(body.count).toBe(3);
        expect(body.particleSchema).toBe(PairParticleSchema);
        // A temperatura pela cinética: 2·K / (3·N·k_B).
        expect(body.temperature(9, 1)).toBe(2);
        expect(body.temperature(4.5 * 1.380649e-23)).toBeCloseTo(1, 12);
        const { pos, vel, aux, color } = body.data.body as Record<string, Float32Array>;
        // A cor da espécie de cada partícula no registro (branco sem ela): o desenho a multiplica pela do material.
        expect([...color!]).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
        const red = new Species({ mass: 1, color: [1, 0.25, 0] });
        const tinted = new PairBody({
            domain: new PairDomain({ species: [argon, red], size: [10, 10, 10], timeStep: 1 }),
            species: [red, argon],
            positions: [0, 0, 0, 1, 0, 0],
        });
        expect([...(tinted.data.body as Record<string, Float32Array>).color!]).toEqual([
            1, 0.25, 0, 1, 1, 1, 1, 1,
        ]);
        expect([...pos!]).toEqual([0, 0, 0, 0, 1, 2, 3, 1, -1, -2, -3, 2]);
        expect([...vel!]).toEqual([0, 0, 0, 1, 0.5, 0, 0, 4, 0, 0, 0, 2]);
        expect([...aux!]).toEqual([10, 0, 0, 0, 20, 0, 2, 0, 30, 0, -1, 0]);
        expect(body.data.range.algorithm).toEqual([SOFT_ENERGY_ALGORITHM.PAIR]);
        expect(body.getDescriptors().map((x) => x.id)).toEqual(
            expect.arrayContaining(['body', 'record', 'life', 'range', 'energy']),
        );
        expect(() => new PairBody({ domain: d, species: argon, positions: [0, 0] })).toThrow(
            /x, y, z/,
        );
        expect(
            () => new PairBody({ domain: d, species: [argon], positions: [0, 0, 0, 1, 1, 1] }),
        ).toThrow(/species/);
        expect(
            () =>
                new PairBody({
                    domain: d,
                    species: new Species({ mass: 1 }),
                    positions: [0, 0, 0],
                }),
        ).toThrow(/domínio/);
    });
});
