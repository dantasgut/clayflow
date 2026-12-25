// Spec 050 — Smoke do mar por espectro (US3). Montado pelo caminho de autoria (`Ocean`).
//   - espectro (SC-005): um mar de vento de 10 m/s com 100 km de pista — a altura significativa (4 × o desvio padrão
//     da superfície, somadas as cascatas) contra a do espectro declarado; o comprimento de onda de pico e a direção
//     média da energia, pela transformada da superfície lida de volta.
//   - dispersao (SC-005): a velocidade de fase — a fase de cada onda forte anda ω(k) Δt entre dois instantes —, em água
//     funda e em água rasa, contra a relação de dispersão.
//   - superficie (US3): a peça `ocean(...)` com o material `seaWater()` — a malha em anéis do mar com a altura das ondas
//     em cada vértice (contra as ondas lidas de volta), a imagem com céu e água, e o tempo do quadro.
//   - repeticao (SC-006): visto de 2 km de altura, o mar não mostra padrão repetido (a autocorrelação da imagem).
//   - custo (SC-013): a costa — o relevo, o mar e o céu, com a câmera andando — dentro do quadro de 60 Hz.
//   - repetivel (FR-018): o mesmo tempo e os mesmos parâmetros dão a mesma superfície, bit a bit; outra semente, outra.
import {
    Application,
    BoxGeometry,
    Camera,
    createScene,
    DirectionalLight,
    GraphGeometry,
    Ocean,
    ocean,
    OCEAN_SIZE,
    oceanSurfaceShape,
    RayScene,
    seaWater,
    Sky,
    StandardMaterial,
    terrain,
    terrainMaterial,
    Transform,
    type GpuFrameTimedPayload,
    type OceanOptions,
    type OceanSurfaceOptions,
} from 'clayflow/web';
import { inverseFft2 } from '../elements/water/reference/fft';
import {
    dispersion,
    peakFrequency,
    significantHeight,
    waveNumber,
    type SeaState,
} from '../elements/water/reference/spectrum';
import { capture, nextGpuFrame, readBuffer } from './support/extensionScenes';
import { writeFixture } from './support/fixtures';
import { luminanceLinear, toPng } from './support/images';

function log(msg: string): void {
    console.log(`[ocean] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const engineErrors: string[] = [];
function check(ok: boolean, message: string): void {
    if (ok) log(`  ok: ${message}`);
    else failures.push(message);
}

const N = OCEAN_SIZE;

/** Os avisos `waterUnavailable` recebidos pela última cena sem estrutura de raios. */
let unavailable = 0;

async function scene(options: OceanOptions): Promise<{ app: Application; ocean: Ocean }> {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    // O mar sem estrutura de raios na cena: o motor avisa (uma vez).
    app.events.on('waterUnavailable', () => {
        unavailable++;
    });
    app.world.insert(new Camera({ fov: 1, near: 0.1, far: 100 }).add(new Transform()));
    const ocean = new Ocean(options);
    app.world.insert(ocean);
    await app.whenReady({ timeoutMs: 120_000 });
    // Os programas do mar compilam em segundo plano: alguns quadros até as ondas existirem.
    for (let k = 0; k < 40; k++) {
        app.step(1 / 60);
        if (k % 5 === 4) await nextGpuFrame(app);
    }
    return { app, ocean };
}

/** As ondas lidas de volta: por cascata, as alturas (N × N) e os deslocamentos. */
async function wavesOf(app: Application, ocean: Ocean): Promise<Float32Array> {
    const out = await readBuffer(app, app.resources.bufferOf(ocean, 'waves')!, 'ocean_waves');
    return new Float32Array(out.buffer, out.byteOffset, 2 * 4 * ocean.cascades * N * N).slice();
}

/** A altura da amostra `n` da cascata `c`. */
const heightAt = (waves: Float32Array, c: number, n: number): number =>
    waves[8 * (c * N * N + n) + 1]!;

/** A transformada da altura da cascata `c`: os coeficientes complexos (re, im) por (kz, kx), normalizados. */
function transformOf(waves: Float32Array, c: number): Float64Array {
    const field = new Float64Array(2 * N * N);
    for (let n = 0; n < N * N; n++) field[2 * n] = heightAt(waves, c, n);
    // A direta de um campo real: a conjugada da inversa, dividida por N².
    const inverse = inverseFft2(field, N);
    for (let n = 0; n < N * N; n++) {
        inverse[2 * n] = inverse[2 * n]! / (N * N);
        inverse[2 * n + 1] = -inverse[2 * n + 1]! / (N * N);
    }
    return inverse;
}

const signed = (i: number): number => (i < N / 2 ? i : i - N);

async function caseSpectrum(): Promise<void> {
    log('caso espectro');
    const sea: SeaState = { wind: 10, fetch: 100_000, depth: 2000 };
    const direction: [number, number] = [0.8, 0.6];
    const lengths = [2048, 256, 32, 4];
    unavailable = 0;
    const { app, ocean } = await scene({ ...sea, direction, lengths, seed: 11 });
    check(
        unavailable === 1,
        `espectro: o mar sem estrutura de raios avisa uma vez (${unavailable})`,
    );
    const waves = await wavesOf(app, ocean);
    // A variância da superfície: a soma das variâncias das cascatas (as faixas de onda não se sobrepõem).
    let variance = 0;
    const parts: string[] = [];
    for (let c = 0; c < lengths.length; c++) {
        let [sum, squares] = [0, 0];
        for (let n = 0; n < N * N; n++) {
            const h = heightAt(waves, c, n);
            sum += h;
            squares += h * h;
        }
        const v = squares / (N * N) - (sum / (N * N)) ** 2;
        variance += v;
        parts.push(v.toExponential(2));
    }
    const hs = 4 * Math.sqrt(variance);
    const want = significantHeight(sea);
    log(
        `  variância por cascata (m²): ${parts.join(', ')}; altura significativa ${hs.toFixed(3)} m (espectro: ${want.toFixed(3)} m)`,
    );
    check(
        Math.abs(hs - want) / want < 0.05,
        `espectro: a altura significativa a menos de 5 % (${((100 * (hs - want)) / want).toFixed(1)} %)`,
    );
    // O pico e a direção, pela energia da cascata maior em anéis de número de onda.
    const spectrum = transformOf(waves, 0);
    const dk = (2 * Math.PI) / lengths[0]!;
    const rings = new Float64Array(N);
    let [ex, ez, total] = [0, 0, 0];
    for (let z = 0; z < N; z++)
        for (let x = 0; x < N; x++) {
            const [kx, kz] = [signed(x) * dk, signed(z) * dk];
            const k = Math.hypot(kx, kz);
            const e = spectrum[2 * (z * N + x)]! ** 2 + spectrum[2 * (z * N + x) + 1]! ** 2;
            const ring = Math.round(k / dk);
            if (ring > 0 && ring < N / 2) rings[ring] = rings[ring]! + e;
            // A superfície real tem a energia em k e em −k: a direção fica pelo semiplano a favor do vento.
            if (kx * direction[0] + kz * direction[1] > 0) {
                ex += (e * kx) / k;
                ez += (e * kz) / k;
                total += e;
            }
        }
    let peak = 1;
    for (let r = 2; r < N / 2; r++) if (rings[r]! > rings[peak]!) peak = r;
    // O centro do pico: a média dos anéis vizinhos pela energia.
    let [weight, mean] = [0, 0];
    for (let r = Math.max(1, peak - 2); r <= peak + 2; r++) {
        weight += rings[r]!;
        mean += rings[r]! * r * dk;
    }
    const kPeak = mean / weight;
    const kWant = waveNumber(peakFrequency(sea), sea.depth);
    const tPeak = (2 * Math.PI) / dispersion(kPeak, sea.depth);
    const tWant = (2 * Math.PI) / peakFrequency(sea);
    const angle = Math.atan2(ez / total, ex / total);
    const windAngle = Math.atan2(direction[1], direction[0]);
    log(
        `  pico em k = ${kPeak.toFixed(4)} rad/m (espectro ${kWant.toFixed(4)}); período de pico ${tPeak.toFixed(2)} s (${tWant.toFixed(2)}); direção média ${((angle * 180) / Math.PI).toFixed(1)}° (vento ${((windAngle * 180) / Math.PI).toFixed(1)}°)`,
    );
    check(
        Math.abs(tPeak - tWant) / tWant < 0.05,
        `espectro: o período de pico a menos de 5 % (${((100 * (tPeak - tWant)) / tWant).toFixed(1)} %)`,
    );
    check(
        Math.abs(angle - windAngle) < (5 * Math.PI) / 180,
        `espectro: a direção média a menos de 5° (${(((angle - windAngle) * 180) / Math.PI).toFixed(1)}°)`,
    );
    app.dispose();
}

async function caseDispersion(): Promise<void> {
    log('caso dispersao');
    for (const depth of [2000, 6]) {
        const lengths = [512, 64, 8, 1];
        const { app, ocean } = await scene({
            wind: 10,
            fetch: 100_000,
            depth,
            lengths,
            seed: 5,
            repeat: 2000,
        });
        const before = transformOf(await wavesOf(app, ocean), 0);
        const STEPS = 12;
        for (let k = 0; k < STEPS; k++) app.step(1 / 60);
        await nextGpuFrame(app);
        const after = transformOf(await wavesOf(app, ocean), 0);
        const dt = STEPS / 60;
        const dk = (2 * Math.PI) / lengths[0]!;
        // As ondas a favor do vento (kx > 0) com mais energia: a fase de cada uma anda ω Δt.
        const strong: { x: number; z: number; e: number }[] = [];
        for (let z = 0; z < N; z++)
            for (let x = 1; x < N / 4; x++) {
                if (Math.abs(signed(z)) > x / 2) continue;
                const e = before[2 * (z * N + x)]! ** 2 + before[2 * (z * N + x) + 1]! ** 2;
                strong.push({ x, z, e });
            }
        strong.sort((a, b) => b.e - a.e);
        let worst = 0;
        let mean = 0;
        const used = strong.slice(0, 40);
        for (const { x, z } of used) {
            const i = 2 * (z * N + x);
            const turn =
                Math.atan2(after[i + 1]!, after[i]!) - Math.atan2(before[i + 1]!, before[i]!);
            const k = Math.hypot(x, signed(z)) * dk;
            const want = dispersion(k, depth) * dt;
            // A diferença de fase, na volta mais perto da esperada.
            const measured = want + Math.atan2(Math.sin(turn - want), Math.cos(turn - want));
            const speed = measured / dt / k;
            const error = Math.abs(speed - dispersion(k, depth) / k) / (dispersion(k, depth) / k);
            worst = Math.max(worst, error);
            mean += error / used.length;
        }
        log(
            `  profundidade ${depth} m: velocidade de fase de ${used.length} ondas — erro médio ${(100 * mean).toFixed(2)} %, maior ${(100 * worst).toFixed(2)} %`,
        );
        check(
            mean < 0.02,
            `dispersao (${depth} m): a velocidade de fase a menos de 2 % em média (${(100 * mean).toFixed(2)} %)`,
        );
        app.dispose();
    }
}

async function caseRepeatable(): Promise<void> {
    log('caso repetivel');
    const read = async (seed: number): Promise<Uint32Array> => {
        const { app, ocean } = await scene({ wind: 12, seed });
        const waves = await wavesOf(app, ocean);
        app.dispose();
        return new Uint32Array(waves.buffer);
    };
    const differ = (a: Uint32Array, b: Uint32Array): number => {
        let n = 0;
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
        return n;
    };
    const [first, again, other] = [await read(3), await read(3), await read(4)];
    log(
        `  palavras diferentes: mesma semente e mesmo tempo ${differ(first, again)}; outra semente ${differ(first, other)} de ${first.length}`,
    );
    check(
        differ(first, again) === 0,
        'repetivel: o mesmo tempo e os mesmos parâmetros, a mesma superfície',
    );
    check(differ(first, other) > first.length / 4, 'repetivel: outra semente, outra superfície');
}

interface Sea {
    readonly app: Application;
    readonly sea: Ocean;
    readonly geometry: GraphGeometry;
    readonly eye: Transform;
}

/** A cena do mar pela peça pronta: o mar, o sol e a câmera em `eye` olhando para `look`. */
async function seaScene(
    options: OceanSurfaceOptions,
    eye: readonly [number, number, number],
    look: readonly [number, number, number],
    size: readonly [number, number] = [640, 360],
    profiling = false,
): Promise<Sea> {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = size;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        ...(profiling ? { profiling: 'passes' as const, profilingCapacity: 1024 } : {}),
    });
    app.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    const eyeOf = new Transform({
        position: [...eye, 1],
        rotation: Transform.lookRotation([...eye], [...look], [0, 1, 0]),
    });
    app.world.insert(new Camera({ fov: Math.PI / 3, near: 0.1, far: 60_000 }).add(eyeOf));
    const light = new DirectionalLight({ direction: [-0.5, -0.45, -0.3, 0], intensity: 3 });
    app.world.insert(light);
    // O céu: o que a água reflete.
    app.world.insert(new Sky({ sun: light }));
    app.world.insert(new RayScene());
    const sea = ocean(
        new URLSearchParams(location.search).get('v')?.includes('flat') === true
            ? { ...options, wind: 0.3 }
            : options,
    );
    // EXPERIMENTO (descartável): variantes para medir de onde vem o custo do quadro.
    const variant = new URLSearchParams(location.search).get('v');
    const renderer = app.defaults.renderer as unknown as {
        caustics: { enabled: boolean };
        lightPaths: { refraction: boolean; reflection: boolean };
        profile: string;
    };
    if (variant?.includes('nocaustics') === true) renderer.caustics.enabled = false;
    if (variant?.includes('norefr') === true) renderer.lightPaths.refraction = false;
    if (variant?.includes('low') === true) renderer.profile = 'low';
    if (variant?.includes('nocaustics') === true) renderer.caustics.enabled = false;
    if (variant?.includes('floor') === true)
        app.world.insert(
            new BoxGeometry({ size: [60_000, 1, 60_000] })
                .add(new StandardMaterial({ albedo: [0.5, 0.45, 0.35, 1] }))
                .add(new Transform({ position: [0, -30, 0, 1] })),
        );
    app.world.insert(
        sea
            .add(new StandardMaterial())
            .add(seaWater(variant?.includes('noscatter') === true ? { scatter: [0, 0, 0] } : {}))
            .add(new Transform()),
    );
    const geometry = app.world
        .resourcesOf(app.world.entityIdOfResource(sea)!)
        .find((r) => r instanceof GraphGeometry)!;
    await app.whenReady({ timeoutMs: 180_000 });
    for (let k = 0; k < 60; k++) {
        app.step(1 / 60);
        if (k % 5 === 4) await nextGpuFrame(app);
    }
    return { app, sea, geometry, eye: eyeOf };
}

/** O deslocamento do vértice (vx, vz) da rede de triângulos da mistura (como `ocean_blend_hash`). */
function blendHash(vx: number, vz: number, c: number, seed: number): number {
    let x =
        (Math.imul(vx >>> 0, 0x9e3779b1)
            + Math.imul(vz >>> 0, 0x85ebca6b)
            + Math.imul(c, 0xc2b2ae35)
            + seed)
        >>> 0;
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d) >>> 0;
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b) >>> 0;
    x ^= x >>> 16;
    return x >>> 0;
}

/** As alturas do nível `level` da pirâmide da cascata `c` (a média dos blocos de 2^level amostras; como `ocean_mip_main`). */
function pyramidLevel(waves: Float32Array, c: number, level: number): Float64Array {
    const side = N >> level;
    const block = 1 << level;
    const out = new Float64Array(side * side);
    for (let y = 0; y < side; y++)
        for (let x = 0; x < side; x++) {
            let sum = 0;
            for (let j = 0; j < block; j++)
                for (let i = 0; i < block; i++)
                    sum += heightAt(waves, c, (y * block + j) * N + x * block + i);
            out[y * side + x] = sum / (block * block);
        }
    return out;
}

/**
 * A altura das ondas lidas de volta no ponto (x, z), para uma amostra de largura `footprint` (como `ocean_sample`): a
 * soma das cascatas, cada uma no nível da pirâmide que a amostra representa e com a mistura das três grades
 * deslocadas do triângulo do ponto.
 */
function waveHeight(
    waves: Float32Array,
    lengths: readonly number[],
    x: number,
    z: number,
    footprint: number,
    seed: number,
    levels: Map<string, Float64Array>,
): number {
    let h = 0;
    lengths.forEach((length, c) => {
        const lod = Math.max(Math.log2(Math.max(footprint, 1e-9) / (length / N)) + 0.5, 0);
        if (lod >= Math.log2(N)) return;
        const levelOf = (level: number): Float64Array => {
            const key = `${c}:${level}`;
            let known = levels.get(key);
            if (known === undefined) levels.set(key, (known = pyramidLevel(waves, c, level)));
            return known;
        };
        const tileLevel = (px: number, pz: number, level: number): number => {
            const [block, side, data] = [1 << level, N >> level, levelOf(level)];
            const [gx, gz] = [
                ((px / length) * N - 0.5 * (block - 1)) / block,
                ((pz / length) * N - 0.5 * (block - 1)) / block,
            ];
            const [bx, bz] = [Math.floor(gx), Math.floor(gz)];
            const [fx, fz] = [gx - bx, gz - bz];
            const at = (ix: number, iz: number): number =>
                data[(((iz % side) + side) % side) * side + (((ix % side) + side) % side)]!;
            return (
                (at(bx, bz) * (1 - fx) + at(bx + 1, bz) * fx) * (1 - fz)
                + (at(bx, bz + 1) * (1 - fx) + at(bx + 1, bz + 1) * fx) * fz
            );
        };
        const tile = (px: number, pz: number): number => {
            const level = Math.floor(lod);
            const near = tileLevel(px, pz, level);
            const between = lod - level;
            return between <= 0 ? near : near + (tileLevel(px, pz, level + 1) - near) * between;
        };
        const [sx, sz] = [x / (0.4 * length), z / (0.4 * length)];
        const skew = (sx + sz) * 0.3660254037844386;
        const [cx, cz] = [Math.floor(sx + skew), Math.floor(sz + skew)];
        const [fx, fz] = [sx + skew - cx, sz + skew - cz];
        const second = fx > fz ? [1, 0] : [0, 1];
        const w = [1 - Math.max(fx, fz), Math.abs(fx - fz), Math.min(fx, fz)];
        const scale = 1 / Math.hypot(w[0]!, w[1]!, w[2]!);
        const corners = [
            [cx, cz],
            [cx + second[0]!, cz + second[1]!],
            [cx + 1, cz + 1],
        ];
        corners.forEach(([vx, vz], k) => {
            const hash = blendHash(vx!, vz!, c, seed);
            const unit = length / 65536;
            h += w[k]! * scale * tile(x + (hash & 0xffff) * unit, z + (hash >>> 16) * unit);
        });
    });
    return h;
}

async function caseSurface(): Promise<void> {
    log('caso superficie');
    const lengths = [4096, 419, 43, 4.4];
    const options: OceanSurfaceOptions = { wind: 9, fetch: 150_000, level: 2, seed: 2, lengths };
    const shape = oceanSurfaceShape(options);
    const s = await seaScene(options, [0, 5, 0], [40, 1, 22], [1280, 720], true);
    log(
        `  malha do mar: ${shape.levels} níveis de ${shape.cells}² células, ${shape.cell} m sob a vista, ${shape.vertices} vértices, ${shape.triangles} triângulos`,
    );
    // No mesmo quadro: as ondas e a malha.
    const waves = await wavesOf(s.app, s.sea);
    const series = s.app.resources.channelOf(s.geometry, 'vertices');
    const v = await readBuffer(
        s.app,
        series?.buffer(0) ?? s.app.resources.bufferOf(s.geometry, 'vertices')!,
        'ocean_vertices',
    );
    // O miolo do nível 0 (fora da transição): a altura do vértice é o nível mais a onda no ponto do plano dele (o uv).
    const n = shape.cells;
    const pyramid = new Map<string, Float64Array>();
    let [worst, tallest, widest] = [0, 0, 0];
    for (let gz = n / 4; gz <= (3 * n) / 4; gz += 3)
        for (let gx = n / 4; gx <= (3 * n) / 4; gx += 3) {
            const k = (gz * (n + 1) + gx) * 8;
            const [x, y, z, u, w] = [v[k]!, v[k + 1]!, v[k + 2]!, v[k + 6]!, v[k + 7]!];
            const want = 2 + waveHeight(waves, lengths, u, w, shape.cell, 2, pyramid);
            worst = Math.max(worst, Math.abs(y - want));
            tallest = Math.max(tallest, Math.abs(y - 2));
            widest = Math.max(widest, Math.hypot(x - u, z - w));
        }
    log(
        `  nível 0: maior diferença entre o vértice e a onda ${worst.toExponential(2)} m; a maior onda ${tallest.toFixed(2)} m, o maior deslocamento horizontal ${widest.toFixed(2)} m`,
    );
    check(worst < 2e-3, `superficie: a malha tem a altura das ondas (${worst.toExponential(2)} m)`);
    check(
        tallest > 0.2 && widest > 0.05,
        'superficie: o mar tem ondas, com deslocamento horizontal',
    );
    // A imagem: céu em cima, água embaixo, sem pixel inválido.
    const timings: GpuFrameTimedPayload[] = [];
    const off = s.app.events.on('gpuFrameTimed', (e) => timings.push(e));
    const t0 = performance.now();
    for (let k = 0; k < 60; k++) {
        s.app.step(1 / 60);
        await nextGpuFrame(s.app);
    }
    const wall = (performance.now() - t0) / 60;
    off();
    s.app.step(1 / 60);
    const image = capture(s.app.canvas);
    if (new URLSearchParams(location.search).get('shot') === '1')
        await writeFixture('zz-ocean-superficie.png', await toPng(image));
    let [waterLum, waterMin, waterMax, count] = [0, Infinity, -Infinity, 0];
    for (let y = Math.floor(image.height * 0.6); y < image.height; y++)
        for (let x = 0; x < image.width; x += 3) {
            const i = (y * image.width + x) * 4;
            const l = luminanceLinear([image.data[i]!, image.data[i + 1]!, image.data[i + 2]!]);
            waterLum += l;
            waterMin = Math.min(waterMin, l);
            waterMax = Math.max(waterMax, l);
            count++;
        }
    const last = timings.slice(-40);
    // EXPERIMENTO: os passes mais caros.
    const sums = new Map<string, number>();
    for (const t of last)
        for (const [k, ms] of Object.entries(t.passesMs))
            sums.set(k, (sums.get(k) ?? 0) + ms / last.length);
    log(
        `  passes: ${[...sums]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 9)
            .map(([k, ms]) => `${k} ${ms.toFixed(1)}`)
            .join('; ')}`,
    );
    const mean = (f: (t: GpuFrameTimedPayload) => number): number =>
        last.reduce((a, t) => a + f(t), 0) / Math.max(1, last.length);
    log(
        `  imagem 1280 × 720: luminância da água ${(waterLum / count).toFixed(1)} (de ${waterMin.toFixed(1)} a ${waterMax.toFixed(1)}); quadro: relógio ${wall.toFixed(1)} ms, vão da GPU ${mean((t) => t.spanMs).toFixed(2)} ms`,
    );
    check(waterMax - waterMin > 8, 'superficie: a água tem relevo na imagem (não é uma cor só)');
    s.app.dispose();
}

/** A cena da costa: o relevo, o mar no nível `level` e o céu físico com o sol. */
async function coastScene(
    eye: readonly [number, number, number],
    look: readonly [number, number, number],
    level: number,
): Promise<{ app: Application; eye: Transform }> {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [1280, 720];
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        profiling: 'passes',
        profilingCapacity: 1024,
    });
    app.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    const eyeOf = new Transform({
        position: [...eye, 1],
        rotation: Transform.lookRotation([...eye], [...look], [0, 1, 0]),
    });
    app.world.insert(new Camera({ fov: Math.PI / 3, near: 0.1, far: 60_000 }).add(eyeOf));
    const back = new URLSearchParams(location.search).get('sun') === 'back';
    const sun = new DirectionalLight({
        direction: back ? [0.5, -0.45, 0.3, 0] : [-0.5, -0.45, -0.3, 0],
        intensity: 3,
    });
    app.world.insert(sun);
    app.world.insert(new Sky({ sun }));
    const zv = new URLSearchParams(location.search).get('v') ?? '';
    const zr = app.defaults.renderer as unknown as {
        caustics: { enabled: boolean };
        lightPaths: { refraction: boolean };
        profile: string;
    };
    if (zv.includes('nocaustics')) zr.caustics.enabled = false;
    if (zv.includes('norefr')) zr.lightPaths.refraction = false;
    if (zv.includes('noreflect'))
        (zr.lightPaths as unknown as { reflection: boolean }).reflection = false;
    if (zv.includes('low')) zr.profile = 'low';
    if (zv.includes('medium')) zr.profile = 'medium';
    app.world.insert(new RayScene());
    app.world.insert(
        terrain({ seed: 7 })
            .add(new StandardMaterial())
            .add(terrainMaterial())
            .add(new Transform()),
    );
    app.world.insert(
        ocean({ wind: 9, fetch: 150_000, level, seed: 2 })
            .add(new StandardMaterial())
            // EXPERIMENTO (descartável): variantes para medir de onde vem o custo.
            .add(seaWater(zv.includes('noscatter') ? { scatter: [0, 0, 0] } : {}))
            .add(new Transform()),
    );
    await app.whenReady({ timeoutMs: 240_000 });
    for (let k = 0; k < 90; k++) {
        app.step(1 / 60);
        if (k % 5 === 4) await nextGpuFrame(app);
    }
    return { app, eye: eyeOf };
}

async function caseCost(): Promise<void> {
    log('caso custo');
    const query = new URLSearchParams(location.search);
    const level = Number(query.get('level') ?? '0');
    const height = Number(query.get('h') ?? '12');
    const s = await coastScene([0, level + height, 0], [60, level + height - 6, 35], level);
    const timings: GpuFrameTimedPayload[] = [];
    const off = s.app.events.on('gpuFrameTimed', (e) => timings.push(e));
    // A câmera anda ao longo da costa: nada fica parado de um quadro para o outro.
    for (let k = 0; k < 120; k++) {
        s.eye.data.position = [k * 0.05, level + height, k * 0.03, 1];
        s.app.step(1 / 60);
        await nextGpuFrame(s.app);
    }
    off();
    s.app.step(1 / 60);
    const image = capture(s.app.canvas);
    if (query.get('shot') === '1') await writeFixture('zz-ocean-custo.png', await toPng(image));
    // O grão: dois quadros seguidos com o tempo e a câmera parados (as mesmas ondas, a mesma vista) — o que muda de um
    // para o outro na água é sorteio, não onda.
    s.app.step(0);
    await nextGpuFrame(s.app);
    s.app.step(0);
    const first = capture(s.app.canvas);
    await nextGpuFrame(s.app);
    s.app.step(0);
    const second = capture(s.app.canvas);
    let [changed, differs, water] = [0, 0, 0];
    for (let y = Math.floor(first.height * 0.45); y < first.height; y++)
        for (let x = 0; x < first.width; x++) {
            const i = (y * first.width + x) * 4;
            const a = luminanceLinear([first.data[i]!, first.data[i + 1]!, first.data[i + 2]!]);
            const b = luminanceLinear([second.data[i]!, second.data[i + 1]!, second.data[i + 2]!]);
            const d = Math.abs(a - b) / Math.max(1, 0.5 * (a + b));
            changed += d;
            if (d > 0.1) differs++;
            water++;
        }
    log(
        `  grão da água entre dois quadros parados: diferença média ${((100 * changed) / water).toFixed(2)} %; ${((100 * differs) / water).toFixed(2)} % dos pixels mudam mais de 10 %`,
    );
    const last = timings.slice(-60);
    const mean = (f: (t: GpuFrameTimedPayload) => number): number =>
        last.reduce((a, t) => a + f(t), 0) / Math.max(1, last.length);
    const flows = [...new Set(last.flatMap((t) => Object.keys(t.flowsMs)))]
        .map((k) => [k, mean((t) => t.flowsMs[k] ?? 0)] as const)
        .filter(([, v]) => v >= 0.1)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k} ${v.toFixed(2)}`);
    const span = mean((t) => t.spanMs);
    log(
        `  costa a 1280 × 720, câmera andando: vão da GPU ${span.toFixed(2)} ms; por estágio: ${flows.join(', ')}`,
    );
    check(
        span < 1000 / 60,
        `custo: a costa dentro do quadro de 60 Hz (${span.toFixed(2)} ms; SC-013)`,
    );
    s.app.dispose();
}

async function caseRepetition(): Promise<void> {
    log('caso repeticao');
    const options: OceanSurfaceOptions = { wind: 10, fetch: 200_000, seed: 4 };
    // De 2 km de altura: a malha do mar sob a vista tem células de 8 m (o detalhe acompanha a altura) e 1 km de lado.
    // O que se confere é a superfície que ela desenha: a altura das ondas ao longo de cada linha da malha, comparada com
    // ela mesma deslocada — numa superfície que se repete (a cascata de 419 m das ondas médias, sem a mistura) a
    // comparação dá perto de 1 no deslocamento do lado da cascata.
    const s = await seaScene(options, [0, 2000, 0], [3500, 0, 2000], [512, 512]);
    s.app.step(1 / 60);
    if (new URLSearchParams(location.search).get('shot') === '1')
        await writeFixture('zz-ocean-repeticao.png', await toPng(capture(s.app.canvas)));
    const shape = oceanSurfaceShape(options);
    const n = shape.cells;
    const series = s.app.resources.channelOf(s.geometry, 'vertices');
    const v = await readBuffer(
        s.app,
        series?.buffer(0) ?? s.app.resources.bufferOf(s.geometry, 'vertices')!,
        'ocean_vertices',
    );
    // O miolo do nível 0 (fora da faixa de transição da borda, onde os vértices deslizam para os do nível seguinte).
    const [lo, hi] = [n / 8, (7 * n) / 8];
    const mid = ((n / 2) * (n + 1) + n / 2) * 8;
    const cell = Math.hypot(v[mid + 8 + 6]! - v[mid + 6]!, v[mid + 8 + 7]! - v[mid + 7]!);
    const at2 = (a: number, b: number): number => v[8 * (a * (n + 1) + b) + 1]!;
    let [mean, variance, total] = [0, 0, 0];
    for (let a = lo; a <= hi; a++)
        for (let b = lo; b <= hi; b++) {
            mean += at2(a, b);
            total++;
        }
    mean /= total;
    for (let a = lo; a <= hi; a++)
        for (let b = lo; b <= hi; b++) variance += (at2(a, b) - mean) ** 2 / total;
    let [peak, at] = [0, 0];
    const lags: string[] = [];
    for (let lag = 12; lag <= hi - lo - 16; lag++) {
        let [sum, count] = [0, 0];
        for (let a = lo; a <= hi; a++)
            for (let b = lo; b + lag <= hi; b++) {
                sum += (at2(a, b) - mean) * (at2(a, b + lag) - mean);
                count++;
            }
        const r = sum / count / Math.max(variance, 1e-12);
        if (Math.abs(r) > Math.abs(peak)) [peak, at] = [r, lag];
        if (Math.abs(lag * cell - 419) < 0.6 * cell)
            lags.push(`${(lag * cell).toFixed(0)} m: ${r.toFixed(3)}`);
    }
    log(
        `  de 2 km de altura: a malha sob a vista com células de ${cell.toFixed(1)} m; desvio padrão da altura ${Math.sqrt(variance).toFixed(2)} m; a maior autocorrelação ao longo das linhas ${peak.toFixed(3)} no deslocamento de ${(at * cell).toFixed(0)} m; no lado da cascata das ondas médias (${lags.join(', ')})`,
    );
    check(Math.abs(cell - 8) < 1e-3, 'repeticao: de 2 km de altura a célula da malha é de 8 m');
    check(Math.sqrt(variance) > 0.2, 'repeticao: a malha tem ondas');
    check(
        Math.abs(peak) < 0.3,
        `repeticao: nenhum padrão repetido (autocorrelação ${peak.toFixed(3)} < 0,3; SC-006)`,
    );
    s.app.dispose();
}

const CASES: Record<string, () => Promise<void>> = {
    superficie: caseSurface,
    repeticao: caseRepetition,
    custo: caseCost,
    espectro: caseSpectrum,
    dispersao: caseDispersion,
    repetivel: caseRepeatable,
};

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && only !== name) continue;
        await run();
    }
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('OCEAN SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
