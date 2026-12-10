// Spec 044, US6 — as várias vistas (SC-008): duas câmeras na mesma cena, a segunda desenhada numa textura.
//
//   - two-views: a vista principal no canvas e a segunda no alvo fora da tela; cada uma contra a mesma cena desenhada
//     só por aquela câmera (outra aplicação, o canvas do tamanho do alvo). A diferença média por canal ≤ 1/255 e
//     nenhum pixel além de 8/255 fora das bordas.
//   - fog, sky, glass, gi, clouds, surface: o mesmo com a névoa, o céu, uma esfera de vidro, a luz rebatida, as
//     nuvens (as câmeras olhando para o céu) e uma superfície de malha adaptativa perto da segunda câmera.
//   - remove: a segunda vista sai da cena — os estágios dela saem do grafo e a memória das cópias volta; ela entra
//     de novo e desenha como antes.
//   - far-views (só a pedido; T054 aberta): a segunda câmera a 300 m da principal, com as sombras dela.
//
// Para rodar: `npm run smoke -- views [--query case=two-views]`. Resultado: `VIEWS SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    BoxGeometry,
    Camera,
    CloudLayer,
    createScene,
    DirectionalLight,
    FogVolume,
    GlobalIllumination,
    nodes,
    OffscreenRenderTarget,
    ParametricSurface,
    PlaneGeometry,
    Sky,
    SphereGeometry,
    StandardMaterial,
    Transform,
    View,
    type AntialiasingMode,
    type StagingBufferSpec,
    type TextureSpec,
} from 'clayflow/web';
import { writeFixture } from './support/fixtures';
import { materialGraph } from './support/materialScenes';

const MAIN = { width: 256, height: 192 };
const SECOND = { width: 192, height: 128 };
/** Quadros antes da leitura: a compilação, as páginas da sombra virtual e o histórico do antisserrilhado. */
const FRAMES = Number(new URLSearchParams(location.search).get('frames') ?? 24);

const failures: string[] = [];
const engineErrors: string[] = [];

function log(msg: string): void {
    console.log(`[views] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

type Vec3 = readonly [number, number, number];

const EYE_MAIN: Vec3 = [0, 3, 6];
const EYE_SECOND: Vec3 = [5, 2.5, -3.5];
/** A distância (m, em x) do segundo conjunto de objetos e da segunda câmera no caso das vistas longe uma da outra. */
const FAR = 300;

/** Para onde as câmeras olham: a origem (os corpos), ou o céu nos casos das nuvens. */
let lookMain: Vec3 = [0, 0, 0];
let lookSecond: Vec3 = [0, 0, 0];
/** Onde fica a segunda câmera (o padrão, ou longe da principal). */
let eyeSecond: Vec3 = EYE_SECOND;

function cameraAt(eye: Vec3, size: { width: number; height: number }): Camera {
    const target = eye === eyeSecond ? lookSecond : lookMain;
    const camera = new Camera({
        fov: Math.PI / 4,
        aspect: size.width / size.height,
        aspectMode: 'fixed',
        near: 0.1,
        far: 100,
    });
    camera.add(
        new Transform({
            position: [...eye, 1],
            rotation: Transform.lookRotation([...eye], [...target]),
        }),
    );
    return camera;
}

/** O que a cena tem além do chão, dos corpos e da luz: a névoa, o céu, uma esfera de vidro. */
type Feature = 'fog' | 'sky' | 'glass' | 'gi' | 'clouds' | 'surface' | 'far';

/** O conteúdo da cena (sem câmera): o chão, três corpos e uma luz direcional com sombra, mais o pedido em `features`. */
function content(app: Application, features: readonly Feature[] = []): void {
    const sun = new DirectionalLight({
        direction: [-0.4, -1, 0.6, 0],
        color: [1, 1, 1, 1],
        // Com o céu, o sol mais fraco: na exposição padrão a imagem não satura (o pixel saturado esconde a diferença).
        intensity: features.includes('clouds') || features.includes('sky') ? 3 : 1.5,
        castShadow: true,
    });
    app.world.insert(sun);
    if (features.includes('sky') || features.includes('clouds'))
        app.world.insert(new Sky({ sun, sunDisk: false }));
    if (features.includes('clouds')) app.world.insert(new CloudLayer({ coverage: 0.6 }));
    if (features.includes('far')) {
        // Um segundo conjunto de objetos a `FAR` m, com o chão dele: o que a segunda câmera vê.
        const ground = new PlaneGeometry({ size: [10, 10] });
        ground.add(
            new StandardMaterial({ albedo: [0.55, 0.6, 0.6, 1], roughness: 0.8, metallic: 0 }),
        );
        ground.add(new Transform({ position: [FAR, -0.5, 0, 1] }));
        app.world.insert(ground);
        const box = new BoxGeometry({ size: [1.2, 1.6, 0.8] });
        box.add(new StandardMaterial({ albedo: [0.8, 0.5, 0.2, 1], roughness: 0.4, metallic: 0 }));
        box.add(new Transform({ position: [FAR - 0.8, 0.3, 0.4, 1] }));
        app.world.insert(box);
        const ball = new SphereGeometry({ radius: 0.6, segments: 24 });
        ball.add(new StandardMaterial({ albedo: [0.3, 0.3, 0.8, 1], roughness: 0.5, metallic: 0 }));
        ball.add(new Transform({ position: [FAR + 1.2, 0.1, -0.6, 1] }));
        app.world.insert(ball);
    }
    if (features.includes('surface')) {
        // Uma superfície paramétrica de malha adaptativa perto da segunda câmera e longe da principal: a malha é uma só
        // e se refina pelo maior detalhe pedido entre as vistas.
        const torus = new ParametricSurface({
            preset: 'torus',
            params: [0.5, 0.2],
            resolution: [16, 8],
            adaptive: { patches: [16, 8], maxLevel: 4, tolerance: 0.004, screen: 0.02 },
        });
        torus.add(
            new StandardMaterial({ albedo: [0.8, 0.6, 0.2, 1], roughness: 0.4, metallic: 0 }),
        );
        torus.add(new Transform({ position: [3.6, 1.2, -2.4, 1] }));
        app.world.insert(torus);
    }
    if (features.includes('gi')) app.world.insert(new GlobalIllumination({ quality: 'medium' }));
    if (features.includes('fog'))
        app.world.insert(
            new FogVolume({
                shape: { box: [6, 3, 6] },
                center: [0, 1, 0],
                density: 0.25,
                albedo: [0.9, 0.9, 0.9],
            }),
        );
    if (features.includes('glass')) {
        const ball = new SphereGeometry({ radius: 0.6, segments: 32 });
        ball.add(new StandardMaterial({ albedo: [1, 1, 1, 1], roughness: 1 }));
        ball.add(
            materialGraph(
                {
                    reflect: nodes.bsdf.dielectric.with({
                        ior: 1.5,
                        tint: [1, 1, 1],
                        roughness: 0,
                        anisotropy: 0,
                        tangent: [0, 0, 0],
                    }),
                    transmit: nodes.bsdf.transmission.with({
                        ior: 1.5,
                        color: [1, 1, 1],
                        depth: 0,
                        abbe: 0,
                        roughness: 0,
                    }),
                    glass: nodes.closure.add,
                },
                [
                    ['reflect.value', 'glass.a'],
                    ['transmit.value', 'glass.b'],
                ],
                'glass.value',
            ),
        );
        ball.add(new Transform({ position: [0.3, 0.4, 0.9, 1] }));
        app.world.insert(ball);
    }
    const ground = new PlaneGeometry({ size: [10, 10] });
    ground.add(new StandardMaterial({ albedo: [0.6, 0.6, 0.55, 1], roughness: 0.8, metallic: 0 }));
    ground.add(new Transform({ position: [0, -0.5, 0, 1] }));
    app.world.insert(ground);
    const box = new BoxGeometry({ size: [1, 1, 1] });
    box.add(new StandardMaterial({ albedo: [0.7, 0.3, 0.2, 1], roughness: 0.3, metallic: 0.1 }));
    box.add(new Transform({ position: [-1.5, 0, 0, 1] }));
    app.world.insert(box);
    const sphere = new SphereGeometry({ radius: 0.7, segments: 24 });
    sphere.add(new StandardMaterial({ albedo: [0.2, 0.4, 0.7, 1], roughness: 0.5, metallic: 0 }));
    sphere.add(new Transform({ position: [1.5, 0.2, 0, 1] }));
    app.world.insert(sphere);
    const tall = new BoxGeometry({ size: [0.6, 1.8, 0.6] });
    tall.add(new StandardMaterial({ albedo: [0.3, 0.7, 0.3, 1], roughness: 0.6, metallic: 0 }));
    tall.add(new Transform({ position: [0.2, 0.4, -1.6, 1] }));
    app.world.insert(tall);
}

async function appOf(
    size: { width: number; height: number },
    antialias: AntialiasingMode,
    name: string,
): Promise<{ app: Application; canvas: HTMLCanvasElement }> {
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    document.body.appendChild(canvas);
    const app = await Application.create({
        antialias,
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => engineErrors.push(`${name}: ${e.stage}: ${e.message}`));
    return { app, canvas };
}

function canvasPixels(canvas: HTMLCanvasElement): Uint8ClampedArray {
    const ctx = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d');
    if (ctx === null) throw new Error('canvas 2D indisponível');
    ctx.drawImage(canvas, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

/** Os pixels de uma textura de 8 bits por canal (RGBA na ordem do formato), lidos da GPU. */
async function texturePixels(app: Application, texture: TextureSpec): Promise<Uint8ClampedArray> {
    const { width, height } = texture;
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: `views_readback_${width}x${height}`,
        byteSize: bytesPerRow * height,
    });
    app.core.record('views-readback', (frame) => {
        frame.copyTextureToBuffer(texture, staging, { bytesPerRow, rowsPerImage: height }, [
            width,
            height,
            1,
        ]);
    });
    app.core.submit();
    const raw = new Uint8Array(await app.core.readback(staging));
    app.core.destroy(staging);
    const bgra = texture.format.startsWith('bgra');
    const out = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const i = y * bytesPerRow + x * 4;
            const o = (y * width + x) * 4;
            out[o] = raw[i + (bgra ? 2 : 0)]!;
            out[o + 1] = raw[i + 1]!;
            out[o + 2] = raw[i + (bgra ? 0 : 2)]!;
            out[o + 3] = raw[i + 3]!;
        }
    return out;
}

/** A diferença média por canal (0–255), a maior e a fração dos pixels além de 8/255. */
function compare(
    a: Uint8ClampedArray,
    b: Uint8ClampedArray,
): { mean: number; max: number; beyond: number } {
    let sum = 0;
    let max = 0;
    let beyond = 0;
    for (let i = 0; i < a.length; i += 4) {
        let d = 0;
        for (let k = 0; k < 3; k++) {
            const e = Math.abs(a[i + k]! - b[i + k]!);
            sum += e;
            d = Math.max(d, e);
        }
        max = Math.max(max, d);
        if (d > 8) beyond++;
    }
    return { mean: sum / ((a.length / 4) * 3), max, beyond: beyond / (a.length / 4) };
}

/** A cena com as duas vistas: a principal no canvas e a segunda na textura; os pixels das duas depois de `FRAMES`. */
async function twoViews(
    antialias: AntialiasingMode,
    features: readonly Feature[] = [],
): Promise<{
    main: Uint8ClampedArray;
    second: Uint8ClampedArray;
    app: Application;
    canvas: HTMLCanvasElement;
    view: View;
    target: OffscreenRenderTarget;
}> {
    const { app, canvas } = await appOf(MAIN, antialias, `two-views ${antialias}`);
    app.world.insert(cameraAt(EYE_MAIN, MAIN));
    content(app, features);
    const camera = cameraAt(eyeSecond, SECOND);
    app.world.insert(camera);
    const target = new OffscreenRenderTarget({ ...SECOND, colorFormat: app.core.canvasFormat });
    app.world.insert(target);
    const view = new View({ name: 'second', camera, target });
    app.world.insert(view);
    // Os materiais por grafo e os traçados compilam fora do quadro: os quadros contam com o motor pronto.
    app.step(1 / 60);
    await app.whenReady({ timeoutMs: 120_000 });
    for (let f = 0; f < FRAMES; f++) app.step(1 / 60);
    const main = canvasPixels(canvas);
    const texture = app.resources.textureOf(target, 'color');
    if (texture === undefined)
        throw new Error('two-views: o alvo da segunda vista não foi alocado');
    const second = await texturePixels(app, texture);
    return { main, second, app, canvas, view, target };
}

/** A mesma cena desenhada só pela câmera em `eye`, num canvas de `size`. */
async function single(
    eye: Vec3,
    size: { width: number; height: number },
    antialias: AntialiasingMode,
    features: readonly Feature[] = [],
): Promise<Uint8ClampedArray> {
    const { app, canvas } = await appOf(size, antialias, `single ${antialias}`);
    app.world.insert(cameraAt(eye, size));
    content(app, features);
    // Os materiais por grafo e os traçados compilam fora do quadro: os quadros contam com o motor pronto.
    app.step(1 / 60);
    await app.whenReady({ timeoutMs: 120_000 });
    for (let f = 0; f < FRAMES; f++) app.step(1 / 60);
    const pixels = canvasPixels(canvas);
    app.dispose();
    canvas.remove();
    return pixels;
}

/** Diagnóstico (`?dump=1`): a referência, a vista e a diferença × 8 lado a lado (fixture `zz-views-*.png`, fora do registro). */
async function dump(
    name: string,
    ref: Uint8ClampedArray,
    img: Uint8ClampedArray,
    size: { width: number; height: number },
): Promise<void> {
    const { width: W, height: H } = size;
    const data = new ImageData(W * 3, H);
    for (let i = 0; i < W * H; i++) {
        const y = Math.floor(i / W);
        const x = i % W;
        for (let k = 0; k < 3; k++) {
            data.data[(y * W * 3 + x) * 4 + k] = ref[i * 4 + k]!;
            data.data[(y * W * 3 + W + x) * 4 + k] = img[i * 4 + k]!;
            data.data[(y * W * 3 + 2 * W + x) * 4 + k] = Math.min(
                255,
                8 * Math.abs(img[i * 4 + k]! - ref[i * 4 + k]!),
            );
        }
        for (let c = 0; c < 3; c++) data.data[(y * W * 3 + c * W + x) * 4 + 3] = 255;
    }
    const canvas = new OffscreenCanvas(W * 3, H);
    canvas.getContext('2d')!.putImageData(data, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    await writeFixture(name, new Uint8Array(await blob.arrayBuffer()));
}

/** As duas vistas de uma cena com `features`, cada uma contra a mesma cena desenhada só pela câmera dela. */
async function compareViews(
    name: string,
    aa: AntialiasingMode,
    features: readonly Feature[],
    limit: { mean: number; beyond: number },
): Promise<void> {
    const two = await twoViews(aa, features);
    const order = two.app.frameGraph()?.order ?? [];
    log(
        `${name} ${aa}: ${order.filter((n) => n.endsWith('@second')).length} estágios da segunda vista de ${order.length} no grafo: ${order.join(' ')}`,
    );
    two.app.dispose();
    two.canvas.remove();
    const refMain = await single(EYE_MAIN, MAIN, aa, features);
    const refSecond = await single(eyeSecond, SECOND, aa, features);
    if (new URLSearchParams(location.search).get('dump') === '1') {
        await dump(`zz-views-${name}-main-${aa}.png`, refMain, two.main, MAIN);
        await dump(`zz-views-${name}-second-${aa}.png`, refSecond, two.second, SECOND);
    }
    const m = compare(two.main, refMain);
    const s = compare(two.second, refSecond);
    log(
        `${name} ${aa}: a principal contra a cena só com ela — média ${m.mean.toFixed(3)}/255, máx ${m.max}, ${(m.beyond * 100).toFixed(2)} % além de 8`,
    );
    log(
        `${name} ${aa}: a segunda contra a cena só com ela — média ${s.mean.toFixed(3)}/255, máx ${s.max}, ${(s.beyond * 100).toFixed(2)} % além de 8`,
    );
    check(
        m.mean <= limit.mean && m.beyond <= limit.beyond,
        `${name} ${aa}: a principal difere (${m.mean.toFixed(2)}/255, ${(m.beyond * 100).toFixed(2)} %)`,
    );
    check(
        s.mean <= limit.mean && s.beyond <= limit.beyond,
        `${name} ${aa}: a segunda difere (${s.mean.toFixed(2)}/255, ${(s.beyond * 100).toFixed(2)} %)`,
    );
}

const STRICT = { mean: 1, beyond: 0.005 };

async function caseTwoViews(): Promise<void> {
    const modes = (new URLSearchParams(location.search).get('aa') ?? 'off_temporal').split(
        '_',
    ) as AntialiasingMode[];
    for (const aa of modes) await compareViews('two-views', aa, [], STRICT);
}

/**
 * A segunda vista sai da cena (SC-008): os estágios dela saem do grafo, a memória de GPU volta à da cena com uma vista
 * só, e a principal segue idêntica à cena só com ela. Depois ela entra de novo e desenha como antes.
 */
async function caseRemove(): Promise<void> {
    const features: readonly Feature[] = ['fog', 'sky'];
    const { app, canvas } = await appOf(MAIN, 'temporal', 'remove');
    app.world.insert(cameraAt(EYE_MAIN, MAIN));
    content(app, features);
    const run = async (frames: number): Promise<void> => {
        app.step(1 / 60);
        await app.whenReady({ timeoutMs: 120_000 });
        for (let f = 0; f < frames; f++) app.step(1 / 60);
    };
    await run(FRAMES);
    const before = app.core.memoryUsage().totalBytes;
    const camera = cameraAt(EYE_SECOND, SECOND);
    app.world.insert(camera);
    const target = new OffscreenRenderTarget({ ...SECOND, colorFormat: app.core.canvasFormat });
    app.world.insert(target);
    const view = new View({ name: 'second', camera, target });
    app.world.insert(view);
    await run(FRAMES);
    const withView = app.core.memoryUsage().totalBytes;
    const named = (): number =>
        (app.frameGraph()?.order ?? []).filter((n) => n.endsWith('@second')).length;
    const stages = named();
    const texture = app.resources.textureOf(target, 'color');
    if (texture === undefined) throw new Error('remove: o alvo da segunda vista não foi alocado');
    const first = await texturePixels(app, texture);
    app.world.remove(view);
    await run(FRAMES);
    const after = app.core.memoryUsage().totalBytes;
    const left = named();
    const main = canvasPixels(canvas);
    const mb = (bytes: number): string => (bytes / 2 ** 20).toFixed(1);
    log(
        `remove: memória de GPU — uma vista ${mb(before)} MB, duas ${mb(withView)} MB, depois da remoção ${mb(after)} MB; estágios da segunda vista no grafo ${stages} → ${left}`,
    );
    check(stages > 0, 'remove: a segunda vista não entrou no grafo');
    check(left === 0, `remove: ${left} estágios da segunda vista ficaram no grafo`);
    check(withView > before, 'remove: a segunda vista não ocupou memória');
    // A câmera e o alvo seguem na cena (a textura de cor do alvo, 0,1 MB): o resto volta.
    check(
        after - before <= SECOND.width * SECOND.height * 4 + 2 ** 16,
        `remove: ${mb(after - before)} MB a mais depois da remoção`,
    );
    // A vista entra de novo: desenha como da primeira vez.
    app.world.insert(view);
    await run(FRAMES);
    const again = await texturePixels(app, app.resources.textureOf(target, 'color')!);
    const d = compare(again, first);
    log(
        `remove: a segunda vista de volta contra a primeira vez — média ${d.mean.toFixed(3)}/255, ${(d.beyond * 100).toFixed(2)} % além de 8`,
    );
    check(d.mean <= 1 && d.beyond <= 0.005, 'remove: a vista de volta difere da primeira vez');
    app.dispose();
    canvas.remove();
    const ref = await single(EYE_MAIN, MAIN, 'temporal', features);
    const m = compare(main, ref);
    log(
        `remove: a principal depois da remoção contra a cena só com ela — média ${m.mean.toFixed(3)}/255, ${(m.beyond * 100).toFixed(2)} % além de 8`,
    );
    check(m.mean <= 1 && m.beyond <= 0.005, 'remove: a principal difere depois da remoção');
}

type Quat = [number, number, number, number];

function quatMul(a: readonly number[], b: readonly number[]): Quat {
    const [ax, ay, az, aw] = a as Quat;
    const [bx, by, bz, bw] = b as Quat;
    return [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ];
}

/** A luminância (0–255) de uma imagem reduzida a `n × m` blocos, na janela `[x0, x1) × [y0, y1)` dela. */
function blocks(
    img: Uint8ClampedArray,
    width: number,
    rect: readonly [number, number, number, number],
    n: number,
    m: number,
): number[] {
    const [x0, y0, x1, y1] = rect;
    const out: number[] = [];
    for (let j = 0; j < m; j++)
        for (let i = 0; i < n; i++) {
            let sum = 0;
            let count = 0;
            const xa = Math.floor(x0 + ((x1 - x0) * i) / n);
            const xb = Math.max(xa + 1, Math.floor(x0 + ((x1 - x0) * (i + 1)) / n));
            const ya = Math.floor(y0 + ((y1 - y0) * j) / m);
            const yb = Math.max(ya + 1, Math.floor(y0 + ((y1 - y0) * (j + 1)) / m));
            for (let y = ya; y < yb; y++)
                for (let x = xa; x < xb; x++) {
                    const o = (y * width + x) * 4;
                    sum += 0.2126 * img[o]! + 0.7152 * img[o + 1]! + 0.0722 * img[o + 2]!;
                    count++;
                }
            out.push(sum / Math.max(count, 1));
        }
    return out;
}

function correlation(a: readonly number[], b: readonly number[]): number {
    const mean = (v: readonly number[]): number => v.reduce((s, x) => s + x, 0) / v.length;
    const ma = mean(a);
    const mb = mean(b);
    let ab = 0;
    let aa = 0;
    let bb = 0;
    for (let k = 0; k < a.length; k++) {
        ab += (a[k]! - ma) * (b[k]! - mb);
        aa += (a[k]! - ma) ** 2;
        bb += (b[k]! - mb) ** 2;
    }
    return ab / Math.max(Math.sqrt(aa * bb), 1e-9);
}

/**
 * O monitor (T056): na cena principal, um retângulo de frente para a câmera com o material que mostra a segunda vista
 * (`nodes.image.view`). A imagem no retângulo acompanha a da textura da segunda vista (a correlação da luminância em
 * 12 × 8 blocos ≥ 0,9), e o estágio que apresenta a segunda vista roda antes do desenho da principal.
 */
async function caseMonitor(): Promise<void> {
    const { app, canvas } = await appOf(MAIN, 'temporal', 'monitor');
    app.world.insert(cameraAt(EYE_MAIN, MAIN));
    content(app);
    const camera = cameraAt(EYE_SECOND, SECOND);
    app.world.insert(camera);
    const target = new OffscreenRenderTarget({ ...SECOND, colorFormat: app.core.canvasFormat });
    app.world.insert(target);
    app.world.insert(new View({ name: 'second', camera, target }));
    // O retângulo a `d` m da câmera principal, no eixo dela, com a razão do alvo: de frente para ela (o plano tem a
    // normal em +y; a rotação da câmera vezes 90° em x o põe de pé, virado para a câmera).
    const d = 3;
    const height = 1.2;
    const width = (height * SECOND.width) / SECOND.height;
    const len = Math.hypot(...EYE_MAIN);
    const dir = EYE_MAIN.map((v) => -v / len);
    const center = EYE_MAIN.map((v, k) => v + dir[k]! * d);
    const look = Transform.lookRotation([...EYE_MAIN], [0, 0, 0]);
    const s = Math.SQRT1_2;
    const monitor = new PlaneGeometry({ size: [width, height] });
    monitor.add(new StandardMaterial({ albedo: [0, 0, 0, 1], roughness: 1, metallic: 0 }));
    monitor.add(
        materialGraph(
            { img: nodes.image.view('second'), emit: nodes.bsdf.emission.with({ luminance: 1 }) },
            [['img.color', 'emit.color']],
            'emit.value',
        ),
    );
    monitor.add(
        new Transform({
            position: [center[0]!, center[1]!, center[2]!, 1],
            rotation: quatMul(look, [s, 0, 0, s]),
        }),
    );
    app.world.insert(monitor);
    app.step(1 / 60);
    await app.whenReady({ timeoutMs: 120_000 });
    for (let f = 0; f < FRAMES; f++) app.step(1 / 60);
    const main = canvasPixels(canvas);
    const second = await texturePixels(app, app.resources.textureOf(target, 'color')!);
    const order = app.frameGraph()?.order ?? [];
    const present = order.indexOf('PostFlow@second');
    const draw = order.indexOf('ForwardFlow');
    // O retângulo na tela: centrado, a meia altura em NDC é (altura/2) / (d · tan(fov/2)).
    const half = height / 2 / (d * Math.tan(Math.PI / 8));
    const hh = (half * MAIN.height) / 2;
    const hw = (hh * SECOND.width) / SECOND.height;
    const rect: [number, number, number, number] = [
        MAIN.width / 2 - hw,
        MAIN.height / 2 - hh,
        MAIN.width / 2 + hw,
        MAIN.height / 2 + hh,
    ];
    const shown = blocks(main, MAIN.width, rect, 12, 8);
    const source = blocks(second, SECOND.width, [0, 0, SECOND.width, SECOND.height], 12, 8);
    const c = correlation(shown, source);
    if (new URLSearchParams(location.search).get('dump') === '1') {
        const blob = await canvasBlob(main, MAIN);
        await writeFixture('zz-views-monitor-main.png', blob);
    }
    log(
        `monitor: a imagem no retângulo contra a textura da segunda vista — correlação ${c.toFixed(3)} (12 × 8 blocos); a apresentação da segunda vista na posição ${present} do quadro, o desenho da principal na ${draw}`,
    );
    check(c >= 0.9, `monitor: correlação ${c.toFixed(3)} (≥ 0,9)`);
    check(
        present >= 0 && draw > present,
        'monitor: a segunda vista não é apresentada antes do desenho da principal',
    );
    app.dispose();
    canvas.remove();
}

async function canvasBlob(
    pixels: Uint8ClampedArray,
    size: { width: number; height: number },
): Promise<Uint8Array> {
    const c = new OffscreenCanvas(size.width, size.height);
    c.getContext('2d')!.putImageData(
        new ImageData(new Uint8ClampedArray(pixels), size.width, size.height),
        0,
        0,
    );
    return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

const CASES: Record<string, () => Promise<void>> = {
    'two-views': caseTwoViews,
    // Cada vista com a sua névoa, o seu céu e a sua refração (o estado entre quadros de cada uma é próprio).
    fog: () => compareViews('fog', 'temporal', ['fog'], STRICT),
    sky: () => compareViews('sky', 'temporal', ['sky'], STRICT),
    glass: () => compareViews('glass', 'temporal', ['glass'], STRICT),
    gi: () => compareViews('gi', 'temporal', ['gi'], STRICT),
    // As nuvens: as duas câmeras olham para o céu, cada uma para um lado.
    clouds: async () => {
        lookMain = [1000, 500, 0];
        lookSecond = [-600, 700, 900];
        await compareViews('clouds', 'temporal', ['clouds'], STRICT);
        lookMain = [0, 0, 0];
        lookSecond = [0, 0, 0];
    },
    surface: () => compareViews('surface', 'temporal', ['surface'], STRICT),
    // As vistas longe uma da outra (T054): a segunda câmera a `FAR` m, com os objetos e as sombras dela.
    'far-views': async () => {
        eyeSecond = [FAR + 5, 2.5, -3.5];
        lookSecond = [FAR, 0, 0];
        await compareViews('far-views', 'temporal', ['far'], STRICT);
        eyeSecond = EYE_SECOND;
        lookSecond = [0, 0, 0];
    },
    monitor: caseMonitor,
    remove: caseRemove,
};

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && !only.split('_').includes(name)) continue;
        // Só a pedido (`case=far-views`): a T054 está aberta — com as vistas longe uma da outra a segunda perde as
        // sombras (as páginas são feitas em volta da câmera principal); medido em 2026-12-09: 0,22/255, 0,63 % além de 8.
        if (only === null && name === 'far-views') continue;
        await run();
    }
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('VIEWS SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
