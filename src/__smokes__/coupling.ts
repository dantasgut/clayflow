// P7 — Smoke do acoplamento entre solvers: a reação de fluidos e corpos moles nos corpos rígidos.
//
// Os solvers de partículas empurram as suas partículas para fora dos colliders de corpo rígido e devolvem ao corpo o
// impulso oposto (`collider_react`); o `RigidReactionFlow` o aplica no fim da física do quadro.
//   - float-pbf, float-sph, float-mpm: um cubo de 20 cm com metade da densidade da água, pousado na superfície de um
//     tanque com o fluido já assentado, boia parado — não assenta no fundo nem é lançado; a fração submersa fica entre
//     25 e 65 % (50 % pela razão de densidades; as partículas ficam a um raio das faces e o cubo boia um pouco alto).
//   - sink: o mesmo cubo com o triplo da densidade da água vai ao fundo.
//   - soft-fem: uma esfera rígida de 2 kg solta sobre um cubo elástico (FEM) pousa em cima dele, afundando-o um pouco —
//     sem a reação, atravessava o cubo até o chão.
//   - soft-xpbd: uma esfera rígida solta sobre um pano (XPBD) preso pelas bordas é segurada pelo pano.
// Para rodar: `npm run smoke -- coupling [--query "case=float-pbf"]`. Resultado: `COUPLING SMOKE PASSED` ou `FAIL: …`.
import { Application, createScene, FluidBody, RigidBody, SoftBody } from 'clayflow/web';
import {
    FEMSchema,
    MPMFluidSchema,
    PBFSchema,
    SPHSchema,
    XPBDSoftSchema,
} from '../elements/physics/bodies/schemas';
import { readPool } from './support/extensionScenes';
import { block, ground, SPACING, tank } from './support/particleScenes';

function log(msg: string): void {
    console.log(`[coupling] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

const only = new URLSearchParams(location.search).get('case');
const wants = (name: string): boolean => only === null || only === name;

/** Meia aresta do cubo que boia (m) e a densidade da água (kg/m³). */
const HALF = 0.1;
const WATER = 1000;
/** Partículas de fluido: 30 cm de água no tanque de 1 m². */
const FLUID = 2400;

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
    return {
        app,
        close: () => {
            app.dispose();
            canvas.remove();
        },
    };
}

async function steps(app: Application, frames: number): Promise<void> {
    for (let i = 0; i < frames; i++) {
        app.step(1 / 60);
        if (i % 30 === 29) await new Promise((r) => setTimeout(r, 0));
    }
}

async function stateOf(app: Application, body: RigidBody): Promise<{ y: number; vy: number }> {
    const r = (await app.resources.read(body, 'body')) as { pos: number[]; vel: number[] };
    return { y: r.pos[1]!, vy: r.vel[1]! };
}

/** A altura da superfície do fluido longe do cubo: a mediana das 5 % partículas mais altas fora da coluna dele. */
function levelOf(f: Float32Array, stride: number, count: number): number {
    const ys: number[] = [];
    for (let i = 0; i < count; i++) {
        const [x, y, z] = [f[i * stride]!, f[i * stride + 1]!, f[i * stride + 2]!];
        if (Math.abs(x) < 2 * HALF && Math.abs(z) < 2 * HALF) continue;
        if (y > -1) ys.push(y);
    }
    ys.sort((a, b) => b - a);
    return ys[Math.floor(ys.length * 0.025)] ?? 0;
}

/**
 * Os três fluidos. `radius`: quanto a superfície do fluido fica acima do centro das partículas mais altas — o raio de
 * colisão das partículas do SPH e do PBF (meio espaçamento); no MPM o material é o da grade, sem raio.
 */
const FLUIDS = {
    pbf: { algorithm: 'PBF', schema: PBFSchema, radius: SPACING / 2 },
    sph: { algorithm: 'SPH', schema: SPHSchema, radius: SPACING / 2 },
    mpm: { algorithm: 'MPM', schema: MPMFluidSchema, radius: 0 },
} as const;

/**
 * O cubo de densidade `density` pousado na superfície do fluido já assentado no tanque: onde ele acaba, quanto ainda
 * se move (a média de 1 s) e o nível do fluido.
 */
async function drop(
    kind: keyof typeof FLUIDS,
    density: number,
    frames: number,
): Promise<{ y: number; drift: number; level: number }> {
    const { app, close } = await open();
    tank(app);
    const { algorithm, schema, radius } = FLUIDS[kind];
    const position = block(FLUID, SPACING, [-0.35, 0.05, -0.35], 7).flat();
    app.world.insert(new FluidBody({ algorithm, position }));
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 180);
    const settled = new Float32Array((await readPool(app, schema.name)).buffer);
    const surface = levelOf(settled, schema.stride / 4, FLUID) + radius;
    const cube = new RigidBody({
        shape: 'box',
        halfExtents: [HALF, HALF, HALF],
        mass: density * (2 * HALF) ** 3,
        position: [0, surface + HALF + 0.03, 0],
    });
    app.world.insert(cube);
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, frames - 60);
    const before = await stateOf(app, cube);
    await steps(app, 60);
    const { y } = await stateOf(app, cube);
    const f = new Float32Array((await readPool(app, schema.name)).buffer);
    const level = levelOf(f, schema.stride / 4, FLUID) + radius;
    close();
    return { y, drift: y - before.y, level };
}

async function main(): Promise<void> {
    for (const kind of ['pbf', 'sph', 'mpm'] as const) {
        if (!wants(`float-${kind}`)) continue;
        const { y, drift, level } = await drop(kind, 0.5 * WATER, 420);
        const submerged = (level - (y - HALF)) / (2 * HALF);
        log(
            `float-${kind}: o cubo de meia densidade com o centro a ${(y * 100).toFixed(1)} cm, movendo-se ${(drift * 100).toFixed(2)} cm em 1 s; o fluido a ${(level * 100).toFixed(1)} cm — ${(submerged * 100).toFixed(0)} % submerso (50 % pela razão de densidades)`,
        );
        check(
            y - HALF > 0.03,
            `float-${kind}: o cubo assentou no fundo (base a ${((y - HALF) * 100).toFixed(1)} cm)`,
        );
        check(
            y < level + 2 * HALF,
            `float-${kind}: o cubo foi lançado (centro a ${(y * 100).toFixed(1)} cm)`,
        );
        // As partículas ficam afastadas das faces do cubo (o raio delas; no SPH, o alcance da pressão da fronteira): com
        // 5 cm de espaçamento contra 20 cm de cubo, o corpo desloca mais do que o volume dele e boia mais alto que os 50 %.
        check(
            submerged > 0.25 && submerged < 0.65,
            `float-${kind}: ${(submerged * 100).toFixed(0)} % submerso (25 a 65)`,
        );
        check(
            Math.abs(drift) < 0.01,
            `float-${kind}: o cubo não assentou (${(drift * 100).toFixed(2)} cm em 1 s)`,
        );
    }
    if (wants('sink')) {
        const { y, level } = await drop('pbf', 3 * WATER, 300);
        log(
            `sink: o cubo com o triplo da densidade com a base a ${((y - HALF) * 100).toFixed(1)} cm do fundo (o fluido a ${(level * 100).toFixed(1)} cm)`,
        );
        check(
            y - HALF < 0.03,
            `sink: o cubo denso não foi ao fundo (base a ${((y - HALF) * 100).toFixed(1)} cm)`,
        );
    }
    if (wants('soft-fem')) {
        const { app, close } = await open();
        ground(app);
        const cells = 3;
        const h = 0.1;
        const side = cells + 1;
        const position: number[] = [];
        for (let z = 0; z < side; z++)
            for (let y = 0; y < side; y++)
                for (let x = 0; x < side; x++)
                    position.push((x - 1.5) * h, 0.06 + y * h, (z - 1.5) * h);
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
        app.world.insert(
            new SoftBody({
                algorithm: 'FEM',
                position,
                mass: 0.4,
                tetrahedra,
                elastic: { youngModulus: 50_000, poissonRatio: 0.3 },
            }),
        );
        await app.whenReady({ timeoutMs: 180_000 });
        const stride = FEMSchema.stride / 4;
        // O topo do cubo embaixo da esfera: os quatro nós centrais da face de cima.
        const top = async (): Promise<number> => {
            const f = new Float32Array((await readPool(app, FEMSchema.name)).buffer);
            let sum = 0;
            for (const [x, z] of [
                [1, 1],
                [2, 1],
                [1, 2],
                [2, 2],
            ] as const)
                sum += f[id(x, cells, z) * stride + 1]! / 4;
            return sum;
        };
        // O cubo assenta sozinho; a esfera é solta 10 cm acima do topo dele.
        await steps(app, 90);
        const before = await top();
        const ball = new RigidBody({
            shape: 'sphere',
            radius: 0.1,
            mass: 2,
            position: [0, before + 0.05 + 0.1 + 0.1, 0],
        });
        app.world.insert(ball);
        await app.whenReady({ timeoutMs: 180_000 });
        await steps(app, 240);
        const early = await stateOf(app, ball);
        await steps(app, 60);
        const { y } = await stateOf(app, ball);
        const drift = y - early.y;
        const center = await top();
        log(
            `soft-fem: a esfera de 2 kg com o centro a ${(y * 100).toFixed(1)} cm, movendo-se ${(drift * 100).toFixed(2)} cm em 1 s; o topo do cubo elástico embaixo dela desceu de ${(before * 100).toFixed(2)} para ${(center * 100).toFixed(2)} cm`,
        );
        check(
            y > 0.3,
            `soft-fem: a esfera atravessou o cubo (centro a ${(y * 100).toFixed(1)} cm)`,
        );
        check(y < 0.6, `soft-fem: a esfera não pousou (centro a ${(y * 100).toFixed(1)} cm)`);
        check(
            Math.abs(drift) < 0.02,
            `soft-fem: a esfera não assentou (${(drift * 100).toFixed(2)} cm/s)`,
        );
        check(center < before - 0.001, 'soft-fem: o cubo não afundou embaixo da esfera');
        close();
    }
    if (wants('soft-xpbd')) {
        const { app, close } = await open();
        ground(app);
        const n = 17;
        const s = 0.04;
        const position: number[] = [];
        const mass: number[] = [];
        const a: number[] = [];
        const b: number[] = [];
        const rest: number[] = [];
        const at = (x: number, z: number): number => x + n * z;
        for (let z = 0; z < n; z++)
            for (let x = 0; x < n; x++) {
                position.push((x - (n - 1) / 2) * s, 0.8, (z - (n - 1) / 2) * s);
                // Preso pelas bordas.
                mass.push(x === 0 || z === 0 || x === n - 1 || z === n - 1 ? 0 : 0.01);
                const link = (to: number, length: number): void => {
                    a.push(at(x, z));
                    b.push(to);
                    rest.push(length);
                };
                if (x + 1 < n) link(at(x + 1, z), s);
                if (z + 1 < n) link(at(x, z + 1), s);
                if (x + 1 < n && z + 1 < n) link(at(x + 1, z + 1), s * Math.SQRT2);
            }
        app.world.insert(
            new SoftBody({
                algorithm: 'XPBD',
                position,
                mass,
                edges: { a, b, restLength: rest, compliance: 1e-4 },
            }),
        );
        const ball = new RigidBody({
            shape: 'sphere',
            radius: 0.1,
            mass: 0.5,
            position: [0, 1.1, 0],
        });
        app.world.insert(ball);
        await app.whenReady({ timeoutMs: 180_000 });
        await steps(app, 300);
        const early = await stateOf(app, ball);
        await steps(app, 60);
        const { y } = await stateOf(app, ball);
        const drift = y - early.y;
        const f = new Float32Array((await readPool(app, XPBDSoftSchema.name)).buffer);
        const stride = XPBDSoftSchema.stride / 4;
        const middle = f[at((n - 1) / 2, (n - 1) / 2) * stride + 1]!;
        log(
            `soft-xpbd: a esfera de 0,5 kg com o centro a ${(y * 100).toFixed(1)} cm, movendo-se ${(drift * 100).toFixed(2)} cm em 1 s; o meio do pano a ${(middle * 100).toFixed(1)} cm (as bordas presas a 80)`,
        );
        check(
            y > 0.5,
            `soft-xpbd: a esfera atravessou o pano (centro a ${(y * 100).toFixed(1)} cm)`,
        );
        check(
            y < 0.95,
            `soft-xpbd: a esfera não pousou no pano (centro a ${(y * 100).toFixed(1)} cm)`,
        );
        check(middle < 0.79, 'soft-xpbd: o pano não cedeu embaixo da esfera');
        check(
            Math.abs(drift) < 0.01,
            `soft-xpbd: a esfera não assentou (${(drift * 100).toFixed(2)} cm em 1 s)`,
        );
        close();
    }
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('COUPLING SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
