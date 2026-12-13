// Spec 008 — Smoke de corpo mole desenhado como malha (US3, SC-001).
//
// Um tecido XPBD 32 × 32 (arestas estruturais e de cisalhamento, preso pelos dois cantos de trás) com `surface`: a
// `SurfaceGeometry` dele é escrita na GPU a cada quadro (`SoftSurfaceFlow`: normais de face e vértices) e desenhada
// pelo forward com `StandardMaterial`, sob uma luz direcional com sombra. E um bloco FEM de 64 nós como sprites.
// Verifica, por cena: a malha (ou os sprites) aparece nos dois quadros capturados (tecido: 30 e 120; FEM, em queda
// livre: 10 e 25) e a imagem muda entre eles; 0 leituras de volta; o último quadro igual à fixture `softSurface-<cena>-<perfil>.png`. No tecido, a sombra
// dele escurece o chão (pixels cinza mais escuros que na mesma cena sem o tecido).
//
// O autocontato (spec 046, T075), pelas medidas:
//   - dobra: um tecido XPBD dobrado ao meio (as duas camadas a 4 cm) cai no chão: a camada de cima fica em cima da de
//     baixo (sem o autocontato, as duas ficam na mesma altura).
//   - pilha: dois tecidos do mesmo solver, um solto 9 cm acima do outro (deitado no chão, fora do raio de contato dele):
//     o de cima fica em cima.
//   - cubos: dois cubos FEM de 30 cm, um solto sobre o outro: o de cima pousa nele (o contato entre partículas é só
//     entre solvers diferentes; entre corpos do mesmo solver, o autocontato).
//   Nos três, a separação passa de um quarto da espessura do contato (um quarto da menor aresta de repouso).
//
// Para rodar: `npm run smoke -- softSurface [--record]`. Resultado: `SOFT SURFACE SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    Camera,
    createScene,
    DirectionalLight,
    GravityField,
    PlaneGeometry,
    PointSpriteMaterial,
    SoftBody,
    StandardMaterial,
    Transform,
} from 'clayflow/web';
import { gpuProfile, readFixture, recording, writeFixture } from './support/fixtures';
import { readPool } from './support/extensionScenes';
import { FEMSchema, XPBDSoftSchema } from '../elements/physics/bodies/schemas';
import { RigidBody } from 'clayflow/web';
import { block } from './support/particleScenes';

const WIDTH = 256;
const HEIGHT = 192;
const SIDE = 32;
const SPACING = 0.05;

function log(msg: string): void {
    console.log(`[softSurface] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

/** Câmera, luz com sombra, chão e gravidade. */
function stage(app: Application): void {
    app.world.insert(
        new Camera({
            fov: Math.PI / 4,
            aspect: WIDTH / HEIGHT,
            aspectMode: 'fixed',
            near: 0.05,
            far: 20,
        }).add(
            new Transform({
                position: [0, 1.2, 3.2, 1],
                rotation: Transform.lookRotation([0, 1.2, 3.2], [0, 0.6, 0]),
            }),
        ),
    );
    app.world.insert(
        new DirectionalLight({
            direction: [-0.2, -1, -0.4, 0],
            color: [1, 1, 1, 1],
            intensity: 1.3,
            castShadow: true,
        }),
    );
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    const floor = new PlaneGeometry({ size: [4, 4] });
    floor.add(new StandardMaterial({ albedo: [0.5, 0.5, 0.5, 1], roughness: 0.9, metallic: 0 }));
    floor.add(new Transform({ position: [0, 0, 0, 1] }));
    app.world.insert(floor);
}

/** Tecido horizontal a 1,4 m, preso pelos dois cantos de trás; arestas estruturais e de cisalhamento; malha de triângulos. */
function cloth(app: Application, transform: Transform = new Transform()): void {
    const position: number[] = [];
    const mass: number[] = [];
    const uvs: number[] = [];
    for (let j = 0; j < SIDE; j++) {
        for (let i = 0; i < SIDE; i++) {
            position.push((i - (SIDE - 1) / 2) * SPACING, 1.4, (j - (SIDE - 1) / 2) * SPACING);
            mass.push(j === 0 && (i === 0 || i === SIDE - 1) ? 0 : 0.01);
            uvs.push(i / (SIDE - 1), j / (SIDE - 1));
        }
    }
    const at = (i: number, j: number): number => j * SIDE + i;
    const a: number[] = [];
    const b: number[] = [];
    const triangles: number[] = [];
    for (let j = 0; j < SIDE; j++) {
        for (let i = 0; i < SIDE; i++) {
            if (i + 1 < SIDE) {
                a.push(at(i, j));
                b.push(at(i + 1, j));
            }
            if (j + 1 < SIDE) {
                a.push(at(i, j));
                b.push(at(i, j + 1));
            }
            if (i + 1 < SIDE && j + 1 < SIDE) {
                a.push(at(i, j), at(i + 1, j));
                b.push(at(i + 1, j + 1), at(i, j + 1));
                // Anti-horário visto de cima (+y).
                triangles.push(
                    at(i, j),
                    at(i, j + 1),
                    at(i + 1, j),
                    at(i + 1, j),
                    at(i, j + 1),
                    at(i + 1, j + 1),
                );
            }
        }
    }
    app.world.insert(
        new SoftBody({
            algorithm: 'XPBD',
            position,
            mass,
            edges: { a, b },
            surface: { triangles, uvs },
        })
            .add(
                // O tecido é de dois lados (T061a): a face de trás desenhada e com sombra.
                new StandardMaterial({
                    albedo: [0.8, 0.25, 0.2, 1],
                    roughness: 0.7,
                    metallic: 0,
                    doubleSided: true,
                }),
            )
            .add(transform),
    );
}

interface Scene {
    readonly name: string;
    readonly build: (app: Application) => void;
    /** Pixels do corpo na imagem (pela cor). */
    readonly pixels: (img: ImageData) => number;
    /** Quadros capturados (o primeiro e o comparado com a fixture). */
    readonly frames: readonly [number, number];
}

/**
 * Pixels avermelhados (o tecido e os sprites são vermelhos; o resto é cinza ou azulado). A razão 1,3: com a curva de tom
 * (AgX, spec 011) o vermelho do tecido aceso sai rosado (vermelho ~1,5× o verde); o chão cinza fica perto de 1 e o
 * fundo azulado abaixo.
 */
function reddish(img: ImageData): number {
    let n = 0;
    for (let i = 0; i < img.data.length; i += 4) {
        const r = img.data[i]!;
        if (r > 40 && r > 1.3 * img.data[i + 1]! && r > 1.3 * img.data[i + 2]!) n++;
    }
    return n;
}

const SCENES: readonly Scene[] = [
    {
        name: 'xpbd-cloth',
        build: (app) => {
            stage(app);
            cloth(app);
        },
        pixels: reddish,
        frames: [30, 120],
    },
    {
        name: 'fem-sprites',
        build: (app) => {
            stage(app);
            // O FEM só integra a gravidade (sem colisão, F5): o bloco cai livre — capturado no começo da queda.
            const position = block(64, 0.1, [-0.15, 1.6, -0.15], 2).flat();
            app.world.insert(
                new SoftBody({ algorithm: 'FEM', position, mass: 0.05 }).add(
                    new PointSpriteMaterial({ color: [1, 0.15, 0.1, 1], radius: 0.04 }),
                ),
            );
        },
        pixels: reddish,
        frames: [10, 25],
    },
];

const engineErrors: string[] = [];

interface Capture {
    readonly early: ImageData;
    readonly late: ImageData;
    readonly readbacks: number;
    readonly profile: string;
}

async function run(
    build: (app: Application) => void,
    name: string,
    frames: readonly [number, number] = [30, 120],
): Promise<Capture> {
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    document.body.appendChild(canvas);
    const app = await Application.create({
        // Antisserrilhado com que as medidas deste smoke foram calibradas (MSAA, o padrão antes da 034; o
        // temporal, padrão agora, tem o smoke `antialiasing`).
        antialias: 'msaa',
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => engineErrors.push(`${name}: ${e.stage}: ${e.message}`));
    let readbacks = 0;
    const readback = app.core.readback.bind(app.core);
    app.core.readback = (spec: Parameters<typeof readback>[0]) => {
        readbacks++;
        return readback(spec);
    };
    build(app);
    const ctx = new OffscreenCanvas(WIDTH, HEIGHT).getContext('2d', { willReadFrequently: true });
    if (ctx === null) throw new Error('canvas 2D indisponível');
    const grab = (): ImageData => {
        ctx.drawImage(canvas, 0, 0);
        return ctx.getImageData(0, 0, WIDTH, HEIGHT);
    };
    for (let i = 0; i < frames[0]; i++) app.step(1 / 60);
    const early = grab();
    for (let i = frames[0]; i < frames[1]; i++) app.step(1 / 60);
    const late = grab();
    const profile = gpuProfile(app);
    app.dispose();
    canvas.remove();
    return { early, late, readbacks, profile };
}

function diff(a: ImageData, b: ImageData): { pixels: number; max: number } {
    let pixels = 0;
    let max = 0;
    for (let i = 0; i < a.data.length; i += 4) {
        let d = 0;
        for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(a.data[i + k]! - b.data[i + k]!));
        if (d > 0) pixels++;
        max = Math.max(max, d);
    }
    return { pixels, max };
}

/** Pixels cinza (chão) mais escuros que os da referência na mesma posição: a sombra do corpo. */
function shadowed(img: ImageData, ref: ImageData): number {
    let n = 0;
    for (let i = 0; i < img.data.length; i += 4) {
        const r = img.data[i]!;
        const g = img.data[i + 1]!;
        const b = img.data[i + 2]!;
        const gray = Math.abs(r - g) < 8 && Math.abs(g - b) < 8;
        if (gray && r + 12 < ref.data[i]!) n++;
    }
    return n;
}

async function toPng(pixels: ImageData): Promise<Uint8Array> {
    const off = new OffscreenCanvas(pixels.width, pixels.height);
    off.getContext('2d')!.putImageData(pixels, 0, 0);
    return new Uint8Array(await (await off.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

async function fromPng(bytes: Uint8Array): Promise<ImageData> {
    const bitmap = await createImageBitmap(new Blob([bytes.slice().buffer], { type: 'image/png' }));
    const off = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = off.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
}

async function main(): Promise<void> {
    const failures: string[] = [];
    const empty = await run(stage, 'empty');
    const emptyAt = new Map<number, ImageData>([[120, empty.late]]);
    for (const scene of SCENES) {
        const first = await run(scene.build, scene.name, scene.frames);
        const early = scene.pixels(first.early);
        const late = scene.pixels(first.late);
        const moved = diff(first.early, first.late).pixels;
        const ref = emptyAt.get(scene.frames[1]);
        const shadow = ref === undefined ? 0 : shadowed(first.late, ref);
        log(
            `${scene.name}: corpo ${early} → ${late} px, ${moved} px mudaram, sombra ${shadow} px, ${first.readbacks} leituras`,
        );
        if (early < 100 || late < 100)
            failures.push(`${scene.name}: o corpo não aparece (${early}/${late} px)`);
        if (moved === 0)
            failures.push(
                `${scene.name}: a imagem não mudou entre os quadros ${scene.frames[0]} e ${scene.frames[1]}`,
            );
        if (first.readbacks > 0)
            failures.push(`${scene.name}: ${first.readbacks} leituras de volta da GPU`);
        if (scene.name === 'xpbd-cloth' && shadow < 100)
            failures.push(`${scene.name}: sem sombra no chão (${shadow} px)`);
        const file = `softSurface-${scene.name}-${first.profile}.png`;
        if (recording()) {
            const second = await run(scene.build, scene.name, scene.frames);
            const d = diff(first.late, second.late);
            if (d.pixels > 0) {
                failures.push(
                    `${scene.name}: duas execuções diferem (${d.pixels} pixels, máx. ${d.max})`,
                );
                continue;
            }
            await writeFixture(file, await toPng(first.late));
            log(`${scene.name}: gravada (${file})`);
            continue;
        }
        const bytes = await readFixture(file);
        if (bytes === null) {
            failures.push(`${scene.name}: sem fixture ${file} (rode com --record)`);
            continue;
        }
        const d = diff(await fromPng(bytes), first.late);
        log(
            `${scene.name}: ${d.pixels === 0 ? 'idêntica' : `${d.pixels} pixels diferentes (máx. ${d.max})`}`,
        );
        if (d.pixels > 0) failures.push(`${scene.name}: ${d.pixels} pixels diferentes`);
    }
    // Spec 044: a malha é desenhada pela matriz de mundo da entidade, e os vértices a desfazem na GPU — o tecido com a
    // entidade deslocada, girada e com escala cai no mesmo lugar do mundo e dá a mesma imagem do tecido sem ela.
    {
        const plain = await run((app) => {
            stage(app);
            cloth(app);
        }, 'cloth-identity');
        const half = Math.PI / 6;
        const posed = await run((app) => {
            stage(app);
            cloth(
                app,
                new Transform({
                    position: [0.7, -0.3, 0.4, 1],
                    rotation: [Math.sin(half) * 0.6, Math.sin(half) * 0.8, 0, Math.cos(half)],
                    scale: [2, 0.5, 1.5, 1],
                }),
            );
        }, 'cloth-posed');
        let far = 0;
        for (let i = 0; i < plain.late.data.length; i += 4) {
            let d = 0;
            for (let k = 0; k < 3; k++)
                d = Math.max(d, Math.abs(plain.late.data[i + k]! - posed.late.data[i + k]!));
            if (d > 8) far++;
        }
        const d = diff(plain.late, posed.late);
        log(
            `tecido com a entidade girada: ${far} pixels além da tolerância (${d.pixels} diferentes, máx. ${d.max})`,
        );
        if (far > 0.002 * WIDTH * HEIGHT)
            failures.push(
                `tecido com a entidade girada: ${far} pixels diferentes do tecido sem ela`,
            );
    }
    await caseSelfContact(failures);
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('SOFT SURFACE SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});

/** Um tecido de `nx` × `nz` partículas, a posição de cada uma por `place(i, k)`: as arestas (estrutura e cisalhamento) e
 * os triângulos. */
function sheet(
    nx: number,
    nz: number,
    place: (i: number, k: number) => [number, number, number],
): { position: number[]; a: number[]; b: number[]; triangles: number[] } {
    const position: number[] = [];
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) position.push(...place(i, k));
    const id = (i: number, k: number): number => i + nx * k;
    const a: number[] = [];
    const b: number[] = [];
    const triangles: number[] = [];
    for (let k = 0; k < nz; k++)
        for (let i = 0; i < nx; i++) {
            if (i + 1 < nx) {
                a.push(id(i, k));
                b.push(id(i + 1, k));
            }
            if (k + 1 < nz) {
                a.push(id(i, k));
                b.push(id(i, k + 1));
            }
            if (i + 1 < nx && k + 1 < nz) {
                a.push(id(i, k), id(i + 1, k));
                b.push(id(i + 1, k + 1), id(i, k + 1));
                triangles.push(
                    id(i, k),
                    id(i, k + 1),
                    id(i + 1, k + 1),
                    id(i, k),
                    id(i + 1, k + 1),
                    id(i + 1, k),
                );
            }
        }
    return { position, a, b, triangles };
}

async function physicsApp(): Promise<{ app: Application; close: () => void }> {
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
    app.events.on('engineError', (e) => engineErrors.push(`engineError: ${e.message}`));
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    app.world.insert(
        new RigidBody({ shape: 'box', mass: 0, halfExtents: [3, 0.5, 3], position: [0, -0.5, 0] }),
    );
    return {
        app,
        close: () => {
            app.dispose();
            canvas.remove();
        },
    };
}

function xpbdCloth(s: ReturnType<typeof sheet>): SoftBody {
    return new SoftBody({
        algorithm: 'XPBD',
        position: s.position,
        mass: 0.02,
        edges: { a: s.a, b: s.b, compliance: 1e-7 },
        surface: { triangles: s.triangles },
    });
}

/** Um cubo FEM de 4 × 4 × 4 nós (lado 30 cm) com a base em `y`. */
function femCube(y: number): SoftBody {
    const side = 4;
    const h = 0.1;
    const position: number[] = [];
    for (let z = 0; z < side; z++)
        for (let yy = 0; yy < side; yy++)
            for (let x = 0; x < side; x++) position.push((x - 1.5) * h, y + yy * h, (z - 1.5) * h);
    const id = (x: number, yy: number, z: number): number => x + side * (yy + side * z);
    const tetrahedra: number[] = [];
    for (let z = 0; z < side - 1; z++)
        for (let yy = 0; yy < side - 1; yy++)
            for (let x = 0; x < side - 1; x++)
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
    return new SoftBody({
        algorithm: 'FEM',
        position,
        mass: 0.5,
        tetrahedra,
        elastic: { youngModulus: 100_000, poissonRatio: 0.3 },
    });
}

function steps(app: Application, frames: number): void {
    app.step(1 / 60, frames);
}

async function caseSelfContact(failures: string[]): Promise<void> {
    const h = 0.05;
    const n = 12;
    const stride = XPBDSoftSchema.stride / 4;
    // A dobra: as linhas 0..n−1 embaixo (a 5 cm), as n..2n−1 por cima, de volta, a 4 cm delas.
    {
        const { app, close } = await physicsApp();
        const gap = 0.04;
        const fold = sheet(n, 2 * n, (i, k) =>
            k < n
                ? [(i - n / 2) * h, 0.05, (k - n / 2) * h]
                : [(i - n / 2) * h, 0.05 + gap, (2 * n - 1 - k - n / 2) * h],
        );
        app.world.insert(xpbdCloth(fold));
        await app.whenReady({ timeoutMs: 120_000 });
        steps(app, 120);
        const f = new Float32Array((await readPool(app, XPBDSoftSchema.name)).buffer);
        let least = Infinity;
        for (let k = 0; k < n - 1; k++)
            for (let i = 0; i < n; i++) {
                const bottom = f[(i + n * k) * stride + 1]!;
                const top = f[(i + n * (2 * n - 1 - k)) * stride + 1]!;
                least = Math.min(least, top - bottom);
            }
        const thick = 0.25 * gap;
        log(
            `dobra: a camada de cima do tecido dobrado ao menos ${(least * 100).toFixed(2)} cm acima da de baixo (espessura ${(thick * 100).toFixed(2)} cm)`,
        );
        if (!(least > 0.25 * thick))
            failures.push(
                `dobra: a camada de cima atravessou a de baixo (${(least * 100).toFixed(2)} cm)`,
            );
        close();
    }
    // A pilha: dois tecidos do mesmo solver.
    {
        const { app, close } = await physicsApp();
        // O de baixo acima do raio de contato com o chão (5 cm): começar dentro dele lança o tecido para cima.
        const lower = sheet(n, n, (i, k) => [(i - n / 2) * h, 0.06, (k - n / 2) * h]);
        const upper = sheet(n - 4, n - 4, (i, k) => [
            (i - n / 2 + 2) * h,
            0.15,
            (k - n / 2 + 2) * h,
        ]);
        const lowerId = app.world.insert(xpbdCloth(lower));
        const upperId = app.world.insert(xpbdCloth(upper));
        await app.whenReady({ timeoutMs: 120_000 });
        steps(app, 120);
        const f = new Float32Array((await readPool(app, XPBDSoftSchema.name)).buffer);
        // Cada corpo pela faixa dele no pool.
        const lowerFirst = app.resources.poolSlotOf(XPBDSoftSchema.name, lowerId) ?? 0;
        const upperFirst = app.resources.poolSlotOf(XPBDSoftSchema.name, upperId) ?? 0;
        let lowerTop = -Infinity;
        let upperBottom = Infinity;
        for (let p = 0; p < n * n; p++)
            lowerTop = Math.max(lowerTop, f[(lowerFirst + p) * stride + 1]!);
        for (let p = 0; p < (n - 4) * (n - 4); p++)
            upperBottom = Math.min(upperBottom, f[(upperFirst + p) * stride + 1]!);
        log(
            `pilha: o tecido de cima com a partícula mais baixa a ${(upperBottom * 100).toFixed(2)} cm; o de baixo com a mais alta a ${(lowerTop * 100).toFixed(2)} cm`,
        );
        if (!(upperBottom - lowerTop > 0.25 * 0.25 * h))
            failures.push(
                `pilha: o tecido de cima atravessou o de baixo (${((upperBottom - lowerTop) * 100).toFixed(2)} cm)`,
            );
        close();
    }
    // Os cubos: dois corpos FEM.
    {
        const { app, close } = await physicsApp();
        const lowerId = app.world.insert(femCube(0.06));
        const upperId = app.world.insert(femCube(0.6));
        await app.whenReady({ timeoutMs: 120_000 });
        steps(app, 150);
        const f = new Float32Array((await readPool(app, FEMSchema.name)).buffer);
        const fs = FEMSchema.stride / 4;
        const lowerFirst = app.resources.poolSlotOf(FEMSchema.name, lowerId) ?? 0;
        const upperFirst = app.resources.poolSlotOf(FEMSchema.name, upperId) ?? 0;
        let lowerTop = -Infinity;
        let upperBottom = Infinity;
        for (let p = 0; p < 64; p++) lowerTop = Math.max(lowerTop, f[(lowerFirst + p) * fs + 1]!);
        for (let p = 0; p < 64; p++)
            upperBottom = Math.min(upperBottom, f[(upperFirst + p) * fs + 1]!);
        log(
            `cubos: o cubo de cima com o nó mais baixo a ${(upperBottom * 100).toFixed(2)} cm; o de baixo com o mais alto a ${(lowerTop * 100).toFixed(2)} cm`,
        );
        if (!(upperBottom - lowerTop > 0.25 * 0.25 * 0.1))
            failures.push(
                `cubos: o cubo de cima entrou no de baixo (${((upperBottom - lowerTop) * 100).toFixed(2)} cm)`,
            );
        close();
    }
}
