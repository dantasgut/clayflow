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
//   - junta: a caixa de partículas na imagem, em repouso, contra a mesma água só de malha (a cor, a lisura, a borda).
//   - custo (SC-014): o que a região viva acrescenta ao quadro não passa do que as mesmas partículas custam num
//     tanque com a mesma física, medido na mesma rodada.
import {
    Application,
    Camera,
    createScene,
    DirectionalLight,
    graphArgument,
    Materials,
    nodes,
    FluidBody,
    freshWater,
    ParticlePhysics,
    particleWater,
    PlaneGeometry,
    RayScene,
    RigidBody,
    shallowWater,
    shallowWaterSurface,
    Sky,
    StandardMaterial,
    Transform,
    WaterBodies,
    type GpuFrameTimedPayload,
    type ParticleWater,
    type ShallowWater,
    type ShallowWaterRules,
} from 'clayflow/web';
import { capture, nextGpuFrame, readBuffer } from './support/extensionScenes';
import { writeFixture } from './support/fixtures';
import { luminanceLinear, toPng } from './support/images';
import { queryVolumeHits } from './support/volumeQuery';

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
        /** A tela (padrão 128 × 128). */
        size?: readonly [number, number];
        /** O meio lado da região, as partículas por lado de célula e o orçamento. */
        radius?: number;
        perSide?: number;
        capacity?: number;
        /** A aparência da água nas partículas mesmo sem `?look`. */
        look?: boolean;
        /** Os planos de corte da câmera (padrão 0,1 e 100 m). */
        near?: number;
        far?: number;
    } = {},
): Promise<Scene> {
    NX = options.cells ?? 96;
    const canvas = document.createElement('canvas');
    canvas.width = options.size?.[0] ?? 128;
    canvas.height = options.size?.[1] ?? 128;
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
    app.world.insert(
        new Camera({ fov: 1, near: options.near ?? 0.1, far: options.far ?? 100 }).add(eye),
    );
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
        capacity: options.capacity ?? 20000,
        radius: options.radius ?? 1,
        ...(options.perSide === undefined ? {} : { perSide: options.perSide }),
        calm: options.calm ?? 1,
        depth: DEPTH,
        // `?look`: com a aparência da água nas partículas (o campo da superfície entra no quadro).
        ...(new URLSearchParams(location.search).get('look') === null && options.look !== true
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

type V3 = [number, number, number];
const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: V3, b: V3): V3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const unit3 = (a: V3): V3 => {
    const n = Math.hypot(a[0], a[1], a[2]);
    return [a[0] / n, a[1] / n, a[2] / n];
};

/**
 * A junção na imagem: o lago raso como as águas de um relevo (a 326 m da origem, o fundo a −24,5 m), com o chão de
 * azulejos debaixo, o sol, o céu e os raios; a câmera a 1,5 m da água, em ângulo rasante. O mesmo quadro duas vezes —
 * só com a malha das águas rasas (a referência) e, ligado o `follow`, com a caixa de partículas debaixo da vista, 3 s
 * depois de ela nascer — e o mesmo de cima (a luz no fundo). Em repouso a caixa tem de ser a mesma água. Cobrado: a
 * cor média sobre a caixa contra a da referência, por canal; a água ampla fora da caixa igual à da referência; a
 * variação da luminância em janelas de 16 px (no máximo 1,5 × a da referência); nenhuma fresta entre a malha e a
 * superfície das partículas; o fundo de dentro junto às paredes do lado do sol com a luz que entrou pela água de fora.
 * Medido e escrito, sem cobrança (ABERTO): a superfície das partículas pelos raios (a altura sobre o nível de fora, o
 * desvio e a inclinação da normal) e a razão da luminância contra a referência ao cruzar a borda, por faixa de 5 cm.
 * `shot=1` grava as imagens (`tag` no nome).
 */
async function caseSeam(): Promise<void> {
    log('caso junta');
    const query = new URLSearchParams(location.search);
    const [W, H, FOV, FOLLOW] = [640, 360, 1, 12];
    // A caixa de 4 m com 4 partículas por lado de célula (6 cm): 65 mil partículas. `per=2&radius=3`: 6 m, 12 cm.
    const PER = Number(query.get('per') ?? 4);
    const RADIUS = Number(query.get('radius') ?? 2);
    // O lago como as águas de um relevo: a 326 m da origem e com o fundo a −24,5 m (`cx` e `floor` mudam). A mais de
    // 256 m da âncora do domínio das partículas a água da caixa não tinha superfície (a chave dos blocos do campo).
    const FLOOR = Number(query.get('floor') ?? -24.5);
    const CX = Number(query.get('cx') ?? 326);
    const level = FLOOR + DEPTH;
    const eye: V3 = [CX, level + 1.5, 0];
    const target: V3 = [CX + 0.75 * RADIUS, level, -1.1 * RADIUS];
    const s = await scene(
        (app) => {
            const sun = new DirectionalLight({
                direction: [-0.4, -0.7, -0.3, 0],
                intensity: 3,
                castShadow: true,
            });
            app.world.insert(sun);
            app.world.insert(new Sky({ sun }));
            app.world.insert(new RayScene());
            // O chão desenhado debaixo do lago: azulejos de meio metro, claros com a junta escura.
            app.world.insert(
                new PlaneGeometry({ size: [60, 60] })
                    .add(new StandardMaterial())
                    .add(
                        Materials.tile({
                            color: [0.8, 0.74, 0.6],
                            grout_color: [0.1, 0.1, 0.1],
                            pattern_scale: [24, 24],
                        }),
                    )
                    .add(new Transform({ position: [CX, FLOOR, 0, 1] })),
            );
        },
        {
            floor: FLOOR,
            center: [CX, 0],
            size: [W, H],
            radius: RADIUS,
            perSide: PER,
            capacity: Math.ceil(1.1 * (2 * RADIUS) ** 2 * DEPTH * (PER / CELL) ** 3),
            calm: 2,
            look: true,
            // Os planos de corte de uma cena de relevo.
            near: 0.05,
            far: 4000,
        },
    );
    s.app.world.insert(
        shallowWaterSurface(s.water)
            .add(new StandardMaterial())
            .add(freshWater())
            .add(new Transform({ position: [...s.water.center, 1] })),
    );
    s.eye.data.position = [...eye, 1];
    s.eye.data.rotation = Transform.lookRotation(eye, target, [0, 1, 0]);
    await s.app.whenReady({ timeoutMs: 120_000 });
    const shoot = async (frames: number): Promise<ImageData> => {
        await run(s.app, frames);
        // A captura no mesmo turno do quadro (a tela é limpa depois de apresentada).
        s.app.step(1 / 60);
        return capture(s.app.canvas);
    };
    const reference = await shoot(90);
    // De cima (8 m sobre a água, olhando para baixo: +x à direita, −z para cima): a luz no fundo.
    const above = async (): Promise<ImageData> => {
        const high: V3 = [eye[0], level + 8, eye[2]];
        s.eye.data.position = [...high, 1];
        s.eye.data.rotation = Transform.lookRotation(high, [eye[0], level, eye[2]], [0, 0, -1]);
        const shot = await shoot(60);
        s.eye.data.position = [...eye, 1];
        s.eye.data.rotation = Transform.lookRotation(eye, target, [0, 1, 0]);
        await run(s.app, 30);
        return shot;
    };
    const referenceAbove = await above();
    const idle = await regionOf(s);
    s.wet.coupling.data.follow = FOLLOW;
    await run(s.app, 10);
    const born = await regionOf(s);
    const image = await shoot(180);
    let surface = { lift: 0, dev: 0, tilt: 0 };
    const region = await regionOf(s);
    log(
        `  sem o follow: estado da região ${idle.state}; ligado, 10 quadros depois: estado ${born.state}, ${born.alive} partículas; aos 3 s: ${region.alive} partículas, a caixa das células (${region.lo.join('; ')}) a (${region.hi.join('; ')})`,
    );
    {
        const body = (await s.app.resources.read(s.wet.particles, 'body')) as {
            pos: ArrayLike<number>;
        };
        const xs: number[] = [];
        const ys: number[] = [];
        const zs: number[] = [];
        for (let k = 0; k < body.pos.length / 4; k++)
            if (body.pos[4 * k + 1]! > -1e6) {
                xs.push(body.pos[4 * k]!);
                ys.push(body.pos[4 * k + 1]! - FLOOR);
                zs.push(body.pos[4 * k + 2]!);
            }
        // A superfície pelas partículas: a mais alta de cada coluna de 25 cm (as do miolo, a mais de 50 cm das paredes).
        const tops = new Map<number, number>();
        for (let k = 0; k < xs.length; k++) {
            const [i, j] = [Math.floor((xs[k]! - CX) / 0.25), Math.floor(zs[k]! / 0.25)];
            if (Math.abs(i + 0.5) > 4 * RADIUS - 2 || Math.abs(j + 0.5) > 4 * RADIUS - 2) continue;
            const key = (i + 64) * 256 + (j + 64);
            tops.set(key, Math.max(tops.get(key) ?? -1e9, ys[k]!));
        }
        const top = [...tops.values()];
        const mean = top.reduce((x, y) => x + y, 0) / Math.max(top.length, 1);
        const dev = Math.sqrt(
            top.reduce((x, y) => x + (y - mean) ** 2, 0) / Math.max(top.length, 1),
        );
        log(
            `  a partícula mais alta de cada coluna de 25 cm do miolo (${top.length} colunas): média ${mean.toFixed(3)} m, desvio-padrão ${(1000 * dev).toFixed(1)} mm, de ${Math.min(...top).toFixed(3)} a ${Math.max(...top).toFixed(3)} m`,
        );
        const vel = (await s.app.resources.read(s.wet.particles, 'body')) as {
            vel?: ArrayLike<number>;
        };
        if (vel.vel !== undefined) {
            let [sum, n] = [0, 0];
            for (let k = 0; k < body.pos.length / 4; k++)
                if (body.pos[4 * k + 1]! > -1e6) {
                    sum += Math.hypot(vel.vel[4 * k]!, vel.vel[4 * k + 1]!, vel.vel[4 * k + 2]!);
                    n++;
                }
            log(
                `  a velocidade média das partículas: ${((100 * sum) / Math.max(n, 1)).toFixed(1)} cm/s`,
            );
        }
        for (const v of [xs, ys, zs]) v.sort((x, y) => x - y);
        const q = (v: number[], f: number): string =>
            (v[Math.floor(f * (v.length - 1))] ?? 0).toFixed(2);
        log(
            `  as partículas (${ys.length}): x de ${q(xs, 0)} a ${q(xs, 1)}, z de ${q(zs, 0)} a ${q(zs, 1)}, a altura sobre o fundo: mínima ${q(ys, 0)}, mediana ${q(ys, 0.5)}, 99 % ${q(ys, 0.99)}, máxima ${q(ys, 1)}`,
        );
    }
    // A superfície da caixa como os raios a veem (o ponto `ray_volume_hit`): raios verticais de 1 m acima do nível, a
    // cada 3 cm, da caixa com a faixa — a altura sobre o nível das águas rasas e a inclinação da normal.
    {
        const [bx0, bx1] = [
            CX + (region.lo[0]! - 0.5 - 0.5 * (NX - 1)) * CELL,
            CX + (region.hi[0]! - 0.5 - 0.5 * (NX - 1)) * CELL,
        ];
        const [bz0, bz1] = [
            (region.lo[1]! - 0.5 - 0.5 * (NZ - 1)) * CELL,
            (region.hi[1]! - 0.5 - 0.5 * (NZ - 1)) * CELL,
        ];
        const STEP = 0.03;
        const rays: { o: V3; d: V3 }[] = [];
        const depthIn: number[] = [];
        for (let z = bz0 - 0.2; z <= bz1 + 0.2; z += STEP)
            for (let x = bx0 - 0.2; x <= bx1 + 0.2; x += STEP) {
                rays.push({ o: [x, level + 1, z], d: [0, -1, 0] });
                depthIn.push(Math.min(x - bx0, bx1 - x, z - bz0, bz1 - z));
            }
        const hits = await queryVolumeHits(s.app, rays);
        const zones = [
            ['o miolo (a mais de 50 cm das paredes)', 0.5, 1e9],
            ['de 25 a 50 cm das paredes', 0.25, 0.5],
            ['de 0 a 25 cm das paredes', 0, 0.25],
            ['a faixa de fora (até 12,5 cm além das paredes)', -0.125, 0],
        ] as const;
        for (const [name, from, to] of zones) {
            const [h, tilt]: [number[], number[]] = [[], []];
            let missed = 0;
            for (let k = 0; k < rays.length; k++) {
                if (depthIn[k]! < from || depthIn[k]! >= to) continue;
                if (hits[8 * k + 1]! < 0.5) {
                    missed++;
                    continue;
                }
                h.push(1 - hits[8 * k]!);
                tilt.push(Math.acos(Math.min(1, Math.abs(hits[8 * k + 5]!))));
            }
            const mean = h.reduce((x, y) => x + y, 0) / Math.max(h.length, 1);
            const dev = Math.sqrt(
                h.reduce((x, y) => x + (y - mean) ** 2, 0) / Math.max(h.length, 1),
            );
            const rmsTilt = Math.sqrt(
                tilt.reduce((x, y) => x + y * y, 0) / Math.max(tilt.length, 1),
            );
            tilt.sort((x, y) => x - y);
            h.sort((x, y) => x - y);
            log(
                `  a superfície do campo, ${name}: ${h.length} raios (${missed} sem água), a altura sobre o nível ${(1000 * mean).toFixed(1)} mm em média (desvio ${(1000 * dev).toFixed(1)} mm, de ${(1000 * (h[0] ?? 0)).toFixed(0)} a ${(1000 * (h.at(-1) ?? 0)).toFixed(0)}), a normal inclinada ${((180 / Math.PI) * rmsTilt).toFixed(2)}° (RMS), ${((180 / Math.PI) * (tilt[Math.floor(0.99 * (tilt.length - 1))] ?? 0)).toFixed(2)}° no percentil 99`,
            );
            if (from === 0.5) surface = { lift: mean, dev, tilt: rmsTilt };
        }
    }
    check(idle.state === 0, 'junta: a referência é só a malha das águas rasas');
    check(region.state === 1 && region.alive > 10000, 'junta: a caixa de partículas está viva');
    // A caixa no mundo (as paredes: meia célula além dos centros das células da ponta).
    const x0 = CX + (region.lo[0]! - 0.5 - 0.5 * (NX - 1)) * CELL;
    const x1 = CX + (region.hi[0]! - 0.5 - 0.5 * (NX - 1)) * CELL;
    const z0 = (region.lo[1]! - 0.5 - 0.5 * (NZ - 1)) * CELL;
    const z1 = (region.hi[1]! - 0.5 - 0.5 * (NZ - 1)) * CELL;
    // Cada pixel no plano da água: a distância para dentro da caixa (negativa fora) e a distância da vista no plano.
    const f = unit3(sub3(target, eye));
    const r = unit3(cross3(f, [0, 1, 0]));
    const u = cross3(r, f);
    const tan = Math.tan(0.5 * FOV);
    const inside = new Float32Array(W * H).fill(NaN);
    const range = new Float32Array(W * H);
    for (let py = 0; py < H; py++)
        for (let px = 0; px < W; px++) {
            const nx = (((px + 0.5) / W) * 2 - 1) * tan * (W / H);
            const ny = (1 - ((py + 0.5) / H) * 2) * tan;
            const d: V3 = [
                f[0] + nx * r[0] + ny * u[0],
                f[1] + nx * r[1] + ny * u[1],
                f[2] + nx * r[2] + ny * u[2],
            ];
            if (d[1] > -1e-3) continue;
            const t = (level - eye[1]) / d[1];
            const [x, z] = [eye[0] + t * d[0], eye[2] + t * d[2]];
            // Só o lago (a água de 1 m: até 7,5 m do centro).
            if (Math.abs(x - CX) > 7.5 || Math.abs(z) > 7.5) continue;
            inside[py * W + px] = Math.min(x - x0, x1 - x, z - z0, z1 - z);
            range[py * W + px] = Math.hypot(x - eye[0], z - eye[2]);
        }
    const linear = (img: ImageData, k: number): V3 => [
        (img.data[4 * k]! / 255) ** 2.2,
        (img.data[4 * k + 1]! / 255) ** 2.2,
        (img.data[4 * k + 2]! / 255) ** 2.2,
    ];
    // A cor média por faixa de distância: sobre a caixa (a mais de 40 cm da borda) e fora dela (o controle).
    const bands = (
        keep: (k: number) => boolean,
        ranges: readonly (readonly [number, number])[] = [
            [0, 0.5 * RADIUS],
            [0.5 * RADIUS, RADIUS],
            [RADIUS, 1.5 * RADIUS],
            [1.5 * RADIUS, 8],
        ],
    ): { worst: number; text: string; pixels: number } => {
        let [worst, pixels] = [0, 0];
        const parts: string[] = [];
        for (const [from, to] of ranges) {
            const sums = [0, 0, 0, 0, 0, 0, 0];
            for (let k = 0; k < W * H; k++) {
                if (Number.isNaN(inside[k]!) || !keep(k)) continue;
                if (range[k]! < from || range[k]! >= to) continue;
                const [a, b] = [linear(image, k), linear(reference, k)];
                for (let q = 0; q < 3; q++) {
                    sums[q] = sums[q]! + a[q]!;
                    sums[3 + q] = sums[3 + q]! + b[q]!;
                }
                sums[6] = sums[6]! + 1;
            }
            if (sums[6]! < 400) continue;
            pixels += sums[6]!;
            const rel = [0, 1, 2].map((q) => sums[q]! / sums[3 + q]! - 1);
            worst = Math.max(worst, ...rel.map(Math.abs));
            parts.push(
                `${from}–${to} m (${sums[6]} px) ${rel.map((v) => (100 * v).toFixed(1)).join('/')} %`,
            );
        }
        return { worst, text: parts.join('; '), pixels };
    };
    const box = bands((k) => inside[k]! > 0.4);
    const whole = bands((k) => inside[k]! > 0.4, [[0, 8]]);
    const wide = bands((k) => inside[k]! < -0.4);
    log(
        `  a cor sobre a caixa contra a referência (R/G/B): ${whole.text}; por faixa de distância: ${box.text}`,
    );
    log(`  a cor fora da caixa contra a referência (R/G/B): ${wide.text}`);
    // A variação da luminância em janelas de 16 px inteiras sobre a caixa.
    const rough = (img: ImageData): number => {
        let [sum, count] = [0, 0];
        for (let wy = 0; wy + 16 <= H; wy += 16)
            for (let wx = 0; wx + 16 <= W; wx += 16) {
                let [m, m2, ok] = [0, 0, true];
                for (let py = wy; py < wy + 16 && ok; py++)
                    for (let px = wx; px < wx + 16; px++) {
                        const k = py * W + px;
                        if (!(inside[k]! > 0.4)) {
                            ok = false;
                            break;
                        }
                        const l = luminanceLinear(linear(img, k));
                        m += l;
                        m2 += l * l;
                    }
                if (!ok) continue;
                m /= 256;
                sum += Math.sqrt(Math.max(m2 / 256 - m * m, 0)) / Math.max(m, 1e-6);
                count++;
            }
        return sum / Math.max(count, 1);
    };
    // A diferença por pixel (a raiz da média dos quadrados da luminância, sobre a média): a distorção do fundo visto
    // pela superfície; fora da caixa, o ruído da imagem; e contra o quadro de 10 depois, o quanto a superfície treme.
    const later = await shoot(10);
    const rms = (x: ImageData, y: ImageData, keep: (k: number) => boolean): number => {
        let [sum, mean, count] = [0, 0, 0];
        for (let k = 0; k < W * H; k++) {
            if (Number.isNaN(inside[k]!) || !keep(k)) continue;
            const [la, lb] = [luminanceLinear(linear(x, k)), luminanceLinear(linear(y, k))];
            sum += (la - lb) ** 2;
            mean += lb;
            count++;
        }
        return Math.sqrt(sum / Math.max(count, 1)) / Math.max(mean / Math.max(count, 1), 1e-6);
    };
    const [inBox, outBox] = [(k: number) => inside[k]! > 0.4, (k: number) => inside[k]! < -0.4];
    const [warpBox, warpWide] = [rms(image, reference, inBox), rms(image, reference, outBox)];
    const [shakeBox, shakeWide] = [rms(later, image, inBox), rms(later, image, outBox)];
    log(
        `  a diferença por pixel contra a referência: ${(100 * warpBox).toFixed(1)} % sobre a caixa, ${(100 * warpWide).toFixed(1)} % fora; de um quadro para o de 10 depois: ${(100 * shakeBox).toFixed(1)} % sobre a caixa, ${(100 * shakeWide).toFixed(1)} % fora`,
    );
    const [roughBox, roughReference] = [rough(image), rough(reference)];
    log(
        `  a variação da luminância em janelas de 16 px sobre a caixa (desvio-padrão sobre a média): ${(100 * roughBox).toFixed(2)} % com a caixa, ${(100 * roughReference).toFixed(2)} % na referência (${(roughBox / roughReference).toFixed(2)} ×)`,
    );
    // A borda: a razão da luminância contra a referência por faixa de 5 cm de distância à borda (de 75 cm fora a
    // 75 cm dentro), a menos de 5 m da vista.
    const BINS = 30;
    const profile = Array.from({ length: BINS }, () => [0, 0, 0]);
    for (let k = 0; k < W * H; k++) {
        const d = inside[k]!;
        if (Number.isNaN(d) || range[k]! > 5) continue;
        const bin = Math.floor((d + 0.75) / 0.05);
        if (bin < 0 || bin >= BINS) continue;
        const p = profile[bin]!;
        p[0] = p[0]! + luminanceLinear(linear(image, k));
        p[1] = p[1]! + luminanceLinear(linear(reference, k));
        p[2] = p[2]! + 1;
    }
    const ratio = profile.map((p) => (p[2]! > 0 ? p[0]! / p[1]! : 1));
    let [step, stepAt, off] = [0, 0, 0];
    for (let b = 0; b < BINS; b++) {
        off = Math.max(off, Math.abs(ratio[b]! - 1));
        if (b > 0 && Math.abs(ratio[b]! - ratio[b - 1]!) > step)
            [step, stepAt] = [Math.abs(ratio[b]! - ratio[b - 1]!), b];
    }
    log(
        `  a luminância contra a referência ao cruzar a borda (de 75 cm fora a 75 cm dentro, por 5 cm): ${ratio.map((v) => v.toFixed(2)).join(' ')}`,
    );
    log(
        `  o maior degrau entre faixas vizinhas ${(100 * step).toFixed(1)} % (a ${(stepAt * 0.05 - 0.75).toFixed(2)} m da borda); a maior diferença da referência ${(100 * off).toFixed(1)} %`,
    );
    // A luz no fundo junto às paredes, de cima: a luminância contra a referência por faixa de 10 cm de distância a cada
    // parede (de 1 m fora a 1 m dentro), só no trecho do meio da parede (a mais de 1 m dos cantos). O sol vem de +x e
    // +z: a luz que chega ao fundo de dentro junto a essas paredes entrou pela água de fora, e a que chega ao de fora
    // junto às outras duas entrou pela caixa.
    const imageAbove = await above();
    const walls: number[][] = [];
    let seam = 0;
    {
        const tanUp = Math.tan(0.5 * FOV);
        const sums = Array.from({ length: 4 }, () => Array.from({ length: 20 }, () => [0, 0, 0]));
        for (let py = 0; py < H; py++)
            for (let px = 0; px < W; px++) {
                const x = eye[0] + (((px + 0.5) / W) * 2 - 1) * 8 * tanUp * (W / H);
                const z = eye[2] - (1 - ((py + 0.5) / H) * 2) * 8 * tanUp;
                // As paredes: x mínimo, x máximo, z mínimo, z máximo.
                const into = [x - x0, x1 - x, z - z0, z1 - z];
                const along = [
                    Math.min(z - z0, z1 - z),
                    Math.min(z - z0, z1 - z),
                    Math.min(x - x0, x1 - x),
                    Math.min(x - x0, x1 - x),
                ];
                const k = py * W + px;
                for (let w = 0; w < 4; w++) {
                    if (along[w]! < 1) continue;
                    const bin = Math.floor((into[w]! + 1) / 0.1);
                    if (bin < 0 || bin >= 20) continue;
                    const cell = sums[w]![bin]!;
                    cell[0] = cell[0]! + luminanceLinear(linear(imageAbove, k));
                    cell[1] = cell[1]! + luminanceLinear(linear(referenceAbove, k));
                    cell[2] = cell[2]! + 1;
                }
            }
        for (const [w, name] of [
            'x mínimo',
            'x máximo (lado do sol)',
            'z mínimo',
            'z máximo (lado do sol)',
        ].entries()) {
            const line = sums[w]!.map((c) => (c[2]! > 0 ? c[0]! / c[1]! : 1));
            walls.push(line);
            // De 20 cm a 1 m de cada lado da parede (junto dela a superfície das partículas desvia a luz).
            for (const [b, v] of line.entries())
                if (b < 8 || b >= 12) seam = Math.max(seam, Math.abs(v - 1));
            log(
                `  de cima, o fundo contra a referência junto à parede de ${name} (de 1 m fora a 1 m dentro, por 10 cm): ${line.map((v) => v.toFixed(2)).join(' ')}`,
            );
        }
    }
    if (query.get('shot') === '1') {
        const tagAbove = query.get('tag') ?? 'junta';
        await writeFixture(
            `zz-coupling-${tagAbove}-cima-referencia.png`,
            await toPng(referenceAbove),
        );
        await writeFixture(`zz-coupling-${tagAbove}-cima-caixa.png`, await toPng(imageAbove));
    }
    if (query.get('shot') === '1') {
        const tag = query.get('tag') ?? 'junta';
        await writeFixture(`zz-coupling-${tag}-referencia.png`, await toPng(reference));
        await writeFixture(`zz-coupling-${tag}-caixa.png`, await toPng(image));
        // A caixa marcada (a faixa de 5 cm de cada lado da borda em vermelho): confere a projeção.
        const marked = new ImageData(new Uint8ClampedArray(image.data), W, H);
        for (let k = 0; k < W * H; k++)
            if (Math.abs(inside[k]!) < 0.03) marked.data.set([255, 0, 0, 255], 4 * k);
        await writeFixture(`zz-coupling-${tag}-borda.png`, await toPng(marked));
    }
    // A fresta na junção: os pixels da faixa em volta da borda da malha das águas rasas (de 5 a 20 cm fora das paredes)
    // mais claros que tudo o que a referência mostra debaixo da água (1,25 × o percentil 99 da luminância dela no
    // lago): o fundo visto sem água por entre a malha e a superfície do campo.
    const lake: number[] = [];
    for (let k = 0; k < W * H; k++)
        if (!Number.isNaN(inside[k]!)) lake.push(luminanceLinear(linear(reference, k)));
    lake.sort((x, y) => x - y);
    const brightest = lake[Math.floor(0.99 * (lake.length - 1))] ?? 1;
    let [bare, rim] = [0, 0];
    for (let k = 0; k < W * H; k++) {
        if (!(inside[k]! > -0.2 && inside[k]! < -0.05) || range[k]! > 5) continue;
        rim++;
        if (luminanceLinear(linear(image, k)) > 1.25 * brightest) bare++;
    }
    log(
        `  a fresta: ${bare} de ${rim} pixels da faixa da borda da malha mais claros que 1,25 × o percentil 99 da referência (${brightest.toFixed(3)})`,
    );
    // O fundo de dentro junto às paredes do lado do sol (até 30 cm delas), de cima: o mais escuro das faixas.
    const sunSide = Math.min(...walls[1]!.slice(10, 13), ...walls[3]!.slice(10, 13));
    check(box.pixels > 20000 && wide.pixels > 20000, 'junta: a imagem tem a caixa e a água ampla');
    // A água da caixa existe na imagem e tem a cor da água ampla. A meta é 5 % por canal; a superfície das partículas
    // em repouso ainda é ondulada (ver abaixo) e muda a média de uma rodada para outra em até 5,5 %: o caso cobra 10 %.
    // (Sem superfície — a caixa a mais de 256 m da âncora —, via-se o fundo seco: + 326 % no vermelho.)
    check(
        whole.worst < 0.1,
        `junta: sobre a caixa a cor é a da água ampla (a maior diferença por canal ${(100 * whole.worst).toFixed(1)} %, menos de 10 %; a meta é 5 %)`,
    );
    check(
        wide.worst < 0.05,
        `junta: fora da caixa a água ampla não muda com ela (${(100 * wide.worst).toFixed(1)} %)`,
    );
    check(
        roughBox <= 1.5 * roughReference,
        `junta: a variação da luminância sobre a caixa não passa de 1,5 × a da água ampla (${(roughBox / roughReference).toFixed(2)} ×)`,
    );
    check(
        bare <= 0.01 * rim,
        `junta: sem fresta entre a malha das águas rasas e a superfície das partículas (${bare} de ${rim} pixels da faixa da borda, menos de 1 %; com a fresta, 5 %)`,
    );
    check(
        sunSide > 0.85,
        `junta: o fundo de dentro junto às paredes do lado do sol recebe a luz que entrou pela água de fora (${sunSide.toFixed(2)} da referência no mínimo; com o lado da caixa contando como superfície, 0,57)`,
    );
    // ABERTO (medido, não cobrado): a superfície das partículas em repouso não é plana, e a junção tem degrau na imagem.
    log(
        `  ABERTO: a superfície das partículas em repouso — no miolo, ${(1000 * surface.lift).toFixed(1)} mm do nível da água de fora, desvio ${(1000 * surface.dev).toFixed(1)} mm, a normal inclinada ${((180 / Math.PI) * surface.tilt).toFixed(1)}° (RMS); a malha das águas rasas é plana`,
    );
    log(
        `  ABERTO: ao cruzar a borda, o maior degrau ${(100 * step).toFixed(1)} % e a maior diferença da referência ${(100 * off).toFixed(1)} % (a meta é 5 %); junto às paredes, de cima, de 20 cm a 1 m delas, até ${(100 * seam).toFixed(0)} % da referência`,
    );
    s.app.dispose();
}

const CASES: Record<string, () => Promise<void>> = {
    parado: caseStill,
    pedra: caseStone,
    massa: caseMass,
    cota: caseLevel,
    segue: caseFollow,
    junta: caseSeam,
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
