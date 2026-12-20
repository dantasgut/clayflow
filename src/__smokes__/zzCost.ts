// Medida descartável (não vai para commit): o caso de desempenho do fluidSurface com e sem cáusticas, por Flow.
import { Application, Caustics, createScene } from 'clayflow/web';
import { nextGpuFrame } from './support/extensionScenes';
import { waterScene } from './support/waterScene';

function log(msg: string): void {
    console.log(`[zzCost] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function measure(on: boolean): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    document.body.appendChild(canvas);
    const app = await Application.create({ antialias: 'msaa', canvas, scene: createScene(), autoResize: false, captureErrors: true, profiling: true });
    app.events.on('engineError', (e) => log(`ERRO ${e.stage}: ${e.message.slice(0, 300)}`));
    if (!on) app.world.insert(new Caustics({ enabled: false }));
    waterScene(app, { width: 1280, height: 720, box: true });
    await app.whenReady({ timeoutMs: 120_000 });
    const totals: number[] = [];
    const flows = new Map<string, number>();
    app.events.on('gpuFrameTimed', (e) => {
        totals.push(e.totalMs);
        if (totals.length > 70) for (const [k, v] of Object.entries(e.passesMs)) flows.set(k, (flows.get(k) ?? 0) + v);
    });
    for (let i = 0; i < 160; i++) {
        app.step(1 / 60);
        await nextGpuFrame(app);
    }
    app.dispose();
    canvas.remove();
    const w = totals.slice(70);
    const mean = w.reduce((a, b) => a + b, 0) / w.length;
    const top = [...flows].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${k} ${(v / w.length).toFixed(2)}`);
    log(`${on ? 'ligadas' : 'desligadas'}: ${mean.toFixed(2)} ms (${w.length} quadros); ${top.join(', ')}`);
}

async function main(): Promise<void> {
    await measure(true);
    await measure(false);
    log('ZZCOST SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
