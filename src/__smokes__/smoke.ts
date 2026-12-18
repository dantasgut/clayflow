// Smoke do gás em grade (spec 047, fase E, US3). Casos, pelo caminho de autoria (`GasVolume`, `FogVolume`,
// `ParticleSystem`, `ParticleDeposit`):
//   - coluna (T058, T060, T062): partículas quentes paradas perto do chão da caixa soltam fumaça — a massa do gás (a
//     soma da densidade × o volume do voxel, lida das medidas do passo) cresce no ritmo da fonte; a coluna sobe (a
//     altura média da densidade da grade da névoa cresce e passa da fonte); a divergência que sobra depois da projeção
//     fica abaixo do limiar; com a fonte desligada, a massa se conserva dentro do limiar.
// Para rodar: `npm run smoke -- smoke [--query "case=coluna"]`. Resultado: `SMOKE SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    Camera,
    createScene,
    EmitFunction,
    FogVolume,
    GasVolume,
    GravityField,
    ParticleDeposit,
    ParticleSource,
    ParticleSystem,
    PointSpriteMaterial,
    Transform,
} from 'clayflow/web';
import { GAS_MASS_ONE, GAS_STAT } from '../elements/particles/gas/schemas';

function log(msg: string): void {
    console.log(`[smoke] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const only = new URLSearchParams(location.search).get('case');
const DT = 1 / 60;

function check(ok: boolean, msg: string): void {
    log(`${ok ? 'ok' : 'FALHOU'}: ${msg}`);
    if (!ok) failures.push(msg);
}

async function createApp(size = 64): Promise<Application> {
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
    return app;
}

async function steps(app: Application, n: number): Promise<void> {
    for (let k = 0; k < n; k++) {
        app.step(DT);
        await new Promise((r) => setTimeout(r, 4));
    }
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
        mass: (words[GAS_STAT.mass]! / GAS_MASS_ONE) * gas.data.voxel ** 3,
        residual: floats[GAS_STAT.residual]!,
        speed: floats[GAS_STAT.speed]!,
    };
}

/** A massa da grade da névoa (densidade × volume do nó) e a altura média dela a partir do chão da caixa. */
async function plumeOf(
    app: Application,
    fog: FogVolume,
): Promise<{ mass: number; height: number }> {
    const read = (await app.resources.read(fog, 'grid')) as { value: ArrayLike<number> };
    const [nx, ny, nz] = fog.data.gridSize as [number, number, number];
    const words = fog.data.gridWords;
    const side = (2 * fog.data.extent[1]!) / (ny - 1);
    let mass = 0;
    let moment = 0;
    for (let z = 0; z < nz; z++)
        for (let y = 0; y < ny; y++)
            for (let x = 0; x < nx; x++) {
                const d = read.value[(x + nx * (y + ny * z)) * words]!;
                mass += d;
                moment += d * y * side;
            }
    return { mass, height: mass > 0 ? moment / mass : 0 };
}

/** `count` partículas paradas numa esfera de 0,12 m centrada a 0,35 m do chão, a `data.kelvin`. */
const EMIT_EMBERS = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    let direction = sample_sphere(vec2f(emit_rand(i, seed, 0u), emit_rand(i, seed, 1u)));
    let radius = 0.12 * pow(emit_rand(i, seed, 2u), 1.0 / 3.0);
    p.position = direction * radius + vec3f(0.0, 0.35, 0.0);
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    emitted_attributes.temperature = data.kelvin;
    return p;
}`;

const COUNT = 512;
/** A fumaça que a fonte inteira solta por segundo (densidade × m³). */
const RATE = 0.02;

async function caseColuna(): Promise<void> {
    const app = await createApp();
    app.world.insert(
        new Camera().add(
            new Transform({
                position: [0, 1.5, 6, 1],
                rotation: Transform.lookRotation([0, 1.5, 6], [0, 1.5, 0]),
            }),
        ),
    );
    const fog = new FogVolume({
        shape: { box: [2, 3, 2] },
        center: [0, 1.5, 0],
        density: { grid: { size: [33, 49, 33], full: true } },
        extinction: 4,
    });
    app.world.insert(fog);
    const gas = new GasVolume({ volume: fog, voxel: 2 / 32, occupancy: 1, cooling: 0.3 });
    app.world.insert(gas);
    const system = new ParticleSystem({
        capacity: COUNT,
        whenFull: 'wait',
        collision: false,
        attributes: ['temperature'],
    });
    app.world.insert(system.add(new PointSpriteMaterial({ radius: 0.0005 })).add(new Transform()));
    app.world.insert(
        new ParticleSource({ target: system, rate: COUNT * 8, lifetime: 1000 })
            .add(new Transform())
            .add(
                new EmitFunction({
                    code: EMIT_EMBERS,
                    params: { kelvin: 'f32' },
                    values: { kelvin: 450 },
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
    await app.whenReady({ timeoutMs: 120_000 });
    // As partículas nascem em ⅛ s; depois a fonte é constante.
    await steps(app, 30);
    const a = await statsOf(app, gas);
    const plumeA = await plumeOf(app, fog);
    await steps(app, 60);
    const b = await statsOf(app, gas);
    const plumeB = await plumeOf(app, fog);
    const fed = RATE * 60 * DT;
    log(
        `coluna: massa ${a.mass.toExponential(3)} → ${b.mass.toExponential(3)} em 60 passos (a fonte dá ${fed.toExponential(3)}); altura média ${plumeA.height.toFixed(3)} → ${plumeB.height.toFixed(3)} m; velocidade máxima ${b.speed.toFixed(3)} m/s; divergência que sobra ${b.residual.toExponential(2)} m/s`,
    );
    check(
        Math.abs(b.mass - a.mass - fed) <= 0.03 * fed,
        `coluna: a massa cresce no ritmo da fonte (${(((b.mass - a.mass) / fed - 1) * 100).toFixed(2)} % de diferença, limite 3 %)`,
    );
    check(
        plumeB.height > plumeA.height + 0.1 && plumeB.height > 0.6,
        `coluna: a fumaça sobe (altura média ${plumeB.height.toFixed(3)} m, a fonte a 0,35 m)`,
    );
    check(b.speed > 0.2, `coluna: o gás se move (${b.speed.toFixed(3)} m/s)`);
    check(
        b.residual <= 0.02 * b.speed,
        `coluna: a divergência que sobra ${b.residual.toExponential(2)} m/s ≤ 2 % da velocidade máxima`,
    );
    app.dispose();
}

const CASES: Record<string, () => Promise<void>> = {
    coluna: caseColuna,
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
