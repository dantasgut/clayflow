// Medida descartável (não vai para commit): as partículas no ar no fim da barragem (o spray do vídeo `agua`).
import { Application, createScene, PBFSchema, type StagingBufferSpec } from 'clayflow/web';
import { nextGpuFrame } from './support/extensionScenes';
import { writeFixture } from './support/fixtures';
import { toPng } from './support/images';
import { WATER_SPACING, waterScene } from './support/waterScene';

const W = 640;
const H = 360;

function log(msg: string): void {
    console.error(`[zzSpray] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function main(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    document.body.appendChild(canvas);
    log('início');
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false, captureErrors: true });
    app.events.on('engineError', (e) => log(`ERRO ${e.stage}: ${e.message.slice(0, 300)}`));
    log('criada');
    waterScene(app, { width: W, height: H, box: true, eye: [1.3, 1.25, 1.9] });
    log('montada');
    await app.whenReady({ timeoutMs: 300_000 });
    log('pronta');
    for (let i = 0; i < 300; i++) {
        app.step(1 / 60);
        await nextGpuFrame(app);
    }
    const ctx = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;
    app.step(1 / 60);
    ctx.drawImage(canvas, 0, 0);
    await writeFixture('zzSpray.png', await toPng(ctx.getImageData(0, 0, W, H)));
    const schema = PBFSchema;
    const spec = app.resources.poolBufferSpec(schema.name)!;
    const count = app.resources.poolCount(schema.name);
    const staging = app.core.create<StagingBufferSpec>({ kind: 'buffer', subkind: 'staging', discriminator: 'zz_spray', byteSize: spec.byteSize });
    app.core.record('zz-spray', (frame) => frame.copy(spec, staging, spec.byteSize));
    app.core.submit();
    const f = new Float32Array(await app.core.readback(staging));
    const stride = schema.stride / 4;
    const po = schema.offsetOf('pos') / 4;
    const vo = schema.offsetOf('vel') / 4;
    const pos: number[][] = [];
    const vel: number[][] = [];
    for (let e = 0; e < count; e++) {
        pos.push([f[e * stride + po]!, f[e * stride + po + 1]!, f[e * stride + po + 2]!]);
        vel.push([f[e * stride + vo]!, f[e * stride + vo + 1]!, f[e * stride + vo + 2]!]);
    }
    // Vizinhas a menos de 2 espaçamentos (grade de células para não ser O(n²)).
    const cell = 2 * WATER_SPACING;
    const grid = new Map<string, number[]>();
    const key = (p: number[]) => p.map((v) => Math.floor(v / cell)).join(',');
    pos.forEach((p, i) => {
        const k = key(p);
        (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
    });
    const neighbors = (i: number): number => {
        const c = pos[i]!.map((v) => Math.floor(v / cell));
        let n = 0;
        for (let dx = -1; dx <= 1; dx++)
            for (let dy = -1; dy <= 1; dy++)
                for (let dz = -1; dz <= 1; dz++)
                    for (const j of grid.get(`${c[0]! + dx},${c[1]! + dy},${c[2]! + dz}`) ?? []) {
                        if (j === i) continue;
                        const d = Math.hypot(...pos[j]!.map((v, k) => v - pos[i]![k]!));
                        if (d < cell) n++;
                    }
        return n;
    };
    const bands = [
        ['no ar (y > 0,05) e soltas (< 3 vizinhas)', (i: number) => pos[i]![1]! > 0.05 && neighbors(i) < 3],
        ['acima das paredes (y > 0,55)', (i: number) => pos[i]![1]! > 0.55],
    ] as const;
    for (const [name, test] of bands) {
        const ids = pos.map((_, i) => i).filter(test);
        const speeds = ids.map((i) => Math.hypot(...vel[i]!)).sort((a, b) => a - b);
        const vy = ids.map((i) => vel[i]![1]!).sort((a, b) => a - b);
        const q = (s: number[], p: number) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))] ?? 0;
        log(`${name}: ${ids.length} de ${count}; |v| mediana ${q(speeds, 0.5).toFixed(3)} m/s (p90 ${q(speeds, 0.9).toFixed(3)}); vy mediana ${q(vy, 0.5).toFixed(3)}; altura mediana ${q(ids.map((i) => pos[i]![1]!).sort((a, b) => a - b), 0.5).toFixed(3)} m`);
        const sample = ids.slice(0, 8).map((i) => `(${pos[i]!.map((v) => v.toFixed(2)).join(', ')} | v ${vel[i]!.map((v) => v.toFixed(2)).join(', ')})`);
        log(`  amostra: ${sample.join(' ')}`);
    }
    app.dispose();
    canvas.remove();
    log('ZZSPRAY SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
