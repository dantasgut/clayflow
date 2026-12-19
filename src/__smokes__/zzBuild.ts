// Medida descartável (não vai para commit): o custo da reconstrução da hierarquia de baixo por quadro, com a contagem
// só na GPU (malha adaptativa: o mesmo caminho que a malha da água tomaria), pela capacidade de triângulos.
import {
    Application,
    Camera,
    createScene,
    DirectionalLight,
    ParametricSurface,
    RayScene,
    StandardMaterial,
    Transform,
} from 'clayflow/web';

function log(msg: string): void {
    console.log(`[zzBuild] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function measure(patches: number, maxLevel: number): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 128;
    document.body.appendChild(canvas);
    const app = await Application.create({
        antialias: 'msaa',
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        profiling: 'passes',
        profilingCapacity: 1024,
    });
    app.events.on('engineError', (e) => log(`ERRO ${e.stage}: ${e.message.slice(0, 300)}`));
    app.events.on('globalIlluminationUnsupported', (e) => log(`SEM SUPORTE: ${e.reason}`));
    app.world.insert(new RayScene());
    const eye: [number, number, number] = [0, 3, 3];
    app.world.insert(
        new Camera({ fov: Math.PI / 3, near: 0.02, far: 50 }).add(
            new Transform({ position: [...eye, 1], rotation: Transform.lookRotation(eye, [0, 0, 0]) }),
        ),
    );
    app.world.insert(new DirectionalLight({ direction: [-0.3, -1, -0.4, 0] }));
    const surface = new ParametricSurface({
        preset: 'terrain',
        domain: [-2, 2, -2, 2],
        animated: true,
        adaptive: { patches: [patches, patches], maxLevel, tolerance: 1e-6, screen: 1e-6 },
    });
    app.world.insert(surface.add(new StandardMaterial()).add(new Transform()));
    await app.whenReady({ timeoutMs: 120_000 });
    const blas: number[] = [];
    const sort: number[] = [];
    let n = 0;
    app.events.on('frameComplete', (e) => {
        const s = e.stats.stagesNs;
        if (s === undefined) return;
        n++;
        if (n < 20) return;
        blas.push((s['RaySceneFlow.blas'] ?? 0) / 1e6);
        let r = 0;
        for (const [k, v] of Object.entries(s)) if (k.startsWith('RadixSort')) r += v / 1e6;
        sort.push(r);
    });
    for (let i = 0; i < 100; i++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 0));
    }
    const med = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;
    const cap = patches * patches * 2 * 4 ** maxLevel;
    log(`capacidade ${cap} triângulos: blas ${med(blas).toFixed(3)} ms (ordenação à parte ${med(sort).toFixed(3)}), ${blas.length} quadros`);
    app.dispose();
    canvas.remove();
}

async function main(): Promise<void> {
    await measure(32, 4);
    await measure(64, 4);
    log('ZZBUILD SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
