// Medida descartável (não vai para commit): a água parada do fluidSurface com e sem cáusticas — de onde vem a variação.
import { Application, BoxGeometry, Camera, DirectionalLight, GravityField, MaterialFunction, ParticlePhysics, PlaneGeometry, SphereGeometry, Caustics, createScene, StandardMaterial, Transform } from 'clayflow/web';
import { writeFixture } from './support/fixtures';
import { lumaSrgb, toPng } from './support/images';
import { closureFn } from './support/materialScenes';
import { waterLook, waterScene, type WaterSceneOptions } from './support/waterScene';

const W = 320;
const H = 200;
const EYE: [number, number, number] = [0, 2.1, 0.01];

function log(msg: string): void {
    console.log(`[zzStill] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function run(
    options: Omit<WaterSceneOptions, 'width' | 'height'>,
    frames: number,
    caustics: boolean,
    extra?: (app: Application) => void,
): Promise<ImageData> {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    document.body.appendChild(canvas);
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false, captureErrors: true });
    app.events.on('engineError', (e) => log(`ERRO ${e.stage}: ${e.message.slice(0, 300)}`));
    if (!caustics) app.world.insert(new Caustics({ enabled: false }));
    waterScene(app, { width: W, height: H, ...options });
    extra?.(app);
    for (let i = 0; i < frames; i++) {
        app.step(1 / 60);
        if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    }
    const ctx = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;
    app.step(1 / 60);
    ctx.drawImage(canvas, 0, 0);
    const img = ctx.getImageData(0, 0, W, H);
    app.dispose();
    canvas.remove();
    return img;
}

const central = (x: number, y: number): boolean => x > W * 0.3 && x < W * 0.7 && y > H * 0.35 && y < H * 0.65;
const q = (s: readonly number[], f: number): number => s[Math.min(s.length - 1, Math.floor(f * (s.length - 1)))] ?? 0;

/** Razões na região central (ladrilhos claros), a variação e onde caem os extremos (linha média dos 5 % de cada ponta). */
async function measure(name: string, img: ImageData, empty: ImageData): Promise<void> {
    const all: { r: number; x: number; y: number }[] = [];
    const map = new ImageData(W, H);
    for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
            const lb = lumaSrgb(empty, x, y);
            const r = lb < 0.4 ? 0 : lumaSrgb(img, x, y) / lb;
            const i = (y * W + x) * 4;
            const v = Math.max(0, Math.min(255, Math.round(128 * r)));
            map.data[i] = v;
            map.data[i + 1] = central(x, y) ? v : v >> 1;
            map.data[i + 2] = v;
            map.data[i + 3] = 255;
            if (central(x, y) && lb >= 0.4) all.push({ r, x, y });
        }
    all.sort((a, b) => a.r - b.r);
    const s = all.map((a) => a.r);
    const med = q(s, 0.5);
    const lo = all.slice(0, Math.ceil(all.length * 0.05));
    const hi = all.slice(Math.floor(all.length * 0.95));
    const avgY = (a: typeof lo): number => a.reduce((t, p) => t + p.y, 0) / a.length / H;
    log(
        `${name}: mediana ${med.toFixed(3)}, p5 ${q(s, 0.05).toFixed(3)}, p95 ${q(s, 0.95).toFixed(3)}, variação ${(((q(s, 0.95) - q(s, 0.05)) / med) * 100).toFixed(1)}%; ` +
            `y médio (fração da altura) dos 5% baixos ${avgY(lo).toFixed(3)}, dos 5% altos ${avgY(hi).toFixed(3)}`,
    );
    await writeFixture(`zzStill-${name}.png`, await toPng(img));
    await writeFixture(`zzStill-${name}-razao.png`, await toPng(map));
}

async function main(): Promise<void> {
    const look = { absorption: [0, 0, 0], abbe: 0, ripple: false } as const;
    for (const tiles of [false, true]) {
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        document.body.appendChild(canvas);
        const app = await Application.create({ canvas, scene: createScene(), autoResize: false, captureErrors: true });
        app.events.on('engineError', (e) => log(`ERRO ${e.stage}: ${e.message.slice(0, 300)}`));
        app.world.insert(new Camera({ fov: Math.PI / 4, aspect: W / H, aspectMode: 'fixed', near: 0.05, far: 20 }).add(new Transform({ position: [...EYE, 1], rotation: Transform.lookRotation(EYE, [0, 0.1, 0]) })));
        app.world.insert(new DirectionalLight({ direction: [-0.25, -1, -0.35, 0], color: [1, 1, 1, 1], intensity: 1.2, castShadow: true }));
        if (!tiles) {
            app.world.insert(new PlaneGeometry({ size: [4, 4] }).add(new StandardMaterial()).add(new Transform()).add(new MaterialFunction({ code: 'fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> Closure {\n    let c = (floor(s.world_position.x * 10.0) + floor(s.world_position.z * 10.0)) % 2.0;\n    return closure_diffuse(mix(vec3f(0.25), vec3f(0.9), abs(c)), 0.0);\n}' })));
        } else {
            for (let i = 0; i < 40; i++) for (let k = 0; k < 40; k++)
                app.world.insert(new PlaneGeometry({ size: [0.1, 0.1] }).add(new StandardMaterial({ albedo: (i + k) % 2 === 0 ? [0.9, 0.9, 0.9, 1] : [0.25, 0.25, 0.25, 1], roughness: 0.9 })).add(new Transform({ position: [-2 + (i + 0.5) * 0.1, 0, -2 + (k + 0.5) * 0.1, 1] })));
        }
        app.world.insert(new SphereGeometry({ radius: 0.2, latSegments: 48, lonSegments: 96 }).add(new StandardMaterial()).add(new Transform({ position: [0, 0.2, 0, 1] })).add(waterLook(look)));
        for (let i = 0; i < 120; i++) {
            app.step(1 / 60);
            if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
        }
        const ctx = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;
        app.step(1 / 60);
        ctx.drawImage(canvas, 0, 0);
        await writeFixture(`zzStill-min-${tiles ? 'ladrilhos' : 'plano'}.png`, await toPng(ctx.getImageData(0, 0, W, H)));
        app.dispose();
        canvas.remove();
    }
    if (Date.now() > 0) { log('ZZSTILL SMOKE PASSED'); return; }
    await writeFixture('zzStill-pbf.png', await toPng(await run({ algorithm: 'PBF', dam: [16, 24, 20], box: true }, 59, true)));
    await writeFixture('zzStill-pbf-sem.png', await toPng(await run({ algorithm: 'PBF', dam: [16, 24, 20], box: true }, 59, false)));
    await writeFixture('zzStill-vazio.png', await toPng(await run({ material: 'none', box: true }, 2, true)));
    const empty = await run({ material: 'none', eye: EYE }, 2, true);
    const layer = { layer: 6, material: { absorption: [0, 0, 0], abbe: 0, ripple: false } as const, eye: EYE };
    await measure('ligadas', await run(layer, 300, true), empty);
    await measure('desligadas', await run(layer, 300, false), empty);
    log('ZZSTILL SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
