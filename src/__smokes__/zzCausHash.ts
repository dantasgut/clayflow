// Descartável (fora do commit): a ocupação de cada faixa do hash das cáusticas ao longo de 60 s da barragem no tanque.
import { Application, createScene } from 'clayflow/web';
import { waterScene } from './support/waterScene';
import { readCausticsHash } from './support/causticsHash';
import { CAUSTICS_SLOTS } from '../elements/lighting/caustics/schemas';

function log(msg: string): void {
    console.log(`[zzCausHash] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function main(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    document.body.appendChild(canvas);
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false });
    waterScene(app, { width: 640, height: 360, box: true });
    await app.whenReady({ timeoutMs: 120_000 });
    const per = Math.floor(CAUSTICS_SLOTS / 6);
    for (let s = 0; s <= 60; s += 10) {
        if (s > 0)
            for (let i = 0; i < 600; i++) {
                app.step(1 / 60);
                if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
            }
        const hash = await readCausticsHash(app, app.defaults.renderer.causticsResource);
        const counts = [0, 0, 0, 0, 0, 0];
        let negative = 0;
        for (const b of hash.buckets) {
            counts[b.level]!++;
            if (b.rgb[1] < -0.05) negative++;
        }
        const pos = [0, 0, 0, 0, 0, 0];
        const neg = [0, 0, 0, 0, 0, 0];
        for (const b of hash.buckets) {
            const f = b.rgb[1] * b.size * b.size;
            if (f > 0) pos[b.level]! += f;
            else neg[b.level]! += f;
        }
        const worst = [...hash.buckets].sort((x, y) => x.rgb[1] - y.rgb[1]).slice(0, 4);
        log(
            `t = ${s} s: fluxo + ${pos.map((v) => v.toFixed(3)).join('/')} − ${neg.map((v) => v.toFixed(3)).join('/')}; piores ${worst.map((b) => `L${b.level} (${b.center.map((v) => v.toFixed(2)).join(',')}) ${b.rgb[1].toFixed(2)}`).join(' | ')}`,
        );
        log(
            `t = ${s} s: ocupação por nível ${counts.map((c) => `${((100 * c) / per).toFixed(1)} %`).join(' ')}; células negativas ${negative}`,
        );
    }
    log('ZZCAUSHASH SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
