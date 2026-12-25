// Spec 050 — Smoke dos corpos na água ampla (US7). Montado pelo caminho de autoria.
//   - empuxo (SC-009): caixas de densidades diferentes soltas numa água parada (águas rasas, 2 m de fundo) assentam com
//     a fração submersa da razão das densidades (a menos de 2 %); uma caixa mais densa que a água afunda.
//   - ondas: uma balsa sobre o mar por espectro sobe e desce com as ondas e não afunda.
//   - consulta: a altura da superfície, a profundidade e a correnteza em pontos dados.
//   - correnteza (SC-009): uma caixa solta num canal com água corrente chega à velocidade da correnteza (a menos de 5 %).
import {
    Application,
    Camera,
    createScene,
    graphArgument,
    nodes,
    Ocean,
    RigidBody,
    shallowWater,
    Transform,
    WaterBodies,
    WaterQuery,
    type ShallowWater,
    type ShallowWaterRules,
} from 'clayflow/web';
import { nextGpuFrame, readBuffer } from './support/extensionScenes';

function log(msg: string): void {
    console.log(`[waterBodies] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const engineErrors: string[] = [];
function check(ok: boolean, message: string): void {
    if (ok) log(`  ok: ${message}`);
    else failures.push(message);
}

async function scene(populate: (app: Application) => void): Promise<Application> {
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
    app.world.insert(new Camera({ fov: 1, near: 0.1, far: 100 }).add(new Transform()));
    populate(app);
    await app.whenReady({ timeoutMs: 120_000 });
    return app;
}

const flat = (tag: string, value: number): ShallowWaterRules['bed'] => ({
    nodes: { [`${tag}_v`]: nodes.math.value.with({ value }) },
    links: [],
    output: `${tag}_v.value`,
});

async function run(app: Application, frames: number): Promise<void> {
    for (let i = 0; i < frames; i++) {
        app.step(1 / 60);
        if (i % 20 === 19) await nextGpuFrame(app);
    }
    await nextGpuFrame(app);
}

async function caseBuoyancy(): Promise<void> {
    log('caso empuxo');
    const DEPTH = 2;
    // Caixas largas e baixas (0,8 × 0,3 × 0,8 m): boiam deitadas em qualquer densidade (o cubo de densidade média vira de
    // quina, e a fração submersa já não se lê pela altura do fundo).
    const [WIDE, HALF] = [0.4, 0.15];
    const volume = 2 * WIDE * 2 * HALF * 2 * WIDE;
    // A densidade relativa de cada caixa: a fração que fica submersa.
    const ratios = [0.3, 0.5, 0.8];
    let water: ShallowWater | undefined;
    const boxes: RigidBody[] = [];
    let sunk: RigidBody | undefined;
    const app = await scene((a) => {
        water = shallowWater(
            { resolution: [48, 24], cell: 0.25, manning: 0 },
            { bed: flat('bed', 0), depth: flat('depth', DEPTH) },
        );
        a.world.insert(water);
        a.world.insert(new WaterBodies({ water: 'shallow', density: 1000 }));
        ratios.forEach((ratio, k) => {
            const box = new RigidBody({
                shape: 'box',
                halfExtents: [WIDE, HALF, WIDE],
                mass: 1000 * ratio * volume,
                position: [-3.5 + 2.2 * k, DEPTH + 0.1, 0],
            });
            boxes.push(box);
            a.world.insert(box);
        });
        sunk = new RigidBody({
            shape: 'box',
            halfExtents: [WIDE, HALF, WIDE],
            mass: 1000 * 2.5 * volume,
            position: [3.6, DEPTH - 0.6, 0],
        });
        a.world.insert(sunk);
    });
    await run(app, 840);
    const before = await Promise.all(
        boxes.map(
            async (b) => ((await app.resources.read(b, 'body')) as { pos: number[] }).pos[1]!,
        ),
    );
    await run(app, 60);
    const level = async (): Promise<number> => {
        const raw = await readBuffer(
            app,
            app.resources.bufferOf(water!, 'state')!,
            'shallow_state',
        );
        return new Float32Array(raw.buffer, raw.byteOffset, 4)[0]!;
    };
    const surface = await level();
    for (const [k, box] of boxes.entries()) {
        const body = (await app.resources.read(box, 'body')) as { pos: number[]; vel: number[] };
        const under = (surface - (body.pos[1]! - HALF)) / (2 * HALF);
        // Quanto o centro andou no último segundo.
        const speed = Math.abs(body.pos[1]! - before[k]!);
        log(
            `  caixa de densidade ${ratios[k]} da água: ${(100 * under).toFixed(1)} % submersa (o centro em y = ${body.pos[1]!.toFixed(3)}, a água em ${surface.toFixed(3)}); andou ${speed.toExponential(1)} m no último segundo`,
        );
        check(
            Math.abs(under - ratios[k]!) < 0.02,
            `empuxo: a fração submersa é a razão das densidades (${(100 * under).toFixed(1)} % de ${100 * ratios[k]!} %; SC-009)`,
        );
        check(speed < 2e-3, `empuxo: a caixa de densidade ${ratios[k]} assenta`);
    }
    const heavy = (await app.resources.read(sunk!, 'body')) as { pos: number[] };
    log(`  caixa de densidade 2,5: o centro em y = ${heavy.pos[1]!.toFixed(2)} (afundou)`);
    check(heavy.pos[1]! < DEPTH - 1.5, 'empuxo: a caixa mais densa que a água afunda');
    app.dispose();
}

async function caseCurrent(): Promise<void> {
    log('caso correnteza');
    // Um canal de fundo plano inclinado (0,2 %) com a água entrando na cabeceira e o nível imposto na foz.
    const [NX, NZ, CELL] = [200, 16, 0.5];
    const x0 = -0.5 * (NX - 1) * CELL;
    const rule = (t: string): { nodes: Record<string, unknown>; links: [string, string][] } => ({
        nodes: {
            [`${t}_at`]: graphArgument('position'),
            [`${t}_xyz`]: nodes.math.split3,
            [`${t}_slope`]: nodes.math.value.with({ value: -0.002 }),
            [`${t}_bed`]: nodes.math.mul,
        },
        links: [
            [`${t}_at.value`, `${t}_xyz.v`],
            [`${t}_xyz.x`, `${t}_bed.a`],
            [`${t}_slope.value`, `${t}_bed.b`],
        ],
    });
    const side = (
        t: string,
        port: string,
        edge: number,
        sign: number,
    ): { nodes: Record<string, unknown>; links: [string, string][]; out: string } => ({
        nodes: {
            [`${t}_edge`]: nodes.math.value.with({ value: edge }),
            [`${t}_d`]: nodes.math.sub,
            [`${t}_k`]: nodes.math.value.with({ value: sign * 1e6 }),
            [`${t}_s`]: nodes.math.mul,
            [`${t}_c`]: nodes.math.clamp,
        },
        links: [
            [`${t}_edge.value`, `${t}_d.a`],
            [port, `${t}_d.b`],
            [`${t}_d.value`, `${t}_s.a`],
            [`${t}_k.value`, `${t}_s.b`],
            [`${t}_s.value`, `${t}_c.x`],
        ],
        out: `${t}_c.value`,
    });
    const bed = rule('bed');
    const src = rule('src');
    const up = side('src_up', 'src_xyz.x', x0 + 3.5 * CELL, 1);
    const lvl = rule('lvl');
    const down = side('lvl_down', 'lvl_xyz.x', -x0 - 2.5 * CELL, -1);
    const FLOW = 8;
    const rules = {
        bed: { nodes: bed.nodes, links: bed.links, output: 'bed_bed.value' },
        depth: flat('depth', 1),
        source: {
            nodes: {
                ...src.nodes,
                ...up.nodes,
                src_rate: nodes.math.value.with({ value: FLOW / (4 * NZ * CELL * CELL) }),
                src_out: nodes.math.mul,
            },
            links: [
                ...src.links,
                ...up.links,
                [up.out, 'src_out.a'],
                ['src_rate.value', 'src_out.b'],
            ],
            output: 'src_out.value',
        },
        level: {
            nodes: {
                ...lvl.nodes,
                ...down.nodes,
                lvl_depth: nodes.math.value.with({ value: 1 }),
                lvl_surface: nodes.math.add,
                lvl_none: nodes.math.value.with({ value: -3e38 }),
                lvl_out: nodes.math.mix,
            },
            links: [
                ...lvl.links,
                ...down.links,
                ['lvl_bed.value', 'lvl_surface.a'],
                ['lvl_depth.value', 'lvl_surface.b'],
                ['lvl_none.value', 'lvl_out.a'],
                ['lvl_surface.value', 'lvl_out.b'],
                [down.out, 'lvl_out.t'],
            ],
            output: 'lvl_out.value',
        },
    } as unknown as ShallowWaterRules;
    let water: ShallowWater | undefined;
    const app = await scene((a) => {
        water = shallowWater(
            { resolution: [NX, NZ], cell: CELL, manning: 0.03, stepsPerFrame: 2 },
            rules,
        );
        a.world.insert(water);
        a.world.insert(new WaterBodies({ water: 'shallow' }));
    });
    // A água chega ao regime antes de a caixa entrar.
    await run(app, 2400);
    const box = new RigidBody({
        shape: 'box',
        halfExtents: [0.25, 0.15, 0.25],
        mass: 1000 * 0.5 * 0.5 * 0.3 * 0.5,
        position: [x0 + 15, -0.002 * (x0 + 15) + 1, 0],
        // O amortecimento padrão do corpo (0,1/s, o do ar) o seguraria 10 % atrás da correnteza: aqui só a água age.
        linearDamping: 0,
    });
    app.world.insert(box);
    await app.whenReady({ timeoutMs: 60_000 });
    // A caixa é levada: a cada 10 s, a velocidade dela e a da correnteza onde ela está.
    const j = Math.floor(NZ / 2);
    let [speed, stream, at] = [0, 0, 0];
    for (let round = 0; round < 4; round++) {
        await run(app, 600);
        const body = (await app.resources.read(box, 'body')) as { pos: number[]; vel: number[] };
        const raw = await readBuffer(
            app,
            app.resources.bufferOf(water!, 'state')!,
            'shallow_state',
        );
        const state = new Float32Array(raw.buffer, raw.byteOffset, 4 * NX * NZ);
        const i = Math.min(NX - 2, Math.max(1, Math.round((body.pos[0]! - x0) / CELL)));
        [speed, at] = [body.vel[0]!, body.pos[0]!];
        stream = 0.5 * (state[4 * (j * NX + i) + 1]! + state[4 * (j * NX + i + 1) + 1]!);
        log(
            `  ${10 * (round + 1)} s: a caixa em x = ${at.toFixed(1)} m anda a ${speed.toFixed(3)} m/s; a correnteza ali ${stream.toFixed(3)} m/s (${state[4 * (j * NX + i)]!.toFixed(2)} m de fundo)`,
        );
    }
    check(stream > 0.3, `correnteza: a água corre (${stream.toFixed(2)} m/s)`);
    check(
        Math.abs(speed - stream) / stream < 0.05,
        `correnteza: a caixa chega à velocidade da correnteza (${((100 * (speed - stream)) / stream).toFixed(1)} %; SC-009)`,
    );
    app.dispose();
}

/**
 * O mar (US7): uma balsa solta sobre o mar por espectro boia e sobe e desce com as ondas — fica junto da superfície (o
 * centro a menos da altura das ondas do nível do mar) e não afunda nem é lançada.
 */
async function caseWaves(): Promise<void> {
    log('caso ondas');
    let raft: RigidBody | undefined;
    const app = await scene((a) => {
        a.world.insert(new Ocean({ wind: 7, fetch: 80_000, level: 0, seed: 3 }));
        a.world.insert(new WaterBodies({ water: 'ocean', density: 1025 }));
        raft = new RigidBody({
            shape: 'box',
            halfExtents: [1.0, 0.2, 1.0],
            mass: 1025 * 0.4 * 2 * 0.4 * 2,
            position: [0, 0.3, 0],
            linearDamping: 0,
        });
        a.world.insert(raft);
    });
    let [lowest, highest, travelled] = [Infinity, -Infinity, 0];
    for (let round = 0; round < 20; round++) {
        await run(app, 30);
        const body = (await app.resources.read(raft!, 'body')) as { pos: number[] };
        lowest = Math.min(lowest, body.pos[1]!);
        highest = Math.max(highest, body.pos[1]!);
        travelled = Math.hypot(body.pos[0]!, body.pos[2]!);
    }
    log(
        `  a balsa em 10 s: o centro entre ${lowest.toFixed(2)} e ${highest.toFixed(2)} m (o nível do mar em 0); a ${travelled.toFixed(2)} m de onde foi solta`,
    );
    check(lowest > -1.5 && highest < 1.5, 'ondas: a balsa fica junto da superfície do mar');
    check(highest - lowest > 0.05, 'ondas: a balsa sobe e desce com as ondas');
    app.dispose();
}

/**
 * A consulta da água (US7-5): numa água parada de 2 m de fundo com uma ilha, a altura da superfície, a profundidade do
 * ponto e a velocidade em pontos dados — sobre a água, dentro dela, sobre a ilha e fora do domínio.
 */
async function caseQuery(): Promise<void> {
    log('caso consulta');
    const query = new WaterQuery({
        water: 'shallow',
        points: [
            [2, 1.5, 0],
            [-2, 2.75, 1],
            [40, 0, 0],
        ],
    });
    const app = await scene((a) => {
        a.world.insert(
            shallowWater(
                { resolution: [48, 24], cell: 0.25, manning: 0 },
                { bed: flat('bed', 0), depth: flat('depth', 2) },
            ),
        );
        a.world.insert(query);
    });
    await run(app, 30);
    const raw = await readBuffer(app, app.resources.bufferOf(query, 'results')!, 'water_query');
    const r = new Float32Array(raw.buffer, raw.byteOffset, 12);
    log(
        `  dentro da água (y = 1,5): superfície ${r[0]!.toFixed(3)} m, ${r[1]!.toFixed(3)} m abaixo dela, correnteza (${r[2]!.toFixed(3)}, ${r[3]!.toFixed(3)}); acima (y = 2,75): ${r[5]!.toFixed(3)} m; fora do domínio: ${r[9]! < -1e30 ? 'sem água' : r[9]!.toFixed(3)}`,
    );
    check(
        Math.abs(r[0]! - 2) < 1e-4 && Math.abs(r[1]! - 0.5) < 1e-4,
        'consulta: a altura da superfície e a profundidade do ponto',
    );
    check(
        Math.abs(r[2]!) < 1e-6 && Math.abs(r[3]!) < 1e-6,
        'consulta: a água parada não tem correnteza',
    );
    check(
        Math.abs(r[5]! + 0.75) < 1e-4,
        'consulta: o ponto acima da água tem profundidade negativa',
    );
    check(r[9]! < -1e30, 'consulta: fora do domínio não há água');
    app.dispose();
}

const CASES: Record<string, () => Promise<void>> = {
    consulta: caseQuery,
    ondas: caseWaves,
    empuxo: caseBuoyancy,
    correnteza: caseCurrent,
};

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && only !== name) continue;
        await run();
    }
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('WATERBODIES SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
