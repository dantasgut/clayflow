// Smoke das partículas que emitem luz (spec 047, fase F, US4). A cena: um quarto escuro de 2 m (paredes e teto pretos,
// sem sol nem lâmpada) com o chão branco, e brasas — partículas de um `ParticleSystem` desenhadas como sprites com
// emissão — suspensas no meio dele. A luz que chega ao chão só pode vir das brasas, pelo transporte de luz da cena
// (`GlobalIllumination`), sem uma luz declarada por partícula. A conta exata: a irradiância de uma esfera de radiância
// L e raio r, inteira à vista, num ponto a distância d dela é L · π · (r/d)² · cos θ; o chão difuso devolve albedo/π
// dela. As brasas tapam umas às outras (mil de 1 cm naquela caixa tiram uns 10 % da luz): a conta desconta de cada uma
// a parte que o ponto não vê. Casos:
//   - parede (T068–T070, SC-008): mil brasas paradas — a radiância do chão em cinco pontos contra a soma exata das mil
//     esferas (as posições lidas da GPU), dentro do limiar; e com o dobro da intensidade, o dobro da luz;
//   - movendo (T072): as mesmas brasas andando a cada quadro — a luz do chão contra a soma exata das posições lidas no
//     mesmo instante;
//   - esfria (T070): a emissão pela temperatura — a 1500 K o verde da luz do chão é o da intensidade (o corpo negro é
//     relativo ao verde a 1500 K) e a luz é quente (mais vermelho que azul); as brasas esfriam (`particle_update`) e a
//     luz cai com elas;
//   - tempo (T074): o tempo do amostrador de emissores e da estrutura de raios com mil e com cem mil brasas, e o ruído
//     da luz do chão com muitas brasas pequenas.
// Para rodar: `npm run smoke -- embers [--query "case=parede"]`. Resultado: `EMBERS SMOKE PASSED` ou `FAIL: …`.
import {
    EmitFunction,
    GlobalIllumination,
    GravityField,
    PARTICLE_LIFE_FLAG,
    ParticleSource,
    ParticleSystem,
    PointSpriteMaterial,
    Transform,
    UpdateFunction,
    type Application,
} from 'clayflow/web';
import { settle } from './support/extensionScenes';
import { buildGiScene, giApp, projectPoint, type GiScene, type Vec3 } from './support/giScenes';
import { hdrAt, readHdrTexture, type HdrImage } from './support/imageMeasures';

function log(msg: string): void {
    console.log(`[embers] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const engineErrors: string[] = [];
const only = new URLSearchParams(location.search).get('case');
const DT = 1 / 60;
const FRAME_MS = 1000 / 60;

function check(ok: boolean, msg: string): void {
    log(`${ok ? 'ok' : 'FALHOU'}: ${msg}`);
    if (!ok) failures.push(msg);
}

const T = 0.15;
const BLACK: Vec3 = [0, 0, 0];
const FLOOR_ALBEDO = 0.7;

/** O quarto: o chão branco (região 1), as paredes e o teto pretos; aberto na frente (+z), de onde a câmera olha. */
function darkRoom(): GiScene {
    return {
        slabs: [
            {
                id: 1,
                min: [-1, -T, -1],
                max: [1, 0, 1],
                color: [FLOOR_ALBEDO, FLOOR_ALBEDO, FLOOR_ALBEDO],
            },
            { id: 2, min: [-1, -T, -1 - T], max: [1, 2 + T, -1], color: BLACK },
            { id: 3, min: [-1 - T, -T, -1 - T], max: [-1, 2 + T, 1], color: BLACK },
            { id: 4, min: [1, -T, -1 - T], max: [1 + T, 2 + T, 1], color: BLACK },
            { id: 5, min: [-1, 2, -1], max: [1, 2 + T, 1], color: BLACK },
        ],
        camera: { position: [0, 1.6, 4.2], target: [0, 0.6, 0], fovY: (40 * Math.PI) / 180 },
        probeCenter: [0, 1, 0],
        regions: new Map([[1, 'chão']]),
    };
}

/** Os pontos do chão onde a luz é medida (longe das paredes e fora da projeção das brasas na imagem). */
const FLOOR_POINTS: readonly Vec3[] = [
    [0, 0, 0.55],
    [-0.5, 0, 0.55],
    [0.5, 0, 0.55],
    [-0.3, 0, 0.8],
    [0.3, 0, 0.8],
];

/**
 * As brasas: `data.count` numa rede de lado `data.side` dentro de uma caixa de 1,2 × 0,6 × 1,2 m centrada a 1,3 m do
 * chão, cada uma deslocada por um sorteio dentro da célula dela; a velocidade `data.drift` em x, para um lado nas de
 * índice par e para o outro nas de ímpar; a temperatura `data.kelvin`.
 */
const EMIT_EMBERS = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    let n = data.side;
    let cell = vec3f(f32(i % n), f32((i / n) % n), f32(i / (n * n)));
    let jitter = vec3f(emit_rand(i, seed, 0u), emit_rand(i, seed, 1u), emit_rand(i, seed, 2u));
    p.position = vec3f(-0.6, 1.0, -0.6) + (cell + jitter) / f32(n) * vec3f(1.2, 0.6, 1.2);
    p.velocity = vec3f(select(-data.drift, data.drift, (i & 1u) == 0u), 0.0, 0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    emitted_attributes.temperature = data.kelvin;
    return p;
}`;

/** A brasa esfria: a temperatura cai da de nascimento à ambiente (300 K) com a idade. */
const UPDATE_COOL = `
fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange {
    var c = particle_keep(p);
    c.attributes.temperature = 300.0 + (data.kelvin - 300.0) * exp(-max(p.age - data.hold, 0.0) / data.tau);
    return c;
}`;

interface EmberOptions {
    readonly count: number;
    /** O raio de cada brasa (m) e a intensidade da emissão. */
    readonly radius: number;
    readonly emission: number;
    /** A emissão pela temperatura (o corpo negro) em vez da cor da partícula. */
    readonly temperature?: { readonly kelvin: number; readonly hold: number; readonly tau: number };
    /** A velocidade das brasas em x (m/s). */
    readonly drift?: number;
    readonly size?: { readonly width: number; readonly height: number };
    readonly profiling?: boolean;
}

interface Session {
    readonly app: Application;
    readonly scene: GiScene;
    readonly system: ParticleSystem;
    readonly material: PointSpriteMaterial;
    readonly options: EmberOptions;
    readonly width: number;
    readonly height: number;
    step(frames: number): Promise<void>;
    read(): Promise<HdrImage>;
    close(): void;
}

/** Abre o quarto com as brasas e a iluminação global; espera os programas dela ficarem prontos. */
async function open(options: EmberOptions): Promise<Session> {
    const width = options.size?.width ?? 320;
    const height = options.size?.height ?? 240;
    const { app, canvas } = await giApp(
        width,
        height,
        engineErrors,
        undefined,
        options.profiling === true ? 'passes' : undefined,
    );
    const ready = { revision: -1, at: 0 };
    app.events.on('globalIlluminationReady', (e) => {
        ready.revision = e.revision;
        ready.at = performance.now();
    });
    const scene = darkRoom();
    buildGiScene(app, scene, width / height);
    app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
    const system = new ParticleSystem({
        capacity: options.count,
        whenFull: 'wait',
        collision: false,
        attributes: ['temperature'],
    });
    const material = new PointSpriteMaterial({
        radius: options.radius,
        color: [1, 1, 1, 1],
        emission: options.emission,
        emissionFrom: options.temperature === undefined ? 0 : 1,
    });
    system.add(material).add(new Transform());
    if (options.temperature !== undefined)
        system.add(
            new UpdateFunction({
                code: UPDATE_COOL,
                params: { kelvin: 'f32', hold: 'f32', tau: 'f32' },
                values: { ...options.temperature },
            }),
        );
    app.world.insert(system);
    app.world.insert(
        new ParticleSource({ target: system, rate: options.count * 60, lifetime: 1000 })
            .add(new Transform())
            .add(
                new EmitFunction({
                    code: EMIT_EMBERS,
                    params: { side: 'u32', drift: 'f32', kelvin: 'f32' },
                    values: {
                        side: Math.ceil(Math.cbrt(options.count)),
                        drift: options.drift ?? 0,
                        kelvin: options.temperature?.kelvin ?? 0,
                    },
                }),
            ),
    );
    app.world.insert(
        new GlobalIllumination({
            quality: 'high',
            bounces: 3,
            probeSpacing: 0.3,
            cascades: 1,
            center: scene.probeCenter,
        }),
    );
    // Tempo real para os programas do desenho e da iluminação global compilarem.
    await settle(app, 2500);
    const limit = performance.now() + 120_000;
    while (ready.revision < 0 || performance.now() - ready.at < 1000) {
        if (performance.now() > limit)
            throw new Error(
                `a iluminação global não ficou pronta em 120 s (${engineErrors.join(' | ')})`,
            );
        await settle(app, 100);
    }
    return {
        app,
        scene,
        system,
        material,
        options,
        width,
        height,
        async step(frames) {
            for (let i = 0; i < frames; i++) {
                app.step(DT);
                if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
            }
        },
        async read() {
            const texture = app.resources.textureOf(app.defaults.targets, 'color');
            if (texture === undefined) throw new Error('alvo HDR não alocado');
            return readHdrTexture(app, texture);
        },
        close() {
            app.dispose();
            canvas.remove();
        },
    };
}

/** As posições das brasas vivas, lidas da GPU. */
async function embersOf(s: Session): Promise<Vec3[]> {
    const life = (await s.app.resources.read(s.system, 'life')) as { flags: number[] };
    const body = (await s.app.resources.read(s.system, 'body')) as { pos: number[] };
    const out: Vec3[] = [];
    for (let i = 0; i < s.system.count; i++)
        if ((life.flags[i]! & PARTICLE_LIFE_FLAG.alive) !== 0)
            out.push([body.pos[4 * i]!, body.pos[4 * i + 1]!, body.pos[4 * i + 2]!]);
    return out;
}

/** A caixa em que as brasas nascem (a rede de `EMIT_EMBERS`). */
const CLOUD = { min: [-0.6, 1.0, -0.6], max: [0.6, 1.6, 0.6] } as const;

/** O comprimento do segmento de `a` a `b` dentro da caixa das brasas, alargada de `grow` em x (as que andam). */
function insideCloud(a: Vec3, b: Vec3, grow: number): number {
    let t0 = 0;
    let t1 = 1;
    for (let k = 0; k < 3; k++) {
        const lo = CLOUD.min[k]! - (k === 0 ? grow : 0);
        const hi = CLOUD.max[k]! + (k === 0 ? grow : 0);
        const d = b[k]! - a[k]!;
        if (Math.abs(d) < 1e-12) {
            if (a[k]! < lo || a[k]! > hi) return 0;
            continue;
        }
        const u = (lo - a[k]!) / d;
        const v = (hi - a[k]!) / d;
        t0 = Math.max(t0, Math.min(u, v));
        t1 = Math.min(t1, Math.max(u, v));
    }
    return t1 > t0 ? (t1 - t0) * Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) : 0;
}

/**
 * A fração da esfera `e` (raio `radius`) que o ponto `p` vê por entre as outras: oito raios do ponto a pontos do disco
 * dela voltado para ele, cada um testado contra todas as outras esferas.
 */
function visibleFraction(embers: readonly Vec3[], self: number, radius: number, p: Vec3): number {
    const e = embers[self]!;
    const d = [e[0] - p[0], e[1] - p[1], e[2] - p[2]];
    const dist = Math.hypot(d[0]!, d[1]!, d[2]!);
    const w = d.map((x) => x / dist);
    // Dois eixos do disco, perpendiculares ao raio.
    const pick = Math.abs(w[1]!) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = [
        w[1]! * pick[2]! - w[2]! * pick[1]!,
        w[2]! * pick[0]! - w[0]! * pick[2]!,
        w[0]! * pick[1]! - w[1]! * pick[0]!,
    ];
    const ul = Math.hypot(u[0]!, u[1]!, u[2]!);
    for (let k = 0; k < 3; k++) u[k]! /= ul;
    const v = [
        w[1]! * u[2]! - w[2]! * u[1]!,
        w[2]! * u[0]! - w[0]! * u[2]!,
        w[0]! * u[1]! - w[1]! * u[0]!,
    ];
    let seen = 0;
    const SAMPLES = 8;
    for (let k = 0; k < SAMPLES; k++) {
        // Oito pontos de mesma área no disco: dois anéis de quatro.
        const ring = 0.5 * radius * (k < 4 ? 1 : 1.7);
        const angle = (k % 4) * 1.5707963 + (k < 4 ? 0 : 0.7853982);
        const cx = ring * Math.cos(angle);
        const cy = ring * Math.sin(angle);
        const target = [0, 1, 2].map((a) => e[a]! + cx * u[a]! + cy * v[a]!);
        const dir = [0, 1, 2].map((a) => target[a]! - p[a]!);
        const length = Math.hypot(dir[0]!, dir[1]!, dir[2]!);
        let blocked = false;
        for (let j = 0; j < embers.length && !blocked; j++) {
            if (j === self) continue;
            const o = embers[j]!;
            const t =
                ((o[0] - p[0]) * dir[0]! + (o[1] - p[1]) * dir[1]! + (o[2] - p[2]) * dir[2]!)
                / (length * length);
            if (t <= 0 || t >= 1) continue;
            const q = [0, 1, 2].map((a) => p[a]! + t * dir[a]! - o[a]!);
            blocked = q[0]! * q[0]! + q[1]! * q[1]! + q[2]! * q[2]! < radius * radius;
        }
        if (!blocked) seen++;
    }
    return seen / SAMPLES;
}

/**
 * A irradiância das esferas em `embers` (raio `radius`, radiância 1) num ponto do chão (a normal +y): de cada uma,
 * π · (r/d)² · cos θ, vezes a parte dela que o ponto vê por entre as outras — contada raio a raio (`'traced'`), ou, com
 * brasas demais para isso, pela atenuação média da nuvem no trecho que o raio cruza dela (`'mean'`: e^(−n · π r² ·
 * trecho), n as brasas por volume; `grow`: quanto a nuvem alargou em x).
 */
function floorIrradiance(
    embers: readonly Vec3[],
    radius: number,
    p: Vec3,
    occlusion: 'traced' | 'mean',
    grow = 0,
): number {
    const volume =
        (CLOUD.max[0] - CLOUD.min[0] + 2 * grow)
        * (CLOUD.max[1] - CLOUD.min[1])
        * (CLOUD.max[2] - CLOUD.min[2]);
    const sigma = (embers.length / volume) * Math.PI * radius * radius;
    let sum = 0;
    for (let i = 0; i < embers.length; i++) {
        const e = embers[i]!;
        const d = [e[0] - p[0], e[1] - p[1], e[2] - p[2]];
        const d2 = d[0]! * d[0]! + d[1]! * d[1]! + d[2]! * d[2]!;
        const seen =
            occlusion === 'traced'
                ? visibleFraction(embers, i, radius, p)
                : Math.exp(-sigma * insideCloud(p, e, grow));
        sum += (seen * Math.PI * radius * radius * (d[1]! / Math.sqrt(d2))) / d2;
    }
    return sum;
}

/** A radiância (rgb) do chão em volta do ponto `p`: a mediana de uma janela de 9 × 9 pixels, por canal. */
function floorRadiance(s: Session, img: HdrImage, p: Vec3): number[] {
    const [cx, cy] = projectPoint(s.scene, s.width, s.height, p).map(Math.round) as [
        number,
        number,
    ];
    const samples: number[][] = [[], [], []];
    for (let y = cy - 4; y <= cy + 4; y++)
        for (let x = cx - 4; x <= cx + 4; x++) {
            const c = hdrAt(img, x, y);
            for (let k = 0; k < 3; k++) samples[k]!.push(c[k]!);
        }
    return samples.map((v) => v.sort((a, b) => a - b)[v.length >> 1]!);
}

/** A luz medida e a exata nos pontos do chão: a radiância do verde em cada um e a razão média medida/exata. */
async function floorLight(
    s: Session,
    radiance: number,
    grow = 0,
): Promise<{ measured: number[][]; exact: number[]; ratio: number; worst: number }> {
    const img = await s.read();
    const embers = await embersOf(s);
    const measured = FLOOR_POINTS.map((p) => floorRadiance(s, img, p));
    const exact = FLOOR_POINTS.map(
        (p) =>
            (FLOOR_ALBEDO / Math.PI)
            * radiance
            * floorIrradiance(
                embers,
                s.options.radius,
                p,
                embers.length <= 2000 ? 'traced' : 'mean',
                grow,
            ),
    );
    const ratios = measured.map((m, k) => m[1]! / exact[k]!);
    return {
        measured,
        exact,
        ratio: ratios.reduce((a, b) => a + b, 0) / ratios.length,
        worst: Math.max(...ratios.map((r) => Math.abs(r - 1))),
    };
}

const fmt = (v: readonly number[]): string => v.map((x) => x.toFixed(3)).join(', ');

async function caseParede(): Promise<void> {
    const options = { count: 1000, radius: 0.01, emission: 40 };
    const s = await open(options);
    await s.step(300);
    const a = await floorLight(s, options.emission);
    log(
        `parede: ${s.system.count} brasas de 1 cm — a radiância do chão em cinco pontos, medida ${fmt(a.measured.map((m) => m[1]!))} e exata ${fmt(a.exact)}; medida/exata ${a.ratio.toFixed(3)} na média, pior ponto a ${(a.worst * 100).toFixed(1)} %`,
    );
    check(
        a.exact.every((e) => e > 0.1),
        `parede: a conta exata dá luz no chão (${fmt(a.exact)})`,
    );
    check(
        a.worst <= 0.05,
        `parede: a luz do chão a ${(a.worst * 100).toFixed(1)} % da energia emitida (limite 5 %)`,
    );
    // O dobro da intensidade: o dobro da luz.
    s.material.data.emission = 2 * options.emission;
    await s.step(300);
    const b = await floorLight(s, 2 * options.emission);
    const doubled = b.measured.map((m, k) => m[1]! / a.measured[k]![1]!);
    const off = Math.max(...doubled.map((d) => Math.abs(d / 2 - 1)));
    log(`parede: com o dobro da intensidade a luz fica ${fmt(doubled)} × a de antes`);
    check(
        off <= 0.05,
        `parede: a luz segue a energia emitida (${(off * 100).toFixed(1)} % do dobro)`,
    );
    s.close();
}

async function caseMovendo(): Promise<void> {
    const options = { count: 1000, radius: 0.01, emission: 40, drift: 0.05 };
    const s = await open(options);
    // Seis segundos andando a 5 cm/s: 30 cm para cada lado.
    await s.step(360);
    const a = await floorLight(s, options.emission, 0.3);
    log(
        `movendo: as brasas andando a 5 cm/s — a radiância do chão medida ${fmt(a.measured.map((m) => m[1]!))} e exata (pelas posições do mesmo instante) ${fmt(a.exact)}; medida/exata ${a.ratio.toFixed(3)}, pior ponto a ${(a.worst * 100).toFixed(1)} %`,
    );
    check(
        a.worst <= 0.06,
        `movendo: a luz do chão a ${(a.worst * 100).toFixed(1)} % da energia emitida com as brasas em movimento (limite 6 %)`,
    );
    s.close();
}

async function caseEsfria(): Promise<void> {
    // Quentes por 6 s (a 1500 K o verde do corpo negro é 1: a intensidade), depois esfriam em 0,5 s.
    const options = {
        count: 1000,
        radius: 0.01,
        emission: 40,
        temperature: { kelvin: 1500, hold: 6, tau: 0.5 },
    };
    const s = await open(options);
    await s.step(300);
    const hot = await floorLight(s, options.emission);
    const rgb = hot.measured[0]!;
    log(
        `esfria: a 1500 K a radiância do chão (verde) medida ${fmt(hot.measured.map((m) => m[1]!))} e exata ${fmt(hot.exact)} (medida/exata ${hot.ratio.toFixed(3)}); a cor no primeiro ponto ${fmt(rgb)}`,
    );
    check(
        hot.worst <= 0.05,
        `esfria: a luz pela temperatura a ${(hot.worst * 100).toFixed(1)} % da energia emitida (limite 5 %)`,
    );
    check(
        rgb[0]! > 1.5 * rgb[2]!,
        `esfria: a luz da brasa é quente (vermelho ${rgb[0]!.toFixed(3)}, azul ${rgb[2]!.toFixed(3)})`,
    );
    // Mais 6 s: as brasas voltam à temperatura ambiente.
    // A luz direta das brasas some com elas; o que sobra é a cauda do acúmulo da luz rebatida no tempo, que cai aos poucos.
    const fall: number[] = [];
    for (let k = 0; k < 4; k++) {
        await s.step(k === 0 ? 420 : 240);
        const cold = await floorLight(s, options.emission);
        fall.push(Math.max(...cold.measured.map((m, i) => m[1]! / hot.measured[i]![1]!)));
    }
    log(
        `esfria: frias, a luz do chão sobre a de quentes a cada 4 s: ${fall.map((f) => `${(f * 100).toFixed(2)} %`).join(', ')}`,
    );
    check(
        fall[0]! <= 0.08,
        `esfria: a luz cai com a temperatura (${(fall[0]! * 100).toFixed(2)} % em 7 s, limite 8 %)`,
    );
    check(
        fall.every((f, k) => k === 0 || f <= fall[k - 1]!) && fall[3]! <= 0.02,
        `esfria: e segue caindo (${(fall[3]! * 100).toFixed(2)} % em 19 s, limite 2 %)`,
    );
    s.close();
}

/** A mediana de cada passe (ms) numa janela de quadros medidos. */
async function passTimes(s: Session, frames: number): Promise<Map<string, number>> {
    const seen: Record<string, number>[] = [];
    const off = s.app.events.on('gpuFrameTimed', (e) => {
        seen.push({ ...e.passesMs });
    });
    for (let i = 0; i < frames; i++) {
        s.app.step(DT);
        await new Promise((r) => setTimeout(r, 8));
    }
    off();
    const window = seen.slice(Math.min(30, seen.length >> 1));
    const out = new Map<string, number>();
    for (const label of new Set(window.flatMap((f) => Object.keys(f)))) {
        const values = window.map((f) => f[label] ?? 0).sort((x, y) => x - y);
        out.set(label, values[values.length >> 1] ?? 0);
    }
    return out;
}

async function caseTempo(): Promise<void> {
    const totals: number[] = [];
    for (const count of [0, 1000, 100_000]) {
        // A mesma potência total em cada cena: a área das brasas cai com a quantidade.
        const radius = count === 0 ? 0.01 : 0.01 * Math.sqrt(1000 / count);
        const s = await open({
            count: Math.max(count, 1),
            radius,
            emission: count === 0 ? 0 : 40,
            size: { width: 640, height: 360 },
            profiling: true,
        });
        await s.step(120);
        const times = await passTimes(s, 150);
        const sum = (flow: string): number =>
            [...times].filter(([l]) => l.includes(`/${flow}/`)).reduce((a, [, ms]) => a + ms, 0);
        log(
            `tempo: ${count} brasas — passes da iluminação global: ${[...times]
                .filter(([l, ms]) => l.includes('/ProbeFlow/') && ms >= 0.05)
                .map(([l, ms]) => `${l.slice(l.lastIndexOf('.') + 1)} ${ms.toFixed(2)}`)
                .join(', ')}`,
        );
        const probe = sum('ProbeFlow');
        const rays = sum('RaySceneFlow');
        totals.push(probe + rays);
        let noise = '';
        if (count > 0) {
            // O ruído da luz do chão: o desvio entre 16 quadros seguidos, em cada ponto, sobre a média.
            const frames: number[][] = [];
            for (let k = 0; k < 16; k++) {
                await s.step(1);
                const img = await s.read();
                frames.push(FLOOR_POINTS.map((p) => floorRadiance(s, img, p)[1]!));
            }
            const flicker = FLOOR_POINTS.map((_, k) => {
                const v = frames.map((f) => f[k]!);
                const mean = v.reduce((a, b) => a + b, 0) / v.length;
                return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) / mean;
            });
            const light = await floorLight(s, 40);
            const worstFlicker = Math.max(...flicker);
            noise = `; a luz do chão medida/exata ${light.ratio.toFixed(3)} (pior ponto ${(light.worst * 100).toFixed(1)} %), cintilação entre quadros até ${(worstFlicker * 100).toFixed(2)} %`;
            check(
                worstFlicker <= 0.01,
                `tempo: ${count} brasas — a cintilação da luz do chão ${(worstFlicker * 100).toFixed(2)} % ≤ 1 %`,
            );
            check(
                light.worst <= 0.06,
                `tempo: ${count} brasas — a luz do chão a ${(light.worst * 100).toFixed(1)} % da energia emitida (limite 6 %)`,
            );
        }
        log(
            `tempo: ${count} brasas emissoras em 640 × 360 — a iluminação global ${probe.toFixed(3)} ms, a estrutura de raios ${rays.toFixed(3)} ms${noise}`,
        );
        s.close();
        await new Promise((r) => setTimeout(r, 500));
    }
    const [none, thousand, many] = totals as [number, number, number];
    // Ter emissores na cena custa o sorteio dos pontos e a luz deles em cada acerto (o mesmo de uma só superfície
    // emissora); o que se mede aqui é o que cem mil brasas custam a mais que mil.
    const extra = many - thousand;
    log(
        `tempo: ter brasas emissoras custa ${(thousand - none).toFixed(3)} ms (mil, contra a cena sem elas); cem mil custam ${extra.toFixed(3)} ms a mais que mil (${((extra / FRAME_MS) * 100).toFixed(2)} % do quadro)`,
    );
    check(
        extra <= 0.05 * FRAME_MS,
        `tempo: o custo a mais com cem mil brasas ${extra.toFixed(3)} ms cabe em 5 % do quadro (${(0.05 * FRAME_MS).toFixed(2)} ms)`,
    );
}

const CASES: Record<string, () => Promise<void>> = {
    parede: caseParede,
    movendo: caseMovendo,
    esfria: caseEsfria,
    tempo: caseTempo,
};

async function main(): Promise<void> {
    for (const [name, run] of Object.entries(CASES)) {
        if (only !== null && !only.split('-').includes(name)) continue;
        log(`caso ${name}`);
        await run();
        await new Promise((r) => setTimeout(r, 1000));
    }
    failures.push(...new Set(engineErrors));
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('EMBERS SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
