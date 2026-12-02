// Spec 033 — Smoke do céu físico (US2, SC-003).
//   - beams (spec 041, R21): a atmosfera nos froxels com a sombra do terreno — uma colina opaca entre o sol baixo e o
//     raio da câmera: o ar na sombra dela deixa de espalhar o sol; a luz que falta no fundo (com a colina menos sem ela)
//     contra a referência f64 (a mesma diferença pela integral contínua com a mesma visibilidade).
//
// As medidas leem a radiância linear do alvo HDR da cena (antes da apresentação):
//   - reference: o céu desenhado (o fundo) com o sol a 60° contra a integração numérica do modelo de Hillaire na CPU, em
//     direções acima de 12° de elevação — erro ≤ 5 %;
//   - sunset: um plano branco iluminado só pelo sol (sem o hemisfério) com o sol descendo de 60° a 3°: a razão
//     vermelho/azul da luz cresce sem voltar e a intensidade cai (a atmosfera filtra o sol pela altura);
//   - update: mudar a direção do sol muda o céu no mesmo quadro, sem criar pipeline nem shader;
//   - sun-once (spec 042, T054): a intensidade, a cor e o raio angular mudados só na luz do sol mudam o céu e o disco
//     no quadro seguinte, na medida exata, sem criar pipeline nem shader; sem raio na luz, sem disco;
//   - no-sky: sem `Sky` o fundo é o da limpeza e o hemisfério da 011 continua iluminando;
//   - moon: a atmosfera atenua também uma segunda direcional (não só o sol do céu), contra a integração da CPU;
//   - two-lights: o céu com duas direcionais acesas é a soma do céu de cada uma;
//   - colors: o azul de dia e o laranja à tarde — com o sol a 60°, 20° e 4°, a cor do céu perto do sol e no zênite e a
//     da luz do sol que chega ao chão e a 3 km (a altura das nuvens) contra a referência f64: a razão vermelho/azul a
//     ≤ 5 % da referência e crescendo com o sol baixando.
//   - crepuscular: com uma `CloudLayer` e o sol a 6° de lado para a câmera, o déficit da sombra das nuvens no ar
//     (`Sky.aerialShadow`, a luz simples que o ar sombreado deixa de espalhar até o fim da atmosfera) existe e varia de
//     coluna para coluna (os feixes de luz e de sombra); sem a camada, é zero.
// Para rodar: `npm run smoke -- sky [--query case=reference]`. Resultado: `SKY SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    Camera,
    createScene,
    DirectionalLight,
    PlaneGeometry,
    Sky,
    StandardMaterial,
    Transform,
} from 'clayflow/web';
import { settle } from './support/extensionScenes';
import { hdrAt, readHdrTexture, type HdrImage } from './support/imageMeasures';
import {
    aerialPerspective,
    earthAtmosphere,
    multipleScattering,
    skyRadiance,
    sunTransmittance,
    type Vec3,
} from '../elements/scene/reference/atmosphere';
import { BoxGeometry, CloudLayer, FogVolume, nodes } from 'clayflow/web';
import { readTexture } from './support/cloudScenes';
import { materialGraph } from './support/materialScenes';
import { settleFrames } from './support/extensionScenes';
import { luminanceLinear } from './support/images';

function log(msg: string): void {
    console.log(`[sky] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const engineErrors: string[] = [];

function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

const SIZE = 256;
/** Intensidade do sol (lux fora da atmosfera) dos casos: a radiância do céu fica em dezenas de nits. */
const SUN_LUX = 1000;

async function skyApp(): Promise<{ app: Application; canvas: HTMLCanvasElement }> {
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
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
    app.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    return { app, canvas };
}

function dispose(app: Application, canvas: HTMLCanvasElement): void {
    app.dispose();
    canvas.remove();
}

async function renderHdr(app: Application, ms = 600): Promise<HdrImage> {
    await settle(app, ms);
    app.step(1 / 60);
    const texture = app.resources.textureOf(app.defaults.targets, 'color');
    if (texture === undefined) throw new Error('alvo HDR não alocado');
    return readHdrTexture(app, texture);
}

/** Direção de propagação da luz do sol a `elevation` graus de altura (azimute em +x). */
function sunTravel(elevation: number): number[] {
    const e = (elevation * Math.PI) / 180;
    return [-Math.cos(e), -Math.sin(e), 0, 0];
}

const sunToward = (elevation: number): Vec3 => {
    const e = (elevation * Math.PI) / 180;
    return [Math.cos(e), Math.sin(e), 0];
};

/** Câmera em perspectiva na origem olhando para `target` (campo de visão `fov`, quadrada). */
function perspectiveCamera(app: Application, target: Vec3, fov: number): void {
    app.world.insert(
        new Camera({ fov, aspect: 1, aspectMode: 'fixed', near: 0.1, far: 100 }).add(
            new Transform({
                position: [0, 0, 0, 1],
                rotation: Transform.lookRotation([0, 0, 0], target),
            }),
        ),
    );
}

/** Direção de mundo do centro do pixel (px, py) na câmera da origem que olha para `target`. */
function pixelDir(px: number, py: number, target: Vec3, fov: number): Vec3 {
    const f = 1 / Math.tan(fov / 2);
    const x = ((px + 0.5) / SIZE) * 2 - 1;
    const y = 1 - ((py + 0.5) / SIZE) * 2;
    const v: Vec3 = [x / f, y / f, -1];
    // Eixos da câmera em mundo (como `Transform.lookRotation`): z = de `target` para a câmera, x = up × z, y = z × x.
    const zl = Math.hypot(...target);
    const z: Vec3 = [-target[0] / zl, -target[1] / zl, -target[2] / zl];
    const xr: Vec3 = [z[2], 0, -z[0]];
    const xl = Math.hypot(...xr);
    const xa: Vec3 = [xr[0] / xl, xr[1] / xl, xr[2] / xl];
    const ya: Vec3 = [
        z[1] * xa[2] - z[2] * xa[1],
        z[2] * xa[0] - z[0] * xa[2],
        z[0] * xa[1] - z[1] * xa[0],
    ];
    const d: Vec3 = [
        xa[0] * v[0] + ya[0] * v[1] + z[0] * v[2],
        xa[1] * v[0] + ya[1] * v[1] + z[1] * v[2],
        xa[2] * v[0] + ya[2] * v[1] + z[2] * v[2],
    ];
    const l = Math.hypot(...d);
    return [d[0] / l, d[1] / l, d[2] / l];
}

async function caseReference(): Promise<void> {
    const { app, canvas } = await skyApp();
    const sun = new DirectionalLight({ direction: sunTravel(60), intensity: SUN_LUX });
    app.world.insert(sun);
    app.world.insert(new Sky({ sun, sunDisk: false, night: [0, 0, 0] }));
    const target: Vec3 = [0.3, 0.8, 0.5];
    const fov = Math.PI / 2;
    perspectiveCamera(app, target, fov);
    const img = await renderHdr(app);
    const atm = earthAtmosphere();
    // Ψms é suave: memorizado numa grade fina de (raio, cosseno do sol), com 64 direções e 32 passos.
    const msCache = new Map<string, Vec3>();
    const ms = (r: number, muS: number): Vec3 => {
        const key = `${Math.round(r * 2)}:${Math.round(muS * 200)}`;
        let v = msCache.get(key);
        if (v === undefined)
            msCache.set(
                key,
                (v = multipleScattering(
                    atm,
                    Math.round(r * 2) / 2,
                    Math.round(muS * 200) / 200,
                    64,
                    32,
                )),
            );
        return v;
    };
    let maxErr = 0;
    let sumErr = 0;
    let n = 0;
    const worst: string[] = [];
    for (let gy = 1; gy < 8; gy++) {
        for (let gx = 1; gx < 8; gx++) {
            const px = Math.floor((gx / 8) * SIZE);
            const py = Math.floor((gy / 8) * SIZE);
            const dir = pixelDir(px, py, target, fov);
            if (dir[1] < Math.sin((12 * Math.PI) / 180)) continue;
            const ref = skyRadiance(atm, 0.2, dir, sunToward(60), 200, ms).map((c) => c * SUN_LUX);
            const got = hdrAt(img, px, py);
            // Erro por canal relativo à luminância (os canais fracos não dominam).
            const err =
                Math.max(...[0, 1, 2].map((k) => Math.abs(got[k]! - ref[k]!)))
                / luminanceLinear(ref);
            maxErr = Math.max(maxErr, err);
            sumErr += err;
            n++;
            if (err > 0.05)
                worst.push(
                    `(${dir.map((x) => x.toFixed(2)).join(',')}): ${got.map((x) => x.toFixed(2)).join(',')} × ${ref.map((x) => x.toFixed(2)).join(',')}`,
                );
        }
    }
    log(
        `reference: ${n} direções, erro máx ${(maxErr * 100).toFixed(2)} %, médio ${((sumErr / n) * 100).toFixed(2)} %${worst.length > 0 ? ` — ${worst.slice(0, 3).join(' | ')}` : ''}`,
    );
    check(n >= 20, `reference: só ${n} direções acima de 12°`);
    check(maxErr <= 0.05, `reference: erro do céu ${(maxErr * 100).toFixed(2)} % > 5 %`);
    dispose(app, canvas);
}

async function caseSunset(): Promise<void> {
    const { app, canvas } = await skyApp();
    app.world.remove(app.defaults.ambient);
    const sun = new DirectionalLight({ direction: sunTravel(60), intensity: SUN_LUX });
    app.world.insert(sun);
    const skyOnly = new Sky({ sun, sunDisk: false });
    app.world.insert(skyOnly);
    app.world.insert(
        new PlaneGeometry({ size: [4, 4] })
            .add(new StandardMaterial({ albedo: [0.8, 0.8, 0.8, 1], roughness: 1 }))
            .add(new Transform()),
    );
    app.world.insert(
        new Camera({ projection: 'orthographic', orthoHeight: 2, near: 0.1, far: 20 }).add(
            new Transform({
                position: [0, 5, 0, 1],
                rotation: Transform.lookRotation([0, 5, 0], [0, 0, 0], [0, 0, -1]),
            }),
        ),
    );
    const ratios: number[] = [];
    const levels: number[] = [];
    for (const e of [60, 30, 10, 3]) {
        sun.data.direction = sunTravel(e);
        // Só o sol ilumina o plano (a medida é a cor dele): a luz do céu nas superfícies (spec 041) desligada.
        skyOnly.setAmbient(false);
        const img = await renderHdr(app, 300);
        const c = hdrAt(img, SIZE / 2, SIZE / 2);
        ratios.push(c[0] / c[2]);
        levels.push(luminanceLinear(c));
    }
    log(
        `sunset: vermelho/azul ${ratios.map((r) => r.toFixed(3)).join(' → ')}; luminância ${levels.map((l) => l.toFixed(2)).join(' → ')}`,
    );
    for (let k = 1; k < ratios.length; k++) {
        check(
            ratios[k]! > ratios[k - 1]!,
            `sunset: vermelho/azul não cresce (${ratios.join(', ')})`,
        );
        check(levels[k]! < levels[k - 1]!, `sunset: a luz não cai (${levels.join(', ')})`);
    }
    dispose(app, canvas);
}

async function caseUpdate(): Promise<void> {
    const { app, canvas } = await skyApp();
    const sun = new DirectionalLight({ direction: sunTravel(60), intensity: SUN_LUX });
    app.world.insert(sun);
    app.world.insert(new Sky({ sun, sunDisk: false }));
    const target: Vec3 = [0, 1, 0.001];
    perspectiveCamera(app, target, Math.PI / 3);
    const before = hdrAt(await renderHdr(app), SIZE / 2, SIZE / 2);
    const core = app.core as unknown as { create: (spec: { kind?: string }) => unknown };
    const create = core.create.bind(core);
    let compiled = 0;
    core.create = (spec) => {
        if (spec.kind === 'pipeline' || spec.kind === 'shader') compiled++;
        return create(spec);
    };
    sun.data.direction = sunTravel(5);
    app.step(1 / 60);
    const texture = app.resources.textureOf(app.defaults.targets, 'color')!;
    const after = hdrAt(await readHdrTexture(app, texture), SIZE / 2, SIZE / 2);
    core.create = create;
    const changed = Math.abs(after[2] - before[2]) / before[2];
    log(
        `update: zênite azul ${before[2].toFixed(3)} → ${after[2].toFixed(3)} no quadro seguinte (Δ ${(changed * 100).toFixed(1)} %), ${compiled} pipelines/shaders criados`,
    );
    check(changed > 0.2, `update: o céu não mudou no quadro seguinte (Δ ${changed})`);
    check(compiled === 0, `update: ${compiled} pipelines/shaders criados ao mover o sol`);
    dispose(app, canvas);
}

/**
 * O sol declarado uma vez (spec 042, T054): o céu e o disco leem a direcional do `Sky` — a intensidade, a cor e o raio
 * angular mudados só na luz mudam o céu e o disco no quadro seguinte, na medida exata, sem pipeline novo.
 */
async function caseSunOnce(): Promise<void> {
    const { app, canvas } = await skyApp();
    const RADIUS = 0.02;
    const LUX = 20;
    const fov = 0.2;
    const sun = new DirectionalLight({
        direction: sunTravel(40),
        intensity: LUX,
        angularRadius: RADIUS,
    });
    app.world.insert(sun);
    app.world.insert(new Sky({ sun, night: [0, 0, 0] }));
    perspectiveCamera(app, sunToward(40), fov);
    const texture = (): NonNullable<ReturnType<typeof app.resources.textureOf>> => {
        const t = app.resources.textureOf(app.defaults.targets, 'color');
        if (t === undefined) throw new Error('alvo HDR não alocado');
        return t;
    };
    const shot = async (): Promise<HdrImage> => {
        app.step(1 / 60);
        return readHdrTexture(app, texture());
    };
    /** O raio angular do disco na imagem: a área dos pixels acima de metade do centro. */
    const diskRadius = (img: HdrImage): number => {
        const half = 0.5 * luminanceLinear(hdrAt(img, SIZE / 2, SIZE / 2));
        let n = 0;
        for (let y = 0; y < SIZE; y++)
            for (let x = 0; x < SIZE; x++) if (luminanceLinear(hdrAt(img, x, y)) > half) n++;
        return Math.sqrt(n / Math.PI) * ((2 * Math.tan(fov / 2)) / SIZE);
    };
    const first = await renderHdr(app);
    const core = app.core as unknown as { create: (spec: { kind?: string }) => unknown };
    const create = core.create.bind(core);
    let compiled = 0;
    core.create = (spec) => {
        if (spec.kind === 'pipeline' || spec.kind === 'shader') compiled++;
        return create(spec);
    };
    const center = (img: HdrImage): number[] => [...hdrAt(img, SIZE / 2, SIZE / 2)];
    const corner = (img: HdrImage): number[] => [...hdrAt(img, 8, 8)];
    const r0 = diskRadius(first);
    log(
        `sun-once: disco de ${(r0 * 1000).toFixed(2)} mrad (a luz: ${RADIUS * 1000}); centro ${luminanceLinear(center(first)).toFixed(0)} nits, céu ao lado ${luminanceLinear(corner(first)).toFixed(3)}`,
    );
    check(
        Math.abs(r0 / RADIUS - 1) <= 0.04,
        `sun-once: o disco tem ${(r0 * 1000).toFixed(2)} mrad, a luz ${RADIUS * 1000}`,
    );
    // A intensidade dobrada na luz: o disco e o céu dobram.
    sun.data.intensity = 2 * LUX;
    const bright = await shot();
    const kDisk = luminanceLinear(center(bright)) / luminanceLinear(center(first));
    const kSky = luminanceLinear(corner(bright)) / luminanceLinear(corner(first));
    log(`sun-once: intensidade × 2 — disco × ${kDisk.toFixed(3)}, céu × ${kSky.toFixed(3)}`);
    check(Math.abs(kDisk - 2) <= 0.02, `sun-once: o disco × ${kDisk.toFixed(3)} com a luz × 2`);
    check(Math.abs(kSky - 2) <= 0.02, `sun-once: o céu × ${kSky.toFixed(3)} com a luz × 2`);
    // A cor na luz: cada canal do céu e do disco na proporção dela.
    sun.data.color = [1, 0.5, 0.25, 1];
    const tinted = await shot();
    const ratios = [1, 2].map((k) => [
        corner(tinted)[k]! / corner(bright)[k]!,
        center(tinted)[k]! / center(bright)[k]!,
    ]);
    log(
        `sun-once: cor (1; 0,5; 0,25) — céu G × ${ratios[0]![0]!.toFixed(3)}, B × ${ratios[1]![0]!.toFixed(3)}; disco G × ${ratios[0]![1]!.toFixed(3)}, B × ${ratios[1]![1]!.toFixed(3)}`,
    );
    for (const [k, want] of [0.5, 0.25].entries())
        for (const got of ratios[k]!)
            check(
                Math.abs(got / want - 1) <= 0.02,
                `sun-once: canal × ${got.toFixed(3)} (cor ${want})`,
            );
    // O raio dobrado na luz: o disco com o dobro do raio e um quarto da radiância (a mesma iluminância).
    const source = sun.data.source;
    sun.data.color = [1, 1, 1, 1];
    sun.data.source = [2 * RADIUS, source[1] ?? 0, source[2] ?? 0, source[3] ?? 0];
    const wide = await shot();
    const r1 = diskRadius(wide);
    const kWide = luminanceLinear(center(wide)) / luminanceLinear(center(bright));
    log(
        `sun-once: raio × 2 — disco de ${(r1 * 1000).toFixed(2)} mrad, radiância × ${kWide.toFixed(3)}`,
    );
    check(
        Math.abs(r1 / (2 * RADIUS) - 1) <= 0.04,
        `sun-once: o disco tem ${(r1 * 1000).toFixed(2)} mrad`,
    );
    check(Math.abs(kWide - 0.25) <= 0.01, `sun-once: a radiância do disco × ${kWide.toFixed(3)}`);
    // Sem disco na luz: nenhum disco no fundo.
    sun.data.source = [0, 0, 0, 0];
    const none = await shot();
    const left = luminanceLinear(center(none)) / luminanceLinear(center(wide));
    log(`sun-once: sem raio na luz, o centro fica com ${(left * 100).toFixed(2)} % do disco`);
    check(left < 0.01, `sun-once: sobra disco sem raio na luz (${(left * 100).toFixed(2)} %)`);
    core.create = create;
    check(compiled === 0, `sun-once: ${compiled} pipelines/shaders criados ao mudar a luz`);
    dispose(app, canvas);
}

async function caseNoSky(): Promise<void> {
    const { app, canvas } = await skyApp();
    app.world.insert(new DirectionalLight({ direction: [0, -1, 0, 0], intensity: 0 }));
    app.world.insert(
        new PlaneGeometry({ size: [1, 1] })
            .add(new StandardMaterial({ albedo: [0.8, 0.8, 0.8, 1], roughness: 1 }))
            .add(new Transform()),
    );
    app.world.insert(
        new Camera({ projection: 'orthographic', orthoHeight: 2, near: 0.1, far: 20 }).add(
            new Transform({
                position: [0, 5, 0, 1],
                rotation: Transform.lookRotation([0, 5, 0], [0, 0, 0], [0, 0, -1]),
            }),
        ),
    );
    const img = await renderHdr(app);
    const corner = hdrAt(img, 2, 2);
    const center = hdrAt(img, SIZE / 2, SIZE / 2);
    const clear = [0.05, 0.07, 0.12];
    const clearErr = Math.max(...clear.map((c, k) => Math.abs(corner[k]! - c)));
    log(
        `no-sky: fundo ${corner.map((x) => x.toFixed(3)).join(',')} (limpeza 0,05/0,07/0,12), plano pelo hemisfério ${center.map((x) => x.toFixed(3)).join(',')}`,
    );
    check(clearErr < 2e-3, `no-sky: fundo ${corner.join(',')} não é a cor da limpeza`);
    check(center[1] > 0.02, `no-sky: o hemisfério não ilumina o plano (${center.join(',')})`);
    dispose(app, canvas);
}

/**
 * A atmosfera atenua toda luz direcional, não só o sol do céu (spec 042): com o sol do céu apagado e uma segunda
 * direcional (a lua) baixa, um plano difuso recebe a iluminância dela × o seno da altura × a transmitância da atmosfera
 * naquela direção, mais a luz do céu que ela acende (a média do céu no hemisfério com o peso do cosseno) — cada canal
 * contra a integração da CPU (± 4 %).
 */
async function caseMoon(): Promise<void> {
    const ELEVATION = 10;
    const LUX = 1000;
    const ALBEDO = 0.8;
    const { app, canvas } = await skyApp();
    const sun = new DirectionalLight({ direction: sunTravel(40), intensity: 0 });
    app.world.insert(sun);
    app.world.insert(new Sky({ sun, night: [0, 0, 0] }));
    app.world.insert(new DirectionalLight({ direction: sunTravel(ELEVATION), intensity: LUX }));
    app.world.insert(
        new PlaneGeometry({ size: [1, 1] })
            .add(new StandardMaterial({ albedo: [ALBEDO, ALBEDO, ALBEDO, 1], roughness: 1 }))
            .add(new Transform()),
    );
    app.world.insert(
        new Camera({ projection: 'orthographic', orthoHeight: 2, near: 0.1, far: 20 }).add(
            new Transform({
                position: [0, 5, 0, 1],
                rotation: Transform.lookRotation([0, 5, 0], [0, 0, 0], [0, 0, -1]),
            }),
        ),
    );
    const img = await renderHdr(app);
    const got = [...hdrAt(img, SIZE / 2, SIZE / 2)].slice(0, 3);
    const through = sunTransmittance(earthAtmosphere(), 0.2, sunToward(ELEVATION));
    const sine = Math.sin((ELEVATION * Math.PI) / 180);
    const direct = through.map((x) => (ALBEDO / Math.PI) * LUX * sine * x);
    // O céu que a lua acende, no hemisfério de cima com o peso do cosseno (256 direções em espiral).
    const N = 256;
    const sky = [0, 0, 0];
    for (let i = 0; i < N; i++) {
        const z = Math.sqrt(1 - (i + 0.5) / N);
        const phi = i * Math.PI * (3 - Math.sqrt(5));
        const s = Math.sqrt(Math.max(0, 1 - z * z));
        const l = skyRadiance(
            aerialAtm,
            0.2,
            [s * Math.cos(phi), z, s * Math.sin(phi)],
            sunToward(ELEVATION),
            64,
            aerialMs,
        );
        for (let c = 0; c < 3; c++) sky[c]! += (l[c]! * LUX) / N;
    }
    const want = direct.map((d, k) => d + ALBEDO * sky[k]!);
    const worst = Math.max(...want.map((w, k) => Math.abs(got[k]! / w - 1)));
    log(
        `moon: plano sob uma segunda direcional a ${ELEVATION}° — ${got.map((x) => x.toFixed(2)).join('/')} contra ${want.map((x) => x.toFixed(2)).join('/')} (direta ${direct.map((x) => x.toFixed(2)).join('/')}, a atmosfera deixa passar ${through.map((x) => x.toFixed(3)).join('/')}; do céu que ela acende ${sky.map((x) => (ALBEDO * x).toFixed(2)).join('/')}); pior ${(worst * 100).toFixed(2)} %`,
    );
    check(
        worst <= 0.04,
        `moon: a luz da segunda direcional difere ${(worst * 100).toFixed(2)} % da atenuada pela atmosfera`,
    );
    dispose(app, canvas);
}

/**
 * Toda direcional ilumina a atmosfera (spec 042): o céu com o sol e uma segunda direcional (a lua, noutro azimute e
 * noutra altura) acesos juntos é a soma do céu de cada um sozinho — o fundo em 64 pixels espalhados, cada canal ± 1 % —,
 * e a segunda direcional sozinha (o sol do céu apagado) acende o céu.
 */
async function caseTwoLights(): Promise<void> {
    const moonTravel = (): number[] => {
        const e = (25 * Math.PI) / 180;
        const a = (110 * Math.PI) / 180;
        return [-Math.cos(e) * Math.cos(a), -Math.sin(e), -Math.cos(e) * Math.sin(a), 0];
    };
    const shot = async (sunLux: number, moonLux: number): Promise<HdrImage> => {
        const { app, canvas } = await skyApp();
        const sun = new DirectionalLight({ direction: sunTravel(40), intensity: sunLux });
        app.world.insert(sun);
        app.world.insert(new Sky({ sun, night: [0, 0, 0], sunDisk: false }));
        app.world.insert(new DirectionalLight({ direction: moonTravel(), intensity: moonLux }));
        perspectiveCamera(app, [0.3, 0.5, 0.8], 1.2);
        const img = await renderHdr(app);
        dispose(app, canvas);
        return img;
    };
    const both = await shot(SUN_LUX, 400);
    const sunOnly = await shot(SUN_LUX, 0);
    const moonOnly = await shot(0, 400);
    let worst = 0;
    let least = Infinity;
    for (let j = 0; j < 8; j++)
        for (let i = 0; i < 8; i++) {
            const x = 16 + i * 32;
            const y = 16 + j * 32;
            const a = hdrAt(both, x, y);
            const s = hdrAt(sunOnly, x, y);
            const m = hdrAt(moonOnly, x, y);
            least = Math.min(least, luminanceLinear([...m]));
            for (let c = 0; c < 3; c++)
                worst = Math.max(worst, Math.abs(a[c]! / (s[c]! + m[c]!) - 1));
        }
    log(
        `two-lights: o céu com o sol e a lua contra a soma dos dois sozinhos — pior ${(worst * 100).toFixed(3)} % em 64 pixels; a lua sozinha dá no mínimo ${least.toFixed(3)} nits`,
    );
    check(
        worst <= 0.01,
        `two-lights: o céu das duas luzes difere ${(worst * 100).toFixed(2)} % da soma`,
    );
    check(least > 0.05, `two-lights: a segunda direcional sozinha não acende o céu (${least})`);
}

// ── perspectiva aérea (spec 041) ─────────────────────────────────────────────────────────────────────────────────────

const aerialAtm = earthAtmosphere();
const aerialMsCache = new Map<string, Vec3>();
function aerialMs(r: number, muS: number): Vec3 {
    const key = `${Math.round(r * 2)}:${Math.round(muS * 100)}`;
    let v = aerialMsCache.get(key);
    if (v === undefined) {
        v = multipleScattering(
            aerialAtm,
            Math.round(r * 2) / 2,
            Math.round(muS * 100) / 100,
            32,
            24,
        );
        aerialMsCache.set(key, v);
    }
    return v;
}

async function caseAerialTable(): Promise<void> {
    // A tabela 32³ da perspectiva aérea contra a referência f64 até a distância de cada fatia (T009).
    const { app, canvas } = await skyApp();
    const sun = new DirectionalLight({ direction: sunTravel(35), intensity: SUN_LUX });
    app.world.insert(sun);
    app.world.insert(new Sky({ sun, sunDisk: false, night: [0, 0, 0] }));
    const target: Vec3 = [1, 0.15, 0.3];
    const fov = Math.PI / 2;
    perspectiveCamera(app, target, fov);
    await renderHdr(app);
    const sky = app.world.queryBySchemaName(Sky.schema.name)[0];
    const skyRes =
        sky === undefined
            ? undefined
            : (app.world.resourcesOf(sky).find((r) => r instanceof Sky) as Sky | undefined);
    if (skyRes === undefined) throw new Error('aerial-table: céu não achado');
    const ts = app.resources.textureOf(skyRes, 'aerial');
    const tt = app.resources.textureOf(skyRes, 'aerialTransmittance');
    if (ts === undefined || tt === undefined) throw new Error('aerial-table: tabelas não alocadas');
    const S = await readTexture(app, ts, 'rgba16float');
    const T = await readTexture(app, tt, 'rgba16float');
    let worstT = 0;
    let worstS = 0;
    let n = 0;
    for (const [i, j] of [
        [4, 4],
        [16, 16],
        [28, 6],
        [8, 26],
        [24, 24],
    ] as const)
        for (const k of [3, 9, 15, 21, 27, 31]) {
            const dir = pixelDir(
                ((i + 0.5) / 32) * SIZE - 0.5,
                ((j + 0.5) / 32) * SIZE - 0.5,
                target,
                fov,
            );
            const d = 32 * ((k + 1) / 32) ** 2;
            const ref = aerialPerspective(aerialAtm, 0.2, dir, sunToward(35), d, 96, aerialMs);
            const o = ((k * 32 + j) * 32 + i) * 4;
            for (let c = 0; c < 3; c++) {
                worstT = Math.max(
                    worstT,
                    Math.abs(T.data[o + c]! - ref.transmittance[c]!) / ref.transmittance[c]!,
                );
                const lum = (ref.scattered[0] + ref.scattered[1] + ref.scattered[2]) / 3;
                worstS = Math.max(
                    worstS,
                    Math.abs(S.data[o + c]! - ref.scattered[c]!) / Math.max(lum, 1e-9),
                );
            }
            n++;
        }
    log(
        `aerial-table: ${n} texels — pior transmitância ${(worstT * 100).toFixed(2)} %, pior luz espalhada ${(worstS * 100).toFixed(2)} %`,
    );
    check(
        worstT <= 0.05 && worstS <= 0.05,
        `aerial-table: tabela a ${(worstT * 100).toFixed(1)} % / ${(worstS * 100).toFixed(1)} % da referência`,
    );
    dispose(app, canvas);
}

/** Uma placa emissiva (só emissão, sem reflexo) de `size` m centrada em `center`, de frente para a origem. */
function emissivePanel(app: Application, center: Vec3, size: number, luminance: number): void {
    app.world.insert(
        new BoxGeometry({ size: [size * 0.02, size, size] })
            .add(new StandardMaterial())
            .add(new Transform({ position: [...center, 1] }))
            .add(
                materialGraph(
                    { e: nodes.bsdf.emission.with({ color: [1, 1, 1], luminance }) },
                    [],
                    'e.value',
                ),
            ),
    );
}

async function caseAerialGeometry(): Promise<void> {
    // Superfícies a 2, 10 e 30 km: duas placas emissivas por distância (100 e 300 nits) dão a transmitância e a luz
    // espalhada da atmosfera até elas (C = E·T + S), contra a referência f64 (SC-009, ≤ 5 %); com névoa perto da
    // câmera, as três distâncias perdem a mesma fração (a névoa na frente da atmosfera, R13).
    for (const fog of [false, true]) {
        const { app, canvas } = await skyApp();
        app.world.remove(app.defaults.ambient);
        const sun = new DirectionalLight({ direction: sunTravel(35), intensity: SUN_LUX });
        app.world.insert(sun);
        app.world.insert(new Sky({ sun, sunDisk: false, night: [0, 0, 0] }));
        const fov = Math.PI / 6;
        const target: Vec3 = [1, 0.03, 0];
        app.world.insert(
            new Camera({ fov, aspect: 1, aspectMode: 'fixed', near: 1, far: 100_000 }).add(
                new Transform({
                    position: [0, 0, 0, 1],
                    rotation: Transform.lookRotation([0, 0, 0], target),
                }),
            ),
        );
        if (fog) app.world.insert(new FogVolume({ shape: { box: [40, 40, 40] }, density: 0.01 }));
        // 40 km além do fim dos froxels (spec 041, R21: os froxels até 32 km e a tabela só do fim deles até a placa).
        const distances = [2000, 10_000, 30_000, 40_000];
        // A placa de 30 km a 150 m acima da câmera (spec 041, R21): a −900 m (dentro do planeta, abaixo do chão dele) a
        // leitura dos froxels — B-spline no plano da tela — mistura colunas vizinhas cujos raios acabam no chão do planeta
        // de 5,7 a 8,2 km (9,3 % da referência); geometria abaixo do chão do planeta não existe numa cena.
        const rows = [0.06, 0.0, -0.025, 0.12];
        distances.forEach((d, k) => {
            for (const [side, lum] of [
                [-0.05, 100],
                [0.05, 300],
            ] as const)
                emissivePanel(app, [d, d * (0.03 + rows[k]!), d * side], d * 0.04, lum);
        });
        await settleFrames(app, 40);
        const img = await renderHdr(app, 200);
        const results: string[] = [];
        let worst = 0;
        const fogT: number[] = [];
        distances.forEach((d, k) => {
            const at = (side: number): [number, number, number] => {
                const p: Vec3 = [d, d * (0.03 + rows[k]!), d * side];
                const dir = [p[0], p[1], p[2]];
                const l = Math.hypot(...dir);
                const v: Vec3 = [dir[0]! / l, dir[1]! / l, dir[2]! / l];
                // Pixel do ponto: projeção pela câmera que olha `target`.
                const f = 1 / Math.tan(fov / 2);
                const zl = Math.hypot(...target);
                const z: Vec3 = [-target[0] / zl, -target[1] / zl, -target[2] / zl];
                const xr: Vec3 = [z[2], 0, -z[0]];
                const xl = Math.hypot(...xr);
                const xa: Vec3 = [xr[0] / xl, xr[1] / xl, xr[2] / xl];
                const ya: Vec3 = [
                    z[1] * xa[2] - z[2] * xa[1],
                    z[2] * xa[0] - z[0] * xa[2],
                    z[0] * xa[1] - z[1] * xa[0],
                ];
                const cx = v[0] * xa[0] + v[1] * xa[1] + v[2] * xa[2];
                const cy = v[0] * ya[0] + v[1] * ya[1] + v[2] * ya[2];
                const cz = -(v[0] * z[0] + v[1] * z[1] + v[2] * z[2]);
                const px = Math.round(((cx / cz) * f * 0.5 + 0.5) * SIZE - 0.5);
                const py = Math.round((0.5 - (cy / cz) * f * 0.5) * SIZE - 0.5);
                return hdrAt(img, px, py) as [number, number, number];
            };
            const c1 = at(-0.05);
            const c2 = at(0.05);
            const dir: Vec3 = (() => {
                const l = Math.hypot(d, d * (0.03 + rows[k]!));
                return [d / l, (d * (0.03 + rows[k]!)) / l, 0];
            })();
            const ref = aerialPerspective(
                aerialAtm,
                0.2,
                dir,
                sunToward(35),
                d / 1000,
                96,
                aerialMs,
            );
            const T = [0, 1, 2].map((c) => (c2[c]! - c1[c]!) / 200);
            const S = [0, 1, 2].map((c) => c1[c]! - 100 * T[c]!);
            const sRef = ref.scattered.map((v) => v * SUN_LUX);
            const sLum = (sRef[0]! + sRef[1]! + sRef[2]!) / 3;
            if (!fog)
                for (let c = 0; c < 3; c++) {
                    worst = Math.max(
                        worst,
                        Math.abs(T[c]! - ref.transmittance[c]!) / ref.transmittance[c]!,
                    );
                    worst = Math.max(worst, Math.abs(S[c]! - sRef[c]!) / Math.max(sLum, 1e-6));
                }
            fogT.push(T[1]! / ref.transmittance[1]!);
            results.push(
                `${d / 1000} km: T ${T.map((v) => v.toFixed(3)).join('/')} (ref ${ref.transmittance.map((v) => v.toFixed(3)).join('/')}), S ${S.map((v) => v.toFixed(2)).join('/')} (ref ${sRef.map((v) => v.toFixed(2)).join('/')})`,
            );
        });
        log(`aerial-geometry${fog ? ' com névoa' : ''}: ${results.join(' | ')}`);
        if (!fog)
            check(
                worst <= 0.05,
                `aerial-geometry: a ${(worst * 100).toFixed(1)} % da referência (SC-009)`,
            );
        else {
            const spread = Math.max(...fogT) / Math.min(...fogT) - 1;
            log(
                `aerial-geometry com névoa: fração que a névoa deixa passar por distância ${fogT.map((v) => v.toFixed(3)).join('/')} (diferença ${(spread * 100).toFixed(1)} %)`,
            );
            check(
                spread <= 0.05,
                `aerial-geometry: a névoa na frente atenua as distâncias de forma diferente (${(spread * 100).toFixed(1)} %)`,
            );
        }
        dispose(app, canvas);
    }
}

async function caseColors(): Promise<void> {
    const atm = earthAtmosphere();
    const msCache = new Map<string, Vec3>();
    const ms = (r: number, muS: number): Vec3 => {
        const key = `${Math.round(r * 2)}:${Math.round(muS * 200)}`;
        let v = msCache.get(key);
        if (v === undefined)
            msCache.set(
                key,
                (v = multipleScattering(
                    atm,
                    Math.round(r * 2) / 2,
                    Math.round(muS * 200) / 200,
                    64,
                    32,
                )),
            );
        return v;
    };
    const rb = (c: readonly number[]): number => c[0]! / c[2]!;
    const rows: string[] = [];
    const series: Record<string, number[]> = {
        'céu perto do sol': [],
        zênite: [],
        chão: [],
        '3 km': [],
    };
    for (const e of [60, 20, 4]) {
        const sun = sunToward(e);
        // O céu: perto do sol (5° acima dele, no mesmo azimute) e no zênite.
        for (const [label, target] of [
            ['céu perto do sol', sunToward(e + 5)],
            ['zênite', [0.01, 1, 0] as Vec3],
        ] as const) {
            const { app, canvas } = await skyApp();
            const light = new DirectionalLight({ direction: sunTravel(e), intensity: SUN_LUX });
            app.world.insert(light);
            app.world.insert(new Sky({ sun: light, sunDisk: false, night: [0, 0, 0] }));
            perspectiveCamera(app, target, Math.PI / 6);
            const img = await renderHdr(app, 300);
            const got = hdrAt(img, SIZE / 2, SIZE / 2);
            const dir = pixelDir(SIZE / 2, SIZE / 2, target, Math.PI / 6);
            const ref = skyRadiance(atm, 0.2, dir, sun, 200, ms);
            const k = rb(got) / rb(ref);
            series[label]!.push(rb(got));
            rows.push(`${e}° ${label} R/B ${rb(got).toFixed(3)} (ref ${rb(ref).toFixed(3)})`);
            check(
                Math.abs(k - 1) <= 0.05,
                `colors: ${label} a ${e}°: R/B a ${((k - 1) * 100).toFixed(1)} % da referência`,
            );
            dispose(app, canvas);
        }
        // A luz do sol num plano cinza só pelo sol (sem a luz do céu), no chão e a 3 km.
        for (const [label, y] of [
            ['chão', 0],
            ['3 km', 3000],
        ] as const) {
            const { app, canvas } = await skyApp();
            app.world.remove(app.defaults.ambient);
            const light = new DirectionalLight({ direction: sunTravel(e), intensity: SUN_LUX });
            app.world.insert(light);
            const sky = new Sky({ sun: light, sunDisk: false });
            app.world.insert(sky);
            sky.setAmbient(false);
            app.world.insert(
                new PlaneGeometry({ size: [4, 4] })
                    .add(new StandardMaterial({ albedo: [0.8, 0.8, 0.8, 1], roughness: 1 }))
                    .add(new Transform({ position: [0, y, 0, 1] })),
            );
            app.world.insert(
                new Camera({ projection: 'orthographic', orthoHeight: 2, near: 0.1, far: 20 }).add(
                    new Transform({
                        position: [0, y + 5, 0, 1],
                        rotation: Transform.lookRotation([0, y + 5, 0], [0, y, 0], [0, 0, -1]),
                    }),
                ),
            );
            const img = await renderHdr(app, 300);
            const got = hdrAt(img, SIZE / 2, SIZE / 2);
            const ref = sunTransmittance(atm, 0.2 + y / 1000, sun);
            const k = rb(got) / rb(ref);
            series[label]!.push(rb(got));
            rows.push(
                `${e}° sol no ${label} R/B ${rb(got).toFixed(3)} (ref ${rb(ref).toFixed(3)})`,
            );
            check(
                Math.abs(k - 1) <= 0.05,
                `colors: sol no ${label} a ${e}°: R/B a ${((k - 1) * 100).toFixed(1)} % da referência`,
            );
            dispose(app, canvas);
        }
    }
    log(`colors: ${rows.join('; ')}`);
    for (const [label, v] of Object.entries(series))
        if (label !== 'zênite')
            check(
                v[0]! < v[1]! && v[1]! < v[2]!,
                `colors: ${label}: R/B não cresce com o sol baixando (${v.join(', ')})`,
            );
}

async function caseCrepuscular(): Promise<void> {
    // Os raios crepusculares (spec 041, R18): o déficit da sombra das nuvens por coluna da tabela da perspectiva aérea.
    const deficits: number[][] = [];
    for (const clouds of [false, true]) {
        const { app, canvas } = await skyApp();
        const sun = new DirectionalLight({ direction: sunTravel(6), intensity: SUN_LUX });
        app.world.insert(sun);
        const sky = new Sky({ sun, sunDisk: false, night: [0, 0, 0] });
        app.world.insert(sky);
        if (clouds) app.world.insert(new CloudLayer({ coverage: 0.5, density: 0.08 }));
        // Rente ao chão, de lado para o sol (as sombras cortam o raio da câmera), 5° acima do horizonte.
        perspectiveCamera(app, [0.3, 0.09, 1], Math.PI / 3);
        await settleFrames(app, 60);
        await renderHdr(app, 400);
        const t = app.resources.textureOf(sky, 'aerialShadow');
        if (t === undefined) throw new Error('crepuscular: o déficit não foi alocado');
        const img = await readTexture(app, t, 'rgba16float');
        const lum: number[] = [];
        for (let k = 0; k < 32 * 32; k++)
            lum.push(luminanceLinear(img.data.subarray(k * 4, k * 4 + 3)) * SUN_LUX);
        deficits.push(lum);
        dispose(app, canvas);
    }
    const [clear, shaded] = deficits as [number[], number[]];
    const mean = shaded.reduce((a, b) => a + b, 0) / shaded.length;
    const sd = Math.sqrt(shaded.reduce((a, b) => a + (b - mean) ** 2, 0) / shaded.length);
    const max = Math.max(...shaded);
    const clearMax = Math.max(...clear.map(Math.abs));
    log(
        `crepuscular: déficit do fundo com nuvens média ${mean.toFixed(1)} nits, máx. ${max.toFixed(1)}, desvio entre colunas ${sd.toFixed(1)}; sem nuvens máx. ${clearMax.toExponential(2)}`,
    );
    check(clearMax === 0, `crepuscular: déficit sem nuvens ${clearMax}`);
    check(mean > 0 && sd > 0.1 * mean, `crepuscular: sem feixes (média ${mean}, desvio ${sd})`);
}

async function caseBeams(): Promise<void> {
    // Os feixes de luz e de sombra no ar (spec 041, R21): o sol a 10°, 30° à direita da vista (o espalhamento para a frente
    // dos aerossóis), a turbidez 8 com névoa seca (0,2/km, 500 m); uma colina opaca (caixa de 0,4 × 0,8 × 2 km) entre o sol
    // e o raio do centro da tela — o ar dele de ~2 a ~4 km fica na sombra. A diferença do fundo no centro (sem a colina
    // menos com ela) é a luz simples que o ar sombreado deixa de espalhar, contra a mesma diferença na referência.
    const elevation = (10 * Math.PI) / 180;
    const azimuth = (30 * Math.PI) / 180;
    const toward: Vec3 = [
        Math.cos(elevation) * Math.sin(azimuth),
        Math.sin(elevation),
        Math.cos(elevation) * Math.cos(azimuth),
    ];
    const haze = { extinction: 0.2, scaleHeight: 0.5, albedo: 0.9 };
    const atmosphere = {
        ...earthAtmosphere(8),
        haze: { scattering: 0.18, extinction: 0.2, scale: 0.5 },
    };
    const lift = Math.PI / 180;
    const view: Vec3 = [0, Math.sin(lift), Math.cos(lift)];
    const fov = Math.PI / 3;
    const centers: number[] = [];
    for (const hill of [false, true]) {
        const { app, canvas } = await skyApp();
        app.world.remove(app.defaults.ambient);
        const sun = new DirectionalLight({
            direction: [-toward[0], -toward[1], -toward[2], 0],
            intensity: SUN_LUX,
            castShadow: true,
        });
        app.world.insert(sun);
        app.world.insert(new Sky({ sun, sunDisk: false, night: [0, 0, 0], turbidity: 8, haze }));
        app.world.insert(
            new Camera({ fov, aspect: 1, aspectMode: 'fixed', near: 0.5, far: 100_000 }).add(
                new Transform({
                    position: [0, 0, 0, 1],
                    rotation: Transform.lookRotation([0, 0, 0], view),
                }),
            ),
        );
        if (hill)
            app.world.insert(
                new BoxGeometry({ size: [400, 800, 2000] })
                    .add(new StandardMaterial())
                    .add(new Transform({ position: [500, 0, 3850, 1] })),
            );
        await settleFrames(app, 90);
        const img = await renderHdr(app, 300);
        // A média 3 × 3 no centro (o raio da vista).
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++)
                sum += luminanceLinear(hdrAt(img, SIZE / 2 + dx, SIZE / 2 + dy));
        centers.push(sum / 9);
        dispose(app, canvas);
    }
    const msCache = new Map<string, Vec3>();
    const ms = (r: number, muS: number): Vec3 => {
        const key = `${Math.round(r * 4)}:${Math.round(muS * 100)}`;
        let v = msCache.get(key);
        if (v === undefined) {
            v = multipleScattering(
                atmosphere,
                Math.round(r * 4) / 4,
                Math.round(muS * 100) / 100,
                16,
                12,
            );
            msCache.set(key, v);
        }
        return v;
    };
    const R = atmosphere.bottomRadius;
    const box = {
        // A câmera em y = 0 está a 0,2 km (a altitude do `Sky`): a colina de −400 a 400 m.
        min: [0.3, R + 0.2 - 0.4, 2.85] as Vec3,
        max: [0.7, R + 0.2 + 0.4, 4.85] as Vec3,
    };
    const blocked = (x: Vec3): number => {
        // O ponto (km, sistema do planeta com a câmera em (0, R + 0,2, 0)) vê o sol? A corda do raio na caixa.
        let t0 = 0;
        let t1 = Infinity;
        for (let c = 0; c < 3; c++) {
            if (Math.abs(toward[c]!) < 1e-12) {
                if (x[c]! < box.min[c]! || x[c]! > box.max[c]!) return 1;
                continue;
            }
            const a = (box.min[c]! - x[c]!) / toward[c]!;
            const e = (box.max[c]! - x[c]!) / toward[c]!;
            t0 = Math.max(t0, Math.min(a, e));
            t1 = Math.min(t1, Math.max(a, e));
        }
        return t1 > t0 ? 0 : 1;
    };
    const free = aerialPerspective(atmosphere, 0.2, view, toward, 8, 4800, ms).scattered;
    const shaded = aerialPerspective(atmosphere, 0.2, view, toward, 8, 4800, ms, blocked).scattered;
    const refDeficit = (luminanceLinear(free) - luminanceLinear(shaded)) * SUN_LUX;
    const gpuDeficit = centers[0]! - centers[1]!;
    const error = Math.abs(gpuDeficit - refDeficit) / refDeficit;
    log(
        `beams: fundo no centro sem/com a colina ${centers[0]!.toFixed(3)}/${centers[1]!.toFixed(3)} nits — a luz que o ar na sombra deixa de espalhar ${gpuDeficit.toFixed(3)} nits (referência ${refDeficit.toFixed(3)}, ${(error * 100).toFixed(1)} %; ${((100 * gpuDeficit) / centers[0]!).toFixed(1)} % do fundo)`,
    );
    check(gpuDeficit > 0, `beams: a colina não sombreia o ar (${gpuDeficit.toFixed(3)} nits)`);
    check(error <= 0.05, `beams: a sombra no ar a ${(error * 100).toFixed(1)} % da referência`);
}

const CASES: Record<string, () => Promise<void>> = {
    reference: caseReference,
    sunset: caseSunset,
    update: caseUpdate,
    'sun-once': caseSunOnce,
    'no-sky': caseNoSky,
    moon: caseMoon,
    'two-lights': caseTwoLights,
    'aerial-table': caseAerialTable,
    'aerial-geometry': caseAerialGeometry,
    colors: caseColors,
    crepuscular: caseCrepuscular,
    beams: caseBeams,
};

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && only !== name) continue;
        await run();
    }
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('SKY SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
