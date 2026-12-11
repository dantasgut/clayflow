// P2 — Smoke do colisor de malha (`MeshCollider`): o campo de distância assado dos triângulos, com que todos os solvers
// colidem pelo caminho dos colisores de superfície.
//
// A malha é uma bacia de 28 triângulos (um bloco de 1 m × 60 cm × 1 m com uma cavidade de 80 cm aberta em cima, o
// fundo dela a 20 cm), sem chão por baixo: uma superfície fechada e côncava.
//   - rigid: uma esfera rígida de 8 cm de raio pousa no fundo (o centro a 28 cm ± 1 cm) e não atravessa.
//   - capsule: uma cápsula deitada pousa no fundo (o centro a 20 cm + o raio ± 1 cm).
//   - fluid: um bloco de fluido (PBF) cai na bacia: nenhuma partícula sai pelo fundo nem pelas paredes.
//   - open: a malha aberta (um retângulo só, `closed: false`) numa entidade deslocada segura a esfera pelo lado da frente.
//   - moving: a mesma malha sobe 50 cm, movida a cada quadro, e a esfera sobe com ela (só a transformação do campo é refeita).
//   - soft: um cubo elástico (FEM com tetraedros) pousa no fundo: a base dos nós a 20 cm + o raio do nó ± 1,5 cm.
// Para rodar: `npm run smoke -- meshCollider`. Resultado: `MESHCOLLIDER SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    createScene,
    FluidBody,
    MeshCollider,
    RigidBody,
    SoftBody,
    Transform,
} from 'clayflow/web';
import { FEMSchema, PBFSchema } from '../elements/physics/bodies/schemas';
import { readPool } from './support/extensionScenes';
import { block, gravity, SPACING } from './support/particleScenes';

function log(msg: string): void {
    console.log(`[meshCollider] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

const TOP = 0.2;
const HALF = 0.5;
/** Partículas de fluido: um bloco de 6 de lado, que enche a cavidade até menos da metade. */
const FLUID = 216;
/** Meia largura da cavidade da bacia. */
const INNER = 0.4;
/** Altura da borda da bacia. */
const RIM = 0.6;

/** Um retângulo (dois triângulos) de cantos `a, b, c, d` em volta, virado para `out`. */
function quad(
    a: readonly number[],
    b: readonly number[],
    c: readonly number[],
    d: readonly number[],
    out: readonly number[],
): number[] {
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const n = [
        u[1]! * v[2]! - u[2]! * v[1]!,
        u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!,
    ];
    const front = n[0]! * out[0]! + n[1]! * out[1]! + n[2]! * out[2]! > 0;
    return front ? [...a, ...b, ...c, ...a, ...c, ...d] : [...a, ...c, ...b, ...a, ...d, ...c];
}

/**
 * A bacia: um bloco de `±HALF` por `RIM` de altura, com uma cavidade de `±INNER` aberta em cima e o fundo em `TOP`.
 * Uma só superfície fechada (28 triângulos), côncava.
 */
function basinTriangles(): number[] {
    const o = HALF;
    const i = INNER;
    const t: number[] = [];
    // O fundo de fora e as quatro paredes de fora.
    t.push(...quad([-o, 0, -o], [o, 0, -o], [o, 0, o], [-o, 0, o], [0, -1, 0]));
    for (const [sx, sz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
    ] as const) {
        // A parede do lado (sx, sz): os dois cantos dela, de baixo até a borda.
        const ax = sx !== 0 ? sx : -1;
        const az = sz !== 0 ? sz : -1;
        const bx = sx !== 0 ? sx : 1;
        const bz = sz !== 0 ? sz : 1;
        t.push(
            ...quad(
                [ax * o, 0, az * o],
                [bx * o, 0, bz * o],
                [bx * o, RIM, bz * o],
                [ax * o, RIM, az * o],
                [sx, 0, sz],
            ),
            // A parede de dentro, virada para a cavidade.
            ...quad(
                [ax * i, TOP, az * i],
                [bx * i, TOP, bz * i],
                [bx * i, RIM, bz * i],
                [ax * i, RIM, az * i],
                [-sx, 0, -sz],
            ),
            // A borda de cima, entre a parede de fora e a de dentro.
            ...quad(
                [ax * o, RIM, az * o],
                [bx * o, RIM, bz * o],
                [bx * i, RIM, bz * i],
                [ax * i, RIM, az * i],
                [0, 1, 0],
            ),
        );
    }
    // O fundo da cavidade.
    t.push(...quad([-i, TOP, -i], [i, TOP, -i], [i, TOP, i], [-i, TOP, i], [0, 1, 0]));
    return t;
}

async function open(
    mesh: () => MeshCollider = () =>
        new MeshCollider({ triangles: basinTriangles() }).add(new Transform()),
): Promise<{ app: Application; close: () => void }> {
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
    gravity(app);
    app.world.insert(mesh());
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

async function heightOf(app: Application, body: RigidBody): Promise<number> {
    const r = (await app.resources.read(body, 'body')) as { pos: number[] };
    return r.pos[1]!;
}

async function main(): Promise<void> {
    {
        const { app, close } = await open();
        const ball = new RigidBody({
            shape: 'sphere',
            radius: 0.08,
            mass: 1,
            position: [0.1, 0.6, 0],
        });
        const pill = new RigidBody({
            shape: 'capsule',
            radius: 0.06,
            halfHeight: 0.12,
            mass: 1,
            position: [-0.2, 0.6, 0.1],
            rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
        });
        app.world.insert(ball);
        app.world.insert(pill);
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 240);
        const [yb, yp] = [await heightOf(app, ball), await heightOf(app, pill)];
        log(
            `rigid: a esfera pousou com o centro a ${(yb * 100).toFixed(2)} cm (o fundo a 20 cm mais o raio de 8); capsule: a cápsula a ${(yp * 100).toFixed(2)} cm (20 + 6)`,
        );
        check(
            Math.abs(yb - (TOP + 0.08)) < 0.01,
            `rigid: centro a ${(yb * 100).toFixed(2)} cm (28 ± 1)`,
        );
        check(
            Math.abs(yp - (TOP + 0.06)) < 0.01,
            `capsule: centro a ${(yp * 100).toFixed(2)} cm (26 ± 1)`,
        );
        close();
    }
    {
        const { app, close } = await open();
        const position = block(
            FLUID,
            SPACING,
            [-2.5 * SPACING, TOP + 0.1, -2.5 * SPACING],
            5,
        ).flat();
        app.world.insert(new FluidBody({ algorithm: 'PBF', position }));
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 180);
        const f = new Float32Array((await readPool(app, PBFSchema.name)).buffer);
        const stride = PBFSchema.stride / 4;
        let out = 0;
        let lowest = Infinity;
        for (let i = 0; i < FLUID; i++) {
            const [x, y, z] = [f[i * stride]!, f[i * stride + 1]!, f[i * stride + 2]!];
            lowest = Math.min(lowest, y);
            // Dentro da cavidade: acima do fundo e entre as paredes (1 cm de tolerância).
            if (y < TOP - 0.01 || Math.abs(x) > INNER + 0.01 || Math.abs(z) > INNER + 0.01) out++;
        }
        log(
            `fluid: a partícula mais baixa a ${(lowest * 100).toFixed(2)} cm (o fundo da bacia a 20 cm); ${out} de ${FLUID} fora da cavidade`,
        );
        check(out === 0, `fluid: ${out} partículas saíram da bacia (pelo fundo ou pelas paredes)`);
        close();
    }
    {
        const { app, close } = await open();
        const cells = 3;
        const h = 0.1;
        const side = cells + 1;
        const position: number[] = [];
        for (let z = 0; z < side; z++)
            for (let y = 0; y < side; y++)
                for (let x = 0; x < side; x++)
                    position.push((x - 1.5) * h, TOP + 0.15 + y * h, (z - 1.5) * h);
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
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 240);
        const f = new Float32Array((await readPool(app, FEMSchema.name)).buffer);
        const stride = FEMSchema.stride / 4;
        let base = 0;
        for (let z = 0; z < side; z++)
            for (let x = 0; x < side; x++) base += f[id(x, 0, z) * stride + 1]! / (side * side);
        // O raio de colisão dos nós do FEM é 5 cm.
        log(
            `soft: a base do cubo elástico a ${(base * 100).toFixed(2)} cm (o fundo a 20 cm mais o raio do nó, 5)`,
        );
        check(
            Math.abs(base - (TOP + 0.05)) < 0.015,
            `soft: base a ${(base * 100).toFixed(2)} cm (25 ± 1,5)`,
        );
        close();
    }
    {
        // A malha aberta (um só retângulo, sem dentro nem fora) e fora da origem: a entidade 3 m ao lado e 1 m acima.
        const place = new Transform({ position: [3, 1, 0, 1] });
        const { app, close } = await open(() =>
            new MeshCollider({
                triangles: quad(
                    [-HALF, TOP, -HALF],
                    [HALF, TOP, -HALF],
                    [HALF, TOP, HALF],
                    [-HALF, TOP, HALF],
                    [0, 1, 0],
                ),
                closed: false,
            }).add(place),
        );
        const ball = new RigidBody({
            shape: 'sphere',
            radius: 0.08,
            mass: 1,
            position: [3.1, 1.6, 0],
        });
        app.world.insert(ball);
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 240);
        const y = await heightOf(app, ball);
        log(
            `open: a esfera pousou no retângulo deslocado com o centro a ${(y * 100).toFixed(2)} cm (100 + 20 + o raio de 8)`,
        );
        check(
            Math.abs(y - (1 + TOP + 0.08)) < 0.01,
            `open: centro a ${(y * 100).toFixed(2)} cm (128 ± 1)`,
        );
        // A malha sobe 50 cm em 2 s (a entidade movida a cada quadro) e para: a esfera sobe com ela.
        for (let i = 1; i <= 120; i++) {
            place.data.position = [3, 1 + (0.5 * i) / 120, 0, 1];
            app.step(1 / 60);
            if (i % 30 === 0) await new Promise((r) => setTimeout(r, 0));
        }
        await steps(app, 60);
        const lifted = await heightOf(app, ball);
        log(
            `moving: a malha subiu 50 cm e a esfera foi junto, o centro a ${(lifted * 100).toFixed(2)} cm (150 + 20 + 8)`,
        );
        check(
            Math.abs(lifted - (1.5 + TOP + 0.08)) < 0.015,
            `moving: centro a ${(lifted * 100).toFixed(2)} cm (178 ± 1,5)`,
        );
        close();
    }
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('MESHCOLLIDER SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
