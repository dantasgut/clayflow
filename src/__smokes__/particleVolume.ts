// Smoke da ponte entre partículas e volumes (spec 047, fase D, US7). Casos, pelo caminho de autoria (`ParticleSystem`,
// `ParticleDeposit`, `FogVolume`):
//   - massa (T049, SC-007): 4000 partículas paradas numa esfera dentro da caixa do volume depositam a densidade — a
//     integral da densidade da grade lida da GPU (a soma de densidade × volume do nó, os das faces pela metade) é a
//     quantidade por partícula × as partículas vivas, a 0,5 %; com as partículas em movimento (a 0,5 m/s para fora,
//     ainda dentro da caixa), a massa é a mesma a cada medida e a nuvem se espalha (o raio médio da grade cresce);
//   - media (T048, T049): duas partículas no mesmo ponto, uma a 1000 K e vermelha e outra a 2000 K e azul — os nós em
//     volta ficam com a temperatura média (1500 K a 2 K: a resolução do ponto fixo) e a cor média (0,5, 0, 0,5 a 0,002); os nós vazios, 0 K e
//     branco;
//   - fonte (T051): um volume de grade dada (a metade x < 0 cheia — densidade 0,5 embaixo e 1 em cima —, a outra
//     vazia) como fonte de um sistema: nenhuma partícula nasce na metade vazia nem fora da caixa; as nascidas são a
//     fração esperada das candidatas (a densidade média da caixa, ± 3 %); e a região de densidade 0,5 tem a metade das
//     nascidas por volume da de densidade 1 (± 15 %);
//   - campo (T050): uma partícula parada no meio de um volume de grade dada — a densidade cresce 0,5 por metro em x e
//     todas as células estão a 500 K — com um `VolumeField` de força 2 e empuxo 0,01 por kelvin acima de 300 K: a
//     velocidade dela é a aceleração prevista (−1 m/s² em x, contra o gradiente; +2 m/s² em y, pela temperatura) vezes
//     a idade, a 5 %, e nada em z;
//   - imagem (T054): a nuvem de partículas depositada num volume sob uma luz direcional com sombra, sobre um chão — a
//     região da nuvem na imagem muda contra a mesma cena sem partículas (a névoa aparece) e o chão debaixo dela
//     escurece (a sombra da névoa: menos de 90 % do brilho do chão ao lado);
//   - fogo (T052): a mesma nuvem a 1800 K num volume com incandescência, sem luz direcional — a região da nuvem fica
//     mais clara e mais vermelha que a 0 K (a emissão por célula).
// Para rodar: `npm run smoke -- particleVolume [--query "case=massa"]`. Resultado: `PARTICLEVOLUME SMOKE PASSED` ou
// `FAIL: …`.
import {
    Application,
    Camera,
    createScene,
    DirectionalLight,
    EmitFunction,
    FogVolume,
    GravityField,
    PARTICLE_LIFE_FLAG,
    ParticleDeposit,
    ParticleSource,
    ParticleSystem,
    PlaneGeometry,
    PointSpriteMaterial,
    SphereEmitterShape,
    VolumeEmitterShape,
    VolumeField,
    StandardMaterial,
    Transform,
} from 'clayflow/web';
import { capture } from './support/extensionScenes';
import { depositResolve, depositSums } from '../elements/particles/reference/deposit';

function log(msg: string): void {
    console.log(`[particleVolume] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const only = new URLSearchParams(location.search).get('case');
const DT = 1 / 60;

function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

async function createApp(size = 64, camera = true): Promise<Application> {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.stage}: ${e.message}`));
    app.events.on('extensionRejected', (e) => failures.push(`extensionRejected: ${e.message}`));
    app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
    // A névoa precisa de uma câmera ativa (os casos de imagem põem a deles).
    if (camera)
        app.world.insert(
            new Camera().add(
                new Transform({
                    position: [0, 0, 8, 1],
                    rotation: Transform.lookRotation([0, 0, 8], [0, 0, 0]),
                }),
            ),
        );
    return app;
}

async function steps(app: Application, n: number): Promise<void> {
    for (let k = 0; k < n; k++) {
        app.step(DT);
        await new Promise((r) => setTimeout(r, 4));
    }
}

/** A grade de um volume lida da GPU: as palavras e as medidas dela. */
async function gridOf(
    app: Application,
    fog: FogVolume,
): Promise<{ values: ArrayLike<number>; size: readonly number[]; words: number }> {
    const read = (await app.resources.read(fog, 'grid')) as { value: ArrayLike<number> };
    return { values: read.value, size: fog.data.gridSize, words: fog.data.gridWords };
}

/** A massa da grade (a integral da densidade: densidade × volume do nó) e o raio médio dela em torno do centro. */
function massOf(
    grid: { values: ArrayLike<number>; size: readonly number[]; words: number },
    extent: readonly number[],
): { mass: number; radius: number } {
    const [nx, ny, nz] = grid.size as [number, number, number];
    const h = [
        (2 * extent[0]!) / (nx - 1),
        (2 * extent[1]!) / (ny - 1),
        (2 * extent[2]!) / (nz - 1),
    ];
    let mass = 0;
    let moment = 0;
    for (let z = 0; z < nz; z++)
        for (let y = 0; y < ny; y++)
            for (let x = 0; x < nx; x++) {
                const part =
                    (x === 0 || x === nx - 1 ? 0.5 : 1)
                    * (y === 0 || y === ny - 1 ? 0.5 : 1)
                    * (z === 0 || z === nz - 1 ? 0.5 : 1);
                const m =
                    grid.values[(x + nx * (y + ny * z)) * grid.words]!
                    * h[0]!
                    * h[1]!
                    * h[2]!
                    * part;
                mass += m;
                moment +=
                    m
                    * Math.hypot(
                        x * h[0]! - extent[0]!,
                        y * h[1]! - extent[1]!,
                        z * h[2]! - extent[2]!,
                    );
            }
    return { mass, radius: mass > 0 ? moment / mass : 0 };
}

async function aliveOf(app: Application, system: ParticleSystem): Promise<number> {
    const life = (await app.resources.read(system, 'life')) as { flags: number[] };
    let alive = 0;
    for (const f of life.flags) if ((f & PARTICLE_LIFE_FLAG.alive) !== 0) alive++;
    return alive;
}

/** Duas partículas no mesmo ponto: a de índice 0 a 1000 K e vermelha, a outra a 2000 K e azul. */
const EMIT_PAIR = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    // No meio de uma célula da grade de 5 nós em 2 m: os oito nós em volta com o mesmo peso.
    p.position = vec3f(0.25, 0.25, 0.25);
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = select(vec4f(0.0, 0.0, 1.0, 1.0), vec4f(1.0, 0.0, 0.0, 1.0), i == 0u);
    emitted_attributes.temperature = select(2000.0, 1000.0, i == 0u);
    return p;
}`;

/** A nuvem dos casos de imagem: `count` partículas numa esfera de 0,6 m a 1,2 m do chão, à temperatura `data.kelvin`. */
const EMIT_CLOUD = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    // Três sorteios por partícula (os do motor): a direção uniforme na esfera e o raio pela raiz cúbica (o volume
    // cheio).
    let direction = sample_sphere(vec2f(emit_rand(i, seed, 0u), emit_rand(i, seed, 1u)));
    let radius = 0.6 * pow(emit_rand(i, seed, 2u), 1.0 / 3.0);
    p.position = direction * radius + vec3f(0.0, 1.2, 0.0);
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    emitted_attributes.temperature = data.kelvin;
    return p;
}`;

/** A cena dos casos de imagem: o chão, a câmera, o volume e (com `count` > 0) a nuvem depositada nele. */
async function cloudScene(options: {
    readonly count: number;
    readonly kelvin: number;
    readonly sun: boolean;
    readonly incandescence: number;
}): Promise<ImageData> {
    const SIZE = 128;
    const app = await createApp(SIZE, false);
    const eye = [0, 1.6, 5] as const;
    app.world.insert(
        new Camera({ fov: Math.PI / 4, aspect: 1, aspectMode: 'fixed', near: 0.05, far: 40 }).add(
            new Transform({
                position: [...eye, 1],
                rotation: Transform.lookRotation([...eye], [0, 0.8, 0]),
            }),
        ),
    );
    if (options.sun)
        app.world.insert(
            new DirectionalLight({
                direction: [0, -1, 0, 0],
                color: [1, 1, 1, 1],
                intensity: 3,
                castShadow: true,
            }),
        );
    const floor = new PlaneGeometry({ size: [12, 12] });
    floor.add(new StandardMaterial({ albedo: [0.6, 0.6, 0.6, 1], roughness: 0.9, metallic: 0 }));
    floor.add(new Transform());
    app.world.insert(floor);
    const fog = new FogVolume({
        shape: { box: [3, 2, 3] },
        center: [0, 1.2, 0],
        density: { grid: { size: [25, 17, 25], full: true } },
        extinction: 1,
        albedo: [0.9, 0.9, 0.9],
        incandescence: options.incandescence,
    });
    app.world.insert(fog);
    if (options.count > 0) {
        const system = new ParticleSystem({
            capacity: options.count,
            whenFull: 'wait',
            collision: false,
            attributes: ['temperature'],
        });
        // O material só põe o sistema na cena desenhável; o raio mínimo: quem aparece é a névoa.
        app.world.insert(
            system.add(new PointSpriteMaterial({ radius: 0.0005 })).add(new Transform()),
        );
        app.world.insert(
            new ParticleSource({ target: system, rate: options.count * 4, lifetime: 1000 })
                .add(new Transform())
                .add(
                    new EmitFunction({
                        code: EMIT_CLOUD,
                        params: { kelvin: 'f32' },
                        values: { kelvin: options.kelvin },
                    }),
                ),
        );
        // A extinção média da nuvem: 2/m numa esfera de 0,6 m (0,905 m³) — a quantidade por partícula.
        app.world.insert(
            new ParticleDeposit({
                from: system,
                to: fog,
                fields: ['density', 'temperature'],
                amount: (2 * 0.905) / options.count,
            }),
        );
    }
    await app.whenReady({ timeoutMs: 120_000 });
    // A névoa acumula entre quadros: quadros bastantes para o acúmulo assentar.
    await steps(app, 120);
    app.step(DT);
    const image = capture(app.canvas as HTMLCanvasElement);
    app.dispose();
    return image;
}

/** A média rgb de um retângulo da imagem (frações do lado). */
function mean(
    image: ImageData,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
): [number, number, number] {
    const sum = [0, 0, 0];
    let n = 0;
    for (let y = Math.floor(y0 * image.height); y < Math.floor(y1 * image.height); y++)
        for (let x = Math.floor(x0 * image.width); x < Math.floor(x1 * image.width); x++) {
            for (let c = 0; c < 3; c++) sum[c]! += image.data[(y * image.width + x) * 4 + c]!;
            n++;
        }
    return [sum[0]! / n, sum[1]! / n, sum[2]! / n];
}

const cases: Record<string, () => Promise<void>> = {
    async massa() {
        const app = await createApp();
        const count = 4000;
        const amount = 0.01;
        const extent = [2, 2, 2] as const;
        const fog = new FogVolume({
            shape: { box: [4, 4, 4] },
            density: { grid: { size: [17, 17, 17] } },
        });
        app.world.insert(fog);
        const system = new ParticleSystem({ capacity: count, whenFull: 'wait', collision: false });
        app.world.insert(system.add(new PointSpriteMaterial()).add(new Transform()));
        // Nascem na esfera de 1 m e andam a 0,5 m/s para fora: em 1,5 s chegam a 1,75 m, dentro da caixa de 2 m.
        app.world.insert(
            new ParticleSource({
                target: system,
                rate: count * 6,
                lifetime: 1000,
                shape: new SphereEmitterShape(1, [0, 0, 0], 0.5),
            }).add(new Transform()),
        );
        app.world.insert(new ParticleDeposit({ from: system, to: fog, amount }));
        await app.whenReady({ timeoutMs: 120_000 });
        const out: string[] = [];
        const radii: number[] = [];
        for (const n of [20, 30, 30]) {
            await steps(app, n);
            const alive = await aliveOf(app, system);
            const m = massOf(await gridOf(app, fog), extent);
            const expected = alive * amount;
            const error = Math.abs(m.mass - expected) / expected;
            radii.push(m.radius);
            out.push(
                `${alive} vivas, massa ${m.mass.toFixed(4)} (esperado ${expected.toFixed(4)}, ${(error * 100).toFixed(3)} %), raio médio ${m.radius.toFixed(3)} m`,
            );
            check(alive === count, `massa: ${alive} vivas ≠ ${count}`);
            check(error <= 0.005, `massa: ${(error * 100).toFixed(3)} % da esperada`);
        }
        log(`massa: ${out.join('; ')}`);
        // A grade da GPU contra a referência na mesma representação, pelas posições lidas no mesmo instante (as
        // partículas andam: um passo sem tempo, para a grade e as posições serem as do mesmo quadro).
        app.step(0);
        await new Promise((r) => setTimeout(r, 4));
        const body = (await app.resources.read(system, 'body')) as { pos: number[] };
        const gpu = await gridOf(app, fog);
        const particles = Array.from({ length: count }, (_, i) => ({
            position: [body.pos[4 * i]!, body.pos[4 * i + 1]!, body.pos[4 * i + 2]!] as [
                number,
                number,
                number,
            ],
        }));
        const reference = depositResolve(
            { extent, size: [17, 17, 17] },
            depositSums({ extent, size: [17, 17, 17] }, particles),
            amount,
        );
        let worst = 0;
        let peak = 0;
        for (let node = 0; node < 17 ** 3; node++) {
            worst = Math.max(worst, Math.abs(gpu.values[node]! - reference[node * 5]!));
            peak = Math.max(peak, reference[node * 5]!);
        }
        log(
            `massa: a grade da GPU contra a referência — maior diferença ${worst.toExponential(2)} numa densidade de até ${peak.toFixed(3)}`,
        );
        check(
            worst <= 1e-3 * peak,
            `massa: a grade difere da referência em ${worst.toExponential(2)}`,
        );
        // As partículas andam para fora a cada quadro: a nuvem da grade se espalha com elas.
        check(
            radii[1]! > radii[0]! + 0.1 && radii[2]! > radii[1]! + 0.1,
            `massa: a grade não acompanha as partículas (raios ${radii.map((r) => r.toFixed(3)).join(', ')})`,
        );
        app.dispose();
    },
    async media() {
        const app = await createApp();
        const fog = new FogVolume({
            shape: { box: [2, 2, 2] },
            density: { grid: { size: [5, 5, 5], full: true } },
        });
        app.world.insert(fog);
        const system = new ParticleSystem({
            capacity: 2,
            whenFull: 'wait',
            collision: false,
            attributes: ['temperature'],
        });
        app.world.insert(system.add(new PointSpriteMaterial()).add(new Transform()));
        app.world.insert(
            new ParticleSource({ target: system, rate: 1 / DT, lifetime: 1000 })
                .add(new Transform())
                .add(new EmitFunction({ code: EMIT_PAIR })),
        );
        app.world.insert(
            new ParticleDeposit({
                from: system,
                to: fog,
                fields: ['density', 'temperature', 'color'],
            }),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 20);
        const grid = await gridOf(app, fog);
        let filled = 0;
        let empty = 0;
        let worstKelvin = 0;
        let worstColor = 0;
        let worstEmpty = 0;
        for (let i = 0; i < grid.values.length; i += grid.words) {
            const cell = Array.from({ length: grid.words }, (_, k) => grid.values[i + k]!);
            if (cell[0]! > 0) {
                filled++;
                worstKelvin = Math.max(worstKelvin, Math.abs(cell[1]! - 1500));
                worstColor = Math.max(
                    worstColor,
                    Math.abs(cell[2]! - 0.5),
                    Math.abs(cell[3]!),
                    Math.abs(cell[4]! - 0.5),
                );
            } else {
                empty++;
                worstEmpty = Math.max(
                    worstEmpty,
                    Math.abs(cell[1]!),
                    Math.abs(cell[2]! - 1),
                    Math.abs(cell[3]! - 1),
                    Math.abs(cell[4]! - 1),
                );
            }
        }
        log(
            `media: ${filled} nós com as duas partículas (erro da temperatura ${worstKelvin.toFixed(3)} K, da cor ${worstColor.toExponential(2)}); ${empty} nós vazios (erro ${worstEmpty.toExponential(2)})`,
        );
        check(filled === 8, `media: ${filled} nós cheios ≠ 8`);
        check(worstKelvin <= 2, `media: a temperatura média erra ${worstKelvin.toFixed(3)} K`);
        check(worstColor <= 0.002, `media: a cor média erra ${worstColor.toExponential(2)}`);
        check(worstEmpty === 0, `media: os nós vazios não estão a 0 K e brancos (${worstEmpty})`);
        app.dispose();
    },
    async fonte() {
        const app = await createApp();
        const n = 9;
        // Os nós em x de −1 a 1 a cada 0,25 m: cheios em x < 0 (0,5 em y < 0, 1 em y ≥ 0), vazios em x ≥ 0.
        const values: number[] = [];
        for (let z = 0; z < n; z++)
            for (let y = 0; y < n; y++)
                for (let x = 0; x < n; x++) values.push(x < 4 ? (y < 4 ? 0.5 : 1) : 0);
        const fog = new FogVolume({
            shape: { box: [2, 2, 2] },
            density: { grid: { size: [n, n, n], values } },
        });
        app.world.insert(fog);
        const system = new ParticleSystem({ capacity: 20_000, whenFull: 'wait', collision: false });
        app.world.insert(system.add(new PointSpriteMaterial()).add(new Transform()));
        app.world.insert(
            new ParticleSource({
                target: system,
                rate: 6000,
                lifetime: 1000,
                shape: new VolumeEmitterShape(fog, 1),
            }).add(new Transform()),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 60);
        const life = (await app.resources.read(system, 'life')) as { flags: number[] };
        const body = (await app.resources.read(system, 'body')) as { pos: number[] };
        const ring = (await app.resources.read(system, 'ring')) as Record<string, number[]>;
        const candidates = ring.emitted![0]!;
        let born = 0;
        let wrong = 0;
        let half = 0;
        let full = 0;
        for (let i = 0; i < system.count; i++) {
            if ((life.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
            born++;
            const [x, y, z] = [body.pos[4 * i]!, body.pos[4 * i + 1]!, body.pos[4 * i + 2]!];
            // A densidade interpolada chega a zero no nó de x = 0: nada nasce de lá para a direita, nem fora da caixa.
            if (x >= 0 || Math.abs(x) > 1 || Math.abs(y) > 1 || Math.abs(z) > 1) wrong++;
            // As regiões de densidade uniforme (fora das rampas entre os nós): 0,5 em y < −0,25 e 1 em y > 0.
            if (x < -0.25 && y < -0.25) half++;
            if (x < -0.25 && y > 0) full++;
        }
        // A densidade média da caixa: em x, cheio de −1 a −0,25 e a rampa até 0 (0,4375 do eixo); em y, 0,5 de −1 a
        // −0,25, a rampa de 0,5 a 1 até 0 e 1 de 0 a 1 (média 0,78125).
        const expected = 0.4375 * 0.78125;
        const fraction = born / candidates;
        // Por volume: a região de 0,5 tem 0,75 m de altura e a de 1 tem 1 m.
        const ratio = half / 0.75 / full;
        log(
            `fonte: ${candidates} candidatas, ${born} nascidas (${(fraction * 100).toFixed(1)} %, esperado ${(expected * 100).toFixed(1)} %), ${wrong} fora do lugar; nascidas por volume na região de densidade 0,5 sobre a de 1: ${ratio.toFixed(3)}`,
        );
        check(candidates >= 5000, `fonte: ${candidates} candidatas`);
        check(wrong === 0, `fonte: ${wrong} partículas nasceram onde a grade está vazia`);
        check(
            Math.abs(fraction - expected) <= 0.03,
            `fonte: ${(fraction * 100).toFixed(1)} % das candidatas nasceram (esperado ${(expected * 100).toFixed(1)} %)`,
        );
        check(
            Math.abs(ratio - 0.5) <= 0.075,
            `fonte: a razão entre as regiões é ${ratio.toFixed(3)} ≠ 0,5`,
        );
        app.dispose();
    },
    async campo() {
        const app = await createApp();
        const n = 9;
        const values: number[] = [];
        for (let z = 0; z < n; z++)
            for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) values.push(x / (n - 1));
        const fog = new FogVolume({
            shape: { box: [2, 2, 2] },
            density: {
                grid: { size: [n, n, n], values, temperature: values.map(() => 500) },
            },
        });
        app.world.insert(fog);
        app.world.insert(new VolumeField({ volume: fog, strength: 2, lift: 0.01, ambient: 300 }));
        const system = new ParticleSystem({ capacity: 1, whenFull: 'wait', collision: false });
        app.world.insert(system.add(new PointSpriteMaterial()).add(new Transform()));
        // A partícula nasce com 1 s de cena (a taxa de uma por segundo), com o campo já copiado, e é medida 0,4 s
        // depois: ainda dentro da caixa (8 cm em x, 16 cm em y).
        app.world.insert(
            new ParticleSource({ target: system, rate: 1, lifetime: 1000 }).add(new Transform()),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 84);
        const life = (await app.resources.read(system, 'life')) as {
            age: number[];
            flags: number[];
        };
        const body = (await app.resources.read(system, 'body')) as { vel: number[] };
        const age = life.age[0]!;
        const a = [body.vel[0]! / age, body.vel[1]! / age, body.vel[2]! / age];
        log(
            `campo: a partícula com ${age.toFixed(3)} s — aceleração média (${a.map((v) => v.toFixed(3)).join(', ')}) m/s², esperado (−1, 2, 0)`,
        );
        check(
            (life.flags[0]! & PARTICLE_LIFE_FLAG.alive) !== 0 && age > 0.2,
            `campo: a partícula com ${age} s`,
        );
        check(Math.abs(a[0]! + 1) <= 0.05, `campo: a aceleração em x é ${a[0]!.toFixed(3)} ≠ −1`);
        check(Math.abs(a[1]! - 2) <= 0.1, `campo: a aceleração em y é ${a[1]!.toFixed(3)} ≠ 2`);
        check(Math.abs(a[2]!) <= 0.01, `campo: a aceleração em z é ${a[2]!.toFixed(3)} ≠ 0`);
        app.dispose();
    },
    async imagem() {
        const without = await cloudScene({ count: 0, kelvin: 0, sun: true, incandescence: 0 });
        const withCloud = await cloudScene({
            count: 20_000,
            kelvin: 0,
            sun: true,
            incandescence: 0,
        });
        // A nuvem no meio da imagem; o chão debaixo dela (a sombra) e o chão ao lado.
        const text = (c: readonly number[]): string => c.map((v) => v.toFixed(0)).join(', ');
        const cloud = [
            mean(without, 0.42, 0.3, 0.58, 0.46),
            mean(withCloud, 0.42, 0.3, 0.58, 0.46),
        ];
        const under = mean(withCloud, 0.42, 0.62, 0.58, 0.7);
        const beside = mean(withCloud, 0.05, 0.62, 0.2, 0.7);
        const change = Math.max(...cloud[0]!.map((v, k) => Math.abs(v - cloud[1]![k]!)));
        const shade = (under[0] + under[1] + under[2]) / (beside[0] + beside[1] + beside[2]);
        log(
            `imagem: a região da nuvem sem partículas (${text(cloud[0]!)}) e com elas (${text(cloud[1]!)}) — diferença ${change.toFixed(0)}; o chão debaixo dela com ${(shade * 100).toFixed(0)} % do brilho do chão ao lado`,
        );
        check(
            change >= 12,
            `imagem: a névoa das partículas não aparece (diferença ${change.toFixed(0)})`,
        );
        check(
            shade < 0.9,
            `imagem: o chão sob a nuvem com ${(shade * 100).toFixed(0)} % do brilho`,
        );
    },
    async fogo() {
        const cold = await cloudScene({
            count: 20_000,
            kelvin: 0,
            sun: false,
            incandescence: 0.02,
        });
        const hot = await cloudScene({
            count: 20_000,
            kelvin: 1800,
            sun: false,
            incandescence: 0.02,
        });
        const a = mean(cold, 0.42, 0.3, 0.58, 0.46);
        const b = mean(hot, 0.42, 0.3, 0.58, 0.46);
        const text = (c: readonly number[]): string => c.map((v) => v.toFixed(0)).join(', ');
        log(`fogo: a região da nuvem a 0 K (${text(a)}) e a 1800 K (${text(b)})`);
        check(
            b[0] > a[0] + 20,
            `fogo: a nuvem quente não acende (vermelho ${b[0].toFixed(0)} contra ${a[0].toFixed(0)})`,
        );
        // A 1800 K o corpo negro é laranja: mais vermelho que azul.
        check(b[0] > 1.3 * b[2], `fogo: a luz da nuvem não é quente (${text(b)})`);
    },
};

async function main(): Promise<void> {
    for (const [name, run] of Object.entries(cases)) {
        if (only !== null && !only.split('.').includes(name)) continue;
        await run();
    }
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('PARTICLEVOLUME SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
});
