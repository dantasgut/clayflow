// Medida descartável (não vai para commit): as cenas de transmissão do `materials` em imagem.
import {
    Application,
    BoxGeometry,
    Camera,
    createScene,
    DirectionalLight,
    MaterialFunction,
    PlaneGeometry,
    SphereGeometry,
    StandardMaterial,
    Transform,
} from 'clayflow/web';
import { writeFixture } from './support/fixtures';
import { hdrAt, readHdrTexture, type HdrImage } from './support/imageMeasures';
import { closureFn } from './support/materialScenes';
import { settle } from './support/extensionScenes';

function log(msg: string): void {
    console.log(`[zzMat] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const q = new URLSearchParams(location.search);
const aa = (q.get('aa') ?? 'msaa') as 'msaa' | 'temporal' | 'accumulate';
const frames = Number(q.get('frames') ?? '1');
const zoom = Number(q.get('zoom') ?? '2');

async function app(w: number, h: number) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    document.body.appendChild(canvas);
    const a = await Application.create({ antialias: aa, canvas, scene: createScene(), autoResize: false, captureErrors: true });
    a.events.on('engineError', (e) => log(`ERRO ${e.stage}: ${e.message.slice(0, 300)}`));
    return { a, canvas };
}

function cam(a: Application, height: number): void {
    a.world.insert(
        new Camera({ projection: 'orthographic', orthoHeight: height, near: 0.1, far: 30 }).add(
            new Transform({ position: [0, 0, 6, 1], rotation: Transform.lookRotation([0, 0, 6], [0, 0, 0]) }),
        ),
    );
}

const UP = [Math.sin(Math.PI / 4), 0, 0, Math.cos(Math.PI / 4)];

function wall(a: Application, z: number, fn: MaterialFunction, size = 20, x = 0): void {
    a.world.insert(
        new PlaneGeometry({ size: [size, size] })
            .add(new StandardMaterial())
            .add(new Transform({ position: [x, 0, z, 1], rotation: UP }))
            .add(fn),
    );
}

function stripes(a: Application, period: number): void {
    wall(
        a,
        -2,
        closureFn(
            `let k = step(0.5, fract(s.world_position.x / data.period));
    return closure_emission(vec3f(1.0), k);`,
            ['emission'],
            { period: 'f32' },
            { period },
        ),
    );
}

function glass(ior: number, color = [1, 1, 1], depth = 0, abbe = 0): MaterialFunction {
    return closureFn(
        `return closure_add(
        closure_dielectric(data.ior, vec3f(1.0), 0.0, 0.0, vec3f(0.0)),
        closure_transmission(data.ior, data.color, data.depth, data.abbe, 0.0),
    );`,
        ['specular', 'transmission'],
        { ior: 'f32', color: 'vec3f', depth: 'f32', abbe: 'f32' },
        { ior, color, depth, abbe },
    );
}

function sphere(a: Application, x: number, z: number, r: number, fn: MaterialFunction): void {
    a.world.insert(
        new SphereGeometry({ radius: r, latSegments: 64, lonSegments: 128 })
            .add(new StandardMaterial())
            .add(new Transform({ position: [x, 0, z, 1] }))
            .add(fn),
    );
}

async function shoot(a: Application): Promise<HdrImage> {
    await settle(a, 800);
    const tex = a.resources.textureOf(a.defaults.targets, 'color')!;
    if (frames <= 1) {
        for (let i = 0; i < Number(q.get('warm') ?? '0'); i++) a.step(1 / 60);
        a.step(1 / 60);
        return readHdrTexture(a, tex);
    }
    let acc: HdrImage | undefined;
    for (let i = 0; i < frames; i++) {
        a.step(1 / 60);
        const img = await readHdrTexture(a, tex);
        if (acc === undefined) acc = { ...img, data: new Float32Array(img.data.length) };
        for (let k = 0; k < img.data.length; k++) acc.data[k]! += img.data[k]! / frames;
    }
    return acc!;
}

async function save(name: string, img: HdrImage): Promise<void> {
    const off = new OffscreenCanvas(img.width, img.height);
    const ctx = off.getContext('2d')!;
    const data = ctx.createImageData(img.width, img.height);
    for (let y = 0; y < img.height; y++)
        for (let x = 0; x < img.width; x++) {
            const c = hdrAt(img, x, y);
            for (let k = 0; k < 3; k++) data.data[4 * (y * img.width + x) + k] = Math.round(255 * Math.min(1, Math.pow(Math.max(c[k]!, 0), 1 / 2.2)));
            data.data[4 * (y * img.width + x) + 3] = 255;
        }
    ctx.putImageData(data, 0, 0);
    await writeFixture(`zzMat-${name}-${aa}${frames}.png`, new Uint8Array(await (await off.convertToBlob({ type: 'image/png' })).arrayBuffer()));
}

async function main(): Promise<void> {
    {
        const { a, canvas } = await app(400, 200);
        a.world.remove(a.defaults.ambient);
        cam(a, 2);
        a.world.insert(new DirectionalLight({ direction: [0, 0, 1, 0], intensity: 3 }));
        const plate = (x: number, fn: MaterialFunction) =>
            a.world.insert(
                new PlaneGeometry({ size: [1.4, 1.4] })
                    .add(new StandardMaterial())
                    .add(new Transform({ position: [x, 0, 0, 1], rotation: UP }))
                    .add(fn),
            );
        plate(-1, closureFn('return closure_translucent(vec3f(1.0, 0.8, 0.6));', ['translucent']));
        plate(1, closureFn('return closure_diffuse(vec3f(1.0, 0.8, 0.6), 0.0);', ['diffuse']));
        const img = await shoot(a);
        log(`translucent ${hdrAt(img, 100, 100).map((v) => v.toFixed(3))}`);
        await save('translucent', img);
        a.dispose();
        canvas.remove();
    }
    {
        const { a, canvas } = await app(400, 200);
        a.world.remove(a.defaults.ambient);
        cam(a, 2);
        stripes(a, 0.2);
        sphere(a, 0.3, -0.9, 0.55, glass(1.5, [0.2, 0.8, 0.3], 0.3));
        sphere(a, -0.3, 0, 0.55, glass(1.5));
        const img = await shoot(a);
        log(`layers ${hdrAt(img, 210, 100).map((v) => v.toFixed(3))}`);
        await save('layers', img);
        a.dispose();
        canvas.remove();
    }
    {
        const { a, canvas } = await app(200, 200);
        cam(a, 2.2);
        a.defaults.ambient.data.skyColor = [1, 1, 1, 1];
        a.defaults.ambient.data.groundColor = [1, 1, 1, 1];
        a.defaults.ambient.data.intensity = 1;
        wall(a, -3, closureFn('return closure_emission(vec3f(0.0), 0.0);', ['emission']));
        sphere(a, 0, 0, 1, glass(1.5));
        const img = await shoot(a);
        const row: string[] = [];
        for (let x = 100; x < 200; x += 5) row.push(hdrAt(img, x, 100)[1].toFixed(3));
        log(`fresnel row ${row.join(' ')}`);
        await save('fresnel', img);
        a.dispose();
        canvas.remove();
    }
    const seps: number[] = [];
    for (const abbe of [0, 40, 18]) {
        const { a, canvas } = await app(600, 200);
        a.world.remove(a.defaults.ambient);
        cam(a, zoom);
        stripes(a, 0.5);
        a.world.insert(
            new BoxGeometry({ size: [1.2, 1.2, 0.6] })
                .add(new StandardMaterial())
                .add(new Transform({ position: [0, 0, 0, 1], rotation: [0, Math.sin(Math.PI / 10), 0, Math.cos(Math.PI / 10)] }))
                .add(glass(1.7, [1, 1, 1], 0, abbe)),
        );
        const img = await shoot(a);
        const cr = (ch: number) => {
            const out: number[] = [];
            const x0 = Math.floor((-0.3 / (zoom * 3) + 0.5) * 600), x1 = Math.floor((0.3 / (zoom * 3) + 0.5) * 600);
            for (let x = x0; x < x1 - 1; x++) {
                const u = hdrAt(img, x, 100)[ch]!, v = hdrAt(img, x + 1, 100)[ch]!;
                if ((u - 0.5) * (v - 0.5) < 0) out.push(x + (0.5 - u) / (v - u));
            }
            return out;
        };
        const r = cr(0), b = cr(2);
        let worst = 0;
        for (let k = 0; k < Math.min(r.length, b.length); k++) worst = Math.max(worst, Math.abs(r[k]! - b[k]!));
        seps.push(worst);
        const prof: string[] = [];
        for (let x = 288; x < 296; x++) prof.push(hdrAt(img, x, 100).map((v) => v.toFixed(2)).join('/'));
        log(`prof ${abbe}: ${prof.join('  ')}`);
        log(`disp abbe ${abbe}: r ${r.map((v) => v.toFixed(2)).join(' ')} | b ${b.map((v) => v.toFixed(2)).join(' ')}`);
        if (abbe === 18) await save('disp18', img);
        a.dispose();
        canvas.remove();
    }
    log(`disp separations ${seps.map((v) => v.toFixed(2)).join(' ')}`);
    log('ZZMAT SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
