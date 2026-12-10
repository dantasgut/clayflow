// P4 — Smoke das molas e das juntas entre corpos rígidos (`SpringConstraint`, `JointConstraint`).
//
//   - pendulum: uma esfera presa a um corpo fixo por uma junta esférica, solta a 0,2 rad: o ponto da junta fica a
//     50 cm ± 1 cm do centro dela, e o período é o do pêndulo físico (2π·√(L_ef/g), com L_ef = L + (2/5)·r²/L) ± 3 %.
//   - spring: uma caixa de 1 kg pendurada numa mola de 200 N/m — sem amortecimento, oscila com 2π·√(m/k) ± 3 %; com
//     amortecimento, para com a mola esticada m·g/k ± 5 %.
//   - hinge: uma barra presa por uma dobradiça de eixo z, com a gravidade puxando também para fora do plano: ela balança
//     no plano (o centro a menos de 1 cm dele, o eixo da barra a menos de 2° do eixo da dobradiça) e o ponto da
//     dobradiça fica no lugar (± 1 cm).
//   - fixed: uma caixa soldada a um corpo fixo, em balanço: em 3 s o centro sai menos de 1,5 cm e ela gira menos de 2°.
// Para rodar: `npm run smoke -- joints`. Resultado: `JOINTS SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    createScene,
    GravityField,
    JointConstraint,
    RigidBody,
    SpringConstraint,
} from 'clayflow/web';

function log(msg: string): void {
    console.log(`[joints] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

const G = 9.81;
const DT = 1 / 60;
type Vec3 = [number, number, number];

interface Pose {
    readonly p: Vec3;
    readonly q: [number, number, number, number];
}

async function open(gravity: Vec3): Promise<{ app: Application; close: () => void }> {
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
    app.world.insert(new GravityField({ acceleration: [...gravity, 0] }));
    return {
        app,
        close: () => {
            app.dispose();
            canvas.remove();
        },
    };
}

/** Um corpo fixo pequeno (o ponto do mundo em que a mola ou a junta se prende). */
function anchor(app: Application, position: Vec3): RigidBody {
    const body = new RigidBody({ shape: 'sphere', radius: 0.01, mass: 0, position });
    app.world.insert(body);
    return body;
}

/** A pose de um corpo lida da GPU. */
async function poseOf(app: Application, body: RigidBody): Promise<Pose> {
    const r = (await app.resources.read(body, 'body')) as
        | { pos: number[]; rot: number[] }
        | undefined;
    if (r === undefined) throw new Error('corpo sem leitura');
    return {
        p: [r.pos[0]!, r.pos[1]!, r.pos[2]!],
        q: [r.rot[0]!, r.rot[1]!, r.rot[2]!, r.rot[3]!],
    };
}

/** O vetor `v` girado pelo quatérnio `q`. */
function rotate(q: Pose['q'], v: Vec3): Vec3 {
    const [x, y, z, w] = q;
    const t: Vec3 = [
        2 * (y * v[2] - z * v[1]),
        2 * (z * v[0] - x * v[2]),
        2 * (x * v[1] - y * v[0]),
    ];
    return [
        v[0] + w * t[0] + (y * t[2] - z * t[1]),
        v[1] + w * t[1] + (z * t[0] - x * t[2]),
        v[2] + w * t[2] + (x * t[1] - y * t[0]),
    ];
}

/** Simula `frames` quadros e devolve a pose do corpo depois de cada um. */
async function track(app: Application, body: RigidBody, frames: number): Promise<Pose[]> {
    const out: Pose[] = [];
    for (let i = 0; i < frames; i++) {
        app.step(DT);
        out.push(await poseOf(app, body));
    }
    return out;
}

/** O período médio de um sinal que oscila em volta de `center` (pelos cruzamentos de subida, interpolados). */
function period(signal: readonly number[], center: number): number {
    const up: number[] = [];
    for (let i = 1; i < signal.length; i++) {
        const a = signal[i - 1]! - center;
        const b = signal[i]! - center;
        if (a < 0 && b >= 0) up.push((i - 1 + a / (a - b)) * DT);
    }
    return up.length < 2 ? NaN : (up[up.length - 1]! - up[0]!) / (up.length - 1);
}

async function pendulum(): Promise<void> {
    const { app, close } = await open([0, -G, 0]);
    const L = 0.5;
    const r = 0.05;
    const theta = 0.2;
    const top: Vec3 = [0, 2, 0];
    const fixed = anchor(app, top);
    const bob = new RigidBody({
        shape: 'sphere',
        radius: r,
        mass: 1,
        position: [L * Math.sin(theta), 2 - L * Math.cos(theta), 0],
        linearDamping: 0,
        angularDamping: 0,
    });
    app.world.insert(bob);
    app.world.insert(new JointConstraint({ a: fixed, b: bob, kind: 'ball', anchor: top }));
    await app.whenReady({ timeoutMs: 120_000 });
    const poses = await track(app, bob, 360);
    const lengths = poses.map((s) => Math.hypot(s.p[0] - top[0], s.p[1] - top[1], s.p[2] - top[2]));
    const drift = Math.max(...lengths.map((l) => Math.abs(l - L)));
    const measured = period(
        poses.map((s) => s.p[0]),
        0,
    );
    const expected =
        2 * Math.PI * Math.sqrt((L + (0.4 * r * r) / L) / G) * (1 + (theta * theta) / 16);
    log(
        `pendulum: o centro a ${(L * 100).toFixed(1)} cm do ponto da junta ± ${(drift * 100).toFixed(2)} cm; período ${measured.toFixed(4)} s (o do pêndulo físico: ${expected.toFixed(4)} s, ${((measured / expected - 1) * 100).toFixed(2)} %)`,
    );
    check(drift < 0.01, `pendulum: o ponto da junta se afastou ${(drift * 100).toFixed(2)} cm`);
    check(
        Math.abs(measured / expected - 1) < 0.03,
        `pendulum: período ${measured.toFixed(4)} s (esperado ${expected.toFixed(4)} s ± 3 %)`,
    );
    close();
}

async function spring(): Promise<void> {
    const k = 200;
    const rest = 0.5;
    const hang = async (damping: number, frames: number): Promise<number[]> => {
        const { app, close } = await open([0, -G, 0]);
        const fixed = anchor(app, [0, 2, 0]);
        const box = new RigidBody({
            shape: 'box',
            halfExtents: [0.05, 0.05, 0.05],
            mass: 1,
            position: [0, 2 - rest, 0],
            linearDamping: 0,
            angularDamping: 0,
        });
        app.world.insert(box);
        app.world.insert(
            new SpringConstraint({ a: fixed, b: box, stiffness: k, damping, restLength: rest }),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        const y = (await track(app, box, frames)).map((s) => 2 - s.p[1]);
        close();
        return y;
    };
    const stretch = G / k;
    const free = await hang(0, 240);
    const measured = period(free, rest + stretch);
    const expected = 2 * Math.PI * Math.sqrt(1 / k);
    const damped = await hang(4, 480);
    const settled = damped[damped.length - 1]! - rest;
    log(
        `spring: período ${measured.toFixed(4)} s (2π·√(m/k) = ${expected.toFixed(4)} s, ${((measured / expected - 1) * 100).toFixed(2)} %); com amortecimento, a mola esticada ${(settled * 100).toFixed(2)} cm (m·g/k = ${(stretch * 100).toFixed(2)} cm)`,
    );
    check(
        Math.abs(measured / expected - 1) < 0.03,
        `spring: período ${measured.toFixed(4)} s (esperado ${expected.toFixed(4)} s ± 3 %)`,
    );
    check(
        Math.abs(settled / stretch - 1) < 0.05,
        `spring: esticada ${(settled * 100).toFixed(2)} cm (esperado ${(stretch * 100).toFixed(2)} cm ± 5 %)`,
    );
}

async function hinge(): Promise<void> {
    // A gravidade puxa também para fora do plano da dobradiça (z).
    const { app, close } = await open([0, -G, 3]);
    const pivot: Vec3 = [0, 2, 0];
    const half = 0.2;
    const fixed = anchor(app, pivot);
    const bar = new RigidBody({
        shape: 'box',
        halfExtents: [half, 0.02, 0.02],
        mass: 1,
        position: [half, 2, 0],
        linearDamping: 0,
        angularDamping: 0,
    });
    app.world.insert(bar);
    app.world.insert(
        new JointConstraint({ a: fixed, b: bar, kind: 'hinge', anchor: pivot, axis: [0, 0, 1] }),
    );
    await app.whenReady({ timeoutMs: 120_000 });
    const poses = await track(app, bar, 240);
    let out = 0;
    let tilt = 0;
    let slip = 0;
    let swing = 0;
    for (const s of poses) {
        out = Math.max(out, Math.abs(s.p[2]));
        tilt = Math.max(tilt, Math.acos(Math.min(1, Math.abs(rotate(s.q, [0, 0, 1])[2]))));
        const end = rotate(s.q, [-half, 0, 0]);
        slip = Math.max(
            slip,
            Math.hypot(s.p[0] + end[0] - pivot[0], s.p[1] + end[1] - pivot[1], s.p[2] + end[2]),
        );
        swing = Math.max(swing, 2 - s.p[1]);
    }
    log(
        `hinge: o centro saiu ${(out * 100).toFixed(2)} cm do plano, o eixo inclinou ${((tilt * 180) / Math.PI).toFixed(2)}°, o ponto da dobradiça andou ${(slip * 100).toFixed(2)} cm; a barra desceu ${(swing * 100).toFixed(1)} cm`,
    );
    check(out < 0.01, `hinge: o centro saiu ${(out * 100).toFixed(2)} cm do plano`);
    check(
        tilt < (2 * Math.PI) / 180,
        `hinge: o eixo inclinou ${((tilt * 180) / Math.PI).toFixed(2)}°`,
    );
    check(slip < 0.01, `hinge: o ponto da dobradiça andou ${(slip * 100).toFixed(2)} cm`);
    check(swing > 0.15, `hinge: a barra não balançou (desceu ${(swing * 100).toFixed(1)} cm)`);
    close();
}

async function fixedJoint(): Promise<void> {
    const { app, close } = await open([0, -G, 0]);
    const base = anchor(app, [0, 2, 0]);
    const start: Vec3 = [0.3, 2, 0];
    const box = new RigidBody({
        shape: 'box',
        halfExtents: [0.1, 0.1, 0.1],
        mass: 1,
        position: start,
    });
    app.world.insert(box);
    app.world.insert(new JointConstraint({ a: base, b: box, kind: 'fixed', anchor: [0, 2, 0] }));
    await app.whenReady({ timeoutMs: 120_000 });
    const poses = await track(app, box, 180);
    let moved = 0;
    let turned = 0;
    for (const s of poses) {
        moved = Math.max(
            moved,
            Math.hypot(s.p[0] - start[0], s.p[1] - start[1], s.p[2] - start[2]),
        );
        turned = Math.max(turned, 2 * Math.acos(Math.min(1, Math.abs(s.q[3]))));
    }
    log(
        `fixed: em 3 s o centro saiu ${(moved * 100).toFixed(2)} cm e a caixa girou ${((turned * 180) / Math.PI).toFixed(2)}°`,
    );
    check(moved < 0.015, `fixed: o centro saiu ${(moved * 100).toFixed(2)} cm`);
    check(turned < (2 * Math.PI) / 180, `fixed: girou ${((turned * 180) / Math.PI).toFixed(2)}°`);
    close();
}

async function main(): Promise<void> {
    await pendulum();
    await spring();
    await hinge();
    await fixedJoint();
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('JOINTS SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
