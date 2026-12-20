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
//   - triangulos: com um campo grosso (8³), pelo contato dos triângulos uma esfera de 4 cm pousa na borda de 10 cm e a
//     caixa no fundo, a menos de 2 mm.
//   - deslizar: uma caixa sem atrito a 2 m/s atravessa um chão de 800 triângulos sem tranco nas arestas internas.
//   - corpo: a bacia como corpo rígido de malha (côncava; spec 046, T076) pousa no chão (de caixa, e noutro caso num
//     plano) com o fundo a 0 ± 3 mm, uma esfera solta dentro dela pousa no fundo da cavidade (20 cm acima do fundo de
//     fora, mais o raio, ± 3 mm) e um cubo de malha também (o corpo de malha contra outro).
//   - grande (C15, C39): a bacia com 6 300, 25 200 e 100 800 triângulos — a esfera pousa no fundo, e o campo da maior
//     (16× os triângulos) custa no máximo 3× o da menor, na mesma rodada (a conta antiga, por coluna, dava 5,7×).
//   - grafo (spec 049, T044): o chão de um grafo de geometria (uma grade deslocada a 20 cm) é o colisor — a malha fica na GPU, o
//     colisor é refeito na GPU quando o grafo reescreve — e a esfera pousa a 20 cm + o raio; com o valor do deslocamento
//     editado para 40 cm, o colisor acompanha e a esfera sobe e pousa a 40 cm + o raio (± 1 cm nas duas), sem leitura de volta.
//   - quina: o lado da malha no contato — uma placa pousa nas pontas de quatro pirâmides (os cantos dela ficam fora
//     delas) e uma viga atravessada sobre duas cristas (só a aresta de cima de cada uma a toca), as duas a 32 cm ± 3 mm.
// Para rodar: `npm run smoke -- meshCollider`. Resultado: `MESHCOLLIDER SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    createScene,
    FluidBody,
    GraphGeometry,
    MeshCollider,
    NodeGraph,
    nodes,
    SetGraph,
    PlaneCollider,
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
    mesh: (() => MeshCollider) | null = () =>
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
    if (mesh !== null) app.world.insert(mesh());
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

/** O chão de um grafo de geometria como colisor (spec 049, T044): a malha na GPU e o colisor refeito na GPU. */
async function caseGraph(): Promise<void> {
    const { app, close } = await open(null);
    const side = 16;
    const graph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [side + 1, side + 1], size: [2, 2] }),
            h: nodes.math.value.with({ value: 1 }),
            d: nodes.set.displace.with({ scale: 0.2 }),
            n: nodes.set.recomputeNormals,
            out: nodes.set.meshOutput,
        },
        links: [
            ['g.mesh', 'd.mesh'],
            ['h.value', 'd.height'],
            ['d.mesh', 'n.mesh'],
            ['n.mesh', 'out.mesh'],
        ],
    });
    const geometry = new GraphGeometry({
        vertexCapacity: (side + 1) ** 2,
        indexCapacity: 2 * side * side * 3,
    });
    const set = new SetGraph({ graph });
    app.world.insert(
        set
            .add(geometry)
            .add(new Transform())
            .add(MeshCollider.fromGraph(geometry, { resolution: 24 })),
    );
    const ball = new RigidBody({
        shape: 'sphere',
        radius: 0.08,
        mass: 1,
        position: [0.1, 0.9, 0.05],
    });
    app.world.insert(ball);
    await app.whenReady({ timeoutMs: 120_000 });
    await steps(app, 240);
    const low = await heightOf(app, ball);
    log(
        `grafo: a esfera pousou com o centro a ${(low * 100).toFixed(2)} cm (o chão do grafo a 20 cm mais o raio de 8)`,
    );
    check(
        Math.abs(low - 0.28) < 0.002,
        `grafo: centro a ${(low * 100).toFixed(2)} cm (28 ± 0,2: SC-006, menos de 2 mm)`,
    );
    // O grafo sobe o chão (o valor do deslocamento): o colisor é refeito na GPU e a esfera sobe com ele.
    set.values.d_scale = 0.4;
    await steps(app, 240);
    const high = await heightOf(app, ball);
    log(
        `grafo: com o chão a 40 cm a esfera está a ${(high * 100).toFixed(2)} cm (40 mais o raio de 8)`,
    );
    check(
        Math.abs(high - 0.48) < 0.002,
        `grafo: centro a ${(high * 100).toFixed(2)} cm (48 ± 0,2: SC-006, menos de 2 mm)`,
    );
    close();
}

async function main(): Promise<void> {
    if (new URLSearchParams(location.search).get('case') === 'grafo') {
        await caseGraph();
        if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
        else log('MESHCOLLIDER SMOKE PASSED');
        return;
    }
    if (new URLSearchParams(location.search).get('case') === 'grande') {
        await caseLarge();
        if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
        else log('MESHCOLLIDER SMOKE PASSED');
        return;
    }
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
            Math.abs(y - (1 + TOP + 0.08)) < 0.002,
            `open: centro a ${(y * 100).toFixed(2)} cm (128 ± 0,2)`,
        );
        // A malha sobe 50 cm em 2 s (a entidade movida a cada quadro) e para: a esfera sobe com ela e fica pousada na
        // altura de repouso, sem a penetração do último quadro (C13: a 2 mm, como o repouso antes de subir).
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
            Math.abs(lifted - (1.5 + TOP + 0.08)) < 0.002,
            `moving: centro a ${(lifted * 100).toFixed(2)} cm (178 ± 0,2)`,
        );
        close();
    }
    await caseTriangles();
    await caseSlide();
    await caseFeatures();
    await caseBody();
    await caseLarge();
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('MESHCOLLIDER SMOKE PASSED');
}

/** Cada triângulo de `triangles` dividido em `n`² (cada aresta em `n` partes): a mesma superfície, mais triângulos. */
function refined(triangles: readonly number[], n: number): Float32Array {
    const out = new Float32Array(triangles.length * n * n);
    let o = 0;
    for (let t = 0; t < triangles.length; t += 9) {
        const at = (i: number, j: number): number[] =>
            [0, 1, 2].map(
                (k) =>
                    triangles[t + k]!
                    + ((triangles[t + 3 + k]! - triangles[t + k]!) * i) / n
                    + ((triangles[t + 6 + k]! - triangles[t + k]!) * j) / n,
            );
        for (let i = 0; i < n; i++)
            for (let j = 0; j < n - i; j++) {
                out.set([...at(i, j), ...at(i + 1, j), ...at(i, j + 1)], o);
                o += 9;
                if (j < n - i - 1) {
                    out.set([...at(i + 1, j), ...at(i + 1, j + 1), ...at(i, j + 1)], o);
                    o += 9;
                }
            }
    }
    return out;
}

/** Tempo de GPU da construção do campo da malha de 100 mil triângulos, no máximo (ms): meio quadro de 60 Hz (medido 3,6; uma invocação por triângulo e por coluna, 16,0). */
/**
 * O teto do custo da malha de 100 800 triângulos contra a de 6 300, na mesma rodada (C39). Em milissegundos o mesmo
 * código mediu 3,6 ms em 2026-12-15 e 10,5 ms em 2026-12-18 com a GPU livre; a razão ficou em 2,0 e 1,3. A conta
 * anterior à C15 (uma invocação por triângulo e por coluna) dava 5,7.
 */
const LARGE_BUILD_RATIO = 3;

/**
 * grande (C15): a bacia com cada triângulo dividido (28 n² triângulos: 6 300, 25 200 e 100 800), o campo de 64³ — o
 * tempo de GPU do quadro em que o campo é construído (`SurfaceColliderFlow`) e, na maior, a esfera pousa no fundo como
 * na bacia de 28 triângulos.
 */
async function caseLarge(): Promise<void> {
    let small = 0;
    for (const n of [15, 30, 60]) {
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 64;
        document.body.appendChild(canvas);
        const app = await Application.create({
            canvas,
            scene: createScene(),
            autoResize: false,
            captureErrors: true,
            profiling: 'passes',
        });
        app.events.on('engineError', (e) => failures.push(`engineError: ${e.message}`));
        gravity(app);
        let build = 0;
        app.events.on('gpuFrameTimed', (e) => {
            build = Math.max(build, e.flowsMs.SurfaceColliderFlow ?? 0);
        });
        const triangles = refined(basinTriangles(), n);
        app.world.insert(new MeshCollider({ triangles }).add(new Transform()));
        const ball = new RigidBody({
            shape: 'sphere',
            radius: 0.08,
            mass: 1,
            position: [0.1, 0.6, 0],
        });
        app.world.insert(ball);
        await app.whenReady({ timeoutMs: 120_000 });
        for (let i = 0; i < 240; i++) {
            app.step(1 / 60);
            if (i < 12 || i % 30 === 29) await new Promise((r) => requestAnimationFrame(r));
        }
        const y = await heightOf(app, ball);
        log(
            `grande: ${triangles.length / 9} triângulos, o campo de 64³ construído em ${build.toFixed(2)} ms de GPU; a esfera pousou com o centro a ${(y * 100).toFixed(2)} cm`,
        );
        check(
            build > 0,
            `grande: sem leitura do tempo da construção (${triangles.length / 9} triângulos)`,
        );
        check(
            Math.abs(y - (TOP + 0.08)) < 0.01,
            `grande: com ${triangles.length / 9} triângulos, o centro a ${(y * 100).toFixed(2)} cm (28 ± 1)`,
        );
        if (n === 15) small = build;
        if (n === 60)
            check(
                build <= LARGE_BUILD_RATIO * small,
                `grande: a construção com ${triangles.length / 9} triângulos ${build.toFixed(2)} ms ≤ ${LARGE_BUILD_RATIO} × ${small.toFixed(2)} ms (a de 6300)`,
            );
        app.dispose();
        canvas.remove();
    }
}

/**
 * triangulos: a bacia com um campo grosso (8³, a célula de 12,5 cm), pelo campo e pelos triângulos — com os triângulos,
 * uma esfera de 4 cm pousa na borda de 10 cm (mais estreita que a célula) e a caixa no fundo, a menos de 2 mm (o campo
 * erra pela célula).
 */
async function caseTriangles(): Promise<void> {
    const rest: Record<string, [number, number]> = {};
    for (const contact of ['field', 'triangles'] as const) {
        const { app, close } = await open(() =>
            new MeshCollider({ triangles: basinTriangles(), resolution: 8, contact }).add(
                new Transform(),
            ),
        );
        const ball = new RigidBody({
            shape: 'sphere',
            radius: 0.04,
            mass: 1,
            position: [0.5 * (HALF + INNER), RIM + 0.1, 0],
        });
        const crate = new RigidBody({
            shape: 'box',
            halfExtents: [0.06, 0.06, 0.06],
            mass: 1,
            position: [-0.15, 0.6, 0.05],
        });
        app.world.insert(ball);
        app.world.insert(crate);
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 240);
        rest[contact] = [await heightOf(app, ball), await heightOf(app, crate)];
        close();
    }
    // As partículas contra a malha (spec 046, T074): o fluido na bacia de campo grosso, pelos triângulos — nenhuma sai.
    {
        const { app, close } = await open(() =>
            new MeshCollider({
                triangles: basinTriangles(),
                resolution: 8,
                contact: 'triangles',
            }).add(new Transform()),
        );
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
        let lowest = Infinity;
        let out = 0;
        for (let i = 0; i < FLUID; i++) {
            const [x, y, z] = [f[i * stride]!, f[i * stride + 1]!, f[i * stride + 2]!];
            lowest = Math.min(lowest, y);
            if (y < TOP || Math.abs(x) > INNER || Math.abs(z) > INNER) out++;
        }
        log(
            `triangulos: o fluido na bacia de campo 8³ pelos triângulos — a partícula mais baixa a ${(lowest * 100).toFixed(2)} cm, ${out} de ${FLUID} fora da cavidade`,
        );
        check(out === 0, `triangulos: ${out} partículas fora da cavidade`);
        close();
    }
    const [fb, fc] = rest.field!;
    const [tb, tc] = rest.triangles!;
    log(
        `triangulos: campo de 8³ — pelo campo, a esfera na borda a ${(fb * 100).toFixed(2)} cm e a caixa no fundo a ${(fc * 100).toFixed(2)} cm; pelos triângulos, ${(tb * 100).toFixed(2)} e ${(tc * 100).toFixed(2)} cm (64 e 26)`,
    );
    check(
        Math.abs(tb - (RIM + 0.04)) < 0.002,
        `triangulos: a esfera na borda a ${(tb * 100).toFixed(2)} cm (64 ± 0,2)`,
    );
    check(
        Math.abs(tc - (TOP + 0.06)) < 0.002,
        `triangulos: a caixa a ${(tc * 100).toFixed(2)} cm (26 ± 0,2)`,
    );
}

/** Um triângulo `a, b, c` virado para `out`. */
function tri(
    a: readonly number[],
    b: readonly number[],
    c: readonly number[],
    out: readonly number[],
): number[] {
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
    const v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const n = [
        u[1]! * v[2]! - u[2]! * v[1]!,
        u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!,
    ];
    return n[0]! * out[0]! + n[1]! * out[1]! + n[2]! * out[2]! > 0
        ? [...a, ...b, ...c]
        : [...a, ...c, ...b];
}

/** Uma pirâmide fechada de base `±half` (no chão, centrada em `cx, cz`) e ponta a `h`. */
function pyramid(cx: number, cz: number, half: number, h: number): number[] {
    const apex = [cx, h, cz];
    const c = [
        [cx - half, 0, cz - half],
        [cx + half, 0, cz - half],
        [cx + half, 0, cz + half],
        [cx - half, 0, cz + half],
    ];
    const t: number[] = [];
    for (let k = 0; k < 4; k++) {
        const [p, q] = [c[k]!, c[(k + 1) % 4]!];
        t.push(...tri(p, q, apex, [(p[0]! + q[0]!) / 2 - cx, 0.5, (p[2]! + q[2]!) / 2 - cz]));
    }
    t.push(...quad(c[0]!, c[1]!, c[2]!, c[3]!, [0, -1, 0]));
    return t;
}

/** Uma crista fechada ao longo de z (seção triangular: base `±half` em x, aresta de cima a `h`), de `±length` em z. */
function ridge(cx: number, half: number, h: number, length: number): number[] {
    const t: number[] = [];
    const end = (z: number): number[][] => [
        [cx - half, 0, z],
        [cx + half, 0, z],
        [cx, h, z],
    ];
    const [f, b] = [end(-length), end(length)];
    t.push(...tri(f[0]!, f[1]!, f[2]!, [0, 0, -1]), ...tri(b[0]!, b[1]!, b[2]!, [0, 0, 1]));
    t.push(...quad(f[0]!, f[2]!, b[2]!, b[0]!, [-1, 1, 0]));
    t.push(...quad(f[1]!, b[1]!, b[2]!, f[2]!, [1, 1, 0]));
    t.push(...quad(f[0]!, b[0]!, b[1]!, f[1]!, [0, -1, 0]));
    return t;
}

/**
 * quina: o contato pelos vértices e pelas arestas da malha — uma placa de 1 m pousa nas pontas de quatro pirâmides de
 * 30 cm (os cantos dela ficam fora delas: os pontos da placa não tocam nada); uma viga atravessada sobre duas cristas
 * (as pontas da aresta de cima de cada crista ficam fora da viga). As duas, com 4 cm de espessura, a 32 cm.
 */
async function caseFeatures(): Promise<void> {
    const heights: number[] = [];
    for (const scene of ['spikes', 'ridges'] as const) {
        const triangles =
            scene === 'spikes'
                ? [-1, 1].flatMap((sx) =>
                      [-1, 1].flatMap((sz) => pyramid(0.3 * sx, 0.3 * sz, 0.1, 0.3)),
                  )
                : [...ridge(-0.4, 0.1, 0.3, 0.2), ...ridge(0.4, 0.1, 0.3, 0.2)];
        const { app, close } = await open(() =>
            new MeshCollider({ triangles, contact: 'triangles' }).add(new Transform()),
        );
        const body = new RigidBody({
            shape: 'box',
            halfExtents: scene === 'spikes' ? [0.5, 0.02, 0.5] : [0.6, 0.02, 0.05],
            mass: 1,
            position: [0, 0.4, 0],
        });
        app.world.insert(body);
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 180);
        heights.push(await heightOf(app, body));
        close();
    }
    const [plate, beam] = heights as [number, number];
    log(
        `quina: a placa sobre as pontas das pirâmides com o centro a ${(plate * 100).toFixed(2)} cm; a viga sobre as cristas a ${(beam * 100).toFixed(2)} cm (30 + 2)`,
    );
    check(
        Math.abs(plate - 0.32) < 0.003,
        `quina: a placa a ${(plate * 100).toFixed(2)} cm (32 ± 0,3)`,
    );
    check(
        Math.abs(beam - 0.32) < 0.003,
        `quina: a viga a ${(beam * 100).toFixed(2)} cm (32 ± 0,3)`,
    );
}

/** Um chão plano de `n` × `n` quadrados (2n² triângulos) de lado `size`, virado para cima, aberto. */
function gridFloor(n: number, size: number): number[] {
    const t: number[] = [];
    const h = size / n;
    for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
            const [x0, z0] = [-size / 2 + i * h, -size / 2 + j * h];
            t.push(
                ...quad(
                    [x0, 0, z0],
                    [x0 + h, 0, z0],
                    [x0 + h, 0, z0 + h],
                    [x0, 0, z0 + h],
                    [0, 1, 0],
                ),
            );
        }
    return t;
}

/**
 * deslizar: uma caixa sem atrito lançada a 2 m/s sobre um chão de 800 triângulos (quadrados de 20 cm) atravessa 40
 * arestas internas sem tranco — a velocidade vertical e o giro fora da vertical ficam perto de zero, e a velocidade
 * não cai.
 */
async function caseSlide(): Promise<void> {
    const { app, close } = await open(() =>
        new MeshCollider({ triangles: gridFloor(20, 4), closed: false, contact: 'triangles' }).add(
            new Transform(),
        ),
    );
    const crate = new RigidBody({
        shape: 'box',
        halfExtents: [0.1, 0.05, 0.1],
        mass: 1,
        friction: 0,
        linearDamping: 0,
        angularDamping: 0,
        position: [-1.5, 0.05, 0.03],
    });
    (crate.data as { vel: number[] }).vel = [2, 0, 0, 0];
    app.world.insert(crate);
    await app.whenReady({ timeoutMs: 120_000 });
    let bump = 0;
    let tilt = 0;
    let speed = 0;
    for (let k = 0; k < 75; k++) {
        app.step(1 / 60);
        const r = (await app.resources.read(crate, 'body')) as { vel: number[]; omega: number[] };
        if (k < 5) continue;
        bump = Math.max(bump, Math.abs(r.vel[1]!));
        tilt = Math.max(tilt, Math.hypot(r.omega[0]!, r.omega[2]!));
        speed = r.vel[0]!;
    }
    const x = (await app.resources.read(crate, 'body')) as { pos: number[] };
    log(
        `deslizar: a caixa atravessou o chão de triângulos até x = ${x.pos[0]!.toFixed(2)} m; velocidade vertical até ${(bump * 100).toFixed(2)} cm/s, giro fora da vertical até ${tilt.toFixed(3)} rad/s, a ${speed.toFixed(3)} m/s no fim`,
    );
    check(
        bump < 0.02,
        `deslizar: tranco nas arestas (velocidade vertical ${(bump * 100).toFixed(2)} cm/s)`,
    );
    check(tilt < 0.1, `deslizar: a caixa tombou nas arestas (${tilt.toFixed(3)} rad/s)`);
    check(speed > 1.98, `deslizar: a caixa perdeu velocidade (${speed.toFixed(3)} m/s)`);
    close();
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});

/** Um cubo fechado de meia aresta `h` (12 triângulos), no referencial dele. */
function cubeTriangles(h: number): number[] {
    const c = (x: number, y: number, z: number): number[] => [x * h, y * h, z * h];
    return [
        ...quad(c(-1, -1, -1), c(1, -1, -1), c(1, -1, 1), c(-1, -1, 1), [0, -1, 0]),
        ...quad(c(-1, 1, -1), c(1, 1, -1), c(1, 1, 1), c(-1, 1, 1), [0, 1, 0]),
        ...quad(c(-1, -1, -1), c(-1, 1, -1), c(-1, 1, 1), c(-1, -1, 1), [-1, 0, 0]),
        ...quad(c(1, -1, -1), c(1, 1, -1), c(1, 1, 1), c(1, -1, 1), [1, 0, 0]),
        ...quad(c(-1, -1, -1), c(1, -1, -1), c(1, 1, -1), c(-1, 1, -1), [0, 0, -1]),
        ...quad(c(-1, -1, 1), c(1, -1, 1), c(1, 1, 1), c(-1, 1, 1), [0, 0, 1]),
    ];
}

/**
 * corpo: a bacia como corpo rígido de malha (côncava): pousa no chão, a esfera e o cubo de malha soltos dentro dela
 * pousam no fundo da cavidade — não na caixa que a envolve. Com o chão de caixa e com um plano.
 */
async function caseBody(): Promise<void> {
    for (const floor of ['box', 'plane'] as const) {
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
        if (floor === 'box')
            app.world.insert(
                new RigidBody({
                    shape: 'box',
                    mass: 0,
                    halfExtents: [3, 0.5, 3],
                    position: [0, -0.5, 0],
                }),
            );
        else app.world.insert(new PlaneCollider({ normal: [0, 1, 0], offset: 0 }));
        const bowl = new RigidBody({
            shape: 'mesh',
            triangles: basinTriangles(),
            mass: 4,
            position: [0, 0.35, 0],
        });
        const ball = new RigidBody({
            shape: 'sphere',
            radius: 0.08,
            mass: 0.5,
            position: [0.15, 0.9, 0],
        });
        const crate = new RigidBody({
            shape: 'mesh',
            triangles: cubeTriangles(0.06),
            mass: 0.5,
            position: [-0.15, 0.9, 0.05],
        });
        app.world.insert(bowl);
        app.world.insert(ball);
        app.world.insert(crate);
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 240);
        const read = async (b: RigidBody): Promise<{ pos: number[]; com: number[] }> =>
            (await app.resources.read(b, 'body')) as { pos: number[]; com: number[] };
        const [bw, bl, cr] = [await read(bowl), await read(ball), await read(crate)];
        // A base da bacia: o centro de massa menos o deslocamento dele na forma (a bacia de pé).
        const base = bw.pos[1]! - bw.com[1]!;
        const ballOver = bl.pos[1]! - base;
        const crateOver = cr.pos[1]! - cr.com[1]! - base;
        log(
            `corpo (${floor === 'box' ? 'chão de caixa' : 'plano'}): a bacia com o fundo a ${(base * 100).toFixed(2)} cm; a esfera a ${(ballOver * 100).toFixed(2)} cm acima dele (20 + 8); o cubo de malha a ${(crateOver * 100).toFixed(2)} cm (20 + 6)`,
        );
        check(
            Math.abs(base) < 0.003,
            `corpo: o fundo da bacia a ${(base * 100).toFixed(2)} cm (0 ± 0,3)`,
        );
        check(
            Math.abs(ballOver - (TOP + 0.08)) < 0.003,
            `corpo: a esfera a ${(ballOver * 100).toFixed(2)} cm (28 ± 0,3)`,
        );
        check(
            Math.abs(crateOver - (TOP + 0.06)) < 0.003,
            `corpo: o cubo a ${(crateOver * 100).toFixed(2)} cm (26 ± 0,3)`,
        );
        app.dispose();
        canvas.remove();
    }
    // O fluido na bacia que é corpo: as partículas colidem com a malha pela pose do corpo e ficam na cavidade.
    {
        const { app, close } = await open(null);
        app.world.insert(
            new RigidBody({
                shape: 'box',
                mass: 0,
                halfExtents: [3, 0.5, 3],
                position: [0, -0.5, 0],
            }),
        );
        const bowl = new RigidBody({
            shape: 'mesh',
            triangles: basinTriangles(),
            mass: 20,
            position: [0, 0.02, 0],
        });
        app.world.insert(bowl);
        const position = block(
            FLUID,
            SPACING,
            [-2.5 * SPACING, TOP + 0.15, -2.5 * SPACING],
            5,
        ).flat();
        app.world.insert(new FluidBody({ algorithm: 'PBF', position }));
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 180);
        const r = (await app.resources.read(bowl, 'body')) as { pos: number[]; com: number[] };
        const base = r.pos[1]! - r.com[1]!;
        const f = new Float32Array((await readPool(app, PBFSchema.name)).buffer);
        const stride = PBFSchema.stride / 4;
        let out = 0;
        for (let i = 0; i < FLUID; i++) {
            const [x, y, z] = [
                f[i * stride]! - r.pos[0]!,
                f[i * stride + 1]! - base,
                f[i * stride + 2]! - r.pos[2]!,
            ];
            if (y < TOP || Math.abs(x) > INNER || Math.abs(z) > INNER) out++;
        }
        log(
            `corpo: o fluido na bacia que é corpo — ${out} de ${FLUID} partículas fora da cavidade; a bacia com o fundo a ${(base * 100).toFixed(2)} cm`,
        );
        check(
            out === 0,
            `corpo: ${out} partículas de fluido fora da cavidade da bacia que é corpo`,
        );
        close();
    }
}
