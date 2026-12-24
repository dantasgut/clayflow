// Spec 050 — Smoke do mar por espectro (US3). Montado pelo caminho de autoria (`Ocean`).
//   - espectro (SC-005): um mar de vento de 10 m/s com 100 km de pista — a altura significativa (4 × o desvio padrão
//     da superfície, somadas as cascatas) contra a do espectro declarado; o comprimento de onda de pico e a direção
//     média da energia, pela transformada da superfície lida de volta.
//   - dispersao (SC-005): a velocidade de fase — a fase de cada onda forte anda ω(k) Δt entre dois instantes —, em água
//     funda e em água rasa, contra a relação de dispersão.
//   - repetivel (FR-018): o mesmo tempo e os mesmos parâmetros dão a mesma superfície, bit a bit; outra semente, outra.
import {
    Application,
    Camera,
    createScene,
    Ocean,
    OCEAN_SIZE,
    Transform,
    type OceanOptions,
} from 'clayflow/web';
import { inverseFft2 } from '../elements/water/reference/fft';
import {
    dispersion,
    peakFrequency,
    significantHeight,
    waveNumber,
    type SeaState,
} from '../elements/water/reference/spectrum';
import { nextGpuFrame, readBuffer } from './support/extensionScenes';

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
    const { app, ocean } = await scene({ ...sea, direction, lengths, seed: 11 });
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

const CASES: Record<string, () => Promise<void>> = {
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
