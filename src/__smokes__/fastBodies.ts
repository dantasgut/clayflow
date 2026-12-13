// Spec 046, fase F — Smoke do contato contínuo: nada atravessa por ser rápido ou fino (US3, FR-010).
//
// Pelo caminho de autoria, sem gravidade (salvo nos corpos moles):
//   - projectile: uma esfera de 5 cm e uma caixa de 10 cm lançadas a 20, 100 e 400 m/s contra uma parede de 1 cm a 2 m —
//     a 400 m/s o corpo anda 6,7 m num quadro. Nenhum passa da parede.
//   - spinner: uma prancha de 1 m girando a 80 rad/s e andando a 10 m/s contra a mesma parede: nenhum canto dela passa.
//   - jet-pbf, jet-sph, jet-mpm: um bloco de 64 partículas de fluido a 60 m/s (1 m por quadro) contra uma placa de 1 cm:
//     nenhuma passa.
//   - drop-xpbd, drop-fem: um corpo mole solto sob gravidade de 1 500 m/s² sobre uma placa horizontal de 1 cm (chega a
//     mais de 50 m/s): nenhuma partícula passa por baixo dela.
// Para rodar: `npm run smoke -- fastBodies [--query "case=jet-sph"]`. Resultado: `FASTBODIES SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    createScene,
    FluidBody,
    GravityField,
    LCPSchema,
    RigidBody,
    SoftBody,
} from 'clayflow/web';
import {
    FEMSchema,
    MPMFluidSchema,
    PBFSchema,
    SPHSchema,
    XPBDSoftSchema,
} from '../elements/physics/bodies/schemas';
import { readPool } from './support/extensionScenes';
import { block, SPACING } from './support/particleScenes';

const failures: string[] = [];
const wanted = new URLSearchParams(location.search).get('case');
const wants = (name: string): boolean => wanted === null || wanted === name;

function log(msg: string): void {
    console.log(`[fastBodies] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

/** A parede: 1 cm de espessura, a face da frente em `WALL − THICK`. */
const WALL = 2;
const THICK = 0.005;
const F = LCPSchema.stride / 4;

async function open(gravity: number): Promise<{ app: Application; close: () => void }> {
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
    app.world.insert(new GravityField({ acceleration: [0, -gravity, 0, 0] }));
    return {
        app,
        close: () => {
            app.dispose();
            canvas.remove();
        },
    };
}

/** A parede fina, de pé, com a face da frente virada para −x. */
function wall(app: Application, x: number): void {
    app.world.insert(
        new RigidBody({ shape: 'box', mass: 0, halfExtents: [THICK, 1, 1], position: [x, 1, 0] }),
    );
}

async function bodies(app: Application): Promise<Float32Array> {
    return new Float32Array((await readPool(app, 'LCPSchema')).buffer);
}

/** O corpo de `slot` (depois da parede): o x do centro e os cantos de uma caixa `half` pela rotação dele. */
function cornersX(
    f: Float32Array,
    slot: number,
    half: readonly [number, number, number],
): number[] {
    const b = slot * F;
    const [qx, qy, qz, qw] = [f[b + 12]!, f[b + 13]!, f[b + 14]!, f[b + 15]!];
    // A linha x da matriz de rotação.
    const r = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qw * qz), 2 * (qx * qz + qw * qy)];
    const out: number[] = [];
    for (const sx of [-1, 1])
        for (const sy of [-1, 1])
            for (const sz of [-1, 1])
                out.push(
                    f[b]! + r[0]! * sx * half[0] + r[1]! * sy * half[1] + r[2]! * sz * half[2],
                );
    return out;
}

async function caseProjectile(): Promise<void> {
    for (const speed of [20, 100, 400]) {
        for (const shape of ['sphere', 'box'] as const) {
            const { app, close } = await open(0);
            wall(app, WALL);
            const body = new RigidBody(
                shape === 'sphere'
                    ? { shape, radius: 0.05, mass: 1, position: [0, 1, 0] }
                    : { shape, halfExtents: [0.05, 0.05, 0.05], mass: 1, position: [0, 1, 0] },
            );
            (body.data as { vel: number[] }).vel = [speed, 0, 0, 0];
            app.world.insert(body);
            await app.whenReady({ timeoutMs: 180_000 });
            app.step(1 / 60, 30);
            const f = await bodies(app);
            const front = Math.max(...cornersX(f, 1, [0.05, 0.05, 0.05]));
            log(
                `projectile: ${shape} a ${speed} m/s — a frente dele em x = ${front.toFixed(4)} m depois de 0,5 s (a parede começa em ${(WALL - THICK).toFixed(3)})`,
            );
            check(
                front < WALL - THICK + 0.01,
                `projectile: ${shape} a ${speed} m/s passou da parede (frente em ${front.toFixed(4)} m)`,
            );
            close();
        }
    }
}

/**
 * Uma prancha de 1 m girando a 80 rad/s em volta do eixo vertical (a ponta anda 40 m/s, 0,67 m num quadro), o centro a
 * `distance` da parede e andando a `speed` para ela: o canto mais adiante, lido a cada quadro por 0,2 s, não passa da
 * face da frente da parede.
 */
async function spin(
    distance: number,
    speed: number,
    omega: number,
): Promise<{ worst: number; spin: number; finite: boolean }> {
    const { app, close } = await open(0);
    wall(app, distance + THICK);
    const half = [0.5, 0.01, 0.05] as const;
    // Começa ao longo de z (paralela à parede): a ponta a chega girando.
    const plank = new RigidBody({
        shape: 'box',
        halfExtents: [...half],
        mass: 2,
        position: [0, 1, 0],
        rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
    });
    const data = plank.data as { vel: number[]; omega: number[] };
    data.vel = [speed, 0, 0, 0];
    data.omega = [0, omega, 0, 0];
    app.world.insert(plank);
    await app.whenReady({ timeoutMs: 180_000 });
    let worst = -Infinity;
    let f = await bodies(app);
    for (let k = 0; k < 12; k++) {
        app.step(1 / 60, 1);
        f = await bodies(app);
        worst = Math.max(worst, ...cornersX(f, 1, half));
    }
    close();
    return {
        worst,
        spin: f[F + 9]!,
        finite: Array.from(f.subarray(F, F + 16)).every(Number.isFinite),
    };
}

/**
 * O projétil que passa raspando: a esfera de 5 cm a 400 m/s com a base 2 cm acima do topo da parede. Ela segue (não há
 * contato), sem ser parada por um contato que só existia na pose do começo do passo.
 */
async function caseGraze(): Promise<void> {
    const { app, close } = await open(0);
    wall(app, WALL);
    const body = new RigidBody({
        shape: 'sphere',
        radius: 0.05,
        mass: 1,
        position: [0, 2 + 0.05 + 0.02, 0],
    });
    (body.data as { vel: number[] }).vel = [400, 0, 0, 0];
    app.world.insert(body);
    await app.whenReady({ timeoutMs: 180_000 });
    app.step(1 / 60, 3);
    const f = await bodies(app);
    const [x, vx] = [f[F]!, f[F + 4]!];
    log(
        `graze: a esfera a 400 m/s raspando 2 cm acima da parede — em x = ${x.toFixed(3)} m depois de 3 quadros, a ${vx.toFixed(1)} m/s`,
    );
    check(
        x > WALL + 1 && vx > 390,
        `graze: a esfera foi parada sem tocar a parede (x = ${x.toFixed(3)}, ${vx.toFixed(1)} m/s)`,
    );
    close();
}

async function caseSpinner(): Promise<void> {
    for (const omega of [80, 600]) await spinAt(omega);
}

async function spinAt(omega: number): Promise<void> {
    // Sem parede ao alcance: o giro só perde o amortecimento (a referência do que é "a parede não segurou").
    const free = await spin(100, 0, omega);
    log(
        `spinner: a ${omega} rad/s sem parede, o giro depois de 0,2 s é ${free.spin.toFixed(2)} rad/s`,
    );
    check(free.finite, `spinner: a ${omega} rad/s sem parede, o corpo virou NaN`);
    // Andando para a parede (o contato preditivo do começo do passo a vê) e parada com a ponta varrendo a parede (o
    // ponto mais perto no começo do passo é o meio da prancha, não a ponta que bate).
    for (const [distance, speed] of [
        [1.5, 10],
        [0.4, 0],
    ] as const) {
        const r = await spin(distance, speed, omega);
        log(
            `spinner: a prancha girando a ${omega} rad/s com o centro a ${distance} m da parede, andando a ${speed} m/s — o canto mais adiante, quadro a quadro, em x = ${r.worst.toFixed(4)} m (a parede começa em ${distance.toFixed(3)}); o giro depois de 0,2 s, ${r.spin.toFixed(2)} rad/s`,
        );
        check(r.finite, `spinner: a ${distance} m e ${speed} m/s, o corpo virou NaN`);
        check(
            r.worst < distance + 0.01,
            `spinner: a ${distance} m e ${speed} m/s, um canto da prancha passou da parede (${r.worst.toFixed(4)} m)`,
        );
        // A ponta bate na parede: o giro não segue o de sem parede (a prancha que atravessa gira como se nada houvesse).
        check(
            Math.abs(r.spin - free.spin) > 0.2 * Math.abs(free.spin),
            `spinner: a ${distance} m e ${speed} m/s, o giro seguiu como sem parede (${r.spin.toFixed(2)} contra ${free.spin.toFixed(2)} rad/s) — a prancha atravessou`,
        );
    }
}

const JETS = {
    pbf: { algorithm: 'PBF', schema: PBFSchema },
    sph: { algorithm: 'SPH', schema: SPHSchema },
    mpm: { algorithm: 'MPM', schema: MPMFluidSchema },
} as const;

async function caseJet(kind: keyof typeof JETS): Promise<void> {
    const { app, close } = await open(0);
    const plate = 1;
    wall(app, plate);
    const { algorithm, schema } = JETS[kind];
    const count = 64;
    const position = block(count, SPACING, [0.1, 0.9, -0.1], 5).flat();
    const velocity = Array.from({ length: count }, () => [60, 0, 0]).flat();
    app.world.insert(new FluidBody({ algorithm, position, velocity }));
    await app.whenReady({ timeoutMs: 180_000 });
    app.step(1 / 60, 30);
    const f = new Float32Array((await readPool(app, schema.name)).buffer);
    const stride = schema.stride / 4;
    let through = 0;
    let front = -Infinity;
    for (let i = 0; i < count; i++) {
        const x = f[i * stride]!;
        if (!Number.isFinite(x)) continue;
        front = Math.max(front, x);
        if (x > plate) through++;
    }
    log(
        `jet-${kind}: ${through} de ${count} partículas a 60 m/s passaram da placa de 1 cm; a mais adiante em x = ${front.toFixed(4)} m (a placa começa em ${(plate - THICK).toFixed(3)})`,
    );
    check(through === 0, `jet-${kind}: ${through} partículas atravessaram a placa`);
    close();
}

/** Um cubo de partículas `side`³ com espaçamento `h`, a base em `y`: posições e as arestas entre vizinhas. */
function lattice(side: number, h: number, y: number) {
    const position: number[] = [];
    for (let z = 0; z < side; z++)
        for (let yy = 0; yy < side; yy++)
            for (let x = 0; x < side; x++)
                position.push((x - (side - 1) / 2) * h, y + yy * h, (z - (side - 1) / 2) * h);
    const id = (x: number, yy: number, z: number): number => x + side * (yy + side * z);
    const a: number[] = [];
    const b: number[] = [];
    const tetrahedra: number[] = [];
    const cells = side - 1;
    for (let z = 0; z < side; z++)
        for (let yy = 0; yy < side; yy++)
            for (let x = 0; x < side; x++) {
                if (x < cells) {
                    a.push(id(x, yy, z));
                    b.push(id(x + 1, yy, z));
                }
                if (yy < cells) {
                    a.push(id(x, yy, z));
                    b.push(id(x, yy + 1, z));
                }
                if (z < cells) {
                    a.push(id(x, yy, z));
                    b.push(id(x, yy, z + 1));
                }
                if (x < cells && yy < cells && z < cells)
                    for (const order of [
                        [0, 1, 2],
                        [0, 2, 1],
                        [1, 0, 2],
                        [1, 2, 0],
                        [2, 0, 1],
                        [2, 1, 0],
                    ]) {
                        const p = [x, yy, z];
                        tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                        for (const axis of order) {
                            p[axis]!++;
                            tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                        }
                    }
            }
    return { position, a, b, tetrahedra };
}

async function caseDrop(algorithm: 'XPBD' | 'FEM'): Promise<void> {
    const { app, close } = await open(1500);
    // A placa horizontal de 1 cm com o topo em y = 0, e um chão bem abaixo para o que passar.
    app.world.insert(
        new RigidBody({
            shape: 'box',
            mass: 0,
            halfExtents: [1, THICK, 1],
            position: [0, -THICK, 0],
        }),
    );
    app.world.insert(
        new RigidBody({ shape: 'box', mass: 0, halfExtents: [4, 0.5, 4], position: [0, -3.5, 0] }),
    );
    const side = 4;
    const cube = lattice(side, 0.1, 1);
    app.world.insert(
        algorithm === 'XPBD'
            ? new SoftBody({
                  algorithm,
                  position: cube.position,
                  mass: 0.5,
                  edges: { a: cube.a, b: cube.b, compliance: 1e-6 },
              })
            : new SoftBody({
                  algorithm,
                  position: cube.position,
                  mass: 0.5,
                  tetrahedra: cube.tetrahedra,
                  elastic: { youngModulus: 200_000, poissonRatio: 0.3 },
              }),
    );
    await app.whenReady({ timeoutMs: 180_000 });
    const schema = algorithm === 'XPBD' ? XPBDSoftSchema : FEMSchema;
    const stride = schema.stride / 4;
    const count = side ** 3;
    let lowest = Infinity;
    let below = 0;
    for (let k = 0; k < 6; k++) {
        app.step(1 / 60, 5);
        const f = new Float32Array((await readPool(app, schema.name)).buffer);
        below = 0;
        for (let i = 0; i < count; i++) {
            const y = f[i * stride + 1]!;
            lowest = Math.min(lowest, y);
            if (y < -2 * THICK) below++;
        }
    }
    const speed = Math.sqrt(2 * 1500 * 1);
    log(
        `drop-${algorithm.toLowerCase()}: o cubo mole chegou a ~${speed.toFixed(0)} m/s na placa de 1 cm; ${below} de ${count} partículas abaixo dela no fim, a mais baixa em y = ${lowest.toFixed(4)} m`,
    );
    check(below === 0, `drop-${algorithm.toLowerCase()}: ${below} partículas atravessaram a placa`);
    check(
        lowest > -2 * THICK - 0.01,
        `drop-${algorithm.toLowerCase()}: partícula passou da placa (y = ${lowest.toFixed(4)})`,
    );
    close();
}

async function main(): Promise<void> {
    if (wants('projectile')) await caseProjectile();
    if (wants('graze')) await caseGraze();
    if (wants('spinner')) await caseSpinner();
    for (const kind of ['pbf', 'sph', 'mpm'] as const)
        if (wants(`jet-${kind}`)) await caseJet(kind);
    if (wants('drop-xpbd')) await caseDrop('XPBD');
    if (wants('drop-fem')) await caseDrop('FEM');
    if (failures.length > 0) {
        for (const f of failures) log(`  ✗ ${f}`);
        throw new Error(`${failures.length} verificações falharam`);
    }
    log('FASTBODIES SMOKE PASSED');
}

main().catch((err: unknown) => {
    console.error('[fastBodies] FATAL:', err);
    const msg = err instanceof Error ? err.message : String(err);
    log(`FAIL: ${msg}`);
});
