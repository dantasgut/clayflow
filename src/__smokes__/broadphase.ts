// Spec 046, fase C — Smoke da fase larga das formas (a tabela de formas e a grade por níveis).
//
// A mesma cena, pelo caminho de autoria, percorrida das duas maneiras (o modo do índice fixado na cena de colisão):
// todas as formas (`direct`) e a grade por níveis (`grid`). Os resultados têm de ser os mesmos.
//   - mixed: formas paradas de 1 mm a 100 m (uma esfera de 100 m de raio por chão, esferas e caixas de 20 cm, de 2 cm e
//     de 1 mm, soltas e de corpos rígidos fixos) e uma folha de partículas soltas (XPBD) que cai sobre elas: as
//     posições finais nos dois modos coincidem, nenhuma partícula atravessa o chão e parte delas pousa nas formas.
//   - table: a tabela de formas lida de volta da GPU — o tipo, o slot, o dono e a caixa de cada forma contra a conta da
//     CPU; na grade, os níveis ocupados vão do das formas de 1 mm ao da de 100 m.
//   - fluid: um bloco de fluido num tanque de cinco caixas fixas (PBF, SPH e MPM), nos dois modos: nenhuma partícula
//     sai do tanque e a altura média do fluido em repouso é a mesma (a fronteira, a adesão, o trajeto e a restrição da
//     grade do MPM pelas formas perto de cada ponto).
//   - pairs: os pares candidatos do solver rígido pelas estruturas da fase larga (a estrutura fixada na cena de
//     colisão), em três cenas — compacta (uma pilha), alongada (uma fila de 60 m) e de tamanhos mistos (esferas de 2 cm
//     a 2 m sobre um chão de 100 m): o conjunto de pares de cada passo é o mesmo em todas, e nenhuma estoura.
//   - moving: uma esfera rígida que cai: a caixa dela na tabela acompanha o corpo quadro a quadro e cobre o caminho
//     do quadro.
// Para rodar: `npm run smoke -- broadphase`. Resultado: `BROADPHASE SMOKE PASSED` ou `FAIL: …`.
import { COLLISION_CLASSES } from '../elements/physics/schemas/broadphase';
import { NONE } from '../scene/shaders/engineConstants';
import { Application, createScene, FluidBody, LCPFlow, RigidBody, SoftBody } from 'clayflow/web';
import type { StagingBufferSpec, StorageBufferSpec } from 'clayflow/web';
import {
    MPMFluidSchema,
    PBFSchema,
    SPHSchema,
    XPBDSoftSchema,
} from '../elements/physics/bodies/schemas';
import { BoxCollider, SphereCollider } from '../elements/physics/colliders';
import { CollisionScene } from '../elements/physics/collision/CollisionScene';
import {
    COLLISION_INDEX_HEADER,
    COLLISION_MODE,
    COLLISION_SHAPE,
    CollisionShapeSchema,
    type CollisionIndexMode,
    type CollisionPairStructure,
} from '../elements/physics/collision/schemas';
import { readPool } from './support/extensionScenes';
import { block, gravity, rng, SPACING, tank, TANK } from './support/particleScenes';

function log(msg: string): void {
    console.log(`[broadphase] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

/** O nível da grade cuja célula tem 1 m (`COLLISION_LEVEL_BASE` = −9). */
const LEVEL_OF_ONE_METER = 9;
/** Partículas por lado da folha. */
const SHEET = 14;

/** Uma forma parada da cena: o centro, a meia medida (a esfera, o raio nos três eixos) e se é de um corpo rígido. */
interface Placed {
    readonly kind: 'sphere' | 'box';
    readonly center: readonly [number, number, number];
    readonly half: readonly [number, number, number];
    readonly body: boolean;
}

/** As formas da cena `mixed`: o chão de 100 m e três tamanhos espalhados, metade soltas e metade de corpos fixos. */
function placedShapes(): Placed[] {
    const r = rng(46);
    const out: Placed[] = [
        { kind: 'sphere', center: [0, -100, 0], half: [100, 100, 100], body: false },
    ];
    const scatter = (count: number, size: number, y: number): void => {
        for (let i = 0; i < count; i++) {
            const x = (r() - 0.5) * 3.6;
            const z = (r() - 0.5) * 3.6;
            const box = i % 2 === 1;
            out.push({
                kind: box ? 'box' : 'sphere',
                center: [x, y, z],
                half: box ? [size, 0.5 * size, 0.75 * size] : [size, size, size],
                body: i % 4 >= 2,
            });
        }
    };
    scatter(12, 0.2, 0.2);
    scatter(16, 0.02, 0.45);
    scatter(8, 0.001, 0.5);
    return out;
}

function insertShape(app: Application, s: Placed): void {
    const [hx, hy, hz] = s.half;
    if (s.body) {
        app.world.insert(
            s.kind === 'sphere'
                ? new RigidBody({ shape: 'sphere', mass: 0, radius: hx, position: [...s.center] })
                : new RigidBody({
                      shape: 'box',
                      mass: 0,
                      halfExtents: [hx, hy, hz],
                      position: [...s.center],
                  }),
        );
        return;
    }
    app.world.insert(
        s.kind === 'sphere'
            ? new SphereCollider({ radius: hx, center: [...s.center, 1] })
            : new BoxCollider({ halfExtents: [hx, hy, hz, 0], center: [...s.center, 0] }),
    );
}

async function open(mode: CollisionIndexMode): Promise<{
    app: Application;
    collision: CollisionScene;
    close: () => void;
}> {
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
    const id = app.world.queryBySchemaName(CollisionScene.schema.name)[0];
    const collision =
        id === undefined
            ? undefined
            : app.world
                  .resourcesOf(id)
                  .find((r): r is CollisionScene => r instanceof CollisionScene);
    if (collision === undefined) throw new Error('a cena não tem CollisionScene');
    collision.indexMode = mode;
    return {
        app,
        collision,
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

/** O índice das formas lido de volta da GPU. */
async function readIndex(app: Application, collision: CollisionScene): Promise<Uint32Array> {
    const source = app.resources.bufferOf(collision, 'index') as StorageBufferSpec | undefined;
    if (source === undefined) throw new Error('o índice das formas não foi alocado');
    const byteSize = collision.indexLayout.words * 4;
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: `broadphase_index_${byteSize}`,
        byteSize,
    });
    app.core.record('broadphase-index-readback', (frame) => {
        frame.copy(source, staging, byteSize);
    });
    app.core.submit();
    return new Uint32Array(await app.core.readback(staging));
}

interface ShapeRecord {
    readonly min: number[];
    readonly max: number[];
    readonly type: number;
    readonly slot: number;
    readonly owner: number;
    readonly level: number;
}

function shapeAt(index: Uint32Array, k: number): ShapeRecord {
    const words = CollisionShapeSchema.stride / 4;
    const at = COLLISION_INDEX_HEADER + k * words;
    const f = new Float32Array(index.buffer, index.byteOffset + at * 4, words);
    const u = index.subarray(at, at + words);
    const w = (field: string): number => CollisionShapeSchema.offsetOf(field) / 4;
    return {
        min: [...f.subarray(w('min'), w('min') + 3)],
        max: [...f.subarray(w('max'), w('max') + 3)],
        type: u[w('type')]!,
        slot: u[w('slot')]!,
        owner: u[w('owner')]!,
        level: u[w('level')]!,
    };
}

/** A folha de partículas soltas acima das formas. */
function sheet(): number[] {
    const r = rng(7);
    const out: number[] = [];
    for (let i = 0; i < SHEET * SHEET; i++) {
        const x = ((i % SHEET) / (SHEET - 1) - 0.5) * 3.4 + (r() - 0.5) * 0.02;
        const z = (Math.floor(i / SHEET) / (SHEET - 1) - 0.5) * 3.4 + (r() - 0.5) * 0.02;
        out.push(x, 1.2, z);
    }
    return out;
}

/** A cena `mixed` no modo dado: as posições finais das partículas e o índice. */
async function mixed(
    mode: CollisionIndexMode,
): Promise<{ positions: Float32Array; index: Uint32Array; layoutMode: number }> {
    const { app, collision, close } = await open(mode);
    const shapes = placedShapes();
    for (const s of shapes) insertShape(app, s);
    app.world.insert(new SoftBody({ algorithm: 'XPBD', position: sheet(), mass: 0.01 }));
    await app.whenReady();
    await steps(app, 150);
    const stride = XPBDSoftSchema.stride / 4;
    const all = new Float32Array((await readPool(app, XPBDSoftSchema.name)).buffer);
    const positions = new Float32Array(SHEET * SHEET * 3);
    for (let i = 0; i < SHEET * SHEET; i++)
        positions.set(all.subarray(i * stride, i * stride + 3), i * 3);
    const index = await readIndex(app, collision);
    const layoutMode = collision.indexLayout.mode;
    close();
    return { positions, index, layoutMode };
}

function checkTable(name: string, index: Uint32Array, grid: boolean): void {
    const shapes = placedShapes();
    check(
        index[0] === shapes.length,
        `${name}: ${index[0]} formas no índice (esperado ${shapes.length})`,
    );
    check(
        index[1] === (grid ? COLLISION_MODE.grid : COLLISION_MODE.direct),
        `${name}: modo ${index[1]} no cabeçalho`,
    );
    // As caixas da tabela contra a conta da CPU. As formas do mesmo tipo e do mesmo tamanho: pela caixa.
    const records = Array.from({ length: shapes.length }, (_, k) => shapeAt(index, k));
    let matched = 0;
    for (const s of shapes) {
        const lo = s.center.map((c, a) => c - s.half[a]!);
        const hi = s.center.map((c, a) => c + s.half[a]!);
        const type = s.kind === 'sphere' ? COLLISION_SHAPE.sphere : COLLISION_SHAPE.box;
        const tol = 1e-5 * Math.max(1, s.half[0]);
        const hit = records.find(
            (r) =>
                r.type === type
                && (r.owner !== NONE.value) === s.body
                && r.min.every((v, a) => Math.abs(v - lo[a]!) <= tol)
                && r.max.every((v, a) => Math.abs(v - hi[a]!) <= tol),
        );
        if (hit === undefined) continue;
        matched++;
        // O nível: o menor cuja célula cobre a maior medida da caixa.
        const extent = Math.max(...s.half) * 2;
        const level = Math.max(0, Math.ceil(Math.log2(extent)) + LEVEL_OF_ONE_METER);
        check(
            hit.level === level || hit.level === level + 1,
            `${name}: forma de ${extent} m no nível ${hit.level} (esperado ${level})`,
        );
    }
    check(
        matched === shapes.length,
        `${name}: ${matched} de ${shapes.length} formas com a caixa certa na tabela`,
    );
    if (!grid) return;
    const levels = index[2]!;
    const lowest = 31 - Math.clz32(levels & -levels);
    const highest = 31 - Math.clz32(levels);
    check(lowest <= 1, `${name}: o menor nível ocupado é ${lowest} (as formas de 1 mm)`);
    check(highest >= 17, `${name}: o maior nível ocupado é ${highest} (a forma de 100 m)`);
    log(`${name}: níveis ocupados ${levels.toString(2)} (de ${lowest} a ${highest})`);
}

async function caseMixed(): Promise<void> {
    const direct = await mixed('direct');
    const grid = await mixed('grid');
    const again = await mixed('grid');
    check(
        direct.layoutMode === COLLISION_MODE.direct,
        'mixed: o modo fixado em todas as formas não valeu',
    );
    check(grid.layoutMode === COLLISION_MODE.grid, 'mixed: o modo fixado na grade não valeu');
    checkTable('table/direct', direct.index, false);
    checkTable('table/grid', grid.index, true);
    let worst = 0;
    let differing = 0;
    let through = 0;
    let resting = 0;
    let repeat = 0;
    for (let i = 0; i < SHEET * SHEET; i++) {
        const a = direct.positions.subarray(i * 3, i * 3 + 3);
        const b = grid.positions.subarray(i * 3, i * 3 + 3);
        const c = again.positions.subarray(i * 3, i * 3 + 3);
        const d = Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
        worst = Math.max(worst, d);
        if (d > 0) differing++;
        if (b[0] !== c[0] || b[1] !== c[1] || b[2] !== c[2]) repeat++;
        // O chão é a esfera de 100 m de raio com o topo em y = 0.
        const ground = Math.sqrt(Math.max(1e4 - b[0]! * b[0]! - b[2]! * b[2]!, 0)) - 100;
        if (b[1]! < ground - 0.01) through++;
        if (b[1]! > ground + 0.2) resting++;
    }
    log(
        `mixed: diferença máxima entre os modos ${worst.toExponential(2)} m (${differing} partículas diferem); `
            + `${through} atravessaram o chão; ${resting} pousaram nas formas; ${repeat} mudam entre duas rodadas da grade`,
    );
    check(worst <= 1e-4, `mixed: os modos diferem em ${worst} m`);
    check(through === 0, `mixed: ${through} partículas atravessaram o chão`);
    check(resting >= 4, `mixed: só ${resting} partículas pousaram nas formas`);
    check(
        repeat === 0,
        `mixed: a grade não é determinística (${repeat} partículas mudam entre rodadas)`,
    );
}

const FLUIDS = [
    { algorithm: 'PBF', pool: PBFSchema.name },
    { algorithm: 'SPH', pool: SPHSchema.name },
    { algorithm: 'MPM', pool: MPMFluidSchema.name },
] as const;
const FLUID = 512;

/** O fluido `algorithm` no tanque, no modo dado: as posições depois de assentar. */
async function fluid(
    algorithm: (typeof FLUIDS)[number],
    mode: CollisionIndexMode,
): Promise<Float32Array> {
    const { app, close } = await open(mode);
    tank(app);
    const position = block(FLUID, SPACING, [-3.5 * SPACING, 0.1, -3.5 * SPACING], 11).flat();
    app.world.insert(new FluidBody({ algorithm: algorithm.algorithm, position }));
    await app.whenReady();
    await steps(app, 120);
    const info = app.resources.poolInfo(algorithm.pool);
    if (info === undefined) throw new Error(`pool ${algorithm.pool} inexistente`);
    const stride = info.stride / 4;
    const all = new Float32Array((await readPool(app, algorithm.pool)).buffer);
    const out = new Float32Array(FLUID * 3);
    for (let i = 0; i < FLUID; i++) out.set(all.subarray(i * stride, i * stride + 3), i * 3);
    close();
    return out;
}

async function caseFluid(): Promise<void> {
    for (const algorithm of FLUIDS) {
        const heights: number[] = [];
        for (const mode of ['direct', 'grid'] as const) {
            const p = await fluid(algorithm, mode);
            let out = 0;
            let sum = 0;
            for (let i = 0; i < FLUID; i++) {
                const [x, y, z] = [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!];
                if (Math.abs(x) > TANK + 0.02 || Math.abs(z) > TANK + 0.02 || y < -0.02) out++;
                sum += y;
            }
            heights.push(sum / FLUID);
            check(
                out === 0,
                `fluid/${algorithm.algorithm}/${mode}: ${out} partículas fora do tanque`,
            );
        }
        log(
            `fluid/${algorithm.algorithm}: altura média ${heights[0]!.toFixed(4)} m com todas as formas, `
                + `${heights[1]!.toFixed(4)} m com a grade`,
        );
        check(
            Math.abs(heights[0]! - heights[1]!) <= 0.01,
            `fluid/${algorithm.algorithm}: a altura média difere entre os modos (${heights[0]} e ${heights[1]})`,
        );
    }
}

/** As estruturas de que os pares saem, comparadas entre si. */
const STRUCTURES: readonly CollisionPairStructure[] = ['grid', 'sweep', 'tree'];
const PAIR_STEPS = 40;

type PairScene = (app: Application) => void;

const ground = (app: Application): void => {
    app.world.insert(
        new RigidBody({
            shape: 'box',
            mass: 0,
            halfExtents: [100, 100, 100],
            position: [0, -100, 0],
        }),
    );
};

/** Corpos que caem (esferas e caixas alternadas), de centros e tamanhos dados. */
function drop(app: Application, at: readonly (readonly [number, number, number, number])[]): void {
    at.forEach(([x, y, z, size], i) => {
        app.world.insert(
            i % 2 === 0
                ? new RigidBody({ shape: 'sphere', mass: 1, radius: size, position: [x, y, z] })
                : new RigidBody({
                      shape: 'box',
                      mass: 1,
                      halfExtents: [size, size, size],
                      position: [x, y, z],
                  }),
        );
    });
}

const PAIR_SCENES: Record<string, PairScene> = {
    // Uma pilha de 5 × 5 × 5, a 22 cm uns dos outros.
    compact: (app) => {
        ground(app);
        const at: [number, number, number, number][] = [];
        for (let i = 0; i < 125; i++)
            at.push([
                ((i % 5) - 2) * 0.22,
                0.2 + Math.floor(i / 25) * 0.22,
                ((Math.floor(i / 5) % 5) - 2) * 0.22,
                0.1,
            ]);
        drop(app, at);
    },
    // Uma fila de 60 m ao longo de z, de dois corpos de altura.
    elongated: (app) => {
        ground(app);
        const at: [number, number, number, number][] = [];
        for (let i = 0; i < 240; i++) at.push([0, 0.15 + (i % 2) * 0.25, (i >> 1) * 0.5 - 30, 0.1]);
        drop(app, at);
    },
    // Tamanhos de 2 cm a 2 m, espalhados.
    mixed: (app) => {
        ground(app);
        const r = rng(3);
        const at: [number, number, number, number][] = [];
        for (let i = 0; i < 150; i++) {
            const size = [0.02, 0.1, 0.5, 2][i % 4]!;
            at.push([(r() - 0.5) * 12, size + 0.05 + r() * 3 * size, (r() - 0.5) * 12, size]);
        }
        drop(app, at);
    },
};

async function readBuffer(
    app: Application,
    source: StorageBufferSpec,
    byteSize: number,
    tag: string,
): Promise<Uint32Array> {
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: `broadphase_${tag}_${byteSize}`,
        byteSize,
    });
    app.core.record('broadphase-readback', (frame) => {
        frame.copy(source, staging, byteSize);
    });
    app.core.submit();
    return new Uint32Array(await app.core.readback(staging));
}

/** Os pares de cada passo da cena `build` com a estrutura `structure`: um texto canônico por passo, e o estouro. */
async function pairsOf(
    build: PairScene,
    structure: CollisionPairStructure,
    axis: number,
): Promise<{ steps: string[]; overflow: number; total: number }> {
    const { app, collision, close } = await open('auto');
    collision.pairMode = structure;
    collision.sweepAxis = axis;
    build(app);
    await app.whenReady();
    const flow = app.flows.resolve('LCPSchema')?.flow;
    if (!(flow instanceof LCPFlow)) throw new Error('LCPFlow não registrado para LCPSchema');
    const out: string[] = [];
    let overflow = 0;
    let total = 0;
    for (let step = 0; step < PAIR_STEPS; step++) {
        app.step(1 / 60);
        const b = flow.contactBuffers();
        const counts = await readBuffer(app, b.pairCounts, b.pairCounts.byteSize, 'counts');
        // Os pares de cada classe (uma faixa da lista por classe), como chaves (forma A, forma B) em ordem.
        const lists: string[] = [];
        const all = await readBuffer(app, b.pairs, b.pairs.byteSize, 'pairs');
        for (let k = 0; k < COLLISION_CLASSES; k++) {
            const n = Math.min(counts[k] ?? 0, b.pairCapacity);
            total += n;
            const base = 2 * k * b.pairCapacity;
            const keys = Array.from(
                { length: n },
                (_, i) => all[base + 2 * i]! * 4294967296 + all[base + 2 * i + 1]!,
            );
            keys.sort((x, y) => x - y);
            lists.push(keys.join(','));
        }
        overflow += counts[COLLISION_CLASSES] ?? 0;
        out.push(lists.join('|'));
    }
    check(
        flow.contactBuffers().pairStructure === structure,
        `pairs: pedida a estrutura ${structure}, em uso ${flow.contactBuffers().pairStructure}`,
    );
    close();
    return { steps: out, overflow, total };
}

async function casePairs(): Promise<void> {
    for (const [name, build] of Object.entries(PAIR_SCENES)) {
        const results: Awaited<ReturnType<typeof pairsOf>>[] = [];
        // A fila se estende em z: é o eixo da varredura nela.
        const axis = name === 'elongated' ? 2 : 0;
        for (const structure of STRUCTURES) results.push(await pairsOf(build, structure, axis));
        const base = results[0]!;
        log(
            `pairs/${name}: ${base.total} pares em ${PAIR_STEPS} passos; `
                + STRUCTURES.map((s, i) => `${s} ${results[i]!.total}`).join(', '),
        );
        check(base.total > 0, `pairs/${name}: nenhum par`);
        STRUCTURES.forEach((structure, i) => {
            const r = results[i]!;
            check(r.overflow === 0, `pairs/${name}/${structure}: ${r.overflow} pares além do teto`);
            const first = r.steps.findIndex((text, step) => text !== base.steps[step]);
            check(
                first < 0,
                `pairs/${name}: os pares de ${structure} diferem dos de ${STRUCTURES[0]!} no passo ${first}`,
            );
        });
    }
}

async function caseMoving(): Promise<void> {
    const { app, collision, close } = await open('auto');
    const ball = new RigidBody({ shape: 'sphere', radius: 0.1, mass: 1, position: [0.3, 5, -0.2] });
    app.world.insert(ball);
    app.world.insert(
        new RigidBody({ shape: 'box', mass: 0, halfExtents: [4, 0.5, 4], position: [0, -0.5, 0] }),
    );
    await app.whenReady();
    let previous = 5;
    for (let frame = 0; frame < 30; frame++) {
        app.step(1 / 60);
        const index = await readIndex(app, collision);
        const y = ((await app.resources.read(ball, 'body')) as { pos: number[] }).pos[1]!;
        const record = Array.from({ length: index[0]! }, (_, k) => shapeAt(index, k)).find(
            (r) => r.type === COLLISION_SHAPE.sphere,
        );
        if (record === undefined) {
            check(false, `moving: a esfera não está na tabela no quadro ${frame}`);
            break;
        }
        // A caixa cobre a esfera na pose do fim do quadro e na de antes do passo.
        check(
            record.min[1]! <= y - 0.1 + 1e-4 && record.max[1]! >= previous + 0.1 - 1e-4,
            `moving: quadro ${frame}: a caixa [${record.min[1]}, ${record.max[1]}] não cobre a esfera de `
                + `${previous} a ${y}`,
        );
        check(
            record.max[1]! - record.min[1]! <= 0.2 + 2 * (previous - y) + 1e-3,
            `moving: quadro ${frame}: a caixa tem ${record.max[1]! - record.min[1]!} m para um passo de ${previous - y} m`,
        );
        previous = y;
    }
    close();
}

async function main(): Promise<void> {
    await caseMixed();
    await caseFluid();
    await casePairs();
    await caseMoving();
    if (failures.length === 0) log('BROADPHASE SMOKE PASSED');
    else log(`FAIL: ${failures.join(' | ')}`);
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
