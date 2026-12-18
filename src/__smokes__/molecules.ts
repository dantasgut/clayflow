// Smoke das partículas que interagem aos pares (spec 047, fase G, US5), pelo caminho de autoria (`Species`,
// `PairDomain`, `PairInteraction`, `PairBody`, `Thermostat`, `EnergyMeter`). Unidades reduzidas de Lennard-Jones (ε, σ e
// a massa valem 1; a temperatura é uma energia). Casos:
//   - gas (T085, SC-004): mil partículas de uma espécie numa caixa periódica, no estado dos resultados de referência do
//     NIST para o fluido de Lennard-Jones (densidade 0,776, temperatura 0,85, corte de 3σ). Com o termostato, a
//     temperatura chega à alvo; sem ele, 100 mil passos repartidos em quadros de 25 passos, com orçamento total de
//     tempo — o desvio da energia total fica no limiar; a energia potencial por partícula (com a correção de longo
//     alcance) contra o valor publicado (−5,5121); e a distribuição de distâncias g(r) contra a simulação de 64 bits em
//     CPU na mesma representação (`reference/pairForces.ts`);
//   - autor (T077): o potencial de Lennard-Jones escrito pelo autor como função do ponto `pair_force` entre duas
//     espécies dá a mesma trajetória e a mesma energia que o pronto; e não vale para os pares da mesma espécie;
//   - calor (T083): duas partículas paradas a temperaturas diferentes trocam calor até a média, e a soma se conserva;
//   - cadeia (T097): uma cadeia de mil unidades com ligações, ângulos, torções e exclusões — a energia de partida
//     contra a conta de 64 bits, e 10 mil passos sem termostato com a energia conservada e a cadeia inteira;
//   - arvore (T095): a força elétrica de longo alcance somada pela árvore contra a soma direta em 64 bits, com três
//     ângulos de abertura — o erro e os nós visitados por partícula;
//   - paredes (T079): sem limites periódicos a partícula reflete nas paredes da caixa.
// Para rodar: `npm run smoke -- molecules [--query "case=gas"]`. Resultado: `MOLECULES SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    Camera,
    createScene,
    ElectricLongRange,
    EnergyMeter,
    PairBody,
    PairDomain,
    PairInteraction,
    Species,
    Thermostat,
    Transform,
} from 'clayflow/web';
import { PAIR_STAT } from '../elements/particles/pairs/schemas';
import {
    angleOf,
    angleReference,
    bondReference,
    torsionOf,
    torsionReference,
} from '../elements/particles/reference/bonds';
import { directField } from '../elements/particles/reference/treeSum';
import {
    pairReferenceForce,
    pairReferenceLattice,
    pairReferenceStep,
    radialDistribution,
    seededGaussian,
    type PairReferenceEntry,
} from '../elements/particles/reference/pairForces';

function log(msg: string): void {
    console.log(`[molecules] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const only = new URLSearchParams(location.search).get('case');
const DT = 1 / 60;

function check(ok: boolean, msg: string): void {
    log(`${ok ? 'ok' : 'FALHOU'}: ${msg}`);
    if (!ok) failures.push(msg);
}

async function createApp(): Promise<Application> {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.stage}: ${e.message}`));
    app.events.on('extensionRejected', (e) => failures.push(`extensionRejected: ${e.message}`));
    app.world.insert(
        new Camera().add(
            new Transform({
                position: [0, 0, 30, 1],
                rotation: Transform.lookRotation([0, 0, 30], [0, 0, 0]),
            }),
        ),
    );
    return app;
}

async function frames(app: Application, n: number): Promise<void> {
    for (let k = 0; k < n; k++) {
        app.step(DT);
        await new Promise((r) => setTimeout(r, 0));
    }
}

/** A energia cinética e a dos pares de um corpo (a fatia mais recente da série de energia). */
async function energyOf(
    app: Application,
    body: PairBody,
): Promise<{ kinetic: number; pairs: number }> {
    const e = (await app.resources.read(body, 'energy')) as Record<string, number | number[]>;
    const value = (v: number | number[] | undefined): number =>
        Array.isArray(v) ? (v[0] ?? 0) : (v ?? 0);
    return { kinetic: value(e.kinetic), pairs: value(e.elastic) };
}

/** As posições (x, y, z por partícula) e as temperaturas de um corpo, lidas da GPU. */
async function stateOf(
    app: Application,
    body: PairBody,
): Promise<{ positions: Float64Array; velocities: Float64Array; temperatures: number[] }> {
    const read = (await app.resources.read(body, 'body')) as {
        pos: number[];
        vel: number[];
        aux: number[];
    };
    const positions = new Float64Array(3 * body.count);
    const velocities = new Float64Array(3 * body.count);
    const temperatures: number[] = [];
    for (let i = 0; i < body.count; i++) {
        for (let k = 0; k < 3; k++) {
            positions[3 * i + k] = read.pos[4 * i + k]!;
            velocities[3 * i + k] = read.vel[4 * i + k]!;
        }
        temperatures.push(read.aux[4 * i]!);
    }
    return { positions, velocities, temperatures };
}

/** As medidas do domínio: os passos dados e o maior deslocamento de uma partícula desde a grade do quadro. */
async function statsOf(
    app: Application,
    domain: PairDomain,
): Promise<{ steps: number; moved: number }> {
    const read = (await app.resources.read(domain, 'stats')) as { w: ArrayLike<number> };
    const words = Uint32Array.from(read.w);
    return {
        steps: words[PAIR_STAT.steps]!,
        moved: Math.sqrt(new Float32Array(words.buffer)[PAIR_STAT.moved]!),
    };
}

/** O estado do líquido de Lennard-Jones dos resultados de referência do NIST (corte de 3σ, T* = 0,85). */
const NIST = { density: 0.776, temperature: 0.85, cutoff: 3, energy: -5.5121 } as const;
const LJ: PairReferenceEntry = { lennardJones: { epsilon: 1, sigma: 1, cutoff: NIST.cutoff } };

/**
 * A energia potencial por partícula das posições, pelo Lennard-Jones sem deslocamento até o corte mais a correção de
 * longo alcance do fluido uniforme, (8/3)·π·ρ·[(1/3)(σ/corte)⁹ − (σ/corte)³] — a grandeza que o NIST publica.
 */
function publishedEnergy(positions: Float64Array, side: number): number {
    const n = positions.length / 3;
    let sum = 0;
    for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
            let d2 = 0;
            for (let k = 0; k < 3; k++) {
                const d = positions[3 * i + k]! - positions[3 * j + k]!;
                d2 += (d - side * Math.round(d / side)) ** 2;
            }
            if (d2 >= NIST.cutoff ** 2) continue;
            const s6 = 1 / d2 ** 3;
            sum += 4 * s6 * (s6 - 1);
        }
    const density = n / side ** 3;
    const tail = (8 / 3) * Math.PI * density * ((1 / 3) * NIST.cutoff ** -9 - NIST.cutoff ** -3);
    return sum / n + tail;
}

async function caseGas(): Promise<void> {
    const started = performance.now();
    const PER_SIDE = 10;
    const STEPS_PER_FRAME = 25;
    const TIME_STEP = 0.005;
    const SKIN = 1.5;
    const start = pairReferenceLattice(PER_SIDE, NIST.density, NIST.temperature, LJ, 7);
    const n = PER_SIDE ** 3;
    const side = start.side;
    const app = await createApp();
    const argon = new Species({ mass: 1 });
    const domain = new PairDomain({
        species: [argon],
        size: [side, side, side],
        center: [side / 2, side / 2, side / 2],
        periodic: true,
        timeStep: TIME_STEP,
        stepsPerFrame: STEPS_PER_FRAME,
        skin: SKIN,
    });
    app.world.insert(domain);
    app.world.insert(
        new PairInteraction({
            a: argon,
            b: argon,
            kind: 'lennardJones',
            epsilon: 1,
            sigma: 1,
            cutoff: NIST.cutoff,
        }),
    );
    const body = new PairBody({
        domain,
        species: argon,
        positions: start.positions,
        velocities: start.velocities,
    });
    app.world.insert(body);
    app.world.insert(new EnergyMeter());
    const thermostat = new Thermostat({ temperature: NIST.temperature, friction: 2, boltzmann: 1 });
    app.world.insert(thermostat);
    await app.whenReady({ timeoutMs: 120_000 });
    // Com o termostato: a rede derrete e a temperatura chega à alvo (a média dos últimos quadros).
    await frames(app, 600);
    let kinetic = 0;
    const SAMPLES = 30;
    for (let k = 0; k < SAMPLES; k++) {
        await frames(app, 8);
        kinetic += (await energyOf(app, body)).kinetic / SAMPLES;
    }
    const temperature = body.temperature(kinetic, 1);
    log(
        `gas: ${n} partículas, lado ${side.toFixed(3)}σ; com o termostato a temperatura média fica em ${temperature.toFixed(4)} (alvo ${NIST.temperature})`,
    );
    check(
        Math.abs(temperature / NIST.temperature - 1) <= 0.02,
        `gas: o termostato leva à temperatura alvo (${((temperature / NIST.temperature - 1) * 100).toFixed(2)} %, limite 2 %)`,
    );
    // Sem o termostato: 100 mil passos, com o orçamento total de tempo.
    app.world.remove(thermostat);
    await frames(app, 5);
    const first = await energyOf(app, body);
    const e0 = first.kinetic + first.pairs;
    const before = await statsOf(app, domain);
    const TOTAL_STEPS = 100_000;
    const BUDGET_MS = 360_000;
    let drift = 0;
    let meanTemperature = 0;
    let published = 0;
    const bins = 70;
    const reach = 3.5;
    const g = new Float64Array(bins);
    let snapshots = 0;
    let moved = 0;
    const FRAMES = TOTAL_STEPS / STEPS_PER_FRAME;
    for (let f = 1; f <= FRAMES; f++) {
        app.step(DT);
        await new Promise((r) => setTimeout(r, 0));
        if (performance.now() - started > BUDGET_MS) {
            failures.push(
                `gas: o orçamento de ${BUDGET_MS / 1000} s acabou no quadro ${f} de ${FRAMES}`,
            );
            break;
        }
        if (f % 200 !== 0) continue;
        const e = await energyOf(app, body);
        drift = Math.max(drift, Math.abs((e.kinetic + e.pairs - e0) / e0));
        meanTemperature += body.temperature(e.kinetic, 1) / (FRAMES / 200);
        moved = Math.max(moved, (await statsOf(app, domain)).moved);
        if (f % 400 !== 0) continue;
        const state = await stateOf(app, body);
        published += publishedEnergy(state.positions, side);
        const one = radialDistribution(state.positions, side, reach, bins);
        for (let b = 0; b < bins; b++) g[b]! += one[b]!;
        snapshots++;
    }
    const after = await statsOf(app, domain);
    for (let b = 0; b < bins; b++) g[b]! /= Math.max(1, snapshots);
    published /= Math.max(1, snapshots);
    const elapsed = (performance.now() - started) / 1000;
    log(
        `gas: ${after.steps - before.steps} passos sem o termostato em ${elapsed.toFixed(1)} s (com a referência à parte); energia total ${e0.toFixed(2)}, o maior desvio ${(drift * 100).toFixed(4)} %; temperatura média ${meanTemperature.toFixed(4)}; o maior deslocamento num quadro ${moved.toFixed(3)}σ (meia folga ${SKIN / 2}σ)`,
    );
    check(
        after.steps - before.steps === TOTAL_STEPS,
        `gas: os ${TOTAL_STEPS} passos dados dentro do orçamento (${after.steps - before.steps})`,
    );
    check(
        moved <= SKIN / 2,
        `gas: a folga da grade de vizinhos bastou (${moved.toFixed(3)}σ ≤ ${SKIN / 2}σ por quadro)`,
    );
    check(
        drift <= 0.002,
        `gas: a energia se conserva (${(drift * 100).toFixed(4)} % ≤ 0,2 % em 100 mil passos)`,
    );
    // A energia potencial por partícula contra o valor publicado, corrigida pela diferença de temperatura (a
    // inclinação da energia com a temperatura neste estado: a capacidade térmica configuracional, ~1,2 por partícula).
    const expected = NIST.energy + 1.2 * (meanTemperature - NIST.temperature);
    log(
        `gas: a energia potencial por partícula ${published.toFixed(4)} em ${snapshots} amostras (NIST ${NIST.energy} a T* = ${NIST.temperature}; ${expected.toFixed(4)} na temperatura medida)`,
    );
    check(
        Math.abs(published / expected - 1) <= 0.01,
        `gas: a energia por partícula a ${((published / expected - 1) * 100).toFixed(2)} % da publicada (limite 1 %)`,
    );
    // A distribuição de distâncias contra a simulação de 64 bits: 512 partículas, o mesmo estado, outra trajetória.
    const t0 = performance.now();
    const reference = pairReferenceLattice(8, NIST.density, NIST.temperature, LJ, 11);
    const gaussian = seededGaussian(5);
    for (let k = 0; k < 1500; k++)
        pairReferenceStep(reference, TIME_STEP, {
            friction: 2,
            energy: NIST.temperature,
            gaussian,
        });
    const gr = new Float64Array(bins);
    const REF_SNAPSHOTS = 12;
    for (let s = 0; s < REF_SNAPSHOTS; s++) {
        for (let k = 0; k < 100; k++) pairReferenceStep(reference, TIME_STEP);
        const one = radialDistribution(reference.positions, reference.side, reach, bins);
        for (let b = 0; b < bins; b++) gr[b]! += one[b]! / REF_SNAPSHOTS;
    }
    let worst = 0;
    let peak = 0;
    let peakAt = 0;
    let peakRef = 0;
    for (let b = 0; b < bins; b++) {
        worst = Math.max(worst, Math.abs(g[b]! - gr[b]!));
        if (g[b]! > peak) {
            peak = g[b]!;
            peakAt = ((b + 0.5) * reach) / bins;
        }
        peakRef = Math.max(peakRef, gr[b]!);
    }
    log(
        `gas: g(r) em ${bins} faixas até ${reach}σ — o primeiro pico ${peak.toFixed(3)} em ${peakAt.toFixed(3)}σ (na referência de 64 bits ${peakRef.toFixed(3)}); a maior diferença ${worst.toFixed(3)}; a referência levou ${((performance.now() - t0) / 1000).toFixed(1)} s`,
    );
    check(
        peak > 2.4 && peak < 3.2 && Math.abs(peakAt - 1.1) <= 0.06,
        `gas: o primeiro pico do líquido (${peak.toFixed(3)} em ${peakAt.toFixed(3)}σ)`,
    );
    check(
        worst <= 0.12,
        `gas: a distribuição de distâncias a ${worst.toFixed(3)} da referência (limite 0,12)`,
    );
    app.dispose();
}

/** O Lennard-Jones escrito pelo autor: o mesmo do pronto (deslocado para zero no corte). */
const AUTHOR_LJ = `
fn pair_force_fn(a: PairSide, b: PairSide, r: vec3f, data: PairForceFnParams) -> PairResult {
    let d2 = dot(r, r);
    let s2 = data.sigma * data.sigma / d2;
    let s6 = s2 * s2 * s2;
    let c2 = data.sigma * data.sigma / (data.cutoff * data.cutoff);
    let c6 = c2 * c2 * c2;
    let force = (24.0 * data.epsilon * s6 * (2.0 * s6 - 1.0) / d2) * r;
    let energy = 4.0 * data.epsilon * (s6 * (s6 - 1.0) - c6 * (c6 - 1.0));
    return PairResult(force, energy, 0.0);
}`;

async function caseAutor(): Promise<void> {
    const PER_SIDE = 6;
    const start = pairReferenceLattice(PER_SIDE, 0.5, 1.0, LJ, 3);
    const n = PER_SIDE ** 3;
    const side = start.side;
    /** A cena com as partículas alternando entre duas espécies e a interação `how` entre elas. */
    const run = async (
        how: 'pronta' | 'autor' | 'todas',
    ): Promise<{ energy: number; positions: Float64Array }> => {
        const app = await createApp();
        const a = new Species({ mass: 1 });
        const b = new Species({ mass: 1 });
        const domain = new PairDomain({
            species: [a, b],
            size: [side, side, side],
            center: [side / 2, side / 2, side / 2],
            periodic: true,
            timeStep: 0.004,
            stepsPerFrame: 25,
            skin: 1,
        });
        app.world.insert(domain);
        const lj = (x: Species, y: Species): PairInteraction =>
            new PairInteraction({
                a: x,
                b: y,
                kind: 'lennardJones',
                epsilon: 1,
                sigma: 1,
                cutoff: 2.5,
            });
        if (how === 'autor')
            app.world.insert(
                new PairInteraction({
                    a,
                    b,
                    cutoff: 2.5,
                    function: {
                        code: AUTHOR_LJ,
                        params: { epsilon: 'f32', sigma: 'f32', cutoff: 'f32' },
                        values: { epsilon: 1, sigma: 1, cutoff: 2.5 },
                    },
                }),
            );
        else app.world.insert(lj(a, b));
        if (how === 'todas') {
            app.world.insert(lj(a, a));
            app.world.insert(lj(b, b));
        }
        const body = new PairBody({
            domain,
            species: Array.from({ length: n }, (_, i) => (i % 2 === 0 ? a : b)),
            positions: start.positions,
            velocities: start.velocities,
        });
        app.world.insert(body);
        app.world.insert(new EnergyMeter());
        await app.whenReady({ timeoutMs: 120_000 });
        // 200 passos: a trajetória ainda é a mesma nas duas contas (depois o caos as separa).
        await frames(app, 8);
        const e = await energyOf(app, body);
        const state = await stateOf(app, body);
        app.dispose();
        return { energy: e.kinetic + e.pairs, positions: state.positions };
    };
    const ready = await run('pronta');
    const author = await run('autor');
    const all = await run('todas');
    let apart = 0;
    for (let k = 0; k < ready.positions.length; k++) {
        const d = ready.positions[k]! - author.positions[k]!;
        apart = Math.max(apart, Math.abs(d - side * Math.round(d / side)));
    }
    log(
        `autor: ${n} partículas de duas espécies, 200 passos — energia total com a interação pronta ${ready.energy.toFixed(4)}, com a do autor ${author.energy.toFixed(4)}; a maior distância entre as duas trajetórias ${apart.toExponential(2)}σ; com a interação em todos os pares ${all.energy.toFixed(4)}`,
    );
    check(
        Math.abs(author.energy / ready.energy - 1) <= 1e-3,
        `autor: a função do autor dá a energia da pronta (${((author.energy / ready.energy - 1) * 100).toFixed(4)} %)`,
    );
    check(apart <= 0.02, `autor: e a mesma trajetória (${apart.toExponential(2)}σ)`);
    check(
        Math.abs(all.energy - ready.energy) > 0.05 * Math.abs(ready.energy),
        'autor: a interação entre as duas espécies não vale para os pares da mesma espécie',
    );
}

async function caseCalor(): Promise<void> {
    const app = await createApp();
    const grain = new Species({ mass: 1 });
    const domain = new PairDomain({
        species: [grain],
        size: [4, 4, 4],
        periodic: false,
        timeStep: 0.01,
        stepsPerFrame: 10,
    });
    app.world.insert(domain);
    app.world.insert(
        new PairInteraction({ a: grain, b: grain, kind: 'heat', conductance: 2, cutoff: 1 }),
    );
    // Duas encostadas (a 0,5) e uma longe: só as duas trocam calor.
    const body = new PairBody({
        domain,
        species: grain,
        positions: [-0.25, 0, 0, 0.25, 0, 0, 1.5, 1.5, 1.5],
        temperatures: [100, 300, 500],
    });
    app.world.insert(body);
    await app.whenReady({ timeoutMs: 120_000 });
    await frames(app, 6);
    const early = (await stateOf(app, body)).temperatures;
    await frames(app, 120);
    const late = (await stateOf(app, body)).temperatures;
    log(
        `calor: as temperaturas (100, 300, 500) depois de 60 passos (${early.map((t) => t.toFixed(2)).join(', ')}) e de 1260 (${late.map((t) => t.toFixed(3)).join(', ')})`,
    );
    check(
        early[0]! > 100 && early[1]! < 300 && Math.abs(early[0]! + early[1]! - 400) <= 0.01,
        `calor: o que uma ganha a outra perde (a soma ${(early[0]! + early[1]!).toFixed(4)})`,
    );
    check(
        Math.abs(late[0]! - 200) <= 0.5 && Math.abs(late[1]! - 200) <= 0.5,
        `calor: as duas chegam à média (${late[0]!.toFixed(3)} e ${late[1]!.toFixed(3)})`,
    );
    check(late[2] === 500, `calor: a que está além do corte não troca (${late[2]})`);
    app.dispose();
}

async function caseParedes(): Promise<void> {
    const app = await createApp();
    const ball = new Species({ mass: 2 });
    const domain = new PairDomain({
        species: [ball],
        size: [2, 2, 2],
        periodic: [false, true, false],
        timeStep: 0.01,
        stepsPerFrame: 10,
    });
    app.world.insert(domain);
    // A primeira vai contra a parede +x; a segunda sai por +y (periódico) e volta por −y.
    const body = new PairBody({
        domain,
        species: ball,
        positions: [0.5, 0, 0, 0, 0.5, 0],
        velocities: [1, 0, 0, 0, 1, 0],
    });
    app.world.insert(body);
    app.world.insert(new EnergyMeter());
    await app.whenReady({ timeoutMs: 120_000 });
    // 100 passos: um tempo de 1 — a primeira anda 0,5 até a parede e volta 0,5; a segunda dá a volta.
    await frames(app, 10);
    const state = await stateOf(app, body);
    const e = await energyOf(app, body);
    const p = state.positions;
    const v = state.velocities;
    log(
        `paredes: a que bate na parede em (${p[0]!.toFixed(4)}, ${p[1]!.toFixed(4)}) com velocidade ${v[0]!.toFixed(4)}; a que dá a volta em y = ${p[4]!.toFixed(4)} com velocidade ${v[4]!.toFixed(4)}; energia cinética ${e.kinetic.toFixed(4)}`,
    );
    check(
        Math.abs(p[0]! - 0.5) <= 1e-3 && Math.abs(v[0]! + 1) <= 1e-5,
        'paredes: a partícula reflete na parede',
    );
    check(
        Math.abs(p[4]! + 0.5) <= 1e-3 && Math.abs(v[4]! - 1) <= 1e-5,
        'paredes: no eixo periódico ela sai por um lado e entra pelo outro',
    );
    check(
        Math.abs(e.kinetic - 2) <= 1e-4,
        `paredes: a energia cinética é a das duas (${e.kinetic.toFixed(5)}, esperado 2)`,
    );
    app.dispose();
}

/**
 * Uma cadeia de `n` unidades em hélice (8 por volta, raio 1,2, ligação de comprimento 1): as posições, as ligações, os
 * ângulos e as torções, com os valores de repouso da própria hélice.
 */
function helixChain(n: number): {
    positions: Float64Array;
    pairs: number[];
    triples: number[];
    quads: number[];
    angle: number;
    torsion: number;
    length: number;
} {
    const radius = 1.2;
    const turn = Math.PI / 4;
    const chord = 2 * radius * Math.sin(turn / 2);
    const rise = Math.sqrt(1 - chord * chord);
    const positions = new Float64Array(3 * n);
    for (let i = 0; i < n; i++) {
        positions[3 * i] = (i + 0.5) * rise;
        positions[3 * i + 1] = radius * Math.cos(i * turn);
        positions[3 * i + 2] = radius * Math.sin(i * turn);
    }
    const at = (i: number): [number, number, number] => [
        positions[3 * i]!,
        positions[3 * i + 1]!,
        positions[3 * i + 2]!,
    ];
    const pairs: number[] = [];
    const triples: number[] = [];
    const quads: number[] = [];
    for (let i = 0; i + 1 < n; i++) pairs.push(i, i + 1);
    for (let i = 0; i + 2 < n; i++) triples.push(i, i + 1, i + 2);
    for (let i = 0; i + 3 < n; i++) quads.push(i, i + 1, i + 2, i + 3);
    return {
        positions,
        pairs,
        triples,
        quads,
        angle: angleOf(at(0), at(1), at(2)),
        torsion: torsionOf(at(0), at(1), at(2), at(3)),
        length: n * rise,
    };
}

async function caseCadeia(): Promise<void> {
    const N = 1000;
    const chain = helixChain(N);
    const BOND = 400;
    const ANGLE = 40;
    const TORSION = 1;
    // O corte alcança a volta seguinte da hélice (a 3,2).
    const CUTOFF = 3.5;
    // A torção com o mínimo na da hélice: k·(1 + cos(3·φ − φ₀)) com 3·φ − φ₀ = π.
    const phase = 3 * chain.torsion - Math.PI;
    const size: [number, number, number] = [1.03 * chain.length + 8, 12, 12];
    const center: [number, number, number] = [chain.length / 2, 0, 0];
    /** A cena da cadeia com o passo `timeStep` e as velocidades `velocities`. */
    const scene = async (
        timeStep: number,
        stepsPerFrame: number,
        velocities?: Float64Array,
        positions: Float64Array = chain.positions,
    ): Promise<{ app: Application; body: PairBody; domain: PairDomain }> => {
        const app = await createApp();
        const bead = new Species({ mass: 1 });
        const domain = new PairDomain({
            species: [bead],
            size,
            center,
            timeStep,
            stepsPerFrame,
            skin: 1,
        });
        app.world.insert(domain);
        app.world.insert(
            new PairInteraction({
                a: bead,
                b: bead,
                kind: 'lennardJones',
                epsilon: 1,
                sigma: 1,
                cutoff: CUTOFF,
            }),
        );
        const body = new PairBody({
            domain,
            species: bead,
            positions,
            ...(velocities === undefined ? {} : { velocities }),
            bonds: { pairs: chain.pairs, restLength: 1, stiffness: BOND },
            angles: { triples: chain.triples, restAngle: chain.angle, stiffness: ANGLE },
            torsions: { quads: chain.quads, phase, stiffness: TORSION, multiplicity: 3 },
            exclusionReach: 3,
        });
        app.world.insert(body);
        app.world.insert(new EnergyMeter());
        await app.whenReady({ timeoutMs: 120_000 });
        return { app, body, domain };
    };
    // A energia de uma configuração contra a conta de 64 bits: as ligações, os ângulos, as torções e os pares além de
    // três ligações (as exclusões).
    const reference = (positions: Float64Array): number => {
        const at = (i: number): [number, number, number] => [
            positions[3 * i]!,
            positions[3 * i + 1]!,
            positions[3 * i + 2]!,
        ];
        let energy = 0;
        for (let i = 0; i + 1 < N; i++) energy += bondReference(at(i), at(i + 1), 1, BOND).energy;
        for (let i = 0; i + 2 < N; i++)
            energy += angleReference(at(i), at(i + 1), at(i + 2), chain.angle, ANGLE).energy;
        for (let i = 0; i + 3 < N; i++)
            energy += torsionReference(
                at(i),
                at(i + 1),
                at(i + 2),
                at(i + 3),
                phase,
                TORSION,
                3,
            ).energy;
        const lj: PairReferenceEntry = { lennardJones: { epsilon: 1, sigma: 1, cutoff: CUTOFF } };
        for (let i = 0; i < N; i++)
            for (let j = i + 4; j < N; j++) {
                const a = at(i);
                const b = at(j);
                energy += pairReferenceForce(lj, 0, 0, [
                    a[0] - b[0],
                    a[1] - b[1],
                    a[2] - b[2],
                ]).energy;
            }
        return energy;
    };
    // A cadeia esticada 3 %: as ligações, os ângulos e as torções fora do repouso.
    const stretched = chain.positions.map(
        (x, k) => (k % 3 === 0 ? center[0] : 0) + 1.03 * (x - (k % 3 === 0 ? center[0] : 0)),
    );
    const still = await scene(1e-7, 1, undefined, stretched);
    await frames(still.app, 3);
    const rest = (await energyOf(still.app, still.body)).pairs;
    still.app.dispose();
    const expected = reference(stretched);
    log(
        `cadeia: ${N} unidades em hélice (ângulo ${((chain.angle * 180) / Math.PI).toFixed(2)}°, torção ${((chain.torsion * 180) / Math.PI).toFixed(2)}°), ${chain.pairs.length / 2} ligações, ${chain.triples.length / 3} ângulos, ${chain.quads.length / 4} torções; a energia potencial da cadeia esticada 3 % ${rest.toFixed(4)} (64 bits: ${expected.toFixed(4)})`,
    );
    check(
        Math.abs(rest - expected) <= 1e-3 * Math.abs(expected),
        `cadeia: a energia das ligações, das exclusões e dos pares é a da conta de 64 bits (${((rest / expected - 1) * 100).toFixed(4)} %)`,
    );
    // A dinâmica: velocidades térmicas (temperatura 0,3), sem termostato; 10 mil passos.
    const gaussian = seededGaussian(21);
    const velocities = Float64Array.from({ length: 3 * N }, () => Math.sqrt(0.3) * gaussian());
    const { app, body, domain } = await scene(0.004, 25, velocities);
    await frames(app, 2);
    const first = await energyOf(app, body);
    const e0 = first.kinetic + first.pairs;
    let drift = 0;
    let moved = 0;
    for (let f = 1; f <= 400; f++) {
        app.step(DT);
        await new Promise((r) => setTimeout(r, 0));
        if (f % 40 !== 0) continue;
        const e = await energyOf(app, body);
        drift = Math.max(drift, Math.abs(e.kinetic + e.pairs - e0));
        moved = Math.max(moved, (await statsOf(app, domain)).moved);
    }
    const last = await energyOf(app, body);
    const state = await stateOf(app, body);
    let mean = 0;
    let longest = 0;
    for (let i = 0; i + 1 < N; i++) {
        const d = Math.hypot(
            state.positions[3 * i]! - state.positions[3 * i + 3]!,
            state.positions[3 * i + 1]! - state.positions[3 * i + 4]!,
            state.positions[3 * i + 2]! - state.positions[3 * i + 5]!,
        );
        mean += d / (N - 1);
        longest = Math.max(longest, d);
    }
    // O desvio medido contra a energia cinética (a total passa perto de zero).
    const scale = first.kinetic;
    log(
        `cadeia: 10 mil passos — energia total ${e0.toFixed(2)} (cinética ${first.kinetic.toFixed(2)} → ${last.kinetic.toFixed(2)}), o maior desvio ${drift.toFixed(3)} (${((drift / scale) * 100).toFixed(3)} % da cinética de partida); ligação média ${mean.toFixed(4)}, a mais longa ${longest.toFixed(4)}; o maior deslocamento num quadro ${moved.toFixed(3)} (meia folga 0,5)`,
    );
    check(
        drift <= 0.01 * scale,
        `cadeia: a energia se conserva (${((drift / scale) * 100).toFixed(3)} % ≤ 1 %)`,
    );
    check(
        Math.abs(mean - 1) <= 0.02 && longest <= 1.3 && Number.isFinite(last.kinetic),
        `cadeia: a cadeia fica inteira (ligação média ${mean.toFixed(4)}, a mais longa ${longest.toFixed(4)})`,
    );
    check(moved <= 0.5, `cadeia: a folga da grade bastou (${moved.toFixed(3)} ≤ 0,5)`);
    app.dispose();
}

/** O erro relativo médio quadrático de `values` contra `exact`. */
function rmsError(values: ArrayLike<number>, exact: ArrayLike<number>): number {
    let error = 0;
    let norm = 0;
    for (let k = 0; k < exact.length; k++) {
        error += (values[k]! - exact[k]!) ** 2;
        norm += exact[k]! ** 2;
    }
    return Math.sqrt(error / norm);
}

/** As forças (massa × aceleração) das partículas de um corpo, lidas da GPU. */
async function forcesOf(app: Application, body: PairBody): Promise<Float64Array> {
    const read = (await app.resources.read(body, 'body')) as { acc: number[]; vel: number[] };
    const forces = new Float64Array(3 * body.count);
    for (let i = 0; i < body.count; i++)
        for (let k = 0; k < 3; k++) forces[3 * i + k] = read.acc[4 * i + k]! * read.vel[4 * i + 3]!;
    return forces;
}

/**
 * A soma por árvore da força elétrica contra a soma direta em 64 bits (T095): duas mil cargas de sinais alternados
 * numa nuvem, três ângulos de abertura — o erro relativo da força e os nós visitados por partícula.
 */
async function caseArvore(): Promise<void> {
    const N = 2000;
    const gaussian = seededGaussian(31);
    const positions = new Float64Array(3 * N);
    const charges = new Float64Array(N);
    for (let i = 0; i < N; i++) {
        for (let k = 0; k < 3; k++)
            positions[3 * i + k] = Math.max(-9, Math.min(9, 3 * gaussian()));
        charges[i] = (i % 2 === 0 ? 1 : -1) * (0.5 + (i % 5) * 0.25);
    }
    const exact = directField(positions, charges);
    for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) exact[3 * i + k]! *= charges[i]!;
    const kinds = [...new Set(charges)].sort((x, y) => x - y);
    /** As forças da GPU com o ângulo `theta`, os nós visitados por partícula e o tempo do passo. */
    const run = async (
        theta: number,
    ): Promise<{ error: number; visited: number; cut: number; energy: number }> => {
        const app = await createApp();
        const species = kinds.map((charge) => new Species({ mass: 1, charge }));
        const domain = new PairDomain({
            species,
            size: [20, 20, 20],
            timeStep: 1e-9,
            stepsPerFrame: 1,
        });
        app.world.insert(domain);
        app.world.insert(new ElectricLongRange({ constant: 1, openingAngle: theta }));
        const body = new PairBody({
            domain,
            species: Array.from(charges, (q) => species[kinds.indexOf(q)]!),
            positions,
        });
        app.world.insert(body);
        app.world.insert(new EnergyMeter());
        await app.whenReady({ timeoutMs: 120_000 });
        await frames(app, 4);
        const forces = await forcesOf(app, body);
        const read = (await app.resources.read(domain, 'stats')) as { w: ArrayLike<number> };
        const energy = (await energyOf(app, body)).pairs;
        app.dispose();
        return {
            error: rmsError(forces, exact),
            // Duas descidas por quadro (o começo e o passo).
            visited: read.w[PAIR_STAT.treeVisited]! / (2 * N),
            cut: read.w[PAIR_STAT.treeCut]!,
            energy,
        };
    };
    // A energia elétrica total em 64 bits: ½·Σ q·φ.
    let energy = 0;
    for (let i = 0; i < N; i++)
        for (let j = i + 1; j < N; j++)
            energy +=
                (charges[i]! * charges[j]!)
                / Math.hypot(
                    positions[3 * i]! - positions[3 * j]!,
                    positions[3 * i + 1]! - positions[3 * j + 1]!,
                    positions[3 * i + 2]! - positions[3 * j + 2]!,
                );
    const results: {
        theta: number;
        error: number;
        visited: number;
        cut: number;
        energy: number;
    }[] = [];
    for (const theta of [0.8, 0.5, 0.3, 0]) results.push({ theta, ...(await run(theta)) });
    for (const r of results)
        log(
            `arvore: abertura ${r.theta} — erro relativo da força ${(r.error * 100).toFixed(4)} %, ${r.visited.toFixed(0)} nós por partícula, ${r.cut} descidas cortadas; energia ${r.energy.toFixed(3)} (64 bits: ${energy.toFixed(3)})`,
        );
    const [wide, standard, narrow, direct] = results as [
        (typeof results)[0],
        (typeof results)[0],
        (typeof results)[0],
        (typeof results)[0],
    ];
    // O limiar publicado da força: 1 % no ângulo padrão (0,5).
    check(
        standard.error <= 0.01,
        `arvore: no ângulo padrão o erro da força fica em ${(standard.error * 100).toFixed(4)} % (limite 1 %)`,
    );
    check(
        narrow.error < standard.error && standard.error < wide.error,
        `arvore: o erro cai com o ângulo (${(wide.error * 100).toFixed(4)} % → ${(standard.error * 100).toFixed(4)} % → ${(narrow.error * 100).toFixed(4)} %)`,
    );
    check(
        direct.error <= 1e-4,
        `arvore: com abertura zero é a soma direta (${(direct.error * 100).toFixed(5)} %)`,
    );
    check(
        standard.visited < N / 2 && wide.visited < standard.visited,
        `arvore: no ângulo padrão cada partícula visita ${standard.visited.toFixed(0)} nós (a soma direta, ${N})`,
    );
    check(
        results.every((r) => r.cut === 0),
        'arvore: nenhuma descida passou do orçamento',
    );
    check(
        Math.abs(standard.energy / energy - 1) <= 0.01,
        `arvore: a energia elétrica a ${((standard.energy / energy - 1) * 100).toFixed(3)} % da de 64 bits`,
    );
}

const CASES: Record<string, () => Promise<void>> = {
    arvore: caseArvore,
    cadeia: caseCadeia,
    paredes: caseParedes,
    calor: caseCalor,
    autor: caseAutor,
    gas: caseGas,
};

async function main(): Promise<void> {
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && !only.split('-').includes(name)) continue;
        log(`caso ${name}`);
        await run();
        await new Promise((r) => setTimeout(r, 500));
    }
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('MOLECULES SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
