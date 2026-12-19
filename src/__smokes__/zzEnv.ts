// Medida descartável (não vai para commit): o EnvironmentMap como fundo — metade de cima vermelha, de baixo azul.
import { Application, Camera, createScene, EnvironmentMap, Transform } from 'clayflow/web';
import { readHdrTexture } from './support/imageMeasures';

function log(msg: string): void {
    console.log(`[zzEnv] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function main(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    document.body.appendChild(canvas);
    const app = await Application.create({ antialias: 'msaa', canvas, scene: createScene(), autoResize: false, captureErrors: true });
    app.events.on('engineError', (e) => log(`ERRO ${e.stage}: ${e.message.slice(0, 300)}`));
    app.defaults.ambient.background = false;
    const eye: [number, number, number] = [0, 1, 0];
    app.world.insert(new Camera({ fov: Math.PI / 2, aspect: 1, near: 0.05, far: 100 }).add(new Transform({ position: [...eye, 1], rotation: Transform.lookRotation(eye, [0, 1, -5]) })));
    const w = 64;
    const h = 32;
    const pixels = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            pixels.set(y < h / 2 ? [2, 0, 0, 1] : [0, 0, 2, 1], i);
        }
    app.world.insert(new EnvironmentMap({ width: w, height: h, pixels }));
    await app.whenReady({ timeoutMs: 60_000 });
    for (let i = 0; i < 10; i++) app.step(1 / 60);
    const color = app.resources.textureOf(app.defaults.targets, 'color')!;
    const img = await readHdrTexture(app, color);
    const at = (x: number, y: number): string => {
        const i = (y * 64 + x) * 4;
        return [0, 1, 2].map((k) => img.data[i + k]!.toFixed(2)).join(',');
    };
    log(`topo ${at(32, 8)} | baixo ${at(32, 56)}`);
    log('ZZENV SMOKE PASSED');
}

main().catch((err: unknown) => log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`));
