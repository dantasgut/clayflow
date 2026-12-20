// Medida descartável (não vai para commit): energia cinética das partículas da cena do tanque ao longo do tempo.
import { Application, createScene, PBFSchema, SPHSchema, ParticlePhysics } from 'clayflow/web';
import type { StagingBufferSpec, StructSchema } from 'clayflow/web';
import { waterScene } from './support/waterScene';

function log(msg: string): void {
    console.log(`[zzEnergy] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function velocities(app: Application, schema: StructSchema): Promise<{ vel: Float32Array; count: number; pos: Float32Array }> {
    const spec = app.resources.poolBufferSpec(schema.name)!;
    const count = app.resources.poolCount(schema.name);
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: 'zz_energy',
        byteSize: spec.byteSize,
    });
    app.core.record('zz-energy-readback', (frame) => frame.copy(spec, staging, spec.byteSize));
    app.core.submit();
    const f = new Float32Array(await app.core.readback(staging));
    app.core.destroy(staging);
    const stride = schema.stride / 4;
    const vo = schema.offsetOf('vel') / 4;
    const po = schema.offsetOf('pos') / 4;
    const vel = new Float32Array(3 * count);
    const pos = new Float32Array(3 * count);
    for (let e = 0; e < count; e++)
        for (let k = 0; k < 3; k++) {
            vel[3 * e + k] = f[e * stride + vo + k]!;
            pos[3 * e + k] = f[e * stride + po + k]!;
        }
    return { vel, count, pos };
}

async function run(algorithm: 'SPH' | 'PBF'): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    document.body.appendChild(canvas);
    const app = await Application.create({
        antialias: 'msaa',
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => log(`ERRO ${e.stage}/${e.filter}: ${e.message.slice(0, 600)}`));
    const q = new URLSearchParams(location.search);
    const layer = q.get('layer');
    const xsph = q.get('xsph');
    waterScene(app, {
        width: 64, height: 36, box: true, material: 'sprites', algorithm,
        ...(layer !== null ? { layer: Number(layer) } : {}),
        ...(xsph !== null
            ? {
                  physics:
                      q.get('tension') === '0'
                          ? { restDensity: 1000, viscosity: 0.001, particleSpacing: 0.025, xsph: Number(xsph) }
                          : { ...ParticlePhysics.WATER, particleSpacing: 0.025, xsph: Number(xsph) },
              }
            : {}),
    });
    const phys = [...app.world.allRecords()].flatMap((r) => r.resources).find((r) => r instanceof ParticlePhysics) as ParticlePhysics | undefined;
    log(`xsph ${phys?.xsph} espaçamento ${phys?.particleSpacing}`);
    await app.whenReady({ timeoutMs: 30_000 });
    const schema = algorithm === 'SPH' ? SPHSchema : PBFSchema;
    const parts: string[] = [];
    for (let i = 1; i <= 600; i++) {
        app.step(1 / 60);
        if (false) {
            const { vel, count, pos } = await velocities(app, schema);
            const fast: string[] = [];
            for (let e = 0; e < count && fast.length < 4; e++) {
                const v = Math.hypot(vel[3 * e]!, vel[3 * e + 1]!, vel[3 * e + 2]!);
                if (v > 9)
                    fast.push(`#${e} p(${[0, 1, 2].map((k) => pos[3 * e + k]!.toFixed(3)).join(',')}) v(${[0, 1, 2].map((k) => vel[3 * e + k]!.toFixed(1)).join(',')})`);
            }
            if (fast.length > 0) log(`  q${i}: ${fast.join(' ')}`);
        }
        if (i % 30 === 0) {
            const { vel, count } = await velocities(app, schema);
            let sum = 0;
            let max = 0;
            const speeds: number[] = [];
            for (let e = 0; e < count; e++) {
                const v2 = vel[3 * e]! ** 2 + vel[3 * e + 1]! ** 2 + vel[3 * e + 2]! ** 2;
                sum += v2;
                max = Math.max(max, v2);
                speeds.push(Math.sqrt(v2));
            }
            speeds.sort((a, b) => a - b);
            const med = speeds[Math.floor(speeds.length / 2)]!;
            const p99 = speeds[Math.floor(speeds.length * 0.99)]!;
            parts.push(`${i / 60}s: v rms ${Math.sqrt(sum / count).toFixed(4)} mediana ${med.toFixed(4)} p99 ${p99.toFixed(3)} máx ${Math.sqrt(max).toFixed(2)} m/s`);
        }
    }
    app.dispose();
    canvas.remove();
    log(`${algorithm}:\n    ${parts.join('\n    ')}`);
}

async function main(): Promise<void> {
    const alg = (new URLSearchParams(location.search).get('alg') ?? 'PBF') as 'SPH' | 'PBF';
    await run(alg);
    log('ZZENERGY SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
