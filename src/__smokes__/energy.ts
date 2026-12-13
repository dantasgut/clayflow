// Spec 037 — Smoke da série temporal da energia dos corpos rígidos (o canal temporal da C2 aplicado à física; FR-020,
// FR-021).
//
// Com um `EnergyMeter` na cena, o `EnergyFlow` grava a cada passo de física, no canal `BodyEnergy` (8 fatias, no slot do
// corpo), a energia cinética e potencial de cada corpo, a potência dissipada no passo e a energia dissipada na janela.
//   - exact: 48 esferas e caixas soltas no ar (sem contato), com velocidade, rotação e orientação aleatórias, sob a
//     gravidade padrão: a cinética e a potencial da GPU contra a referência f64 (`physics/reference/energy.ts`) no
//     estado lido da GPU no mesmo quadro;
//   - damping: uma esfera livre sem gravidade, com velocidade e rotação: o solver multiplica as duas por e^(−k·dt) a
//     cada passo (`rb_predict.wgsl`, k = 0,1 por segundo: o padrão do corpo), então a potência e a janela, que a GPU
//     tira das fatias anteriores do canal, valem E·(e^(2·k·dt) − 1)/dt e E·(e^(14·k·dt) − 1) — a solução da lei; antes de a série
//     ter as fatias, zero; quadros sem passo de física não giram o anel.
//
// Limiares (FR-021, do arredondamento f32): u = 2⁻²⁴. A energia de um corpo tem ≤ 40 arredondamentos de até u sobre as
// parcelas (|cinética| + |potencial|), mais as divisões do inverso da massa e da inércia (2,5 ulp no WGSL): 48u. A
// potência e a janela são diferenças de duas energias (cada uma com 48u) e da razão de velocidades acumulada em f32 (2u
// por passo, ao quadrado: 4u por passo), divididas pela própria diferença: (96u + 4u·passos)·(1 + r)/r, r a razão
// esperada menos 1.
//
//   - dormir (spec 045, T047, T048): o cubo mole pousado dorme depois do tempo de sono; `wake()` o acorda e ele volta a
//     dormir; a gravidade que muda o acorda; `sleep()` o adormece já e ele fica onde está.
//   - pendulo (spec 045, T051): o pêndulo de 10 s sem dissipação além do limiar e com o período exato.
//   - cinematico (spec 045, T049): a plataforma movida por `moveTo` chega ao alvo e leva a caixa pousada nela.
// Para rodar: `npm run smoke -- energy`. Resultado: `ENERGY SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    createScene,
    EnergyMeter,
    GravityField,
    LCPSchema,
    PlaneCollider,
    RigidBody,
    SoftBody,
    FluidBody,
    JointConstraint,
} from 'clayflow/web';
import type { StagingBufferSpec } from 'clayflow/web';
import {
    bodyEnergy,
    dampedEnergyRatio,
    pendulumPeriod,
    type RigidBodyState,
} from '../elements/physics/reference/energy';
import { mulberry32 } from './support/random';
import { BodyEnergySchema } from '../elements/physics/energy/schemas';
import { PBFSchema, XPBDSoftSchema } from '../elements/physics/bodies/schemas';
import { readPool as readPoolBytes } from './support/extensionScenes';

const U = 2 ** -24;
const ENERGY_TOL = 48 * U;
/** O amortecimento padrão do corpo rígido (linear e angular, 0,1 por segundo) e o passo de física. */
const DAMPING = 0.1;
const DT = 1 / 60;
/** Subpassos do solver de corpos por passo (o padrão do `LCPFlow`): o amortecimento é aplicado em cada um. */
const SUBSTEPS = 8;
/** f32 por corpo no pool do LCP (pelo schema: a spec 044 acrescentou o bloco). */
const BODY_F32 = LCPSchema.stride / 4;
/** A fatia da série de um corpo, em f32, e os campos dela (os comuns a todo corpo; spec 045, T045). */
const ENERGY_F32 = BodyEnergySchema.stride / 4;
const E_POWER = BodyEnergySchema.offsetOf('power') / 4;
const E_WINDOW = BodyEnergySchema.offsetOf('window') / 4;

const failures: string[] = [];

function log(msg: string): void {
    console.log(`[energy] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

/**
 * A variação da energia do pêndulo em 10 s, em fração da energia do balanço: 1 %. Medido: oscila até 0,66 % ao longo
 * do balanço (a correção de posição da junta a cada substep), sem perda — −0,10 % no fim dos 10 s.
 */
const PENDULUM_ENERGY_TOL = 0.01;
/** O erro do período do pêndulo contra o exato: 0,1 % (medido 0,008 %). */
const PENDULUM_PERIOD_TOL = 0.001;

async function open(): Promise<Application> {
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
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.message}`));
    return app;
}

/**
 * O pool dos corpos e a fatia mais recente gravada da série da energia (a de agora, se gravada no quadro; senão a
 * anterior: o anel gira no começo do quadro seguinte à gravação), copiados no mesmo envio.
 */
async function readBoth(app: Application): Promise<{ bodies: Float32Array; energy: Float32Array }> {
    const pool = app.resources.poolBufferSpec('LCPSchema')!;
    const channel = app.resources.channelOfPool('BodyEnergy');
    const slice = channel?.buffer(channel.stamp(0) !== undefined ? 0 : 1);
    if (slice === undefined) throw new Error('a série BodyEnergy não foi alocada');
    const staging = (bytes: number, name: string): StagingBufferSpec =>
        app.core.create<StagingBufferSpec>({
            kind: 'buffer',
            subkind: 'staging',
            discriminator: `energy_${name}_${bytes}_${app.time.frame}`,
            byteSize: bytes,
        });
    const a = staging(pool.byteSize, 'bodies');
    const b = staging(slice.byteSize, 'energy');
    app.core.record('energy-readback', (frame) => {
        frame.copy(pool, a, pool.byteSize);
        frame.copy(slice, b, slice.byteSize);
    });
    app.core.submit();
    const [bodies, energy] = await Promise.all([app.core.readback(a), app.core.readback(b)]);
    app.core.destroy(a);
    app.core.destroy(b);
    return { bodies: new Float32Array(bodies), energy: new Float32Array(energy) };
}

const stateAt = (pool: Float32Array, slot: number): RigidBodyState => {
    const o = slot * BODY_F32;
    const v = (k: number): [number, number, number] => [
        pool[o + k]!,
        pool[o + k + 1]!,
        pool[o + k + 2]!,
    ];
    return {
        invMass: pool[o + 3]!,
        position: v(0),
        velocity: v(4),
        omega: v(8),
        rotation: [pool[o + 12]!, pool[o + 13]!, pool[o + 14]!, pool[o + 15]!],
        inertiaInv: v(16),
    };
};

async function caseExact(): Promise<void> {
    const app = await open();
    app.world.insert(new EnergyMeter());
    const rand = mulberry32(37);
    const r = (lo: number, hi: number): number => lo + (hi - lo) * rand();
    const bodies: RigidBody[] = [];
    for (let k = 0; k < 48; k++) {
        const axis = [r(-1, 1), r(-1, 1), r(-1, 1)];
        const n = Math.hypot(axis[0]!, axis[1]!, axis[2]!);
        const half = r(0, Math.PI);
        const s = Math.sin(half) / n;
        const shape =
            k % 2 === 0
                ? ({ shape: 'sphere', radius: r(0.1, 0.4) } as const)
                : ({ shape: 'box', halfExtents: [r(0.1, 0.4), r(0.1, 0.4), r(0.1, 0.4)] } as const);
        const body = new RigidBody({
            ...shape,
            mass: r(0.5, 8),
            // Espaçados numa grade alta: nenhum contato nos quadros medidos.
            position: [(k % 8) * 3 - 10.5, 40 + Math.floor(k / 8) * 3, r(-1, 1)],
            rotation: [axis[0]! * s, axis[1]! * s, axis[2]! * s, Math.cos(half)],
        });
        const data = body.data as { vel: number[]; omega: number[] };
        data.vel = [r(-3, 3), r(-3, 3), r(-3, 3), 0];
        data.omega = [r(-4, 4), r(-4, 4), r(-4, 4), 0];
        app.world.insert(body);
        bodies.push(body);
    }
    await app.whenReady();
    app.step(DT, 10);
    const { bodies: pool, energy } = await readBoth(app);
    const count = app.resources.poolCount('LCPSchema');
    let worst = 0;
    let worstAt = -1;
    let measured = 0;
    for (let slot = 0; slot < count; slot++) {
        const state = stateAt(pool, slot);
        if (!(state.invMass > 0)) continue;
        const ref = bodyEnergy(state, [0, -9.81, 0]);
        const gpu = energy.subarray(slot * ENERGY_F32, slot * ENERGY_F32 + 2);
        const scale = Math.abs(ref.kinetic) + Math.abs(ref.potential);
        const err =
            Math.max(Math.abs(gpu[0]! - ref.kinetic), Math.abs(gpu[1]! - ref.potential)) / scale;
        if (err > worst) {
            worst = err;
            worstAt = slot;
        }
        measured++;
    }
    log(
        `exact: ${measured} corpos — pior erro relativo da energia contra a f64 ${worst.toExponential(2)} (corpo ${worstAt}; limite ${ENERGY_TOL.toExponential(2)} = 48u)`,
    );
    check(measured === bodies.length, `exact: ${measured} de ${bodies.length} corpos medidos`);
    check(worst <= ENERGY_TOL, `exact: erro da energia ${worst} acima de 48u`);
    app.dispose();
}

async function caseDamping(): Promise<void> {
    const app = await open();
    app.world.insert(new EnergyMeter());
    app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
    const ball = new RigidBody({ shape: 'sphere', radius: 0.5, mass: 2, position: [0, 0, 0] });
    const data = ball.data as { vel: number[]; omega: number[] };
    data.vel = [1.5, 0, -0.5, 0];
    data.omega = [0, 3, 1, 0];
    app.world.insert(ball);
    const channel = (): number => app.resources.channelOfPool('BodyEnergy')?.frames ?? -1;

    // Primeiro passo: a série ainda não tem a anterior — potência e janela em zero.
    await app.whenReady();
    app.step(DT);
    const first = (await readBoth(app)).energy;
    log(`damping: passo 1 — potência ${first[E_POWER]}, janela ${first[E_WINDOW]}`);
    check(
        first[E_POWER] === 0 && first[E_WINDOW] === 0,
        'damping: potência ou janela antes de a série ter as fatias',
    );

    app.step(DT, 19);
    const { energy } = await readBoth(app);
    const e = energy[0]! + energy[1]!;
    const f = Math.exp(-DAMPING * DT);
    const r1 = dampedEnergyRatio(DAMPING, DT, 1) - 1;
    const r7 = dampedEnergyRatio(DAMPING, DT, 7) - 1;
    const m1 = (energy[E_POWER]! * DT) / e;
    const m7 = energy[E_WINDOW]! / e;
    // O arredondamento: a conta da energia (96 u) mais, por passo, a multiplicação da velocidade em cada subpasso
    // (2 u cada na energia, que vai com o quadrado).
    const tol1 = ((96 + 2 * SUBSTEPS) * U * (1 + r1)) / r1;
    const tol7 = ((96 + 2 * SUBSTEPS * 7) * U * (1 + r7)) / r7;
    const e1 = Math.abs(m1 - r1) / r1;
    const e7 = Math.abs(m7 - r7) / r7;
    log(
        `damping: passo 20, E ${e.toFixed(6)} J — potência·dt/E ${m1.toExponential(5)} (analítico ${r1.toExponential(5)}, erro ${e1.toExponential(2)}, limite ${tol1.toExponential(2)}); janela/E ${m7.toExponential(5)} (analítico ${r7.toExponential(5)}, erro ${e7.toExponential(2)}, limite ${tol7.toExponential(2)}); fator ${f}`,
    );
    check(e1 <= tol1, `damping: potência com erro relativo ${e1} (limite ${tol1})`);
    check(e7 <= tol7, `damping: janela com erro relativo ${e7} (limite ${tol7})`);

    // Quadros sem passo de física: o primeiro gira a gravação do passo 20; daí em diante o anel para e a fatia mais
    // recente continua a mesma.
    app.step(0);
    const frames = channel();
    app.step(0, 3);
    const still = (await readBoth(app)).energy;
    log(`damping: 3 quadros sem passo — série ${frames} → ${channel()} passos gravados`);
    check(channel() === frames, 'damping: o anel girou sem passo de física');
    check(
        still[0] === energy[0] && still[E_POWER] === energy[E_POWER],
        'damping: a fatia mais recente mudou sem passo de física',
    );
    app.dispose();
}

/**
 * dormir (spec 045, T047, T048): um cubo mole (XPBD, 8 nós com todas as arestas) solto sobre um plano. Pousado, dorme
 * depois do tempo de sono (a fatia do canal `BodySleep`); `wake()` o acorda no quadro seguinte (e ele volta a dormir
 * depois do tempo de sono); `sleep()` o adormece já, mesmo caindo — e ele fica parado no ar. O tempo de GPU do solver
 * com o corpo acordado e dormindo vai para o registro (a porta é por partícula).
 */
async function caseSleep(): Promise<void> {
    const app = await open();
    const gravity = new GravityField({ acceleration: [0, -9.81, 0, 0] });
    app.world.insert(gravity);
    app.world.insert(new PlaneCollider());
    const corners: number[] = [];
    for (const x of [-0.1, 0.1])
        for (const y of [0.06, 0.26]) for (const z of [-0.1, 0.1]) corners.push(x, y, z);
    const a: number[] = [];
    const b: number[] = [];
    for (let i = 0; i < 8; i++)
        for (let j = i + 1; j < 8; j++) {
            a.push(i);
            b.push(j);
        }
    const cube = new SoftBody({ algorithm: 'XPBD', position: corners, mass: 0.1, edges: { a, b } });
    app.world.insert(cube);
    await app.whenReady();
    const state = async (): Promise<{ asleep: number; rest: number }> => {
        const r = (await app.resources.read(cube, 'sleep')) as Record<string, number>;
        return { asleep: r.asleep ?? -1, rest: r.rest_time ?? -1 };
    };
    app.step(DT, 120);
    const rested = await state();
    log(
        `dormir: 2 s depois de soltar, ${rested.asleep ? 'dorme' : 'acordado'} (parado há ${rested.rest.toFixed(2)} s)`,
    );
    check(rested.asleep === 1, 'dormir: o cubo pousado não dormiu');
    cube.wake();
    app.step(DT, 2);
    const woke = await state();
    log(`dormir: wake() — ${woke.asleep ? 'dorme' : 'acordado'}`);
    check(woke.asleep === 0, 'dormir: wake() não acordou');
    app.step(DT, 60);
    const again = await state();
    check(again.asleep === 1, 'dormir: acordado e parado, não voltou a dormir');
    // A força que muda acorda (T048).
    gravity.data.acceleration = [0, -9.8, 0, 0];
    app.step(DT, 2);
    const forced = await state();
    log(`dormir: a gravidade mudou — ${forced.asleep ? 'dorme' : 'acordado'}`);
    check(forced.asleep === 0, 'dormir: a força nova não acordou');
    // Um segundo cubo caindo, adormecido no ar: fica onde está.
    const high = corners.map((v, k) => (k % 3 === 1 ? v + 2 : v));
    const falling = new SoftBody({ algorithm: 'XPBD', position: high, mass: 0.1, edges: { a, b } });
    app.world.insert(falling);
    app.step(DT, 10);
    const lowestOf = async (first: number): Promise<number> => {
        const f = new Float32Array((await readPoolBytes(app, 'XPBDSoftSchema')).buffer);
        let low = Infinity;
        for (let k = first; k < first + 8; k++)
            low = Math.min(low, f[k * (XPBDSoftSchema.stride / 4) + 1]!);
        return low;
    };
    const first =
        app.resources.poolSlotOf('XPBDSoftSchema', app.world.entityIdOfResource(falling)!) ?? 8;
    falling.sleep();
    app.step(DT, 2);
    const before = await lowestOf(first);
    app.step(DT, 30);
    const after = await lowestOf(first);
    const slept = (await app.resources.read(falling, 'sleep')) as Record<string, number>;
    log(
        `dormir: sleep() no cubo caindo — ${slept.asleep ? 'dorme' : 'acordado'}; o nó mais baixo de ${(before * 100).toFixed(2)} a ${(after * 100).toFixed(2)} cm em 0,5 s`,
    );
    check(
        slept.asleep === 1 && before > 1 && Math.abs(after - before) < 1e-4,
        'dormir: sleep() não parou o corpo',
    );
    app.dispose();
}

/**
 * cinematico (spec 045, T049): uma plataforma cinemática (caixa de 2 × 0,2 × 2 m) movida por `moveTo` 1 m em x em 1 s,
 * acelerando a 2 m/s² (abaixo do que o atrito segura), com uma caixa de 20 cm pousada nela: a plataforma chega ao alvo (a pose lida da GPU) e a caixa vai junto
 * pelo atrito, sem cair.
 */
async function caseKinematic(): Promise<void> {
    const app = await open();
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    const platform = new RigidBody({
        shape: 'box',
        halfExtents: [1, 0.1, 1],
        mass: 1,
        motion: 'kinematic',
        position: [0, 0, 0],
    });
    const crate = new RigidBody({
        shape: 'box',
        halfExtents: [0.1, 0.1, 0.1],
        mass: 1,
        position: [0, 0.2, 0],
    });
    app.world.insert(platform);
    app.world.insert(crate);
    await app.whenReady();
    app.step(DT, 5);
    const read = async (b: RigidBody): Promise<number[]> =>
        ((await app.resources.read(b, 'body')) as { pos: number[] }).pos;
    const crate0 = await read(crate);
    for (let k = 1; k <= 60; k++) {
        platform.moveTo([(k / 60) ** 2, 0, 0]);
        app.step(DT);
    }
    const p = await read(platform);
    const c = await read(crate);
    log(
        `cinematico: a plataforma em x = ${p[0]!.toFixed(4)} (alvo 1), y = ${p[1]!.toFixed(4)}; a caixa andou ${(c[0]! - crate0[0]!).toFixed(3)} m, a ${c[1]!.toFixed(3)} m de altura (${crate0[1]!.toFixed(3)} antes)`,
    );
    check(
        Math.abs(p[0]! - 1) < 1e-3 && Math.abs(p[1]!) < 1e-4,
        'cinematico: a plataforma não chegou ao alvo',
    );
    check(
        Math.abs(c[0]! - crate0[0]! - 1) < 0.05,
        'cinematico: a caixa não foi levada pela plataforma',
    );
    check(Math.abs(c[1]! - crate0[1]!) < 0.01, 'cinematico: a caixa caiu ou afundou');
    app.dispose();
    await caseKinematicParticles();
}

/**
 * cinematico, as partículas (spec 045, T049): um cubo mole XPBD cinemático levado por `moveTo` 1 m em x e girado 90° em
 * y em 30 quadros chega à pose exata (cada partícula na posição dela no corpo, girada e levada); um fluido PBF estático,
 * sob a gravidade, não sai do lugar.
 */
async function caseKinematicParticles(): Promise<void> {
    const app = await open();
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    const corners: number[] = [];
    for (const x of [-0.1, 0.1])
        for (const y of [0.9, 1.1]) for (const z of [-0.1, 0.1]) corners.push(x, y, z);
    const a: number[] = [];
    const b: number[] = [];
    for (let i = 0; i < 8; i++)
        for (let j = i + 1; j < 8; j++) {
            a.push(i);
            b.push(j);
        }
    const cube = new SoftBody({
        algorithm: 'XPBD',
        position: corners,
        edges: { a, b },
        motion: 'kinematic',
    });
    const still: number[] = [];
    for (const x of [3, 3.05])
        for (const y of [2, 2.05]) for (const z of [0, 0.05]) still.push(x, y, z);
    app.world.insert(cube);
    app.world.insert(new FluidBody({ algorithm: 'PBF', position: still, motion: 'static' }));
    await app.whenReady();
    for (let k = 1; k <= 30; k++) {
        const t = k / 30;
        const h = (t * Math.PI) / 4;
        cube.moveTo([t, 1, 0], [0, Math.sin(h), 0, Math.cos(h)]);
        app.step(DT);
    }
    app.step(DT, 30);
    const positions = async (pool: string, n: number): Promise<number[][]> => {
        const stride = app.resources.poolInfo(pool)!.stride / 4;
        const all = new Float32Array((await readPoolBytes(app, pool)).buffer);
        return Array.from({ length: n }, (_, i) =>
            Array.from(all.subarray(i * stride, i * stride + 3)),
        );
    };
    const got = await positions(XPBDSoftSchema.name, 8);
    let worst = 0;
    for (let i = 0; i < 8; i++) {
        // A posição no corpo (em volta do centro (0, 1, 0)) girada 90° em y — (x, y, z) → (z, y, −x) — e levada a x = 1.
        const lx = corners[3 * i]!;
        const ly = corners[3 * i + 1]! - 1;
        const lz = corners[3 * i + 2]!;
        const want = [1 + lz, 1 + ly, -lx];
        worst = Math.max(worst, Math.hypot(...want.map((w, j) => w - got[i]![j]!)));
    }
    const fluid = await positions(PBFSchema.name, 8);
    let moved = 0;
    for (let i = 0; i < 8; i++)
        moved = Math.max(
            moved,
            Math.hypot(...[0, 1, 2].map((j) => fluid[i]![j]! - Math.fround(still[3 * i + j]!))),
        );
    log(
        `cinematico: o cubo mole a ${(worst * 1000).toFixed(3)} mm da pose pedida; o fluido estático andou ${(moved * 1000).toFixed(3)} mm`,
    );
    check(worst < 1e-4, 'cinematico: o cubo mole não chegou à pose pedida');
    check(moved === 0, 'cinematico: o fluido estático saiu do lugar');
    app.dispose();
}

/**
 * pendulo (spec 045, T051): uma esfera de 1 kg presa por junta esférica a 1 m de um ponto fixo, solta de 30°, sem
 * amortecimento, por 10 s. A energia da série (cinética + potencial) não cai nem sobe além do limiar, e o período bate
 * com o exato do pêndulo físico (`pendulumPeriod`, a integral elíptica; I = m·L² + 2/5·m·r²: o ponto da junta é preso
 * à esfera, que gira com o balanço).
 */
async function casePendulum(): Promise<void> {
    const app = await open();
    const g = 9.81;
    app.world.insert(new GravityField({ acceleration: [0, -g, 0, 0] }));
    app.world.insert(new EnergyMeter());
    const L = 1;
    const r = 0.05;
    const m = 1;
    const theta0 = Math.PI / 6;
    const top: [number, number, number] = [0, 3, 0];
    const fixed = new RigidBody({ shape: 'sphere', radius: 0.02, motion: 'static', position: top });
    const bob = new RigidBody({
        shape: 'sphere',
        radius: r,
        mass: m,
        position: [L * Math.sin(theta0), top[1] - L * Math.cos(theta0), 0],
        linearDamping: 0,
        angularDamping: 0,
    });
    app.world.insert(fixed);
    app.world.insert(bob);
    app.world.insert(new JointConstraint({ a: fixed, b: bob, kind: 'ball', anchor: top }));
    await app.whenReady();
    const swing = m * g * L * (1 - Math.cos(theta0));
    const energyOf = async (): Promise<number> => {
        const e = (await app.resources.read(bob, 'energy')) as {
            kinetic: number;
            potential: number;
        };
        return e.kinetic + e.potential;
    };
    app.step(DT);
    const e0 = await energyOf();
    let worst = 0;
    const crossings: number[] = [];
    let prevX = L * Math.sin(theta0);
    for (let k = 1; k <= 600; k++) {
        app.step(DT);
        const x = ((await app.resources.read(bob, 'body')) as { pos: number[] }).pos[0]!;
        // A passagem pelo meio indo para −x: o tempo por interpolação no quadro.
        if (prevX > 0 && x <= 0) crossings.push((k - 1 + prevX / (prevX - x)) * DT);
        prevX = x;
        if (k % 30 === 0) worst = Math.max(worst, Math.abs((await energyOf()) - e0));
    }
    const end = (await energyOf()) - e0;
    const period =
        crossings.length < 2
            ? NaN
            : (crossings[crossings.length - 1]! - crossings[0]!) / (crossings.length - 1);
    const expected = pendulumPeriod(m * L * L + 0.4 * m * r * r, m, L, g, theta0);
    log(
        `pendulo: 10 s — a energia variou no máximo ${((worst / swing) * 100).toFixed(3)} % da energia do balanço (${swing.toFixed(4)} J), ${((end / swing) * 100).toFixed(3)} % no fim; período ${period.toFixed(4)} s (exato ${expected.toFixed(4)} s, ${((period / expected - 1) * 100).toFixed(3)} %)`,
    );
    check(worst / swing < PENDULUM_ENERGY_TOL, 'pendulo: a energia variou além do limiar');
    check(
        Math.abs(period / expected - 1) < PENDULUM_PERIOD_TOL,
        'pendulo: o período fora do exato',
    );
    app.dispose();
}

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    const cases: Record<string, () => Promise<void>> = {
        exact: caseExact,
        damping: caseDamping,
        dormir: caseSleep,
        cinematico: caseKinematic,
        pendulo: casePendulum,
    };
    for (const [name, run] of Object.entries(cases)) {
        if (only !== null && only !== name) continue;
        await run();
    }
    if (failures.length > 0) {
        log(`FAIL: ${failures.join(' | ')}`);
        return;
    }
    log('ENERGY SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
