// Medida descartável (não vai para commit): custo da água pelo grafo por Flow, em 320×180, poucos quadros.
import { Application, createScene, type GpuFrameTimedPayload } from 'clayflow/web';
import { capture, nextGpuFrame } from './support/extensionScenes';
import { writeFixture } from './support/fixtures';
import { toPng } from './support/images';
import { waterScene, type WaterLook } from './support/waterScene';

function log(msg: string): void {
    console.log(`[zzWaterCost] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}


const PROFILE = new URLSearchParams(location.search).get('p') === 'passes' ? ('passes' as const) : ('frame' as const);

async function measure(name: string, material: WaterLook | 'none', W: number, H: number, away = false): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    document.body.appendChild(canvas);
    const app = await Application.create({
        antialias: 'msaa',
        canvas,
        scene: createScene(),
        autoResize: false,
        profiling: PROFILE,
    });
    if (new URLSearchParams(location.search).get('red') === '1') app.defaults.ambient.data.groundColor = [1, 0, 0, 1];
    waterScene(app, { width: W, height: H, box: true, material, algorithm: (new URLSearchParams(location.search).get('alg') ?? 'SPH') as 'SPH' | 'PBF', spacing: Number(new URLSearchParams(location.search).get('s') ?? 0.025), ...(away ? { eye: [0, 1.25, 1.55] as const, target: [0, 3, 4] as const } : {}) });
    await app.whenReady({ timeoutMs: 30_000 });
    const timings: GpuFrameTimedPayload[] = [];
    const off = app.events.on('gpuFrameTimed', (e) => timings.push(e));
    const t0 = performance.now();
    for (let i = 0; i < 40; i++) {
        app.step(1 / 60);
        await nextGpuFrame(app);
    }
    const wall = (performance.now() - t0) / 40;
    off();
    if (new URLSearchParams(location.search).get('shot') === '1') {
        app.step(1 / 60);
        const img = capture(canvas);
        await writeFixture(`zzWaterCost-${W}-${material === "none" ? "seco" : "agua"}.png`, await toPng(img));
        const bin = (v: number): number => (v < 12 ? 0 : v > 120 ? 1 : -1);
        let n = 0;
        const c = [0, 0, 0];
        for (let i = 0; i < img.data.length; i += 4) {
            const b = [bin(img.data[i]!), bin(img.data[i + 1]!), bin(img.data[i + 2]!)];
            if (b.includes(-1)) continue;
            n++;
            for (let k = 0; k < 3; k++) c[k]! += b[k]!;
        }
        const pc = (k: number): string => ((100 * c[k]!) / Math.max(1, n)).toFixed(1);
        log(`  pixels traçados ${n}; passos > 256: ${pc(0)} %; passos > 1024: ${pc(1)} %; acertos de volume > 16: ${pc(2)} %`);
    }
    app.dispose();
    canvas.remove();
    const last = timings.slice(-30);
    const mean = (f: (t: GpuFrameTimedPayload) => number): number =>
        last.reduce((a, t) => a + f(t), 0) / Math.max(1, last.length);
    const flows = new Set(last.flatMap((t) => Object.keys(t.flowsMs)));
    const parts = [...flows]
        .map((k) => [k, mean((t) => t.flowsMs[k] ?? 0)] as const)
        .filter(([, v]) => v >= 0.05)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k} ${v.toFixed(2)}`);
    if (PROFILE === 'passes') {
        const pk = new Set(last.flatMap((t) => Object.keys(t.passesMs)));
        const pp = [...pk]
            .map((k) => [k, mean((t) => t.passesMs[k] ?? 0)] as const)
            .filter(([, v]) => v >= 0.2)
            .sort((a, b) => b[1] - a[1])
            .map(([k, v]) => `${k} ${v.toFixed(2)}`);
        log(`  passes: ${pp.join(' ; ')}`);
    }
    log(`${name} ${W}×${H}: total ${mean((t) => t.totalMs).toFixed(2)} ms (${last.length}/${timings.length}), relógio ${wall.toFixed(1)} ms/quadro | ${parts.join(', ')}`);
}

async function main(): Promise<void> {
    const w = Number(new URLSearchParams(location.search).get('w') ?? 640);
    const none = new URLSearchParams(location.search).get('none') === '1';
    await measure('água', none ? 'none' : {}, w, Math.round((w * 9) / 16));
    log('ZZWATERCOST SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
