// Smoke do gás em grade (spec 047, fase E, US3). Casos, pelo caminho de autoria (`GasVolume`, `FogVolume`,
// `ParticleSystem`, `ParticleDeposit`, `GasField`, `BoxCollider`). A cena: uma caixa de 2 × 3 × 2 m com voxels de
// 6,25 cm e, perto do chão dela, 512 partículas quentes numa esfera de 12 cm que soltam fumaça.
//   - coluna (T058, T060, T062): a massa do gás (a soma da densidade × o volume do voxel, lida das medidas do passo)
//     cresce no ritmo da fonte; a coluna sobe (a altura média da densidade na grade da névoa cresce e passa da fonte);
//     a divergência que sobra depois da projeção fica abaixo do limiar; com a fonte desligada, a massa se conserva;
//   - movel (T060, T065): a mesma fonte com as partículas andando a 0,5 m/s em x — a massa cresce no mesmo ritmo e a
//     fumaça acompanha (o centro dela em x anda);
//   - obstaculo (T059): uma laje parada em cima da fonte — dentro dela não entra fumaça, e a fumaça passa pelos lados
//     dela (o gás contorna o colisor);
//   - tracador (T061): partículas paradas soltas na coluna, com um `GasField` — sobem com o gás; e o campo de
//     velocidade que elas leem tem redemoinhos (ar descendo ao lado da coluna que sobe);
//   - chama (T062): a fonte a 2200 K num volume com incandescência, sem luz — a coluna emite; desligada a fonte, o gás
//     esfria e a emissão cai, e a fumaça fica (a massa se conserva);
//   - sombra (T062, T065): a coluna sob uma luz direcional com sombra, sobre um chão — a fumaça recebe a luz (a
//     região dela muda contra a mesma cena sem fonte) e projeta sombra no chão;
//   - referencia (T064): 27 partículas em posições dadas numa caixa de 16 × 24 × 16 voxels, 20 passos — o estado da
//     GPU (os blocos, a velocidade nas faces, a fumaça e o calor de cada voxel) contra a referência em CPU na mesma
//     representação (`reference/gas.ts`), alimentada com as mesmas partículas a cada passo;
//   - tempo (T063): o tempo de GPU de cada etapa do passo do gás na resolução desta cena e a memória por voxel — o
//     passo inteiro cabe em 25 % do quadro de 60 Hz.
// Para rodar: `npm run smoke -- smoke [--query "case=coluna"]`. Resultado: `SMOKE SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    Camera,
    createScene,
    DirectionalLight,
    EmitFunction,
    FogVolume,
    GasField,
    GasVolume,
    GravityField,
    PARTICLE_LIFE_FLAG,
    ParticleDeposit,
    ParticleSource,
    ParticleSystem,
    PlaneGeometry,
    PointSpriteMaterial,
    StandardMaterial,
    Transform,
} from 'clayflow/web';
import { BRICK_VOXELS, brickDataLayout } from '../elements/gpu/shaders/bricks';
import { BoxCollider } from '../elements/physics/colliders';
import { GAS_MASS_ONE, GAS_STAT, gasBufferWords } from '../elements/particles/gas/schemas';
import {
    GAS_REFERENCE_WORDS,
    gasBrickKey,
    gasReferenceDeposit,
    gasReferenceEmpty,
    gasReferenceStep,
    type GasReferenceParams,
} from '../elements/particles/reference/gas';
import { capture } from './support/extensionScenes';

function log(msg: string): void {
    console.log(`[smoke] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const only = new URLSearchParams(location.search).get('case');
const DT = 1 / 60;
const FRAME_MS = 1000 / 60;

function check(ok: boolean, msg: string): void {
    log(`${ok ? 'ok' : 'FALHOU'}: ${msg}`);
    if (!ok) failures.push(msg);
}

async function steps(app: Application, n: number): Promise<void> {
    for (let k = 0; k < n; k++) {
        app.step(DT);
        await new Promise((r) => setTimeout(r, 4));
    }
}

/** As partículas da fonte: `count` numa esfera de 0,12 m centrada a 0,35 m do chão, a `kelvin`, com a velocidade `drift`. */
const EMIT_EMBERS = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    let direction = sample_sphere(vec2f(emit_rand(i, seed, 0u), emit_rand(i, seed, 1u)));
    let radius = 0.12 * pow(emit_rand(i, seed, 2u), 1.0 / 3.0);
    p.position = direction * radius + vec3f(data.start, 0.35, 0.0);
    p.velocity = vec3f(data.drift, 0.0, 0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    emitted_attributes.temperature = data.kelvin;
    return p;
}`;

/** Os traçadores: `count` partículas paradas em volta do eixo da coluna (a até 5 cm dele), de 0,6 a 1,0 m. */
const EMIT_TRACERS = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    // Uma direção sorteada na esfera (a do motor), achatada no plano: o disco em volta do eixo.
    let direction = sample_sphere(vec2f(emit_rand(i, seed, 0u), emit_rand(i, seed, 1u)));
    p.position = vec3f(0.05 * direction.x, 0.6 + 0.4 * emit_rand(i, seed, 2u), 0.05 * direction.z);
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    return p;
}`;

/** As partículas do caso contra a referência: 27 numa rede de 4 cm em volta de (0, 0,375, 0), a `data.kelvin`. */
const EMIT_LATTICE = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    let k = vec3f(f32(i % 3u), f32((i / 3u) % 3u), f32(i / 9u));
    p.position = vec3f(-0.04, 0.335, -0.04) + 0.04 * k;
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    emitted_attributes.temperature = data.kelvin;
    return p;
}`;

const COUNT = 512;
/** A fumaça que a fonte inteira solta por segundo (densidade × m³). */
const RATE = 0.02;
const BOX = [2, 3, 2] as const;
const NODES = [33, 49, 33] as const;

interface SceneOptions {
    /** Lado do canvas (os casos de imagem pedem mais). */
    readonly size?: number;
    /** A temperatura das partículas da fonte (K). */
    readonly kelvin?: number;
    /** A velocidade das partículas da fonte em x (m/s) e de onde partem. */
    readonly drift?: number;
    readonly start?: number;
    /** Sem fonte (a cena de comparação dos casos de imagem). */
    readonly empty?: boolean;
    readonly sun?: boolean;
    readonly floor?: boolean;
    readonly incandescence?: number;
    /** A extinção da névoa na densidade 1 (1/m). */
    readonly extinction?: number;
    readonly eye?: readonly [number, number, number];
    readonly gas?: Partial<ConstructorParameters<typeof GasVolume>[0]>;
    readonly profiling?: boolean;
    readonly voxel?: number;
}

interface Scene {
    readonly app: Application;
    readonly fog: FogVolume;
    readonly gas: GasVolume;
    readonly system: ParticleSystem | undefined;
    readonly deposit: ParticleDeposit | undefined;
}

/** A cena dos casos: a câmera, o volume de névoa, o gás nele e a fonte (as partículas e o depósito delas no gás). */
async function plume(options: SceneOptions = {}): Promise<Scene> {
    const size = options.size ?? 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        ...(options.profiling === true
            ? { profiling: 'passes' as const, profilingCapacity: 2000 }
            : {}),
    });
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.stage}: ${e.message}`));
    app.events.on('extensionRejected', (e) => failures.push(`extensionRejected: ${e.message}`));
    // Sem gravidade nas partículas: as da fonte ficam onde nascem (ou andam com a velocidade delas).
    app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
    const eye = options.eye ?? [0, 1.5, 6];
    app.world.insert(
        new Camera({ fov: Math.PI / 4, aspect: 1, aspectMode: 'fixed', near: 0.05, far: 40 }).add(
            new Transform({
                position: [...eye, 1],
                rotation: Transform.lookRotation([...eye], [0, 1.2, 0]),
            }),
        ),
    );
    if (options.sun === true)
        app.world.insert(
            new DirectionalLight({
                direction: [0, -1, 0, 0],
                color: [1, 1, 1, 1],
                intensity: 3,
                castShadow: true,
            }),
        );
    if (options.floor === true) {
        const floor = new PlaneGeometry({ size: [12, 12] });
        floor.add(
            new StandardMaterial({ albedo: [0.6, 0.6, 0.6, 1], roughness: 0.9, metallic: 0 }),
        );
        floor.add(new Transform());
        app.world.insert(floor);
    }
    const fog = new FogVolume({
        shape: { box: [...BOX] },
        center: [0, BOX[1] / 2, 0],
        density: { grid: { size: [...NODES], full: true } },
        extinction: options.extinction ?? 6,
        albedo: [0.9, 0.9, 0.9],
        incandescence: options.incandescence ?? 0,
    });
    app.world.insert(fog);
    const gas = new GasVolume({
        volume: fog,
        voxel: options.voxel ?? BOX[0] / 32,
        occupancy: 1,
        cooling: 0.3,
        ...options.gas,
    });
    app.world.insert(gas);
    if (options.empty === true) return { app, fog, gas, system: undefined, deposit: undefined };
    const system = new ParticleSystem({
        capacity: COUNT,
        whenFull: 'wait',
        collision: false,
        attributes: ['temperature'],
    });
    // O material só põe o sistema na cena desenhável; o raio mínimo: quem aparece é a névoa.
    app.world.insert(system.add(new PointSpriteMaterial({ radius: 0.0005 })).add(new Transform()));
    app.world.insert(
        new ParticleSource({ target: system, rate: COUNT * 8, lifetime: 1000 })
            .add(new Transform())
            .add(
                new EmitFunction({
                    code: EMIT_EMBERS,
                    params: { kelvin: 'f32', drift: 'f32', start: 'f32' },
                    values: {
                        kelvin: options.kelvin ?? 450,
                        drift: options.drift ?? 0,
                        start: options.start ?? 0,
                    },
                }),
            ),
    );
    const deposit = new ParticleDeposit({
        from: system,
        to: gas,
        fields: ['density', 'temperature'],
        amount: RATE / COUNT,
    });
    app.world.insert(deposit);
    return { app, fog, gas, system, deposit };
}

/** As medidas do último passo de um volume de gás: a massa (densidade × m³), a divergência que sobrou e a velocidade. */
async function statsOf(
    app: Application,
    gas: GasVolume,
): Promise<{ mass: number; residual: number; speed: number }> {
    const read = (await app.resources.read(gas, 'stats')) as { w: ArrayLike<number> };
    const words = Uint32Array.from(read.w);
    const floats = new Float32Array(words.buffer);
    return {
        mass:
            (words[GAS_STAT.mass]! + words[GAS_STAT.massPart]! / GAS_MASS_ONE)
            * gas.data.voxel ** 3,
        residual: floats[GAS_STAT.residual]!,
        speed: floats[GAS_STAT.speed]!,
    };
}

/** A grade da névoa de um volume, lida da GPU: a densidade de um nó e os nós por eixo. */
async function gridOf(
    app: Application,
    fog: FogVolume,
): Promise<{ at: (x: number, y: number, z: number) => number; kelvin: (i: number) => number }> {
    const read = (await app.resources.read(fog, 'grid')) as { value: ArrayLike<number> };
    const [nx, ny] = fog.data.gridSize as [number, number, number];
    const words = fog.data.gridWords;
    return {
        at: (x, y, z) => read.value[(x + nx * (y + ny * z)) * words]!,
        kelvin: (i) => read.value[i * words + 1]!,
    };
}

/** A maior temperatura (K) dos nós com fumaça da grade da névoa. */
async function hottestOf(app: Application, fog: FogVolume): Promise<number> {
    const grid = await gridOf(app, fog);
    let hottest = 0;
    for (let z = 0; z < NODES[2]; z++)
        for (let y = 0; y < NODES[1]; y++)
            for (let x = 0; x < NODES[0]; x++)
                if (grid.at(x, y, z) > 0.01)
                    hottest = Math.max(hottest, grid.kelvin(x + NODES[0] * (y + NODES[1] * z)));
    return hottest;
}

/** O lugar (m, a partir do canto mínimo da caixa) do nó `i` de um eixo. */
const nodeAt = (i: number, axis: 0 | 1 | 2): number => (i * BOX[axis]) / (NODES[axis] - 1);

/** A fumaça na grade da névoa: a soma da densidade, a altura média, o topo e o centro em x (m, do meio da caixa). */
async function plumeOf(
    app: Application,
    fog: FogVolume,
): Promise<{ sum: number; height: number; top: number; x: number }> {
    const grid = await gridOf(app, fog);
    let sum = 0;
    let height = 0;
    let across = 0;
    let top = 0;
    for (let z = 0; z < NODES[2]; z++)
        for (let y = 0; y < NODES[1]; y++)
            for (let x = 0; x < NODES[0]; x++) {
                const d = grid.at(x, y, z);
                sum += d;
                height += d * nodeAt(y, 1);
                across += d * (nodeAt(x, 0) - BOX[0] / 2);
                if (d > 0.01) top = Math.max(top, nodeAt(y, 1));
            }
    return { sum, height: sum > 0 ? height / sum : 0, top, x: sum > 0 ? across / sum : 0 };
}

/** A média rgb de um retângulo da imagem (frações do lado). */
function meanRect(image: ImageData, x0: number, y0: number, x1: number, y1: number): number[] {
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = Math.floor(y0 * image.height); y < Math.floor(y1 * image.height); y++)
        for (let x = Math.floor(x0 * image.width); x < Math.floor(x1 * image.width); x++) {
            for (let c = 0; c < 3; c++) sum[c]! += image.data[(y * image.width + x) * 4 + c]!;
            n++;
        }
    return sum.map((s) => s / n);
}

const luma = (rgb: readonly number[]): number => (rgb[0]! + rgb[1]! + rgb[2]!) / 3;

async function caseColuna(): Promise<void> {
    const s = await plume();
    await s.app.whenReady({ timeoutMs: 120_000 });
    // As partículas nascem em ⅛ s; depois a fonte é constante.
    await steps(s.app, 30);
    const a = await statsOf(s.app, s.gas);
    const plumeA = await plumeOf(s.app, s.fog);
    await steps(s.app, 60);
    const b = await statsOf(s.app, s.gas);
    const plumeB = await plumeOf(s.app, s.fog);
    const fed = RATE * 60 * DT;
    log(
        `coluna: massa ${a.mass.toExponential(3)} → ${b.mass.toExponential(3)} em 60 passos (a fonte dá ${fed.toExponential(3)}); altura média ${plumeA.height.toFixed(3)} → ${plumeB.height.toFixed(3)} m; velocidade máxima ${b.speed.toFixed(3)} m/s; divergência que sobra ${b.residual.toExponential(2)} m/s`,
    );
    check(
        Math.abs(b.mass - a.mass - fed) <= 0.005 * fed,
        `coluna: a massa cresce no ritmo da fonte (${(((b.mass - a.mass) / fed - 1) * 100).toFixed(3)} % de diferença, limite 0,5 %)`,
    );
    check(
        plumeB.height > plumeA.height + 0.1 && plumeB.height > 0.6,
        `coluna: a fumaça sobe (altura média ${plumeB.height.toFixed(3)} m, a fonte a 0,35 m)`,
    );
    check(b.speed > 0.2, `coluna: o gás se move (${b.speed.toFixed(3)} m/s)`);
    check(
        b.residual <= 1e-3 * b.speed,
        `coluna: a divergência que sobra ${b.residual.toExponential(2)} m/s ≤ 0,1 % da velocidade máxima`,
    );
    // A fonte desligada: um passo recolhe o que ela deixou; daí em diante a massa é a mesma enquanto a fumaça não
    // chega ao teto da caixa.
    s.app.world.remove(s.deposit!);
    await steps(s.app, 2);
    const c = await statsOf(s.app, s.gas);
    await steps(s.app, 20);
    const d = await statsOf(s.app, s.gas);
    const plumeD = await plumeOf(s.app, s.fog);
    const drift = Math.abs(d.mass / c.mass - 1);
    log(
        `coluna: fonte desligada — massa ${c.mass.toExponential(4)} → ${d.mass.toExponential(4)} em 20 passos (${(drift * 100).toFixed(4)} %); topo da fumaça a ${plumeD.top.toFixed(2)} m de ${BOX[1]} m`,
    );
    check(plumeD.top < BOX[1] - 0.2, `coluna: a fumaça ainda não chegou ao teto na medida`);
    check(drift <= 0.002, `coluna: a massa se conserva (${(drift * 100).toFixed(4)} % ≤ 0,2 %)`);
    s.app.dispose();
}

async function caseMovel(): Promise<void> {
    const s = await plume({ drift: 0.5, start: -0.5 });
    await s.app.whenReady({ timeoutMs: 120_000 });
    await steps(s.app, 30);
    const a = await statsOf(s.app, s.gas);
    const plumeA = await plumeOf(s.app, s.fog);
    await steps(s.app, 60);
    const b = await statsOf(s.app, s.gas);
    const plumeB = await plumeOf(s.app, s.fog);
    const fed = RATE * 60 * DT;
    log(
        `movel: massa ${a.mass.toExponential(3)} → ${b.mass.toExponential(3)} em 60 passos (a fonte dá ${fed.toExponential(3)}); centro da fumaça em x ${plumeA.x.toFixed(3)} → ${plumeB.x.toFixed(3)} m (a fonte anda 0,5 m)`,
    );
    check(
        Math.abs(b.mass - a.mass - fed) <= 0.005 * fed,
        `movel: a massa cresce no ritmo da fonte (${(((b.mass - a.mass) / fed - 1) * 100).toFixed(3)} % de diferença, limite 0,5 %)`,
    );
    check(
        plumeB.x > plumeA.x + 0.15,
        `movel: a fumaça acompanha a fonte (o centro anda ${(plumeB.x - plumeA.x).toFixed(3)} m)`,
    );
    s.app.dispose();
}

async function caseObstaculo(): Promise<void> {
    const s = await plume();
    // Uma laje de 0,6 × 0,2 × 0,6 m parada, de 0,9 a 1,1 m, em cima da fonte.
    s.app.world.insert(
        new BoxCollider({ halfExtents: [0.3, 0.1, 0.3, 0], center: [0, 1.0, 0, 0] }),
    );
    await s.app.whenReady({ timeoutMs: 120_000 });
    await steps(s.app, 240);
    const grid = await gridOf(s.app, s.fog);
    const node = (m: number, axis: 0 | 1 | 2): number =>
        Math.round(((m + (axis === 1 ? 0 : BOX[axis] / 2)) / BOX[axis]) * (NODES[axis] - 1));
    const mean = (
        x0: number,
        x1: number,
        y0: number,
        y1: number,
        z0: number,
        z1: number,
    ): number => {
        let sum = 0;
        let n = 0;
        for (let z = node(z0, 2); z <= node(z1, 2); z++)
            for (let y = node(y0, 1); y <= node(y1, 1); y++)
                for (let x = node(x0, 0); x <= node(x1, 0); x++) {
                    sum += grid.at(x, y, z);
                    n++;
                }
        return sum / n;
    };
    // Dentro da laje (longe das faces), logo abaixo dela, e ao lado dela na altura dela (em volta, nos quatro lados).
    const inside = mean(-0.18, 0.18, 0.96, 1.04, -0.18, 0.18);
    const below = mean(-0.18, 0.18, 0.72, 0.82, -0.18, 0.18);
    const beside =
        (mean(0.4, 0.6, 0.96, 1.04, -0.18, 0.18)
            + mean(-0.6, -0.4, 0.96, 1.04, -0.18, 0.18)
            + mean(-0.18, 0.18, 0.96, 1.04, 0.4, 0.6)
            + mean(-0.18, 0.18, 0.96, 1.04, -0.6, -0.4))
        / 4;
    const top = (await plumeOf(s.app, s.fog)).top;
    log(
        `obstaculo: densidade média dentro da laje ${inside.toExponential(2)}, logo abaixo ${below.toExponential(2)}, ao lado dela ${beside.toExponential(2)}; o topo da fumaça a ${top.toFixed(2)} m (a laje vai de 0,9 a 1,1 m)`,
    );
    check(below > 0.01, `obstaculo: a fumaça chega à laje (${below.toExponential(2)} abaixo dela)`);
    check(
        inside <= 0.01 * below,
        `obstaculo: não entra fumaça na laje (${inside.toExponential(2)} ≤ 1 % da de baixo)`,
    );
    check(
        beside > 20 * Math.max(inside, 1e-9) && beside > 0.02 * below,
        `obstaculo: a fumaça passa pelos lados (${beside.toExponential(2)} ao lado da laje)`,
    );
    check(top > 1.3, `obstaculo: e segue subindo depois dela (o topo a ${top.toFixed(2)} m)`);
    s.app.dispose();
}

async function caseTracador(): Promise<void> {
    const s = await plume();
    const tracers = new ParticleSystem({ capacity: 256, whenFull: 'wait', collision: false });
    s.app.world.insert(
        tracers.add(new PointSpriteMaterial({ radius: 0.0005 })).add(new Transform()),
    );
    const field = new GasField({ gas: s.gas, drag: 20 });
    s.app.world.insert(field);
    await s.app.whenReady({ timeoutMs: 120_000 });
    // A coluna sobe primeiro; depois os traçadores nascem parados dentro dela.
    await steps(s.app, 60);
    s.app.world.insert(
        new ParticleSource({ target: tracers, rate: 256 * 30, lifetime: 1000 })
            .add(new Transform())
            .add(new EmitFunction({ code: EMIT_TRACERS })),
    );
    const heights = async (): Promise<{ alive: number; y: number }> => {
        const life = (await s.app.resources.read(tracers, 'life')) as { flags: number[] };
        const body = (await s.app.resources.read(tracers, 'body')) as { pos: number[] };
        let alive = 0;
        let y = 0;
        for (let i = 0; i < tracers.count; i++) {
            if ((life.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
            alive++;
            y += body.pos[4 * i + 1]!;
        }
        return { alive, y: alive > 0 ? y / alive : 0 };
    };
    await steps(s.app, 6);
    const a = await heights();
    await steps(s.app, 30);
    const b = await heights();
    const stats = await statsOf(s.app, s.gas);
    // O campo de velocidade que os traçadores leem (o pool dos campos de gás): o ar que sobe e o que desce ao lado.
    const read = (await s.app.resources.read(field, 'grid')) as { velocity: ArrayLike<number> };
    const per = read.velocity.length / field.nodes;
    let up = 0;
    let down = 0;
    let sideways = 0;
    for (let i = 0; i < field.nodes; i++) {
        const vy = read.velocity[i * per + 1]!;
        up = Math.max(up, vy);
        down = Math.min(down, vy);
        sideways = Math.max(sideways, Math.abs(read.velocity[i * per]!));
    }
    log(
        `tracador: ${b.alive} traçadores, altura média ${a.y.toFixed(3)} → ${b.y.toFixed(3)} m em 30 passos (${((b.y - a.y) / (30 * DT)).toFixed(3)} m/s; o gás chega a ${stats.speed.toFixed(3)} m/s); no campo, o ar sobe a ${up.toFixed(3)} m/s, desce a ${(-down).toFixed(3)} m/s e anda de lado a ${sideways.toFixed(3)} m/s`,
    );
    check(b.alive === 256, `tracador: ${b.alive} traçadores vivos de 256`);
    check(
        b.y - a.y > 0.15,
        `tracador: os traçadores sobem com o gás (${(b.y - a.y).toFixed(3)} m em meio segundo)`,
    );
    check(up > 0.3, `tracador: o campo traz a velocidade do gás (${up.toFixed(3)} m/s para cima)`);
    check(
        -down > 0.03 * up && sideways > 0.05 * up,
        `tracador: redemoinhos — o ar desce ao lado da coluna (${(-down).toFixed(3)} m/s) e anda de lado (${sideways.toFixed(3)} m/s)`,
    );
    s.app.dispose();
}

async function caseChama(): Promise<void> {
    // Sem luz na cena: o que aparece é a emissão. O empuxo fraco segura a coluna na caixa; o resfriamento é rápido.
    const s = await plume({
        size: 128,
        kelvin: 2200,
        incandescence: 20,
        gas: { buoyancy: 0.002, cooling: 2 },
    });
    await s.app.whenReady({ timeoutMs: 120_000 });
    await steps(s.app, 90);
    s.app.step(DT);
    const lit = capture(s.app.canvas as HTMLCanvasElement);
    const hot = await statsOf(s.app, s.gas);
    const hottest = await hottestOf(s.app, s.fog);
    s.app.world.remove(s.deposit!);
    await steps(s.app, 2);
    const kept = await statsOf(s.app, s.gas);
    // Dois segundos sem fonte: o calor cai a e⁻⁴.
    await steps(s.app, 120);
    s.app.step(DT);
    const dark = capture(s.app.canvas as HTMLCanvasElement);
    const cold = await statsOf(s.app, s.gas);
    const coolest = await hottestOf(s.app, s.fog);
    // Mais dois segundos: o que ainda sobrasse de emissão cairia outra vez a e⁻⁴.
    await steps(s.app, 120);
    s.app.step(DT);
    const later = capture(s.app.canvas as HTMLCanvasElement);
    // A coluna no meio da imagem, da fonte até o meio da caixa. A fumaça fria também aparece: espalha a luz do céu e
    // tapa o fundo da cena. A emissão é o que a região tem de vermelho a mais que de azul com o gás quente, contra a
    // mesma região com a mesma fumaça já fria.
    const region = [0.4, 0.4, 0.6, 0.8] as const;
    const warmth = (image: ImageData): number => {
        const rgb = meanRect(image, ...region);
        return rgb[0]! - rgb[2]!;
    };
    const hotRgb = meanRect(lit, ...region);
    const coldRgb = meanRect(dark, ...region);
    const glow = warmth(lit) - warmth(dark);
    // O que muda entre dois e quatro segundos depois de desligada: a emissão que ainda havia aos dois.
    const after = Math.abs(warmth(dark) - warmth(later));
    log(
        `chama: a região da coluna com a fonte a 2200 K rgb ${hotRgb.map((c) => c.toFixed(1)).join(', ')}; dois segundos depois de desligada rgb ${coldRgb.map((c) => c.toFixed(1)).join(', ')}; o vermelho − azul cai ${glow.toFixed(2)} e, nos dois segundos seguintes, muda ${after.toFixed(2)}; a fumaça mais quente a ${hottest.toFixed(0)} K e depois a ${coolest.toFixed(0)} K; massa ${hot.mass.toExponential(3)}, ${kept.mass.toExponential(3)} → ${cold.mass.toExponential(3)}`,
    );
    check(
        glow > 4,
        `chama: o gás quente emite luz quente (o vermelho − azul da coluna cai ${glow.toFixed(2)} de 255 quando ele esfria)`,
    );
    check(
        after < 0.25 * glow,
        `chama: dois segundos depois de desligada a emissão acabou (nos dois seguintes o vermelho − azul muda ${after.toFixed(2)} < 25 % de ${glow.toFixed(2)})`,
    );
    check(
        Math.abs(cold.mass / kept.mass - 1) <= 0.005,
        `chama: sobra a fumaça (a massa muda ${((cold.mass / kept.mass - 1) * 100).toFixed(3)} %)`,
    );
    s.app.dispose();
}

async function caseSombra(): Promise<void> {
    const eye = [0, 3.2, 5.5] as const;
    const shot = async (empty: boolean): Promise<ImageData> => {
        const s = await plume({ size: 128, sun: true, floor: true, eye, empty, extinction: 20 });
        await s.app.whenReady({ timeoutMs: 120_000 });
        // A névoa acumula entre quadros: quadros bastantes para a coluna subir e o acúmulo assentar.
        await steps(s.app, 150);
        s.app.step(DT);
        const image = capture(s.app.canvas as HTMLCanvasElement);
        s.app.dispose();
        return image;
    };
    const smoke = await shot(false);
    const clear = await shot(true);
    // A coluna no meio da imagem; o chão debaixo dela (a sombra, a luz vem de cima) e o chão ao lado.
    const column = [0.42, 0.25, 0.58, 0.6] as const;
    // O pé da coluna (o ponto do chão no eixo dela) cai a 72 % da altura da imagem; a coluna tem uns 30 cm de largura.
    const under = [0.47, 0.695, 0.53, 0.74] as const;
    const beside = [0.2, 0.695, 0.3, 0.74] as const;
    const diff = Math.abs(luma(meanRect(smoke, ...column)) - luma(meanRect(clear, ...column)));
    const shade = luma(meanRect(smoke, ...under)) / luma(meanRect(smoke, ...beside));
    const flat = luma(meanRect(clear, ...under)) / luma(meanRect(clear, ...beside));
    log(
        `sombra: a região da coluna muda ${diff.toFixed(2)} de 255 contra a cena sem fumaça; o chão debaixo dela a ${(shade * 100).toFixed(1)} % do chão ao lado (sem fumaça, ${(flat * 100).toFixed(1)} %)`,
    );
    check(
        diff > 3,
        `sombra: a fumaça recebe a luz da cena (a região dela muda ${diff.toFixed(2)})`,
    );
    check(
        shade < 0.92 * flat,
        `sombra: a fumaça projeta sombra no chão (${(shade * 100).toFixed(1)} % contra ${(flat * 100).toFixed(1)} % sem ela)`,
    );
}

async function caseReferencia(): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.stage}: ${e.message}`));
    app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
    app.world.insert(
        new Camera().add(
            new Transform({
                position: [0, 0.75, 4, 1],
                rotation: Transform.lookRotation([0, 0.75, 4], [0, 0.75, 0]),
            }),
        ),
    );
    const box = [1, 1.5, 1] as const;
    const fog = new FogVolume({
        shape: { box: [...box] },
        center: [0, box[1] / 2, 0],
        density: { grid: { size: [9, 13, 9], full: true } },
    });
    app.world.insert(fog);
    const gas = new GasVolume({ volume: fog, voxel: 1 / 16, occupancy: 1, cooling: 0.3 });
    app.world.insert(gas);
    const count = 27;
    const kelvin = 450;
    const amount = 0.002 / count;
    const system = new ParticleSystem({
        capacity: count,
        whenFull: 'wait',
        collision: false,
        attributes: ['temperature'],
    });
    app.world.insert(system.add(new PointSpriteMaterial({ radius: 0.0005 })).add(new Transform()));
    app.world.insert(
        new ParticleSource({ target: system, rate: count * 20, lifetime: 1000 })
            .add(new Transform())
            .add(
                new EmitFunction({
                    code: EMIT_LATTICE,
                    params: { kelvin: 'f32' },
                    values: { kelvin },
                }),
            ),
    );
    app.world.insert(
        new ParticleDeposit({ from: system, to: gas, fields: ['density', 'temperature'], amount }),
    );
    await app.whenReady({ timeoutMs: 120_000 });
    const d = gas.data;
    const params: GasReferenceParams = {
        size: [d.size[0]!, d.size[1]!, d.size[2]!],
        voxel: d.voxel,
        dt: DT,
        lift: [d.up[0]! * d.buoyancy, d.up[1]! * d.buoyancy, d.up[2]! * d.buoyancy],
        fall: [-d.up[0]! * d.weight, -d.up[1]! * d.weight, -d.up[2]! * d.weight],
        vorticity: d.vorticity,
        dissipation: d.dissipation,
        cooling: d.cooling,
        thresholdDensity: d.thresholdDensity,
        thresholdHeat: d.thresholdTemperature,
        iterations: d.iterations,
        relaxation: d.relaxation,
    };
    const origin = [-box[0] / 2, 0, -box[2] / 2];
    const f32 = Math.fround;
    let reference = gasReferenceEmpty();
    const STEPS = 20;
    for (let k = 0; k < STEPS; k++) {
        app.step(DT);
        await new Promise((r) => setTimeout(r, 4));
        // As partículas que o depósito do quadro viu: as vivas, onde estão (paradas).
        const life = (await app.resources.read(system, 'life')) as { flags: number[] };
        const body = (await app.resources.read(system, 'body')) as { pos: number[] };
        const particles = [];
        for (let i = 0; i < system.count; i++) {
            if ((life.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
            particles.push({
                g: [0, 1, 2].map((a) =>
                    f32(f32(f32(body.pos[4 * i + a]!) - f32(origin[a]!)) / f32(d.voxel)),
                ) as [number, number, number],
                warmth: kelvin - d.ambient,
            });
        }
        gasReferenceDeposit(reference, params, particles, amount);
        reference = gasReferenceStep(reference, params);
    }
    // O estado da GPU: os blocos da tabela da fatia mais recente e os voxels deles.
    const table = Uint32Array.from(
        ((await app.resources.read(gas, 'table')) as { w: ArrayLike<number> }).w,
    );
    const state = new Float32Array(
        Uint32Array.from(((await app.resources.read(gas, 'state')) as { w: ArrayLike<number> }).w)
            .buffer,
    );
    const stats = await statsOf(app, gas);
    const layout = brickDataLayout(gas.capacity);
    const bricks = table[6]!;
    const coords = new Int32Array(table.buffer);
    const worst = [0, 0, 0];
    const largest = [0, 0, 0];
    let missing = 0;
    for (let b = 0; b < bricks; b++) {
        const at = layout.bricks + 4 * b;
        const brick = reference.bricks.get(
            gasBrickKey([coords[at]!, coords[at + 1]!, coords[at + 2]!]),
        );
        if (brick === undefined) {
            missing++;
            continue;
        }
        for (let i = 0; i < BRICK_VOXELS * GAS_REFERENCE_WORDS; i++) {
            // A velocidade (as três faces), a fumaça e o calor; a pressão é o ponto de partida das iterações.
            const word = i % GAS_REFERENCE_WORDS;
            if (word === 5) continue;
            const channel = word < 3 ? 0 : word - 2;
            const gpu = state[b * BRICK_VOXELS * GAS_REFERENCE_WORDS + i]!;
            const cpu = brick.cells[i]!;
            worst[channel] = Math.max(worst[channel]!, Math.abs(gpu - cpu));
            largest[channel] = Math.max(largest[channel]!, Math.abs(cpu));
        }
    }
    const error = worst.map((w, c) => w / Math.max(largest[c]!, 1e-12));
    log(
        `referencia: ${bricks} blocos na GPU e ${reference.bricks.size} na referência depois de ${STEPS} passos; a maior diferença da velocidade ${worst[0]!.toExponential(2)} m/s (${(error[0]! * 100).toFixed(4)} % de ${largest[0]!.toFixed(3)}), da fumaça ${worst[1]!.toExponential(2)} (${(error[1]! * 100).toFixed(4)} % de ${largest[1]!.toFixed(4)}), do calor ${worst[2]!.toExponential(2)} (${(error[2]! * 100).toFixed(4)} % de ${largest[2]!.toFixed(2)}); a soma da densidade ${(stats.mass / d.voxel ** 3).toFixed(4)} na GPU e ${reference.stats.mass.toFixed(4)} na referência`,
    );
    check(
        bricks === reference.bricks.size && missing === 0,
        `referencia: os mesmos blocos (${bricks} na GPU, ${reference.bricks.size} na referência, ${missing} sem par)`,
    );
    check(largest[0]! > 0.05, `referencia: o gás se moveu (${largest[0]!.toFixed(3)} m/s)`);
    check(
        error.every((e) => e <= 5e-3),
        `referencia: a velocidade, a fumaça e o calor a ${error.map((e) => (e * 100).toFixed(4)).join(', ')} % da referência (limite 0,5 %)`,
    );
    check(
        Math.abs(stats.mass / d.voxel ** 3 / reference.stats.mass - 1) <= 2e-4,
        `referencia: a soma da densidade a ${((stats.mass / d.voxel ** 3 / reference.stats.mass - 1) * 100).toFixed(4)} % da referência`,
    );
    app.dispose();
}

async function caseTempo(): Promise<void> {
    for (const voxel of [BOX[0] / 32, BOX[0] / 64]) {
        const s = await plume({ profiling: true, voxel });
        await s.app.whenReady({ timeoutMs: 180_000 });
        const frames: Record<string, number>[] = [];
        const off = s.app.events.on('gpuFrameTimed', (e) => {
            frames.push({ ...e.passesMs });
        });
        for (let i = 0; i < 150; i++) {
            s.app.step(DT);
            await new Promise((r) => setTimeout(r, 8));
        }
        off();
        const stats = await statsOf(s.app, s.gas);
        const window = frames.slice(30, 140);
        const median = (label: string): number => {
            const values = window.map((f) => f[label] ?? 0).sort((x, y) => x - y);
            return values[values.length >> 1] ?? 0;
        };
        const labels = [
            ...new Set(
                window.flatMap((f) => Object.keys(f)).filter((l) => l.includes('/GasFlow.')),
            ),
        ];
        const stages = labels.map((l) => [l.slice(l.lastIndexOf('.') + 1), median(l)] as const);
        const total = stages.reduce((sum, [, ms]) => sum + ms, 0);
        const feed = median('physics/ParticleDepositFlow/ParticleDepositFlow');
        const size = s.gas.data.size;
        const capacity = s.gas.capacity;
        const words = gasBufferWords(capacity);
        // Por voxel da capacidade: as duas fatias da tabela e do estado, as fontes, o trabalho e a vizinhança.
        const bytes =
            (4 * (2 * words.table + 2 * words.state + words.sources + words.work + words.links))
            / (capacity.bricks * BRICK_VOXELS);
        log(
            `tempo: ${size.join(' × ')} voxels de ${(voxel * 100).toFixed(2)} cm (${capacity.bricks} blocos, ${s.gas.data.iterations} iterações) em ${window.length} quadros — ${stages.map(([name, ms]) => `${name} ${ms.toFixed(3)}`).join(', ')} ms; o passo ${total.toFixed(3)} ms (${((total / FRAME_MS) * 100).toFixed(1)} % do quadro); o depósito ${feed.toFixed(3)} ms; ${bytes.toFixed(1)} bytes por voxel; divergência que sobra ${stats.residual.toExponential(2)} m/s com ${stats.speed.toFixed(2)} m/s`,
        );
        check(window.length >= 90, `tempo: leituras de GPU suficientes (${window.length} ≥ 90)`);
        if (voxel === BOX[0] / 32) {
            check(
                total <= 0.25 * FRAME_MS,
                `tempo: o passo do gás ${total.toFixed(3)} ms cabe em 25 % do quadro (${(0.25 * FRAME_MS).toFixed(2)} ms)`,
            );
            check(
                stats.residual <= 1e-3 * stats.speed,
                `tempo: com a divergência que sobra ${stats.residual.toExponential(2)} m/s ≤ 0,1 % da velocidade máxima`,
            );
        }
        s.app.dispose();
        await new Promise((r) => setTimeout(r, 500));
    }
}

const CASES: Record<string, () => Promise<void>> = {
    coluna: caseColuna,
    movel: caseMovel,
    obstaculo: caseObstaculo,
    tracador: caseTracador,
    chama: caseChama,
    sombra: caseSombra,
    referencia: caseReferencia,
    tempo: caseTempo,
};

async function main(): Promise<void> {
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && !only.split('-').includes(name)) continue;
        await run();
        await new Promise((r) => setTimeout(r, 500));
    }
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('SMOKE SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
