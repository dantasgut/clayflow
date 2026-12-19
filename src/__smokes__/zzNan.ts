// Descartável (fora do commit): onde nascem valores não finitos na barragem do tanque (a cor da cena e a radiância da
// refração), quadro a quadro perto dos blocos pretos.
import { Application, createScene } from 'clayflow/web';
import { waterScene } from './support/waterScene';
import { readHdrTexture } from './support/imageMeasures';

function log(msg: string): void {
    console.log(`[zzNan] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function main(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    document.body.appendChild(canvas);
    const aa = (new URLSearchParams(location.search).get('aa') ?? 'temporal') as 'temporal' | 'msaa';
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false, antialias: aa });
    waterScene(app, { width: 640, height: 360, box: true });
    await app.whenReady({ timeoutMs: 120_000 });
    const refraction = app.defaults.renderer.refractionResource;
    let worst = 0;
    for (let f = 0; f < 1200; f++) {
        app.step(1 / 60);
        if (f % 20 === 19) await new Promise((r) => setTimeout(r, 0));
        if (f % 30 !== 29) continue;
        const counts: string[] = [];
        for (const [name, tex] of [
            ['cor', app.resources.textureOf(app.defaults.targets, 'color')],
            ['radiância', app.resources.textureOf(refraction, 'radiance')],
        ] as const) {
            if (tex === undefined) continue;
            const img = await readHdrTexture(app, tex);
            let bad = 0;
            let negative = 0;
            for (let k = 0; k < img.data.length; k++) {
                const v = img.data[k]!;
                if (!Number.isFinite(v)) bad++;
                else if (v < 0) negative++;
            }
            worst = Math.max(worst, bad);
            counts.push(`${name}: ${bad} não finitos, ${negative} negativos`);
        }
        log(`quadro ${f + 1}: ${counts.join('; ')}`);
    }
    log(`pior: ${worst}`);
    log('ZZNAN SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
