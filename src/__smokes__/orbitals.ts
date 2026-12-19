// Smoke do campo de densidade amostrado por partículas (spec 047, fase I, US6), pelo caminho de autoria
// (`ParticleSystem({ sample })` com um `HydrogenOrbital` ou um `OrbitalMix` na entidade, e uma `ParticleSource` que
// enche o sistema numa rajada). O raio de Bohr vale 1. Casos:
//   - s1, p2, d3 (T106, SC-006): 1 milhão de partículas amostram |ψ|² dos orbitais 1s, 2p e 3d — a distribuição radial e
//     a angular das amostras contra a analítica (a distância de variação total dos histogramas), e o raio médio; no 2p,
//     os dois lobos com fases opostas na cor;
//   - mistura (T103): a combinação de 1s e 2p — a nuvem oscila de um lado para o outro do núcleo na frequência da
//     diferença das energias;
//   - volume (T104): o mesmo campo como densidade de um `FogVolume` — os dois lobos do 2p acesos e o plano do nó
//     escuro;
//   - superficie (T104, C36): o mesmo campo como superfície de nível (`DensitySurface`) no campo dos fluidos — a do 1s
//     é a esfera do raio em que a densidade vale o nível, e a do 2p são dois lobos separados pelo plano do nó;
//   - tempo (T107): os saltos do caminhante por passo — em quanto tempo simulado a distribuição radial entra no limiar,
//     e o tempo do passe com 1 milhão de partículas.
// Para rodar: `npm run smoke -- orbitals [--query "case=s1"]`. Resultado: `ORBITALS SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    Camera,
    createScene,
    DensitySurface,
    fieldAtlasOffset,
    fieldDataLayout,
    FluidField,
    FogVolume,
    GravityField,
    HydrogenOrbital,
    MaterialFunction,
    NodeGraph,
    nodes,
    OrbitalMix,
    ParticleSource,
    ParticleSystem,
    PointSpriteMaterial,
    SphereEmitterShape,
    Transform,
    type DensityFieldFunction,
    type StagingBufferSpec,
} from 'clayflow/web';
import { PARTICLE_LIFE_FLAG } from '../elements/particles/ParticleLife';
import { FIELD } from '../elements/fields/schemas';
import { hdrLuminance, readHdrTexture } from './support/imageMeasures';
import {
    hydrogenMeanRadius,
    hydrogenPsi,
    hydrogenRadialDensity,
} from '../elements/particles/reference/hydrogen';

function log(msg: string): void {
    console.log(`[orbitals] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const only = new URLSearchParams(location.search).get('case');
const DT = 1 / 60;
/** O limiar da distância de variação total entre o histograma das amostras e a distribuição analítica (SC-006). */
const LIMIT = 0.03;

function check(ok: boolean, msg: string): void {
    log(`${ok ? 'ok' : 'FALHOU'}: ${msg}`);
    if (!ok) failures.push(msg);
}

async function createApp(profiling = false): Promise<Application> {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        ...(profiling ? { profiling: 'passes' as const, profilingCapacity: 2000 } : {}),
    });
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.stage}: ${e.message}`));
    app.events.on('extensionRejected', (e) => failures.push(`extensionRejected: ${e.message}`));
    app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
    app.world.insert(
        new Camera().add(
            new Transform({
                position: [0, 0, 60, 1],
                rotation: Transform.lookRotation([0, 0, 60], [0, 0, 0]),
            }),
        ),
    );
    return app;
}

async function frames(app: Application, n: number): Promise<void> {
    for (let k = 0; k < n; k++) {
        app.step(DT);
        await new Promise((r) => setTimeout(r, 0));
    }
}

/** Um sistema de `count` partículas que amostra `field`, cheio numa rajada sobre a esfera de raio `radius`. */
function sampler(
    app: Application,
    field: DensityFieldFunction,
    count: number,
    radius: number,
    steps?: number,
): ParticleSystem {
    const system = new ParticleSystem({
        capacity: count,
        collision: false,
        sample: { stepSize: 0.5 * radius, ...(steps === undefined ? {} : { steps }) },
    });
    app.world.insert(system.add(field).add(new PointSpriteMaterial()).add(new Transform()));
    app.world.insert(
        new ParticleSource({
            target: system,
            rate: 0,
            // Uma vida longa: as partículas ficam.
            lifetime: 1e6,
            burst: { count, at: 0.1 },
            shape: new SphereEmitterShape(radius, [0, 0, 0], 0),
        }).add(new Transform()),
    );
    return system;
}

/** As posições e as cores das partículas vivas de um sistema, lidas da GPU. */
async function stateOf(
    app: Application,
    system: ParticleSystem,
): Promise<{ positions: Float32Array; colors: Float32Array; alive: number }> {
    const body = (await app.resources.read(system, 'body')) as { pos: number[]; color: number[] };
    const life = (await app.resources.read(system, 'life')) as { flags: number[] };
    const n = life.flags.length;
    const positions = new Float32Array(3 * n);
    const colors = new Float32Array(3 * n);
    let alive = 0;
    for (let i = 0; i < n; i++) {
        if ((life.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
        for (let k = 0; k < 3; k++) {
            positions[3 * alive + k] = body.pos[4 * i + k]!;
            colors[3 * alive + k] = body.color[4 * i + k]!;
        }
        alive++;
    }
    return {
        positions: positions.subarray(0, 3 * alive),
        colors: colors.subarray(0, 3 * alive),
        alive,
    };
}

/** A distância de variação total entre o histograma `counts` e as probabilidades `expected` das mesmas faixas. */
function variation(counts: Float64Array, expected: Float64Array): number {
    let total = 0;
    for (const c of counts) total += c;
    let norm = 0;
    for (const e of expected) norm += e;
    let distance = 0;
    for (let b = 0; b < counts.length; b++)
        distance += Math.abs(counts[b]! / Math.max(total, 1) - expected[b]! / norm);
    return 0.5 * distance;
}

const RADIAL_BINS = 60;
const ANGULAR_BINS = 40;

/** A distância radial das amostras à analítica de (n, l), e o raio médio delas. */
function radialOf(
    positions: Float32Array,
    n: number,
    l: number,
): { distance: number; mean: number; outside: number } {
    const reach = 2.5 * hydrogenMeanRadius(n, l) + 4;
    const counts = new Float64Array(RADIAL_BINS);
    const count = positions.length / 3;
    let mean = 0;
    let outside = 0;
    for (let i = 0; i < count; i++) {
        const r = Math.hypot(positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!);
        mean += r / count;
        const bin = Math.floor((r / reach) * RADIAL_BINS);
        if (bin < RADIAL_BINS) counts[bin]! += 1;
        else outside++;
    }
    // A probabilidade de cada faixa: a integral de P(r) nela (regra do ponto médio, 20 pontos).
    const expected = new Float64Array(RADIAL_BINS);
    const width = reach / RADIAL_BINS;
    for (let b = 0; b < RADIAL_BINS; b++)
        for (let k = 0; k < 20; k++)
            expected[b]! +=
                (hydrogenRadialDensity(n, l, (b + (k + 0.5) / 20) * width) * width) / 20;
    return { distance: variation(counts, expected), mean, outside: outside / Math.max(count, 1) };
}

/** A distância da distribuição de cos θ das amostras à do orbital real (n, l, m), integrada no azimute. */
function angularOf(positions: Float32Array, n: number, l: number, m: number): number {
    const counts = new Float64Array(ANGULAR_BINS);
    const count = positions.length / 3;
    for (let i = 0; i < count; i++) {
        const r = Math.hypot(positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!);
        if (r === 0) continue;
        const c = positions[3 * i + 2]! / r;
        counts[Math.min(ANGULAR_BINS - 1, Math.floor(((c + 1) / 2) * ANGULAR_BINS))]! += 1;
    }
    // A densidade em cos θ: |ψ|² a um raio qualquer, somada no azimute (a parte radial é um fator comum).
    const expected = new Float64Array(ANGULAR_BINS);
    const radius = hydrogenMeanRadius(n, l);
    for (let b = 0; b < ANGULAR_BINS; b++)
        for (let k = 0; k < 10; k++) {
            const c = -1 + (2 * (b + (k + 0.5) / 10)) / ANGULAR_BINS;
            const s = Math.sqrt(1 - c * c);
            for (let a = 0; a < 16; a++) {
                const phi = ((a + 0.5) * 2 * Math.PI) / 16;
                const psi = hydrogenPsi(
                    n,
                    l,
                    m,
                    [radius * s * Math.cos(phi), radius * s * Math.sin(phi), radius * c],
                    1,
                    true,
                );
                expected[b]! += psi[0] * psi[0];
            }
        }
    return variation(counts, expected);
}

/** Um orbital com 1 milhão de partículas: a distribuição radial e a angular contra a analítica. */
async function orbitalCase(
    name: string,
    n: number,
    l: number,
    m: number,
): Promise<{ positions: Float32Array; colors: Float32Array }> {
    const COUNT = 1_000_000;
    const app = await createApp();
    const orbital = new HydrogenOrbital({ n, l, m, real: true });
    const system = sampler(app, orbital, COUNT, orbital.meanRadius);
    await app.whenReady({ timeoutMs: 120_000 });
    // 2 s de simulação.
    await frames(app, 120);
    const state = await stateOf(app, system);
    app.dispose();
    const radial = radialOf(state.positions, n, l);
    const angular = angularOf(state.positions, n, l, m);
    const mean = hydrogenMeanRadius(n, l);
    log(
        `${name}: ${state.alive} partículas no orbital (${n}, ${l}, ${m}) depois de 2 s — a distribuição radial a ${radial.distance.toFixed(4)} da analítica e a angular a ${angular.toFixed(4)} (limite ${LIMIT}); raio médio ${radial.mean.toFixed(3)} (analítico ${mean}); ${(radial.outside * 100).toFixed(3)} % além do histograma`,
    );
    check(state.alive === COUNT, `${name}: o sistema está cheio (${state.alive} de ${COUNT})`);
    check(
        radial.distance <= LIMIT,
        `${name}: a distribuição radial dentro do limiar (${radial.distance.toFixed(4)})`,
    );
    check(
        angular <= LIMIT,
        `${name}: a distribuição angular dentro do limiar (${angular.toFixed(4)})`,
    );
    check(
        Math.abs(radial.mean / mean - 1) <= 0.02,
        `${name}: o raio médio a ${((radial.mean / mean - 1) * 100).toFixed(2)} % do analítico (limite 2 %)`,
    );
    return state;
}

async function caseS1(): Promise<void> {
    await orbitalCase('s1', 1, 0, 0);
}

async function caseP2(): Promise<void> {
    const { positions, colors } = await orbitalCase('p2', 2, 1, 0);
    // Os dois lobos do 2p_z: a fase 0 de um lado do plano z = 0, π do outro — as cores opostas.
    const up = [0, 0, 0];
    const down = [0, 0, 0];
    let ups = 0;
    let downs = 0;
    let mixed = 0;
    const count = positions.length / 3;
    for (let i = 0; i < count; i++) {
        const above = positions[3 * i + 2]! > 0;
        for (let k = 0; k < 3; k++) (above ? up : down)[k]! += colors[3 * i + k]!;
        if (above) ups++;
        else downs++;
        // O vermelho da cor diz o lobo: 1 na fase 0, 0 na fase π.
        if (colors[3 * i]! > 0.5 !== above) mixed++;
    }
    const meanUp = up.map((v) => v / Math.max(ups, 1));
    const meanDown = down.map((v) => v / Math.max(downs, 1));
    const fmt = (c: number[]): string => c.map((v) => v.toFixed(3)).join(', ');
    log(
        `p2: o lobo de cima com ${ups} partículas, cor média (${fmt(meanUp)}); o de baixo com ${downs}, cor média (${fmt(meanDown)}); ${mixed} com a cor do outro lobo`,
    );
    check(
        meanUp[0]! > 0.99 && meanDown[0]! < 0.01 && meanDown[1]! > 0.74 && meanDown[2]! > 0.74,
        'p2: os dois lobos têm fases opostas (vermelho num, ciano no outro)',
    );
    check(mixed === 0, `p2: nenhuma partícula com a fase do outro lobo (${mixed})`);
    check(
        Math.abs(ups / count - 0.5) <= 0.005,
        `p2: metade em cada lobo (${((ups / count) * 100).toFixed(2)} %)`,
    );
}

async function caseD3(): Promise<void> {
    await orbitalCase('d3', 3, 2, 0);
}

/** A combinação de 1s e 2p_z: a nuvem vai de um lado ao outro do núcleo na frequência da diferença das energias. */
async function caseMistura(): Promise<void> {
    const COUNT = 200_000;
    // Um ciclo por segundo: a diferença das energias é 3/8 Hartree.
    const mix = new OrbitalMix({
        a: { n: 1, l: 0, m: 0 },
        b: { n: 2, l: 1, m: 0 },
        rate: (2 * Math.PI) / 0.375,
    });
    const app = await createApp();
    // O salto na escala do 2p (o estado mais largo da mistura), 16 saltos por passo.
    const system = sampler(app, mix, COUNT, 5, 16);
    await app.whenReady({ timeoutMs: 120_000 });
    await frames(app, 60);
    // O z médio da nuvem a cada 2 quadros, por 3 s.
    const series: number[] = [];
    for (let k = 0; k < 90; k++) {
        await frames(app, 2);
        const { positions } = await stateOf(app, system);
        let z = 0;
        const n = positions.length / 3;
        for (let i = 0; i < n; i++) z += positions[3 * i + 2]! / n;
        series.push(z);
    }
    app.dispose();
    // A frequência pelas passagens por zero (subindo), interpoladas.
    const crossings: number[] = [];
    for (let k = 1; k < series.length; k++)
        if (series[k - 1]! < 0 && series[k]! >= 0)
            crossings.push(k - 1 + -series[k - 1]! / (series[k]! - series[k - 1]!));
    const period =
        crossings.length >= 2
            ? ((crossings[crossings.length - 1]! - crossings[0]!) / (crossings.length - 1)) * 2 * DT
            : Number.NaN;
    const amplitude = (Math.max(...series) - Math.min(...series)) / 2;
    // A amplitude analítica de ⟨z⟩ da mistura meio a meio: 2·√½·√½·⟨1s|z|2p_z⟩ = 128·√2/243.
    const expected = (128 * Math.SQRT2) / 243;
    log(
        `mistura: ${COUNT} partículas na combinação de 1s e 2p — o z médio oscila com período ${period.toFixed(4)} s (esperado ${(1).toFixed(4)}) e amplitude ${amplitude.toFixed(3)} (analítica ${expected.toFixed(3)}), ${crossings.length} ciclos medidos`,
    );
    check(
        mix.frequency > 6.28 && mix.frequency < 6.29,
        `mistura: a frequência declarada é a da diferença das energias (${mix.frequency.toFixed(4)} rad/s)`,
    );
    check(
        Math.abs(period - 1) <= 0.02,
        `mistura: a nuvem oscila na frequência esperada (período ${period.toFixed(4)} s, limite 2 %)`,
    );
    check(
        Math.abs(amplitude / expected - 1) <= 0.1,
        `mistura: os caminhantes seguem o campo (amplitude a ${((amplitude / expected - 1) * 100).toFixed(1)} % da analítica, limite 10 %)`,
    );
}

/** Os saltos por passo: o tempo simulado até a distribuição radial do 2p entrar no limiar, e o tempo do passe. */
async function caseTempo(): Promise<void> {
    const COUNT = 1_000_000;
    const rows: { steps: number; seconds: number; ms: number }[] = [];
    for (const steps of [1, 2, 4, 8]) {
        const app = await createApp(true);
        const orbital = new HydrogenOrbital({ n: 2, l: 1, m: 0, real: true });
        const system = sampler(app, orbital, COUNT, orbital.meanRadius, steps);
        await app.whenReady({ timeoutMs: 120_000 });
        const timed: number[] = [];
        const off = app.events.on('gpuFrameTimed', (e) => {
            let walk = 0;
            for (const [label, ms] of Object.entries(e.passesMs))
                if (label.includes('EmitterFlow.walk')) walk += ms;
            timed.push(walk);
        });
        let seconds = Number.NaN;
        // Até 4 s de simulação, conferindo a cada 10 quadros.
        for (let f = 10; f <= 240; f += 10) {
            for (let k = 0; k < 10; k++) {
                app.step(DT);
                await new Promise((r) => setTimeout(r, 4));
            }
            const { positions } = await stateOf(app, system);
            if (radialOf(positions, 2, 1).distance <= LIMIT) {
                seconds = f * DT;
                break;
            }
        }
        // O tempo do passe com o sistema cheio: mais 60 quadros, só eles.
        timed.length = 0;
        for (let k = 0; k < 60; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 8));
        }
        off();
        app.dispose();
        const sorted = timed.filter((ms) => ms > 0).sort((x, y) => x - y);
        rows.push({ steps, seconds, ms: sorted[sorted.length >> 1] ?? Number.NaN });
    }
    for (const row of rows)
        log(
            `tempo: ${row.steps} saltos por passo — a distribuição radial do 2p entra no limiar em ${row.seconds.toFixed(2)} s de simulação; o passe do caminhante com 1 milhão de partículas leva ${row.ms.toFixed(3)} ms (${((row.ms / (1000 / 60)) * 100).toFixed(1)} % do quadro de 60 Hz)`,
        );
    const fits = rows.filter((row) => row.seconds <= 2 && row.ms <= 0.25 * (1000 / 60));
    const chosen = fits[0];
    log(
        chosen === undefined
            ? 'tempo: nenhum número de saltos cumpre o limiar em 2 s dentro de 25 % do quadro'
            : `tempo: o menor número de saltos que cumpre o limiar em 2 s dentro de 25 % do quadro é ${chosen.steps}`,
    );
    check(
        chosen !== undefined,
        'tempo: há um número de saltos que cumpre o critério (2 s e 25 % do quadro)',
    );
}

/**
 * O mesmo campo como volume (T104): o 2p como densidade de um `FogVolume` que emite luz, visto de lado — os dois lobos
 * acesos e o plano do nó, entre eles, escuro.
 */
async function caseVolume(): Promise<void> {
    const SIZE = 128;
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.stage}: ${e.message}`));
    app.events.on('extensionRejected', (e) => failures.push(`extensionRejected: ${e.message}`));
    app.world.remove(app.defaults.ambient);
    // A câmera no eixo y, com o eixo z do orbital na horizontal da imagem.
    const camera = new Camera({ fov: Math.PI / 3, near: 0.5, far: 200 });
    app.world.insert(
        camera.add(
            new Transform({
                position: [0, 40, 0, 1],
                rotation: Transform.lookRotation([0, 40, 0], [0, 0, 0], [1, 0, 0]),
            }),
        ),
    );
    const orbital = new HydrogenOrbital({ n: 2, l: 1, m: 0, real: true });
    app.world.insert(
        new FogVolume({
            shape: { sphere: 16 },
            center: [0, 0, 0],
            density: orbital.fog(100),
            extinction: 0.05,
            albedo: [0, 0, 0],
            emission: [1, 1, 1],
        }),
    );
    await app.whenReady({ timeoutMs: 120_000 });
    await frames(app, 40);
    const texture = app.resources.textureOf(app.defaults.targets, 'color');
    if (texture === undefined) throw new Error('alvo HDR não alocado');
    const image = await readHdrTexture(app, texture);
    app.dispose();
    // A luminância numa linha pelo centro, ao longo de cada eixo da imagem: o perfil com dois picos é o do eixo z.
    const mid = SIZE >> 1;
    // O que a névoa acrescenta ao fundo da cena (o canto da imagem fica fora da esfera do volume).
    const background = hdrLuminance(image, 1, 1);
    const row = Array.from({ length: SIZE }, (_, x) => hdrLuminance(image, x, mid) - background);
    const column = Array.from({ length: SIZE }, (_, y) => hdrLuminance(image, mid, y) - background);
    const lobes = (
        line: number[],
    ): { center: number; low: number; high: number; edge: number } => ({
        center: line[mid]!,
        low: Math.max(...line.slice(0, mid - 4)),
        high: Math.max(...line.slice(mid + 4)),
        edge: Math.max(line[1]!, line[SIZE - 2]!),
    });
    const a = lobes(row);
    const b = lobes(column);
    // O eixo dos lobos é o de maior contraste entre os picos e o centro.
    const along =
        Math.min(a.low, a.high) / Math.max(a.center, 1e-9)
        > Math.min(b.low, b.high) / Math.max(b.center, 1e-9)
            ? a
            : b;
    const across = along === a ? b : a;
    log(
        `volume: o 2p como névoa que emite — ao longo do eixo dos lobos a luminância vale ${along.low.toExponential(2)} e ${along.high.toExponential(2)} nos lobos, ${along.center.toExponential(2)} no plano do nó e ${along.edge.toExponential(2)} na borda; no eixo cruzado o maior valor é ${Math.max(across.low, across.high).toExponential(2)}`,
    );
    check(along.low > 0 && along.high > 0, 'volume: os lobos acendem');
    check(
        along.center <= 0.25 * Math.min(along.low, along.high),
        `volume: o plano do nó é escuro (${(along.center / Math.min(along.low, along.high)).toFixed(3)} dos lobos, limite 0,25)`,
    );
    check(
        Math.abs(along.low / along.high - 1) <= 0.1,
        `volume: os dois lobos são iguais (${(along.low / along.high).toFixed(3)})`,
    );
    check(
        Math.abs(along.edge) <= 0.05 * along.high,
        'volume: longe do núcleo a névoa some (a borda da imagem igual ao fundo)',
    );
}

/** A distância com sinal do campo dos fluidos num ponto, lida da GPU (a amostra trilinear dos voxels do bloco). */
async function fieldDistance(app: Application): Promise<(p: readonly number[]) => number> {
    const field = app.world.findResource(FluidField.schema, FluidField);
    if (field === undefined) throw new Error('sem FluidField na cena');
    const read = async (id: string): Promise<ArrayBuffer> => {
        const spec = app.resources.bufferOf(field, id);
        if (spec === undefined) throw new Error(`FluidField.${id} sem buffer`);
        const staging = app.core.create<StagingBufferSpec>({
            kind: 'buffer',
            subkind: 'staging',
            discriminator: `orbitals_field_${id}_${spec.byteSize}`,
            byteSize: spec.byteSize,
        });
        app.core.record('orbitals-field-readback', (frame) => {
            frame.copy(spec as Parameters<typeof frame.copy>[0], staging, spec.byteSize);
        });
        app.core.submit();
        const out = await app.core.readback(staging);
        app.core.destroy(staging);
        return out;
    };
    const counts = new Uint32Array(await read('counts'));
    const data = await read('data');
    const B = FIELD.brick;
    const S = B + 4;
    const bricks = new Int32Array(
        data,
        fieldDataLayout(field.capacity).bricks * 4,
        field.capacity.bricks * 4,
    );
    const voxels = new Float32Array(
        data,
        fieldAtlasOffset(field.capacity) * 4,
        field.capacity.bricks * S ** 3,
    );
    const voxel = FIELD.voxel * 0.05;
    const index = new Map<string, number>();
    for (let k = 0; k < Math.min(counts[0]!, field.capacity.bricks); k++)
        index.set(`${bricks[4 * k]},${bricks[4 * k + 1]},${bricks[4 * k + 2]}`, k);
    log(`superficie: ${index.size} blocos no campo`);
    return (p) => {
        const b = p.map((v) => Math.floor(v / (voxel * B)));
        const k = index.get(b.join(','));
        if (k === undefined) return 3 * FIELD.band * voxel;
        const g = p.map((v, a) => v / voxel - 0.5 - b[a]! * B);
        const base = g.map((v) => Math.floor(v));
        const f = g.map((v, a) => v - base[a]!);
        let out = 0;
        for (let c = 0; c < 8; c++) {
            const o = [c & 1, (c >> 1) & 1, c >> 2];
            const v = o.map((d, a) => Math.min(B + 1, Math.max(-2, base[a]! + d)) + 2);
            const w = o.reduce((acc, d, a) => acc * (d === 1 ? f[a]! : 1 - f[a]!), 1);
            out += w * voxels[k * S * S * S + v[0]! + S * (v[1]! + S * v[2]!)]!;
        }
        return out;
    };
}

/** Um material fosco para a superfície de nível (a aparência pelo grafo). */
function surfaceLook(): MaterialFunction {
    return new MaterialFunction({
        graph: new NodeGraph({
            nodes: {
                look: nodes.bsdf.diffuse.with({ color: [0.3, 0.5, 0.9] }),
                material_out: nodes.output.closure,
            },
            links: [['look.value', 'material_out.closure']],
            output: 'material_out.value',
        }),
    });
}

/**
 * O mesmo campo como superfície de nível (T104, C36): a `DensitySurface` na entidade do orbital entra no campo dos
 * fluidos. O voxel do campo mede 2,5 cm (o espaçamento padrão das partículas, 5 cm). No 1s (raio de Bohr 10 cm), o
 * nível é a densidade a 30 cm do núcleo: a distância do campo em pontos dessa esfera é zero a menos de meio voxel,
 * negativa dentro e positiva fora. No 2p real (eixo z), o nível é metade do pico: dentro dos dois lobos a distância é
 * negativa, e no plano do nó, positiva.
 */
async function caseSuperficie(): Promise<void> {
    const BOHR = 0.1;
    const VOXEL = FIELD.voxel * 0.05;
    {
        const app = await createApp();
        const RADIUS = 0.3;
        const psi = hydrogenPsi(1, 0, 0, [RADIUS, 0, 0], BOHR);
        app.world.insert(
            new HydrogenOrbital({ n: 1, l: 0, m: 0, bohr: BOHR })
                .add(new DensitySurface({ level: psi[0] ** 2 + psi[1] ** 2, size: [1, 1, 1] }))
                .add(surfaceLook()),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        await frames(app, 6);
        const phi = await fieldDistance(app);
        let worst = 0;
        let inside = -Infinity;
        let outside = Infinity;
        // 200 direções pela espiral de Fibonacci.
        for (let k = 0; k < 200; k++) {
            const z = 1 - (2 * (k + 0.5)) / 200;
            const a = k * Math.PI * (3 - Math.sqrt(5));
            const d = [Math.sqrt(1 - z * z) * Math.cos(a), Math.sqrt(1 - z * z) * Math.sin(a), z];
            worst = Math.max(worst, Math.abs(phi(d.map((v) => v * RADIUS))));
            inside = Math.max(inside, phi(d.map((v) => v * (RADIUS - 2 * VOXEL))));
            outside = Math.min(outside, phi(d.map((v) => v * (RADIUS + 2 * VOXEL))));
        }
        app.dispose();
        check(
            worst <= 0.5 * VOXEL,
            `superficie: no 1s, a distância do campo na esfera de ${RADIUS * 100} cm vale no pior ponto ${(worst / VOXEL).toFixed(3)} voxel (limite 0,5)`,
        );
        check(
            inside < -VOXEL && outside > VOXEL,
            `superficie: no 1s, 2 voxels para dentro a distância é negativa (${(inside / VOXEL).toFixed(2)} voxel no pior ponto) e 2 para fora, positiva (${(outside / VOXEL).toFixed(2)})`,
        );
    }
    {
        const app = await createApp();
        // O pico de |ψ|² do 2p real fica no eixo z, a 2 raios de Bohr do núcleo.
        const peak = hydrogenPsi(2, 1, 0, [0, 0, 2 * BOHR], BOHR, true)[0] ** 2;
        app.world.insert(
            new HydrogenOrbital({ n: 2, l: 1, m: 0, bohr: BOHR, real: true })
                .add(new DensitySurface({ level: 0.5 * peak, size: [1.6, 1.6, 1.6] }))
                .add(surfaceLook()),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        await frames(app, 6);
        const phi = await fieldDistance(app);
        const up = phi([0, 0, 2 * BOHR]);
        const down = phi([0, 0, -2 * BOHR]);
        // O plano do nó (z = 0), numa grade de pontos.
        let node = Infinity;
        for (let i = -4; i <= 4; i++)
            for (let j = -4; j <= 4; j++) node = Math.min(node, phi([i * 0.05, j * 0.05, 0]));
        app.dispose();
        check(
            up < -VOXEL && down < -VOXEL,
            `superficie: no 2p, o centro dos dois lobos fica dentro (${(up / VOXEL).toFixed(2)} e ${(down / VOXEL).toFixed(2)} voxel)`,
        );
        check(
            Math.abs(up - down) <= 0.25 * VOXEL,
            `superficie: no 2p, os dois lobos são iguais (diferença de ${(Math.abs(up - down) / VOXEL).toFixed(3)} voxel)`,
        );
        check(
            node > VOXEL,
            `superficie: no 2p, o plano do nó fica fora (${(node / VOXEL).toFixed(2)} voxel no pior ponto)`,
        );
    }
}

const CASES: Record<string, () => Promise<void>> = {
    volume: caseVolume,
    superficie: caseSuperficie,
    s1: caseS1,
    p2: caseP2,
    d3: caseD3,
    mistura: caseMistura,
    tempo: caseTempo,
};

async function main(): Promise<void> {
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && !only.split('-').includes(name)) continue;
        log(`caso ${name}`);
        await run();
        await new Promise((r) => setTimeout(r, 500));
    }
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('ORBITALS SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
