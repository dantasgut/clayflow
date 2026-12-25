// Spec 050 — Smoke dos corpos na água ampla (US7). Montado pelo caminho de autoria.
//   - empuxo (SC-009): caixas de densidades diferentes soltas numa água parada (águas rasas, 2 m de fundo) assentam com
//     a fração submersa da razão das densidades (a menos de 2 %); uma caixa mais densa que a água afunda.
//   - ondas: uma balsa sobre o mar por espectro sobe e desce com as ondas e não afunda.
//   - consulta: a altura da superfície, a profundidade e a correnteza em pontos dados.
//   - esteira: a balsa que cai desloca a água (a onda a 2 m; o volume deslocado é o submerso).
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

// Um lago de fundo plano com praia: a 8 m do centro o fundo sobe 0,5 m por metro e sai da água (a onda morre na
// praia em vez de voltar da parede). `level` = 0 dá o fundo; `level` = o nível da água dá a profundidade.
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
    // Um lago com praia (as caixas entram na água e fazem onda; na praia ela morre).
    const [NX, NZ, CELL] = [96, 96, 0.25];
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
            { resolution: [NX, NZ], cell: CELL },
            { bed: shore('bed', 0), depth: shore('depth', DEPTH) },
        );
        a.world.insert(water);
        a.world.insert(new WaterBodies({ water: 'shallow', density: 1000 }));
        ratios.forEach((ratio, k) => {
            const box = new RigidBody({
                shape: 'box',
                halfExtents: [WIDE, HALF, WIDE],
                mass: 1000 * ratio * volume,
                position: [-4.4 + 2.2 * k, DEPTH + 0.1, 0],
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
    // Os últimos 4 s: a média e o balanço do centro de cada caixa, e os da água (o nível médio do lago plano, e o
    // balanço num ponto longe das caixas).
    const heights = boxes.map(() => ({ low: Infinity, high: -Infinity, sum: 0 }));
    const lake = { low: Infinity, high: -Infinity, sum: 0 };
    const probe = Math.round(NZ / 2 + 5 / CELL) * NX + Math.round(NX / 2);
    const READS = 80;
    for (let r = 0; r < READS; r++) {
        await run(app, 3);
        for (const [k, box] of boxes.entries()) {
            const y = ((await app.resources.read(box, 'body')) as { pos: number[] }).pos[1]!;
            const h = heights[k]!;
            [h.low, h.high, h.sum] = [Math.min(h.low, y), Math.max(h.high, y), h.sum + y];
        }
        const raw = await readBuffer(
            app,
            app.resources.bufferOf(water!, 'state')!,
            'shallow_state',
        );
        const state = new Float32Array(raw.buffer, raw.byteOffset, 4 * NX * NZ);
        let [sum, count] = [0, 0];
        for (let j = 0; j < NZ; j++)
            for (let i = 0; i < NX; i++) {
                const [x, z] = [(i - 0.5 * (NX - 1)) * CELL, (j - 0.5 * (NZ - 1)) * CELL];
                if (Math.abs(x) < 7.5 && Math.abs(z) < 7.5)
                    [sum, count] = [sum + state[4 * (j * NX + i)]!, count + 1];
            }
        const here = state[4 * probe]!;
        [lake.low, lake.high, lake.sum] = [
            Math.min(lake.low, here),
            Math.max(lake.high, here),
            lake.sum + sum / count,
        ];
    }
    const surface = lake.sum / READS;
    const ambient = 0.5 * (lake.high - lake.low);
    for (const [k, h] of heights.entries()) {
        const centre = h.sum / READS;
        const under = (surface - (centre - HALF)) / (2 * HALF);
        const sway = 0.5 * (h.high - h.low);
        log(
            `  caixa de densidade ${ratios[k]} da água: ${(100 * under).toFixed(1)} % submersa (o centro em y = ${centre.toFixed(3)}, a água em ${surface.toFixed(3)}); balança ${(1000 * sway).toFixed(1)} mm (a água do lago: ${(1000 * ambient).toFixed(1)} mm)`,
        );
        check(
            Math.abs(under - ratios[k]!) < 0.02,
            `empuxo: a fração submersa é a razão das densidades (${(100 * under).toFixed(1)} % de ${100 * ratios[k]!} %; SC-009)`,
        );
        check(sway < 1.5 * ambient + 2e-3, `empuxo: a caixa de densidade ${ratios[k]} assenta`);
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

/**
 * A esteira (US7-4): uma balsa de 96 kg solta de 60 cm de altura numa água parada. A água que ela desloca sai para os
 * lados (a onda chega a 2 m dela), o balanço dela se apaga até o da água do lago (a onda leva a energia), e em repouso a coluna de água do
 * domínio tem a mais o volume submerso da balsa, que é o peso dela em água.
 */
async function caseWake(): Promise<void> {
    log('caso esteira');
    const [NX, NZ, CELL, DEPTH] = [96, 96, 0.25, 1.5];
    const [WIDE, HALF] = [0.4, 0.15];
    // Fora do centro do tanque: no centro as ondas refletidas pelas quatro paredes voltariam juntas para a balsa.
    const [X, Z] = [-3.1, 1.7];
    const mass = 1000 * 0.5 * (2 * WIDE) * (2 * HALF) * (2 * WIDE);
    let water: ShallowWater | undefined;
    let raft: RigidBody | undefined;
    const app = await scene((a) => {
        water = shallowWater(
            { resolution: [NX, NZ], cell: CELL },
            { bed: shore('bed', 0), depth: shore('depth', DEPTH) },
        );
        a.world.insert(water);
        a.world.insert(new WaterBodies({ water: 'shallow' }));
        raft = new RigidBody({
            shape: 'box',
            halfExtents: [WIDE, HALF, WIDE],
            mass,
            position: [X, DEPTH + 0.6, Z],
        });
        a.world.insert(raft);
    });
    const state = async (): Promise<Float32Array> => {
        const raw = await readBuffer(
            app,
            app.resources.bufferOf(water!, 'state')!,
            'shallow_state',
        );
        return new Float32Array(raw.buffer, raw.byteOffset, 4 * NX * NZ).slice();
    };
    const cellOf = (x: number, z: number): number =>
        Math.round((z + 0.5 * (NZ - 1) * CELL) / CELL) * NX
        + Math.round((x + 0.5 * (NX - 1) * CELL) / CELL);
    const bottom = async (): Promise<number> =>
        ((await app.resources.read(raft!, 'body')) as { pos: number[] }).pos[1]! - HALF;
    // O balanço da balsa numa janela: a metade da distância entre o ponto mais alto e o mais baixo, e a média.
    const window = async (
        frames: number,
        each?: (s: Float32Array) => void,
    ): Promise<[number, number]> => {
        let [low, high, sum, count] = [Infinity, -Infinity, 0, 0];
        for (let f = 0; f < frames; f += 3) {
            await run(app, 3);
            const y = await bottom();
            [low, high, sum, count] = [Math.min(low, y), Math.max(high, y), sum + y, count + 1];
            if (each !== undefined && count % 4 === 0) each(await state());
        }
        return [0.5 * (high - low), sum / count];
    };
    await run(app, 2);
    const first = await state();
    // A queda e a entrada (1 s), depois o primeiro balanço (2 s): a onda a 2 m.
    const probe = cellOf(X + 2, Z);
    let swell = 0;
    await window(60, (s) => (swell = Math.max(swell, Math.abs(s[4 * probe]! - DEPTH))));
    const [early] = await window(
        120,
        (s) => (swell = Math.max(swell, Math.abs(s[4 * probe]! - DEPTH))),
    );
    await run(app, 900);
    let [volume, reads] = [0, 0];
    // A água a 2 m, na mesma janela: o que sobra de onda no lago (a praia devolve uma parte).
    let [ebb, crest] = [Infinity, -Infinity];
    const [late, mean] = await window(240, (s) => {
        [ebb, crest] = [Math.min(ebb, s[4 * probe]!), Math.max(crest, s[4 * probe]!)];
        for (let k = 0; k < NX * NZ; k++) {
            volume += (s[4 * k]! - first[4 * k]!) * CELL * CELL;
        }
        reads++;
    });
    volume /= reads;
    const sunk = (DEPTH - mean) / (2 * HALF);
    log(
        `  a balsa de ${mass.toFixed(0)} kg: a onda a 2 m chegou a ${(1000 * swell).toFixed(1)} mm; o balanço foi de ${(1000 * early).toFixed(1)} mm (do 2º ao 3º segundo) a ${(1000 * late).toFixed(1)} mm (depois de 18 s, com a água a 2 m balançando ${(1000 * (0.5 * (crest - ebb))).toFixed(1)} mm); ${(100 * sunk).toFixed(1)} % submersos; a coluna de água do domínio cresceu ${(volume * 1000).toFixed(1)} L (o peso da balsa em água: ${mass.toFixed(0)} L)`,
    );
    check(
        swell > 1e-3,
        `esteira: a balsa que cai levanta onda a 2 m (${(1000 * swell).toFixed(1)} mm)`,
    );
    const ambient = 0.5 * (crest - ebb);
    check(
        late < 0.5 * early && late < 1.5 * ambient + 2e-3,
        `esteira: o balanço da balsa se apaga até o da água do lago (${(1000 * early).toFixed(1)} → ${(1000 * late).toFixed(1)} mm; a água a 2 m: ${(1000 * ambient).toFixed(1)} mm)`,
    );
    check(
        Math.abs(volume - mass / 1000) / (mass / 1000) < 0.05,
        'esteira: em repouso a coluna de água tem a mais o peso da balsa em água (a água se conserva)',
    );
    check(
        Math.abs(sunk - 0.5) < 0.03,
        `esteira: a fração submersa segue a das densidades (${(100 * sunk).toFixed(1)} %)`,
    );
    app.dispose();
}

const CASES: Record<string, () => Promise<void>> = {
    esteira: caseWake,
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
