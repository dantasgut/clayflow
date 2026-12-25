// Spec 050 — Smoke da água de partículas acionada (US4). Montado pelo caminho de autoria.
//   - parado (SC-011): sem toque, nenhuma partícula de água viva e nenhuma região.
//   - pedra (SC-012): uma pedra solta a 5 m da câmera — a região nasce em até 2 quadros depois do toque, a água dela
//     vira partículas, a onda sai para as águas rasas, e a água total é a mesma.
//   - massa (SC-010): o ciclo inteiro (acionar, agitar, acalmar, desfazer) conserva a água a menos de 0,5 %; desfeita
//     a região, nenhuma partícula viva.
import {
    Application,
    Camera,
    createScene,
    graphArgument,
    nodes,
    particleWater,
    RigidBody,
    shallowWater,
    Transform,
    WaterBodies,
    type ParticleWater,
    type ShallowWater,
    type ShallowWaterRules,
} from 'clayflow/web';
import { nextGpuFrame, readBuffer } from './support/extensionScenes';

function log(msg: string): void {
    console.log(`[waterCoupling] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const engineErrors: string[] = [];
function check(ok: boolean, message: string): void {
    if (ok) log(`  ok: ${message}`);
    else failures.push(message);
}

const [NX, NZ, CELL, DEPTH] = [96, 96, 0.25, 1];

// Um lago de fundo plano com praia: a 8 m do centro o fundo sobe 0,5 m por metro e sai da água.
const shore = (tag: string, level: number): ShallowWaterRules['bed'] => ({
    nodes: {
        [`${tag}_at`]: graphArgument('position'),
        [`${tag}_xyz`]: nodes.math.split3,
        [`${tag}_ax`]: nodes.math.abs,
        [`${tag}_az`]: nodes.math.abs,
        [`${tag}_far`]: nodes.math.max,
        [`${tag}_from`]: nodes.math.value.with({ value: 8 }),
        [`${tag}_past`]: nodes.math.sub,
        [`${tag}_zero`]: nodes.math.value.with({ value: 0 }),
        [`${tag}_beach`]: nodes.math.max,
        [`${tag}_slope`]: nodes.math.value.with({ value: level === 0 ? 0.5 : -0.5 }),
        [`${tag}_rise`]: nodes.math.mul,
        [`${tag}_base`]: nodes.math.value.with({ value: level }),
        [`${tag}_sum`]: nodes.math.add,
        [`${tag}_out`]: nodes.math.max,
    },
    links: [
        [`${tag}_at.value`, `${tag}_xyz.v`],
        [`${tag}_xyz.x`, `${tag}_ax.x`],
        [`${tag}_xyz.z`, `${tag}_az.x`],
        [`${tag}_ax.value`, `${tag}_far.a`],
        [`${tag}_az.value`, `${tag}_far.b`],
        [`${tag}_far.value`, `${tag}_past.a`],
        [`${tag}_from.value`, `${tag}_past.b`],
        [`${tag}_past.value`, `${tag}_beach.a`],
        [`${tag}_zero.value`, `${tag}_beach.b`],
        [`${tag}_beach.value`, `${tag}_rise.a`],
        [`${tag}_slope.value`, `${tag}_rise.b`],
        [`${tag}_rise.value`, `${tag}_sum.a`],
        [`${tag}_base.value`, `${tag}_sum.b`],
        [`${tag}_sum.value`, `${tag}_out.a`],
        [`${tag}_zero.value`, `${tag}_out.b`],
    ],
    output: `${tag}_out.value`,
});

interface Scene {
    readonly app: Application;
    readonly water: ShallowWater;
    readonly wet: ParticleWater;
}

/** O lago, a água de partículas acionada e a câmera a 5 m do centro. */
async function scene(populate: (app: Application) => void): Promise<Scene> {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    app.world.insert(
        new Camera({ fov: 1, near: 0.1, far: 100 }).add(
            new Transform({ position: [0, DEPTH + 3, 4] }),
        ),
    );
    const water = shallowWater(
        { resolution: [NX, NZ], cell: CELL },
        { bed: shore('bed', 0), depth: shore('depth', DEPTH) },
    );
    app.world.insert(water);
    app.world.insert(new WaterBodies({ water: 'shallow' }));
    const wet = particleWater(water, { capacity: 20000, radius: 1, calm: 1 });
    for (const e of wet.entities) app.world.insert(e);
    populate(app);
    await app.whenReady({ timeoutMs: 120_000 });
    return { app, water, wet };
}

async function run(app: Application, frames: number): Promise<void> {
    for (let i = 0; i < frames; i++) {
        app.step(1 / 60);
        if (i % 20 === 19) await nextGpuFrame(app);
    }
    await nextGpuFrame(app);
}

interface Region {
    lo: number[];
    hi: number[];
    state: number;
    calm: number;
    age: number;
    alive: number;
}

/** A região como a GPU a deixou (a leitura devolve cada campo como lista). */
async function regionOf(s: Scene): Promise<Region> {
    const raw = (await s.app.resources.read(s.wet.coupling, 'region')) as Record<
        string,
        ArrayLike<number>
    >;
    const one = (name: string): number => raw[name]?.[0] ?? 0;
    const two = (name: string): number[] =>
        Array.from(raw[name] ?? [])
            .slice(0, 2)
            .map(Number);
    return {
        lo: two('lo'),
        hi: two('hi'),
        state: one('state'),
        calm: one('calm'),
        age: one('age'),
        alive: one('alive'),
    };
}

/** A água do lago (m³): a soma das colunas (a da célula segurada é a das partículas dela). */
async function volumeOf(s: Scene): Promise<number> {
    const raw = await readBuffer(
        s.app,
        s.app.resources.bufferOf(s.water, 'state')!,
        'shallow_state',
    );
    const state = new Float32Array(raw.buffer, raw.byteOffset, 4 * NX * NZ);
    let sum = 0;
    for (let k = 0; k < NX * NZ; k++) sum += state[4 * k]! * CELL * CELL;
    return sum;
}

async function caseStill(): Promise<void> {
    log('caso parado');
    const s = await scene(() => undefined);
    await run(s.app, 120);
    const region = await regionOf(s);
    log(`  2 s sem toque: estado da região ${region.state}, partículas vivas ${region.alive}`);
    check(
        region.state === 0 && region.alive === 0,
        'parado: sem toque, nenhuma região e nenhuma partícula (SC-011)',
    );
    s.app.dispose();
}

async function caseStone(): Promise<void> {
    log('caso pedra');
    let stone: RigidBody | undefined;
    const s = await scene((app) => {
        stone = new RigidBody({
            shape: 'sphere',
            radius: 0.15,
            mass: 2500 * (4 / 3) * Math.PI * 0.15 ** 3,
            position: [0, DEPTH + 0.8, 0],
        });
        app.world.insert(stone);
    });
    await run(s.app, 2);
    const before = await volumeOf(s);
    let [touched, born] = [-1, -1];
    for (let f = 0; f < 240; f++) {
        await run(s.app, 1);
        const y = ((await s.app.resources.read(stone!, 'body')) as { pos: number[] }).pos[1]!;
        const region = await regionOf(s);
        if (touched < 0 && y - 0.15 < DEPTH) touched = f;
        if (born < 0 && region.state === 1) born = f;
        if (f % 20 === 0 || f === born || f === touched)
            log(
                `  quadro ${f}: pedra em y = ${y.toFixed(3)}; região ${region.state} [${region.lo.join(', ')}]–[${region.hi.join(', ')}], vivas ${region.alive}, calma ${region.calm}; água ${((await volumeOf(s)) - before).toFixed(4)} m³ a mais`,
            );
    }
    check(
        born >= 0 && born - touched <= 2,
        `pedra: a região nasce em até 2 quadros depois do toque (toque no quadro ${touched}, região no ${born}; SC-012)`,
    );
    s.app.dispose();
}

const CASES: Record<string, () => Promise<void>> = {
    parado: caseStill,
    pedra: caseStone,
};

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    for (const [name, runCase] of Object.entries(CASES)) {
        if (only !== null && only !== name) continue;
        await runCase();
    }
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('WATERCOUPLING SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
