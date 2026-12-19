// Medida descartável (não vai para commit): os buffers de storage do traçado das sondas da GI com a água.
import { Application, createScene, GlobalIllumination } from 'clayflow/web';
import { waterScene } from './support/waterScene';

function log(msg: string): void {
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function main(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 200;
    document.body.appendChild(canvas);
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false, captureErrors: true });
    app.events.on('engineError', (e) => log(`ERRO ${e.stage}: ${e.message.slice(0, 200)}`));
    waterScene(app, { width: 320, height: 200, layer: 4 });
    app.world.insert(new GlobalIllumination({ quality: 'low' }));
    for (let i = 0; i < 10; i++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 200));
    }
    app.dispose();
    log('ZZGI SMOKE PASSED');
}

main().catch((err: unknown) => log(`FAIL: ${err instanceof Error ? err.message : String(err)}`));
