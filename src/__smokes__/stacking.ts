// Spec 046, fase E — Smoke das pilhas, do repouso e do atrito do solver de corpos rígidos (SC-004).
//
// Pelo caminho de autoria, 60 s simulados por caso:
//   - tower: 20 caixas de 50 cm empilhadas de pé num chão: a pilha fica de pé (o topo a menos de 2 cm da altura dela,
//     nenhuma caixa a mais de 5 cm do eixo), a caixa de baixo não entra no chão além da folga, e a energia mecânica
//     (cinética mais potencial) não passa da inicial.
//   - twin: duas pilhas de 10 encostadas lado a lado: as duas ficam de pé, sem ganho de energia.
//   - ramp: uma caixa numa rampa abaixo do ângulo de atrito (25°, μ = 0,5: o limite é 26,6°) não anda mais de 1 cm;
//     numa rampa acima dele (32°) desce com a aceleração g·(sen θ − μ·cos θ) ± 10 %; a 30°, com μ estático 0,7 e
//     dinâmico 0,4, fica; com os dois em 0,4, desce com a aceleração do dinâmico.
//   - soft-ramp: um cubo elástico (FEM) com atrito 0,5 numa rampa de 20° fica (não anda 1 cm em 5 s); numa de 40°
//     escorrega com a aceleração do atrito dinâmico ± 10 % — o atrito das partículas contra o sólido (spec 046, T061).
//   - wake: uma caixa dormindo no chão, atingida por uma esfera que cai nela, acorda (anda) e a esfera não a atravessa.
// Para rodar: `npm run smoke -- stacking`. Resultado: `STACKING SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    createScene,
    GravityField,
    LCPSchema,
    MechanicalMaterial,
    RigidBody,
    SoftBody,
} from 'clayflow/web';
import { FEMSchema } from '../elements/physics/bodies/schemas';
import { readPool } from './support/extensionScenes';
import type { StagingBufferSpec } from 'clayflow/web';

const failures: string[] = [];

function log(msg: string): void {
    console.log(`[stacking] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

const G = 9.81;
const F = LCPSchema.stride / 4;
const SECONDS = 60;
const HALF = 0.25;
/** Folga de penetração do solver (m) e a tolerância da medida. */
const SLOP = 0.005;

interface BodyState {
    readonly p: readonly [number, number, number];
    readonly v: readonly [number, number, number];
    readonly w: readonly [number, number, number];
    readonly q: readonly [number, number, number, number];
    readonly inverseMass: number;
    readonly inverseInertia: readonly [number, number, number];
    readonly asleep: boolean;
}

async function readBodies(app: Application): Promise<BodyState[]> {
    const pool = app.resources.poolBufferSpec('LCPSchema')!;
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: `stacking_staging_${pool.byteSize}_${app.time.frame}`,
        byteSize: pool.byteSize,
    });
    app.core.record('stacking-readback', (frame) => {
        frame.copy(pool, staging, pool.byteSize);
    });
    app.core.submit();
    const f = new Float32Array(await app.core.readback(staging));
    app.core.destroy(staging);
    const count = app.resources.poolCount('LCPSchema');
    return Array.from({ length: count }, (_, slot) => {
        const b = slot * F;
        return {
            p: [f[b]!, f[b + 1]!, f[b + 2]!],
            inverseMass: f[b + 3]!,
            v: [f[b + 4]!, f[b + 5]!, f[b + 6]!],
            asleep: f[b + 7]! > 0.5,
            w: [f[b + 8]!, f[b + 9]!, f[b + 10]!],
            q: [f[b + 12]!, f[b + 13]!, f[b + 14]!, f[b + 15]!],
            inverseInertia: [f[b + 16]!, f[b + 17]!, f[b + 18]!],
        };
    });
}

/** A energia mecânica dos corpos que se movem: cinética de translação e de rotação (cubos e esferas) mais potencial. */
function energyOf(bodies: readonly BodyState[]): number {
    let e = 0;
    for (const b of bodies) {
        if (b.inverseMass === 0) continue;
        const m = 1 / b.inverseMass;
        e += 0.5 * m * (b.v[0] ** 2 + b.v[1] ** 2 + b.v[2] ** 2) + m * G * b.p[1];
        // A inércia dos corpos deste smoke é a mesma nos três eixos.
        if (b.inverseInertia[0] > 0)
            e += (0.5 * (b.w[0] ** 2 + b.w[1] ** 2 + b.w[2] ** 2)) / b.inverseInertia[0];
    }
    return e;
}

async function open(): Promise<{ app: Application; close: () => void }> {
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
    app.world.insert(new GravityField({ acceleration: [0, -G, 0, 0] }));
    return {
        app,
        close: () => {
            app.dispose();
            canvas.remove();
        },
    };
}

function ground(app: Application): void {
    app.world.insert(
        new RigidBody({
            shape: 'box',
            mass: 0,
            halfExtents: [10, 0.5, 10],
            position: [0, -0.5, 0],
        }),
    );
}

const box = (position: [number, number, number]): RigidBody =>
    new RigidBody({ shape: 'box', halfExtents: [HALF, HALF, HALF], mass: 1, position });

/** Roda `seconds` segundos, lendo os corpos a cada segundo: a maior energia vista e o estado final. */
async function run(
    app: Application,
    seconds: number,
): Promise<{ first: BodyState[]; last: BodyState[]; peak: number; start: number }> {
    await app.whenReady({ timeoutMs: 120_000 });
    const first = await readBodies(app);
    const start = energyOf(first);
    let peak = start;
    let last = first;
    for (let s = 0; s < seconds; s++) {
        app.step(1 / 60, 60);
        last = await readBodies(app);
        peak = Math.max(peak, energyOf(last));
    }
    return { first, last, peak, start };
}

/** Confere pilhas de `height` caixas nas colunas `columns` (o x de cada uma) e a energia. */
async function towers(name: string, columns: readonly number[], height: number): Promise<void> {
    const { app, close } = await open();
    ground(app);
    for (const x of columns)
        for (let k = 0; k < height; k++) app.world.insert(box([x, HALF + 2 * HALF * k, 0]));
    const { last, peak, start } = await run(app, SECONDS);
    const moving = last.filter((b) => b.inverseMass > 0);
    let top = -Infinity;
    let bottom = Infinity;
    let drift = 0;
    for (const b of moving) {
        top = Math.max(top, b.p[1]);
        bottom = Math.min(bottom, b.p[1]);
        const column = columns.reduce((best, x) =>
            Math.abs(b.p[0] - x) < Math.abs(b.p[0] - best) ? x : best,
        );
        drift = Math.max(drift, Math.hypot(b.p[0] - column, b.p[2]));
    }
    const expected = 2 * HALF * height - HALF;
    const gain = (peak - start) / Math.abs(start);
    log(
        `${name}: ${moving.length} caixas em ${SECONDS} s — o topo a ${top.toFixed(4)} m (de pé: ${expected.toFixed(2)}); a de baixo a ${bottom.toFixed(4)} m (${HALF}); a mais afastada do eixo ${(drift * 100).toFixed(2)} cm; a energia subiu no máximo ${(gain * 100).toFixed(4)} % da inicial`,
    );
    check(
        Math.abs(top - expected) < 0.02,
        `${name}: o topo a ${top.toFixed(4)} m (${expected} ± 0,02)`,
    );
    check(drift < 0.05, `${name}: uma caixa a ${(drift * 100).toFixed(2)} cm do eixo (limite 5)`);
    check(
        bottom > HALF - SLOP - 0.001,
        `${name}: a caixa de baixo entrou ${((HALF - bottom) * 1000).toFixed(2)} mm no chão (folga ${SLOP * 1000})`,
    );
    check(gain < 1e-3, `${name}: a energia subiu ${(gain * 100).toFixed(4)} % (limite 0,1)`);
    close();
}

/** Uma caixa numa rampa de `degrees` graus, com atrito 0,5 nos dois: quanto ela anda ao longo da rampa em `seconds`. */
async function slide(
    degrees: number,
    seconds: number,
    friction: { friction: number; staticFriction?: number } = { friction: 0.5 },
): Promise<number> {
    const { app, close } = await open();
    const angle = (degrees * Math.PI) / 180;
    const tilt: [number, number, number, number] = [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
    // A rampa: uma placa girada em z; a caixa pousada nela, com a mesma rotação.
    const up: [number, number] = [-Math.sin(angle), Math.cos(angle)];
    app.world.insert(
        new RigidBody({
            shape: 'box',
            mass: 0,
            halfExtents: [20, 0.5, 2],
            position: [-0.5 * up[0], -0.5 * up[1], 0],
            rotation: tilt,
            ...friction,
        }),
    );
    app.world.insert(
        new RigidBody({
            shape: 'box',
            halfExtents: [HALF, HALF, HALF],
            mass: 1,
            position: [HALF * up[0], HALF * up[1], 0],
            rotation: tilt,
            ...friction,
            linearDamping: 0,
            angularDamping: 0,
        }),
    );
    const { first, last } = await run(app, seconds);
    close();
    const a = first.find((b) => b.inverseMass > 0)!;
    const b = last.find((x) => x.inverseMass > 0)!;
    // Ao longo da rampa, para baixo.
    return (b.p[0] - a.p[0]) * -Math.cos(angle) + (b.p[1] - a.p[1]) * -Math.sin(angle);
}

async function caseRamp(): Promise<void> {
    const held = await slide(25, SECONDS);
    const seconds = 2;
    const went = await slide(32, seconds);
    const angle = (32 * Math.PI) / 180;
    const expected = 0.5 * G * (Math.sin(angle) - 0.5 * Math.cos(angle)) * seconds * seconds;
    log(
        `ramp: a 25° a caixa andou ${(Math.abs(held) * 100).toFixed(2)} cm em ${SECONDS} s; a 32° desceu ${went.toFixed(3)} m em ${seconds} s (½·g·(sen θ − μ·cos θ)·t² = ${expected.toFixed(3)} m, ${((went / expected - 1) * 100).toFixed(1)} %)`,
    );
    check(
        Math.abs(held) < 0.01,
        `ramp: a 25° a caixa andou ${(Math.abs(held) * 100).toFixed(2)} cm (limite 1)`,
    );
    // O atrito estático: a 30° (tan 30° = 0,58) a caixa com μ estático 0,7 e dinâmico 0,4 fica; com os dois em 0,4,
    // desce com a aceleração do dinâmico.
    const sticky = await slide(30, SECONDS, { friction: 0.4, staticFriction: 0.7 });
    const slick = await slide(30, seconds, { friction: 0.4 });
    const steep = (30 * Math.PI) / 180;
    const along = 0.5 * G * (Math.sin(steep) - 0.4 * Math.cos(steep)) * seconds * seconds;
    log(
        `ramp: a 30° com μ estático 0,7 a caixa andou ${(Math.abs(sticky) * 100).toFixed(2)} cm em ${SECONDS} s; só com o dinâmico 0,4 desceu ${slick.toFixed(3)} m em ${seconds} s (${along.toFixed(3)} m, ${((slick / along - 1) * 100).toFixed(1)} %)`,
    );
    check(
        Math.abs(sticky) < 0.01,
        `ramp: com μ estático 0,7 a caixa andou ${(Math.abs(sticky) * 100).toFixed(2)} cm`,
    );
    check(
        Math.abs(slick / along - 1) < 0.1,
        `ramp: com μ 0,4 desceu ${slick.toFixed(3)} m (${along.toFixed(3)} ± 10 %)`,
    );
    check(
        Math.abs(went / expected - 1) < 0.1,
        `ramp: a 32° desceu ${went.toFixed(3)} m (${expected.toFixed(3)} ± 10 %)`,
    );
}

async function caseWake(): Promise<void> {
    const { app, close } = await open();
    ground(app);
    app.world.insert(box([0, HALF, 0]));
    await app.whenReady({ timeoutMs: 120_000 });
    // A caixa dorme em 2 s parada.
    app.step(1 / 60, 120);
    const before = (await readBodies(app)).find((b) => b.inverseMass > 0)!;
    // A esfera cai de lado na quina de cima da caixa.
    app.world.insert(
        new RigidBody({
            shape: 'sphere',
            radius: 0.15,
            mass: 2,
            position: [HALF, 2 * HALF + 1.5, 0],
        }),
    );
    let moved = 0;
    let through = false;
    for (let k = 0; k < 12; k++) {
        app.step(1 / 60, 10);
        const bodies = (await readBodies(app)).filter((b) => b.inverseMass > 0);
        const target = bodies[0]!;
        const ball = bodies[1];
        moved = Math.max(
            moved,
            Math.hypot(target.v[0], target.v[1], target.v[2]),
            Math.hypot(target.w[0], target.w[1], target.w[2]),
        );
        // A esfera dentro da caixa: o centro dela a menos do raio menos 2 cm da superfície, por dentro.
        if (ball !== undefined) {
            const d = [ball.p[0] - target.p[0], ball.p[1] - target.p[1], ball.p[2] - target.p[2]];
            if (Math.max(Math.abs(d[0]!), Math.abs(d[1]!), Math.abs(d[2]!)) < HALF - 0.02)
                through = true;
        }
    }
    log(
        `wake: a caixa ${before.asleep ? 'dormia' : 'NÃO dormia'} antes; atingida, chegou a ${moved.toFixed(3)} (m/s ou rad/s); a esfera ${through ? 'entrou nela' : 'não entrou nela'}`,
    );
    check(before.asleep, 'wake: a caixa não dormiu em 2 s parada');
    check(moved > 0.05, `wake: a caixa atingida não acordou (${moved.toFixed(4)})`);
    check(!through, 'wake: a esfera entrou na caixa que dormia');
    close();
}

/**
 * Um cubo elástico (FEM, 30 cm de lado) pousado numa rampa de `degrees` graus, com atrito 0,5 nos dois lados: quanto o
 * centro dele anda ao longo da rampa em `seconds`, depois de 1 s assentando.
 */
async function softSlide(degrees: number, seconds: number): Promise<number> {
    const { app, close } = await open();
    const angle = (degrees * Math.PI) / 180;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const tilt: [number, number, number, number] = [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
    app.world.insert(
        new RigidBody({
            shape: 'box',
            mass: 0,
            halfExtents: [20, 0.5, 2],
            position: [0.5 * s, -0.5 * c, 0],
            rotation: tilt,
            friction: 0.5,
        }),
    );
    const cells = 3;
    const h = 0.1;
    const side = cells + 1;
    const position: number[] = [];
    for (let z = 0; z < side; z++)
        for (let y = 0; y < side; y++)
            for (let x = 0; x < side; x++) {
                const [lx, ly] = [(x - 1.5) * h, 0.06 + y * h];
                position.push(lx * c - ly * s, lx * s + ly * c, (z - 1.5) * h);
            }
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
    // O material entra na cena antes do corpo que o refere.
    const material = new MechanicalMaterial({ density: 500, friction: 0.5 });
    app.world.insert(material);
    app.world.insert(
        new SoftBody({
            algorithm: 'FEM',
            position,
            mass: 0.4,
            tetrahedra,
            elastic: { youngModulus: 50_000, poissonRatio: 0.3 },
            material,
        }),
    );
    await app.whenReady({ timeoutMs: 180_000 });
    const center = async (): Promise<number> => {
        const f = new Float32Array((await readPool(app, FEMSchema.name)).buffer);
        const stride = FEMSchema.stride / 4;
        let along = 0;
        for (let k = 0; k < side * side * side; k++)
            along += (f[k * stride]! * -c + f[k * stride + 1]! * -s) / (side * side * side);
        return along;
    };
    app.step(1 / 60, 60);
    const start = await center();
    for (let k = 0; k < seconds; k++) app.step(1 / 60, 60);
    const end = await center();
    close();
    return end - start;
}

async function caseSoftRamp(): Promise<void> {
    const held = await softSlide(20, 5);
    const went = await softSlide(40, 2);
    // A 40° o cubo já escorrega no segundo em que assenta: de 1 s a 3 s, ½·a·(3² − 1²), a = g·(sen θ − μ·cos θ).
    const steep = (40 * Math.PI) / 180;
    const expected = 0.5 * G * (Math.sin(steep) - 0.5 * Math.cos(steep)) * (9 - 1);
    log(
        `soft-ramp: o cubo elástico (atrito 0,5) a 20° andou ${(Math.abs(held) * 100).toFixed(2)} cm em 5 s; a 40° desceu ${went.toFixed(3)} m de 1 s a 3 s (½·a·(3² − 1²) = ${expected.toFixed(3)} m, ${((went / expected - 1) * 100).toFixed(1)} %)`,
    );
    check(
        Math.abs(held) < 0.01,
        `soft-ramp: a 20° o cubo elástico andou ${(Math.abs(held) * 100).toFixed(2)} cm`,
    );
    check(
        Math.abs(went / expected - 1) < 0.1,
        `soft-ramp: a 40° o cubo elástico desceu ${went.toFixed(3)} m (${expected.toFixed(3)} ± 10 %)`,
    );
}

async function main(): Promise<void> {
    await towers('tower', [0], 20);
    await towers('twin', [-HALF, HALF], 10);
    await caseRamp();
    await caseWake();
    await caseSoftRamp();
    if (failures.length === 0) log('STACKING SMOKE PASSED');
    else log(`FAIL: ${failures.join(' | ')}`);
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
