// Medida descartável (não vai para commit): a tabela da película de água nos sólidos da cena do tanque.
import { Application, createScene } from 'clayflow/web';
import type { StagingBufferSpec } from 'clayflow/web';
import { FluidField, fieldFilmOffset } from '../elements/fields/FluidField';
import { FIELD_FILM_CELLS } from '../elements/fields/schemas';
import { nextGpuFrame } from './support/extensionScenes';
import { waterScene } from './support/waterScene';

function log(msg: string): void {
    console.log(`[zzFilm] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function main(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    document.body.appendChild(canvas);
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false, captureErrors: true });
    app.events.on('engineError', (e) => log(`ERRO ${e.stage}/${e.filter}: ${e.message.slice(0, 400)}`));
    waterScene(app, { width: 320, height: 180, box: true, eye: [1.3, 1.25, 1.9] });
    await app.whenReady({ timeoutMs: 30_000 });
    const field = app.world.findResource(FluidField.schema, FluidField)!;
    for (let i = 1; i <= 300; i++) {
        app.step(1 / 60);
        await nextGpuFrame(app);
        if (i % 60 !== 0) continue;
        const spec = app.resources.bufferOf(field, 'data')!;
        const offset = fieldFilmOffset(field.capacity) * 4;
        const bytes = FIELD_FILM_CELLS * 16;
        const staging = app.core.create<StagingBufferSpec>({
            kind: 'buffer',
            subkind: 'staging',
            discriminator: 'zz_film',
            byteSize: bytes,
        });
        app.core.record('zz-film', (frame) => frame.copy(spec, staging, bytes, offset, 0));
        app.core.submit();
        const u = new Uint32Array(await app.core.readback(staging));
        app.core.destroy(staging);
        let cells = 0;
        let wet = 0;
        let submerged = 0;
        let up = 0;
        let side = 0;
        let maxH = 0;
        for (let s = 0; s < FIELD_FILM_CELLS; s++) {
            if (u[4 * s] === 0) continue;
            cells++;
            const h = u[4 * s + 1]! * 1e-8;
            maxH = Math.max(maxH, h);
            if (u[4 * s + 3] !== 0) submerged++;
            else if (h > 0) wet++;
            const ny = ((u[4 * s + 2]! >> 8) & 255) << 24 >> 24;
            if (ny > 100) up++;
            else side++;
        }
        log(`${i / 60}s: células ${cells} (molhadas à vista ${wet}, submersas ${submerged}; para cima ${up}, de lado ${side}), espessura máx ${(maxH * 1000).toFixed(3)} mm`);
    }
    app.dispose();
    log('ZZFILM SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
