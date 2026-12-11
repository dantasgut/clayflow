// Spec 045 — Smoke do material mecânico por corpo (fase A).
//
//   Cada caso no SPH e no PBF.
//   - agua-oleo: dois líquidos no mesmo solver, num tanque (chão e quatro paredes paradas): o leve (500 kg/m³, com material
//     declarado) começa embaixo e o pesado (1000 kg/m³, sem material: o padrão da cena) em cima. A configuração é
//     instável (Rayleigh–Taylor): em 10 s os dois trocam de lugar — a altura média do pesado fica abaixo da do leve por
//     pelo menos um quarto da altura da coluna, nenhuma partícula se perde e nada explode. O mesmo com as densidades
//     iguais não se separa (a diferença das alturas médias fica como começou, a menos de um espaçamento).
//   - padrao: um corpo sem material e um com um material igual ao padrão caem juntos: mesma altura média (± 1 mm).
// Para rodar: `npm run smoke -- materials2`. Resultado: `MATERIALS2 SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    createScene,
    FluidBody,
    GravityField,
    MechanicalMaterial,
    ParticlePhysics,
    RigidBody,
} from 'clayflow/web';
import { PBFSchema, SPHSchema } from '../elements/physics/bodies/schemas';
import { readPool } from './support/extensionScenes';

function log(msg: string): void {
    console.log(`[materials2] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

/** Espaçamento das partículas (m). */
const S = 0.04;
/** Meia largura do tanque (m): 10 partículas por lado. */
const HALF = 0.2;
/** Camadas de cada líquido. */
const LAYERS = 8;
const PER_LAYER = 10;

/** Um bloco de `LAYERS` camadas de partículas a partir da altura `base`. */
function block(base: number): number[] {
    const out: number[] = [];
    for (let y = 0; y < LAYERS; y++)
        for (let z = 0; z < PER_LAYER; z++)
            for (let x = 0; x < PER_LAYER; x++)
                out.push(-HALF + (x + 0.5) * S, base + (y + 0.5) * S, -HALF + (z + 0.5) * S);
    return out;
}

interface Result {
    /** A altura média de cada corpo (m), na ordem de inserção. */
    readonly heights: readonly number[];
    readonly finite: boolean;
    /** Partículas dentro do tanque. */
    readonly inside: number;
}

/** Simula `frames` quadros com os corpos dados (de baixo para cima) e mede a altura média de cada um. */
async function run(
    algorithm: 'SPH' | 'PBF',
    bodies: readonly (MechanicalMaterial | undefined)[],
    frames: number,
): Promise<Result> {
    const schema = algorithm === 'SPH' ? SPHSchema : PBFSchema;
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
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.message}`));
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    app.world.insert(
        new ParticlePhysics({
            particleSpacing: S,
            domainMin: [-1, -0.5, -1],
            domainMax: [1, 2, 1],
        }),
    );
    // O tanque: o chão e quatro paredes paradas em volta da coluna (os limites do domínio só fecham os lados mínimos).
    const wall = (halfExtents: [number, number, number], position: [number, number, number]) =>
        app.world.insert(new RigidBody({ shape: 'box', mass: 0, halfExtents, position }));
    const T = 0.1;
    wall([1, 0.5, 1], [0, -0.5, 0]);
    wall([T, 1, HALF + 2 * T], [-HALF - T, 0.8, 0]);
    wall([T, 1, HALF + 2 * T], [HALF + T, 0.8, 0]);
    wall([HALF + 2 * T, 1, T], [0, 0.8, -HALF - T]);
    wall([HALF + 2 * T, 1, T], [0, 0.8, HALF + T]);
    const count = LAYERS * PER_LAYER * PER_LAYER;
    bodies.forEach((material, k) => {
        if (material !== undefined) app.world.insert(material);
        app.world.insert(
            new FluidBody({
                algorithm,
                position: block(k * LAYERS * S),
                ...(material === undefined ? {} : { material }),
            }),
        );
    });
    await app.whenReady({ timeoutMs: 120_000 });
    for (let i = 0; i < frames; i++) {
        app.step(1 / 60);
        if (i % 30 === 29) await new Promise((r) => setTimeout(r, 0));
    }
    const f = new Float32Array((await readPool(app, schema.name)).buffer);
    const stride = schema.stride / 4;
    const heights: number[] = [];
    let finite = true;
    let inside = 0;
    for (let b = 0; b < bodies.length; b++) {
        let sum = 0;
        for (let i = 0; i < count; i++) {
            const o = (b * count + i) * stride;
            const [x, y, z] = [f[o]!, f[o + 1]!, f[o + 2]!];
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) finite = false;
            if (Math.abs(x) <= HALF + S && Math.abs(z) <= HALF + S && y >= -S && y <= 1.6) inside++;
            sum += y;
        }
        heights.push(sum / count);
    }
    app.dispose();
    canvas.remove();
    return { heights, finite, inside };
}

async function main(): Promise<void> {
    const count = LAYERS * PER_LAYER * PER_LAYER;
    const column = 2 * LAYERS * S;

    for (const algorithm of ['SPH', 'PBF'] as const) {
        // agua-oleo: o leve embaixo (com material), o pesado em cima (o padrão da cena, 1000 kg/m³).
        const light = new MechanicalMaterial({ density: 500, viscosity: 0.01, restitution: 0.2 });
        const mixed = await run(algorithm, [light, undefined], 600);
        const [yLight, yHeavy] = mixed.heights as [number, number];
        log(
            `agua-oleo ${algorithm}: em 10 s, o leve (500 kg/m³, começou embaixo) a ${(yLight * 100).toFixed(1)} cm e o pesado (1000 kg/m³, começou em cima) a ${(yHeavy * 100).toFixed(1)} cm de altura média; ${mixed.inside} de ${2 * count} partículas no tanque`,
        );
        check(mixed.finite, `agua-oleo ${algorithm}: posição não finita`);
        check(
            mixed.inside === 2 * count,
            `agua-oleo ${algorithm}: ${2 * count - mixed.inside} partículas fora do tanque`,
        );
        check(
            yLight - yHeavy >= column / 4,
            `agua-oleo ${algorithm}: o pesado não foi para baixo do leve (leve ${(yLight * 100).toFixed(1)} cm, pesado ${(yHeavy * 100).toFixed(1)} cm; pedia ≥ ${((column / 4) * 100).toFixed(1)} cm de diferença)`,
        );

        // O mesmo com as densidades iguais (o de baixo com um material igual ao padrão): não se separa.
        const same = await run(
            algorithm,
            [new MechanicalMaterial({ density: 1000 }), undefined],
            600,
        );
        const [yLow, yHigh] = same.heights as [number, number];
        log(
            `agua-oleo ${algorithm}, densidades iguais: o de baixo a ${(yLow * 100).toFixed(1)} cm e o de cima a ${(yHigh * 100).toFixed(1)} cm`,
        );
        check(same.finite, `iguais ${algorithm}: posição não finita`);
        check(
            yHigh - yLow >= column / 4,
            `iguais ${algorithm}: os dois líquidos de mesma densidade trocaram de lugar (de baixo ${(yLow * 100).toFixed(1)} cm, de cima ${(yHigh * 100).toFixed(1)} cm)`,
        );

        // padrao: sem material e com um material igual ao padrão, em cenas separadas.
        const bare = await run(algorithm, [undefined], 120);
        const declared = await run(algorithm, [new MechanicalMaterial()], 120);
        log(
            `padrao ${algorithm}: sem material ${(bare.heights[0]! * 100).toFixed(2)} cm; com o material padrão declarado ${(declared.heights[0]! * 100).toFixed(2)} cm`,
        );
        check(bare.finite && declared.finite, `padrao ${algorithm}: posição não finita`);
        check(
            Math.abs(bare.heights[0]! - declared.heights[0]!) < 1e-3,
            `padrao ${algorithm}: o corpo sem material difere do corpo com o material padrão (${(bare.heights[0]! * 100).toFixed(2)} × ${(declared.heights[0]! * 100).toFixed(2)} cm)`,
        );
    }

    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('MATERIALS2 SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
