// Spec 050 — Smoke do terreno procedural (US1). Montado pelo caminho de autoria (`terrain(...)`).
//   - aneis (SC-001): o terreno de 16 km com células de 10 cm sob a vista, num voo: em quadros do voo a malha lida de
//     volta não tem fresta (toda aresta de dentro é de dois triângulos), cobre o quadrado do último nível e tem os
//     mesmos índices; os tempos do grafo, da estrutura de raios e do desenho por quadro do voo.
//   - colisao (SC-003): doze raios para baixo (perto da vista, na transição e nos níveis de fora, em encosta) acertam o
//     terreno a menos de 1 cm da malha desenhada, e uma esfera solta fica com a superfície a um raio do centro.
//   - raios (US1-5): com o sol baixo as montanhas fazem sombra (a imagem com a sombra tem muito mais pixels escuros no
//     chão que a sem ela), a cor muda com a altura e a inclinação, e o terreno está na estrutura de raios: os raios de
//     outro grafo acertam a malha desenhada, também no quadro em que a câmera anda.
//   - rede (SC-004): a rede de água na GPU contra a referência em precisão dupla; o nível só desce ao longo dos rios; o
//     fundo do rio principal na malha desenhada só desce e está escavado.
//   - fundo: com a água doce da rede na cena, o fundo de um trecho de águas rasas visto pela água recebe a luz do sol
//     (os fótons das cáusticas miram a água perto da vista, não a caixa de 4 km da malha), parada e com a câmera andando.
//   - chao: de 6 m de altura, com o plano distante a 40 km, o chão sem nada por cima não faz sombra em si mesmo (a
//     profundidade do mapa de sombra conta da referência da página), com a câmera parada e andando.
//   - semente (SC-002): a mesma semente dá a mesma malha, bit a bit, em duas execuções e com o dono a 10⁶ m da origem
//     (a câmera na mesma posição relativa); outra semente dá outra.
import {
    Application,
    Camera,
    createScene,
    DirectionalLight,
    GraphGeometry,
    SphereGeometry,
    RayQuery,
    RayScene,
    RigidBody,
    SetGraph,
    NodeGraph,
    graphArgument,
    nodes,
    StandardMaterial,
    terrain,
    terrainMaterial,
    terrainRelief,
    terrainShape,
    Transform,
    freshWater,
    freshWaters,
    freshWaterShape,
    riverReach,
    waterNetwork,
    type GpuFrameTimedPayload,
    type RayQueryHit,
    type TerrainOptions,
} from 'clayflow/web';
import {
    accumulate,
    erodeRelief,
    fillLevels,
    FLOW_DIRECTIONS,
    receiverCell,
} from '../elements/terrain/reference/hydrology';
import { capture, nextGpuFrame, readBuffer, settle } from './support/extensionScenes';
import { writeFixture } from './support/fixtures';
import { srgbDecode } from '../elements/math/reference/color';
import { luminanceLinear, toPng } from './support/images';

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
    extra: {
        profiling?: boolean;
        rays?: boolean;
        sun?: readonly [number, number, number];
        shadow?: boolean;
        look?: readonly [number, number, number];
        populate?: (app: Application, terrainGeometry: GraphGeometry) => void;
    } = {},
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
        rotation: Transform.lookRotation(
            at,
            extra.look === undefined
                ? [at[0] + 10, at[1] - 3, at[2] + 4]
                : [extra.look[0] + owner[0], extra.look[1] + owner[1], extra.look[2] + owner[2]],
            [0, 1, 0],
        ),
    });
    app.world.insert(new Camera({ fov: Math.PI / 3, near: 0.1, far: 40_000 }).add(eyeOf));
    app.world.insert(
        new DirectionalLight({
            direction: [...(extra.sun ?? [-0.4, -0.7, -0.3]), 0],
            intensity: 3,
            castShadow: extra.shadow !== false,
        }),
    );
    if (extra.rays === true) app.world.insert(new RayScene());
    const head = terrain(options);
    const ground = new StandardMaterial({ roughness: 0.9 });
    head.add(terrainMaterial(options.water === undefined ? {} : { water: true }));
    app.world.insert(head.add(ground).add(new Transform({ position: [...owner, 1] })));
    const geometry = app.world
        .resourcesOf(app.world.entityIdOfResource(head)!)
        .find((r) => r instanceof GraphGeometry)!;
    extra.populate?.(app, geometry);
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

/** A altura da malha no ponto (x, z): o triângulo não nulo que o contém em planta, pelas baricêntricas. */
function meshHeight(vertices: Float32Array, indices: Uint32Array, x: number, z: number): number {
    for (let t = 0; t < indices.length; t += 3) {
        const [a, b, c] = [indices[t]! * 8, indices[t + 1]! * 8, indices[t + 2]! * 8];
        const [ax, az, bx, bz, cx, cz] = [
            vertices[a]!,
            vertices[a + 2]!,
            vertices[b]!,
            vertices[b + 2]!,
            vertices[c]!,
            vertices[c + 2]!,
        ];
        const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
        if (Math.abs(det) < 1e-12) continue;
        const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / det;
        const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / det;
        const w = 1 - u - v;
        if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
        return u * vertices[a + 1]! + v * vertices[b + 1]! + w * vertices[c + 1]!;
    }
    return NaN;
}

/** A menor distância do ponto `p` aos triângulos da malha. */
function meshDistance(vertices: Float32Array, indices: Uint32Array, p: readonly number[]): number {
    const sub = (a: number[], b: readonly number[]): number[] => [
        a[0]! - b[0]!,
        a[1]! - b[1]!,
        a[2]! - b[2]!,
    ];
    const dot = (a: number[], b: number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
    let best = Infinity;
    for (let t = 0; t < indices.length; t += 3) {
        const at = (k: number): number[] => {
            const o = indices[t + k]! * 8;
            return [vertices[o]!, vertices[o + 1]!, vertices[o + 2]!];
        };
        const [a, b, c] = [at(0), at(1), at(2)];
        if (Math.max(Math.abs(a[0]! - p[0]!), Math.abs(a[2]! - p[2]!)) > 2) continue;
        // O ponto mais perto do triângulo (Ericson, "Real-Time Collision Detection", 5.1.5).
        const [ab, ac, ap] = [sub(b, a), sub(c, a), sub([...p], a)];
        const [d1, d2] = [dot(ab, ap), dot(ac, ap)];
        let q: number[];
        const bp = sub([...p], b);
        const [d3, d4] = [dot(ab, bp), dot(ac, bp)];
        const cp = sub([...p], c);
        const [d5, d6] = [dot(ab, cp), dot(ac, cp)];
        const [vc, vb, va] = [d1 * d4 - d3 * d2, d5 * d2 - d1 * d6, d3 * d6 - d5 * d4];
        const along = (o: number[], d: number[], s: number): number[] => [
            o[0]! + d[0]! * s,
            o[1]! + d[1]! * s,
            o[2]! + d[2]! * s,
        ];
        if (d1 <= 0 && d2 <= 0) q = a;
        else if (d3 >= 0 && d4 <= d3) q = b;
        else if (vc <= 0 && d1 >= 0 && d3 <= 0) q = along(a, ab, d1 / (d1 - d3));
        else if (d6 >= 0 && d5 <= d6) q = c;
        else if (vb <= 0 && d2 >= 0 && d6 <= 0) q = along(a, ac, d2 / (d2 - d6));
        else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0)
            q = along(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)));
        else {
            const denom = 1 / (va + vb + vc);
            q = along(along(a, ab, vb * denom), ac, vc * denom);
        }
        best = Math.min(best, Math.hypot(...sub([...p], q)));
    }
    return best;
}

async function caseCollision(): Promise<void> {
    log('caso colisao');
    const options: TerrainOptions = {
        seed: 7,
        cells: 64,
        extent: 1500,
        layers: [
            { amplitude: 20, wavelength: 200 },
            { amplitude: 0.6, wavelength: 8 },
        ],
    };
    const shape = terrainShape(options);
    const s = await scene(options, [0, 40, 0]);
    // Perto da vista (nível 0), na transição do nível 0, e nos níveis 1, 2 e 4.
    const points: (readonly [number, number])[] = [
        [0.31, 0.17],
        [-1.23, 0.84],
        [1.77, -1.42],
        [-2.05, -2.21],
        [2.33, 1.96],
        [0.04, -2.37],
        [2.95, 0.12],
        [-0.4, 3.02],
        [4.7, -3.9],
        [-8.3, 6.1],
        [15.2, 11.7],
        [-44, 37],
    ];
    const queries = points.map(
        // De perto: a consulta por raio encosta com folga de 10⁻⁴ da distância andada (2,5 mm a 25 m).
        ([x, z]) => new RayQuery({ origin: [x, 25, z], direction: [0, -1, 0], maxDistance: 60 }),
    );
    for (const q of queries) s.app.world.insert(q);
    const RADIUS = 0.25;
    const ball = new RigidBody({
        shape: 'sphere',
        radius: RADIUS,
        mass: 1,
        position: [0.6, 30, 0.4],
    });
    s.app.world.insert(ball);
    await s.app.whenReady({ timeoutMs: 120_000 });
    for (let i = 0; i < 60; i++) {
        s.app.step(1 / 60);
        if (i % 30 === 29) await new Promise((r) => setTimeout(r, 0));
    }
    const mesh = await meshOf(s, shape);
    let worst = 0;
    let steepest = 0;
    for (let i = 0; i < points.length; i++) {
        const [x, z] = points[i]!;
        const hit = (await s.app.resources.read(queries[i]!, 'hit')) as unknown as RayQueryHit;
        const want = meshHeight(mesh.vertices, mesh.indices, x, z);
        const error = Math.abs(hit.point[1]! - want);
        worst = Math.max(worst, error);
        steepest = Math.max(steepest, Math.acos(Math.min(1, hit.normal[1]!)));
        log(
            `  (${x}, ${z}): o raio acerta a ${hit.point[1]!.toFixed(4)} m, a malha está a ${want.toFixed(4)} m (${(error * 1000).toFixed(2)} mm); normal y ${hit.normal[1]!.toFixed(3)}`,
        );
    }
    check(
        worst < 0.01,
        `colisao: o colisor a menos de 1 cm da malha desenhada (${(worst * 1000).toFixed(2)} mm; SC-003)`,
    );
    check(
        steepest > 0.1,
        `colisao: há pontos em encosta (${((steepest * 180) / Math.PI).toFixed(1)}°)`,
    );
    // A esfera: solta a 30 m, rola até parar ou não — a superfície fica a um raio do centro.
    for (let i = 0; i < 600; i++) {
        s.app.step(1 / 60);
        if (i % 30 === 29) await new Promise((r) => setTimeout(r, 0));
    }
    const body = (await s.app.resources.read(ball, 'body')) as { pos: number[] };
    const after = await meshOf(s, shape);
    const gap = meshDistance(after.vertices, after.indices, body.pos);
    log(
        `  esfera de ${RADIUS} m: centro em (${body.pos
            .slice(0, 3)
            .map((v) => v.toFixed(3))
            .join(', ')}), a ${gap.toFixed(4)} m da malha`,
    );
    check(
        Math.abs(gap - RADIUS) < 0.01,
        `colisao: a esfera pousa na malha desenhada (${((gap - RADIUS) * 1000).toFixed(2)} mm; SC-003)`,
    );
    s.app.dispose();
}

async function caseRays(): Promise<void> {
    log('caso raios');
    const options: TerrainOptions = {
        seed: 3,
        cells: 128,
        extent: 6000,
        layers: [
            { amplitude: 260, wavelength: 700 },
            { amplitude: 1.5, wavelength: 25 },
        ],
    };
    const eye: [number, number, number] = [0, 330, 0];
    const look: [number, number, number] = [300, 180, 150];
    // O sol a 12° do horizonte, de lado: as sombras dos morros caem nos vales à vista.
    const sun: [number, number, number] = [-0.3, -0.21, 0.93];
    const shot = async (shadow: boolean): Promise<ImageData> => {
        const s = await scene(options, eye, [0, 0, 0], {
            rays: true,
            sun,
            shadow,
            look,
        });
        for (let k = 0; k < 40; k++) {
            s.app.step(1 / 60);
            if (k % 10 === 9) await nextGpuFrame(s.app);
        }
        // A captura no mesmo turno do quadro (a tela é limpa depois de apresentada).
        s.app.step(1 / 60);
        const image = capture(s.app.canvas);
        if (new URLSearchParams(location.search).get('shot') === '1')
            await writeFixture(`zz-terrain-${shadow ? 'sombra' : 'luz'}.png`, await toPng(image));
        s.app.dispose();
        return image;
    };
    const lum = (d: Uint8ClampedArray, i: number): number =>
        luminanceLinear([d[i]!, d[i + 1]!, d[i + 2]!]);
    const lit = await shot(false);
    const shaded = await shot(true);
    // A metade de baixo da imagem é chão.
    let [darker, ground, green, grey] = [0, 0, 0, 0];
    for (let y = Math.floor(lit.height * 0.55); y < lit.height; y++)
        for (let x = 0; x < lit.width; x++) {
            const i = (y * lit.width + x) * 4;
            ground++;
            // Na sombra: bem mais escuro que o mesmo pixel sem a sombra.
            if (lum(shaded.data, i) < 0.9 * lum(lit.data, i)) darker++;
            const [r, g, b] = [lit.data[i]!, lit.data[i + 1]!, lit.data[i + 2]!];
            if (g > r + 6 && g > b + 6) green++;
            if (Math.max(r, g, b) - Math.min(r, g, b) < 14 && r > 40) grey++;
        }
    log(
        `  chão: ${ground} pixels; ${darker} na sombra (mais de 10 % mais escuros que sem ela); verdes ${green}, cinzentos ${grey}`,
    );
    check(
        darker > 0.05 * ground && darker < 0.9 * ground,
        `raios: as montanhas fazem sombra sobre os vales (${darker} de ${ground} pixels do chão)`,
    );
    check(
        green > 0.02 * ground && grey > 0.005 * ground,
        'raios: a cor muda com a altura e a inclinação',
    );
    // O terreno na estrutura de raios: outro grafo lança raios para baixo contra a geometria dele (`nodes.query.raycast`)
    // e fica com a altura do acerto — que tem de ser a da malha desenhada.
    let probe: GraphGeometry | undefined;
    const SIDE = 9;
    const PROBE: [number, number, number] = [3.7, 0, 2.3];
    const s = await scene(options, eye, [0, 0, 0], {
        rays: true,
        sun,
        look,
        populate: (app, terrainGeometry) => {
            probe = new GraphGeometry({
                vertexCapacity: SIDE * SIDE,
                indexCapacity: 2 * (SIDE - 1) * (SIDE - 1) * 3,
            });
            app.world.insert(
                new SetGraph({
                    graph: new NodeGraph({
                        nodes: {
                            g: nodes.set.grid.with({ resolution: [SIDE, SIDE], size: [300, 300] }),
                            p: graphArgument('position'),
                            xyz: nodes.math.split3,
                            up: nodes.math.value.with({ value: 2000 }),
                            zero: nodes.math.value.with({ value: 0 }),
                            minus: nodes.math.value.with({ value: -1 }),
                            from: nodes.math.combine3,
                            aim: nodes.math.combine3,
                            hit: nodes.query.raycast(terrainGeometry),
                            hxyz: nodes.math.split3,
                            d: nodes.set.displace.with({ scale: 1 }),
                            out: nodes.set.meshOutput,
                        },
                        links: [
                            ['p.value', 'xyz.v'],
                            ['xyz.x', 'from.x'],
                            ['up.value', 'from.y'],
                            ['xyz.z', 'from.z'],
                            ['zero.value', 'aim.x'],
                            ['minus.value', 'aim.y'],
                            ['zero.value', 'aim.z'],
                            ['from.value', 'hit.origin'],
                            ['aim.value', 'hit.direction'],
                            ['hit.position', 'hxyz.v'],
                            ['hxyz.y', 'd.height'],
                            ['g.mesh', 'd.mesh'],
                            ['d.mesh', 'out.mesh'],
                        ],
                    }),
                })
                    .add(probe)
                    .add(new StandardMaterial())
                    // Múltiplos da célula de perto: vários raios caem exatamente em vértices da malha do terreno.
                    .add(new Transform({ position: [...PROBE, 1] })),
            );
        },
    });
    const compare = async (label: string): Promise<void> => {
        const mesh = await meshOf(s, terrainShape(options));
        const series = s.app.resources.channelOf(probe!, 'vertices');
        const v = await readBuffer(
            s.app,
            series?.buffer(0) ?? s.app.resources.bufferOf(probe!, 'vertices')!,
            'terrain_probe',
        );
        let [worst, hits] = [0, 0];
        for (let k = 0; k < SIDE * SIDE; k++) {
            const [x, y, z] = [v[k * 8]!, v[k * 8 + 1]!, v[k * 8 + 2]!];
            // O grafo dos raios está deslocado de PROBE: os vértices dele são locais.
            const want = meshHeight(mesh.vertices, mesh.indices, x + PROBE[0], z + PROBE[2]);
            if (y < -1e5) continue;
            hits++;
            worst = Math.max(worst, Math.abs(y - want));
        }
        log(
            `  ${label}: ${hits} de ${SIDE * SIDE} raios acertam o terreno; maior diferença para a malha ${worst.toExponential(2)} m`,
        );
        // Os raios são verticais e vários caem exatamente em vértices da malha: nenhum pode passar.
        check(hits === SIDE * SIDE, `raios (${label}): os raios acertam o terreno (${hits})`);
        check(
            worst < 0.02,
            `raios (${label}): o acerto é a malha desenhada (${worst.toExponential(2)} m)`,
        );
    };
    for (let k = 0; k < 30; k++) s.app.step(1 / 60);
    await compare('câmera parada');
    // A câmera anda 80 m: a malha muda de lugar e a estrutura de raios a acompanha no mesmo quadro.
    s.eye.data.position = [eye[0] + 80, eye[1], eye[2] + 35, 1];
    s.app.step(1 / 60);
    await compare('câmera movida, no mesmo quadro');
    s.app.dispose();
}

/**
 * A rede de água (spec 050, US2; SC-004): um relevo de 2,9 km com a rede calculada na GPU (96² células) contra a
 * referência em precisão dupla com as mesmas contas, a partir do relevo lido de volta; a água que sai pelas saídas é a
 * chuva de todo o domínio; ao longo dos receptores o nível só desce; e na malha desenhada o fundo do rio principal só
 * desce (com a tolerância de uma célula) e fica abaixo do relevo sem a água.
 */
// Um corpo entra na cena com ela rodando: a estrutura de raios ganha mais uma hierarquia e o buffer dos parâmetros da
// construção é realocado. Os programas de cópia das malhas que já estavam ficavam ligados ao buffer antigo, e a GPU
// recusava o quadro inteiro (a tela preta da cena `lago-de-montanha` quando a pedra era solta).
async function caseEntry(): Promise<void> {
    log('caso entrada');
    const base: TerrainOptions = {
        seed: 7,
        cells: 64,
        extent: 4000,
        nearResolution: 0.5,
        layers: [
            { amplitude: 140, wavelength: 1500, octaves: 5 },
            { amplitude: 1.5, wavelength: 40, octaves: 4 },
        ],
    };
    const network = waterNetwork(terrainRelief(base), {
        resolution: 96,
        extent: 2850,
        seaLevel: -25,
        rain: 40,
    });
    const s = await scene({ ...base, water: network }, [0, 200, 0], [0, 0, 0], {
        rays: true,
        populate: (app) => {
            app.world.insert(network);
            const reach = riverReach(network, base, { resolution: [64, 64], cell: 0.5 });
            app.world.insert(reach.water);
            app.world.insert(
                reach.surface
                    .add(new StandardMaterial())
                    .add(freshWater())
                    .add(new Transform({ position: [...reach.water.center, 1] })),
            );
            app.world.insert(
                freshWaters(network, { cells: 64, nearResolution: 0.5, extent: 4000 })
                    .add(new StandardMaterial())
                    .add(freshWater())
                    .add(new Transform()),
            );
        },
    });
    const run = async (frames: number): Promise<void> => {
        for (let f = 0; f < frames; f++) {
            s.app.step(1 / 60);
            if (f % 10 === 9) await nextGpuFrame(s.app);
        }
    };
    await run(60);
    const before = engineErrors.length;
    // Mais duas malhas: a quinta hierarquia passa da capacidade dos parâmetros (4 regiões).
    for (const x of [0, 2])
        s.app.world.insert(
            new RigidBody({ shape: 'sphere', radius: 0.5, mass: 100, position: [x, 190, 4] })
                .add(new SphereGeometry({ radius: 0.5 }))
                .add(new StandardMaterial()),
        );
    await run(40);
    log(
        `  erros da GPU: ${before} antes e ${engineErrors.length - before} depois de os corpos entrarem`,
    );
    check(
        engineErrors.length === 0,
        'entrada: um corpo entra na cena com terreno, rio, água doce e raios sem erro da GPU',
    );
    s.app.dispose();
}

async function caseNetwork(): Promise<void> {
    log('caso rede');
    const N = 96;
    const base: TerrainOptions = {
        seed: 7,
        cells: 64,
        extent: 4000,
        nearResolution: 0.5,
        layers: [
            { amplitude: 140, wavelength: 1500, octaves: 5 },
            { amplitude: 1.5, wavelength: 40, octaves: 4 },
        ],
    };
    const settings = {
        resolution: N,
        extent: 2850,
        seaLevel: -25,
        // Chuva de 40 m por ano: no domínio pequeno do teste os rios chegam a metros de largura.
        rain: 40,
        steepness: 0.01,
        riverFlow: 0.5,
        passesPerFrame: 128,
        // Uma nascente de 2 m³/s num ponto do domínio.
        springs: [{ at: [400, -300] as const, flow: 2 }],
    };
    const network = waterNetwork(terrainRelief(base), settings);
    const options: TerrainOptions = { ...base, water: network };
    // A água doce: a superfície dos rios e dos lagos da rede.
    const freshOptions = { cells: 64, nearResolution: 0.5, extent: 4000 };
    const fresh = freshWaters(network, freshOptions);
    let freshGeometry: GraphGeometry | undefined;
    const s = await scene(options, [0, 400, 0], [0, 0, 0], {
        rays: new URLSearchParams(location.search).get('rays') !== '0',
        populate: (app) => {
            app.world.insert(network);
            app.world.insert(
                fresh.add(new StandardMaterial()).add(freshWater()).add(new Transform()),
            );
            freshGeometry = app.world
                .resourcesOf(app.world.entityIdOfResource(fresh)!)
                .find((r) => r instanceof GraphGeometry);
        },
    });
    let frames = 0;
    while (!network.ready && frames < 600) {
        s.app.step(1 / 60);
        frames++;
        if (frames % 10 === 0) await nextGpuFrame(s.app);
    }
    log(
        `  a rede ficou pronta em ${frames} quadros (${settings.passesPerFrame} passadas por quadro no máximo)`,
    );
    check(network.ready, 'rede: calculada em menos de 600 quadros');
    await nextGpuFrame(s.app);
    const raw = await readBuffer(
        s.app,
        s.app.resources.bufferOf(network, 'field')!,
        'water_network',
    );
    const field = new Float32Array(raw.buffer, raw.byteOffset, 8 * N * N);
    const at = (i: number, k: number): number => field[8 * i + k]!;
    const cell = network.cell;
    const ground = Float64Array.from({ length: N * N }, (_, i) => at(i, 4));
    const grid = { width: N, height: N, cell, ground };
    const law = { steepness: settings.steepness, concavity: 0.5, limit: 1.4 };
    const reference = erodeRelief(grid, {
        seaLevel: settings.seaLevel,
        rain: network.rainRate,
        minSlope: 1e-5,
        law,
        talus: 0.7,
    });
    log(
        `  referência: passadas até nada mudar — ${reference.passes.join(', ')} (a GPU faz ${4 * N} por etapa)`,
    );
    check(
        Math.max(...reference.passes) < 4 * N,
        'rede: as passadas da GPU cobrem as que a referência precisou',
    );
    // O chão escavado contra a referência inteira. Onde o plano de um lago dá o mesmo declive para duas vizinhas, o
    // receptor é decidido pelo arredondamento (f32 aqui, f64 lá): a árvore dos rios muda ali, e com ela a vazão e o
    // perfil rio acima — a comparação inteira vale para a maior parte das células; as contas de cada etapa são
    // conferidas a seguir com o que a GPU gravou.
    const bed = Float64Array.from({ length: N * N }, (_, i) => at(i, 0));
    const receivers = Int32Array.from({ length: N * N }, (_, i) => Math.round(at(i, 3)));
    let [close, same, out, rises, carved, lakes, rivers, steep, loose, top] = [
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ];
    const refill = fillLevels(grid, bed, settings.seaLevel, 1e-5).level;
    let [levelWorst, flowWorst] = [0, 0];
    const runoff = new Float64Array(N * N).fill(network.rainRate * cell * cell);
    {
        // A nascente na célula que a contém.
        const [sx, sz] = [
            Math.ceil((400 + 0.5 * settings.extent) / cell - 0.5),
            Math.ceil((-300 + 0.5 * settings.extent) / cell - 0.5),
        ];
        runoff[sz * N + sx] = runoff[sz * N + sx]! + 2;
    }
    const reflow = accumulate(grid, receivers, runoff).flow;
    for (let i = 0; i < N * N; i++) {
        if (Math.abs(at(i, 0) - reference.bed[i]!) < 0.05) close++;
        if (receivers[i] === reference.receiver[i]) same++;
        levelWorst = Math.max(levelWorst, Math.abs(at(i, 1) - refill[i]!));
        flowWorst = Math.max(flowWorst, Math.abs(at(i, 2) - reflow[i]!) / reflow[i]!);
        if (at(i, 0) > ground[i]! + 1e-4) loose++;
        if (at(i, 0) < ground[i]! - 0.5) carved++;
        if (at(i, 1) - at(i, 0) > 0.3 && at(i, 1) > settings.seaLevel + 1e-3) lakes++;
        if (at(i, 2) >= settings.riverFlow) rivers++;
        const [x, y] = [i % N, Math.floor(i / N)];
        for (const [dx, dy] of FLOW_DIRECTIONS) {
            const [nx, ny] = [x + dx, y + dy];
            if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
            if (at(i, 0) - at(ny * N + nx, 0) > 0.7 * cell * Math.hypot(dx, dy) + 1e-3) steep++;
        }
        const to = receivers[i]!;
        if (to < 0) {
            out += at(i, 2);
            continue;
        }
        const next = receiverCell(grid, i, to);
        if (at(next, 1) >= at(i, 1)) rises++;
        if (at(i, 2) > at(top, 2)) top = i;
    }
    // A água que entra: a chuva de todo o domínio e a nascente.
    const rain = network.rainRate * cell * cell * N * N + 2;
    log(
        `  contra a referência inteira: ${close} de ${N * N} células com o chão a menos de 5 cm, ${same} receptores iguais`,
    );
    log(
        `  as etapas com o que a GPU gravou: o nível a ${levelWorst.toExponential(2)} m do enchimento do chão dela; a vazão a ${flowWorst.toExponential(2)} (relativo) da acumulada pelos receptores dela; ${loose} células acima do relevo, ${steep} encostas além do talude`,
    );
    log(
        `  ${carved} células escavadas mais de 0,5 m, ${lakes} de lago, ${rivers} de rio; a água que sai ${out.toExponential(4)} m³/s (a chuva: ${rain.toExponential(4)}); o nível sobe em ${rises} células`,
    );
    check(
        close > 0.5 * N * N,
        `rede: o chão escavado é o da referência na maior parte do domínio (${close} de ${N * N})`,
    );
    check(levelWorst < 5e-3, 'rede: o nível da água é o do enchimento do chão escavado');
    check(flowWorst < 1e-3, 'rede: a vazão é a acumulada ao longo dos receptores');
    check(loose === 0 && steep === 0, 'rede: o chão escavado não passa do relevo nem do talude');
    check(Math.abs(out - rain) / rain < 1e-3, 'rede: a água que sai é a chuva de todo o domínio');
    check(rises === 0, 'rede: o nível da água só desce ao longo dos receptores (SC-004)');
    check(carved > N * N * 0.03 && rivers > 30, 'rede: a água escavou vales e há rios');
    // O rio principal: da célula de maior vazão fora das saídas, rio acima pelo doador de maior vazão.
    const donor = (here: number): number => {
        const [x, y] = [here % N, Math.floor(here / N)];
        let best = -1;
        FLOW_DIRECTIONS.forEach(([dx, dy], d) => {
            const j = (y + dy) * N + x + dx;
            if (x + dx < 1 || y + dy < 1 || x + dx >= N - 1 || y + dy >= N - 1) return;
            if (receivers[j] !== (d + 4) % 8) return;
            if (best < 0 || at(j, 2) > at(best, 2)) best = j;
        });
        return best;
    };
    // Rio acima até sair do lago ou do mar junto à foz, e mais quatro células de rio corrente.
    const running = (i: number): boolean =>
        at(i, 1) - at(i, 0) <= 0.3 && at(i, 1) > settings.seaLevel;
    const path: number[] = [];
    for (let here = top; here >= 0 && path.length < 5; here = donor(here)) {
        if (at(here, 2) < settings.riverFlow) break;
        if (!running(here) || !running(receiverCell(grid, here, receivers[here]!))) {
            path.length = 0;
            continue;
        }
        path.unshift(here);
    }
    check(
        path.length === 5,
        `rede: o rio principal tem trecho corrente para conferir (${path.length} células)`,
    );
    const center = (i: number): [number, number] => [
        -0.5 * settings.extent + (i % N) * cell,
        -0.5 * settings.extent + Math.floor(i / N) * cell,
    ];
    const [d0, c0, r0] = [path[1]!, path[2]!, path[3]!];
    const middle = center(c0);
    // A câmera sobre a célula do meio do trecho: os níveis finos da malha ficam sobre o rio.
    s.eye.data.position = [middle[0], at(c0, 0) + 30, middle[1], 1];
    for (let k = 0; k < 6; k++) {
        s.app.step(1 / 60);
        await nextGpuFrame(s.app);
    }
    const mesh = await meshOf(s, terrainShape(options));
    // A curva do rio pela célula do meio: do meio do caminho da doadora ao meio do caminho do receptor.
    const mid = (a: [number, number], b: [number, number]): [number, number] => [
        0.5 * (a[0] + b[0]),
        0.5 * (a[1] + b[1]),
    ];
    const [p0, p1, p2] = [mid(center(d0), center(c0)), center(c0), mid(center(c0), center(r0))];
    const [l0, l1, l2] = [0.5 * (at(d0, 1) + at(c0, 1)), at(c0, 1), 0.5 * (at(c0, 1) + at(r0, 1))];
    const surface = await meshOf(
        { app: s.app, eye: s.eye, geometry: freshGeometry! },
        freshWaterShape(network, freshOptions),
    );
    let [afloat, dry] = [0, false];
    let [climb, above, deepest, before] = [0, 0, 0, Infinity];
    const profile: string[] = [];
    for (let k = 0; k <= 16; k++) {
        const t = k / 16;
        const q = (a: number, b: number, c: number): number =>
            (1 - t) * ((1 - t) * a + t * b) + t * ((1 - t) * b + t * c);
        const [x, z] = [q(p0[0], p1[0], p2[0]), q(p0[1], p1[1], p2[1])];
        const h = meshHeight(mesh.vertices, mesh.indices, x, z);
        const level = q(l0, l1, l2);
        // A superfície da água doce sobre a curva: no nível do rio.
        afloat = Math.max(
            afloat,
            Math.abs(meshHeight(surface.vertices, surface.indices, x, z) - level),
        );
        if (k % 4 === 0) profile.push(`${h.toFixed(2)} (${level.toFixed(2)})`);
        climb = Math.max(climb, h - before);
        before = Math.min(before, h);
        if (h > level - 0.02) above++;
        deepest = Math.max(deepest, level - h);
    }
    const flowHere = at(c0, 2);
    log(
        `  o rio na célula sob a câmera (${flowHere.toFixed(2)} m³/s: leito de ${(7 * Math.sqrt(flowHere)).toFixed(1)} m de largura e ${(0.6 * flowHere ** 0.36).toFixed(2)} m de fundo): o fundo na malha (o nível da água) ao longo da curva — ${profile.join(', ')}`,
    );
    log(
        `  o fundo sobe no máximo ${climb.toExponential(2)} m ao longo da curva; ${above} de 17 pontos sem leito; a maior profundidade ${deepest.toFixed(2)} m`,
    );
    check(
        climb < 0.03,
        `rede: o fundo do rio na malha só desce (${climb.toExponential(2)} m; SC-004)`,
    );
    check(above === 0, 'rede: o leito está escavado abaixo do nível da água ao longo da curva');
    check(
        Math.abs(deepest - 0.6 * flowHere ** 0.36) < 0.1,
        'rede: a profundidade do leito é a da vazão',
    );
    // A 60 m do rio, de lado: a superfície da água está debaixo do chão.
    {
        const [tx, tz] = [p2[0] - p0[0], p2[1] - p0[1]];
        const run = Math.hypot(tx, tz);
        const [x, z] = [p1[0] - (tz / run) * 60, p1[1] + (tx / run) * 60];
        // Longe do rio a malha da água não existe (os vértices sem água saem dela): nenhum triângulo sobre o ponto.
        dry = Number.isNaN(meshHeight(surface.vertices, surface.indices, x, z));
    }
    log(
        `  a água doce: a superfície a ${afloat.toExponential(2)} m do nível do rio ao longo da curva; a 60 m do rio, ${dry ? 'não há malha de água' : 'há malha de água'}`,
    );
    check(afloat < 0.02, 'rede: a superfície da água do rio está no nível dele');
    check(dry, 'rede: longe do rio não há malha de água');
    // O trecho do rio como águas rasas: o chão do relevo com o leito, a água no nível da rede, o nível imposto na borda.
    {
        const [RN, RC] = [96, 0.5];
        const reach = riverReach(network, base, {
            center: [middle[0], middle[1]],
            resolution: [RN, RN],
            cell: RC,
            stepsPerFrame: 2,
        });
        s.app.world.insert(reach.water);
        s.app.world.insert(
            reach.surface
                .add(new StandardMaterial())
                .add(freshWater())
                .add(new Transform({ position: [...reach.water.center, 1] })),
        );
        await s.app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 900; k++) {
            s.app.step(1 / 60);
            if (k % 20 === 19) await nextGpuFrame(s.app);
        }
        await nextGpuFrame(s.app);
        const read = async (id: string): Promise<Float32Array> => {
            const raw = await readBuffer(
                s.app,
                s.app.resources.bufferOf(reach.water, id)!,
                `reach_${id}`,
            );
            return new Float32Array(raw.buffer, raw.byteOffset, 4 * RN * RN).slice();
        };
        const [state, bedOf] = [await read('state'), await read('ground')];
        const mid = Math.floor(RN / 2) * RN + Math.floor(RN / 2);
        // A correnteza no meio do domínio, ao longo do rio (da curva: de p0 para p2).
        const [tx, tz] = [p2[0] - p0[0], p2[1] - p0[1]];
        const run = Math.hypot(tx, tz);
        const along =
            (0.5 * (state[4 * mid + 1]! + state[4 * (mid + 1) + 1]!) * tx
                + 0.5 * (state[4 * mid + 2]! + state[4 * (mid + RN) + 2]!) * tz)
            / run;
        let [deepest, flooded, wet] = [0, 0, 0];
        for (let k = 0; k < RN * RN; k++) {
            const h = state[4 * k]!;
            deepest = Math.max(deepest, h);
            if (h > 1e-3) wet++;
            // Água parada 1 m acima do nível do rio: não pode haver.
            if (h > 0.05 && bedOf[4 * k]! > l1 + 1) flooded++;
        }
        const level = bedOf[4 * mid]! + state[4 * mid]!;
        log(
            `  o trecho em águas rasas (${RN}² células de ${RC} m, ${reach.water.stepped} passos): no meio ${state[4 * mid]!.toFixed(2)} m de fundo, a superfície em ${level.toFixed(2)} m (o nível da rede: ${l1.toFixed(2)}), a correnteza ${along.toFixed(2)} m/s rio abaixo; ${wet} células molhadas, a mais funda ${deepest.toFixed(2)} m, ${flooded} com água 1 m acima do rio`,
        );
        check(reach.water.stepped > 1000, 'trecho: as águas rasas avançam sobre o relevo');
        check(
            state[4 * mid]! > 0.1 && Math.abs(level - l1) < 0.5,
            'trecho: o rio tem água no leito, perto do nível da rede',
        );
        check(along > 0.05, `trecho: a água corre rio abaixo (${along.toFixed(2)} m/s)`);
        check(flooded === 0 && deepest < 5, 'trecho: a água fica no leito');
    }
    if (new URLSearchParams(location.search).get('shot') === '1') {
        s.eye.data.position = [middle[0] - 60, at(c0, 0) + 45, middle[1] - 60, 1];
        s.eye.data.rotation = Transform.lookRotation(
            [middle[0] - 60, at(c0, 0) + 45, middle[1] - 60],
            [middle[0], at(c0, 0), middle[1]],
            [0, 1, 0],
        );
        for (let k = 0; k < 8; k++) {
            s.app.step(1 / 60);
            await nextGpuFrame(s.app);
        }
        s.app.step(1 / 60);
        await writeFixture('zz-terrain-rede.png', await toPng(capture(s.app.canvas)));
    }
    s.app.dispose();
}

/**
 * O fundo visto pela água de um trecho de águas rasas numa cena que também tem a água doce da rede (spec 050): a luz
 * das fontes chega ao fundo debaixo de uma malha de água pelos fótons das cáusticas, e os fótons miravam a caixa
 * inteira de cada malha de água — com a malha da água doce do relevo (4 km) na cena, nenhum chegava ao trecho e a âncora
 * do hash ficava a centenas de metros dele: o fundo saía quase preto (8 % do chão seco ao lado, o mesmo que sem
 * cáusticas; 31 % sem a água doce). De 6 m de altura, olhando para baixo: a luminância do fundo pela água contra a do
 * chão seco ao lado, parada e com a câmera andando 8 m (a âncora do hash não recomeça a cada poucos metros).
 * `fresh=0`: sem a água doce (a medida de comparação). `shot=1` grava a imagem.
 */
async function caseBed(): Promise<void> {
    log('caso fundo');
    const query = new URLSearchParams(location.search);
    const withFresh = query.get('fresh') !== '0';
    const N = 96;
    const base: TerrainOptions = {
        seed: 7,
        cells: 64,
        extent: 4000,
        nearResolution: 0.5,
        layers: [
            { amplitude: 140, wavelength: 1500, octaves: 5 },
            { amplitude: 1.5, wavelength: 40, octaves: 4 },
        ],
    };
    const settings = { resolution: N, extent: 2850, seaLevel: -25, rain: 40, passesPerFrame: 128 };
    const network = waterNetwork(terrainRelief(base), settings);
    const s = await scene({ ...base, water: network }, [0, 400, 0], [0, 0, 0], {
        rays: true,
        populate: (app) => {
            app.world.insert(network);
        },
    });
    let frames = 0;
    while (!network.ready && frames < 600) {
        s.app.step(1 / 60);
        frames++;
        if (frames % 10 === 0) await nextGpuFrame(s.app);
    }
    check(network.ready, 'fundo: a rede calculada em menos de 600 quadros');
    await nextGpuFrame(s.app);
    const raw = await readBuffer(
        s.app,
        s.app.resources.bufferOf(network, 'field')!,
        'water_network',
    );
    const field = new Float32Array(raw.buffer, raw.byteOffset, 8 * N * N);
    const at = (i: number, k: number): number => field[8 * i + k]!;
    // A célula de rio corrente (fora do mar e dos lagos) de maior vazão, longe da borda.
    let top = -1;
    for (let i = 0; i < N * N; i++) {
        const [x, y] = [i % N, Math.floor(i / N)];
        if (x < 4 || y < 4 || x >= N - 4 || y >= N - 4) continue;
        if (at(i, 1) - at(i, 0) > 0.3 || at(i, 1) <= settings.seaLevel + 0.5) continue;
        if (top < 0 || at(i, 2) > at(top, 2)) top = i;
    }
    const middle: [number, number] = [
        -0.5 * settings.extent + (top % N) * network.cell,
        -0.5 * settings.extent + Math.floor(top / N) * network.cell,
    ];
    const [RN, RC] = [96, 0.5];
    const reach = riverReach(network, base, {
        center: [middle[0], middle[1]],
        resolution: [RN, RN],
        cell: RC,
        stepsPerFrame: 2,
    });
    s.app.world.insert(reach.water);
    // As transformações das duas malhas de água: a medida da luz pela água as tira de cima do leito e as repõe.
    const reachAt = new Transform({ position: [...reach.water.center, 1] });
    const freshAt = new Transform();
    s.app.world.insert(reach.surface.add(new StandardMaterial()).add(freshWater()).add(reachAt));
    if (withFresh)
        s.app.world.insert(
            freshWaters(network, { cells: 64, nearResolution: 0.5, extent: 4000, skip: reach.box })
                .add(new StandardMaterial())
                .add(freshWater())
                .add(freshAt),
        );
    s.eye.data.position = [middle[0], at(top, 1) + 30, middle[1], 1];
    await s.app.whenReady({ timeoutMs: 120_000 });
    // A água do trecho assenta.
    for (let k = 0; k < 600; k++) {
        s.app.step(1 / 60);
        if (k % 20 === 19) await nextGpuFrame(s.app);
    }
    await nextGpuFrame(s.app);
    const read = async (id: string): Promise<Float32Array> => {
        const bytes = await readBuffer(
            s.app,
            s.app.resources.bufferOf(reach.water, id)!,
            `reach_${id}`,
        );
        return new Float32Array(bytes.buffer, bytes.byteOffset, 4 * RN * RN).slice();
    };
    const [state, bedOf] = [await read('state'), await read('ground')];
    const depth = (i: number, j: number): number => state[4 * (j * RN + i)]!;
    // A célula com 0,5 m de água ou mais e chão seco a 3 m, a mais perto do meio do domínio; `side`: para onde fica o seco.
    let [bi, bj, bd] = [-1, -1, Infinity];
    let side: readonly [number, number] = [1, 0];
    for (let j = 12; j < RN - 12; j++)
        for (let i = 12; i < RN - 12; i++) {
            if (depth(i, j) < 0.5) continue;
            const d = Math.hypot(i - RN / 2, j - RN / 2);
            if (d >= bd) continue;
            for (const to of [
                [1, 0],
                [-1, 0],
                [0, 1],
                [0, -1],
            ] as const)
                if (depth(i + 6 * to[0], j + 6 * to[1]) < 1e-3) [bi, bj, bd, side] = [i, j, d, to];
        }
    check(bi >= 0, 'fundo: há água de 0,5 m ao lado de chão seco no trecho');
    if (bi < 0) {
        s.app.dispose();
        return;
    }
    const c = reach.water.center;
    const origin: [number, number] = [c[0] - 0.5 * (RN - 1) * RC, c[2] - 0.5 * (RN - 1) * RC];
    const level = bedOf[4 * (bj * RN + bi)]! + depth(bi, bj);
    const H = 6;
    // A câmera a `H` do nível da água sobre (x, z), olhando para baixo: +x do mundo à direita da tela, −z para cima.
    const place = (x: number, z: number): void => {
        s.eye.data.position = [x, level + H, z, 1];
        s.eye.data.rotation = Transform.lookRotation([x, level + H, z], [x, level, z], [0, 0, -1]);
    };
    // A luminância linear média dos pixels sobre a água (0,3 m ou mais nas células em volta) e sobre o chão seco: cada
    // pixel no plano da água dá a célula do trecho sob ele.
    const measure = (
        img: ImageData,
        x0: number,
        z0: number,
    ): { wet: number; dry: number; wetPixels: number; dryPixels: number } => {
        const [W, Hh] = [img.width, img.height];
        const tan = Math.tan(Math.PI / 6);
        const sums = { wet: [0, 0], dry: [0, 0] };
        for (let py = 0; py < Hh; py++)
            for (let px = 0; px < W; px++) {
                const x = x0 + (((px + 0.5) / W) * 2 - 1) * H * tan * (W / Hh);
                const z = z0 - (1 - ((py + 0.5) / Hh) * 2) * H * tan;
                const [i, j] = [Math.round((x - origin[0]) / RC), Math.round((z - origin[1]) / RC)];
                if (i < 3 || j < 3 || i >= RN - 3 || j >= RN - 3) continue;
                let [wet, dry] = [true, true];
                for (let dj = -2; dj <= 2; dj++)
                    for (let di = -2; di <= 2; di++) {
                        const h = depth(i + di, j + dj);
                        wet = wet && h > 0.3;
                        dry = dry && h < 1e-3;
                    }
                const into = wet ? sums.wet : dry ? sums.dry : undefined;
                if (into === undefined) continue;
                const k = 4 * (py * W + px);
                into[0] =
                    into[0]!
                    + luminanceLinear([0, 1, 2].map((q) => (img.data[k + q]! / 255) ** 2.2));
                into[1] = into[1]! + 1;
            }
        return {
            wet: sums.wet[0]! / Math.max(sums.wet[1]!, 1),
            dry: sums.dry[0]! / Math.max(sums.dry[1]!, 1),
            wetPixels: sums.wet[1]!,
            dryPixels: sums.dry[1]!,
        };
    };
    const [wx, wz] = [origin[0] + bi * RC, origin[1] + bj * RC];
    place(wx, wz);
    for (let k = 0; k < 60; k++) {
        s.app.step(1 / 60);
        await nextGpuFrame(s.app);
    }
    // A captura no mesmo turno do quadro (a tela é limpa depois de apresentada).
    s.app.step(1 / 60);
    const img = capture(s.app.canvas);
    const still = measure(img, wx, wz);
    log(
        `  ${withFresh ? 'com' : 'sem'} a água doce da rede, ${depth(bi, bj).toFixed(2)} m de água sob a câmera: a água ${still.wet.toFixed(4)} (${still.wetPixels} pixels), o chão seco ${still.dry.toFixed(4)} (${still.dryPixels} pixels); razão ${(still.wet / still.dry).toFixed(3)}`,
    );
    check(
        still.wetPixels > 5000 && still.dryPixels > 5000,
        'fundo: a imagem tem água e chão seco para medir',
    );
    check(
        still.wet > 0.2 * still.dry,
        `fundo: o fundo debaixo da água do trecho recebe a luz do sol (${(still.wet / still.dry).toFixed(3)} do chão seco)`,
    );
    if (query.get('shot') === '1')
        await writeFixture(`zz-terrain-fundo-${withFresh ? 1 : 0}.png`, await toPng(img));
    // A câmera anda 8 m para longe da margem, 20 cm por quadro: a luz do fundo não some no caminho.
    let [lowest, drop, measured] = [Infinity, Infinity, 0];
    let before = still.wet;
    for (let k = 1; k <= 40; k++) {
        const [x, z] = [wx - side[0] * 0.2 * k, wz - side[1] * 0.2 * k];
        place(x, z);
        await nextGpuFrame(s.app);
        s.app.step(1 / 60);
        const now = measure(capture(s.app.canvas), x, z);
        if (now.wetPixels < 5000) continue;
        measured++;
        lowest = Math.min(lowest, now.wet);
        drop = Math.min(drop, now.wet / before);
        before = now.wet;
    }
    log(
        `  a câmera andando 8 m: ${measured} de 40 quadros com água para medir; a água no mínimo ${lowest.toFixed(4)} (${(lowest / still.dry).toFixed(3)} do chão seco); de um quadro para o seguinte cai no máximo a ${drop.toFixed(3)}`,
    );
    check(measured >= 20, `fundo: a água segue à vista com a câmera andando (${measured} quadros)`);
    check(
        lowest > 0.15 * still.dry,
        `fundo: a luz do fundo não some com a câmera andando (${(lowest / still.dry).toFixed(3)} do chão seco no mínimo)`,
    );

    // ── A luz do sol pela água em linha reta (spec 050) ─────────────────────────────────────────────────────────────
    // O leito debaixo da malha de água recebe o sol com a perda da travessia (1 − Fresnel na interface e Beer–Lambert
    // pelo caminho na água); onde há fótons das cáusticas, eles corrigem a linha reta sem somar luz. A medida é a parte
    // do sol na imagem (com o sol menos sem ele), em valores lineares (o operador de tons linear), nos mesmos pixels com
    // a água e com as malhas de água tiradas de cima do leito: a razão é a perda da travessia, sem a cor do chão.
    const renderer = s.app.defaults.renderer;
    const caustics = renderer.causticsResource;
    const sun = [...s.app.world.allRecords()]
        .flatMap((record) => record.resources)
        .find((r): r is DirectionalLight => r instanceof DirectionalLight)!;
    const sunIntensity = sun.data.intensity;
    renderer.output.data.operator = 'linear';
    const hasCaustics = s.app.world.entityIdOfResource(caustics) !== undefined;
    check(hasCaustics, 'fundo: a cena tem as cáusticas (a malha de água as traz)');
    const [W, Hh] = [s.app.canvas.width, s.app.canvas.height];
    const tanHalf = Math.tan(Math.PI / 6);
    type V3 = [number, number, number];
    const cross = (a: V3, b: V3): V3 => [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ];
    const unit = (a: V3): V3 => {
        const l = Math.hypot(a[0], a[1], a[2]);
        return [a[0] / l, a[1] / l, a[2] / l];
    };
    const sunDir = unit([-0.4, -0.7, -0.3]);
    const SUN_GLINT_COS = Math.cos((8 * Math.PI) / 180);
    /** Os pixels sobre a água (com a profundidade e o cosseno da vista com a vertical) e sobre o chão seco. */
    const classify = (
        eye: V3,
        target: V3,
        up: V3,
    ): { wet: { k: number; d: number; cosV: number }[]; dry: number[] } => {
        s.eye.data.position = [...eye, 1];
        s.eye.data.rotation = Transform.lookRotation(eye, target, up);
        const f = unit([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
        const r = unit(cross(f, up));
        const u = cross(r, f);
        const out = { wet: [] as { k: number; d: number; cosV: number }[], dry: [] as number[] };
        for (let py = 0; py < Hh; py++)
            for (let px = 0; px < W; px++) {
                const [nx, ny] = [
                    (((px + 0.5) / W) * 2 - 1) * tanHalf * (W / Hh),
                    (1 - ((py + 0.5) / Hh) * 2) * tanHalf,
                ];
                const dir = unit([
                    f[0] + r[0] * nx + u[0] * ny,
                    f[1] + r[1] * nx + u[1] * ny,
                    f[2] + r[2] * nx + u[2] * ny,
                ]);
                if (dir[1] > -1e-3) continue;
                const t = (level - eye[1]) / dir[1];
                const [x, z] = [eye[0] + dir[0] * t, eye[2] + dir[2] * t];
                const [i, j] = [Math.round((x - origin[0]) / RC), Math.round((z - origin[1]) / RC)];
                if (i < 3 || j < 3 || i >= RN - 3 || j >= RN - 3) continue;
                let [wet, dry] = [true, true];
                for (let dj = -2; dj <= 2; dj++)
                    for (let di = -2; di <= 2; di++) {
                        const h = depth(i + di, j + dj);
                        wet = wet && h > 0.3;
                        dry = dry && h < 1e-3;
                    }
                // O reflexo do sol na superfície da água (a vista espelhada no plano dela a menos de 8° do sol) é luz
                // do sol que não passou pelo leito: fica fora da medida (o lobo da interface e a reconstrução o abrem
                // em ~4° na imagem).
                const mirrored = -dir[0] * sunDir[0] + dir[1] * sunDir[1] - dir[2] * sunDir[2];
                if (wet && mirrored > SUN_GLINT_COS) continue;
                if (wet) out.wet.push({ k: 4 * (py * W + px), d: depth(i, j), cosV: -dir[1] });
                else if (dry) out.dry.push(4 * (py * W + px));
            }
        return out;
    };
    /** A imagem em valores lineares (rgb por pixel), depois de `frames` quadros. */
    const linear = async (frames: number): Promise<Float32Array> => {
        for (let k = 0; k < frames; k++) {
            s.app.step(1 / 60);
            await nextGpuFrame(s.app);
        }
        s.app.step(1 / 60);
        const img = capture(s.app.canvas);
        const out = new Float32Array(img.data.length);
        for (let k = 0; k < img.data.length; k++) {
            out[k] = srgbDecode(img.data[k]! / 255);
        }
        return out;
    };
    /** A luminância somada da parte do sol (`lit` − `unlit`) nos pixels `at`, cada um vezes `gain(k)` por canal. */
    const sunPart = (
        lit: Float32Array,
        unlit: Float32Array,
        at: readonly number[],
        gain?: (index: number) => V3,
    ): number => {
        let sum = 0;
        at.forEach((k, index) => {
            const g = gain?.(index) ?? [1, 1, 1];
            sum += luminanceLinear([0, 1, 2].map((q) => (lit[k + q]! - unlit[k + q]!) * g[q]!));
        });
        return sum;
    };
    const near = classify([wx, level + H, wz], [wx, level, wz], [0, 0, -1]);
    const nearWet = near.wet.map((p) => p.k);
    // Com as cáusticas, sem elas, e sem o sol.
    const withPhotons = await linear(60);
    caustics.enabled = false;
    const straight = await linear(60);
    sun.data.intensity = 0;
    const unlit = await linear(60);
    // As malhas de água fora de cima do leito (1 km abaixo): o mesmo leito com o sol inteiro.
    const lower = (by: number): void => {
        for (const at of [reachAt, freshAt]) {
            const p = at.data.position;
            at.data.position = [p[0]!, p[1]! + by, p[2]!, 1];
        }
    };
    lower(-1000);
    const bareUnlit = await linear(60);
    sun.data.intensity = sunIntensity;
    const bare = await linear(60);
    lower(1000);
    // O esperado por pixel e por canal, para o leito visto pela água contra o mesmo leito sem ela (a parte do sol):
    // na ida, a luz entra pela superfície plana no ângulo do sol e segue em linha reta até o leito (1 − Fresnel e
    // Beer–Lambert pelo caminho d / cos(sol)); na volta, a vista sai refratada pela superfície (Beer–Lambert pelo
    // caminho d / cos(refratado), 1 − Fresnel) e a radiância que passa da água para o ar cai por 1 / n² (o feixe abre).
    // A absorção é a do material (`freshWater`: a cor (0,55, 0,78, 0,62) em 1 m) e o índice 1,333.
    const ior = 1.333;
    const sigma = [0.55, 0.78, 0.62].map((c) => -Math.log(c));
    const fresnel = (cos: number): number => {
        const g = Math.sqrt(ior * ior - 1 + cos * cos);
        const [a, b] = [(g - cos) / (g + cos), (cos * (g + cos) - 1) / (cos * (g - cos) + 1)];
        return 0.5 * a * a * (1 + b * b);
    };
    const cosL = -sunDir[1];
    /** A fração do sol que chega ao leito sob `d` metros de água, por canal (a ida). */
    const lightLoss = (d: number): V3 =>
        sigma.map((e) => (1 - fresnel(cosL)) * Math.exp((-e * d) / cosL)) as V3;
    /** A ida e a volta: o leito visto pela água sobre o mesmo leito sem ela. */
    const lossOf = (p: { d: number; cosV: number }): V3 => {
        const cosT = Math.sqrt(1 - (1 - p.cosV * p.cosV) / (ior * ior));
        const back = (1 - fresnel(p.cosV)) / (ior * ior);
        const light = lightLoss(p.d);
        return sigma.map((e, q) => light[q]! * back * Math.exp((-e * p.d) / cosT)) as V3;
    };
    const whole = sunPart(bare, bareUnlit, nearWet);
    const expected = sunPart(bare, bareUnlit, nearWet, (index) => lossOf(near.wet[index]!)) / whole;
    const got = sunPart(straight, unlit, nearWet) / whole;
    const gotPhotons = sunPart(withPhotons, unlit, nearWet) / whole;
    const meanDepth = near.wet.reduce((a, p) => a + p.d, 0) / Math.max(near.wet.length, 1);
    log(
        `  o leito ao sol visto pela água, como fração do mesmo leito sem a água (${near.wet.length} pixels, ${meanDepth.toFixed(2)} m de água em média): sem as cáusticas ${got.toFixed(3)}, com elas ${gotPhotons.toFixed(3)}; o esperado pela fórmula ${expected.toFixed(3)} (só a ida, a fração do sol que chega ao leito: ${luminanceLinear(lightLoss(meanDepth)).toFixed(3)})`,
    );
    check(near.wet.length > 5000 && whole > 0, 'fundo: há leito debaixo da água para medir o sol');
    check(
        Math.abs(got / expected - 1) <= 0.15,
        `fundo: sem as cáusticas o sol chega ao leito em linha reta com a perda da travessia (${got.toFixed(3)} contra ${expected.toFixed(3)}, ±15 %)`,
    );
    check(
        Math.abs(gotPhotons / got - 1) <= 0.15,
        `fundo: com as cáusticas o fluxo no leito é o mesmo (${gotPhotons.toFixed(3)} contra ${got.toFixed(3)} sem elas, ±15 %)`,
    );
    // O leito e o chão seco na mesma imagem (a parte do sol), de perto: a referência da medida de longe.
    const nearRatio =
        sunPart(withPhotons, unlit, nearWet)
        / near.wet.length
        / (sunPart(withPhotons, unlit, near.dry) / Math.max(near.dry.length, 1));
    // De longe: a câmera a 100 m para o lado e 100 m acima do mesmo ponto (141 m dele; fora do alcance dos fótons).
    caustics.enabled = true;
    const far = classify(
        [wx - side[0] * 100, level + 100, wz - side[1] * 100],
        [wx, level, wz],
        [0, 1, 0],
    );
    const farWet = far.wet.map((p) => p.k);
    const farPhotons = await linear(60);
    caustics.enabled = false;
    const farStraight = await linear(60);
    sun.data.intensity = 0;
    const farUnlit = await linear(60);
    sun.data.intensity = sunIntensity;
    caustics.enabled = true;
    const farDry = sunPart(farPhotons, farUnlit, far.dry) / Math.max(far.dry.length, 1);
    const farRatio = sunPart(farPhotons, farUnlit, farWet) / Math.max(farWet.length, 1) / farDry;
    const farRatioStraight =
        sunPart(farStraight, farUnlit, farWet)
        / Math.max(farWet.length, 1)
        / (sunPart(farStraight, farUnlit, far.dry) / Math.max(far.dry.length, 1));
    log(
        `  o sol no leito contra o chão seco da mesma imagem: de perto ${nearRatio.toFixed(3)}; a 141 m da câmera ${farRatio.toFixed(3)} com as cáusticas e ${farRatioStraight.toFixed(3)} sem elas (${farWet.length} pixels de água, ${far.dry.length} de chão seco)`,
    );
    check(
        farWet.length > 300 && far.dry.length > 300,
        'fundo: de longe a imagem tem água e chão seco para medir',
    );
    check(
        farRatio > 0.5 * nearRatio,
        `fundo: a mais de 100 m da câmera o leito recebe o sol pela água (${farRatio.toFixed(3)} do chão seco; de perto ${nearRatio.toFixed(3)})`,
    );
    s.app.dispose();
}

/**
 * A sombra do sol no chão de perto, com o plano distante da câmera a 40 km: a profundidade guardada no mapa de sombra
 * conta da referência da página, e o passo do `f32` perto do chão é de micrômetros. Com a profundidade somada de ½ da
 * faixa (± o plano distante) o passo era de 2,4 a 4,8 mm — mais que o viés dos níveis finos do mapa (o texel do primeiro
 * tem 0,5 mm) —, e o chão plano e sem nada por cima fazia sombra em si mesmo, em blocos, num retângulo alinhado com a
 * luz em volta da câmera (8,6 % da imagem abaixo de metade da mediana com a câmera parada; a mediana 6 % abaixo da
 * imagem sem a sombra). De 6 m de altura, olhando para baixo: a fração dos pixels com menos de metade da luminância
 * mediana e a mediana contra a da imagem sem a sombra, com a câmera parada e andando 8 m. `shot=1` grava as imagens.
 */
async function caseGroundShadow(): Promise<void> {
    log('caso chao');
    const shot = new URLSearchParams(location.search).get('shot') === '1';
    const options: TerrainOptions = {
        seed: 7,
        cells: 64,
        extent: 4000,
        nearResolution: 0.5,
        layers: [
            { amplitude: 140, wavelength: 1500, octaves: 5 },
            { amplitude: 1.5, wavelength: 40, octaves: 4 },
        ],
    };
    const s = await scene(options, [0, 400, 0]);
    const sun = [...s.app.world.allRecords()]
        .flatMap((record) => record.resources)
        .find((r): r is DirectionalLight => r instanceof DirectionalLight)!;
    const H = 6;
    const mesh = await meshOf(s, terrainShape(options));
    const ground = meshHeight(mesh.vertices, mesh.indices, 0, 0);
    // A câmera a `H` do chão sobre (x, 0), olhando para baixo.
    const place = (x: number): void => {
        s.eye.data.position = [x, ground + H, 0, 1];
        s.eye.data.rotation = Transform.lookRotation(
            [x, ground + H, 0],
            [x, ground, 0],
            [0, 0, -1],
        );
    };
    /** A fração dos pixels abaixo de metade da luminância mediana, e a mediana. */
    const dark = (img: ImageData): { fraction: number; median: number } => {
        const l: number[] = [];
        for (let k = 0; k < img.data.length; k += 4)
            l.push(luminanceLinear([0, 1, 2].map((q) => (img.data[k + q]! / 255) ** 2.2)));
        const median = [...l].sort((a, b) => a - b)[l.length >> 1]!;
        return { fraction: l.filter((v) => v < 0.5 * median).length / l.length, median };
    };
    const still = async (name: string): Promise<{ fraction: number; median: number }> => {
        for (let k = 0; k < 60; k++) {
            s.app.step(1 / 60);
            await nextGpuFrame(s.app);
        }
        // A captura no mesmo turno do quadro (a tela é limpa depois de apresentada).
        s.app.step(1 / 60);
        const img = capture(s.app.canvas);
        if (shot) await writeFixture(`zz-terrain-chao-${name}.png`, await toPng(img));
        return dark(img);
    };
    place(0);
    const shaded = await still('sombra');
    sun.data.castShadow = 0;
    const plain = await still('sem');
    sun.data.castShadow = 1;
    await still('volta');
    let [worst, lowest] = [0, Infinity];
    for (let k = 1; k <= 40; k++) {
        place(0.2 * k);
        await nextGpuFrame(s.app);
        s.app.step(1 / 60);
        const now = dark(capture(s.app.canvas));
        worst = Math.max(worst, now.fraction);
        lowest = Math.min(lowest, now.median);
    }
    const after = await still('depois');
    log(
        `  o chão a ${H} m da câmera (a ${ground.toFixed(2)} m): pixels abaixo de metade da mediana, com a sombra ${(100 * shaded.fraction).toFixed(2)} % (mediana ${shaded.median.toFixed(4)}), sem ela ${(100 * plain.fraction).toFixed(2)} % (mediana ${plain.median.toFixed(4)}); andando 8 m, ${(100 * worst).toFixed(2)} % no pior quadro (a menor mediana ${lowest.toFixed(4)}); parada depois de andar ${(100 * after.fraction).toFixed(2)} % (mediana ${after.median.toFixed(4)})`,
    );
    check(
        plain.fraction < 0.005,
        'chao: sem a sombra o chão não tem manchas escuras (a medida vale)',
    );
    check(
        shaded.fraction < 0.005 && after.fraction < 0.005,
        `chao: com a câmera parada o chão sem nada por cima não faz sombra em si mesmo (${(100 * shaded.fraction).toFixed(2)} % e ${(100 * after.fraction).toFixed(2)} % de pixels escuros)`,
    );
    check(
        worst < 0.005,
        `chao: nem com a câmera andando (${(100 * worst).toFixed(2)} % no pior quadro)`,
    );
    check(
        Math.min(shaded.median, after.median, lowest) > 0.98 * plain.median,
        `chao: o chão ao sol tem a luminância da imagem sem a sombra (${shaded.median.toFixed(4)}, ${after.median.toFixed(4)} e ${lowest.toFixed(4)} contra ${plain.median.toFixed(4)})`,
    );
    s.app.dispose();
}

const CASES: Record<string, () => Promise<void>> = {
    chao: caseGroundShadow,
    rede: caseNetwork,
    fundo: caseBed,
    entrada: caseEntry,
    raios: caseRays,
    colisao: caseCollision,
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
