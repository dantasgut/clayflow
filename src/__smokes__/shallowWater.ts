// Spec 050 — Smoke das águas rasas (US5). Montado pelo caminho de autoria (`shallowWater(...)`).
//   - barragem (SC-007): o rompimento de barragem sobre fundo molhado (Stoker) e sobre fundo seco (Ritter) — a GPU
//     contra a referência em precisão dupla com o mesmo esquema e os mesmos passos, e contra a solução conhecida (a
//     posição da frente e o perfil a menos de 3 %).
//   - repouso (SC-007): um lago sobre fundo irregular, com ilhas: depois de 10 000 passos a velocidade fica abaixo de
//     10⁻⁴ m/s e a massa se conserva a 10⁻⁴.
//   - rio (SC-008): um canal com fonte na cabeceira e nível imposto na foz — em regime, a mesma vazão em três seções,
//     a profundidade do escoamento uniforme, e a malha da superfície com a água do próprio quadro.
//   - costa (T063, T095): uma praia de declive 1:20 com uma ondulação regular entrando pela borda do largo, com a
//     dispersão e a quebra (`dispersion`) — a água parada não se move; a onda baixa empina como na teoria linear; a
//     alta chega com a crista aguda e o cavado plano, quebra com a altura da ordem da profundidade (H/h de 0,6 a 1,2),
//     a marca de quebra só aparece da arrebentação para dentro, a lâmina sobe até o alcance de Hunt e o volume médio
//     não deriva.
//   - ondas: a onda regular de k h = 1 num canal de fundo plano, com a dispersão — anda com a celeridade da dispersão
//     linear (não a das águas rasas) e segue sem virar degrau por 10 comprimentos de onda; sem a dispersão, o mesmo
//     canal a leva depressa demais e a empina.
import {
    Application,
    Camera,
    createScene,
    DiffuseParticles,
    graphArgument,
    GraphGeometry,
    nodes,
    PARTICLE_LIFE_FLAG,
    shallowWater,
    shallowWaterSurface,
    StandardMaterial,
    Transform,
    type GpuFrameTimedPayload,
    type ShallowWater,
    type ShallowWaterRules,
} from 'clayflow/web';
import {
    GRAVITY,
    ritter,
    shallowField,
    shallowStep,
    stoker,
} from '../elements/water/reference/shallowWater';
import { nextGpuFrame, readBuffer } from './support/extensionScenes';

function log(msg: string): void {
    console.log(`[shallowWater] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const engineErrors: string[] = [];
function check(ok: boolean, message: string): void {
    if (ok) log(`  ok: ${message}`);
    else failures.push(message);
}

async function scene(
    water: ShallowWater,
    populate?: (app: Application) => void,
    profiling = false,
): Promise<Application> {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        ...(profiling ? { profiling: 'passes' as const, profilingCapacity: 256 } : {}),
    });
    app.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    app.world.insert(new Camera({ fov: 1, near: 0.1, far: 100 }).add(new Transform()));
    app.world.insert(water);
    populate?.(app);
    await app.whenReady({ timeoutMs: 120_000 });
    return app;
}

/** Avança até o corpo ter dado `steps` passos (um múltiplo dos passos por quadro). */
async function advance(app: Application, water: ShallowWater, steps: number): Promise<void> {
    let frames = 0;
    while (water.stepped < steps && frames < 20_000) {
        app.step(1 / 60);
        frames++;
        if (frames % 8 === 0) await nextGpuFrame(app);
    }
    await nextGpuFrame(app);
}

async function stateOf(app: Application, water: ShallowWater): Promise<Float32Array> {
    const raw = await readBuffer(app, app.resources.bufferOf(water, 'state')!, 'shallow_state');
    return new Float32Array(raw.buffer, raw.byteOffset, 4 * water.cells).slice();
}

/** A regra "degrau em x": `left` para x < 0, `right` para x > 0. */
function stepRule(tag: string, left: number, right: number): ShallowWaterRules['bed'] {
    return {
        nodes: {
            [`${tag}_at`]: graphArgument('position'),
            [`${tag}_xyz`]: nodes.math.split3,
            [`${tag}_steep`]: nodes.math.value.with({ value: -1e6 }),
            [`${tag}_side`]: nodes.math.mul,
            [`${tag}_t`]: nodes.math.clamp,
            [`${tag}_a`]: nodes.math.value.with({ value: right }),
            [`${tag}_b`]: nodes.math.value.with({ value: left }),
            [`${tag}_out`]: nodes.math.mix,
        },
        links: [
            [`${tag}_at.value`, `${tag}_xyz.v`],
            [`${tag}_xyz.x`, `${tag}_side.a`],
            [`${tag}_steep.value`, `${tag}_side.b`],
            [`${tag}_side.value`, `${tag}_t.x`],
            [`${tag}_a.value`, `${tag}_out.a`],
            [`${tag}_b.value`, `${tag}_out.b`],
            [`${tag}_t.value`, `${tag}_out.t`],
        ],
        output: `${tag}_out.value`,
    };
}

const flat = (tag: string, value: number): ShallowWaterRules['bed'] => ({
    nodes: { [`${tag}_v`]: nodes.math.value.with({ value }) },
    links: [],
    output: `${tag}_v.value`,
});

async function caseDam(): Promise<void> {
    log('caso barragem');
    const [NX, NZ, CELL, STEP, PER] = [256, 8, 0.25, 1 / 240, 8];
    const HL = 2;
    for (const [name, hr] of [
        ['fundo molhado (Stoker)', 0.5],
        ['fundo seco (Ritter)', 0],
    ] as const) {
        const water = shallowWater(
            { resolution: [NX, NZ], cell: CELL, step: STEP, stepsPerFrame: PER, manning: 0 },
            { bed: flat('bed', 0), depth: stepRule('depth', HL, hr) },
        );
        const app = await scene(water);
        const STEPS = 240;
        await advance(app, water, STEPS);
        const state = await stateOf(app, water);
        const steps = water.stepped;
        const t = steps * STEP;
        // A referência: o mesmo campo, os mesmos passos.
        const x = (i: number): number => (i - 0.5 * (NX - 1)) * CELL;
        const reference = shallowField(
            NX,
            NZ,
            CELL,
            () => 0,
            (i) => (x(i) < 0 ? HL : hr),
        );
        for (let k = 0; k < steps; k++) shallowStep(reference, STEP);
        let [worst, profile, wet] = [0, 0, 0];
        const exact = hr > 0 ? stoker(HL, hr) : undefined;
        const row = Math.floor(NZ / 2);
        let front = -Infinity;
        for (let i = 0; i < NX; i++) {
            const h = state[4 * (row * NX + i)]!;
            worst = Math.max(worst, Math.abs(h - reference.h[row * NX + i]!));
            const want = exact === undefined ? ritter(HL, x(i), t).h : exact.at(x(i), t).h;
            profile += Math.abs(h - want);
            wet += want;
            // A frente: a última célula acima do meio caminho entre o patamar (ou zero) e a água de antes.
            const mark = exact === undefined ? 0.02 * HL : 0.5 * (exact.hm + hr);
            if (h > mark) front = x(i);
        }
        const speed = exact === undefined ? 2 * Math.sqrt(GRAVITY * HL) : exact.s;
        const frontError = Math.abs(front - speed * t) / (speed * t);
        log(
            `  ${name}, ${steps} passos (${t.toFixed(3)} s): a GPU a ${worst.toExponential(2)} m da referência; o perfil a ${((100 * profile) / wet).toFixed(2)} % da solução conhecida; a frente em ${front.toFixed(2)} m (${(speed * t).toFixed(2)} m)`,
        );
        check(steps === STEPS, `barragem (${name}): os passos do quadro são os pedidos (${steps})`);
        check(
            worst < 2e-3,
            `barragem (${name}): a GPU dá a profundidade da referência (${worst.toExponential(2)} m)`,
        );
        check(
            profile / wet < 0.03,
            `barragem (${name}): o perfil a menos de 3 % da solução conhecida`,
        );
        // No fundo seco a ponta da frente é um filme fino que o esquema atrasa (como nas referências lidas): a
        // posição da frente se confere no fundo molhado.
        if (exact !== undefined)
            check(
                frontError < 0.03,
                `barragem (${name}): a frente a menos de 3 % (${(100 * frontError).toFixed(2)} %)`,
            );
        app.dispose();
    }
}

async function caseRest(): Promise<void> {
    log('caso repouso');
    const [N, CELL, STEP, PER] = [96, 0.5, 1 / 120, 40];
    // Um fundo de morros e covas entre −0,9 e +0,6 m, com a água no nível 0: os morros acima dela são ilhas.
    const bed: ShallowWaterRules['bed'] = {
        nodes: {
            bed_at: graphArgument('position'),
            bed_xyz: nodes.math.split3,
            bed_kx: nodes.math.value.with({ value: 0.37 }),
            bed_kz: nodes.math.value.with({ value: 0.29 }),
            bed_ax: nodes.math.mul,
            bed_az: nodes.math.mul,
            bed_sx: nodes.math.sin,
            bed_sz: nodes.math.cos,
            bed_wave: nodes.math.mul,
            bed_amp: nodes.math.value.with({ value: 0.75 }),
            bed_scaled: nodes.math.mul,
            bed_low: nodes.math.value.with({ value: -0.15 }),
            bed_out: nodes.math.add,
        },
        links: [
            ['bed_at.value', 'bed_xyz.v'],
            ['bed_xyz.x', 'bed_ax.a'],
            ['bed_kx.value', 'bed_ax.b'],
            ['bed_xyz.z', 'bed_az.a'],
            ['bed_kz.value', 'bed_az.b'],
            ['bed_ax.value', 'bed_sx.x'],
            ['bed_az.value', 'bed_sz.x'],
            ['bed_sx.value', 'bed_wave.a'],
            ['bed_sz.value', 'bed_wave.b'],
            ['bed_wave.value', 'bed_scaled.a'],
            ['bed_amp.value', 'bed_scaled.b'],
            ['bed_scaled.value', 'bed_out.a'],
            ['bed_low.value', 'bed_out.b'],
        ],
        output: 'bed_out.value',
    };
    // A profundidade: o nível 0 menos o chão (a semente prende em zero onde o chão está acima).
    const depth: ShallowWaterRules['bed'] = {
        nodes: {
            depth_at: graphArgument('position'),
            depth_xyz: nodes.math.split3,
            depth_kx: nodes.math.value.with({ value: 0.37 }),
            depth_kz: nodes.math.value.with({ value: 0.29 }),
            depth_ax: nodes.math.mul,
            depth_az: nodes.math.mul,
            depth_sx: nodes.math.sin,
            depth_sz: nodes.math.cos,
            depth_wave: nodes.math.mul,
            depth_amp: nodes.math.value.with({ value: -0.75 }),
            depth_scaled: nodes.math.mul,
            depth_low: nodes.math.value.with({ value: 0.15 }),
            depth_out: nodes.math.add,
        },
        links: [
            ['depth_at.value', 'depth_xyz.v'],
            ['depth_xyz.x', 'depth_ax.a'],
            ['depth_kx.value', 'depth_ax.b'],
            ['depth_xyz.z', 'depth_az.a'],
            ['depth_kz.value', 'depth_az.b'],
            ['depth_ax.value', 'depth_sx.x'],
            ['depth_az.value', 'depth_sz.x'],
            ['depth_sx.value', 'depth_wave.a'],
            ['depth_sz.value', 'depth_wave.b'],
            ['depth_wave.value', 'depth_scaled.a'],
            ['depth_amp.value', 'depth_scaled.b'],
            ['depth_scaled.value', 'depth_out.a'],
            ['depth_low.value', 'depth_out.b'],
        ],
        output: 'depth_out.value',
    };
    const water = shallowWater(
        { resolution: [N, N], cell: CELL, step: STEP, stepsPerFrame: PER, manning: 0 },
        { bed, depth },
    );
    const app = await scene(water);
    await advance(app, water, PER);
    const first = await stateOf(app, water);
    await advance(app, water, 10_000);
    const last = await stateOf(app, water);
    const volume = (s: Float32Array): number => {
        let sum = 0;
        for (let i = 0; i < N * N; i++) sum += s[4 * i]!;
        return sum * CELL * CELL;
    };
    let [fastest, dry] = [0, 0];
    for (let i = 0; i < N * N; i++) {
        fastest = Math.max(fastest, Math.abs(last[4 * i + 1]!), Math.abs(last[4 * i + 2]!));
        if (last[4 * i]! <= 1e-4) dry++;
    }
    const [v0, v1] = [volume(first), volume(last)];
    log(
        `  ${water.stepped} passos: a maior velocidade ${fastest.toExponential(2)} m/s; o volume ${v1.toFixed(4)} m³ (no começo ${v0.toFixed(4)}); ${dry} células secas (as ilhas)`,
    );
    check(water.stepped >= 10_000, `repouso: 10 000 passos dados (${water.stepped})`);
    check(
        fastest < 1e-4,
        `repouso: a água parada não se move (${fastest.toExponential(2)} m/s; SC-007)`,
    );
    check(
        Math.abs(v1 - v0) / v0 < 1e-4,
        `repouso: a massa se conserva (${(Math.abs(v1 - v0) / v0).toExponential(2)})`,
    );
    check(dry > 100 && dry < N * N - 100, 'repouso: há ilhas e há água');
    app.dispose();
}

/**
 * O rio (SC-008): um canal de 80 m com declive de 0,5 %, fundo de 4 m de largura e margens a 45°, alimentado por uma
 * fonte de 3 m³/s na cabeceira e com o nível imposto na foz. Em regime, a vazão é a mesma em três seções (a menos de
 * 1 %) e é a da fonte; a profundidade é a do escoamento uniforme de Manning; e a malha da superfície tem a altura da
 * água do próprio quadro.
 */
async function caseRiver(drop = 0): Promise<void> {
    log(drop > 0 ? 'caso queda' : 'caso rio');
    const [NX, NZ, CELL, STEP, PER] = [160, 32, 0.5, 1 / 120, 60];
    const [SLOPE, HALF, FLOW, MANNING] = [0.005, 2, 3, 0.03];
    const x = (i: number): number => (i - 0.5 * (NX - 1)) * CELL;
    const z = (j: number): number => (j - 0.5 * (NZ - 1)) * CELL;
    // Com `drop`, o leito cai essa altura de uma vez em x = 0 (a queda).
    const bedAt = (px: number, pz: number): number =>
        -SLOPE * px + Math.max(Math.abs(pz) - HALF, 0) - (px > 0 ? drop : 0);
    // A cabeceira: as quatro primeiras colunas, sobre o fundo; a foz: as duas últimas colunas.
    const head = x(3) + 0.5 * CELL;
    const mouth = x(NX - 3) + 0.5 * CELL;
    const headCells = 4 * Math.round((2 * HALF) / CELL);
    const rate = FLOW / (headCells * CELL * CELL);
    const value = (id: string, v: number): Record<string, unknown> => ({
        [id]: nodes.math.value.with({ value: v }),
    });
    /** Os nós comuns de uma regra: x, z, |z| − meia largura (≥ 0 nas margens). */
    const frame = (t: string): { nodes: Record<string, unknown>; links: [string, string][] } => ({
        nodes: {
            [`${t}_at`]: graphArgument('position'),
            [`${t}_xyz`]: nodes.math.split3,
            [`${t}_abs`]: nodes.math.abs,
            ...value(`${t}_half`, HALF),
            [`${t}_over`]: nodes.math.sub,
            ...value(`${t}_zero`, 0),
            [`${t}_bank`]: nodes.math.max,
            ...value(`${t}_slope`, -SLOPE),
            [`${t}_fall`]: nodes.math.mul,
            [`${t}_slab`]: nodes.math.add,
            // A queda: −drop onde x > 0.
            ...value(`${t}_edge`, 0),
            [`${t}_past`]: nodes.math.sub,
            ...value(`${t}_sharp`, 1e6),
            [`${t}_ramp`]: nodes.math.mul,
            [`${t}_step`]: nodes.math.clamp,
            ...value(`${t}_drop`, -drop),
            [`${t}_down`]: nodes.math.mul,
            [`${t}_bed`]: nodes.math.add,
        },
        links: [
            [`${t}_at.value`, `${t}_xyz.v`],
            [`${t}_xyz.z`, `${t}_abs.x`],
            [`${t}_abs.value`, `${t}_over.a`],
            [`${t}_half.value`, `${t}_over.b`],
            [`${t}_over.value`, `${t}_bank.a`],
            [`${t}_zero.value`, `${t}_bank.b`],
            [`${t}_xyz.x`, `${t}_fall.a`],
            [`${t}_slope.value`, `${t}_fall.b`],
            [`${t}_fall.value`, `${t}_slab.a`],
            [`${t}_bank.value`, `${t}_slab.b`],
            [`${t}_xyz.x`, `${t}_past.a`],
            [`${t}_edge.value`, `${t}_past.b`],
            [`${t}_past.value`, `${t}_ramp.a`],
            [`${t}_sharp.value`, `${t}_ramp.b`],
            [`${t}_ramp.value`, `${t}_step.x`],
            [`${t}_step.value`, `${t}_down.a`],
            [`${t}_drop.value`, `${t}_down.b`],
            [`${t}_slab.value`, `${t}_bed.a`],
            [`${t}_down.value`, `${t}_bed.b`],
        ],
    });
    /** 1 onde `port` < `edge` (com `sign` = 1) ou > `edge` (−1), 0 fora: um degrau. */
    const side = (
        t: string,
        port: string,
        edge: number,
        sign: number,
    ): { nodes: Record<string, unknown>; links: [string, string][]; out: string } => ({
        nodes: {
            ...value(`${t}_edge`, edge),
            [`${t}_d`]: nodes.math.sub,
            ...value(`${t}_k`, sign * 1e6),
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
    const bedFrame = frame('bed');
    const bed = {
        nodes: bedFrame.nodes,
        links: bedFrame.links,
        output: 'bed_bed.value',
    } as ShallowWaterRules['bed'];
    // A fonte: a taxa na cabeceira (x < head) sobre o fundo (|z| < meia largura).
    const srcFrame = frame('src');
    const upstream = side('src_up', 'src_xyz.x', head, 1);
    const inside = side('src_in', 'src_abs.value', HALF, 1);
    const source = {
        nodes: {
            ...srcFrame.nodes,
            ...upstream.nodes,
            ...inside.nodes,
            src_both: nodes.math.mul,
            ...value('src_rate', rate),
            src_out: nodes.math.mul,
        },
        links: [
            ...srcFrame.links,
            ...upstream.links,
            ...inside.links,
            [upstream.out, 'src_both.a'],
            [inside.out, 'src_both.b'],
            ['src_both.value', 'src_out.a'],
            ['src_rate.value', 'src_out.b'],
        ],
        output: 'src_out.value',
    } as ShallowWaterRules['bed'];
    // O nível imposto na foz (x > mouth): o fundo do canal ali mais a profundidade do escoamento uniforme.
    const NORMAL = 0.5;
    const lvlFrame = frame('lvl');
    const downstream = side('lvl_down', 'lvl_xyz.x', mouth, -1);
    const level = {
        nodes: {
            ...lvlFrame.nodes,
            ...downstream.nodes,
            ...value('lvl_depth', NORMAL - drop),
            lvl_surface: nodes.math.add,
            ...value('lvl_none', -3e38),
            lvl_out: nodes.math.mix,
        },
        links: [
            ...lvlFrame.links,
            ...downstream.links,
            ['lvl_fall.value', 'lvl_surface.a'],
            ['lvl_depth.value', 'lvl_surface.b'],
            ['lvl_none.value', 'lvl_out.a'],
            ['lvl_surface.value', 'lvl_out.b'],
            [downstream.out, 'lvl_out.t'],
        ],
        output: 'lvl_out.value',
    } as ShallowWaterRules['bed'];
    const water = shallowWater(
        { resolution: [NX, NZ], cell: CELL, step: STEP, stepsPerFrame: PER, manning: MANNING },
        { bed, source, level },
    );
    const surface = shallowWaterSurface(water);
    const app = await scene(water, (a) => {
        a.world.insert(
            surface
                .add(new StandardMaterial())
                .add(new Transform({ position: [...water.center, 1] })),
        );
    });
    const geometry = app.world
        .resourcesOf(app.world.entityIdOfResource(surface)!)
        .find((r) => r instanceof GraphGeometry)!;
    /** A vazão (m³/s) pela face oeste da coluna `i`. */
    const discharge = (s: Float32Array, i: number): number => {
        let q = 0;
        for (let j = 0; j < NZ; j++) {
            const u = s[4 * (j * NX + i) + 1]!;
            q += u * (u > 0 ? s[4 * (j * NX + i - 1)]! : s[4 * (j * NX + i)]!) * CELL;
        }
        return q;
    };
    let state = await stateOf(app, water);
    let flows = [0, 0, 0];
    for (let round = 0; round < 12; round++) {
        await advance(app, water, water.stepped + 40 * PER);
        state = await stateOf(app, water);
        flows = [40, 80, 120].map((i) => discharge(state, i));
        // Em regime: as três seções a menos de 0,2 % umas das outras.
        if (Math.max(...flows) - Math.min(...flows) < 0.002 * FLOW && round >= 2) break;
    }
    const middle = Math.floor(NZ / 2);
    if (drop > 0) {
        // A borda da queda: a coluna 79 é a última de cima, e a face oeste da 80 é a da queda.
        const brink = state[4 * (middle * NX + 79)]!;
        const over = state[4 * (middle * NX + 80) + 1]!;
        const critical = Math.sqrt(9.80665 * brink);
        const below = state[4 * (middle * NX + 100)]!;
        log(
            `  ${water.stepped} passos: a vazão acima da queda ${flows[0]!.toFixed(4)} m³/s, na queda ${flows[1]!.toFixed(4)}, abaixo ${flows[2]!.toFixed(4)} (a fonte: ${FLOW}); na borda ${brink.toFixed(3)} m de água a ${over.toFixed(2)} m/s (a crítica: ${critical.toFixed(2)} m/s); embaixo ${below.toFixed(3)} m`,
        );
        const range = (Math.max(...flows) - Math.min(...flows)) / FLOW;
        check(
            range < 0.01,
            `queda: a vazão acima e abaixo da queda é a mesma (${(100 * range).toFixed(3)} %)`,
        );
        check(Math.abs(flows[1]! - FLOW) / FLOW < 0.01, 'queda: a vazão é a da fonte');
        check(
            Math.abs(over - critical) / critical < 0.05,
            `queda: a água sai pela borda na velocidade crítica (${over.toFixed(2)} de ${critical.toFixed(2)} m/s)`,
        );
        check(brink > 0.05 && below > 0.05, 'queda: há água acima e abaixo');
        // A espuma (T077): a base da queda fica coberta; o trecho calmo de cima, não.
        const rawFoam = await readBuffer(
            app,
            app.resources.bufferOf(water, 'foam')!,
            'shallow_foam',
        );
        const foam = new Float32Array(rawFoam.buffer, rawFoam.byteOffset, 4 * NX * NZ);
        const [base, calm] = [foam[4 * (middle * NX + 80)]!, foam[4 * (middle * NX + 40)]!];
        log(
            `  a espuma na base da queda ${base.toFixed(2)}, 5 m abaixo ${foam[4 * (middle * NX + 90)]!.toFixed(2)}, no trecho de cima ${calm.toFixed(2)}`,
        );
        check(base > 0.8, `queda: a base da queda fica coberta de espuma (${base.toFixed(2)})`);
        check(calm < 0.05, `queda: o trecho calmo de cima fica sem espuma (${calm.toFixed(2)})`);
        app.dispose();
        return;
    }
    const depth = state[4 * (middle * NX + 80)]!;
    const speed = state[4 * (middle * NX + 80) + 1]!;
    // O escoamento uniforme de Manning na seção (o fundo de 4 m e as margens a 45° até a profundidade h).
    const manning = (h: number): number => {
        const area = 2 * HALF * h + h * h;
        const wet = 2 * HALF + 2 * Math.SQRT2 * h;
        return (area * (area / wet) ** (2 / 3) * Math.sqrt(SLOPE)) / MANNING;
    };
    let [lo, hi] = [0.01, 3];
    for (let k = 0; k < 60; k++) {
        const mid = 0.5 * (lo + hi);
        if (manning(mid) < FLOW) lo = mid;
        else hi = mid;
    }
    const normal = 0.5 * (lo + hi);
    log(
        `  ${water.stepped} passos (${(water.stepped * STEP).toFixed(0)} s): a vazão nas três seções ${flows.map((q) => q.toFixed(4)).join(', ')} m³/s (a fonte: ${FLOW}); no meio do canal ${depth.toFixed(3)} m de fundo a ${speed.toFixed(2)} m/s (o escoamento uniforme de Manning: ${normal.toFixed(3)} m)`,
    );
    const spread = (Math.max(...flows) - Math.min(...flows)) / FLOW;
    check(
        spread < 0.01,
        `rio: a vazão igual nas três seções (${(100 * spread).toFixed(3)} %; SC-008)`,
    );
    check(Math.abs(flows[1]! - FLOW) / FLOW < 0.01, 'rio: a vazão é a da fonte');
    check(
        Math.abs(depth - normal) / normal < 0.1,
        `rio: a profundidade é a do escoamento uniforme (${depth.toFixed(3)} m, ${normal.toFixed(3)} m)`,
    );
    // A malha da superfície no mesmo quadro que o estado: a altura da água de cada célula molhada.
    app.step(1 / 60);
    await nextGpuFrame(app);
    const now = await stateOf(app, water);
    const series = app.resources.channelOf(geometry, 'vertices');
    const raw = await readBuffer(
        app,
        series?.buffer(0) ?? app.resources.bufferOf(geometry, 'vertices')!,
        'shallow_surface',
    );
    const vertices = new Float32Array(raw.buffer, raw.byteOffset, 8 * NX * NZ);
    // A malha só tem os vértices da água e da primeira célula da margem (os do seco saem dela): os que valem neste
    // quadro são os que os índices usam — o que fica além deles no buffer é de quadros passados.
    const args = new Uint32Array(
        (
            await readBuffer(app, app.resources.bufferOf(geometry, 'indirect')!, 'shallow_args')
        ).slice().buffer,
    );
    const indexBytes = await readBuffer(
        app,
        app.resources.bufferOf(geometry, 'indices')!,
        'shallow_indices',
    );
    const wide = new Uint32Array(indexBytes.slice().buffer);
    const used = args[0]!;
    let live = 0;
    for (let k = 0; k < used; k++) live = Math.max(live, wide[k]! + 1);
    if (live > NX * NZ) {
        // Índices de 16 bits.
        const narrow = new Uint16Array(indexBytes.slice().buffer);
        live = 0;
        for (let k = 0; k < used; k++) live = Math.max(live, narrow[k]! + 1);
    }
    let [worst, wet] = [0, 0];
    // Cada vértice da malha está sobre o centro de uma célula: sobre a molhada, a altura dele é a da água dela.
    for (let k = 0; k < live; k++) {
        const [vx, vy, vz] = [vertices[8 * k]!, vertices[8 * k + 1]!, vertices[8 * k + 2]!];
        const i = Math.round(vx / CELL + 0.5 * (NX - 1));
        const j = Math.round(vz / CELL + 0.5 * (NZ - 1));
        const h = now[4 * (j * NX + i)]!;
        // A folha da malha desce até 2,5 cm onde a água tem menos de 10 cm (a lâmina fina aparece como chão molhado).
        if (h <= 0.1) continue;
        wet++;
        worst = Math.max(worst, Math.abs(vy - (bedAt(x(i), z(j)) + h)));
    }
    log(
        `  a malha da superfície: ${live} vértices em uso, ${wet} sobre a água, a ${worst.toExponential(2)} m da altura dela no mesmo quadro`,
    );
    check(wet > 1000 && worst < 1e-4, 'rio: a malha da superfície tem a altura da água do quadro');
    app.dispose();
}

/** A medida M5: o tempo de GPU das águas rasas por quadro (dois passos), com a água em movimento, em 512² e 1024². */
async function caseCost(): Promise<void> {
    log('caso custo');
    for (const n of [512, 1024]) {
        const water = shallowWater(
            { resolution: [n, n], cell: 0.5, stepsPerFrame: 2, manning: 0.03 },
            { bed: flat('bed', 0), depth: stepRule('depth', 2, 0.5) },
        );
        const app = await scene(water, undefined, true);
        const timings: GpuFrameTimedPayload[] = [];
        const off = app.events.on('gpuFrameTimed', (e) => timings.push(e));
        for (let k = 0; k < 90; k++) {
            app.step(1 / 60);
            await nextGpuFrame(app);
        }
        off();
        const last = timings.slice(-40);
        const mean =
            last.reduce((a, t) => a + (t.flowsMs.ShallowWaterFlow ?? 0), 0)
            / Math.max(1, last.length);
        log(
            `  ${n}² células, 2 passos por quadro: ${mean.toFixed(2)} ms de GPU (${water.stepped} passos dados)`,
        );
        check(water.stepped > 100, `custo: as águas rasas de ${n}² avançam`);
        app.dispose();
    }
}

/** O número de onda (rad/m) da onda de período `period` (s) em `depth` metros de água: ω² = g k tanh(k h). */
function waveNumber(period: number, depth: number): number {
    const omega = (2 * Math.PI) / period;
    let k = omega / Math.sqrt(GRAVITY * depth);
    for (let n = 0; n < 60; n++) k = (omega * omega) / (GRAVITY * Math.tanh(k * depth));
    return k;
}

/** A velocidade de grupo (m/s) da onda de período `period` em `depth` metros de água. */
function groupSpeed(period: number, depth: number): number {
    const k = waveNumber(period, depth);
    const c = (2 * Math.PI) / period / k;
    return 0.5 * c * (1 + (2 * k * depth) / Math.sinh(2 * k * depth));
}

/** A regra do chão de um canal com as duas primeiras colunas de nível imposto (0): a borda do largo. */
function openChannel(
    x0: number,
    cell: number,
    bedNodes: Record<string, unknown>,
    bedLinks: (readonly [string, string])[],
    bedOutput: string,
): ShallowWaterRules {
    const value = (id: string, v: number): Record<string, unknown> => ({
        [id]: nodes.math.value.with({ value: v }),
    });
    const bed = {
        nodes: {
            bed_at: graphArgument('position'),
            bed_xyz: nodes.math.split3,
            ...bedNodes,
            ...value('bed_zero', 0),
            // A água em repouso: do nível 0 ao chão.
            ...value('bed_minus', -1),
            bed_under: nodes.math.mul,
            bed_depth: nodes.math.max,
            // O nível imposto (0) nas duas primeiras colunas.
            ...value('bed_edge', x0 + 1.5 * cell),
            bed_before: nodes.math.sub,
            ...value('bed_sharp', 1e6),
            bed_ramp: nodes.math.mul,
            bed_open: nodes.math.clamp,
            ...value('bed_none', -3e38),
            bed_level: nodes.math.mix,
        },
        links: [
            ['bed_at.value', 'bed_xyz.v'],
            ...bedLinks,
            [bedOutput, 'bed_under.a'],
            ['bed_minus.value', 'bed_under.b'],
            ['bed_under.value', 'bed_depth.a'],
            ['bed_zero.value', 'bed_depth.b'],
            ['bed_edge.value', 'bed_before.a'],
            ['bed_xyz.x', 'bed_before.b'],
            ['bed_before.value', 'bed_ramp.a'],
            ['bed_sharp.value', 'bed_ramp.b'],
            ['bed_ramp.value', 'bed_open.x'],
            ['bed_none.value', 'bed_level.a'],
            ['bed_zero.value', 'bed_level.b'],
            ['bed_open.value', 'bed_level.t'],
        ],
        output: bedOutput,
    } as ShallowWaterRules['bed'];
    return {
        bed,
        depth: { nodes: {}, links: [], output: 'bed_depth.value' },
        level: { nodes: {}, links: [], output: 'bed_level.value' },
    };
}

/** Os instantes ou posições em que a série `v` cruza `level` subindo (interpolados), nas abscissas `x`. */
function upcrossings(x: ArrayLike<number>, v: ArrayLike<number>, level: number): number[] {
    const out: number[] = [];
    for (let k = 1; k < v.length; k++) {
        const [a, b] = [v[k - 1]! - level, v[k]! - level];
        if (a < 0 && b >= 0) out.push(x[k - 1]! + ((x[k]! - x[k - 1]!) * -a) / (b - a));
    }
    return out;
}

/**
 * As ondas (spec 050, a dispersão): um canal de 250 m com 2 m de fundo plano e uma ondulação regular de k h = 1
 * (o comprimento de onda de 12,57 m, o período de 3,25 s) entrando pela borda. Com a dispersão o comprimento de onda
 * medido é o da dispersão linear (as águas rasas puras dariam 14,4 m) e a onda chega a 10 comprimentos de onda sem
 * virar degrau; sem ela, o mesmo canal a leva com √(g h) e a empina.
 */
async function caseWaves(): Promise<void> {
    log('caso ondas');
    const [NX, NZ, CELL, STEP, DEEP] = [1000, 8, 0.25, 1 / 120, 2];
    const x0 = -0.5 * (NX - 1) * CELL;
    const K = 1 / DEEP;
    const period = (2 * Math.PI) / Math.sqrt(GRAVITY * K * Math.tanh(K * DEEP));
    const length = (2 * Math.PI) / K;
    const [H, SECONDS] = [0.1, 72];
    const row = Math.floor(NZ / 2);
    const measure = async (
        dispersion: boolean,
    ): Promise<{
        wavelength: number;
        heights: number[];
        steepest: number;
        cross: number;
        ms: number;
    }> => {
        const water = shallowWater(
            {
                resolution: [NX, NZ],
                cell: CELL,
                step: STEP,
                stepsPerFrame: 2,
                manning: 0,
                swell: { height: H, period },
                dispersion,
            },
            openChannel(
                x0,
                CELL,
                { ...{ bed_out: nodes.math.value.with({ value: -DEEP }) } },
                [],
                'bed_out.value',
            ),
        );
        const app = await scene(water, undefined, true);
        const timings: GpuFrameTimedPayload[] = [];
        const off = app.events.on('gpuFrameTimed', (e) => timings.push(e));
        // Até o regime chegar a 12 comprimentos de onda; depois, um período amostrado a 15 Hz.
        await advance(app, water, Math.round((SECONDS - period) / STEP / 2) * 2);
        off();
        const gauges = [2, 6, 10].map((n) => Math.round((n * length) / CELL));
        const [low, high] = [gauges.map(() => Infinity), gauges.map(() => -Infinity)];
        let last = await stateOf(app, water);
        const frames = Math.ceil(period * 60);
        for (let k = 0; k < frames; k++) {
            app.step(1 / 60);
            if (k % 4 !== 3 && k !== frames - 1) continue;
            await nextGpuFrame(app);
            last = await stateOf(app, water);
            gauges.forEach((g, q) => {
                const eta = last[4 * (row * NX + g)]! - DEEP;
                low[q] = Math.min(low[q]!, eta);
                high[q] = Math.max(high[q]!, eta);
            });
        }
        // O perfil do fim entre 2 e 10 comprimentos de onda: o comprimento de onda pelos cruzamentos do nível, a
        // maior inclinação, e a maior velocidade através do canal (a onda é plana).
        const [from, to] = [gauges[0]!, gauges[2]!];
        const xs = Array.from({ length: to - from + 1 }, (_, k) => (from + k) * CELL);
        const eta = xs.map((_, k) => last[4 * (row * NX + from + k)]! - DEEP);
        const ups = upcrossings(xs, eta, 0);
        const wavelength = (ups[ups.length - 1]! - ups[0]!) / Math.max(1, ups.length - 1);
        let [steepest, cross] = [0, 0];
        for (let k = 1; k < eta.length; k++)
            steepest = Math.max(steepest, Math.abs(eta[k]! - eta[k - 1]!) / CELL);
        for (let i = 0; i < NX * NZ; i++) cross = Math.max(cross, Math.abs(last[4 * i + 2]!));
        const tail = timings.slice(-40);
        const ms =
            tail.reduce((a, t) => a + (t.flowsMs.ShallowWaterFlow ?? 0), 0)
            / Math.max(1, tail.length);
        app.dispose();
        return {
            wavelength,
            heights: gauges.map((_, q) => high[q]! - low[q]!),
            steepest,
            cross,
            ms,
        };
    };
    const shallow = Math.sqrt(GRAVITY * DEEP) * period;
    const plain = await measure(false);
    log(
        `  sem a dispersão: o comprimento de onda ${plain.wavelength.toFixed(2)} m (as águas rasas: ${shallow.toFixed(2)} m); a altura ${plain.heights.map((h) => (100 * h).toFixed(1)).join(', ')} cm a 2, 6 e 10 comprimentos de onda; a maior inclinação ${plain.steepest.toFixed(3)}; ${plain.ms.toFixed(2)} ms de GPU por quadro de 2 passos`,
    );
    const waves = await measure(true);
    log(
        `  com a dispersão: o comprimento de onda ${waves.wavelength.toFixed(2)} m (a dispersão linear: ${length.toFixed(2)} m); a altura ${waves.heights.map((h) => (100 * h).toFixed(1)).join(', ')} cm; a maior inclinação ${waves.steepest.toFixed(3)} (a da senoide: ${(0.5 * waves.heights[0]! * K).toFixed(3)}); a velocidade através do canal ${waves.cross.toExponential(1)} m/s; ${waves.ms.toFixed(2)} ms de GPU por quadro de 2 passos`,
    );
    check(
        Math.abs(plain.wavelength - shallow) / shallow < 0.03,
        `ondas: sem a dispersão a onda anda com √(g h) (${plain.wavelength.toFixed(2)} m de ${shallow.toFixed(2)})`,
    );
    check(
        Math.abs(waves.wavelength - length) / length < 0.03,
        `ondas: com a dispersão a onda de k h = 1 anda com a celeridade da dispersão linear (o comprimento de onda ${waves.wavelength.toFixed(2)} m de ${length.toFixed(2)}; ${(waves.wavelength / period).toFixed(3)} m/s de ${(length / period).toFixed(3)})`,
    );
    check(
        waves.heights[2]! > 0.85 * waves.heights[0]!
            && waves.heights[2]! < 1.15 * waves.heights[0]!,
        `ondas: a onda mantém a altura por 10 comprimentos de onda (${(100 * waves.heights[2]!).toFixed(1)} cm de ${(100 * waves.heights[0]!).toFixed(1)})`,
    );
    check(
        waves.steepest < 2 * 0.5 * waves.heights[0]! * K,
        `ondas: a onda não vira degrau em 10 comprimentos de onda (a maior inclinação ${waves.steepest.toFixed(3)})`,
    );
    check(
        plain.steepest > 3 * waves.steepest,
        `ondas: sem a dispersão a mesma onda empina (${plain.steepest.toFixed(3)} contra ${waves.steepest.toFixed(3)})`,
    );
    check(waves.cross < 1e-4, 'ondas: a onda plana não ganha velocidade através do canal');
}

/**
 * A costa (spec 050, T063 e T095): um canal de 88 m com 20 m de fundo plano a 2 m e uma praia de declive 1:20, a borda
 * do largo com o nível imposto e uma ondulação regular entrando por ela; com a dispersão e a quebra (`dispersion`), como
 * a zona de arrebentação (`surfZone`).
 *   - em repouso (sem onda), a água parada na praia não se move e a massa se conserva;
 *   - a onda baixa (4 cm, 6 s) empina como na teoria linear: a altura cresce com a raiz da razão das velocidades de
 *     grupo do fundo de 2 m aos de 1 m e 0,5 m (medida na terceira onda do trem; o reflexo da praia faz a razão
 *     variar uns 3 % conforme a onda medida);
 *   - a onda de 0,4 m e 6 s (o número de Iribarren 0,62: quebra mergulhante, perto da derramante) chega à quebra com a
 *     crista aguda e o cavado plano, quebra com H/h entre 0,6 e 1,2, a marca de quebra só aparece da arrebentação para
 *     dentro, a lâmina sobe até o alcance de Hunt, a borda deixa sair a onda refletida (o volume médio não deriva).
 */
async function caseCoast(): Promise<void> {
    log('caso costa');
    const [NX, NZ, CELL, STEP] = [352, 8, 0.25, 1 / 120];
    const [DEEP, FLAT, SLOPE] = [2, 20, 1 / 20];
    const x0 = -0.5 * (NX - 1) * CELL;
    /** A distância (m) da coluna `i` à borda do largo, e o chão ali. */
    const along = (i: number): number => i * CELL;
    const bedAt = (d: number): number => -DEEP + SLOPE * Math.max(0, d - FLAT);
    const value = (id: string, v: number): Record<string, unknown> => ({
        [id]: nodes.math.value.with({ value: v }),
    });
    const rules = openChannel(
        x0,
        CELL,
        {
            ...value('bed_start', x0 + FLAT),
            bed_past: nodes.math.sub,
            ...value('bed_flat', 0),
            bed_up: nodes.math.max,
            ...value('bed_slope', SLOPE),
            bed_rise: nodes.math.mul,
            ...value('bed_deep', -DEEP),
            bed_out: nodes.math.add,
        },
        [
            ['bed_xyz.x', 'bed_past.a'],
            ['bed_start.value', 'bed_past.b'],
            ['bed_past.value', 'bed_up.a'],
            ['bed_flat.value', 'bed_up.b'],
            ['bed_up.value', 'bed_rise.a'],
            ['bed_slope.value', 'bed_rise.b'],
            ['bed_rise.value', 'bed_out.a'],
            ['bed_deep.value', 'bed_out.b'],
        ],
        'bed_out.value',
    );
    const row = Math.floor(NZ / 2);
    /** A superfície (m) ao longo da linha do meio; NaN no seco. */
    const profile = (s: Float32Array): Float64Array =>
        Float64Array.from({ length: NX }, (_, i) => {
            const h = s[4 * (row * NX + i)]!;
            return h > 1e-3 ? bedAt(along(i)) + h : Number.NaN;
        });
    const volume = (s: Float32Array): number => {
        let sum = 0;
        for (let i = 0; i < NX * NZ; i++) sum += s[4 * i]!;
        return sum * CELL * CELL;
    };
    const column = (d: number): number => Math.round(d / CELL);
    // `--query "case=costa&part=espuma"` roda só a parte da espuma de partículas.
    const foamOnly = new URLSearchParams(location.search).get('part') === 'espuma';

    // Em repouso: 60 s sem onda.
    if (!foamOnly) {
        const water = shallowWater(
            { resolution: [NX, NZ], cell: CELL, step: STEP, stepsPerFrame: 40, dispersion: true },
            rules,
        );
        const app = await scene(water);
        await advance(app, water, 40);
        const first = await stateOf(app, water);
        await advance(app, water, 7200);
        const last = await stateOf(app, water);
        let [fastest, thin] = [0, 0];
        for (let i = 0; i < NX * NZ; i++) {
            fastest = Math.max(fastest, Math.abs(last[4 * i + 1]!), Math.abs(last[4 * i + 2]!));
            if (last[4 * i]! > 1e-4 && last[4 * i]! < 0.02) thin++;
        }
        const [v0, v1] = [volume(first), volume(last)];
        log(
            `  em repouso, ${water.stepped} passos (60 s): a maior velocidade ${fastest.toExponential(2)} m/s; ${thin} células com lâmina de menos de 2 cm; o volume ${v1.toFixed(4)} m³ (no começo ${v0.toFixed(4)})`,
        );
        check(
            fastest < 1e-4,
            `costa: a água parada na praia não se move (${fastest.toExponential(2)} m/s; T095)`,
        );
        check(thin > 0, 'costa: há lâmina fina na praia em repouso');
        check(Math.abs(v1 - v0) / v0 < 1e-5, 'costa: em repouso a massa se conserva');
        app.dispose();
    }

    /**
     * Roda `seconds` com a ondulação dada e devolve a série (o tempo, a superfície da linha do meio, o volume), o tempo
     * (s) de marca de quebra por coluna e a potência dissipada média por coluna (W por metro de crista) desde `since`.
     */
    const run = async (
        height: number,
        period: number,
        seconds: number,
        since = 0,
    ): Promise<{
        t: number[];
        eta: Float64Array[];
        volumes: number[];
        marked: Float64Array;
        power: Float64Array;
        roller: number;
    }> => {
        const water = shallowWater(
            {
                resolution: [NX, NZ],
                cell: CELL,
                step: STEP,
                stepsPerFrame: 2,
                swell: { height, period },
                dispersion: true,
            },
            rules,
        );
        const app = await scene(water);
        const [t, eta, volumes]: [number[], Float64Array[], number[]] = [[], [], []];
        const [marked, power] = [new Float64Array(NX), new Float64Array(NX)];
        let [roller, samples] = [0, 0];
        const frames = Math.round(seconds * 60);
        for (let k = 0; k < frames; k++) {
            app.step(1 / 60);
            // A série a 30 Hz.
            if (k % 2 === 1) {
                await nextGpuFrame(app);
                const last = await stateOf(app, water);
                t.push(water.stepped * STEP);
                eta.push(profile(last));
                volumes.push(volume(last));
                if (water.stepped * STEP < since) continue;
                const raw = await readBuffer(
                    app,
                    app.resources.bufferOf(water, 'surf')!,
                    'shallow_surf',
                );
                const surf = new Float32Array(raw.buffer, raw.byteOffset, 8 * NX * NZ);
                samples++;
                for (let i = 0; i < NX; i++) {
                    const o = 8 * (row * NX + i);
                    if (surf[o]! > 0) marked[i] = marked[i]! + 1 / 30;
                    power[i] = power[i]! + surf[o + 3]! / CELL;
                    roller = Math.max(roller, surf[o + 2]!);
                }
            }
        }
        for (let i = 0; i < NX; i++) power[i] = power[i]! / Math.max(1, samples);
        app.dispose();
        return { t, eta, volumes, marked, power, roller };
    };
    /** A altura da onda (da crista ao cavado) na coluna `i` entre os tempos `from` e `to`, o nível médio e a assimetria. */
    const heightAt = (
        series: { t: number[]; eta: Float64Array[] },
        i: number,
        from: number,
        to: number,
    ): { height: number; mean: number; skew: number; crest: number; trough: number } => {
        let [low, high, sum, count] = [Infinity, -Infinity, 0, 0];
        const at = (k: number): number => {
            // No seco a superfície é o chão.
            const raw = series.eta[k]![i]!;
            return Number.isNaN(raw) ? bedAt(along(i)) : raw;
        };
        series.t.forEach((time, k) => {
            if (time < from || time > to) return;
            const v = at(k);
            low = Math.min(low, v);
            high = Math.max(high, v);
            sum += v;
            count++;
        });
        const mean = sum / Math.max(1, count);
        let [m2, m3] = [0, 0];
        series.t.forEach((time, k) => {
            if (time < from || time > to) return;
            const v = at(k) - mean;
            m2 += v * v;
            m3 += v * v * v;
        });
        const skew = m2 > 0 ? m3 / count / (m2 / count) ** 1.5 : 0;
        return { height: high - low, mean, skew, crest: high - mean, trough: mean - low };
    };

    // A onda baixa: o empolamento da teoria linear.
    if (!foamOnly) {
        const [H, T] = [0.04, 6];
        const series = await run(H, T, 36);
        // A chegada do trem de ondas: com a velocidade de grupo de cada fundo.
        const arrival = (d: number): number => {
            let time = 0;
            for (let x = 0; x < d; x += CELL) time += CELL / groupSpeed(T, -bedAt(x));
            return time;
        };
        const gauges = [10, 40, 50].map((d) => {
            // A terceira onda do trem (as primeiras chegam mais baixas: a frente de um trem dispersivo).
            const from = arrival(d) + 2 * T;
            return { d, depth: -bedAt(d), ...heightAt(series, column(d), from, from + T) };
        });
        const ratios = gauges.map((g) => g.height / gauges[0]!.height);
        const linear = gauges.map((g) =>
            Math.sqrt(groupSpeed(T, gauges[0]!.depth) / groupSpeed(T, g.depth)),
        );
        const green = gauges.map((g) => (gauges[0]!.depth / g.depth) ** 0.25);
        log(
            `  a onda de ${H} m e ${T} s: a altura ${gauges.map((g) => `${(100 * g.height).toFixed(2)} cm a ${g.depth.toFixed(2)} m de fundo`).join(', ')}; o crescimento ${ratios
                .slice(1)
                .map((r) => r.toFixed(3))
                .join(' e ')} (a teoria linear: ${linear
                .slice(1)
                .map((r) => r.toFixed(3))
                .join(' e ')}; a lei de Green: ${green
                .slice(1)
                .map((r) => r.toFixed(3))
                .join(' e ')})`,
        );
        check(
            Math.abs(gauges[0]!.height - H) / H < 0.08,
            `costa: a borda gera a onda pedida (${(100 * gauges[0]!.height).toFixed(2)} cm de ${100 * H})`,
        );
        for (const k of [1, 2])
            check(
                Math.abs(ratios[k]! - linear[k]!) / linear[k]! < 0.06,
                `costa: a onda empina como na teoria linear a ${gauges[k]!.depth.toFixed(2)} m (${ratios[k]!.toFixed(3)} de ${linear[k]!.toFixed(3)})`,
            );
    }

    // A onda que quebra: a forma antes da quebra, o ponto de quebra, o espraiamento.
    if (!foamOnly) {
        const [H, T, SECONDS] = [0.4, 6, 66];
        const [from, to] = [SECONDS - 4 * T, SECONDS];
        const series = await run(H, T, SECONDS, from);
        // A altura e a profundidade média ao longo do canal, nos quatro últimos períodos.
        const stations = Array.from({ length: NX }, (_, i) => {
            const m = heightAt(series, i, from, to);
            return { d: along(i), ...m, depth: m.mean - bedAt(along(i)) };
        });
        const at = (d: number): (typeof stations)[number] => stations[column(d)]!;
        // O ponto de quebra: a primeira coluna (do largo para a praia) em que a frente dissipa.
        let first = NX - 1;
        for (let i = NX - 1; i >= 0; i--) if (series.power[i]! > 0) first = i;
        const breaking = stations[first]!;
        const before = stations[Math.max(0, first - Math.round(2 / CELL))]!;
        const ratio = breaking.height / breaking.depth;
        // A linha da água: a última coluna com mais de 1 mm, a cada amostra.
        const shorelines: number[] = [];
        series.t.forEach((time, k) => {
            if (time < from) return;
            let wet = 0;
            for (let i = 0; i < NX; i++) if (!Number.isNaN(series.eta[k]![i]!)) wet = i;
            shorelines.push(along(wet));
        });
        const still = FLAT + DEEP / SLOPE;
        const [up, down] = [Math.max(...shorelines), Math.min(...shorelines)];
        const mean = (a: number, b: number): number => {
            let [sum, count] = [0, 0];
            series.t.forEach((time, k) => {
                if (time < a || time > b) return;
                sum += series.volumes[k]!;
                count++;
            });
            return sum / Math.max(1, count);
        };
        const [early, late] = [mean(SECONDS - 6 * T, SECONDS - 3 * T), mean(SECONDS - 3 * T, to)];
        // O alcance de Hunt: R = tan β √(H0 L0), com a altura e o comprimento de onda de águas profundas.
        const deepLength = (GRAVITY * T * T) / (2 * Math.PI);
        const deepHeight = at(5).height * Math.sqrt((2 * groupSpeed(T, DEEP)) / (deepLength / T));
        const hunt = SLOPE * Math.sqrt(deepHeight * deepLength);
        const iribarren = SLOPE / Math.sqrt(deepHeight / deepLength);
        const rise = SLOPE * (up - still);
        // A energia que as frentes dissipam contra a que a onda traz (ρ g H² / 8 vezes a velocidade de grupo).
        let spent = 0;
        for (let i = 0; i < NX; i++) spent += series.power[i]! * CELL;
        const flux = (1000 * GRAVITY * at(5).height ** 2 * groupSpeed(T, DEEP)) / 8;
        let offshore = 0;
        for (let i = 0; i < column(FLAT); i++) offshore += series.marked[i]!;
        log(
            `  a onda de ${H} m e ${T} s: ${[5, 25, 35, 40, 45, 50, 55].map((d) => `a ${d} m H ${at(d).height.toFixed(2)} m, fundo ${at(d).depth.toFixed(2)} m, crista/cavado ${(at(d).crest / at(d).trough).toFixed(2)}, assimetria ${at(d).skew.toFixed(2)}`).join('; ')}`,
        );
        log(
            `  a quebra a ${breaking.d.toFixed(2)} m da borda: a altura ${breaking.height.toFixed(2)} m com ${breaking.depth.toFixed(2)} m de fundo (H/h = ${ratio.toFixed(2)}); 2 m antes a crista ${before.crest.toFixed(2)} m e o cavado ${before.trough.toFixed(2)} m (assimetria ${before.skew.toFixed(2)}); o número de Iribarren ${iribarren.toFixed(2)} (${iribarren < 0.5 ? 'derramante' : iribarren < 3.3 ? 'mergulhante' : 'ascendente'}); o rolo da frente até ${series.roller.toFixed(2)} m`,
        );
        log(
            `  a linha da água vai de ${(down - still).toFixed(2)} a ${(up - still).toFixed(2)} m da de repouso (sobe ${rise.toFixed(3)} m; Hunt: ${hunt.toFixed(3)} m com H0 = ${deepHeight.toFixed(3)} m e L0 = ${deepLength.toFixed(1)} m); o volume médio ${early.toFixed(2)} e ${late.toFixed(2)} m³; as frentes dissipam ${(spent / 1000).toFixed(2)} kW por metro de crista (a onda traz ${(flux / 1000).toFixed(2)}); a marca de quebra no fundo plano por ${offshore.toFixed(2)} s`,
        );
        check(
            at(40).height > 1.1 * at(5).height,
            `costa: a onda empina antes de quebrar (${at(40).height.toFixed(2)} m de ${at(5).height.toFixed(2)})`,
        );
        check(
            before.skew > 0.5 && before.crest > 1.5 * before.trough,
            `costa: antes da quebra a crista é aguda e o cavado plano (a crista ${before.crest.toFixed(2)} m, o cavado ${before.trough.toFixed(2)} m, a assimetria ${before.skew.toFixed(2)})`,
        );
        check(
            ratio >= 0.6 && ratio <= 1.2,
            `costa: a onda quebra com a altura da ordem da profundidade (H/h = ${ratio.toFixed(2)}, de 0,6 a 1,2)`,
        );
        check(
            offshore === 0 && first > column(FLAT + 10),
            `costa: a marca de quebra só aparece na arrebentação (a primeira a ${breaking.d.toFixed(1)} m da borda)`,
        );
        check(
            at(55).height < 0.7 * breaking.height,
            `costa: a arrebentação gasta a onda (${at(55).height.toFixed(2)} m a ${at(55).depth.toFixed(2)} m de fundo)`,
        );
        check(
            spent > 0.3 * flux && spent < 2 * flux,
            `costa: as frentes dissipam a energia que a onda traz (${(spent / 1000).toFixed(2)} de ${(flux / 1000).toFixed(2)} kW/m)`,
        );
        check(
            series.roller > 0.05 && series.roller < 1.2 * breaking.height,
            `costa: a frente quebrada leva o rolo (${series.roller.toFixed(2)} m)`,
        );
        check(
            Math.abs(rise - hunt) / hunt < 0.3,
            `costa: a lâmina sobe até o alcance de Hunt (${rise.toFixed(3)} m de ${hunt.toFixed(3)})`,
        );
        check(
            up - down > 0.5,
            `costa: a lâmina sobe e recua na praia (${(up - down).toFixed(2)} m de vaivém)`,
        );
        check(
            Math.abs(late - early) / early < 0.01,
            `costa: o volume médio não deriva (${((100 * (late - early)) / early).toFixed(3)} %)`,
        );
    }

    // A espuma de partículas (T078): as secundárias com as águas rasas como origem. Com a taxa normal: nascem só da
    // quebra, como bolhas que sobem e viram espuma, com o borrifo da crista; a espuma fica atrás da frente e some na
    // vida dela. Com a taxa cem vezes maior e um quarto do teto: o limite dos nascimentos (o teto sobre a maior vida,
    // 6 s) segura a contagem sem substituir partícula viva.
    for (const [rate, label, CAPACITY] of [
        [0.5, 'normal', 8192],
        [50, 'cem vezes maior', 2048],
    ] as const) {
        const [H, T, SECONDS] = [0.4, 6, 42];
        const water = shallowWater(
            {
                resolution: [NX, NZ],
                cell: CELL,
                step: STEP,
                stepsPerFrame: 2,
                swell: { height: H, period: T },
                dispersion: true,
            },
            rules,
        );
        const foam = new DiffuseParticles({
            source: water,
            maxParticles: CAPACITY,
            breaking: { rate },
        });
        const app = await scene(water, (a) => a.world.insert(foam));
        const kinds = [0, 0, 0];
        let [early, peak, offshore, behind, surface, oldest, late, floating, samples] = [
            0, 0, 0, 0, 0, 0, 0, 0, 0,
        ];
        let [shortest, longest] = [Infinity, 0];
        const frames = Math.round(SECONDS * 60);
        for (let k = 0; k < frames; k++) {
            app.step(1 / 60);
            if (k % 30 !== 29) continue;
            await nextGpuFrame(app);
            const time = water.stepped * STEP;
            const body = (await app.resources.read(foam.system, 'body')) as { pos: number[] };
            const life = (await app.resources.read(foam.system, 'life')) as {
                flags: number[];
                age: number[];
                duration: number[];
            };
            const state = await stateOf(app, water);
            const raw = await readBuffer(
                app,
                app.resources.bufferOf(water, 'surf')!,
                'shallow_surf',
            );
            const surf = new Float32Array(raw.buffer, raw.byteOffset, 8 * NX * NZ);
            let alive = 0;
            for (let n = 0; n < CAPACITY; n++) {
                if ((life.flags[n]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
                alive++;
                const [x, y, z, kind] = [
                    body.pos[4 * n]!,
                    body.pos[4 * n + 1]!,
                    body.pos[4 * n + 2]!,
                    body.pos[4 * n + 3]!,
                ];
                kinds[kind] = kinds[kind]! + 1;
                const i = Math.min(NX - 1, Math.max(0, Math.round((x - x0) / CELL)));
                const j = Math.min(
                    NZ - 1,
                    Math.max(0, Math.round((z + 0.5 * (NZ - 1) * CELL) / CELL)),
                );
                const cell = j * NX + i;
                if (along(i) < 30) offshore++;
                oldest = Math.max(oldest, life.age[n]!);
                shortest = Math.min(shortest, life.duration[n]!);
                longest = Math.max(longest, life.duration[n]!);
                if (life.age[n]! > life.duration[n]!) late++;
                if (kind !== 1) continue;
                surface++;
                // A espuma fora da zona quebrada (a marca de quebra da célula dela): a que a frente deixou para trás.
                if (surf[8 * cell]! <= 0) behind++;
                // A espuma fica na superfície (com o rolo), ou no chão que a água deixou.
                const level = bedAt(along(i)) + state[4 * cell]! + surf[8 * cell + 2]!;
                if (Math.abs(y - level) > 0.15) floating++;
            }
            samples++;
            // A primeira onda leva uns 13 s até o ponto de quebra (43 m).
            if (time < 8) early += alive;
            peak = Math.max(peak, alive);
        }
        const ring = (await app.resources.read(foam.system, 'ring')) as Record<string, number[]>;
        const [emitted, replaced] = [ring.emitted![0]!, ring.replaced![0]!];
        app.dispose();
        log(
            `  a espuma de partículas com a taxa ${label} (${rate} por joule, teto ${CAPACITY}): ${emitted} nascidas em ${SECONDS} s (${(emitted / SECONDS).toFixed(0)} por segundo; o teto ${(CAPACITY / 6).toFixed(0)}), ${replaced} substituídas vivas, no máximo ${peak} vivas; somadas as ${samples} amostras: ${kinds[0]} de borrifo, ${kinds[1]} de espuma, ${kinds[2]} de bolha; ${early} vivas antes de a primeira onda quebrar; ${offshore} a menos de 30 m da borda; da espuma, ${behind} de ${surface} fora da zona quebrada e ${floating} fora da superfície; a mais velha ${oldest.toFixed(2)} s; as vidas de ${shortest.toFixed(2)} a ${longest.toFixed(2)} s`,
        );
        check(
            early === 0,
            `costa: a espuma só nasce depois da quebra (${early} antes; taxa ${label})`,
        );
        check(
            offshore === 0,
            `costa: nenhuma partícula de espuma ao largo da arrebentação (${offshore}; taxa ${label})`,
        );
        check(
            replaced === 0 && peak <= CAPACITY,
            `costa: a contagem fica no teto sem substituir partícula viva (${peak} de ${CAPACITY}, ${replaced} substituídas; taxa ${label})`,
        );
        check(
            emitted / SECONDS <= CAPACITY / 6 + 1,
            `costa: os nascimentos não passam do teto (${(emitted / SECONDS).toFixed(0)} por segundo; taxa ${label})`,
        );
        check(
            oldest < 6.01
                && late === 0
                && shortest >= 1.4 * 0.75 - 1e-3
                && longest <= 4.8 * 1.25 + 1e-3,
            `costa: a espuma some no tempo dela (a mais velha ${oldest.toFixed(2)} s; as vidas de ${shortest.toFixed(2)} a ${longest.toFixed(2)} s; taxa ${label})`,
        );
        if (rate > 1) continue;
        check(peak > 200, `costa: a quebra gera a espuma de partículas (${peak} vivas)`);
        check(
            kinds[0]! > 0 && kinds[1]! > 0 && kinds[2]! > 0,
            `costa: há borrifo, espuma e bolha (${kinds.join(', ')})`,
        );
        check(
            behind > 0.3 * surface,
            `costa: a espuma fica atrás da frente (${behind} de ${surface} fora da zona quebrada)`,
        );
        check(
            floating < 0.02 * surface,
            `costa: a espuma fica na superfície da água (${floating} de ${surface} fora dela)`,
        );
    }
}

const CASES: Record<string, () => Promise<void>> = {
    costa: caseCoast,
    ondas: caseWaves,
    custo: caseCost,
    rio: () => caseRiver(),
    queda: () => caseRiver(5),
    barragem: caseDam,
    repouso: caseRest,
};

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && only !== name) continue;
        await run();
    }
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('SHALLOWWATER SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
