// Medida descartável (não vai para commit): água presa nas paredes por configuração da física (spec 034).
import { Application, createScene, SPHSchema } from 'clayflow/web';
import type { ParticlePhysicsOptions, StagingBufferSpec } from 'clayflow/web';
import { nextGpuFrame } from './support/extensionScenes';
import { waterScene } from './support/waterScene';

function log(msg: string): void {
    console.log(`[zzStuck] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function positions(app: Application): Promise<{ pos: Float32Array; vel: Float32Array; count: number }> {
    const schema = SPHSchema;
    const spec = app.resources.poolBufferSpec(schema.name)!;
    const count = app.resources.poolCount(schema.name);
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: 'zz_stuck',
        byteSize: spec.byteSize,
    });
    app.core.record('zz-stuck-readback', (frame) => frame.copy(spec, staging, spec.byteSize));
    app.core.submit();
    const f = new Float32Array(await app.core.readback(staging));
    app.core.destroy(staging);
    const stride = schema.stride / 4;
    const po = schema.offsetOf('pos') / 4;
    const vo = schema.offsetOf('vel') / 4;
    const pos = new Float32Array(3 * count);
    const vel = new Float32Array(3 * count);
    for (let e = 0; e < count; e++)
        for (let k = 0; k < 3; k++) {
            pos[3 * e + k] = f[e * stride + po + k]!;
            vel[3 * e + k] = f[e * stride + vo + k]!;
        }
    return { pos, vel, count };
}

async function run(name: string, spacing: number, physics: ParticlePhysicsOptions): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 90;
    document.body.appendChild(canvas);
    const app = await Application.create({ antialias: 'msaa', canvas, scene: createScene(), autoResize: false });
    waterScene(app, {
        width: 160,
        height: 90,
        box: true,
        material: 'sprites',
        spacing,
        dam: [16, 32, 16],
        physics: { ...physics, particleSpacing: spacing },
    });
    await app.whenReady({ timeoutMs: 30_000 });
    const parts: string[] = [];
    for (let i = 1; i <= 300; i++) {
        app.step(1 / 60);
        await nextGpuFrame(app);
        if (i % 60 === 0) {
            const { pos, vel, count } = await positions(app);
            let high = 0;
            let speed = 0;
            for (let e = 0; e < count; e++) {
                if (pos[3 * e + 1]! > 0.25) {
                    high++;
                    speed += Math.hypot(vel[3 * e]!, vel[3 * e + 1]!, vel[3 * e + 2]!);
                }
            }
            if (i === 300) {
                const ex: string[] = [];
                for (let e = 0; e < count && ex.length < 12; e++)
                    if (pos[3 * e + 1]! > 0.25)
                        ex.push(`(${[0, 1, 2].map((k) => pos[3 * e + k]!.toFixed(3)).join(',')} v ${[0, 1, 2].map((k) => vel[3 * e + k]!.toFixed(3)).join(',')})`);
                log(`  exemplos: ${ex.join(' ')}`);
                let hx = 0, hz = 0, lo = 9, hi = 0;
                for (let e = 0; e < count; e++)
                    if (pos[3 * e + 1]! > 0.25) {
                        hx = Math.max(hx, Math.abs(pos[3 * e]!));
                        hz = Math.max(hz, Math.abs(pos[3 * e + 2]!));
                        lo = Math.min(lo, pos[3 * e + 1]!);
                        hi = Math.max(hi, pos[3 * e + 1]!);
                    }
                const ys: number[] = [];
                for (let e = 0; e < count; e++)
                    if (Math.abs(pos[3 * e]! - 0.79375) < 2e-4 && Math.abs(pos[3 * e + 2]! + 0.39375) < 2e-4)
                        ys.push(pos[3 * e + 1]!);
                ys.sort((a, b) => a - b);
                const gaps = ys.slice(1).map((y, k) => y - ys[k]!);
                log(`  no canto exato: ${ys.length}, y ${ys[0]?.toFixed(4)}–${ys.at(-1)?.toFixed(4)}, vão médio ${(gaps.reduce((a, b) => a + b, 0) / Math.max(1, gaps.length) * 1000).toFixed(2)} mm, maior ${(Math.max(0, ...gaps) * 1000).toFixed(2)} mm`);
                log(`  |x| máx ${hx.toFixed(3)}, |z| máx ${hz.toFixed(3)}, y ${lo.toFixed(3)}–${hi.toFixed(3)}`);
            }
            parts.push(`q${i}: ${high} acima de 25 cm (|v| ${(speed / Math.max(1, high)).toFixed(2)})`);
        }
    }
    app.dispose();
    canvas.remove();
    log(`${name} @ ${spacing * 100} cm: ${parts.join('; ')}`);
}

async function main(): Promise<void> {
    const W = { restDensity: 1000, viscosity: 0.001, surfaceTension: 0.072, contactAngle: 30 };
    const c = new URLSearchParams(location.search).get('c') ?? 'a';
    if (c === 'a') {
        await run('padrão', 0.0125, {});
        await run('WATER', 0.0125, W);
        await run('só viscosidade 0,001', 0.0125, { viscosity: 0.001 });
    } else if (c === 'e') {
        await run('só adesão 0,047', 0.0125, { adhesion: 0.047, viscosity: 0.001 });
    } else if (c === 'd') {
        await run('tensão θ90', 0.0125, { surfaceTension: 0.072, contactAngle: 90, viscosity: 0.001 });
    } else {
        await run('tensão θ30, visc. padrão', 0.0125, { surfaceTension: 0.072, contactAngle: 30 });
        await run('tensão θ90', 0.0125, { surfaceTension: 0.072, contactAngle: 90, viscosity: 0.001 });
        await run('WATER', 0.025, W);
    }
    log('ZZSTUCK SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
