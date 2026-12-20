// Medida descartável (não vai para commit): a cena da barragem com as cáusticas ligadas e desligadas.
import { Application, Caustics, createScene, SurfacePhysics } from 'clayflow/web';
import { writeFixture } from './support/fixtures';
import { waterScene } from './support/waterScene';

function log(msg: string): void {
    console.log(`[zzLook] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function shot(name: string, on: boolean): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 270;
    document.body.appendChild(canvas);
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false, captureErrors: true });
    app.events.on('engineError', (e) => log(`ERRO ${e.stage}: ${e.message.slice(0, 300)}`));
    waterScene(app, { width: 480, height: 270, box: true, eye: [1.3, 1.25, 1.9], surfaces: { floor: SurfacePhysics.CONCRETE } });
    await app.whenReady({ timeoutMs: 30_000 });
    for (let i = 0; i < 150; i++) {
        if (i === 5) {
            const c = app.world.findResource(Caustics.schema, Caustics);
            if (c !== undefined) c.enabled = on;
            log(`caustics ${c === undefined ? 'ausente' : on ? 'ligado' : 'desligado'}`);
        }
        app.step(1 / 60);
        if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    }
    const off = new OffscreenCanvas(480, 270);
    off.getContext('2d')!.drawImage(canvas, 0, 0);
    await writeFixture(`zzLook-${name}.png`, new Uint8Array(await (await off.convertToBlob({ type: 'image/png' })).arrayBuffer()));
    app.dispose();
    canvas.remove();
}

async function main(): Promise<void> {
    await shot('on', true);
    await shot('off', false);
    log('ZZLOOK SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
