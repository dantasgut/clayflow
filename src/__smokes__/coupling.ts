// P7 — Smoke do acoplamento entre solvers: a reação de fluidos e corpos moles nos corpos rígidos.
//
// Os solvers de partículas empurram as suas partículas para fora dos colliders de corpo rígido e devolvem ao corpo o
// impulso oposto (`contact_react`); o `RigidReactionFlow` o aplica no fim da física do quadro.
//   - float-pbf, float-sph, float-mpm: um cubo de 20 cm com metade da densidade da água, pousado na superfície de um
//     tanque com o fluido já assentado, boia parado longe das paredes — não assenta no fundo nem é lançado; a fração
//     submersa fica a 25 pontos dos 50 % da razão de densidades (a camada da superfície livre, da espessura do núcleo).
//   - float-pbf-fino, float-sph-fino, float-mpm-fino: o mesmo com metade do espaçamento — a 10 pontos dos 50 % (C8).
//   - float-leve: um cubo com um décimo da densidade da água no MPM assenta a 25 pontos dos 10 % (C9).
//   - sink: o mesmo cubo com o triplo da densidade da água vai ao fundo.
//   - soft-fem: uma esfera rígida de 2 kg solta sobre um cubo elástico (FEM) pousa em cima dele, afundando-o um pouco —
//     sem a reação, atravessava o cubo até o chão. soft-fem-rapido: a mesma a 5 m/s não atravessa entre os nós (C11).
//   - soft-xpbd: uma esfera rígida solta sobre um pano (XPBD) preso pelas bordas é segurada pelo pano: assenta apoiada
//     nele (a partícula mais próxima à distância de contato, ± 1 cm), sem atravessar.
// E o contato entre partículas de solvers diferentes (`ParticleContactFlow`):
//   - contact-cost: o tempo de GPU do quadro da cena do fluid-cloth, como fração do quadro de 60 Hz.
//   - fluid-cloth: um bloco de fluido (PBF) cai num pano (XPBD) preso pelas bordas — o pano cede com o peso e não
//     desaba, a energia do conjunto não cresce, nenhuma partícula sai mais rápida que a queda livre e, assentado, o pano
//     fica onde fica com o peso do fluido assentado nos próprios nós (o contato transmite o peso como as restrições do
//     pano).
//   - cloth-permeable: o mesmo bloco num pano com permeância (C21) — pelo de 5 × 10⁻⁵ m/(Pa·s) a água atravessa na vazão
//     de Darcy (a 2×); pelo de 2 × 10⁻⁴ a maior parte passa em 4 s; o de 10⁻⁶ segura quase tudo.
//   - soft-float: um cubo elástico (FEM) leve pousado no tanque de PBF boia: uma parte dos nós dele fica acima da
//     superfície do fluido (a pose — de face ou inclinado, com uma aresta embaixo — muda com o respingo).
//   - two-fluids, two-fluids-leve, two-fluids-pbf, two-fluids-mpm: um bloco de um fluido cai sobre outro de outro
//     solver assentado no tanque (SPH sobre MPM, SPH sobre PBF, MPM sobre SPH) — o mais denso vai ao fundo pelo
//     outro e o mais leve boia (o SPH com o triplo da densidade da água vai ao fundo; o leve, a 300 kg/m³, fica por
//     cima), sem partículas de um dentro das do outro (C10).
// Para rodar: `npm run smoke -- coupling [--query "case=float-pbf"]`. Resultado: `COUPLING SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    createScene,
    FluidBody,
    MechanicalMaterial,
    ParticlePhysics,
    RigidBody,
    SoftBody,
} from 'clayflow/web';
import type { GpuFrameTimedPayload } from 'clayflow/web';
import {
    FEMSchema,
    MPMFluidSchema,
    PBFSchema,
    SPHSchema,
    XPBDSoftSchema,
} from '../elements/physics/bodies/schemas';
import { readPool } from './support/extensionScenes';
import { block, ground, SPACING, TANK, tank } from './support/particleScenes';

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

/** Um pano de `n` × `n` partículas a `s` de distância, horizontal na altura `y`, preso pelas bordas. */
function clothOf(
    n: number,
    s: number,
    y: number,
): { position: number[]; mass: number[]; a: number[]; b: number[]; rest: number[] } {
    const position: number[] = [];
    const mass: number[] = [];
    const a: number[] = [];
    const b: number[] = [];
    const rest: number[] = [];
    const at = (x: number, z: number): number => x + n * z;
    for (let z = 0; z < n; z++)
        for (let x = 0; x < n; x++) {
            position.push((x - (n - 1) / 2) * s, y, (z - (n - 1) / 2) * s);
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
    return { position, mass, a, b, rest };
}

/** Um cubo de `cells`³ células de lado `h` em tetraedros (seis por célula), com a base em `y`. */
function jellyOf(
    cells: number,
    h: number,
    y: number,
): { position: number[]; tetrahedra: number[] } {
    const side = cells + 1;
    const position: number[] = [];
    for (let z = 0; z < side; z++)
        for (let j = 0; j < side; j++)
            for (let x = 0; x < side; x++)
                position.push((x - cells / 2) * h, y + j * h, (z - cells / 2) * h);
    const id = (x: number, j: number, z: number): number => x + side * (j + side * z);
    const tetrahedra: number[] = [];
    for (let z = 0; z < cells; z++)
        for (let j = 0; j < cells; j++)
            for (let x = 0; x < cells; x++)
                for (const order of [
                    [0, 1, 2],
                    [0, 2, 1],
                    [1, 0, 2],
                    [1, 2, 0],
                    [2, 0, 1],
                    [2, 1, 0],
                ]) {
                    const p = [x, j, z];
                    tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    for (const axis of order) {
                        p[axis]!++;
                        tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    }
                }
    return { position, tetrahedra };
}

/** A altura do nó mais baixo e a do mais alto de um cubo elástico de 64 nós. */
function lowestOf(f: Float32Array): { bottom: number; top: number } {
    const stride = FEMSchema.stride / 4;
    let bottom = Infinity;
    let top = -Infinity;
    for (let i = 0; i < 64; i++) {
        bottom = Math.min(bottom, f[i * stride + 1]!);
        top = Math.max(top, f[i * stride + 1]!);
    }
    return { bottom, top };
}

async function open(
    profiling?: 'passes' | 'frame',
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
        ...(profiling !== undefined ? { profiling } : {}),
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

/**
 * A altura da superfície do fluido longe do cubo: a mediana das 5 % partículas mais altas fora da coluna dele (em volta
 * de `cx`, `cz`: o cubo que boia anda).
 */
function levelOf(f: Float32Array, stride: number, count: number, cx = 0, cz = 0): number {
    const ys: number[] = [];
    for (let i = 0; i < count; i++) {
        const [x, y, z] = [f[i * stride]!, f[i * stride + 1]!, f[i * stride + 2]!];
        if (Math.abs(x - cx) < 2 * HALF && Math.abs(z - cz) < 2 * HALF) continue;
        if (y > -1) ys.push(y);
    }
    ys.sort((a, b) => b - a);
    return ys[Math.floor(ys.length * 0.025)] ?? 0;
}

/**
 * Os três fluidos. A superfície do fluido fica meio espaçamento acima do centro das partículas mais altas: cada uma
 * ocupa o seu espaçamento (no MPM também — junto ao corpo que se move, a faixa de um quarto de célula deixa o centro a
 * meio espaçamento da face, e o material acaba nela).
 */
const FLUIDS = {
    pbf: { algorithm: 'PBF', schema: PBFSchema },
    sph: { algorithm: 'SPH', schema: SPHSchema },
    mpm: { algorithm: 'MPM', schema: MPMFluidSchema },
} as const;

/**
 * O cubo de densidade `density` pousado na superfície do fluido já assentado no tanque, com as partículas a
 * `spacing`: onde ele acaba (a média do último segundo), quanto ainda se move nesse segundo, a distância dele às
 * paredes do tanque e o nível do fluido.
 */
async function drop(
    kind: keyof typeof FLUIDS,
    density: number,
    frames: number,
    spacing = SPACING,
): Promise<{ y: number; drift: number; level: number; wall: number }> {
    const { app, close } = await open();
    tank(app);
    if (spacing !== SPACING) app.world.insert(new ParticlePhysics({ particleSpacing: spacing }));
    const { algorithm, schema } = FLUIDS[kind];
    const stride = schema.stride / 4;
    // O mesmo volume de fluido (30 cm no tanque) em qualquer espaçamento.
    const count = Math.round(FLUID * (SPACING / spacing) ** 3);
    const position = block(count, spacing, [-0.35, 0.05, -0.35], 7).flat();
    app.world.insert(new FluidBody({ algorithm, position }));
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 180);
    const settled = new Float32Array((await readPool(app, schema.name)).buffer);
    const surface = levelOf(settled, stride, count) + spacing / 2;
    const cube = new RigidBody({
        shape: 'box',
        halfExtents: [HALF, HALF, HALF],
        mass: density * (2 * HALF) ** 3,
        position: [0, surface + HALF + 0.03, 0],
    });
    app.world.insert(cube);
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, frames - 60);
    const ys: number[] = [];
    let at = { x: 0, z: 0 };
    for (let k = 0; k < 12; k++) {
        await steps(app, 5);
        const r = (await app.resources.read(cube, 'body')) as { pos: number[] };
        ys.push(r.pos[1]!);
        at = { x: r.pos[0]!, z: r.pos[2]! };
    }
    const f = new Float32Array((await readPool(app, schema.name)).buffer);
    const level = levelOf(f, stride, count, at.x, at.z) + spacing / 2;
    close();
    // A folga entre o cubo e as paredes internas do tanque (meia largura 0,5 m).
    const wall = TANK - HALF - Math.max(Math.abs(at.x), Math.abs(at.z));
    return {
        y: ys.reduce((a, b) => a + b, 0) / ys.length,
        drift: Math.max(...ys) - Math.min(...ys),
        level,
        wall,
    };
}

/**
 * O cubo de meia densidade que boia em cada fluido (C8). A fração submersa pela razão de densidades é 50 %; a das
 * partículas difere disso pela camada da superfície livre, da espessura do núcleo, em que a pressão não chega a zero
 * (a camada de cima só tem vizinhas embaixo): a camada de baixo dela precisa de mais pressão para a segurar, e essa
 * pressão empurra a face molhada do corpo sem nada na face seca (no SPH, medido: 360 Pa na camada de cima, onde a
 * hidrostática dá zero). Com 5 cm de espaçamento (núcleo de 6,5 a 10 cm contra um cubo de 20 cm), medido em
 * 2026-12-15: SPH 30, PBF 42 e MPM 61 % submerso; com 2,5 cm, SPH 44, PBF 56 e MPM 44 — o critério fino é o de
 * Arquimedes com a tolerância dessa camada, e o grosso, o mesmo com o dobro dela e mais a folga da oscilação.
 */
async function floats(
    name: string,
    kind: keyof typeof FLUIDS,
    spacing: number,
    band: number,
    ratio = 0.5,
    frames = 420,
): Promise<void> {
    const { y, drift, level, wall } = await drop(kind, ratio * WATER, frames, spacing);
    const submerged = (level - (y - HALF)) / (2 * HALF);
    log(
        `${name}: o cubo com o centro a ${(y * 100).toFixed(1)} cm (${(wall * 100).toFixed(0)} cm das paredes), movendo-se ${(drift * 100).toFixed(2)} cm no último segundo; o fluido a ${(level * 100).toFixed(1)} cm — ${(submerged * 100).toFixed(0)} % submerso (${(ratio * 100).toFixed(0)} % pela razão de densidades)`,
    );
    check(
        y - HALF > 0.03,
        `${name}: o cubo assentou no fundo (base a ${((y - HALF) * 100).toFixed(1)} cm)`,
    );
    check(
        y < level + 2 * HALF,
        `${name}: o cubo foi lançado (centro a ${(y * 100).toFixed(1)} cm)`,
    );
    // Encostado na parede, o contato com ela segura o cubo: a altura não mede mais o empuxo.
    check(wall > 0.02, `${name}: o cubo derivou até a parede (${(wall * 100).toFixed(1)} cm)`);
    check(
        Math.abs(submerged - ratio) < band,
        `${name}: ${(submerged * 100).toFixed(0)} % submerso (${((ratio - band) * 100).toFixed(0)} a ${((ratio + band) * 100).toFixed(0)})`,
    );
    check(
        Math.abs(drift) < 0.01,
        `${name}: o cubo não assentou (${(drift * 100).toFixed(2)} cm em 1 s)`,
    );
}

/** Os esquemas dos fluidos pelo solver. */
const FLUID_SCHEMAS = { SPH: SPHSchema, PBF: PBFSchema, MPM: MPMFluidSchema } as const;

/**
 * Dois fluidos de solvers diferentes (C10): 1200 partículas de `lower` com a densidade `below` assentam no tanque e um
 * bloco de 343 de `upper` com a densidade `above` cai sobre elas. Depois de 7 s, o mais denso tem a altura média menor,
 * e nenhuma partícula de um fica dentro de uma do outro.
 */
async function twoFluids(
    name: string,
    upper: keyof typeof FLUID_SCHEMAS,
    above: number,
    lower: keyof typeof FLUID_SCHEMAS,
    below: number,
): Promise<void> {
    const { app, close } = await open();
    tank(app);
    const lowerMaterial = new MechanicalMaterial({ density: below });
    const upperMaterial = new MechanicalMaterial({ density: above });
    app.world.insert(lowerMaterial);
    app.world.insert(upperMaterial);
    const bottom = 1200;
    app.world.insert(
        new FluidBody({
            algorithm: lower,
            material: lowerMaterial,
            position: block(bottom, SPACING, [-0.35, 0.05, -0.35], 7).flat(),
        }),
    );
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 150);
    const count = 343;
    app.world.insert(
        new FluidBody({
            algorithm: upper,
            material: upperMaterial,
            position: block(count, SPACING, [-0.175, 0.6, -0.175], 5).flat(),
        }),
    );
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 420);
    const top = new Float32Array((await readPool(app, FLUID_SCHEMAS[upper].name)).buffer);
    const base = new Float32Array((await readPool(app, FLUID_SCHEMAS[lower].name)).buffer);
    close();
    const ts = FLUID_SCHEMAS[upper].stride / 4;
    const bs = FLUID_SCHEMAS[lower].stride / 4;
    const meanY = (f: Float32Array, stride: number, n: number): number => {
        let sum = 0;
        for (let i = 0; i < n; i++) sum += f[i * stride + 1]!;
        return sum / n;
    };
    const yTop = meanY(top, ts, count);
    const yBase = meanY(base, bs, bottom);
    // Partículas do bloco com uma do outro fluido a menos de meio diâmetro do centro: uma dentro da outra.
    let inside = 0;
    for (let i = 0; i < count; i++) {
        let near = false;
        for (let j = 0; j < bottom && !near; j++)
            near =
                Math.hypot(
                    top[i * ts]! - base[j * bs]!,
                    top[i * ts + 1]! - base[j * bs + 1]!,
                    top[i * ts + 2]! - base[j * bs + 2]!,
                )
                < SPACING / 2;
        if (near) inside++;
    }
    log(
        `${name}: o ${upper} (${above} kg/m³) que caiu com a altura média a ${(yTop * 100).toFixed(1)} cm e o ${lower} (${below} kg/m³) a ${(yBase * 100).toFixed(1)} cm; ${inside} de ${count} partículas de um com uma do outro a menos de meio diâmetro`,
    );
    const heavyLow = above > below ? yTop < yBase : yBase < yTop;
    check(
        heavyLow,
        `${name}: o fluido mais denso não foi ao fundo (${upper} ${(yTop * 100).toFixed(1)}, ${lower} ${(yBase * 100).toFixed(1)} cm)`,
    );
    check(inside <= count * 0.03, `${name}: ${inside} partículas de um fluido dentro das do outro`);
}

/**
 * Uma esfera rígida de 2 kg solta `drop` acima de um cubo elástico (FEM) de 30 cm: devagar, pousa em cima dele,
 * afundando-o um pouco; a 5 m/s (C11), não atravessa entre os nós.
 */
async function softFem(name: string, drop: number): Promise<void> {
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
    // O cubo assenta sozinho; a esfera é solta `drop` acima do topo dele.
    await steps(app, 90);
    const before = await top();
    const ball = new RigidBody({
        shape: 'sphere',
        radius: 0.1,
        mass: 2,
        position: [0, before + 0.05 + 0.1 + drop, 0],
    });
    app.world.insert(ball);
    await app.whenReady({ timeoutMs: 180_000 });
    if (drop > 0.5) {
        // A 5 m/s (C11): o centro da esfera nunca desce abaixo do meio do cubo dentro da área dele — ela quica, e pode
        // rolar para fora, mas não atravessa entre os nós.
        let lowest = Infinity;
        for (let k = 0; k < 90; k++) {
            await steps(app, 1);
            const r = (await app.resources.read(ball, 'body')) as { pos: number[] };
            if (Math.abs(r.pos[0]!) < 0.15 && Math.abs(r.pos[2]!) < 0.15)
                lowest = Math.min(lowest, r.pos[1]!);
        }
        log(
            `${name}: a esfera de 2 kg a ${Math.sqrt(2 * 9.81 * drop).toFixed(1)} m/s com o centro no máximo a ${(lowest * 100).toFixed(1)} cm dentro da área do cubo (o topo dele a ${(before * 100).toFixed(1)} cm)`,
        );
        check(
            lowest > 0.06 + 0.15 + 0.1,
            `${name}: a esfera atravessou o cubo (centro a ${(lowest * 100).toFixed(1)} cm dentro da área dele)`,
        );
        close();
        return;
    }
    await steps(app, 240);
    const early = await stateOf(app, ball);
    await steps(app, 60);
    const { y } = await stateOf(app, ball);
    const drift = y - early.y;
    const center = await top();
    log(
        `${name}: a esfera de 2 kg com o centro a ${(y * 100).toFixed(1)} cm, movendo-se ${(drift * 100).toFixed(2)} cm em 1 s; o topo do cubo elástico embaixo dela desceu de ${(before * 100).toFixed(2)} para ${(center * 100).toFixed(2)} cm`,
    );
    check(y > 0.3, `${name}: a esfera atravessou o cubo (centro a ${(y * 100).toFixed(1)} cm)`);
    check(y < 0.6, `${name}: a esfera não pousou (centro a ${(y * 100).toFixed(1)} cm)`);
    check(
        Math.abs(drift) < 0.02,
        `${name}: a esfera não assentou (${(drift * 100).toFixed(2)} cm/s)`,
    );
    check(center < before - 0.001, '${name}: o cubo não afundou embaixo da esfera');
    close();
}

/**
 * O pano permeável (C21): o bloco de fluido do `fluid-cloth` cai num pano do mesmo tamanho com a permeância `k`
 * (m/(Pa·s)) e, depois de 4 s, a fração do fluido que ficou acima dele (as partículas acima de 45 cm: o pano cede até
 * ~60 cm, e a água que passa cai no chão).
 */
async function permeableCloth(
    k: number,
): Promise<{ above: number; crossed: number; predicted: number }> {
    const { app, close } = await open();
    ground(app);
    const n = 21;
    const s = 0.04;
    const sheet = clothOf(n, s, 0.8);
    const material = new MechanicalMaterial({ density: 200, permeability: k });
    app.world.insert(material);
    app.world.insert(
        new SoftBody({
            algorithm: 'XPBD',
            material,
            position: sheet.position,
            mass: sheet.mass,
            edges: { a: sheet.a, b: sheet.b, restLength: sheet.rest, compliance: 1e-4 },
        }),
    );
    const count = 216;
    const side = 6 * SPACING;
    app.world.insert(
        new FluidBody({
            algorithm: 'PBF',
            position: block(count, SPACING, [-side / 2, 0.95, -side / 2], 3).flat(),
        }),
    );
    await app.whenReady({ timeoutMs: 180_000 });
    const fs = PBFSchema.stride / 4;
    const cs = XPBDSoftSchema.stride / 4;
    const pressureAt = PBFSchema.offsetOf('pressure') / 4;
    /**
     * As partículas acima de 45 cm (o pano cede até ~60 cm; a água que passa cai no chão) e a vazão de Darcy prevista
     * (partículas por segundo): a soma de k p / s nas encostadas no pano (a menos do raio delas e o do nó de um nó).
     */
    const sample = async (): Promise<{ above: number; rate: number }> => {
        const f = new Float32Array((await readPool(app, PBFSchema.name)).buffer);
        const c = new Float32Array((await readPool(app, XPBDSoftSchema.name)).buffer);
        let above = 0;
        let rate = 0;
        const reach = SPACING / 2 + SoftBody.CONTACT_RADIUS;
        for (let i = 0; i < count; i++) {
            const [x, y, z] = [f[i * fs]!, f[i * fs + 1]!, f[i * fs + 2]!];
            if (y > 0.45) above++;
            let touching = false;
            for (let j = 0; j < n * n && !touching; j++)
                touching =
                    Math.hypot(x - c[j * cs]!, y - c[j * cs + 1]!, z - c[j * cs + 2]!) < reach;
            if (touching) rate += (k * Math.max(f[i * fs + pressureAt]!, 0)) / SPACING;
        }
        return { above, rate };
    };
    await steps(app, 90);
    const first = await sample();
    await steps(app, 60);
    const second = await sample();
    await steps(app, 90);
    const last = await sample();
    close();
    return {
        above: last.above / count,
        crossed: first.above - second.above,
        predicted: 0.5 * (first.rate + second.rate),
    };
}

async function main(): Promise<void> {
    for (const kind of ['pbf', 'sph', 'mpm'] as const) {
        if (wants(`float-${kind}`)) await floats(`float-${kind}`, kind, SPACING, 0.25);
        if (wants(`float-${kind}-fino`)) await floats(`float-${kind}-fino`, kind, SPACING / 2, 0.1);
    }
    // O corpo leve (C9): no MPM, os nós da grade que tocam o cubo com um décimo da densidade da água somam mais massa
    // que a dele, e ela entra como massa adicionada. Com a soma das partículas reduzida a M / massa que toca, o cubo
    // chegava ao mesmo equilíbrio mas oscilava sem parar (3,3 cm/s depois de 20 s); com a massa adicionada no impulso do
    // quadro inteiro, assenta (0,1 cm/s) a 9 % submerso.
    if (wants('float-leve')) await floats('float-leve', 'mpm', SPACING, 0.25, 0.1, 1200);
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
    if (wants('soft-fem')) await softFem('soft-fem', 0.1);
    if (wants('soft-fem-rapido')) await softFem('soft-fem-rapido', 1.27);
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
        await steps(app, 240);
        // A esfera no pano sem amortecimento ainda oscila um pouco: a posição média de um segundo contra a do segundo
        // seguinte (a diferença de dois instantes dependia da fase — mudou com a ordem das cores do pano, T074).
        const meanY = async (): Promise<number> => {
            let sum = 0;
            for (let k = 0; k < 15; k++) {
                await steps(app, 4);
                sum += (await stateOf(app, ball)).y;
            }
            return sum / 15;
        };
        const early = await meanY();
        const y = await meanY();
        const drift = y - early;
        const f = new Float32Array((await readPool(app, XPBDSoftSchema.name)).buffer);
        const stride = XPBDSoftSchema.stride / 4;
        const middle = f[at((n - 1) / 2, (n - 1) / 2) * stride + 1]!;
        // A esfera apoia-se nas partículas do pano em volta do centro dela: a mais próxima fica à distância de contato
        // (o raio da esfera mais o de contato das partículas).
        const ballAt = (await app.resources.read(ball, 'body')) as { pos: number[] };
        let nearest = Infinity;
        for (let i = 0; i < n * n; i++)
            nearest = Math.min(
                nearest,
                Math.hypot(
                    f[i * stride]! - ballAt.pos[0]!,
                    f[i * stride + 1]! - ballAt.pos[1]!,
                    f[i * stride + 2]! - ballAt.pos[2]!,
                ),
            );
        const touch = 0.1 + SoftBody.CONTACT_RADIUS;
        log(
            `soft-xpbd: a esfera de 0,5 kg com o centro a ${(y * 100).toFixed(1)} cm, movendo-se ${(drift * 100).toFixed(2)} cm em 1 s; o meio do pano a ${(middle * 100).toFixed(1)} cm (as bordas presas a 80); a partícula mais próxima a ${(nearest * 100).toFixed(2)} cm do centro (contato: ${(touch * 100).toFixed(0)} cm)`,
        );
        check(
            y > 0.5,
            `soft-xpbd: a esfera atravessou o pano (centro a ${(y * 100).toFixed(1)} cm)`,
        );
        check(
            Math.abs(nearest - touch) < 0.01,
            `soft-xpbd: a esfera não está apoiada no pano (a partícula mais próxima a ${(nearest * 100).toFixed(2)} cm; contato ${(touch * 100).toFixed(0)} ± 1 cm)`,
        );
        check(middle < 0.79, 'soft-xpbd: o pano não cedeu embaixo da esfera');
        check(
            Math.abs(drift) < 0.01,
            `soft-xpbd: a esfera não assentou (${(drift * 100).toFixed(2)} cm em 1 s)`,
        );
        close();
    }
    if (wants('fluid-cloth')) {
        // Um bloco de fluido (PBF) cai num pano (XPBD) preso pelas bordas: o pano cede com o peso, e o fluido escorre
        // pelas bordas e pelo pano até o chão. O pano não declara permeabilidade: quanto passa por ele não é critério,
        // nem quanto ele estica (é o da elasticidade declarada). O critério é o que vale para qualquer pano — a energia
        // do conjunto não cresce, nenhuma partícula sai mais rápida que a queda livre, o pano cede e não desaba — e que o
        // contato transmite o peso do fluido como as restrições do próprio pano (spec 045, T051b): assentado, o meio do
        // pano fica onde fica o do mesmo pano, sem fluido, com o peso do fluido assentado em cada nó.
        const { app, close } = await open();
        ground(app);
        const n = 21;
        const s = 0.04;
        const sheet = clothOf(n, s, 0.8);
        app.world.insert(
            new SoftBody({
                algorithm: 'XPBD',
                position: sheet.position,
                mass: sheet.mass,
                edges: { a: sheet.a, b: sheet.b, restLength: sheet.rest, compliance: 1e-4 },
            }),
        );
        const count = 216;
        const side = 6 * SPACING;
        const start = block(count, SPACING, [-side / 2, 0.95, -side / 2], 3);
        app.world.insert(new FluidBody({ algorithm: 'PBF', position: start.flat() }));
        await app.whenReady({ timeoutMs: 180_000 });
        const g = 9.81;
        // A massa de uma partícula de fluido (ρ₀ s³, o `ParticlePhysics` padrão) e a de cada nó solto do pano.
        const fluidMass = 1000 * SPACING ** 3;
        const top = Math.max(...start.map((p) => p[1]));
        const fs = PBFSchema.stride / 4;
        const cs = XPBDSoftSchema.stride / 4;
        const fv = PBFSchema.offsetOf('vel') / 4;
        const cv = XPBDSoftSchema.offsetOf('vel') / 4;
        const center = Math.floor(n / 2) * (n + 1);
        // As partículas vistas embaixo do pano dentro da área dele, em qualquer amostra: as que vazaram por ele (a que
        // cai por cima da borda presa passa por fora da área).
        const through = new Set<number>();
        /** A energia cinética e potencial do fluido e dos nós soltos do pano (J), a maior velocidade do fluido e o meio do pano. */
        const measure = async (): Promise<{
            energy: number;
            fastest: number;
            middle: number;
            stretch: number;
        }> => {
            const f = new Float32Array((await readPool(app, PBFSchema.name)).buffer);
            const c = new Float32Array((await readPool(app, XPBDSoftSchema.name)).buffer);
            let energy = 0;
            let fastest = 0;
            for (let i = 0; i < count; i++) {
                const v2 =
                    f[i * fs + fv]! ** 2 + f[i * fs + fv + 1]! ** 2 + f[i * fs + fv + 2]! ** 2;
                energy += fluidMass * (0.5 * v2 + g * f[i * fs + 1]!);
                fastest = Math.max(fastest, Math.sqrt(v2));
                const ix = Math.round(f[i * fs]! / s + (n - 1) / 2);
                const iz = Math.round(f[i * fs + 2]! / s + (n - 1) / 2);
                if (ix <= 0 || iz <= 0 || ix >= n - 1 || iz >= n - 1) continue;
                if (f[i * fs + 1]! < c[(ix + n * iz) * cs + 1]! - 0.02) through.add(i);
            }
            for (let i = 0; i < n * n; i++) {
                const m = sheet.mass[i]!;
                if (m === 0) continue;
                const v2 =
                    c[i * cs + cv]! ** 2 + c[i * cs + cv + 1]! ** 2 + c[i * cs + cv + 2]! ** 2;
                energy += m * (0.5 * v2 + g * c[i * cs + 1]!);
            }
            let stretch = 0;
            for (let e = 0; e < sheet.a.length; e++) {
                const [a, b] = [sheet.a[e]! * cs, sheet.b[e]! * cs];
                const length = Math.hypot(
                    c[a]! - c[b]!,
                    c[a + 1]! - c[b + 1]!,
                    c[a + 2]! - c[b + 2]!,
                );
                stretch = Math.max(stretch, length / sheet.rest[e]!);
            }
            return { energy, fastest, middle: c[center * cs + 1]!, stretch };
        };
        const first = await measure();
        let gained = 0;
        let fastest = 0;
        let lowest = first.middle;
        let stretch = 0;
        /** O meio do pano e o maior estiramento assentados: a média das amostras do último meio segundo. */
        let settled = 0;
        let settledStretch = 0;
        for (let k = 0; k < 30; k++) {
            await steps(app, 5);
            const m = await measure();
            gained = Math.max(gained, (m.energy - first.energy) / first.energy);
            fastest = Math.max(fastest, m.fastest);
            lowest = Math.min(lowest, m.middle);
            stretch = Math.max(stretch, m.stretch);
            if (k >= 24) {
                settled += m.middle / 6;
                settledStretch += m.stretch / 6;
            }
        }
        // A carga assentada: cada partícula de fluido em cima do pano pesa no nó solto mais perto dela na horizontal (a
        // coluna de fluido sobre um nó o empurra pela pressão).
        const load = sheet.mass.map(() => 0);
        // As que não estão em cima: as de fora da área do pano (escorreram pela borda) e as de baixo dele (vazaram).
        let spilled = 0;
        let leaked = 0;
        // A mais baixa das de fora: na borda presa (80 cm) ou no chão.
        let lowestSpilled = Infinity;
        {
            const f = new Float32Array((await readPool(app, PBFSchema.name)).buffer);
            const c = new Float32Array((await readPool(app, XPBDSoftSchema.name)).buffer);
            for (let i = 0; i < count; i++) {
                const [x, y, z] = [f[i * fs]!, f[i * fs + 1]!, f[i * fs + 2]!];
                const ix = Math.round(x / s + (n - 1) / 2);
                const iz = Math.round(z / s + (n - 1) / 2);
                if (ix <= 0 || iz <= 0 || ix >= n - 1 || iz >= n - 1) {
                    spilled++;
                    lowestSpilled = Math.min(lowestSpilled, y);
                    continue;
                }
                const node = ix + n * iz;
                if (y < c[node * cs + 1]! - 0.02) {
                    leaked++;
                    continue;
                }
                load[node]! += fluidMass;
            }
        }
        close();
        // A referência: o mesmo pano, sem fluido, com a carga assentada nos próprios nós.
        const reference = await open();
        ground(reference.app);
        reference.app.world.insert(
            new SoftBody({
                algorithm: 'XPBD',
                position: sheet.position,
                mass: sheet.mass.map((m, i) => (m === 0 ? 0 : m + load[i]!)),
                edges: { a: sheet.a, b: sheet.b, restLength: sheet.rest, compliance: 1e-4 },
            }),
        );
        await reference.app.whenReady({ timeoutMs: 180_000 });
        await steps(reference.app, 120);
        let loaded = 0;
        let loadedStretch = 0;
        for (let k = 0; k < 6; k++) {
            await steps(reference.app, 5);
            const c = new Float32Array((await readPool(reference.app, XPBDSoftSchema.name)).buffer);
            loaded += c[center * cs + 1]! / 6;
            let most = 0;
            for (let e = 0; e < sheet.a.length; e++) {
                const [a, b] = [sheet.a[e]! * cs, sheet.b[e]! * cs];
                const length = Math.hypot(
                    c[a]! - c[b]!,
                    c[a + 1]! - c[b + 1]!,
                    c[a + 2]! - c[b + 2]!,
                );
                most = Math.max(most, length / sheet.rest[e]!);
            }
            loadedStretch += most / 6;
        }
        reference.close();
        // A maior velocidade possível: a da queda livre do topo do bloco até o chão.
        const free = Math.sqrt(2 * g * top);
        log(
            `fluid-cloth: a energia variou no máximo ${(gained * 100).toFixed(2)} % acima da inicial (${first.energy.toFixed(1)} J); o fluido a no máximo ${fastest.toFixed(2)} m/s (queda livre ${free.toFixed(2)}); o meio do pano desceu até ${(lowest * 100).toFixed(1)} cm (as bordas presas a 80); o maior estiramento ${stretch.toFixed(2)}×; assentado, o meio a ${(settled * 100).toFixed(1)} cm e o maior estiramento ${settledStretch.toFixed(3)}× (com o peso nos nós: ${(loaded * 100).toFixed(1)} cm e ${loadedStretch.toFixed(3)}×)`,
        );
        check(gained < 0.005, `fluid-cloth: a energia cresceu ${(gained * 100).toFixed(2)} %`);
        check(
            fastest < 1.05 * free,
            `fluid-cloth: uma partícula a ${fastest.toFixed(2)} m/s, acima da queda livre (${free.toFixed(2)})`,
        );
        check(
            lowest < 0.78,
            `fluid-cloth: o pano não cedeu com o fluido (meio a ${(lowest * 100).toFixed(1)} cm)`,
        );
        check(lowest > 0.3, `fluid-cloth: o pano desabou (meio a ${(lowest * 100).toFixed(1)} cm)`);
        const held = load.reduce((a, b) => a + b, 0) / (count * fluidMass);
        log(
            `fluid-cloth: ${(held * 100).toFixed(0)} % do fluido assentado em cima do pano; ${spilled} de ${count} partículas fora da área dele (a mais baixa a ${(lowestSpilled * 100).toFixed(1)} cm) e ${leaked} embaixo dele; ${through.size} passaram por ele em alguma amostra`,
        );
        // O pano sem permeância não deixa o fluido passar (C12): o que sai, sai por cima da borda presa.
        check(
            through.size === 0 && leaked === 0,
            `fluid-cloth: ${Math.max(through.size, leaked)} partículas vazaram pelo pano sem permeância`,
        );
        // A mesma carga, o mesmo estiramento: o contato transmite o peso como as restrições do pano (o fluido ainda se
        // mexe um pouco, e a referência está parada — a flecha tem folga de 4 cm, o estiramento de 5 %).
        check(
            Math.abs(settledStretch / loadedStretch - 1) < 0.05,
            `fluid-cloth: assentado, o pano estica ${settledStretch.toFixed(3)}×, e com o mesmo peso nos nós ${loadedStretch.toFixed(3)}×`,
        );
        check(
            Math.abs(settled - loaded) < 0.04,
            `fluid-cloth: assentado, o meio do pano a ${(settled * 100).toFixed(1)} cm, e com o mesmo peso nos nós a ${(loaded * 100).toFixed(1)} cm`,
        );
    }
    if (wants('contact-cost')) {
        // O custo de GPU por quadro da cena do fluid-cloth com o contato entre solvers a cada rodada dos subpassos deles
        // (spec 045, T051b): o quadro inteiro (sem marcas de tempo por passe, que inflam os estágios de muitos passes),
        // a mediana dos quadros estáveis, como fração do quadro de 60 Hz.
        const { app, close } = await open('frame');
        ground(app);
        const n = 21;
        const sheet = clothOf(n, 0.04, 0.8);
        app.world.insert(
            new SoftBody({
                algorithm: 'XPBD',
                position: sheet.position,
                mass: sheet.mass,
                edges: { a: sheet.a, b: sheet.b, restLength: sheet.rest, compliance: 1e-4 },
            }),
        );
        const side = 6 * SPACING;
        app.world.insert(
            new FluidBody({
                algorithm: 'PBF',
                position: block(216, SPACING, [-side / 2, 0.95, -side / 2], 3).flat(),
            }),
        );
        await app.whenReady({ timeoutMs: 180_000 });
        const timings: GpuFrameTimedPayload[] = [];
        const off = app.events.on('gpuFrameTimed', (e) => timings.push(e));
        for (let i = 0; i < 90; i++) {
            app.step(1 / 60);
            await new Promise((r) => setTimeout(r, 8));
        }
        // As últimas leituras chegam depois do último quadro; os quadros vazios daqui não entram na medida.
        for (let i = 0; i < 20; i++) {
            app.step(0);
            await new Promise((r) => setTimeout(r, 16));
        }
        off();
        const steady = timings.slice(10, 90).map((t) => t.totalMs);
        const ms = [...steady].sort((a, b) => a - b)[steady.length >> 1] ?? 0;
        log(
            `contact-cost: o quadro da cena ${ms.toFixed(3)} ms de GPU (${((ms / (1000 / 60)) * 100).toFixed(2)} % do quadro de 60 Hz), ${steady.length} quadros`,
        );
        check(steady.length >= 40, `contact-cost: ${steady.length} quadros medidos`);
        close();
    }
    if (wants('soft-float')) {
        // Um cubo elástico (FEM) com menos da metade da densidade da água, pousado no tanque de PBF: boia. A água tem 60 cm,
        // o dobro da dos outros casos: inclinado, com uma quina embaixo, o cubo de 30 cm desce 25 cm nela.
        const { app, close } = await open();
        const water = 2 * FLUID;
        tank(app);
        app.world.insert(
            new FluidBody({
                algorithm: 'PBF',
                position: block(water, SPACING, [-0.35, 0.05, -0.35], 7).flat(),
            }),
        );
        await app.whenReady({ timeoutMs: 180_000 });
        await steps(app, 180);
        const settled = new Float32Array((await readPool(app, PBFSchema.name)).buffer);
        const surface = levelOf(settled, PBFSchema.stride / 4, water) + SPACING / 2;
        const cube = jellyOf(3, 0.1, surface + 0.1);
        app.world.insert(
            new SoftBody({
                algorithm: 'FEM',
                position: cube.position,
                mass: 0.15,
                tetrahedra: cube.tetrahedra,
                elastic: { youngModulus: 50_000, poissonRatio: 0.3 },
            }),
        );
        await app.whenReady({ timeoutMs: 180_000 });
        await steps(app, 300);
        const first = lowestOf(new Float32Array((await readPool(app, FEMSchema.name)).buffer));
        await steps(app, 60);
        const nodes = new Float32Array((await readPool(app, FEMSchema.name)).buffer);
        const low = lowestOf(nodes);
        const fluid = new Float32Array((await readPool(app, PBFSchema.name)).buffer);
        const level = levelOf(fluid, PBFSchema.stride / 4, water) + SPACING / 2;
        const top = low.top;
        // A fração dos nós acima da superfície do fluido: não depende da pose (o cubo leve boia de face ou inclinado,
        // com uma aresta embaixo, conforme o respingo); afundado, é zero.
        const stride = FEMSchema.stride / 4;
        // Os 64 nós do cubo (4 × 4 × 4), no começo do pool.
        const count = 64;
        let above = 0;
        for (let k = 0; k < count; k++) if (nodes[k * stride + 1]! > level) above++;
        const out = above / count;
        // A folga entre o fluido e a superfície do cubo (C11): o cubo pelos eixos dos nós (4 × 4 × 4, a do canto 0 na
        // origem local), cada partícula de fluido pela distância com sinal à caixa dele, menos o raio dela; a média das
        // dez mais próximas. Com as esferas dos nós fechando o volume, a folga era de ~5 cm.
        const node = (x: number, y: number, z: number): [number, number, number] => {
            const o = (x + 4 * (y + 4 * z)) * stride;
            return [nodes[o]!, nodes[o + 1]!, nodes[o + 2]!];
        };
        const origin = node(0, 0, 0);
        const axes = [node(3, 0, 0), node(0, 3, 0), node(0, 0, 3)].map((p) =>
            p.map((v, k) => v - origin[k]!),
        );
        const sizes = axes.map((a) => Math.hypot(...a));
        const units = axes.map((a, k) => a.map((v) => v / sizes[k]!));
        const ps = PBFSchema.stride / 4;
        const gaps: number[] = [];
        for (let i = 0; i < water; i++) {
            const rel = [0, 1, 2].map((k) => fluid[i * ps + k]! - origin[k]!);
            // A distância com sinal à caixa [0, tamanho] em cada eixo.
            const q = units.map((u, k) => {
                const t = rel[0]! * u[0]! + rel[1]! * u[1]! + rel[2]! * u[2]!;
                return Math.max(-t, t - sizes[k]!);
            });
            const outside = Math.hypot(...q.map((v) => Math.max(v, 0)));
            const d = outside > 0 ? outside : Math.max(...q);
            gaps.push(d - SPACING / 2);
        }
        gaps.sort((a, b) => a - b);
        const gap = gaps.slice(0, 10).reduce((a, b) => a + b, 0) / 10;
        // A fração submersa do volume (C34): 4 × 4 × 4 pontos em cada uma das 27 células, interpolados dos 8 nós dela
        // (vale de face, de aresta ou de quina para baixo). Pela razão de densidades (9,6 kg em 0,027 m³ contra a água):
        // 35,6 %.
        let below = 0;
        let samples = 0;
        for (let cz = 0; cz < 3; cz++)
            for (let cy = 0; cy < 3; cy++)
                for (let cx = 0; cx < 3; cx++)
                    for (let k = 0; k < 64; k++) {
                        const [u, v, w] = [
                            (k % 4) + 0.5,
                            (Math.floor(k / 4) % 4) + 0.5,
                            Math.floor(k / 16) + 0.5,
                        ].map((t) => t / 4);
                        let y = 0;
                        for (let c = 0; c < 8; c++) {
                            const [dx, dy, dz] = [c & 1, (c >> 1) & 1, (c >> 2) & 1];
                            const weight =
                                (dx === 1 ? u! : 1 - u!)
                                * (dy === 1 ? v! : 1 - v!)
                                * (dz === 1 ? w! : 1 - w!);
                            y += weight * node(cx + dx, cy + dy, cz + dz)[1];
                        }
                        samples++;
                        if (y < level) below++;
                    }
        const submerged = below / samples;
        const expected = (count * 0.15) / (0.3 ** 3 * 1000);
        log(
            `soft-float: o cubo elástico com a base a ${(low.bottom * 100).toFixed(1)} cm e o topo a ${(top * 100).toFixed(1)} cm, ${(out * 100).toFixed(0)} % dos nós acima do fluido, movendo-se ${((low.bottom - first.bottom) * 100).toFixed(2)} cm em 1 s; o fluido a ${(level * 100).toFixed(1)} cm; ${(submerged * 100).toFixed(1)} % do volume submerso (${(expected * 100).toFixed(1)} % pela razão de densidades); a folga entre o fluido e a superfície do cubo, ${(gap * 100).toFixed(1)} cm`,
        );
        check(
            out > 0.1,
            `soft-float: o cubo elástico afundou (${(out * 100).toFixed(0)} % dos nós acima do fluido)`,
        );
        check(
            top > level,
            `soft-float: o cubo elástico ficou submerso (topo a ${(top * 100).toFixed(1)} cm)`,
        );
        check(
            low.bottom < level,
            `soft-float: o cubo elástico não tocou o fluido (base a ${(low.bottom * 100).toFixed(1)} cm)`,
        );
        // A pressão do fluido nas faces (C34): a fração submersa a 15 pontos da razão de densidades — a camada da superfície
        // livre, da espessura do núcleo (2,5 cm de profundidade, uns 10 pontos neste cubo; como na C8).
        check(
            Math.abs(submerged - expected) < 0.15,
            `soft-float: ${(submerged * 100).toFixed(0)} % do volume submerso (${(expected * 100).toFixed(0)} ± 15)`,
        );
        // A película das faces (meio centímetro) e a folga do contato: o fluido encosta na superfície do corpo (C11).
        check(
            Math.abs(gap) < 0.015,
            `soft-float: o fluido a ${(gap * 100).toFixed(1)} cm da superfície do cubo (as faces o seguram a ${(SoftBody.SURFACE_SKIN * 100).toFixed(1)} cm)`,
        );
        check(
            Math.abs(low.bottom - first.bottom) < 0.02,
            `soft-float: o cubo elástico não assentou (${((low.bottom - first.bottom) * 100).toFixed(2)} cm em 1 s)`,
        );
        close();
    }
    // Dois fluidos de solvers diferentes (C10): um bloco de SPH cai sobre o MPM assentado no tanque. O que é mais denso
    // vai ao fundo pelo outro — o contato entre partículas transmite a pressão de um ao outro (o empuxo) — e as
    // partículas de um não ficam dentro das do outro.
    if (wants('cloth-permeable')) {
        // A água passa pelo pano na taxa declarada (C21). Com 5 × 10⁻⁵ m/(Pa·s), a vazão muda devagar: entre 1,5 e 2,5 s
        // atravessa o que a lei de Darcy manda (a soma de k p / s nas partículas encostadas, a 2× para cima ou para
        // baixo). Com 2 × 10⁻⁴ — o algodão de malha aberta — a maior parte passa em 4 s; com 10⁻⁶, quase nada.
        const steady = await permeableCloth(5e-5);
        const open = await permeableCloth(2e-4);
        const tight = await permeableCloth(1e-6);
        log(
            `cloth-permeable: com 5 × 10⁻⁵ m/(Pa·s), ${steady.crossed} partículas atravessaram em 1 s (Darcy: ${steady.predicted.toFixed(1)}); depois de 4 s, ${(open.above * 100).toFixed(0)} % do fluido em cima do pano de 2 × 10⁻⁴ e ${(tight.above * 100).toFixed(0)} % no de 10⁻⁶`,
        );
        const ratio = steady.crossed / Math.max(steady.predicted, 1e-9);
        check(
            ratio > 0.5 && ratio < 2,
            `cloth-permeable: ${steady.crossed} partículas atravessaram em 1 s, e Darcy manda ${steady.predicted.toFixed(1)}`,
        );
        check(
            open.above < 0.5,
            `cloth-permeable: o pano de 2 × 10⁻⁴ segurou ${(open.above * 100).toFixed(0)} % do fluido`,
        );
        check(
            tight.above > 0.8,
            `cloth-permeable: o pano de 10⁻⁶ deixou passar ${((1 - tight.above) * 100).toFixed(0)} %`,
        );
    }
    if (wants('two-fluids')) await twoFluids('two-fluids', 'SPH', 3000, 'MPM', 1000);
    if (wants('two-fluids-leve')) await twoFluids('two-fluids-leve', 'SPH', 300, 'MPM', 1000);
    if (wants('two-fluids-pbf')) await twoFluids('two-fluids-pbf', 'SPH', 300, 'PBF', 1000);
    if (wants('two-fluids-mpm')) await twoFluids('two-fluids-mpm', 'MPM', 300, 'SPH', 1000);
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('COUPLING SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
