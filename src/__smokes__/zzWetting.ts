// Medida descartável (não vai para commit): a película com a física das superfícies (spec 034) — chão de concreto,
// paredes de vidro —, contra Washburn, Carrier e Furmidge.
import { Application, createScene, ParticlePhysics, SurfacePhysics } from 'clayflow/web';
import type { StagingBufferSpec } from 'clayflow/web';
import { FluidField, fieldFilmOffset } from '../elements/fields/FluidField';
import { FIELD_FILM_CELLS } from '../elements/fields/schemas';
import { filmSurfaceTerms, pinnedThickness } from '../elements/physics/wetting/wetting';
import { Atmosphere } from '../elements/physics/wetting/Atmosphere';
import { nextGpuFrame } from './support/extensionScenes';
import { waterScene, WATER_SPACING } from './support/waterScene';

const UNIT = 1e-11;
const WORDS = 6;

function log(msg: string): void {
    console.log(`[zzWetting] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

interface Cell {
    key: number;
    free: number;
    absorbed: number;
    submerged: boolean;
    surface: number;
    ny: number;
}

async function table(app: Application, field: FluidField): Promise<Map<number, Cell>> {
    const spec = app.resources.bufferOf(field, 'data')!;
    const offset = fieldFilmOffset(field.capacity) * 4;
    const bytes = FIELD_FILM_CELLS * WORDS * 4;
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: 'zz_wetting',
        byteSize: bytes,
    });
    app.core.record('zz-wetting', (frame) => frame.copy(spec, staging, bytes, offset, 0));
    app.core.submit();
    const u = new Uint32Array(await app.core.readback(staging));
    app.core.destroy(staging);
    const cells = new Map<number, Cell>();
    for (let s = 0; s < FIELD_FILM_CELLS; s++) {
        const w = WORDS * s;
        if (u[w] === 0) continue;
        cells.set(u[w]!, {
            key: u[w]!,
            free: u[w + 1]! * UNIT,
            ny: (((u[w + 2]! >> 8) & 255) << 24 >> 24) / 127,
            submerged: u[w + 3] !== 0,
            absorbed: u[w + 4]! * UNIT,
            surface: u[w + 5]!,
        });
    }
    return cells;
}

const median = (v: number[]): number => {
    const s = [...v].sort((a, b) => a - b);
    return s.length === 0 ? NaN : s[s.length >> 1]!;
};

async function main(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 90;
    document.body.appendChild(canvas);
    const app = await Application.create({ canvas, scene: createScene(), autoResize: false, captureErrors: true });
    app.events.on('engineError', (e) => log(`ERRO ${e.stage}/${e.filter}: ${e.message.slice(0, 600)}`));
    waterScene(app, {
        width: 160,
        height: 90,
        surfaces: { floor: SurfacePhysics.CONCRETE, walls: SurfacePhysics.GLASS },
    });
    await app.whenReady({ timeoutMs: 30_000 });
    const field = app.world.findResource(FluidField.schema, FluidField)!;
    const liquid = { surfaceTension: 0.072, contactAngle: 30, viscosity: 0.001, density: 1000 };
    const air = Atmosphere.defaults;
    const concrete = filmSurfaceTerms(new SurfacePhysics(SurfacePhysics.CONCRETE), liquid, air);
    const glass = filmSurfaceTerms(new SurfacePhysics(SurfacePhysics.GLASS), liquid, air);
    const vox = 0.5 * WATER_SPACING;
    const hcGlass = pinnedThickness(glass.retentionPerDensity * 1000, 9.81, vox);
    log(`esperado: concreto W ${concrete.washburn.toExponential(3)} m²/s, cap ${concrete.capacity} m; vidro h_c ${(hcGlass * 1e3).toFixed(4)} mm; evaporação ${glass.evaporation.toExponential(3)} m/s; voxel ${vox}`);
    let prev: Map<number, Cell> | undefined;
    let prevA = 0;
    for (let i = 1; i <= 300; i++) {
        app.step(1 / 60);
        await nextGpuFrame(app);
        if (i % 60 !== 0) continue;
        const cells = await table(app, field);
        const by = new Map<number, Cell[]>();
        for (const c of cells.values()) {
            const k = c.surface === 0 ? -1 : c.surface === 2 ? 1 : c.surface >= 3 ? 2 : 0;
            if (!by.has(k)) by.set(k, []);
            by.get(k)!.push(c);
        }
        const name = ['padrão', 'concreto', 'vidro', 'não resolvida'];
        const parts: string[] = [];
        for (const [k, list] of [...by.entries()].sort((a, b) => a[0] - b[0])) {
            const wet = list.filter((c) => !c.submerged && c.free > 0);
            const sub = list.filter((c) => c.submerged).length;
            const maxF = Math.max(0, ...list.map((c) => c.free));
            const maxA = Math.max(0, ...list.map((c) => c.absorbed));
            const sumF = list.reduce((a, c) => a + c.free, 0) * vox * vox * 1e6;
            const sumA = list.reduce((a, c) => a + c.absorbed, 0) * vox * vox * 1e6;
            const pinned = wet.filter((c) => c.free <= hcGlass * 1.001).length;
            parts.push(`${name[k === -1 ? 3 : k]}: ${list.length} células (à vista ${wet.length}, submersas ${sub}, presas ≤h_c ${pinned}), livre máx ${(maxF * 1e3).toFixed(4)} mm soma ${sumF.toFixed(3)} ml, absorvida máx ${(maxA * 1e3).toFixed(4)} mm soma ${sumA.toFixed(3)} ml`);
        }
        if (i === 300) {
            const ex = (by.get(0) ?? []).slice(0, 12).map((c) => {
                const k = c.key - 1;
                const v = [(k >> 20) & 1023, (k >> 10) & 1023, k & 1023].map((x) => ((x - 512 + 0.5) * vox).toFixed(3));
                return `(${v.join(',')} ny ${c.ny.toFixed(2)} s${c.surface})`;
            });
            const ys = (by.get(0) ?? []).map((c) => ((((c.key - 1) >> 10) & 1023) - 512 + 0.5) * vox);
            parts.push(`padrão: y ${Math.min(...ys).toFixed(3)}–${Math.max(...ys).toFixed(3)}; ${ex.join(' ')}`);
        }
        const floorA = Math.max(0, ...(by.get(1) ?? []).map((c) => c.absorbed));
        if (prevA > 0) {
            parts.push(`Washburn no concreto: (A² − A₀²)/Δt = ${((floorA ** 2 - prevA ** 2) / 1).toExponential(3)} m²/s (W ${concrete.washburn.toExponential(3)})`);
        }
        prevA = floorA;
        if (prev !== undefined) {
            const drops: number[] = [];
            for (const c of by.get(2) ?? []) {
                const p = prev.get(c.key);
                if (p === undefined || p.submerged || c.submerged) continue;
                if (c.free < p.free && p.free <= hcGlass * 1.001) drops.push(p.free - c.free);
            }
            parts.push(`evaporação no vidro (presas, ${drops.length}): mediana ${(median(drops)).toExponential(3)} m/s (Carrier ${glass.evaporation.toExponential(3)})`);
        }
        prev = cells;
        log(`${i / 60}s:\n    ${parts.join('\n    ')}`);
    }
    app.dispose();
    log('ZZWETTING SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
