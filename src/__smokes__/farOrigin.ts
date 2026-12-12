// Spec 044 — A cena longe da origem do mundo (US1–US5, SC-001 a SC-005).
//
// Motor contra motor: a mesma cena montada na origem e deslocada; nada de referência da CPU.
//   (1) `imagem`: a cena de desenho (chão, caixa, esfera, luz com sombra) na origem, a 10^6 m e a 10^7 m; as imagens
//       deslocadas contra a da origem (SC-001).
//   (2) `tremor`: a câmera andando devagar diante de uma caixa clara parada, na origem e a 10^7 m; o centro da caixa
//       na tela quadro a quadro, um contra o outro (SC-002: até 0,1 pixel).
//   (3) `travessia`: a câmera em movimento constante cruzando fronteiras de bloco (1024 m), com o antisserrilhado
//       temporal, a 10^7 m contra perto da origem; cada quadro contra o mesmo quadro perto da origem (SC-004).
//   (4) `profundidade`: pares de placas separadas por 1 cm a 10 m, 1 km e 10 km da câmera, na origem e a 10^7 m; os
//       pixels da placa de trás à mostra (SC-005: zero).
//   (5) `trajetoria`: esferas caindo num chão rígido na origem, a 10^6 m e a 10^7 m; as poses depois de 1,5 s contra
//       as da origem (SC-003).
//   (8) `fluido`: um bloco de fluido (SPH e PBF) num tanque de corpos rígidos, com o domínio da `ParticlePhysics` em
//       volta, na origem e a ~10^7 m (múltiplo do bloco): as posições depois de 1 s contra as da origem (US3, a âncora do
//       domínio das partículas).
//   (7) `ruido`: uma placa com o ruído fBm periódico (16 m) pela posição de mundo, na origem, a 10^6 m e a 10^7 m —
//       deslocamentos múltiplos do período: a mesma imagem (US5, o ruído dos materiais pela célula exata da rede).
//   (9) `nevoa`: um volume de névoa com a densidade por grafo — o ruído fBm periódico (16 m) pela posição de mundo — na
//       origem, a 10^6 m e a 10^7 m: a mesma imagem (a função de densidade recebe a posição em duas partes).
//  (10) `campo`: as esferas da `trajetoria` dentro de um vórtice (campo de força com centro), na origem, a 10^6 m e a
//       10^7 m: as poses contra as da origem (os campos recebem a posição em duas partes).
//   (6) `viagem`: a câmera percorre 6 km parando em estações iguais, com a sombra virtual e a luz rebatida, a partir da
//       origem e a partir de 10^7 m; cada estação de uma contra a mesma da outra (US5: as páginas da sombra e as células
//       da luz rebatida pela conta inteira exata, sem troca de âncora no caminho).
//
// `--query case=<nome>` roda um caso só.
// Para rodar: `npm run smoke -- farOrigin --headless --timeout 600`. Resultado: `FARORIGIN SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    BoxGeometry,
    Camera,
    createScene,
    DirectionalLight,
    FogVolume,
    GlobalIllumination,
    graphArgument,
    FluidBody,
    GravityField,
    MaterialFunction,
    ParticlePhysics,
    NodeGraph,
    nodes,
    PlaneGeometry,
    RigidBody,
    SphereGeometry,
    StandardMaterial,
    Transform,
    VortexField,
} from 'clayflow/web';
import { diff } from './support/images';

const WIDTH = 256;
const HEIGHT = 192;
/** Tolerância de imagem entre a cena deslocada e a da origem: canal com diferença acima de 8 em até 0,5 % dos pixels. */
const CHANNEL_TOLERANCE = 8;
const PIXEL_FRACTION = 0.005;
/** SC-002: deslocamento do centro de um objeto parado além do movimento da câmera. */
const JITTER_PX = 0.1;
/** SC-003: diferença de posição das esferas contra a origem (m), além do ruído entre duas rodadas na origem. */
const TRAJECTORY_M = 1e-3;
/** O passo do f32 na parte local da posição a centenas de metros do centro do bloco (m). */
const FAR_QUANTUM = 3e-5;
const BLOCK = 1024;

const CASE = new URLSearchParams(location.search).get('case');

function log(msg: string): void {
    console.log(`[farOrigin] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

type Vec3 = readonly [number, number, number];
const add = (a: Vec3, b: Vec3): [number, number, number] => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

const engineErrors: string[] = [];

async function makeApp(
    label: string,
    antialias: 'msaa' | 'temporal' = 'msaa',
): Promise<{ app: Application; canvas: HTMLCanvasElement }> {
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    document.body.appendChild(canvas);
    const app = await Application.create({
        antialias,
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => engineErrors.push(`${label}: ${e.stage}: ${e.message}`));
    return { app, canvas };
}

function capture(canvas: HTMLCanvasElement): ImageData {
    const ctx = new OffscreenCanvas(WIDTH, HEIGHT).getContext('2d');
    if (ctx === null) throw new Error('canvas 2D indisponível');
    ctx.drawImage(canvas, 0, 0);
    return ctx.getImageData(0, 0, WIDTH, HEIGHT);
}

function close(app: Application, canvas: HTMLCanvasElement): void {
    app.dispose();
    canvas.remove();
}

/** Pixels com algum canal diferente além da tolerância. */
function farPixels(a: ImageData, b: ImageData): number {
    let n = 0;
    for (let i = 0; i < a.data.length; i += 4) {
        let d = 0;
        for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(a.data[i + k]! - b.data[i + k]!));
        if (d > CHANNEL_TOLERANCE) n++;
    }
    return n;
}

function camera(app: Application, eye: Vec3, rotation: number[], far = 100): Transform {
    const t = new Transform({ position: [...eye, 1], rotation });
    app.world.insert(
        new Camera({
            fov: Math.PI / 4,
            aspect: WIDTH / HEIGHT,
            aspectMode: 'fixed',
            near: 0.1,
            far,
        }).add(t),
    );
    return t;
}

function solid(
    app: Application,
    geometry: BoxGeometry | SphereGeometry | PlaneGeometry,
    albedo: [number, number, number],
    position: Vec3,
): void {
    geometry.add(new StandardMaterial({ albedo: [...albedo, 1], roughness: 0.6, metallic: 0 }));
    geometry.add(new Transform({ position: [...position, 1] }));
    app.world.insert(geometry);
}

// ── (1) imagem ──────────────────────────────────────────────────────────────

async function imageAt(offset: Vec3): Promise<ImageData> {
    const { app, canvas } = await makeApp(`imagem ${offset[0]}`);
    const eye = add(offset, [0, 3, 6]);
    camera(app, eye, Transform.lookRotation([0, 3, 6], [0, 0, 0]));
    app.world.insert(
        new DirectionalLight({
            direction: [-0.4, -1, 0.6, 0],
            color: [1, 1, 1, 1],
            intensity: 1.5,
            castShadow: true,
        }),
    );
    solid(app, new PlaneGeometry({ size: [8, 8] }), [0.6, 0.6, 0.55], add(offset, [0, -0.5, 0]));
    solid(app, new BoxGeometry({ size: [1, 1, 1] }), [0.7, 0.3, 0.2], add(offset, [-1.5, 0, 0]));
    solid(
        app,
        new SphereGeometry({ radius: 0.7, segments: 24 }),
        [0.2, 0.4, 0.7],
        add(offset, [1.5, 0, 0]),
    );
    // Três quadros: aloca e compila; pede as páginas da sombra; desenha com elas.
    for (let i = 0; i < 3; i++) app.step(1 / 60);
    const img = capture(canvas);
    close(app, canvas);
    return img;
}

async function caseImage(failures: string[]): Promise<void> {
    const origin = await imageAt([0, 0, 0]);
    for (const d of [1e6, 1e7]) {
        const img = await imageAt([d, 0, -d]);
        const n = farPixels(origin, img);
        const exact = diff(origin, img);
        log(
            `imagem a ${d.toExponential(0)} m: ${n} pixels além da tolerância (${exact.pixels} diferentes, máx. ${exact.max})`,
        );
        if (n > PIXEL_FRACTION * WIDTH * HEIGHT)
            failures.push(`imagem a ${d.toExponential(0)} m: ${n} pixels`);
    }
}

// ── (2) tremor ──────────────────────────────────────────────────────────────

/** Centro dos pixels que diferem do fundo (a cor do canto da tela), com o número deles. */
function centroid(img: ImageData): { at: [number, number]; pixels: number } | null {
    const luma = (i: number): number => (img.data[i]! + img.data[i + 1]! + img.data[i + 2]!) / 3;
    const background = luma(0);
    let sx = 0;
    let sy = 0;
    let w = 0;
    let pixels = 0;
    for (let y = 0; y < img.height; y++)
        for (let x = 0; x < img.width; x++) {
            const d = Math.abs(luma((y * img.width + x) * 4) - background);
            if (d < 30) continue;
            sx += x * d;
            sy += y * d;
            w += d;
            pixels++;
        }
    return w > 0 ? { at: [sx / w, sy / w], pixels } : null;
}

async function trackAt(
    offset: Vec3,
    frames: number,
    speed: number,
): Promise<ReturnType<typeof centroid>[]> {
    const { app, canvas } = await makeApp(`tremor ${offset[0]}`);
    const eye = add(offset, [-0.5 * frames * speed, 1, 8]);
    const cam = camera(app, eye, [0, 0, 0, 1]);
    app.world.insert(
        new DirectionalLight({ direction: [0, 0, -1, 0], color: [1, 1, 1, 1], intensity: 3 }),
    );
    solid(app, new BoxGeometry({ size: [0.6, 0.6, 0.6] }), [1, 1, 1], add(offset, [0, 1, 0]));
    for (let i = 0; i < 3; i++) app.step(1 / 60);
    const out: ReturnType<typeof centroid>[] = [];
    for (let f = 0; f < frames; f++) {
        cam.data.position = [eye[0] + f * speed, eye[1], eye[2], 1];
        app.step(1 / 60);
        const img = capture(canvas);
        out.push(centroid(img));
    }
    close(app, canvas);
    return out;
}

async function caseJitter(failures: string[]): Promise<void> {
    const frames = 24;
    const speed = 0.037;
    const near = await trackAt([0, 0, 0], frames, speed);
    const far = await trackAt([1e7, 0, -1e7], frames, speed);
    let worst = 0;
    for (let f = 0; f < frames; f++) {
        const a = near[f];
        const b = far[f];
        if (a === null || a === undefined || b === null || b === undefined) {
            failures.push(
                `tremor: a caixa não aparece no quadro ${f} (${a == null ? 'na origem' : 'a 1e7 m'})`,
            );
            return;
        }
        worst = Math.max(worst, Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]));
    }
    log(
        `tremor: a caixa cobre ${near[0]?.pixels ?? 0} pixels; a câmera anda ${Math.hypot(near[0]!.at[0] - near[frames - 1]!.at[0], near[0]!.at[1] - near[frames - 1]!.at[1]).toFixed(1)} px na origem e ${Math.hypot(far[0]!.at[0] - far[frames - 1]!.at[0], far[0]!.at[1] - far[frames - 1]!.at[1]).toFixed(1)} px longe`,
    );
    log(`tremor a 1e7 m: o centro da caixa difere até ${worst.toFixed(3)} px do da origem`);
    if (!(worst <= JITTER_PX)) failures.push(`tremor: ${worst.toFixed(3)} px > ${JITTER_PX}`);
}

// ── (3) travessia ───────────────────────────────────────────────────────────

async function crossingAt(x0: number, frames: number, speed: number): Promise<ImageData[]> {
    const { app, canvas } = await makeApp(`travessia ${x0}`, 'temporal');
    const anchor: Vec3 = [x0, 0, 0];
    const eye = add(anchor, [0, 2, 7]);
    const cam = camera(app, eye, Transform.lookRotation([0, 2, 7], [2, 0, 0]));
    app.world.insert(
        new DirectionalLight({
            direction: [-0.4, -1, 0.6, 0],
            color: [1, 1, 1, 1],
            intensity: 1.5,
            castShadow: true,
        }),
    );
    solid(app, new PlaneGeometry({ size: [30, 30] }), [0.55, 0.55, 0.5], add(anchor, [0, -0.5, 0]));
    for (let i = 0; i < 6; i++)
        solid(
            app,
            new BoxGeometry({ size: [0.8, 0.8, 0.8] }),
            [0.3 + 0.1 * i, 0.3, 0.7 - 0.1 * i],
            add(anchor, [i * 1.5 - 2, 0, -1]),
        );
    for (let i = 0; i < 4; i++) app.step(1 / 60);
    const out: ImageData[] = [];
    for (let f = 0; f < frames; f++) {
        cam.data.position = [eye[0] + f * speed, eye[1], eye[2], 1];
        app.step(1 / 60);
        out.push(capture(canvas));
    }
    close(app, canvas);
    return out;
}

async function caseCrossing(failures: string[]): Promise<void> {
    const frames = 16;
    const speed = 0.5;
    // As duas rodadas cruzam uma fronteira de bloco no meio: perto da origem (1024 m) e a ~10^7 m (9766 · 1024 m).
    const near = await crossingAt(BLOCK - 4, frames, speed);
    const far = await crossingAt(9766 * BLOCK - 4, frames, speed);
    let worst = 0;
    let worstFrame = -1;
    for (let f = 0; f < frames; f++) {
        const n = farPixels(near[f]!, far[f]!);
        if (n > worst) {
            worst = n;
            worstFrame = f;
        }
    }
    log(`travessia a 1e7 m: até ${worst} pixels além da tolerância (quadro ${worstFrame})`);
    if (worst > PIXEL_FRACTION * WIDTH * HEIGHT)
        failures.push(`travessia: ${worst} pixels no quadro ${worstFrame}`);
}

// ── (8) fluido ──────────────────────────────────────────────────────────────

/** Um bloco de fluido num tanque, tudo deslocado de `offset`; as posições (menos o deslocamento) depois de 60 passos. */
async function fluidAt(offset: Vec3, algorithm: 'SPH' | 'PBF'): Promise<number[][]> {
    const { app, canvas } = await makeApp(`fluido ${algorithm} ${offset[0]}`);
    app.world.insert(
        new ParticlePhysics({
            domainMin: add(offset, [-2, -2, -2]),
            domainMax: add(offset, [2, 2, 2]),
        }),
    );
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    const wall = (center: Vec3, half: Vec3): void => {
        app.world.insert(
            new RigidBody({
                shape: 'box',
                mass: 0,
                halfExtents: half,
                position: add(offset, center),
            }),
        );
    };
    wall([0, -0.5, 0], [4, 0.5, 4]);
    for (const [x, z, hx, hz] of [
        [0.6, 0, 0.1, 0.7],
        [-0.6, 0, 0.1, 0.7],
        [0, 0.6, 0.5, 0.1],
        [0, -0.6, 0.5, 0.1],
    ] as const)
        wall([x, 0.4, z], [hx, 0.6, hz]);
    const s = ParticlePhysics.defaults.particleSpacing;
    const position: number[] = [];
    for (let i = 0; i < 343; i++)
        position.push(
            offset[0] + ((i % 7) - 3) * s,
            offset[1] + 0.1 + Math.floor(i / 49) * s,
            offset[2] + ((Math.floor(i / 7) % 7) - 3) * s,
        );
    const body = new FluidBody({ algorithm, position });
    app.world.insert(body);
    for (let f = 0; f < 60; f++) app.step(1 / 60);
    const data = await app.resources.read(body);
    close(app, canvas);
    const pos = (data?.pos as ArrayLike<number> | undefined) ?? [];
    const out: number[][] = [];
    for (let i = 0; i < 343; i++)
        out.push([
            pos[4 * i]! - offset[0],
            pos[4 * i + 1]! - offset[1],
            pos[4 * i + 2]! - offset[2],
        ]);
    return out;
}

async function caseFluid(failures: string[]): Promise<void> {
    const gap = (p: number[][], q: number[][]): number =>
        Math.max(...p.map((v, i) => Math.hypot(...v.map((c, k) => c - (q[i]?.[k] ?? NaN)))));
    for (const algorithm of ['SPH', 'PBF'] as const) {
        const a = await fluidAt([0, 0, 0], algorithm);
        const b = await fluidAt([9766 * BLOCK, 0, -9766 * BLOCK], algorithm);
        const g = gap(a, b);
        log(`fluido ${algorithm} a ~1e7 m: ${g.toExponential(2)} m da origem`);
        if (!(g <= TRAJECTORY_M)) failures.push(`fluido ${algorithm}: ${g.toExponential(2)} m`);
    }
}

// ── (7) ruído ───────────────────────────────────────────────────────────────

/** fBm periódico pela posição de mundo: período 32 células a 2 células por metro — repete a cada 16 m. */
function noiseMaterial(): MaterialFunction {
    return new MaterialFunction({
        graph: new NodeGraph({
            nodes: {
                s: nodes.input.surfaceSample(),
                n: nodes.noise.fbm3.with({
                    scale: 2,
                    period: 32,
                    octaves: 4,
                    lacunarity: 2,
                    gain: 0.5,
                }),
                c: nodes.color.ramp.with({
                    color_a: [0.08, 0.08, 0.1],
                    color_b: [0.9, 0.75, 0.5],
                    low: -0.6,
                    high: 0.6,
                }),
                out: nodes.output.surfaceParams,
            },
            links: [
                ['s.world_position', 'n.p'],
                ['n.value', 'c.t'],
                ['c.color', 'out.base_color'],
            ],
            output: 'out.value',
        }),
    });
}

/** O desvio-padrão do vermelho no meio da imagem (níveis): 0 numa imagem lisa ou vazia. */
function spreadOf(img: ImageData): number {
    let sum = 0;
    let sq = 0;
    let n = 0;
    for (let y = 60; y < 130; y++)
        for (let x = 40; x < 216; x++) {
            const v = img.data[(y * WIDTH + x) * 4]!;
            sum += v;
            sq += v * v;
            n++;
        }
    return Math.sqrt(Math.max(sq / n - (sum / n) ** 2, 0));
}

async function noiseAt(offset: Vec3): Promise<ImageData> {
    const { app, canvas } = await makeApp(`ruido ${offset[0]}`);
    camera(app, add(offset, [0, 3, 6]), Transform.lookRotation([0, 3, 6], [0, 0, 0]));
    app.world.insert(
        new DirectionalLight({
            direction: [-0.4, -1, 0.6, 0],
            color: [1, 1, 1, 1],
            intensity: 1.5,
        }),
    );
    const plane = new PlaneGeometry({ size: [20, 20] });
    plane.add(new StandardMaterial({ albedo: [0.7, 0.7, 0.7, 1], roughness: 0.6, metallic: 0 }));
    plane.add(noiseMaterial());
    plane.add(new Transform({ position: [...add(offset, [0, -0.5, 0]), 1] }));
    app.world.insert(plane);
    // O material por grafo compila fora do quadro: quadros com espera até ele entrar (o primeiro app compila; os
    // seguintes acham o pipeline pronto).
    await app.whenReady({ timeoutMs: 60_000 });
    for (let i = 0; i < 60; i++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 5));
    }
    // O canvas só vale até a página ceder a vez: um quadro e a captura no mesmo instante.
    app.step(1 / 60);
    const img = capture(canvas);
    close(app, canvas);
    return img;
}

async function caseNoise(failures: string[]): Promise<void> {
    const origin = await noiseAt([0, 0, 0]);
    const contrast = spreadOf(origin);
    log(`ruído na origem: desvio do brilho ${contrast.toFixed(1)} níveis`);
    if (contrast < 4) failures.push(`ruído: o padrão não aparece (desvio ${contrast.toFixed(1)})`);
    // Múltiplos de 16 m em x e z (976 e 9766 blocos de 1024 m).
    for (const blocks of [976, 9766]) {
        const far = await noiseAt([blocks * BLOCK, 0, blocks * BLOCK]);
        const d = diff(origin, far);
        const n = farPixels(origin, far);
        log(
            `ruído a ${blocks * BLOCK} m: ${n} pixels além da tolerância (${d.pixels} diferentes, máx. ${d.max})`,
        );
        if (n > PIXEL_FRACTION * WIDTH * HEIGHT)
            failures.push(`ruído a ${blocks * BLOCK} m: ${n} pixels`);
    }
}

// ── (9) névoa ───────────────────────────────────────────────────────────────

async function fogAt(offset: Vec3): Promise<ImageData> {
    const { app, canvas } = await makeApp(`nevoa ${offset[0]}`);
    camera(app, add(offset, [0, 3, 9]), Transform.lookRotation([0, 3, 9], [0, 1, 0]));
    app.world.insert(
        new DirectionalLight({
            direction: [-0.4, -1, 0.6, 0],
            color: [1, 1, 1, 1],
            intensity: 3,
        }),
    );
    solid(app, new PlaneGeometry({ size: [30, 30] }), [0.25, 0.25, 0.3], add(offset, [0, -0.5, 0]));
    // A densidade relativa: o fBm periódico pela posição de mundo (o negativo vale 0: a névoa em tufos).
    app.world.insert(
        new FogVolume({
            shape: { box: [12, 4, 12] },
            center: add(offset, [0, 1.5, 0]),
            density: {
                graph: new NodeGraph({
                    nodes: {
                        p: graphArgument('p'),
                        n: nodes.noise.fbm3.with({
                            scale: 2,
                            period: 32,
                            octaves: 3,
                            lacunarity: 2,
                            gain: 0.5,
                        }),
                    },
                    links: [['p.value', 'n.p']],
                    output: 'n.value',
                }),
            },
            extinction: 1.5,
            albedo: [0.9, 0.9, 0.9],
        }),
    );
    await app.whenReady({ timeoutMs: 60_000 });
    for (let i = 0; i < 90; i++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 5));
    }
    // O canvas só vale até a página ceder a vez: um quadro e a captura no mesmo instante.
    app.step(1 / 60);
    const img = capture(canvas);
    close(app, canvas);
    return img;
}

async function caseFog(failures: string[]): Promise<void> {
    const origin = await fogAt([0, 0, 0]);
    // Sem a névoa, o chão liso: a névoa tem de aparecer na imagem (o desvio dos pixels do meio).
    const spread = spreadOf(origin);
    log(`névoa na origem: desvio do brilho no meio da imagem ${spread.toFixed(1)} níveis`);
    if (spread < 4) failures.push(`névoa: os tufos não aparecem (desvio ${spread.toFixed(1)})`);
    for (const blocks of [976, 9766]) {
        const far = await fogAt([blocks * BLOCK, 0, blocks * BLOCK]);
        const d = diff(origin, far);
        const k = farPixels(origin, far);
        log(
            `névoa a ${blocks * BLOCK} m: ${k} pixels além da tolerância (${d.pixels} diferentes, máx. ${d.max})`,
        );
        if (k > PIXEL_FRACTION * WIDTH * HEIGHT)
            failures.push(`névoa a ${blocks * BLOCK} m: ${k} pixels`);
    }
}

// ── (6) viagem ──────────────────────────────────────────────────────────────

async function travelAt(x0: number, stations: number, step: number): Promise<ImageData[]> {
    const { app, canvas } = await makeApp(`viagem ${x0}`);
    const eye: Vec3 = [x0, 2.5, 6];
    const cam = camera(app, eye, Transform.lookRotation([0, 2.5, 6], [0, 0, 0]));
    app.world.insert(
        new DirectionalLight({
            direction: [-0.4, -1, 0.6, 0],
            color: [1, 1, 1, 1],
            intensity: 1.5,
            castShadow: true,
        }),
    );
    app.world.insert(new GlobalIllumination({ quality: 'medium', probeSpacing: 0.5 }));
    // Estações iguais ao longo do caminho, paradas no mundo: o cache das páginas e o das células atravessam a viagem.
    for (let s = 0; s < stations; s++) {
        const at: Vec3 = [x0 + s * step, 0, 0];
        solid(app, new PlaneGeometry({ size: [12, 12] }), [0.6, 0.6, 0.55], add(at, [0, -0.5, 0]));
        solid(app, new BoxGeometry({ size: [1, 1, 1] }), [0.7, 0.3, 0.2], add(at, [-1.2, 0, 0]));
        solid(
            app,
            new SphereGeometry({ radius: 0.6, segments: 24 }),
            [0.2, 0.4, 0.7],
            add(at, [1.2, 0, 0]),
        );
    }
    for (let i = 0; i < 3; i++) app.step(1 / 60);
    const out: ImageData[] = [];
    for (let s = 0; s < stations; s++) {
        cam.data.position = [x0 + s * step, eye[1], eye[2], 1];
        // Dois quadros por estação: pede as páginas; desenha com elas.
        for (let i = 0; i < 2; i++) app.step(1 / 60);
        out.push(capture(canvas));
    }
    close(app, canvas);
    return out;
}

async function caseTravel(failures: string[]): Promise<void> {
    const stations = 31;
    const step = 200;
    const near = await travelAt(0, stations, step);
    const far = await travelAt(9766 * BLOCK, stations, step);
    let worst = 0;
    let worstStation = -1;
    for (let s = 0; s < stations; s++) {
        const n = farPixels(near[s]!, far[s]!);
        if (n > worst) {
            worst = n;
            worstStation = s;
        }
    }
    // A referência do tamanho da diferença: cada estação contra a primeira na mesma rodada perto da origem (as estações
    // são iguais; muda só a fase da grade das páginas da sombra, presa à origem do mundo, sob a cena).
    log(
        `viagem, perto contra longe por estação: ${near.map((img, s) => farPixels(img, far[s]!)).join(' ')}`,
    );
    log(
        `viagem, perto contra a primeira estação: ${near.map((img) => farPixels(img, near[0]!)).join(' ')}`,
    );
    log(`viagem de 6 km a 1e7 m: até ${worst} pixels além da tolerância (estação ${worstStation})`);
    if (worst > PIXEL_FRACTION * WIDTH * HEIGHT)
        failures.push(`viagem: ${worst} pixels na estação ${worstStation}`);
}

// ── (4) profundidade ────────────────────────────────────────────────────────

async function zFightAt(offset: Vec3, distance: number): Promise<{ front: number; back: number }> {
    const { app, canvas } = await makeApp(`profundidade ${offset[0]} ${distance}`);
    camera(app, offset, [0, 0, 0, 1], 2 * distance + 10);
    app.world.insert(
        new DirectionalLight({ direction: [0, 0, -1, 0], color: [1, 1, 1, 1], intensity: 2 }),
    );
    const side = distance * 0.25;
    // Placas finas: a da frente vermelha, a de trás verde, 1 cm entre as faces voltadas para a câmera.
    solid(
        app,
        new BoxGeometry({ size: [side, side, 0.002] }),
        [1, 0, 0],
        add(offset, [0, 0, -distance]),
    );
    solid(
        app,
        new BoxGeometry({ size: [side * 1.2, side * 1.2, 0.002] }),
        [0, 1, 0],
        add(offset, [0, 0, -distance - 0.01]),
    );
    for (let i = 0; i < 3; i++) app.step(1 / 60);
    const img = capture(canvas);
    close(app, canvas);
    // Só a região coberta pela placa da frente (o centro da tela, metade do lado projetado).
    const half = Math.floor((0.25 / 2 / Math.tan(Math.PI / 8)) * (HEIGHT / 2) * 0.8);
    let back = 0;
    let front = 0;
    for (let y = HEIGHT / 2 - half; y < HEIGHT / 2 + half; y++)
        for (let x = WIDTH / 2 - half; x < WIDTH / 2 + half; x++) {
            const i = (y * WIDTH + x) * 4;
            const r = img.data[i]!;
            const g = img.data[i + 1]!;
            if (g > r + 20) back++;
            else if (r > g + 20) front++;
        }
    return { front, back };
}

async function caseDepth(failures: string[]): Promise<void> {
    for (const offset of [
        [0, 0, 0],
        [1e7, 0, -1e7],
    ] as const)
        for (const distance of [10, 1000, 10000]) {
            const { front, back } = await zFightAt(offset, distance);
            log(
                `profundidade a ${distance} m (origem ${offset[0].toExponential(0)}): ${back} pixels da placa de trás, ${front} da da frente`,
            );
            if (front === 0)
                failures.push(
                    `profundidade a ${distance} m, origem ${offset[0]}: a placa da frente não aparece`,
                );
            if (back > 0)
                failures.push(`profundidade a ${distance} m, origem ${offset[0]}: ${back} pixels`);
        }
}

// ── (5) trajetória ──────────────────────────────────────────────────────────

async function dropAt(offset: Vec3, vortex = false, nudge = 0): Promise<number[][]> {
    const { app, canvas } = await makeApp(`trajetoria ${offset[0]}`);
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    // O campo de força com posição (spec 044): o centro do vórtice em duas partes, a distância pela diferença exata.
    if (vortex)
        app.world.insert(
            new VortexField({
                axis: [0, 1, 0, 0],
                center: [...add(offset, [0.3, 1, -0.2]), 1],
                magnitude: 6,
                falloff: 0.3,
            }),
        );
    app.world.insert(
        new RigidBody({
            shape: 'box',
            mass: 0,
            halfExtents: [5, 0.5, 5],
            position: add(offset, [0, -0.5, 0]),
        }),
    );
    const transforms: Transform[] = [];
    for (let i = 0; i < 4; i++) {
        const ball = new RigidBody({
            shape: 'sphere',
            radius: 0.4,
            mass: 1,
            position: add(offset, [
                i * 1.2 - 1.8 + (i % 2 === 0 ? nudge : -nudge),
                1.5 + i * 0.3,
                0.1 * i + (i < 2 ? nudge : -nudge),
            ]),
        });
        transforms.push(ball.attached.find((p) => p instanceof Transform)!);
        app.world.insert(ball);
    }
    for (let f = 0; f < 90; f++) app.step(1 / 60);
    const poses = await app.resources.readAll(transforms);
    close(app, canvas);
    return poses.map((p) => {
        const pos = (p?.position as number[] | undefined) ?? [NaN, NaN, NaN];
        return [pos[0]! - offset[0], pos[1]! - offset[1], pos[2]! - offset[2]];
    });
}

async function caseTrajectory(failures: string[]): Promise<void> {
    const a = await dropAt([0, 0, 0]);
    const b = await dropAt([0, 0, 0]);
    const gap = (p: number[][], q: number[][]): number =>
        Math.max(...p.map((v, i) => Math.hypot(...v.map((c, k) => c - q[i]![k]!))));
    const noise = gap(a, b);
    log(`trajetória: duas rodadas na origem diferem ${noise.toExponential(2)} m`);
    for (const d of [1e6, 1e7]) {
        const g = gap(a, await dropAt([d, 0, -d]));
        log(`trajetória a ${d.toExponential(0)} m: ${g.toExponential(2)} m da origem`);
        if (!(g <= TRAJECTORY_M + 2 * noise))
            failures.push(`trajetória a ${d.toExponential(0)} m: ${g.toExponential(2)} m`);
    }
}

async function caseField(failures: string[]): Promise<void> {
    const a = await dropAt([0, 0, 0], true);
    const still = await dropAt([0, 0, 0]);
    const gap = (p: number[][], q: number[][]): number =>
        Math.max(...p.map((v, i) => Math.hypot(...v.map((c, k) => c - q[i]![k]!))));
    const push = gap(a, still);
    log(`campo: o vórtice desloca as esferas ${push.toFixed(3)} m em 1,5 s`);
    if (!(push > 0.05)) failures.push(`campo: o vórtice não age (${push.toExponential(2)} m)`);
    // O vórtice e os choques entre as esferas ampliam qualquer diferença de partida. A 10^6 m a parte local da posição
    // fica a centenas de metros do centro do bloco, onde o f32 anda de 30 em 30 µm: a medida do que essa diferença vira
    // em 1,5 s é a mesma cena na origem com as esferas deslocadas disso.
    const spread = gap(a, await dropAt([0, 0, 0], true, FAR_QUANTUM));
    log(
        `campo: esferas deslocadas ${FAR_QUANTUM.toExponential(1)} m na origem acabam a ${spread.toExponential(2)} m`,
    );
    for (const d of [1e6, 1e7]) {
        const g = gap(a, await dropAt([d, 0, -d], true));
        log(`campo a ${d.toExponential(0)} m: ${g.toExponential(2)} m da origem`);
        if (!(g <= TRAJECTORY_M + 2 * spread))
            failures.push(`campo a ${d.toExponential(0)} m: ${g.toExponential(2)} m`);
    }
}

const CASES: Record<string, (failures: string[]) => Promise<void>> = {
    imagem: caseImage,
    tremor: caseJitter,
    travessia: caseCrossing,
    profundidade: caseDepth,
    trajetoria: caseTrajectory,
    campo: caseField,
    viagem: caseTravel,
    ruido: caseNoise,
    nevoa: caseFog,
    fluido: caseFluid,
};

async function main(): Promise<void> {
    const failures: string[] = [];
    for (const [name, run] of Object.entries(CASES)) {
        if (CASE !== null && CASE !== name) continue;
        log(`— ${name}`);
        await run(failures);
    }
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('FARORIGIN SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
