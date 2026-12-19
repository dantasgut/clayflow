// Medida descartável (não vai para commit): o hash das cáusticas na cena da barragem.
import { Application, Caustics, createScene, SurfacePhysics, type StagingBufferSpec } from 'clayflow/web';
import { waterScene } from './support/waterScene';

function log(msg: string): void {
    console.log(`[zzHash] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function main(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 270;
    document.body.appendChild(canvas);
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false, captureErrors: true });
    app.events.on('engineError', (e) => log(`ERRO ${e.stage}: ${e.message.slice(0, 300)}`));
    waterScene(app, { width: 480, height: 270, box: true, eye: [1.3, 1.25, 1.9], surfaces: { floor: SurfacePhysics.CONCRETE } });
    await app.whenReady({ timeoutMs: 30_000 });
    for (let i = 0; i < 150; i++) {
        app.step(1 / 60);
        if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    }
    const caustics = app.world.findResource(Caustics.schema, Caustics)!;
    const spec = app.resources.bufferOf(caustics, 'hash')!;
    const staging = app.core.create<StagingBufferSpec>({ kind: 'buffer', subkind: 'staging', discriminator: 'zz_hash', byteSize: spec.byteSize });
    app.core.record('zz-hash', (frame) => frame.copy(spec, staging, spec.byteSize));
    app.core.submit();
    const words = new Uint32Array(await app.core.readback(staging));
    const floats = new Float32Array(words.buffer);
    log(`header: power ${floats[0]!.toExponential(3)} occupied ${words[1]} ratio ${floats[5]!.toFixed(4)} slots ${(words.length - 8) / 10}`);
    const levels: { e: number[]; n: number[] }[] = [0, 1, 2, 3].map(() => ({ e: [], n: [] }));
    for (let w = 8; w + 10 <= words.length; w += 10) {
        const key = words[w]!;
        if (key === 0) continue;
        const level = (key - 1) >>> 30;
        const y = (((key - 1) >> 10) & 1023) - 512;
        if (y !== 0) continue;
        levels[level]!.e.push((floats[w + 4]! + floats[w + 5]! + floats[w + 6]!) / 3);
        levels[level]!.n.push(floats[w + 8]! * 39);
    }
    const pct = (a: number[], q: number): number => {
        const s = [...a].sort((x, y) => x - y);
        return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
    };
    levels.forEach((l, k) => {
        log(
            `level ${k}: cells ${l.e.length} E p10/50/90/99 ${[0.1, 0.5, 0.9, 0.99].map((q) => pct(l.e, q).toFixed(3)).join('/')} ` +
                `photons(eff) p10/50/90 ${[0.1, 0.5, 0.9].map((q) => pct(l.n, q).toFixed(1)).join('/')}`,
        );
    });
    app.core.destroy(staging);
    app.dispose();
    log('ZZHASH SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
