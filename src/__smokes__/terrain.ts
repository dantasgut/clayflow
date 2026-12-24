// Spec 050 — Smoke do terreno procedural (US1). Montado pelo caminho de autoria (`terrain(...)`).
//   - aneis (SC-001): o terreno de 16 km com células de 10 cm sob a vista, num voo: em quadros do voo a malha lida de
//     volta não tem fresta (toda aresta de dentro é de dois triângulos), cobre o quadrado do último nível e tem os
//     mesmos índices; os tempos do grafo, da estrutura de raios e do desenho por quadro do voo.
//   - semente (SC-002): a mesma semente dá a mesma malha, bit a bit, em duas execuções e com o dono a 10⁶ m da origem
//     (a câmera na mesma posição relativa); outra semente dá outra.
import {
    Application,
    Camera,
    createScene,
    DirectionalLight,
    GraphGeometry,
    RayScene,
    StandardMaterial,
    terrain,
    terrainShape,
    Transform,
    type GpuFrameTimedPayload,
    type TerrainOptions,
} from 'clayflow/web';
import { nextGpuFrame, readBuffer, settle } from './support/extensionScenes';

function log(msg: string): void {
    console.log(`[terrain] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const engineErrors: string[] = [];
function check(ok: boolean, message: string): void {
    if (ok) log(`  ok: ${message}`);
    else failures.push(message);
}

interface Scene {
    readonly app: Application;
    readonly eye: Transform;
    readonly geometry: GraphGeometry;
}

async function scene(
    options: TerrainOptions,
    eye: readonly [number, number, number],
    owner: readonly [number, number, number] = [0, 0, 0],
    extra: { profiling?: boolean; rays?: boolean } = {},
): Promise<Scene> {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        ...(extra.profiling === true
            ? { profiling: 'passes' as const, profilingCapacity: 1024 }
            : {}),
    });
    app.events.on('engineError', (e) => engineErrors.push(`${e.stage}: ${e.message}`));
    const at: [number, number, number] = [eye[0] + owner[0], eye[1] + owner[1], eye[2] + owner[2]];
    const eyeOf = new Transform({
        position: [...at, 1],
        rotation: Transform.lookRotation(at, [at[0] + 10, at[1] - 3, at[2] + 4], [0, 1, 0]),
    });
    app.world.insert(new Camera({ fov: Math.PI / 3, near: 0.1, far: 40_000 }).add(eyeOf));
    app.world.insert(
        new DirectionalLight({ direction: [-0.4, -0.7, -0.3, 0], intensity: 3, castShadow: true }),
    );
    if (extra.rays === true) app.world.insert(new RayScene());
    const head = terrain(options);
    app.world.insert(
        head
            .add(new StandardMaterial({ roughness: 0.9 }))
            .add(new Transform({ position: [...owner, 1] })),
    );
    const geometry = app.world
        .resourcesOf(app.world.entityIdOfResource(head)!)
        .find((r) => r instanceof GraphGeometry) as GraphGeometry;
    await settle(app, 600);
    return { app, eye: eyeOf, geometry };
}

async function meshOf(
    s: Scene,
    shape: ReturnType<typeof terrainShape>,
): Promise<{ vertices: Float32Array; indices: Uint32Array }> {
    const series = s.app.resources.channelOf(s.geometry, 'vertices');
    const v = await readBuffer(
        s.app,
        series?.buffer(0) ?? s.app.resources.bufferOf(s.geometry, 'vertices')!,
        'terrain_vertices',
    );
    const raw = await readBuffer(
        s.app,
        s.app.resources.bufferOf(s.geometry, 'indices')!,
        'terrain_indices',
    );
    return {
        vertices: new Float32Array(v.buffer, v.byteOffset, shape.vertices * 8).slice(),
        indices: new Uint32Array(raw.buffer, raw.byteOffset, shape.triangles * 3).slice(),
    };
}

/** As arestas abertas fora do contorno, as de mais de dois triângulos e a área em planta da malha. */
function seams(
    vertices: Float32Array,
    indices: Uint32Array,
): { open: number; crowded: number; area: number; side: number } {
    const count = vertices.length / 8;
    // Vértices no mesmo ponto (bit a bit) são um só.
    const ids = new Uint32Array(count);
    const seen = new Map<string, number>();
    const words = new Uint32Array(vertices.buffer, vertices.byteOffset, vertices.length);
    for (let i = 0; i < count; i++) {
        const key = `${words[i * 8]},${words[i * 8 + 1]},${words[i * 8 + 2]}`;
        let id = seen.get(key);
        if (id === undefined) seen.set(key, (id = i));
        ids[i] = id;
    }
    let [xs, xe, zs, ze] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < count; i++) {
        xs = Math.min(xs, vertices[i * 8]!);
        xe = Math.max(xe, vertices[i * 8]!);
        zs = Math.min(zs, vertices[i * 8 + 2]!);
        ze = Math.max(ze, vertices[i * 8 + 2]!);
    }
    const rim = (i: number): boolean => {
        const [x, z] = [vertices[i * 8]!, vertices[i * 8 + 2]!];
        return x === xs || x === xe || z === zs || z === ze;
    };
    const edges = new Map<number, number>();
    let area = 0;
    for (let t = 0; t < indices.length; t += 3) {
        const [a, b, c] = [ids[indices[t]!]!, ids[indices[t + 1]!]!, ids[indices[t + 2]!]!];
        if (a === b || b === c || a === c) continue;
        area +=
            0.5
            * ((vertices[c * 8]! - vertices[a * 8]!) * (vertices[b * 8 + 2]! - vertices[a * 8 + 2]!)
                - (vertices[b * 8]! - vertices[a * 8]!)
                    * (vertices[c * 8 + 2]! - vertices[a * 8 + 2]!));
        for (const [x, y] of [
            [a, b],
            [b, c],
            [c, a],
        ] as const) {
            const key = x < y ? x * count + y : y * count + x;
            edges.set(key, (edges.get(key) ?? 0) + 1);
        }
    }
    let open = 0;
    let crowded = 0;
    for (const [key, n] of edges) {
        if (n > 2) crowded++;
        if (n === 1 && !(rim(Math.floor(key / count)) && rim(key % count))) open++;
    }
    return { open, crowded, area, side: xe - xs };
}

async function caseRings(): Promise<void> {
    log('caso aneis');
    const options: TerrainOptions = { seed: 7 };
    const shape = terrainShape(options);
    const side = shape.cells * shape.cell * 2 ** (shape.levels - 1);
    log(
        `  ${shape.levels} níveis de ${shape.cells}² células, ${shape.cell} m sob a vista, ${(side / 1000).toFixed(1)} km de lado; ${shape.vertices} vértices, ${shape.triangles} triângulos`,
    );
    const s = await scene(options, [0, 700, 0], [0, 0, 0], { profiling: true, rays: true });
    const timings: GpuFrameTimedPayload[] = [];
    s.app.events.on('gpuFrameTimed', (e) => timings.push(e));
    let first: Uint32Array | undefined;
    const FRAMES = 600;
    const SPEED = 83; // m/s (300 km/h)
    const t0 = performance.now();
    for (let frame = 0; frame < FRAMES; frame++) {
        const x = (frame + 1) * (SPEED / 60);
        s.eye.data.position = [x, 700, 0.37 * x, 1];
        s.app.step(1 / 60);
        if (frame % 20 === 19) await nextGpuFrame(s.app);
        if (frame % 200 !== 199) continue;
        const mesh = await meshOf(s, shape);
        first ??= mesh.indices;
        const same = mesh.indices.every((v, k) => v === first![k]);
        const r = seams(mesh.vertices, mesh.indices);
        log(
            `  quadro ${frame + 1} (câmera a ${x.toFixed(0)} m): ${r.open} arestas abertas, ${r.crowded} de mais de dois triângulos, área ${(r.area / 1e6).toFixed(3)} km² (esperada ${((side * side) / 1e6).toFixed(3)}), lado ${r.side.toFixed(1)} m`,
        );
        check(r.open === 0, `aneis: nenhuma fresta no quadro ${frame + 1} (${r.open})`);
        check(r.crowded === 0, `aneis: nenhuma aresta de três triângulos no quadro ${frame + 1}`);
        check(
            Math.abs(r.area - side * side) / (side * side) < 1e-5,
            `aneis: a malha cobre o quadrado do último nível no quadro ${frame + 1}`,
        );
        check(same, `aneis: os índices são os mesmos no quadro ${frame + 1}`);
    }
    const wall = (performance.now() - t0) / FRAMES;
    const last = timings.slice(-120);
    const mean = (f: (t: GpuFrameTimedPayload) => number): number =>
        last.reduce((a, t) => a + f(t), 0) / Math.max(1, last.length);
    const flows = [...new Set(last.flatMap((t) => Object.keys(t.flowsMs)))]
        .map((k) => [k, mean((t) => t.flowsMs[k] ?? 0)] as const)
        .filter(([, v]) => v >= 0.05)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k} ${v.toFixed(2)}`);
    log(
        `  voo a ${SPEED} m/s: relógio ${wall.toFixed(1)} ms/quadro (com as leituras); GPU — vão ${mean((t) => t.spanMs).toFixed(2)} ms, por estágio: ${flows.join(', ')}`,
    );
    check(Math.abs(shape.cell - 0.1) < 1e-9, 'aneis: células de 10 cm sob a vista (SC-001)');
    s.app.dispose();
}

async function caseSeed(): Promise<void> {
    log('caso semente');
    const options: TerrainOptions = { seed: 7, cells: 64, extent: 4000 };
    const shape = terrainShape(options);
    const read = async (
        o: TerrainOptions,
        owner: readonly [number, number, number],
    ): Promise<Uint32Array> => {
        const s = await scene(o, [12.3, 300, -45.6], owner);
        for (let k = 0; k < 4; k++) s.app.step(1 / 60);
        const mesh = await meshOf(s, shape);
        s.app.dispose();
        return new Uint32Array(mesh.vertices.buffer);
    };
    const differ = (a: Uint32Array, b: Uint32Array): number => {
        let n = 0;
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
        return n;
    };
    const first = await read(options, [0, 0, 0]);
    const again = await read(options, [0, 0, 0]);
    const far = await read(options, [1e6, 0, 0]);
    const other = await read({ ...options, seed: 8 }, [0, 0, 0]);
    let range = 0;
    const heights = new Float32Array(first.buffer);
    for (let i = 0; i < shape.vertices; i++) range = Math.max(range, Math.abs(heights[i * 8 + 1]!));
    log(
        `  ${shape.vertices} vértices; palavras diferentes: segunda execução ${differ(first, again)}, a 10⁶ m ${differ(first, far)}, outra semente ${differ(first, other)}; maior altura ${range.toFixed(1)} m`,
    );
    check(range > 10, `semente: o relevo tem relevo (${range.toFixed(1)} m)`);
    check(differ(first, again) === 0, 'semente: duas execuções iguais, bit a bit');
    check(differ(first, far) === 0, 'semente: a 10⁶ m da origem, igual, bit a bit (SC-002)');
    check(differ(first, other) > shape.vertices, 'semente: outra semente, outro relevo');
}

const CASES: Record<string, () => Promise<void>> = {
    aneis: caseRings,
    semente: caseSeed,
};

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && only !== name) continue;
        await run();
    }
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${failures.join(' | ')}`);
    else log('TERRAIN SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
