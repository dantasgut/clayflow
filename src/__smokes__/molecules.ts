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
//   - paredes (T079): sem limites periódicos a partícula reflete nas paredes da caixa.
// Para rodar: `npm run smoke -- molecules [--query "case=gas"]`. Resultado: `MOLECULES SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    Camera,
    createScene,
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

const CASES: Record<string, () => Promise<void>> = {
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
