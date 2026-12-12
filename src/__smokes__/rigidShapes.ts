// P8 — Smoke das formas de corpo rígido além de esfera e caixa: a cápsula e a caixa arredondada (a caixa com raio).
//
//   - lying: a cápsula (raio 10 cm, meia altura 20 cm) deitada cai no chão e para com o centro a 10 cm ± 0,5 cm, deitada.
//   - tipping: a mesma cápsula em pé, inclinada 0,2 rad, tomba e acaba deitada (o centro a 10 cm ± 1 cm).
//   - rounded: a caixa arredondada (meias medidas 10 cm, raio 5 cm) pousa com o centro a 15 cm ± 0,5 cm.
//   - sphere-on-capsule: uma esfera solta sobre uma cápsula fixa deitada nunca entra nela mais de 0,5 cm (a distância ao
//     eixo ≥ a soma dos raios − 0,5 cm) e sai rolando (acaba no chão).
//   - capsule-on-capsule: uma cápsula solta atravessada sobre outra fixa: os eixos nunca ficam a menos da soma dos
//     raios − 0,5 cm.
//   - box-on-capsule: uma caixa solta sobre a cápsula fixa bate nela, gira e escorrega: em nenhum quadro entra nela
//     (a penetração entre as duas pela referência em 64 bits, na pose lida, fica abaixo de 1 cm) e chega a menos de
//     3 cm dela.
// Para rodar: `npm run smoke -- rigidShapes`. Resultado: `RIGIDSHAPES SMOKE PASSED` ou `FAIL: …`.
import { Application, createScene, RigidBody } from 'clayflow/web';
import { shapePair, type PlacedShape } from '../elements/physics/reference/pairs';
import { ground } from './support/particleScenes';

function log(msg: string): void {
    console.log(`[rigidShapes] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

const DT = 1 / 60;
const R = 0.1;
const H = 0.2;
type Vec3 = [number, number, number];
type Quat = [number, number, number, number];

interface Pose {
    readonly p: Vec3;
    readonly q: Quat;
}

/** A rotação de `angle` rad em volta de z. */
const aboutZ = (angle: number): Quat => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
/** A rotação de `angle` rad em volta de x. */
const aboutX = (angle: number): Quat => [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)];

function rotate(q: Quat, v: Vec3): Vec3 {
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

/** A menor distância entre os segmentos `a0–a1` e `b0–b1`. */
function segmentDistance(a0: Vec3, a1: Vec3, b0: Vec3, b1: Vec3): number {
    const sub = (u: Vec3, v: Vec3): Vec3 => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
    const dot = (u: Vec3, v: Vec3): number => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const d1 = sub(a1, a0);
    const d2 = sub(b1, b0);
    const r = sub(a0, b0);
    const a = dot(d1, d1);
    const e = dot(d2, d2);
    const f = dot(d2, r);
    const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
    let s = 0;
    let t = 0;
    if (a > 1e-12 && e > 1e-12) {
        const c = dot(d1, r);
        const b = dot(d1, d2);
        const den = a * e - b * b;
        s = den > 1e-12 ? clamp01((b * f - c * e) / den) : 0;
        t = clamp01((b * s + f) / e);
        s = clamp01((b * t - c) / a);
    } else if (e > 1e-12) t = clamp01(f / e);
    else if (a > 1e-12) s = clamp01(-dot(d1, r) / a);
    const pa: Vec3 = [a0[0] + d1[0] * s, a0[1] + d1[1] * s, a0[2] + d1[2] * s];
    const pb: Vec3 = [b0[0] + d2[0] * t, b0[1] + d2[1] * t, b0[2] + d2[2] * t];
    return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
}

/** As pontas do eixo de uma cápsula de meia altura `h` na pose dada. */
function axisOf(pose: Pose, h: number): [Vec3, Vec3] {
    const d = rotate(pose.q, [0, h, 0]);
    return [
        [pose.p[0] - d[0], pose.p[1] - d[1], pose.p[2] - d[2]],
        [pose.p[0] + d[0], pose.p[1] + d[1], pose.p[2] + d[2]],
    ];
}

/** Monta a cena com o chão, simula `frames` quadros e devolve a pose de `body` depois de cada um. */
async function run(build: (app: Application) => RigidBody, frames: number): Promise<Pose[]> {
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
    ground(app);
    const body = build(app);
    await app.whenReady({ timeoutMs: 120_000 });
    const out: Pose[] = [];
    for (let i = 0; i < frames; i++) {
        app.step(DT);
        const r = (await app.resources.read(body, 'body')) as { pos: number[]; rot: number[] };
        out.push({
            p: [r.pos[0]!, r.pos[1]!, r.pos[2]!],
            q: [r.rot[0]!, r.rot[1]!, r.rot[2]!, r.rot[3]!],
        });
    }
    app.dispose();
    canvas.remove();
    return out;
}

const capsule = (position: Vec3, rotation: Quat, mass = 1): RigidBody =>
    new RigidBody({ shape: 'capsule', radius: R, halfHeight: H, mass, position, rotation });

/** Uma cápsula fixa deitada ao longo de x, com o centro a `R` do chão. */
function lyingBase(app: Application): void {
    app.world.insert(capsule([0, R, 0], aboutZ(Math.PI / 2), 0));
}

async function main(): Promise<void> {
    const insert = (app: Application, body: RigidBody): RigidBody => {
        app.world.insert(body);
        return body;
    };

    const lying = await run((app) => insert(app, capsule([0, 0.4, 0], aboutZ(Math.PI / 2))), 180);
    const rest = lying[lying.length - 1]!;
    const upright = Math.abs(rotate(rest.q, [0, 1, 0])[1]);
    log(
        `lying: a cápsula deitada pousou com o centro a ${(rest.p[1] * 100).toFixed(2)} cm (raio 10 cm), o eixo a ${(upright * 100).toFixed(1)} % da vertical`,
    );
    check(
        Math.abs(rest.p[1] - R) < 0.005,
        `lying: centro a ${(rest.p[1] * 100).toFixed(2)} cm (10 ± 0,5)`,
    );
    check(upright < 0.05, `lying: a cápsula não ficou deitada (${upright.toFixed(3)})`);

    const tipping = await run((app) => insert(app, capsule([0, 0.32, 0], aboutZ(0.2))), 360);
    const fallen = tipping[tipping.length - 1]!;
    const stood = Math.abs(rotate(fallen.q, [0, 1, 0])[1]);
    log(
        `tipping: a cápsula em pé, inclinada 0,2 rad, acabou com o centro a ${(fallen.p[1] * 100).toFixed(2)} cm e o eixo a ${(stood * 100).toFixed(1)} % da vertical`,
    );
    check(
        Math.abs(fallen.p[1] - R) < 0.01,
        `tipping: centro a ${(fallen.p[1] * 100).toFixed(2)} cm (10 ± 1)`,
    );
    check(stood < 0.1, `tipping: a cápsula não tombou (${stood.toFixed(3)})`);

    const rounded = await run(
        (app) =>
            insert(
                app,
                new RigidBody({
                    shape: 'box',
                    halfExtents: [0.1, 0.1, 0.1],
                    radius: 0.05,
                    mass: 1,
                    position: [0, 0.4, 0],
                }),
            ),
        180,
    );
    const sat = rounded[rounded.length - 1]!.p[1];
    log(
        `rounded: a caixa arredondada pousou com o centro a ${(sat * 100).toFixed(2)} cm (10 + 5 cm)`,
    );
    check(
        Math.abs(sat - 0.15) < 0.005,
        `rounded: centro a ${(sat * 100).toFixed(2)} cm (15 ± 0,5)`,
    );

    // A base fixa: o eixo de x = −H a x = +H, a y = R.
    const baseAxis: [Vec3, Vec3] = [
        [-H, R, 0],
        [H, R, 0],
    ];
    const rs = 0.08;
    const ball = await run((app) => {
        lyingBase(app);
        return insert(
            app,
            new RigidBody({ shape: 'sphere', radius: rs, mass: 1, position: [0.05, 0.6, 0.03] }),
        );
    }, 240);
    const ballGap = Math.min(...ball.map((s) => segmentDistance(s.p, s.p, ...baseAxis)));
    const ballEnd = ball[ball.length - 1]!.p[1];
    log(
        `sphere-on-capsule: a menor distância do centro da esfera ao eixo ${(ballGap * 100).toFixed(2)} cm (a soma dos raios: ${((R + rs) * 100).toFixed(0)} cm); acabou a ${(ballEnd * 100).toFixed(2)} cm do chão`,
    );
    check(
        ballGap > R + rs - 0.005,
        `sphere-on-capsule: a esfera entrou na cápsula (${(ballGap * 100).toFixed(2)} cm)`,
    );
    check(
        Math.abs(ballEnd - rs) < 0.01,
        `sphere-on-capsule: a esfera não acabou no chão (${(ballEnd * 100).toFixed(2)} cm)`,
    );

    const crossed = await run((app) => {
        lyingBase(app);
        // Atravessada: o eixo ao longo de z.
        return insert(app, capsule([0, 0.6, 0], aboutX(Math.PI / 2)));
    }, 240);
    const axisGap = Math.min(...crossed.map((s) => segmentDistance(...axisOf(s, H), ...baseAxis)));
    log(
        `capsule-on-capsule: a menor distância entre os eixos ${(axisGap * 100).toFixed(2)} cm (a soma dos raios: 20 cm)`,
    );
    check(
        axisGap > 2 * R - 0.005,
        `capsule-on-capsule: as cápsulas se atravessaram (${(axisGap * 100).toFixed(2)} cm)`,
    );

    const half = 0.1;
    const boxed = await run((app) => {
        lyingBase(app);
        return insert(
            app,
            new RigidBody({
                shape: 'box',
                halfExtents: [half, half, half],
                mass: 1,
                position: [0, 0.6, 0],
            }),
        );
    }, 120);
    // A caixa bate na cápsula, gira e escorrega para o lado: em nenhum quadro ela entra na cápsula (a profundidade do
    // contato mais fundo entre as duas, pela referência em 64 bits, na pose lida), e ela chega à cápsula (não passa ao
    // largo: o contato previsto a para antes do toque, e a leitura é por quadro).
    const base: PlacedShape = {
        kind: 'capsule',
        dims: [H, R, 0, 0],
        position: [0, R, 0],
        rotation: aboutZ(Math.PI / 2),
    };
    let deepest = -Infinity;
    for (const s of boxed) {
        const cube: PlacedShape = {
            kind: 'box',
            dims: [half, half, half, 0],
            position: s.p,
            rotation: s.q,
        };
        deepest = Math.max(deepest, ...shapePair(cube, base, 1).map((c) => c.depth));
    }
    log(
        `box-on-capsule: a caixa cai na cápsula deitada, gira e escorrega; a maior penetração entre as duas em ${boxed.length} quadros: ${(deepest * 100).toFixed(2)} cm`,
    );
    check(
        deepest > -0.03,
        `box-on-capsule: a caixa não tocou a cápsula (${(deepest * 100).toFixed(2)} cm)`,
    );
    check(
        deepest < 0.01,
        `box-on-capsule: a caixa entrou ${(deepest * 100).toFixed(2)} cm na cápsula`,
    );

    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('RIGIDSHAPES SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
