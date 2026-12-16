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
//   - dormir-rigido (spec 045, T047): o mesmo com uma caixa rígida — o estado dela no mesmo canal de sono.
//   - dormir-fluidos (C29): uma poça de cada solver de fluido (SPH, PBF, MPM) dorme (o tempo de cada uma) e acorda pela
//     força e pela edição do domínio das partículas.
//   - dormir-tipos (spec 045, T053): um corpo de cada tipo que dorme (XPBD, FEM, MPM, rígido) dorme e acorda pela força
//     e pela edição do material.
//   - acordar-por-contato (spec 045, T096): o corpo de cada tipo, dormindo, acorda quando uma bola rígida cai nele.
//   - dormir-custo (spec 045, T053): muitos corpos de cada tipo — o tempo de GPU do solver dormindo contra acordado.
//   - pendulo (spec 045, T051): o pêndulo de 10 s sem dissipação além do limiar e com o período exato.
//   - cinematico (spec 045, T049): a plataforma movida por `moveTo` chega ao alvo e leva a caixa pousada nela.
//   - pilha (spec 045, T052; SC-003): 10 caixas empilhadas por 60 s — a energia da série não sobe além de 0,1 % e a de
//     baixo não entra no chão além da folga.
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
    MechanicalMaterial,
    ParticlePhysics,
} from 'clayflow/web';
import type { GpuFrameTimedPayload, StagingBufferSpec } from 'clayflow/web';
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

async function open(profiling = false): Promise<Application> {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        // A cena dos quatro solvers intercalados passa dos 128 passes por quadro do padrão do medidor.
        ...(profiling ? { profiling: 'passes' as const, profilingCapacity: 2048 } : {}),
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
/**
 * O sono do corpo rígido na mesma marca (spec 045, T047): a caixa pousada dorme depois do tempo de sono e o estado dela
 * aparece no canal `BodySleep` como o dos corpos de partículas; `wake()` a acorda e ela volta a dormir; a gravidade que
 * muda a acorda; `sleep()` adormece a caixa que cai e ela fica onde está.
 */
async function caseSleepRigid(): Promise<void> {
    const app = await open();
    const gravity = new GravityField({ acceleration: [0, -9.81, 0, 0] });
    app.world.insert(gravity);
    app.world.insert(
        new RigidBody({
            shape: 'box',
            motion: 'static',
            halfExtents: [5, 0.5, 5],
            position: [0, -0.5, 0],
        }),
    );
    const box = new RigidBody({
        shape: 'box',
        halfExtents: [0.2, 0.2, 0.2],
        mass: 1,
        position: [0, 0.25, 0],
    });
    app.world.insert(box);
    await app.whenReady();
    const state = async (body: RigidBody): Promise<{ asleep: number; rest: number }> => {
        const r = (await app.resources.read(body, 'sleep')) as Record<string, number>;
        return { asleep: r.asleep ?? -1, rest: r.rest_time ?? -1 };
    };
    app.step(DT, 120);
    const rested = await state(box);
    log(
        `dormir-rigido: 2 s depois de soltar, ${rested.asleep ? 'dorme' : 'acordada'} (parada há ${rested.rest.toFixed(2)} s)`,
    );
    check(rested.asleep === 1, 'dormir-rigido: a caixa pousada não dormiu');
    box.wake();
    app.step(DT, 2);
    const woke = await state(box);
    log(`dormir-rigido: wake() — ${woke.asleep ? 'dorme' : 'acordada'}`);
    check(woke.asleep === 0, 'dormir-rigido: wake() não acordou');
    app.step(DT, 60);
    check((await state(box)).asleep === 1, 'dormir-rigido: acordada e parada, não voltou a dormir');
    gravity.data.acceleration = [0, -9.8, 0, 0];
    app.step(DT, 2);
    const forced = await state(box);
    log(`dormir-rigido: a gravidade mudou — ${forced.asleep ? 'dorme' : 'acordada'}`);
    check(forced.asleep === 0, 'dormir-rigido: a força nova não acordou');
    // Uma segunda caixa caindo, adormecida no ar: fica onde está.
    const falling = new RigidBody({
        shape: 'box',
        halfExtents: [0.2, 0.2, 0.2],
        mass: 1,
        position: [2, 3, 0],
    });
    app.world.insert(falling);
    app.step(DT, 10);
    const heightOf = async (): Promise<number> =>
        ((await app.resources.read(falling, 'body')) as { pos: number[] }).pos[1]!;
    falling.sleep();
    app.step(DT, 2);
    const before = await heightOf();
    app.step(DT, 30);
    const after = await heightOf();
    const slept = await state(falling);
    log(
        `dormir-rigido: sleep() na caixa caindo — ${slept.asleep ? 'dorme' : 'acordada'}; a altura de ${(before * 100).toFixed(2)} a ${(after * 100).toFixed(2)} cm em 0,5 s`,
    );
    check(
        slept.asleep === 1 && before > 1 && Math.abs(after - before) < 1e-4,
        'dormir-rigido: sleep() não parou a caixa',
    );
    app.dispose();
}

/** Os nós de um cubo de `cells`³ células de lado `h` com o canto em `origin`, em tetraedros (seis por célula). */
function cubeMesh(
    cells: number,
    h: number,
    origin: readonly [number, number, number],
): { position: number[]; tetrahedra: number[] } {
    const side = cells + 1;
    const position: number[] = [];
    for (let z = 0; z < side; z++)
        for (let y = 0; y < side; y++)
            for (let x = 0; x < side; x++)
                position.push(origin[0] + x * h, origin[1] + y * h, origin[2] + z * h);
    const id = (x: number, y: number, z: number): number => x + side * (y + side * z);
    const tetrahedra: number[] = [];
    for (let z = 0; z < cells; z++)
        for (let y = 0; y < cells; y++)
            for (let x = 0; x < cells; x++)
                for (const order of [
                    [0, 1, 2],
                    [0, 2, 1],
                    [1, 0, 2],
                    [1, 2, 0],
                    [2, 0, 1],
                    [2, 1, 0],
                ]) {
                    const p = [x, y, z];
                    tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    for (const axis of order) {
                        p[axis]!++;
                        tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    }
                }
    return { position, tetrahedra };
}

/**
 * Um corpo de cada tipo que dorme (spec 045, T053): o cubo mole (XPBD), o cubo elástico (FEM), o bloco do MPM e a caixa
 * rígida, com um material comum, pousados no chão. Cada um dorme depois do tempo de sono; o tempo de GPU de cada solver
 * com o corpo dormindo, contra o mesmo corpo acordado e parado (logo depois de `wake()`), é publicado e cai; a gravidade
 * que muda acorda todos; a edição do material acorda os de partículas (o rígido calcula as grandezas do material na
 * criação: a edição não chega a ele — C22 em `PENDENCIAS.md`).
 */
async function caseSleepTypes(): Promise<void> {
    const app = await open();
    const gravity = new GravityField({ acceleration: [0, -9.81, 0, 0] });
    app.world.insert(gravity);
    app.world.insert(new PlaneCollider());
    // Com quique (0,2): o cubo elástico rígido e leve pousado para e dorme — o quique se decide pelo centro de massa do
    // corpo (C23; antes, a vibração elástica dos nós o realimentava). O Poisson fica no padrão (0,3): o XPBD não o lê,
    // e declará-lo num material que o cubo do XPBD também usa é erro (spec 045, T058).
    const material = new MechanicalMaterial({ density: 400, youngModulus: 2e5, restitution: 0.2 });
    app.world.insert(material);
    // O do MPM sem o quique declarado: o MPM não o lê (spec 045, T058).
    const grid = new MechanicalMaterial({ density: 400, youngModulus: 2e5 });
    app.world.insert(grid);
    // O cubo mole: 6³ nós ligados aos vizinhos (arestas e diagonais das faces).
    const n = 6;
    const h = 0.04;
    const corners: number[] = [];
    for (let z = 0; z < n; z++)
        for (let y = 0; y < n; y++)
            for (let x = 0; x < n; x++) corners.push(-1.2 + x * h, 0.05 + y * h, z * h);
    const a: number[] = [];
    const b: number[] = [];
    const node = (x: number, y: number, z: number): number => x + n * (y + n * z);
    for (let z = 0; z < n; z++)
        for (let y = 0; y < n; y++)
            for (let x = 0; x < n; x++)
                for (const [dx, dy, dz] of [
                    [1, 0, 0],
                    [0, 1, 0],
                    [0, 0, 1],
                    [1, 1, 0],
                    [1, 0, 1],
                    [0, 1, 1],
                ] as const) {
                    if (x + dx >= n || y + dy >= n || z + dz >= n) continue;
                    a.push(node(x, y, z));
                    b.push(node(x + dx, y + dy, z + dz));
                }
    const xpbd = new SoftBody({
        algorithm: 'XPBD',
        position: corners,
        mass: 0.01,
        edges: { a, b, compliance: 1e-5 },
        material,
    });
    const fem = new SoftBody({ algorithm: 'FEM', ...cubeMesh(5, 0.05, [-0.4, 0.05, 0]), material });
    const mpmPositions: number[] = [];
    for (let z = 0; z < 16; z++)
        for (let y = 0; y < 16; y++)
            for (let x = 0; x < 16; x++)
                mpmPositions.push(0.4 + x * 0.02, 0.05 + y * 0.02, z * 0.02);
    const mpm = new SoftBody({ algorithm: 'MPM', position: mpmPositions, material: grid });
    const rigid = new RigidBody({
        shape: 'box',
        halfExtents: [0.15, 0.15, 0.15],
        position: [1.3, 0.16, 0],
        material,
    });
    const bodies = { XPBDFlow: xpbd, FEMFlow: fem, MPMFlow: mpm, LCPFlow: rigid } as const;
    for (const body of Object.values(bodies)) app.world.insert(body);
    await app.whenReady({ timeoutMs: 180_000 });
    /** Quadros um a um, esperando a GPU (a medida por passe lê cada quadro; um lote de quadros a descarta). */
    const advance = async (frames: number): Promise<void> => {
        for (let k = 0; k < frames; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
    };
    const asleep = async (): Promise<Record<string, number>> => {
        const out: Record<string, number> = {};
        for (const [flow, body] of Object.entries(bodies))
            out[flow] = ((await app.resources.read(body, 'sleep')) as { asleep: number }).asleep;
        return out;
    };
    await advance(180);
    const rested = await asleep();
    log(
        `dormir-tipos: 3 s depois de soltar — ${Object.entries(rested)
            .map(([f, v]) => `${f} ${v ? 'dorme' : 'acordado'}`)
            .join(', ')}`,
    );
    for (const [flow, v] of Object.entries(rested))
        check(v === 1, `dormir-tipos: o corpo do ${flow} não dormiu`);
    // A gravidade que muda acorda todos (T048).
    gravity.data.acceleration = [0, -9.8, 0, 0];
    await advance(2);
    const forced = await asleep();
    log(
        `dormir-tipos: a gravidade mudou — ${Object.entries(forced)
            .map(([f, v]) => `${f} ${v ? 'dorme' : 'acordado'}`)
            .join(', ')}`,
    );
    for (const [flow, v] of Object.entries(forced))
        check(v === 0, `dormir-tipos: a força nova não acordou o corpo do ${flow}`);
    await advance(60);
    material.set({ linearDamping: 0.2 });
    grid.set({ youngModulus: 2.1e5 });
    await advance(2);
    const edited = await asleep();
    log(
        `dormir-tipos: o material editado — ${Object.entries(edited)
            .map(([f, v]) => `${f} ${v ? 'dorme' : 'acordado'}`)
            .join(', ')}`,
    );
    for (const flow of ['XPBDFlow', 'FEMFlow', 'MPMFlow'])
        check(
            edited[flow] === 0,
            `dormir-tipos: a edição do material não acordou o corpo do ${flow}`,
        );
    app.dispose();
}

/**
 * O fluido dorme (C29): uma poça de cada solver (SPH, PBF, MPM), cada uma numa bacia, solta a 5 cm do chão assenta e
 * dorme — o tempo de cada uma até dormir, no máximo 6 s —, e a gravidade que muda e a edição do domínio das partículas
 * as acordam.
 */
async function caseSleepFluids(): Promise<void> {
    const app = await open();
    const gravity = new GravityField({ acceleration: [0, -9.81, 0, 0] });
    app.world.insert(gravity);
    const physics = new ParticlePhysics({ domainMin: [-2, -0.5, -2], domainMax: [2, 2, 2] });
    app.world.insert(physics);
    app.world.insert(new PlaneCollider());
    // Cada poça numa bacia de 40 × 40 cm com paredes de 20 cm: sem tensão superficial, a poça num chão aberto se espalha
    // sem parar (a física: nada a segura).
    const basin = (x0: number): void => {
        const wall = (hx: number, hz: number, x: number, z: number): void => {
            app.world.insert(
                new RigidBody({
                    shape: 'box',
                    mass: 0,
                    halfExtents: [hx, 0.1, hz],
                    position: [x, 0.1, z],
                }),
            );
        };
        const cx = x0 + 0.125;
        wall(0.05, 0.3, cx - 0.25, 0);
        wall(0.05, 0.3, cx + 0.25, 0);
        wall(0.3, 0.05, cx, -0.25);
        wall(0.3, 0.05, cx, 0.25);
    };
    for (const x0 of [-1.5, -0.15, 1.2]) basin(x0);
    const puddle = (x0: number): number[] => {
        const out: number[] = [];
        for (let z = 0; z < 6; z++)
            for (let y = 0; y < 3; y++)
                for (let x = 0; x < 6; x++)
                    out.push(x0 + x * 0.05, 0.075 + y * 0.05, -0.15 + z * 0.05);
        return out;
    };
    const bodies = {
        SPH: new FluidBody({ algorithm: 'SPH', position: puddle(-1.5) }),
        PBF: new FluidBody({ algorithm: 'PBF', position: puddle(-0.15) }),
        MPM: new FluidBody({ algorithm: 'MPM', position: puddle(1.2) }),
    } as const;
    for (const body of Object.values(bodies)) app.world.insert(body);
    await app.whenReady({ timeoutMs: 180_000 });
    const asleep = async (): Promise<Record<string, number>> => {
        const out: Record<string, number> = {};
        for (const [name, body] of Object.entries(bodies))
            out[name] = ((await app.resources.read(body, 'sleep')) as { asleep: number }).asleep;
        return out;
    };
    const settled: Record<string, number> = {};
    for (let k = 1; k <= 360; k++) {
        app.step(DT);
        await new Promise((r) => setTimeout(r, 4));
        if (k % 15 !== 0) continue;
        const now = await asleep();
        for (const [name, v] of Object.entries(now))
            if (v === 1 && settled[name] === undefined) settled[name] = k / 60;
        if (Object.keys(settled).length === 3) break;
    }
    log(
        `dormir-fluidos: dormiram em ${Object.keys(bodies)
            .map(
                (n) =>
                    `${n} ${settled[n] === undefined ? 'nunca (6 s)' : `${settled[n]!.toFixed(2)} s`}`,
            )
            .join(', ')}`,
    );
    for (const name of Object.keys(bodies))
        check(settled[name] !== undefined, `dormir-fluidos: a poça do ${name} não dormiu em 6 s`);
    gravity.data.acceleration = [0, -9.8, 0, 0];
    await (async () => {
        for (let k = 0; k < 2; k++) app.step(DT);
        await new Promise((r) => setTimeout(r, 4));
    })();
    const forced = await asleep();
    for (const [name, v] of Object.entries(forced))
        check(v === 0, `dormir-fluidos: a força nova não acordou a poça do ${name}`);
    for (let k = 0; k < 240; k++) {
        app.step(DT);
        if (k % 30 === 29) await new Promise((r) => setTimeout(r, 4));
    }
    physics.data.viscosity = 0.002;
    for (let k = 0; k < 2; k++) app.step(DT);
    await new Promise((r) => setTimeout(r, 4));
    const edited = await asleep();
    log(
        `dormir-fluidos: a gravidade mudou — ${Object.entries(forced)
            .map(([n, v]) => `${n} ${v ? 'dorme' : 'acordada'}`)
            .join(', ')}; o domínio editado — ${Object.entries(edited)
            .map(([n, v]) => `${n} ${v ? 'dorme' : 'acordada'}`)
            .join(', ')}`,
    );
    for (const [name, v] of Object.entries(edited))
        check(v === 0, `dormir-fluidos: a edição do domínio não acordou a poça do ${name}`);
    app.dispose();
}

/**
 * Acordar por contato (spec 045, T096): um corpo de cada tipo que dorme (XPBD, FEM, MPM, rígido) — pousado e posto
 * para dormir — recebe uma bola rígida de 1 kg solta de 40 cm em cima dele: o contato acorda o corpo (o rígido pela
 * ilha; os de partículas pela velocidade que o sólido que se move passa à partícula tocada, ou pela grade no MPM).
 */
async function caseWakeByContact(): Promise<void> {
    const app = await open();
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    app.world.insert(new PlaneCollider());
    const material = new MechanicalMaterial({ density: 400, youngModulus: 2e5, restitution: 0.2 });
    app.world.insert(material);
    const grid = new MechanicalMaterial({ density: 400, youngModulus: 2e5 });
    app.world.insert(grid);
    const n = 6;
    const h = 0.04;
    const corners: number[] = [];
    for (let z = 0; z < n; z++)
        for (let y = 0; y < n; y++)
            for (let x = 0; x < n; x++) corners.push(-1.2 + x * h, 0.05 + y * h, z * h);
    const a: number[] = [];
    const b: number[] = [];
    const node = (x: number, y: number, z: number): number => x + n * (y + n * z);
    for (let z = 0; z < n; z++)
        for (let y = 0; y < n; y++)
            for (let x = 0; x < n; x++)
                for (const [dx, dy, dz] of [
                    [1, 0, 0],
                    [0, 1, 0],
                    [0, 0, 1],
                    [1, 1, 0],
                    [1, 0, 1],
                    [0, 1, 1],
                ] as const) {
                    if (x + dx >= n || y + dy >= n || z + dz >= n) continue;
                    a.push(node(x, y, z));
                    b.push(node(x + dx, y + dy, z + dz));
                }
    const xpbd = new SoftBody({
        algorithm: 'XPBD',
        position: corners,
        mass: 0.01,
        edges: { a, b, compliance: 1e-5 },
        material,
    });
    const fem = new SoftBody({ algorithm: 'FEM', ...cubeMesh(5, 0.05, [-0.4, 0.05, 0]), material });
    const mpmPositions: number[] = [];
    for (let z = 0; z < 16; z++)
        for (let y = 0; y < 16; y++)
            for (let x = 0; x < 16; x++)
                mpmPositions.push(0.4 + x * 0.02, 0.05 + y * 0.02, z * 0.02);
    const mpm = new SoftBody({ algorithm: 'MPM', position: mpmPositions, material: grid });
    const rigid = new RigidBody({
        shape: 'box',
        halfExtents: [0.15, 0.15, 0.15],
        position: [1.3, 0.16, 0],
        material,
    });
    const bodies = { XPBDFlow: xpbd, FEMFlow: fem, MPMFlow: mpm, LCPFlow: rigid } as const;
    for (const body of Object.values(bodies)) app.world.insert(body);
    // O controle: o mesmo cubo do XPBD, dormindo longe das bolas — a bola que entra na cena não o acorda.
    const control = new SoftBody({
        algorithm: 'XPBD',
        position: corners.map((v, i) => (i % 3 === 2 ? v - 1.0 : v)),
        mass: 0.01,
        edges: { a, b, compliance: 1e-5 },
        material,
    });
    app.world.insert(control);
    await app.whenReady({ timeoutMs: 180_000 });
    const advance = async (frames: number): Promise<void> => {
        for (let k = 0; k < frames; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
    };
    const asleep = async (): Promise<Record<string, number>> => {
        const out: Record<string, number> = {};
        for (const [flow, body] of Object.entries(bodies))
            out[flow] = ((await app.resources.read(body, 'sleep')) as { asleep: number }).asleep;
        return out;
    };
    // Pousados, postos para dormir.
    await advance(90);
    for (const body of Object.values(bodies)) body.sleep();
    control.sleep();
    await advance(10);
    const before = await asleep();
    // As bolas em cima de cada um, a 40 cm do topo.
    const tops: Record<string, [number, number, number]> = {
        XPBDFlow: [-1.1, 0.7, 0.1],
        FEMFlow: [-0.275, 0.7, 0.125],
        MPMFlow: [0.55, 0.77, 0.15],
        LCPFlow: [1.3, 0.71, 0],
    };
    for (const at of Object.values(tops))
        app.world.insert(new RigidBody({ shape: 'sphere', radius: 0.05, mass: 1, position: at }));
    await advance(30);
    const after = await asleep();
    const untouched = ((await app.resources.read(control, 'sleep')) as { asleep: number }).asleep;
    const show = (r: Record<string, number>): string =>
        Object.entries(r)
            .map(([f, v]) => `${f} ${v ? 'dorme' : 'acordado'}`)
            .join(', ');
    log(
        `acordar-por-contato: antes da bola — ${show(before)}; meio segundo depois — ${show(after)}; o controle sem bola ${untouched ? 'dorme' : 'acordado'}`,
    );
    check(untouched === 1, 'acordar-por-contato: o controle sem bola acordou');
    for (const [flow, v] of Object.entries(before))
        check(v === 1, `acordar-por-contato: o corpo do ${flow} não dormia antes da bola`);
    for (const [flow, v] of Object.entries(after))
        check(v === 0, `acordar-por-contato: a bola não acordou o corpo do ${flow}`);
    app.dispose();
}

/**
 * O custo de quem dorme (spec 045, T053; a medida da R6): uma cena por tipo, com muitos corpos pousados — 64 panos de
 * 1 024 partículas (XPBD), 27 cubos elásticos (FEM), um bloco de 32 768 partículas (MPM), 400 caixas (rígido). O tempo
 * de GPU do solver com todos dormindo, contra todos acordados e parados (logo depois de a gravidade mudar, que acorda
 * todos; e depois de dormirem de novo), a mediana de 20 quadros cada; publicado, e o XPBD e o FEM caem ao menos 30 %.
 */
async function caseSleepCost(): Promise<void> {
    const scenes: Record<string, (app: Application) => (SoftBody | RigidBody)[]> = {
        XPBDFlow: (app) => {
            const out: SoftBody[] = [];
            app.world.insert(new PlaneCollider());
            const n = 32;
            const s = 0.02;
            const a: number[] = [];
            const b: number[] = [];
            for (let z = 0; z < n; z++)
                for (let x = 0; x < n; x++) {
                    const link = (to: number): void => {
                        a.push(x + n * z);
                        b.push(to);
                    };
                    if (x + 1 < n) link(x + 1 + n * z);
                    if (z + 1 < n) link(x + n * (z + 1));
                    if (x + 1 < n && z + 1 < n) link(x + 1 + n * (z + 1));
                }
            for (let k = 0; k < 64; k++) {
                const ox = (k % 8) * 0.8 - 3;
                const oz = Math.floor(k / 8) * 0.8 - 3;
                const position: number[] = [];
                for (let z = 0; z < n; z++)
                    for (let x = 0; x < n; x++) position.push(ox + x * s, 0.03, oz + z * s);
                const cloth = new SoftBody({
                    algorithm: 'XPBD',
                    position,
                    mass: 0.001,
                    edges: { a, b, compliance: 1e-6 },
                });
                app.world.insert(cloth);
                out.push(cloth);
            }
            return out;
        },
        FEMFlow: (app) => {
            app.world.insert(new PlaneCollider());
            // Firme, com quique, como no `dormir-tipos`: a gelatina mole (12,5 kPa) balança por muitos segundos acima do
            // limiar de sono (o amortecimento padrão é de 0,05/s); o quique se decide pelo centro de massa (C23).
            const jelly = new MechanicalMaterial({
                density: 400,
                youngModulus: 2e5,
                restitution: 0.2,
            });
            app.world.insert(jelly);
            return Array.from({ length: 27 }, (_, k) => {
                const cube = new SoftBody({
                    algorithm: 'FEM',
                    ...cubeMesh(4, 0.05, [(k % 9) * 0.5 - 2, 0.06, Math.floor(k / 9) * 0.5 - 0.5]),
                    material: jelly,
                });
                app.world.insert(cube);
                return cube;
            });
        },
        MPMFlow: (app) => {
            app.world.insert(new PlaneCollider());
            const position: number[] = [];
            for (let i = 0; i < 32768; i++)
                position.push(
                    -0.64 + (i % 64) * 0.02,
                    0.02 + Math.floor(i / 4096) * 0.02,
                    -0.64 + (Math.floor(i / 64) % 64) * 0.02,
                );
            const block = new SoftBody({ algorithm: 'MPM', position });
            app.world.insert(block);
            return [block];
        },
        LCPFlow: (app) => {
            app.world.insert(
                new RigidBody({
                    shape: 'box',
                    motion: 'static',
                    halfExtents: [10, 0.5, 10],
                    position: [0, -0.5, 0],
                }),
            );
            return Array.from({ length: 400 }, (_, k) => {
                const box = new RigidBody({
                    shape: 'box',
                    halfExtents: [0.15, 0.15, 0.15],
                    mass: 1,
                    position: [(k % 20) * 0.5 - 5, 0.15, Math.floor(k / 20) * 0.5 - 5],
                });
                app.world.insert(box);
                return box;
            });
        },
    };
    for (const [flow, build] of Object.entries(scenes)) {
        const app = await open(true);
        const gravity = new GravityField({ acceleration: [0, -9.81, 0, 0] });
        app.world.insert(gravity);
        const bodies = build(app);
        await app.whenReady({ timeoutMs: 180_000 });
        const advance = async (frames: number): Promise<void> => {
            for (let k = 0; k < frames; k++) {
                app.step(DT);
                await new Promise((r) => setTimeout(r, 4));
            }
        };
        const cost = async (frames: number): Promise<number> => {
            const timings: GpuFrameTimedPayload[] = [];
            const off = app.events.on('gpuFrameTimed', (e) => timings.push(e));
            await advance(frames);
            for (let k = 0; k < 10; k++) {
                app.step(0);
                await new Promise((r) => setTimeout(r, 16));
            }
            off();
            const v = timings
                .map((t) => t.flowsMs[flow] ?? 0)
                .filter((ms) => ms > 0)
                .sort((x, y) => x - y);
            return v[v.length >> 1] ?? 0;
        };
        await advance(240);
        // Quantos dormem antes da medida (uma amostra de até 16 corpos).
        let resting = 0;
        const sample = bodies.slice(0, 16);
        for (const body of sample)
            resting += ((await app.resources.read(body, 'sleep')) as { asleep: number }).asleep;
        // Acordados primeiro (a gravidade que muda acorda todos), depois de novo dormindo: a ordem não favorece o sono.
        gravity.data.acceleration = [0, -9.8, 0, 0];
        await advance(2);
        const awake = await cost(20);
        await advance(90);
        const sleeping = await cost(20);
        log(
            `dormir-custo: ${flow} — ${resting} de ${sample.length} dormindo; dormindo ${sleeping.toFixed(3)} ms, acordado ${awake.toFixed(3)} ms (${((1 - sleeping / awake) * 100).toFixed(1)} % a menos)`,
        );
        check(sleeping > 0 && awake > 0, `dormir-custo: ${flow} sem medida`);
        check(
            resting === sample.length,
            `dormir-custo: ${sample.length - resting} corpos do ${flow} acordados`,
        );
        // A queda só se mede acima do ruído onde a porta tira quase todo o trabalho: no XPBD (55 a 80 % nas rodadas; a
        // R6 mediu 21 % com metade dormindo), que cai ao menos 30 %, e no FEM (54 %: o solve elástico e o par parado do
        // autocontato pulados). No MPM e no rígido, o que ainda roda para quem dorme é a maior parte — a passagem das
        // partículas à grade do MPM (o corpo que dorme ainda é obstáculo nela), as fases larga e estreita do rígido —, e a
        // frequência da GPU deste Mac baixa com a carga leve: a diferença (de −125 a +30 % entre rodadas no rígido) fica
        // dentro do ruído, publicada sem limiar.
        if (flow === 'XPBDFlow' || flow === 'FEMFlow')
            check(
                sleeping < 0.7 * awake,
                `dormir-custo: o ${flow} caiu só ${((1 - sleeping / awake) * 100).toFixed(1)} % dormindo`,
            );
        app.dispose();
    }
}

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

/** Meia aresta das caixas da pilha (m) e a folga da penetração da de baixo no chão (m), a do smoke `stacking`. */
const STACK_HALF = 0.25;
const STACK_SLOP = 0.005;
/** O ganho de energia aceito na pilha parada: 0,1 % da energia inicial (a do `stacking`). */
const STACK_GAIN_TOL = 1e-3;

/**
 * A pilha (spec 045, T052; SC-003, FR-011): 10 caixas de 50 cm e 1 kg empilhadas num chão estático, 60 s. A energia de
 * cada corpo vem da série do motor (`BodyEnergy`, a cinética e a potencial), somada sobre os corpos que se movem, lida a
 * cada segundo: não passa da inicial além de 0,1 % — a correção da penetração não entra na velocidade (FR-011). A caixa
 * de baixo não entra no chão além da folga.
 */
async function casePile(): Promise<void> {
    const app = await open();
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    app.world.insert(new EnergyMeter());
    app.world.insert(
        new RigidBody({
            shape: 'box',
            motion: 'static',
            halfExtents: [10, 0.5, 10],
            position: [0, -0.5, 0],
        }),
    );
    const height = 10;
    for (let k = 0; k < height; k++)
        app.world.insert(
            new RigidBody({
                shape: 'box',
                halfExtents: [STACK_HALF, STACK_HALF, STACK_HALF],
                mass: 1,
                position: [0, STACK_HALF + 2 * STACK_HALF * k, 0],
            }),
        );
    await app.whenReady({ timeoutMs: 120_000 });
    const kinetic = BodyEnergySchema.offsetOf('kinetic') / 4;
    const potential = BodyEnergySchema.offsetOf('potential') / 4;
    const measure = async (): Promise<{ energy: number; bottom: number; top: number }> => {
        const { bodies, energy } = await readBoth(app);
        const count = app.resources.poolCount('LCPSchema');
        let total = 0;
        let bottom = Infinity;
        let top = -Infinity;
        for (let slot = 0; slot < count; slot++) {
            if ((bodies[slot * BODY_F32 + 3] ?? 0) === 0) continue;
            total += energy[slot * ENERGY_F32 + kinetic]! + energy[slot * ENERGY_F32 + potential]!;
            const y = bodies[slot * BODY_F32 + 1]!;
            bottom = Math.min(bottom, y);
            top = Math.max(top, y);
        }
        return { energy: total, bottom, top };
    };
    app.step(DT);
    const first = await measure();
    let peak = first.energy;
    let last = first;
    for (let second = 0; second < 60; second++) {
        app.step(DT, 60);
        last = await measure();
        peak = Math.max(peak, last.energy);
    }
    const gain = (peak - first.energy) / Math.abs(first.energy);
    const sunk = STACK_HALF - last.bottom;
    const expected = 2 * STACK_HALF * height - STACK_HALF;
    log(
        `pilha: ${height} caixas em 60 s — a energia da série subiu no máximo ${(gain * 100).toFixed(4)} % da inicial (${first.energy.toFixed(3)} J; limite ${STACK_GAIN_TOL * 100} %); a de baixo entrou ${(sunk * 1000).toFixed(2)} mm no chão (folga ${STACK_SLOP * 1000} mm); o topo a ${last.top.toFixed(4)} m (de pé: ${expected.toFixed(2)})`,
    );
    check(gain < STACK_GAIN_TOL, `pilha: a energia subiu ${(gain * 100).toFixed(4)} %`);
    check(
        sunk < STACK_SLOP,
        `pilha: a caixa de baixo entrou ${(sunk * 1000).toFixed(2)} mm no chão`,
    );
    check(Math.abs(last.top - expected) < 0.02, `pilha: o topo a ${last.top.toFixed(4)} m`);
    app.dispose();
}

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    const cases: Record<string, () => Promise<void>> = {
        exact: caseExact,
        damping: caseDamping,
        dormir: caseSleep,
        'dormir-rigido': caseSleepRigid,
        'dormir-tipos': caseSleepTypes,
        'dormir-fluidos': caseSleepFluids,
        'dormir-custo': caseSleepCost,
        'acordar-por-contato': caseWakeByContact,
        cinematico: caseKinematic,
        pendulo: casePendulum,
        pilha: casePile,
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
