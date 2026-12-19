// Medida descartável (não vai para commit): tremor da água parada entre quadros, com a simulação andando e pausada.
import { Application, createScene } from 'clayflow/web';
import { capture, nextGpuFrame } from './support/extensionScenes';
import { waterScene } from './support/waterScene';

function log(msg: string): void {
    console.log(`[zzShimmer] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

/** Diferença média (0–255) entre duas imagens na região da água. */
function diff(a: ImageData, b: ImageData): number {
    let sum = 0;
    let n = 0;
    for (let y = 150; y < 270; y++)
        for (let x = 180; x < 480; x++) {
            const i = 4 * (y * a.width + x);
            for (let k = 0; k < 3; k++) sum += Math.abs(a.data[i + k]! - b.data[i + k]!);
            n += 3;
        }
    return sum / n;
}

async function main(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    document.body.appendChild(canvas);
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false });
    const ripple = new URLSearchParams(location.search).get('ripple') !== '0';
    waterScene(app, { width: 640, height: 360, box: true, eye: [1.3, 1.25, 1.9], algorithm: 'PBF', layer: 10, ...(ripple ? {} : { material: { ripple: false } }) });
    await app.whenReady({ timeoutMs: 30_000 });
    for (let i = 0; i < 90; i++) {
        app.step(1 / 60);
        await nextGpuFrame(app);
    }
    for (const [name, dt] of [
        ['andando', 1 / 60],
        ['pausada', 0],
    ] as const) {
        const frames: ImageData[] = [];
        for (let i = 0; i < 24; i++) {
            app.step(dt);
            frames.push(capture(canvas));
            await nextGpuFrame(app);
        }
        const d1: number[] = [];
        for (let i = 4; i + 1 < frames.length; i++) d1.push(diff(frames[i]!, frames[i + 1]!));
        const d10 = diff(frames[4]!, frames[20]!);
        log(`${name}: quadros vizinhos ${(d1.reduce((a, b) => a + b, 0) / d1.length).toFixed(2)}, a 16 quadros ${d10.toFixed(2)}`);
    }
    app.dispose();
    log('ZZSHIMMER SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
