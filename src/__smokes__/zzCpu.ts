// Descartável (fora do commit): quanto do quadro é CPU e quanto é GPU nas cenas pesadas (a água no tanque com
// refração e cáusticas, parada e com a barragem), a 1280 × 720, no modo temporal.
import { Application, createScene, type GpuFrameTimedPayload, type StagingBufferSpec } from 'clayflow/web';
import { waterScene } from './support/waterScene';

function log(msg: string): void {
    console.log(`[zzCpu] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const median = (v: number[]): number => {
    const s = [...v].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)] ?? 0;
};

async function measure(name: string, build: (app: Application) => void): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        antialias: 'temporal',
        profiling: 'passes',
    });
    build(app);
    await app.whenReady({ timeoutMs: 120_000 });
    const gpu: GpuFrameTimedPayload[] = [];
    app.events.on('gpuFrameTimed', (e) => gpu.push(e));
    const sync = app.core.create<StagingBufferSpec>({ kind: 'buffer', subkind: 'staging', discriminator: 'zzcpu', byteSize: 16 });
    const cpu: number[] = [];
    for (let i = 0; i < 240; i++) {
        const t0 = performance.now();
        app.step(1 / 60);
        const t1 = performance.now();
        if (i >= 60) cpu.push(t1 - t0);
        // Espera a GPU a cada quadro (fora da medida): a CPU não acumula quadros na frente.
        await app.core.readback(sync);
    }
    const steady = gpu.slice(-120);
    const phases = new Map<string, number[]>();
    for (const g of steady)
        for (const [k, v] of Object.entries(g.phasesMs)) phases.set(k, [...(phases.get(k) ?? []), v]);
    log(
        `${name}: CPU por step ${median(cpu).toFixed(2)} ms (p95 ${[...cpu].sort((a, b) => a - b)[Math.floor(cpu.length * 0.95)]!.toFixed(2)}); GPU por quadro ${median(steady.map((g) => g.spanMs)).toFixed(2)} ms; GPU por fase ${[...phases].map(([k, v]) => `${k} ${median(v).toFixed(2)}`).join(', ')}`,
    );
    app.dispose();
    canvas.remove();
}

async function main(): Promise<void> {
    await measure('água parada (camada)', (app) => {
        waterScene(app, { width: 1280, height: 720, layer: 12 });
    });
    await measure('barragem no tanque', (app) => {
        waterScene(app, { width: 1280, height: 720, box: true });
    });
    log('ZZCPU SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
