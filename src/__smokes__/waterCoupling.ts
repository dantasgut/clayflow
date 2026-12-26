// Spec 050 — Smoke da água de partículas acionada (US4). Montado pelo caminho de autoria.
//   - parado (SC-011): sem toque, nenhuma partícula de água viva e nenhuma região.
//   - pedra (SC-012): uma pedra solta a 5 m da câmera — a região nasce em até 2 quadros depois do toque, e a onda dela
//     anda nas águas rasas com a velocidade de fase da profundidade (medida entre 10 e 20 m, a menos de 5 %).
//   - massa (SC-010): o ciclo inteiro (acionar, agitar, acalmar, desfazer) conserva a água a menos de 0,5 %; em
//     repouso, com a região viva, a água das partículas e a de fora ficam no mesmo nível (a menos de 1 cm); desfeita a
//     região, nenhuma partícula viva.
//   - segue: com `follow`, a região nasce sem toque na água perto da vista, anda atrás da câmera (20 m em 5 s) sem se
//     desfazer, a água se conserva com a caixa andando, a junção fica sem degrau depois de parar, e com a vista longe a
//     região se desfaz e a água volta.
//   - custo (SC-014): o que a região viva acrescenta ao quadro não passa do que as mesmas partículas custam num
//     tanque com a mesma física, medido na mesma rodada.
import {
    Application,
    Camera,
    createScene,
    graphArgument,
    nodes,
    FluidBody,
    freshWater,
    ParticlePhysics,
    particleWater,
    RigidBody,
    shallowWater,
    Transform,
    WaterBodies,
    type GpuFrameTimedPayload,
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

const [NZ, CELL, DEPTH] = [96, 0.25, 1];
// As células ao longo de x (o caso da onda usa um lago comprido).
let NX = 96;

// Um lago de fundo plano com praia: a 8 m do centro o fundo sobe 0,5 m por metro e sai da água.
const shore = (
    tag: string,
    level: number,
    long = 8,
    floor = 0,
    center: readonly [number, number] = [0, 0],
): ShallowWaterRules['bed'] => ({
    nodes: {
        [`${tag}_at`]: graphArgument('position'),
        [`${tag}_xyz`]: nodes.math.split3,
        // O lago em volta do centro dele (a regra recebe o ponto do mundo).
        [`${tag}_cx`]: nodes.math.value.with({ value: center[0] }),
        [`${tag}_cz`]: nodes.math.value.with({ value: center[1] }),
        [`${tag}_dx`]: nodes.math.sub,
        [`${tag}_dz`]: nodes.math.sub,
        [`${tag}_ax`]: nodes.math.abs,
        [`${tag}_az`]: nodes.math.abs,
        // A praia começa a `long` m do centro em x e a 8 m em z.
        [`${tag}_gap`]: nodes.math.value.with({ value: long - 8 }),
        [`${tag}_near`]: nodes.math.sub,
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
        // A cota do fundo do lago (o lago fora da cota zero).
        [`${tag}_floor`]: nodes.math.value.with({ value: floor }),
        [`${tag}_final`]: nodes.math.add,
    },
    links: [
        [`${tag}_at.value`, `${tag}_xyz.v`],
        [`${tag}_xyz.x`, `${tag}_dx.a`],
        [`${tag}_cx.value`, `${tag}_dx.b`],
        [`${tag}_xyz.z`, `${tag}_dz.a`],
        [`${tag}_cz.value`, `${tag}_dz.b`],
        [`${tag}_dx.value`, `${tag}_ax.x`],
        [`${tag}_dz.value`, `${tag}_az.x`],
        [`${tag}_ax.value`, `${tag}_near.a`],
        [`${tag}_gap.value`, `${tag}_near.b`],
        [`${tag}_near.value`, `${tag}_far.a`],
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
        [`${tag}_out.value`, `${tag}_final.a`],
        [`${tag}_floor.value`, `${tag}_final.b`],
    ],
    output: `${tag}_final.value`,
});

interface Scene {
    readonly app: Application;
    readonly water: ShallowWater;
    readonly wet: ParticleWater;
    /** A posição da câmera. */
    readonly eye: Transform;
}

/** O lago, a água de partículas acionada e a câmera a 5 m do ponto `x` (onde a pedra cai). */
async function scene(
    populate: (app: Application) => void,
    options: {
        cells?: number;
        x?: number;
        calm?: number;
        profiling?: boolean;
        /** O centro do lago no plano e a cota do fundo (padrão: na origem, na cota zero). */
        center?: readonly [number, number];
        floor?: number;
        /** Com as partículas secundárias (espuma, borrifo, bolhas). */
        spray?: boolean;
        /** A distância da vista até onde a água é de partículas o tempo todo. */
        follow?: number;
    } = {},
): Promise<Scene> {
    NX = options.cells ?? 96;
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        ...(options.profiling === true
            ? { profiling: 'passes' as const, profilingCapacity: 256 }
            : {}),
    });
    app.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    const eye = new Transform({
        position: [
            (options.center?.[0] ?? 0) + (options.x ?? 0),
            (options.floor ?? 0) + DEPTH + 3,
            (options.center?.[1] ?? 0) + 4,
        ],
    });
    app.world.insert(new Camera({ fov: 1, near: 0.1, far: 100 }).add(eye));
    const long = 0.5 * NX * CELL - 4;
    const water = shallowWater(
        { resolution: [NX, NZ], cell: CELL, ...(options.center ? { center: options.center } : {}) },
        {
            bed: shore('bed', 0, long, options.floor ?? 0, options.center),
            depth: shore('depth', DEPTH, long, 0, options.center),
        },
    );
    app.world.insert(water);
    app.world.insert(new WaterBodies({ water: 'shallow' }));
    const wet = particleWater(water, {
        capacity: 20000,
        radius: 1,
        calm: options.calm ?? 1,
        depth: DEPTH,
        // `?look`: com a aparência da água nas partículas (o campo da superfície entra no quadro).
        ...(new URLSearchParams(location.search).get('look') === null
            ? {}
            : { look: freshWater() }),
        ...(options.spray === true ? { spray: true } : {}),
        ...(options.follow === undefined ? {} : { follow: options.follow }),
    });
    for (const e of wet.entities) app.world.insert(e);
    populate(app);
    await app.whenReady({ timeoutMs: 120_000 });
    return { app, water, wet, eye };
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

/** O estado das águas rasas (profundidade, velocidades, —) por célula. */
async function stateOf(s: Scene): Promise<Float32Array> {
    const raw = await readBuffer(
        s.app,
        s.app.resources.bufferOf(s.water, 'state')!,
        'shallow_state',
    );
    return new Float32Array(raw.buffer, raw.byteOffset, 4 * NX * NZ).slice();
}

/** A água do lago (m³): a soma das colunas (a da célula segurada é a das partículas dela). */
async function volumeOf(s: Scene): Promise<number> {
    const state = await stateOf(s);
    let sum = 0;
    for (let k = 0; k < NX * NZ; k++) sum += state[4 * k]! * CELL * CELL;
    return sum;
}

const stoneAt = (x: number, y = 0, z = 0): RigidBody =>
    new RigidBody({
        shape: 'sphere',
        radius: 0.15,
        mass: 2500 * (4 / 3) * Math.PI * 0.15 ** 3,
        position: [x, y + DEPTH + 0.8, z],
    });

async function caseStill(): Promise<void> {
    log('caso parado');
    const s = await scene(() => undefined);
    await run(s.app, 20);
    await run(s.app, 100);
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
    // Um lago de 64 m: a pedra cai a 20 m do centro; a onda é medida a 10 e a 20 m dela.
    const X = -20;
    let stone: RigidBody | undefined;
    const s = await scene(
        (app) => {
            stone = stoneAt(X);
            app.world.insert(stone);
        },
        { cells: 256, x: X },
    );
    const cellOf = (x: number): number =>
        Math.floor(NZ / 2) * NX + Math.round((x + 0.5 * (NX - 1) * CELL) / CELL);
    const probes = [cellOf(X + 10), cellOf(X + 20)];
    const arrival = [-1, -1];
    const peak = [0, 0];
    let [touched, born, alive] = [-1, -1, 0];
    for (let f = 0; f < 600; f++) {
        await run(s.app, 1);
        if (born < 0) {
            const y = ((await s.app.resources.read(stone!, 'body')) as { pos: number[] }).pos[1]!;
            const region = await regionOf(s);
            if (touched < 0 && y - 0.15 < DEPTH) touched = f;
            if (region.state === 1) born = f;
            continue;
        }
        if (f === born + 30) alive = (await regionOf(s)).alive;
        if (f % 2 !== 0) continue;
        const state = await stateOf(s);
        for (const [k, cell] of probes.entries()) {
            const lift = Math.abs(state[4 * cell]! - DEPTH);
            peak[k] = Math.max(peak[k]!, lift);
            // A chegada: a primeira vez que a superfície sai 1 mm do repouso.
            if (arrival[k]! < 0 && lift > 1e-3) arrival[k] = f;
        }
    }
    const speed = (10 * 60) / (arrival[1]! - arrival[0]!);
    const expected = Math.sqrt(9.80665 * DEPTH);
    log(
        `  a pedra toca a água no quadro ${touched}, a região nasce no ${born} (${alive} partículas meio segundo depois); a onda chega a 10 m no quadro ${arrival[0]} (${(1000 * peak[0]!).toFixed(1)} mm) e a 20 m no ${arrival[1]} (${(1000 * peak[1]!).toFixed(1)} mm): ${speed.toFixed(2)} m/s (√(g h) = ${expected.toFixed(2)} m/s)`,
    );
    check(
        born >= 0 && born - touched <= 2,
        `pedra: a região nasce em até 2 quadros depois do toque (SC-012)`,
    );
    check(alive > 10000, `pedra: a água da região vira partículas (${alive})`);
    check(
        arrival[0]! > 0
            && arrival[1]! > arrival[0]!
            && Math.abs(speed - expected) / expected < 0.05,
        `pedra: a onda anda nas águas rasas com a velocidade de fase (${speed.toFixed(2)} de ${expected.toFixed(2)} m/s; SC-012)`,
    );
    s.app.dispose();
}

/**
 * O degrau na junção (m): as células da borda da região menos as vizinhas de fora, na média de meio segundo (a contagem
 * de partículas de uma célula oscila de quadro a quadro: uma partícula são 4 mm de coluna); e as células da borda.
 */
async function junctionOf(s: Scene): Promise<{ step: number; cells: number }> {
    const held = await readBuffer(
        s.app,
        s.app.resources.bufferOf(s.water, 'held')!,
        'shallow_held',
    );
    const marks = new Float32Array(held.buffer, held.byteOffset, 4 * NX * NZ).slice();
    let [inside, cells, outside, around] = [0, 0, 0, 0];
    for (let read = 0; read < 10; read++) {
        await run(s.app, 3);
        const state = await stateOf(s);
        for (let j = 1; j < NZ - 1; j++)
            for (let i = 1; i < NX - 1; i++) {
                const k = j * NX + i;
                const next = [k - 1, k + 1, k - NX, k + NX];
                if (marks[4 * k]! > 0 && next.some((n) => marks[4 * n]! <= 0))
                    [inside, cells] = [inside + state[4 * k]!, cells + 1];
                else if (marks[4 * k]! <= 0 && next.some((n) => marks[4 * n]! > 0))
                    [outside, around] = [outside + state[4 * k]!, around + 1];
            }
    }
    return { step: inside / Math.max(cells, 1) - outside / Math.max(around, 1), cells };
}

async function caseMass(): Promise<void> {
    log('caso massa');
    let stone: RigidBody | undefined;
    const s = await scene(
        (app) => {
            stone = stoneAt(0);
            app.world.insert(stone);
        },
        { calm: 6 },
    );
    await run(s.app, 2);
    const before = await volumeOf(s);
    // Aciona e agita (a pedra entra aos 0,3 s); aos 5,3 s a água de dentro já assentou e a região segue viva.
    let seen = 0;
    for (let f = 0; f < 320; f += 20) {
        await run(s.app, 20);
        seen = Math.max(seen, (await regionOf(s)).alive);
    }
    const { step, cells } = await junctionOf(s);
    const active = await regionOf(s);
    const middle = await volumeOf(s);
    // Acalma e desfaz.
    let frames = 320;
    let region = active;
    while (region.state !== 0 && frames < 1500) {
        await run(s.app, 30);
        frames += 30;
        region = await regionOf(s);
    }
    await run(s.app, 30);
    region = await regionOf(s);
    const after = await volumeOf(s);
    log(
        `  no auge ${seen} partículas; aos 5,3 s, com a região viva (${active.alive} partículas): na borda, a água de dentro ${(100 * Math.abs(step)).toFixed(2)} cm ${step >= 0 ? 'acima' : 'abaixo'} da de fora, a água total ${(100 * (middle / before - 1)).toFixed(3)} % da inicial; desfeita aos ${(frames / 60).toFixed(1)} s: ${region.alive} partículas vivas, a água total ${(100 * (after / before - 1)).toFixed(3)} % da inicial`,
    );
    check(
        cells > 0 && active.state === 1,
        'massa: a região segue viva enquanto a água de dentro se move',
    );
    check(
        Math.abs(step) < 0.01,
        `massa: em repouso, o degrau na junção é menor que 1 cm (${(100 * step).toFixed(2)} cm; SC-010)`,
    );
    check(
        region.state === 0 && region.alive === 0,
        'massa: acalmada, a região se desfaz e nenhuma partícula fica viva',
    );
    check(
        Math.abs(middle / before - 1) < 0.005 && Math.abs(after / before - 1) < 0.005,
        `massa: a água total se conserva no ciclo inteiro (${(100 * (after / before - 1)).toFixed(3)} %; SC-010)`,
    );
    s.app.dispose();
}

async function caseFollow(): Promise<void> {
    log('caso segue');
    // Um lago de 64 m, parado; a câmera a 3 m da água anda 20 m ao longo dele em 5 s, com a água a menos de 6 m da
    // vista sempre de partículas.
    const [X0, X1, WALK, FOLLOW, HALF] = [-10, 10, 300, 6, 1];
    const s = await scene(() => undefined, { cells: 256, x: X0, follow: FOLLOW });
    const [height, z] = [DEPTH + 3, 4];
    // A água da caixa (m³).
    const BOX = (2 * HALF) ** 2 * DEPTH;
    // O centro da caixa no mundo (a célula c fica em origem + c × lado).
    const centreOf = (r: Region): [number, number] => [
        (0.5 * (r.lo[0]! + r.hi[0]! - 1) - 0.5 * (NX - 1)) * CELL,
        (0.5 * (r.lo[1]! + r.hi[1]! - 1) - 0.5 * (NZ - 1)) * CELL,
    ];
    await run(s.app, 2);
    const before = await volumeOf(s);
    await run(s.app, 8);
    const born = await regionOf(s);
    log(
        `  10 quadros sem toque, a vista a 3 m da água: estado da região ${born.state}, ${born.alive} partículas, o centro em (${centreOf(born)[0].toFixed(2)}; ${centreOf(born)[1].toFixed(2)}) m, a vista em (${X0}; ${z})`,
    );
    check(
        born.state === 1 && born.alive > 10000,
        `segue: a região nasce sem toque com a vista perto (${born.alive} partículas)`,
    );
    await run(s.app, 60);
    // A caminhada: a cada 5 quadros, a região (o erro do centro, a idade — que só cresce se ela não foi refeita) e a
    // água total.
    let [worst, worstAt, drift, low, high, alive] = [0, 0, 0, 1e9, 0, 0];
    let [kept, age] = [true, (await regionOf(s)).age];
    for (let f = 1; f <= WALK; f++) {
        const x = X0 + ((X1 - X0) * f) / WALK;
        s.eye.data.position = [x, height, z, 1];
        await run(s.app, 1);
        if (f % 5 !== 0) continue;
        const r = await regionOf(s);
        const c = centreOf(r);
        const error = Math.max(Math.abs(c[0] - x), Math.abs(c[1] - z));
        if (error > worst) [worst, worstAt] = [error, f];
        kept &&= r.state === 1 && r.age > age;
        age = r.age;
        [low, high] = [Math.min(low, r.alive), Math.max(high, r.alive)];
        alive = r.alive;
        if (f % 20 === 0) drift = Math.max(drift, Math.abs((await volumeOf(s)) - before));
    }
    const arrived = await regionOf(s);
    const walked = await volumeOf(s);
    log(
        `  a câmera de x = ${X0} a ${X1} m em ${(WALK / 60).toFixed(1)} s: o centro da caixa a no máximo ${worst.toFixed(2)} m da vista (no quadro ${worstAt}; a meia largura é ${HALF} m), a região ${kept ? 'a mesma do começo ao fim' : 'DESFEITA OU REFEITA no caminho'}, de ${low} a ${high} partículas (${alive} na chegada), o centro na chegada em (${centreOf(arrived)[0].toFixed(2)}; ${centreOf(arrived)[1].toFixed(2)}); a água total (${before.toFixed(1)} m³; a da caixa, ${BOX.toFixed(1)} m³) a no máximo ${(1000 * drift).toFixed(2)} litros da inicial no caminho, ${(1000 * (walked - before)).toFixed(2)} litros na chegada (${(100 * (walked / before - 1)).toFixed(4)} %)`,
    );
    check(kept, 'segue: a região anda com a vista sem se desfazer nem ser refeita');
    check(
        worst < HALF,
        `segue: o centro da caixa acompanha a vista (erro máximo ${worst.toFixed(2)} m, menor que a meia largura de ${HALF} m)`,
    );
    check(
        drift / before < 0.005 && Math.abs(walked / before - 1) < 0.005,
        `segue: a água total se conserva com a caixa andando (${(100 * (walked / before - 1)).toFixed(4)} %)`,
    );
    // O lago é grande perto da caixa: a mesma conta contra a água da caixa (a que troca de dono 80 vezes no caminho).
    check(
        drift < 0.005 * BOX,
        `segue: no caminho, a água total não sai da inicial mais que 0,5 % da água da caixa (${(1000 * drift).toFixed(2)} de ${(5 * BOX).toFixed(0)} litros)`,
    );
    // Parada: 3 s para a água assentar, e o degrau na junção.
    await run(s.app, 180);
    const { step, cells } = await junctionOf(s);
    const still = await regionOf(s);
    const middle = await volumeOf(s);
    log(
        `  parada há 3,5 s, a região viva (${still.alive} partículas): na borda, a água de dentro ${(100 * Math.abs(step)).toFixed(2)} cm ${step >= 0 ? 'acima' : 'abaixo'} da de fora; a água total a ${(1000 * (middle - before)).toFixed(2)} litros da inicial`,
    );
    check(
        cells > 0 && still.state === 1,
        'segue: com a vista perto e a água parada, a região segue viva',
    );
    check(
        Math.abs(step) < 0.01,
        `segue: parada depois de andar, o degrau na junção é menor que 1 cm (${(100 * step).toFixed(2)} cm)`,
    );
    // A vista longe (a 50 m da água, além de `follow`): a região se desfaz depois da calma e a água volta.
    s.eye.data.position = [X1, height + 50, z, 1];
    let frames = 0;
    let region = still;
    while (region.state !== 0 && frames < 900) {
        await run(s.app, 30);
        frames += 30;
        region = await regionOf(s);
    }
    await run(s.app, 30);
    region = await regionOf(s);
    const after = await volumeOf(s);
    log(
        `  a vista levada a 50 m da água: a região desfeita em ${(frames / 60).toFixed(1)} s (estado ${region.state}, ${region.alive} partículas vivas); a água total a ${(1000 * (after - before)).toFixed(2)} litros da inicial`,
    );
    check(
        region.state === 0 && region.alive === 0,
        'segue: com a vista longe, a região se desfaz e nenhuma partícula fica viva',
    );
    check(
        Math.abs(middle - before) < 0.005 * BOX && Math.abs(after - before) < 0.005 * BOX,
        `segue: a água volta toda às águas rasas (a ${(1000 * (after - before)).toFixed(2)} litros da inicial, de ${(5 * BOX).toFixed(0)})`,
    );
    s.app.dispose();
}

// Os estágios da água e das partículas: o que a região viva pode acrescentar ao quadro. (O estágio da apresentação
// fica de fora: na tela de 128 px do smoke o tempo dele varia de 5 a 15 ms de uma medida para a outra.)
const WATER_STAGES = [
    'PBFFlow',
    'WaterCouplingFlow',
    'ShallowWaterFlow',
    'WaterBodyFlow',
    'ParticleContactFlow',
    'FluidFieldFlow',
    'FluidSourceFlow',
];

/** A média do tempo de GPU dos estágios da água e das partículas (ms) em `frames` quadros. */
async function gpuCost(app: Application, frames: number): Promise<number> {
    const timings: GpuFrameTimedPayload[] = [];
    const off = app.events.on('gpuFrameTimed', (e) => timings.push(e));
    for (let k = 0; k < frames; k++) {
        app.step(1 / 60);
        await nextGpuFrame(app);
    }
    off();
    const each = timings.map((t) =>
        WATER_STAGES.reduce((a, name) => a + (t.flowsMs[name] ?? 0), 0),
    );
    return each.reduce((a, v) => a + v, 0) / Math.max(1, each.length);
}

async function caseCost(): Promise<void> {
    log('caso custo');
    const s = await scene(
        (app) => {
            app.world.insert(stoneAt(0));
        },
        { calm: 30, profiling: true },
    );
    // Sem região: os 15 primeiros quadros, com a pedra ainda no ar (toca a água no quadro 21).
    await gpuCost(s.app, 4);
    const idle = await gpuCost(s.app, 12);
    await run(s.app, 120);
    const active = await gpuCost(s.app, 40);
    const alive = (await regionOf(s)).alive;
    const substeps = s.wet.physics.substeps;
    const spacing = s.wet.physics.particleSpacing;
    s.app.dispose();
    // O tanque: as mesmas partículas, o mesmo espaçamento e os mesmos subpassos, numa caixa de 2 × 2 m.
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    document.body.appendChild(canvas);
    const tank = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        profiling: 'passes' as const,
        profilingCapacity: 256,
    });
    tank.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    tank.world.insert(new Camera({ fov: 1, near: 0.1, far: 100 }).add(new Transform()));
    tank.world.insert(
        new ParticlePhysics({
            particleSpacing: spacing,
            substeps,
            domainMin: [-1, 0, -1],
            domainMax: [1, 4, 1],
        }),
    );
    const side = Math.round(2 / spacing);
    const layers = Math.ceil(alive / (side * side));
    const position: number[] = [];
    for (let j = 0; j < layers; j++)
        for (let k = 0; k < side; k++)
            for (let i = 0; i < side; i++)
                position.push(
                    -1 + (i + 0.5) * spacing,
                    (j + 0.5) * spacing,
                    -1 + (k + 0.5) * spacing,
                );
    tank.world.insert(new FluidBody({ solver: 'PBF', position, sleeps: false }));
    await tank.whenReady({ timeoutMs: 120_000 });
    await gpuCost(tank, 20);
    const alone = await gpuCost(tank, 40);
    tank.dispose();
    log(
        `  a água e as partículas sem região ${idle.toFixed(2)} ms de GPU por quadro; com a região viva (${alive} partículas, ${substeps} subpassos) ${active.toFixed(2)} ms: ${(active - idle).toFixed(2)} ms a mais; as ${position.length / 3} partículas no tanque, com a mesma física: ${alone.toFixed(2)} ms`,
    );
    check(alive > 10000, 'custo: a região está viva na medida');
    check(
        active - idle <= 1.15 * alone,
        `custo: a região não custa mais que as mesmas partículas no tanque (${(active - idle).toFixed(2)} de ${alone.toFixed(2)} ms; SC-014)`,
    );
}

async function caseLevel(): Promise<void> {
    log('caso cota');
    // O lago com o fundo a −36 m (um lago do relevo, fora da cota zero): a região nasce e a coluna de partículas fica de
    // pé como na cota zero — com as cotas das partículas limitadas a [−32, 96] ela desabava no fundo.
    const FLOOR = -36;
    const s = await scene(
        (app) => {
            app.world.insert(stoneAt(0, FLOOR, 0));
        },
        { floor: FLOOR },
    );
    let [born, median, alive] = [-1, 0, 0];
    for (let f = 0; f < 120 && born < 0; f++) {
        await run(s.app, 1);
        if ((await regionOf(s)).state === 1) born = f;
    }
    if (born >= 0) {
        await run(s.app, 30);
        const body = (await s.app.resources.read(s.wet.particles, 'body')) as {
            pos: ArrayLike<number>;
        };
        const ys: number[] = [];
        for (let k = 0; k < body.pos.length / 4; k++)
            if (body.pos[4 * k + 1]! > -1e6) ys.push(body.pos[4 * k + 1]! - FLOOR);
        ys.sort((x, y) => x - y);
        alive = ys.length;
        median = ys[ys.length >> 1] ?? 0;
    }
    log(
        `  fundo a ${FLOOR} m: a região nasce no quadro ${born}; meio segundo depois, ${alive} partículas com a mediana a ${median.toFixed(2)} m do fundo (a água tem ${DEPTH} m)`,
    );
    check(born >= 0 && alive > 10000, `cota: a região nasce no lago a ${FLOOR} m (${alive})`);
    check(
        Math.abs(median - 0.5 * DEPTH) < 0.1 * DEPTH,
        `cota: a coluna de partículas fica de pé (a mediana a ${median.toFixed(2)} m do fundo)`,
    );
    s.app.dispose();
}

const CASES: Record<string, () => Promise<void>> = {
    parado: caseStill,
    pedra: caseStone,
    massa: caseMass,
    cota: caseLevel,
    segue: caseFollow,
    custo: caseCost,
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
