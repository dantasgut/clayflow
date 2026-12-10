// Spec 038 (T031) — Smoke do profiler, da criação assíncrona e do `DebugFlow` (a verificação da antiga página do motor,
// `index.html` + `src/main.ts`, da Fase E).
//
//   - profiler: `GpuProfilerSystem.isSupported` reflete a feature do dispositivo; com suporte, `timestampWritesFor`
//     devolve os índices pedidos; `readRange` devolve sempre um `BigInt64Array`.
//   - createAsync: `core.createAsync` devolve um pipeline de compute que roda como o criado em sincronia (o buffer sai
//     com `data[i] = 2i`).
//   - debug: com o `DebugFlow` ligado, `profilerStats` sai nos quadros; desligado, para.
// Para rodar: `npm run smoke -- profilerAsync`. Resultado: `PROFILERASYNC SMOKE PASSED` ou `FAIL: …`.
import { Application, createScene } from 'clayflow/web';
import type {
    BindGroupSpec,
    ComputePipelineSpec,
    LayoutSpec,
    ShaderModuleSpec,
    StorageBufferSpec,
    StagingBufferSpec,
} from '../core/contracts/index';

function log(msg: string): void {
    console.log(`[profilerAsync] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

function fail(msg: string): never {
    throw new Error(msg);
}

async function main(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    document.body.appendChild(canvas);
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false });

    // ─── E.1: GpuProfilerSystem real ────────────────────────────────────────
    const profiler = app.core.profiler;
    log(`profiler.isSupported = ${profiler.isSupported}`);
    // Mesmo sem suporte, readRange deve retornar BigInt64Array (zeros).
    const noSupportRead = await profiler.readRange(0, 4);
    if (!(noSupportRead instanceof BigInt64Array)) fail('readRange não retornou BigInt64Array');
    if (profiler.isSupported) {
        const tw = profiler.timestampWritesFor(0, 1);
        if (tw === undefined) {
            fail('timestampWritesFor retornou undefined com suporte ativo');
            return;
        }
        if (tw.beginningOfPassWriteIndex !== 0 || tw.endOfPassWriteIndex !== 1) {
            fail(
                `tw indices incorretos: ${tw.beginningOfPassWriteIndex}/${tw.endOfPassWriteIndex}`,
            );
        }
        log('profiler API OK (timestamp-query suportado, writes config válida)');
    } else {
        if (profiler.timestampWritesFor(0, 1) !== undefined) {
            fail('timestampWritesFor deveria ser undefined sem suporte');
        }
        log('profiler API OK (sem suporte → returns undefined, readRange retorna zeros)');
    }

    // ─── E.2: createAsync end-to-end ────────────────────────────────────────
    // Cria layout + buffer, compila pipeline async, dispatcha, faz readback.
    const N = 64;
    const buf = app.core.create<StorageBufferSpec>({
        kind: 'buffer',
        subkind: 'storage',
        discriminator: 'profiler_async_async_buf',
        byteSize: N * 4,
    });
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: 'profiler_async_async_staging',
        byteSize: N * 4,
    });
    const layout = app.core.create<LayoutSpec>({
        kind: 'layout',
        discriminator: 'profiler_async_async_layout',
        entries: [
            { binding: 0, visibility: GPUShaderStage.COMPUTE, kind: 'buffer', type: 'storage' },
        ],
    });
    const shader = app.core.create<ShaderModuleSpec>({
        kind: 'shader',
        discriminator: 'profiler_async_async_shader',
        source: `
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    if (gid.x >= ${N}u) { return; }
    data[gid.x] = gid.x * 2u;
}`,
    });
    // createAsync: pipeline retorna apenas após shader linkado.
    const pipeline = await app.core.createAsync<ComputePipelineSpec>({
        kind: 'pipeline',
        subkind: 'compute',
        discriminator: 'profiler_async_async_pipeline',
        layouts: [layout],
        shader,
        entryPoint: 'main',
    });
    log('createAsync OK (compute pipeline compiled async)');

    const bg = app.core.create<BindGroupSpec>({
        kind: 'bindgroup',
        discriminator: 'profiler_async_async_bg',
        layout,
        bindings: [{ binding: 0, kind: 'buffer', buffer: buf }],
    });
    try {
        await app.core.withErrorScope('validation', () => {
            app.core.record((frame) => {
                frame.compute('ProfilerAsync.dispatch', (pass) => {
                    pass.bind.setPipeline(pipeline).setBindGroup(0, bg);
                    pass.dispatch.workgroups(1);
                });
                frame.copy(buf, staging, N * 4);
            });
            app.core.submit();
        });
    } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        fail(`createAsync dispatch: ${msg}`);
    }

    const result = new Uint32Array(await app.core.readback(staging));
    for (let i = 0; i < N; i++) {
        if (result[i] !== i * 2) fail(`pipeline async output[${i}]=${result[i]} esperado=${i * 2}`);
    }
    log('createAsync pipeline produces expected output (data[i] = i*2)');

    // ─── E.3: DebugFlow profilerStats ───────────────────────────────────────
    let statsCount = 0;
    let lastStats: { fps: number; frameTimeMs: number; avgFrameTimeMs: number } | null = null;
    app.events.on('profilerStats', (e) => {
        statsCount++;
        lastStats = e;
    });
    app.defaults.debug.setEnabled(true);
    // Quadros de 50 ms: o tempo decorrido cresce o bastante para destravar o throttle (250 ms).
    app.step(0.05, 30);
    if (statsCount === 0) fail('DebugFlow não emitiu profilerStats em 30 ticks com debug enabled');
    if (lastStats === null) fail('lastStats vazio');
    if (lastStats!.fps <= 0) fail(`fps inválido: ${lastStats!.fps}`);
    if (lastStats!.frameTimeMs <= 0) fail(`frameTimeMs inválido: ${lastStats!.frameTimeMs}`);
    log(
        `profilerStats OK (${statsCount} eventos, último fps=${lastStats!.fps.toFixed(1)}, `
            + `frame=${lastStats!.frameTimeMs.toFixed(2)}ms, avg=${lastStats!.avgFrameTimeMs.toFixed(2)}ms)`,
    );

    // Verifica que disable freia emissão.
    app.defaults.debug.setEnabled(false);
    const before = statsCount;
    app.step(0.05, 30);
    if (statsCount !== before)
        fail(`stats continuou sendo emitido após disable (count: ${before} → ${statsCount})`);
    log('DebugFlow.setEnabled(false) silencia emissão');

    app.dispose();
    canvas.remove();
    log('PROFILERASYNC SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
