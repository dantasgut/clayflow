// Descartável (não vai para commit): os cantos do cômodo com névoa — o HDR do canto com e sem névoa e com e sem a GI,
// câmera parada, MSAA. Grava zzFogCorner-<caso>.png (o canto ampliado) e mede a nitidez das dobras (|∇L| / L médio).
import { FogVolume, GlobalIllumination } from 'clayflow/web';
import { settle } from './support/extensionScenes';
import { buildGiScene, giApp, pathTracedScene, windowRoom } from './support/giScenes';
import { renderPathTracedParallel } from './support/pathTraceParallel';
import type { PtMedium, Vec3 } from '../elements/lighting/reference/pathTracer';
import { hdrLuminance, readHdrTexture } from './support/imageMeasures';
import { luminanceLinear, toPng } from './support/images';

function log(msg: string): void {
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const W = 640;
const H = 400;

async function run(name: string, fog: boolean, gi: boolean): Promise<void> {
    const errors: string[] = [];
    const { app, canvas } = await giApp(W, H, errors);
    app.world.remove(app.defaults.ambient);
    const scene = windowRoom();
    buildGiScene(app, scene, W / H);
    if (gi)
        app.world.insert(
            new GlobalIllumination({ quality: 'medium', ...(new URLSearchParams(location.search).get('bounces') !== null ? { bounces: Number(new URLSearchParams(location.search).get('bounces')) } : {}), probeSpacing: scene.probeSpacing ?? 0.3, center: scene.probeCenter, ...(new URLSearchParams(location.search).get('tile') !== null ? { screenTile: Number(new URLSearchParams(location.search).get('tile')) } : {}) }),
        );
    if (fog)
        app.world.insert(
            new FogVolume({ shape: { box: [4, 2.5, 4] }, center: [0, 1.25, 0], density: 0.15, albedo: [0.9, 0.9, 0.9], anisotropy: 0.3 }),
        );
    await settle(app, 3000);
    const steps = Number(new URLSearchParams(location.search).get("steps") ?? 120);
    for (let i = 0; i < steps; i++) {
        app.step(1 / 60);
        if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    }
    const img = await readHdrTexture(app, app.resources.textureOf(app.defaults.targets, 'color')!);
    app.dispose();
    canvas.remove();
    if (errors.length > 0) log(`${name}: erros ${errors.join(' | ')}`);
    // Nitidez: o gradiente médio relativo no quadro inteiro e o máximo.
    let g = 0;
    let l = 0;
    for (let y = 1; y < H - 1; y++)
        for (let x = 1; x < W - 1; x++) {
            const c = hdrLuminance(img, x, y);
            g += Math.abs(hdrLuminance(img, x + 1, y) - c) + Math.abs(hdrLuminance(img, x, y + 1) - c);
            l += c;
        }
    log(`zz ${name}: |∇L|/L médio ${((g / l) * 100).toFixed(3)} %`);
    log(`zz ${name}: níveis ${levels((x, y) => (hdrLuminance(img, 2 * x, 2 * y) + hdrLuminance(img, 2 * x + 1, 2 * y) + hdrLuminance(img, 2 * x, 2 * y + 1) + hdrLuminance(img, 2 * x + 1, 2 * y + 1)) / 4)}`);
    log(`zz ${name}: dobra ${crease((x, y) => (hdrLuminance(img, 2 * x, 2 * y) + hdrLuminance(img, 2 * x + 1, 2 * y) + hdrLuminance(img, 2 * x, 2 * y + 1) + hdrLuminance(img, 2 * x + 1, 2 * y + 1)) / 4)}`);
    log(`zz ${name}: contas ${beads((x, y) => hdrLuminance(img, x, y), W, H)}`);
    await saveRows(`zzFogCorner-${name}-${new URLSearchParams(location.search).get('tag') ?? 'x'}.bin`, (x, y) => hdrLuminance(img, x, y));
    log(`zz ${name}: perfil ${profile((x, y) => (hdrLuminance(img, 2 * x, 2 * y) + hdrLuminance(img, 2 * x + 1, 2 * y) + hdrLuminance(img, 2 * x, 2 * y + 1) + hdrLuminance(img, 2 * x + 1, 2 * y + 1)) / 4)}`);
    const out = new ImageData(W, H);
    let mx = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) mx = Math.max(mx, hdrLuminance(img, x, y));
    for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
            const v = Math.round(255 * Math.min(1, (hdrLuminance(img, x, y) / (0.25 * mx)) ** (1 / 2.2)));
            const o = (y * W + x) * 4;
            out.data[o] = out.data[o + 1] = out.data[o + 2] = v;
            out.data[o + 3] = 255;
        }
    const png = await toPng(out);
    let bin = '';
    for (const c of png) bin += String.fromCharCode(c);
    await (window as unknown as { __smokeFixtureWrite: (f: string, b: string) => Promise<void> }).__smokeFixtureWrite(
        `zzFogCorner-${name}.png`,
        btoa(bin),
    );
}

/** Perfil da luminância (320 × 200) nas linhas 80–120, colunas 130–210 em passos de 5, normalizado pela média. */
/** Níveis absolutos (320 × 200, média 9 × 9) em pontos: parede esquerda, canto do fundo, parede do fundo, chão, teto. */
function levels(at: (x: number, y: number) => number): string {
    const pts: [string, number, number][] = [['esq', 40, 90], ['canto', 165, 90], ['fundo', 120, 70], ['chão', 80, 170], ['teto', 160, 15]];
    return pts
        .map(([n, x, y]) => {
            let s = 0;
            for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) s += at(x + dx, y + dy);
            return `${n} ${(s / 81).toFixed(2)}`;
        })
        .join(', ');
}

/** Perfis verticais (320 × 200) nas colunas 60, 100 e 140 (média de 7 colunas), linhas 0–70 em passos de 2: a dobra do teto. */
function crease(at: (x: number, y: number) => number): string {
    return [60, 100, 140]
        .map((x) => {
            const v: string[] = [];
            for (let y = 0; y <= 70; y += 2) {
                let s = 0;
                for (let dx = -3; dx <= 3; dx++) s += at(x + dx, y);
                v.push((s / 7).toFixed(0));
            }
            return `x${x}: ${v.join(' ')}`;
        })
        .join(' | ');
}

/**
 * Contas na dobra do teto: por coluna (40–600 do alvo de 640 × 400), a linha da dobra (o maior salto vertical de
 * luminância nas linhas 0–180) e a luminância a 2, 4 e 6 px acima e abaixo dela; a amplitude é o desvio da série
 * menos a média móvel de 17 colunas, relativo à média (as contas no período do ladrilho somem na média móvel).
 */
const BEAD_OFFSETS = [-6, -4, -2, 2, 4, 6];

/** As retas da dobra nos dois trechos (pelo maior salto vertical perto da posição aproximada). */
function creaseLines(at: (x: number, y: number) => number, h: number): { xs: number[]; line: (x: number) => number }[] {
    const guess = (x: number): number => (x < 320 ? 2.5 + ((x - 40) * 47.5) / 280 : 50 - ((x - 320) * 45) / 280);
    return [
        [60, 300],
        [340, 580],
    ].map(([lo, hi]) => {
        const xs: number[] = [];
        for (let x = lo!; x < hi!; x++) xs.push(x);
        const ys = xs.map((x) => {
            let best = 0;
            let by = 1;
            const g = Math.round(guess(x));
            for (let y = Math.max(1, g - 8); y <= Math.min(h - 2, g + 8); y++) {
                const d = Math.abs(at(x, y + 1) - at(x, y - 1));
                if (d > best) {
                    best = d;
                    by = y;
                }
            }
            return by;
        });
        const mx = xs.reduce((p, q) => p + q, 0) / xs.length;
        const my = ys.reduce((p, q) => p + q, 0) / ys.length;
        let sxy = 0;
        let sxx = 0;
        for (let i = 0; i < xs.length; i++) {
            sxy += (xs[i]! - mx) * (ys[i]! - my);
            sxx += (xs[i]! - mx) ** 2;
        }
        const slope = sxy / sxx;
        return { xs, line: (x: number) => my + slope * (x - mx) };
    });
}

/** Resíduos (série menos média móvel de 17) a `off` da linha e a média da série, nos dois trechos juntos. */
function beadResiduals(
    at: (x: number, y: number) => number,
    h: number,
    lines: { xs: number[]; line: (x: number) => number }[],
    off: number,
): { r: number[]; mean: number } {
    const r: number[] = [];
    let mean = 0;
    for (const { xs, line } of lines) {
        const v = xs.map((x) => {
            const y = Math.max(0, Math.min(h - 2, line(x) + off));
            const y0 = Math.floor(y);
            return at(x, y0) * (1 - (y - y0)) + at(x, y0 + 1) * (y - y0);
        });
        for (let i = 8; i < v.length - 8; i++) {
            let m = 0;
            for (let j = -8; j <= 8; j++) m += v[i + j]!;
            m /= 17;
            r.push(v[i]! - m);
            mean += m;
        }
    }
    return { r, mean: mean / r.length };
}

/**
 * Contas na dobra do teto: a amplitude (desvio dos resíduos relativo à média) a 2, 4 e 6 px acima e abaixo da linha.
 * Com `twin` (a mesma imagem de amostras independentes), a covariância entre as duas no lugar da variância: o ruído
 * do traçador sai da conta.
 */
function beads(at: (x: number, y: number) => number, w: number, h: number, twin?: (x: number, y: number) => number): string {
    void w;
    const lines = creaseLines(twin === undefined ? at : (x, y) => at(x, y) + twin(x, y), h);
    const out: string[] = [];
    for (const off of BEAD_OFFSETS) {
        const a = beadResiduals(at, h, lines, off);
        const b = twin === undefined ? a : beadResiduals(twin, h, lines, off);
        let c = 0;
        for (let i = 0; i < a.r.length; i++) c += a.r[i]! * b.r[i]!;
        c /= a.r.length;
        const mean = (a.mean + b.mean) / 2;
        out.push(`${off > 0 ? '+' : ''}${off}: ${((Math.sqrt(Math.max(c, 0)) / mean) * 100).toFixed(2)} %`);
    }
    return out.join(', ');
}

function profile(at: (x: number, y: number) => number): string {
    const v: number[] = [];
    for (let x = 130; x <= 210; x += 5) {
        let s = 0;
        for (let y = 80; y <= 120; y++) for (let dx = -2; dx <= 2; dx++) s += at(x + dx, y);
        v.push(s);
    }
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    return v.map((q) => (q / m).toFixed(3)).join(' ');
}

async function reference(name: string, fog: boolean): Promise<void> {
    const scene = windowRoom();
    const pt = pathTracedScene(scene);
    const medium: PtMedium = {
        min: [-2, 0, -2] as unknown as Vec3,
        max: [2, 2.5, 2] as unknown as Vec3,
        scattering: [0.135, 0.135, 0.135] as unknown as Vec3,
        absorption: [0.015, 0.015, 0.015] as unknown as Vec3,
        g: 0.3,
    };
    const t0 = performance.now();
    const ref = await renderPathTracedParallel(fog ? { ...pt.scene, media: [medium] } : pt.scene, pt.camera, {
        width: 320,
        height: 200,
        samples: 512,
        bounces: Number(new URLSearchParams(location.search).get('ptBounces') ?? 4),
        media: 'full',
    });
    let nan = 0;
    for (const v of ref.rgb) if (!Number.isFinite(v)) nan++;
    log(`zz ${name}: não finitos ${nan} de ${ref.rgb.length}; primeiro ${ref.rgb[0]}`);
    const at = (x: number, y: number): number => {
        const i = (y * 320 + x) * 3;
        return luminanceLinear(ref.rgb.subarray(i, i + 3));
    };
    log(`zz ${name}: níveis ${levels(at)}`);
    log(`zz ${name}: dobra ${crease(at)}`);
    log(`zz ${name}: referência em ${((performance.now() - t0) / 1000).toFixed(1)} s; perfil ${profile(at)}`);
    const out = new ImageData(320, 200);
    let mx = 0;
    for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x++) mx = Math.max(mx, at(x, y));
    for (let y = 0; y < 200; y++)
        for (let x = 0; x < 320; x++) {
            const v = Math.round(255 * Math.min(1, (at(x, y) / (0.25 * mx)) ** (1 / 2.2)));
            const o = (y * 320 + x) * 4;
            out.data[o] = out.data[o + 1] = out.data[o + 2] = v;
            out.data[o + 3] = 255;
        }
    const png = await toPng(out);
    let bin = '';
    for (const c of png) bin += String.fromCharCode(c);
    await (window as unknown as { __smokeFixtureWrite: (f: string, b: string) => Promise<void> }).__smokeFixtureWrite(`zzFogCorner-${name}.png`, btoa(bin));
}

/** Grava as linhas 0–64 da luminância (640 × 64 f32) como fixture binária, para a análise fora do navegador. */
async function saveRows(file: string, at: (x: number, y: number) => number): Promise<void> {
    const f = new Float32Array(W * 64);
    for (let y = 0; y < 64; y++) for (let x = 0; x < W; x++) f[y * W + x] = at(x, y);
    const bytes = new Uint8Array(f.buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    await (window as unknown as { __smokeFixtureWrite: (f: string, b: string) => Promise<void> }).__smokeFixtureWrite(file, btoa(bin));
}

/** A referência só da faixa da dobra (linhas 0–64 de 640 × 400) em duas metades independentes de `n` amostras. */
async function creaseReference(): Promise<void> {
    const scene = windowRoom();
    const pt = pathTracedScene(scene);
    const n = Number(new URLSearchParams(location.search).get('spp') ?? 4096);
    const t0 = performance.now();
    const half = async (first: number): Promise<Float32Array> =>
        (
            await renderPathTracedParallel(pt.scene, pt.camera, {
                width: W,
                height: H,
                samples: n,
                firstSample: first,
                bounces: Number(new URLSearchParams(location.search).get('ptBounces') ?? 4),
                rows: [0, 64],
            })
        ).rgb;
    const a = await half(0);
    const b = await half(n);
    const lum = (img: Float32Array) => (x: number, y: number): number => {
        const i = (y * W + x) * 3;
        return luminanceLinear(img.subarray(i, i + 3));
    };
    await saveRows('zzFogCorner-ref-dobra-a.bin', lum(a));
    await saveRows('zzFogCorner-ref-dobra-b.bin', lum(b));
    log(`zz ref-dobra (${2 * n} amostras, ${((performance.now() - t0) / 1000).toFixed(1)} s): contas ${beads(lum(a), W, 64, lum(b))}`);
}

async function main(): Promise<void> {
    if (new URLSearchParams(location.search).get('crease') !== null) {
        await creaseReference();
        log('ZZFOGCORNER SMOKE PASSED');
        return;
    }
    if (new URLSearchParams(location.search).get('ref') !== null) {
        if (new URLSearchParams(location.search).get('case') !== 'limpo') await reference('ref-nevoa', true);
        await reference('ref-limpo', false);
        log('ZZFOGCORNER SMOKE PASSED');
        return;
    }
    const only = new URLSearchParams(location.search).get('case');
    const cases: [string, boolean, boolean][] = [
        ['nevoa-gi', true, true],
        ['limpo-gi', false, true],
    ];
    for (const [n, f, g] of cases) if (only === null || only === n) await run(n, f, g);
    log('ZZFOGCORNER SMOKE PASSED');
}

main().catch((err: unknown) => log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`));
