// P1 — Smoke do solve elástico do FEM (o corpo de elementos finitos com tetraedros).
//
//   - rest: um cubo de gelatina de 40 cm (5 × 5 × 5 nós, 384 tetraedros; 1000 kg/m³, E = 50 kPa, ν = 0,3) pousado no
//     chão sob a gravidade, 4 s: ele se sustenta — a altura cai entre 0,3 e 3 vezes o afundamento de uma coluna elástica
//     sob o próprio peso (ρ·g·H²/(2E) = 1,57 cm), os lados seguem com 40 cm ± 10 %, o volume muda menos de 10 % e ele
//     para (velocidade média < 5 cm/s). Os mesmos nós sem os tetraedros desabam (altura < 10 cm): a força é do solve.
//   - drop: o mesmo cubo solto de 30 cm de altura: quica, e em 10 s está pousado com a mesma forma do `rest` (± 2 cm)
//     — o atrito do chão prende a base e a vibração só se dissipa pelo amortecimento do material.
// Para rodar: `npm run smoke -- femElastic`. Resultado: `FEMELASTIC SMOKE PASSED` ou `FAIL: …`.
import { Application, createScene, EnergyMeter, SoftBody } from 'clayflow/web';
import { FEMSchema } from '../elements/physics/bodies/schemas';
import { readPool } from './support/extensionScenes';
import { ground } from './support/particleScenes';

function log(msg: string): void {
    console.log(`[femElastic] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

const CELLS = 4;
const H = 0.1;
const SIDE = CELLS * H;
const DENSITY = 1000;
const YOUNG = 50_000;
const POISSON = 0.3;
/** O raio de colisão dos nós do FEM (o chão segura o centro do nó a essa altura). */
const NODE_RADIUS = 0.05;
const NODE_F32 = FEMSchema.stride / 4;

/** O cubo em nós e tetraedros (seis por célula, a divisão de Kuhn), com a base a `lift` m do chão. */
function cube(lift: number): { position: number[]; tetrahedra: number[] } {
    const side = CELLS + 1;
    const position: number[] = [];
    for (let z = 0; z < side; z++)
        for (let y = 0; y < side; y++)
            for (let x = 0; x < side; x++)
                position.push(x * H - SIDE / 2, NODE_RADIUS + lift + y * H, z * H - SIDE / 2);
    const id = (x: number, y: number, z: number): number => x + side * (y + side * z);
    const orders = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
    const tetrahedra: number[] = [];
    for (let z = 0; z < CELLS; z++)
        for (let y = 0; y < CELLS; y++)
            for (let x = 0; x < CELLS; x++)
                for (const order of orders) {
                    const p = [x, y, z];
                    tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    for (const axis of order) {
                        p[axis]!++;
                        tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    }
                }
    return { position, tetrahedra };
}

interface Shape {
    readonly height: number;
    readonly width: number;
    readonly depth: number;
    readonly speed: number;
    readonly finite: boolean;
    /** A energia elástica do corpo na série de energia (J). */
    readonly elastic: number;
}

/** Simula `frames` quadros e mede o corpo: a altura (a média do topo menos a da base), os lados e a velocidade média. */
async function run(lift: number, elastic: boolean, frames: number): Promise<Shape> {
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
    const { position, tetrahedra } = cube(lift);
    const nodes = position.length / 3;
    app.world.insert(new EnergyMeter());
    const body = new SoftBody({
        algorithm: 'FEM',
        position,
        mass: (DENSITY * SIDE ** 3) / nodes,
        ...(elastic ? { tetrahedra, elastic: { youngModulus: YOUNG, poissonRatio: POISSON } } : {}),
    });
    app.world.insert(body);
    await app.whenReady({ timeoutMs: 120_000 });
    for (let i = 0; i < frames; i++) {
        app.step(1 / 60);
        if (i % 30 === 29) await new Promise((r) => setTimeout(r, 0));
    }
    const f = new Float32Array((await readPool(app, FEMSchema.name)).buffer);
    const side = CELLS + 1;
    const mean = (pick: (x: number, y: number, z: number) => boolean, axis: number): number => {
        let sum = 0;
        let n = 0;
        for (let z = 0; z < side; z++)
            for (let y = 0; y < side; y++)
                for (let x = 0; x < side; x++) {
                    if (!pick(x, y, z)) continue;
                    sum += f[(x + side * (y + side * z)) * NODE_F32 + axis]!;
                    n++;
                }
        return sum / n;
    };
    let speed = 0;
    let finite = true;
    for (let i = 0; i < nodes; i++) {
        const o = i * NODE_F32;
        for (let k = 0; k < 3; k++) if (!Number.isFinite(f[o + k]!)) finite = false;
        speed += Math.hypot(f[o + 8]!, f[o + 9]!, f[o + 10]!) / nodes;
    }
    const energy = (await app.resources.read(body, 'energy')) as { elastic?: number } | undefined;
    app.dispose();
    canvas.remove();
    return {
        elastic: energy?.elastic ?? NaN,
        height: mean((_x, y) => y === CELLS, 1) - mean((_x, y) => y === 0, 1),
        width: mean((x) => x === CELLS, 0) - mean((x) => x === 0, 0),
        depth: mean((_x, _y, z) => z === CELLS, 2) - mean((_x, _y, z) => z === 0, 2),
        speed,
        finite,
    };
}

async function main(): Promise<void> {
    const sag = (DENSITY * 9.81 * SIDE * SIDE) / (2 * YOUNG);
    const rest = await run(0.002, true, 240);
    const drop = SIDE - rest.height;
    const volume = (rest.height * rest.width * rest.depth) / SIDE ** 3;
    log(
        `rest: altura ${(rest.height * 100).toFixed(2)} cm (afundou ${(drop * 100).toFixed(2)} cm; a coluna elástica, ${(sag * 100).toFixed(2)} cm: ${(drop / sag).toFixed(2)}×), lados ${(rest.width * 100).toFixed(2)} × ${(rest.depth * 100).toFixed(2)} cm, volume da caixa ${(volume * 100).toFixed(1)} % do repouso, velocidade média ${(rest.speed * 100).toFixed(2)} cm/s`,
    );
    check(rest.finite, 'rest: posição não finita');
    check(
        drop > 0.3 * sag && drop < 3 * sag,
        `rest: o cubo afundou ${(drop * 100).toFixed(2)} cm (a coluna elástica: ${(sag * 100).toFixed(2)} cm; de 0,3× a 3×)`,
    );
    for (const [name, v] of [
        ['largura', rest.width],
        ['fundura', rest.depth],
    ] as const)
        check(Math.abs(v - SIDE) < 0.1 * SIDE, `rest: ${name} ${(v * 100).toFixed(2)} cm (40 ± 4)`);
    check(Math.abs(volume - 1) < 0.1, `rest: volume ${(volume * 100).toFixed(1)} % do repouso`);
    check(rest.speed < 0.05, `rest: não parou (${(rest.speed * 100).toFixed(2)} cm/s)`);
    // A energia elástica na série: a de uma coluna comprimida pelo próprio peso é ρ²·g²·H³·A/(6E).
    const column = (DENSITY ** 2 * 9.81 ** 2 * SIDE ** 3 * SIDE ** 2) / (6 * YOUNG);
    log(
        `rest: energia elástica na série ${rest.elastic.toFixed(3)} J (a coluna comprimida pelo próprio peso: ${column.toFixed(3)} J, ${(rest.elastic / column).toFixed(2)}×)`,
    );
    check(
        rest.elastic > 0.5 * column && rest.elastic < 3 * column,
        `rest: energia elástica ${rest.elastic.toFixed(3)} J (a coluna: ${column.toFixed(3)} J; de 0,5× a 3×)`,
    );

    const loose = await run(0.002, false, 240);
    log(
        `rest sem tetraedros: altura ${(loose.height * 100).toFixed(2)} cm (os nós só caem e colidem)`,
    );
    check(
        loose.height < 0.1,
        `rest: sem tetraedros a altura ficou em ${(loose.height * 100).toFixed(2)} cm`,
    );
    check(loose.elastic === 0, `rest: sem tetraedros a energia elástica é ${loose.elastic} J`);

    // 10 s: com o atrito do chão (spec 046, T061) a base do cubo fica presa e a vibração só se dissipa pelo
    // amortecimento do material; sem atrito a base escorregava e o cubo assentava em 6 s.
    const fallen = await run(0.3, true, 600);
    log(
        `drop: solto de 30 cm, em 10 s — altura ${(fallen.height * 100).toFixed(2)} cm, lados ${(fallen.width * 100).toFixed(2)} × ${(fallen.depth * 100).toFixed(2)} cm, velocidade média ${(fallen.speed * 100).toFixed(2)} cm/s`,
    );
    check(fallen.finite, 'drop: posição não finita');
    check(
        Math.abs(fallen.height - rest.height) < 0.02
            && Math.abs(fallen.width - rest.width) < 0.02
            && Math.abs(fallen.depth - rest.depth) < 0.02,
        `drop: a forma depois da queda difere da de repouso (${(fallen.height * 100).toFixed(2)} × ${(fallen.width * 100).toFixed(2)} × ${(fallen.depth * 100).toFixed(2)} cm)`,
    );
    check(fallen.speed < 0.05, `drop: não parou (${(fallen.speed * 100).toFixed(2)} cm/s)`);

    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('FEMELASTIC SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
