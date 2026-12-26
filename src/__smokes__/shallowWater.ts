// Spec 050 — Smoke das águas rasas (US5). Montado pelo caminho de autoria (`shallowWater(...)`).
//   - barragem (SC-007): o rompimento de barragem sobre fundo molhado (Stoker) e sobre fundo seco (Ritter) — a GPU
//     contra a referência em precisão dupla com o mesmo esquema e os mesmos passos, e contra a solução conhecida (a
//     posição da frente e o perfil a menos de 3 %).
//   - repouso (SC-007): um lago sobre fundo irregular, com ilhas: depois de 10 000 passos a velocidade fica abaixo de
//     10⁻⁴ m/s e a massa se conserva a 10⁻⁴.
//   - rio (SC-008): um canal com fonte na cabeceira e nível imposto na foz — em regime, a mesma vazão em três seções,
//     a profundidade do escoamento uniforme, e a malha da superfície com a água do próprio quadro.
//   - costa (T063, T095): uma praia de declive 1:20 com uma ondulação regular entrando pela borda do largo — a água
//     parada não se move; a onda baixa empina pela lei de Green; a alta quebra, a lâmina sobe e recua, a espuma nasce
//     na arrebentação e o volume médio não deriva.
import {
    Application,
    Camera,
    createScene,
    graphArgument,
    GraphGeometry,
    nodes,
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

/**
 * A costa (spec 050, T063 e T095): um canal de 88 m com 20 m de fundo plano a 2 m e uma praia de declive 1:20, a borda
 * do largo com o nível imposto e uma ondulação regular entrando por ela.
 *   - em repouso (sem onda), a água parada na praia não se move e a massa se conserva;
 *   - a onda baixa (4 cm, 6 s) empina pela lei de Green: a altura cresce com h^(−1/4) do fundo de 2 m aos de 1 m e
 *     0,5 m (medida na segunda onda que passa, antes de o reflexo da praia voltar);
 *   - a onda alta (0,8 m, 6 s) quebra: a altura para de crescer e cai na arrebentação, a razão altura / profundidade
 *     no ponto de quebra, a lâmina sobe e recua na praia, a espuma nasce na arrebentação e não no largo, a borda deixa
 *     sair a onda refletida (o volume médio não deriva).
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
    const bed = {
        nodes: {
            bed_at: graphArgument('position'),
            bed_xyz: nodes.math.split3,
            ...value('bed_start', x0 + FLAT),
            bed_past: nodes.math.sub,
            ...value('bed_zero', 0),
            bed_up: nodes.math.max,
            ...value('bed_slope', SLOPE),
            bed_rise: nodes.math.mul,
            ...value('bed_deep', -DEEP),
            bed_out: nodes.math.add,
            // A água em repouso: do nível 0 ao chão.
            ...value('bed_minus', -1),
            bed_under: nodes.math.mul,
            bed_depth: nodes.math.max,
            // O nível imposto (0) nas duas primeiras colunas: a borda do largo.
            ...value('bed_edge', x0 + 1.5 * CELL),
            bed_before: nodes.math.sub,
            ...value('bed_sharp', 1e6),
            bed_ramp: nodes.math.mul,
            bed_open: nodes.math.clamp,
            ...value('bed_none', -3e38),
            bed_level: nodes.math.mix,
        },
        links: [
            ['bed_at.value', 'bed_xyz.v'],
            ['bed_xyz.x', 'bed_past.a'],
            ['bed_start.value', 'bed_past.b'],
            ['bed_past.value', 'bed_up.a'],
            ['bed_zero.value', 'bed_up.b'],
            ['bed_up.value', 'bed_rise.a'],
            ['bed_slope.value', 'bed_rise.b'],
            ['bed_rise.value', 'bed_out.a'],
            ['bed_deep.value', 'bed_out.b'],
            ['bed_out.value', 'bed_under.a'],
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
        output: 'bed_out.value',
    } as ShallowWaterRules['bed'];
    const rules: ShallowWaterRules = {
        bed,
        depth: { nodes: {}, links: [], output: 'bed_depth.value' },
        level: { nodes: {}, links: [], output: 'bed_level.value' },
    };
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

    // Em repouso: 60 s sem onda.
    {
        const water = shallowWater(
            { resolution: [NX, NZ], cell: CELL, step: STEP, stepsPerFrame: 40 },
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

    /** Roda `seconds` com a ondulação dada e devolve a série (o tempo, a superfície da linha do meio, o volume, a espuma do fim). */
    const run = async (
        height: number,
        period: number,
        seconds: number,
    ): Promise<{
        t: number[];
        eta: Float64Array[];
        volumes: number[];
        foam: Float32Array;
        last: Float32Array;
    }> => {
        const water = shallowWater(
            {
                resolution: [NX, NZ],
                cell: CELL,
                step: STEP,
                stepsPerFrame: 2,
                swell: { height, period },
            },
            rules,
        );
        const app = await scene(water);
        const [t, eta, volumes]: [number[], Float64Array[], number[]] = [[], [], []];
        let last = await stateOf(app, water);
        const frames = Math.round(seconds * 60);
        for (let k = 0; k < frames; k++) {
            app.step(1 / 60);
            // A série a 30 Hz.
            if (k % 2 === 1) {
                await nextGpuFrame(app);
                last = await stateOf(app, water);
                t.push(water.stepped * STEP);
                eta.push(profile(last));
                volumes.push(volume(last));
            }
        }
        const rawFoam = await readBuffer(
            app,
            app.resources.bufferOf(water, 'foam')!,
            'shallow_foam',
        );
        const foam = new Float32Array(rawFoam.buffer, rawFoam.byteOffset, 4 * NX * NZ).slice();
        app.dispose();
        return { t, eta, volumes, foam, last };
    };
    /** A altura da onda (da crista ao cavado) na coluna `i` entre os tempos `from` e `to`, e o nível médio. */
    const heightAt = (
        series: { t: number[]; eta: Float64Array[] },
        i: number,
        from: number,
        to: number,
    ): { height: number; mean: number } => {
        let [low, high, sum, count] = [Infinity, -Infinity, 0, 0];
        series.t.forEach((time, k) => {
            if (time < from || time > to) return;
            // No seco a superfície é o chão.
            const raw = series.eta[k]![i]!;
            const v = Number.isNaN(raw) ? bedAt(along(i)) : raw;
            low = Math.min(low, v);
            high = Math.max(high, v);
            sum += v;
            count++;
        });
        return { height: high - low, mean: sum / Math.max(1, count) };
    };

    // A onda baixa: a lei de Green.
    {
        const [H, T] = [0.04, 6];
        const series = await run(H, T, 27);
        // A chegada da frente: o fundo plano a √(g h), a rampa a √(g · declive · distância à linha da água).
        const shore = FLAT + DEEP / SLOPE;
        const toShore = (d: number): number => 2 * Math.sqrt((shore - d) / (GRAVITY * SLOPE));
        const arrival = (d: number): number =>
            d <= FLAT
                ? d / Math.sqrt(GRAVITY * DEEP)
                : FLAT / Math.sqrt(GRAVITY * DEEP) + toShore(FLAT) - toShore(d);
        const gauges = [10, 40, 50].map((d) => {
            const from = arrival(d) + T;
            return { d, depth: -bedAt(d), ...heightAt(series, column(d), from, from + T) };
        });
        const ratios = gauges.map((g) => g.height / gauges[0]!.height);
        const green = gauges.map((g) => (gauges[0]!.depth / g.depth) ** 0.25);
        log(
            `  a onda de ${H} m e ${T} s: a altura ${gauges.map((g) => `${(100 * g.height).toFixed(2)} cm a ${g.depth.toFixed(2)} m de fundo`).join(', ')}; o crescimento ${ratios
                .slice(1)
                .map((r) => r.toFixed(3))
                .join(' e ')} (a lei de Green: ${green
                .slice(1)
                .map((r) => r.toFixed(3))
                .join(' e ')})`,
        );
        check(
            Math.abs(gauges[0]!.height - H) / H < 0.05,
            `costa: a borda gera a onda pedida (${(100 * gauges[0]!.height).toFixed(2)} cm de ${100 * H})`,
        );
        for (const k of [1, 2])
            check(
                Math.abs(ratios[k]! - green[k]!) / green[k]! < 0.06,
                `costa: a onda empina pela lei de Green a ${gauges[k]!.depth.toFixed(2)} m (${ratios[k]!.toFixed(3)} de ${green[k]!.toFixed(3)})`,
            );
    }

    // A onda alta: a quebra, o espraiamento, a espuma.
    {
        const [H, T, SECONDS] = [0.8, 6, 66];
        const series = await run(H, T, SECONDS);
        const [from, to] = [SECONDS - 4 * T, SECONDS];
        // A altura e a profundidade média ao longo do canal, nos quatro últimos períodos.
        const stations = Array.from({ length: NX }, (_, i) => {
            const m = heightAt(series, i, from, to);
            return { d: along(i), height: m.height, depth: m.mean - bedAt(along(i)) };
        });
        let peak = stations[8]!;
        for (const s of stations.slice(8)) if (s.depth > 0.2 && s.height > peak.height) peak = s;
        const at = (d: number): (typeof stations)[number] => stations[column(d)]!;
        const inner = stations.filter((s) => s.d > peak.d + 4 && s.depth > 0.25 && s.depth < 0.9);
        const gamma = inner.reduce((a, s) => a + s.height / s.depth, 0) / Math.max(1, inner.length);
        // A linha da água: a última coluna com mais de 1 cm, a cada amostra.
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
        const foamAt = (d: number): number => series.foam[4 * (row * NX + column(d))]!;
        let foamPeak = 0;
        for (let i = column(peak.d); i < NX; i++)
            foamPeak = Math.max(foamPeak, series.foam[4 * (row * NX + i)]!);
        log(
            `  a onda de ${H} m e ${T} s: a altura ${[5, 15, 25, 35, 45, 55].map((d) => `${at(d).height.toFixed(2)} m a ${at(d).depth.toFixed(2)} m de fundo`).join(', ')}`,
        );
        log(
            `  a quebra a ${peak.d.toFixed(1)} m da borda: a altura ${peak.height.toFixed(2)} m com ${peak.depth.toFixed(2)} m de fundo (H/h = ${(peak.height / peak.depth).toFixed(2)}); na arrebentação H/h médio ${gamma.toFixed(2)}`,
        );
        log(
            `  a linha da água vai de ${(down - still).toFixed(2)} a ${(up - still).toFixed(2)} m da de repouso (sobe ${(SLOPE * (up - still)).toFixed(2)} m); o volume médio ${early.toFixed(2)} e ${late.toFixed(2)} m³; a espuma ${foamAt(5).toFixed(2)} a 5 m da borda, ${foamPeak.toFixed(2)} no máximo depois da quebra`,
        );
        check(
            peak.height > 1.05 * at(5).height || peak.d < 12,
            `costa: a onda empina antes de quebrar (${peak.height.toFixed(2)} m de ${at(5).height.toFixed(2)})`,
        );
        check(
            peak.height / peak.depth > 0.4 && peak.height / peak.depth < 1.0,
            `costa: a onda quebra com a altura da ordem da profundidade (H/h = ${(peak.height / peak.depth).toFixed(2)}; 0,78 no critério de McCowan)`,
        );
        check(
            at(50).height < 0.6 * peak.height,
            `costa: a arrebentação gasta a onda (${at(50).height.toFixed(2)} m a ${at(50).depth.toFixed(2)} m de fundo)`,
        );
        check(
            up - still > 1 && up - down > 2,
            `costa: a lâmina sobe e recua na praia (${(up - down).toFixed(2)} m de vaivém)`,
        );
        check(
            Math.abs(late - early) / early < 0.01,
            `costa: o volume médio não deriva (${((100 * (late - early)) / early).toFixed(3)} %)`,
        );
        check(
            foamPeak > 0.6,
            `costa: a arrebentação fica branca de espuma (${foamPeak.toFixed(2)})`,
        );
        check(foamAt(5) < 0.05, `costa: o largo fica sem espuma (${foamAt(5).toFixed(2)})`);
    }
}

const CASES: Record<string, () => Promise<void>> = {
    costa: caseCoast,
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
