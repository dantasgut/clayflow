// Descartável (fora do commit): o tempo de GPU dos passes do XPBD com o pano 32 × 32 preso por dois cantos.
import { Application, createScene, GravityField, SoftBody, type GpuFrameTimedPayload } from 'clayflow/web';

function log(msg: string): void {
    console.log(`[zzXpbdCost] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

async function main(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    document.body.appendChild(canvas);
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false, profiling: 'passes' });
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    const side = 32;
    const h = 0.05;
    const position: number[] = [];
    const mass: number[] = [];
    for (let j = 0; j < side; j++)
        for (let i = 0; i < side; i++) {
            position.push((i - (side - 1) / 2) * h, 1.4, (j - (side - 1) / 2) * h);
            mass.push(j === 0 && (i === 0 || i === side - 1) ? 0 : 0.01);
        }
    const a: number[] = [];
    const b: number[] = [];
    const at = (i: number, j: number): number => j * side + i;
    for (let j = 0; j < side; j++)
        for (let i = 0; i < side; i++) {
            if (i + 1 < side) { a.push(at(i, j)); b.push(at(i + 1, j)); }
            if (j + 1 < side) { a.push(at(i, j)); b.push(at(i, j + 1)); }
            if (i + 1 < side && j + 1 < side) { a.push(at(i, j), at(i + 1, j)); b.push(at(i + 1, j + 1), at(i, j + 1)); }
        }
    app.world.insert(new SoftBody({ algorithm: 'XPBD', position, mass, edges: { a, b } }));
    await app.whenReady();
    const t: GpuFrameTimedPayload[] = [];
    app.events.on('gpuFrameTimed', (e) => t.push(e));
    for (let i = 0; i < 120; i++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 5));
    }
    await new Promise((r) => setTimeout(r, 300));
    const sums = t.filter((e) => Object.keys(e.passesMs).some((k) => k.includes('XPBD'))).slice(-60).map((e) => Object.entries(e.passesMs).filter(([k]) => k.includes('XPBD')).reduce((s, [, v]) => s + v, 0));
    sums.sort((x, y) => x - y);
    const keys = new Set(t.slice(-1).flatMap((e) => Object.keys(e.passesMs).filter((k) => k.includes('XPBD'))));
    for (const k of keys) {
        const v = t.filter((e) => e.passesMs[k] !== undefined).slice(-60).map((e) => e.passesMs[k]!).sort((x, y) => x - y);
        log(`  ${k}: ${v[v.length >> 1]?.toFixed(3)} ms`);
    }
    log(`XPBD por quadro (mediana de ${sums.length}): ${sums[sums.length >> 1]?.toFixed(3)} ms; passes ${[...keys].join(', ')}`);
    app.dispose();
    log('ZZXPBDCOST SMOKE PASSED');
}
main().catch((e: unknown) => log(`FAIL: ${String(e)}`));
