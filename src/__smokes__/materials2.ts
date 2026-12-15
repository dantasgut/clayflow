// Spec 045 — Smoke do material mecânico por corpo (fase A).
//
//   Cada caso no SPH e no PBF.
//   - agua-oleo: dois líquidos no mesmo solver, num tanque (chão e quatro paredes paradas): o leve (500 kg/m³, com material
//     declarado) começa embaixo e o pesado (1000 kg/m³, sem material: o padrão da cena) em cima. A configuração é
//     instável (Rayleigh–Taylor): em 10 s os dois trocam de lugar — a altura média do pesado fica abaixo da do leve por
//     pelo menos um quarto da altura da coluna, nenhuma partícula se perde e nada explode. O mesmo com as densidades
//     iguais não se separa (a diferença das alturas médias fica como começou, a menos de um espaçamento).
//   - padrao: um corpo sem material e um com um material igual ao padrão caem juntos: mesma altura média (± 1 mm).
//   - viscosidade (T058): uma barragem de líquido de 50 Pa·s espalha ao menos 20 % menos que a de água em 0,75 s.
//   - quique (fase C): uma esfera rígida, um cubo mole (XPBD) e uma partícula solta, de borracha (restituição 0,8) e de
//     aço (0,5), soltos de 1 m sobre um plano parado: a altura do primeiro quique segue a referência (`bounce.ts`: e²·h
//     com o amortecimento linear do material) dentro do limiar de cada tipo — a esfera e a partícula ±5 %, o cubo mole
//     ±10 % (as arestas passam o choque de um nó ao outro); a borracha quica mais alto que o aço.
//   - quique-editado (C22): o material de aço vira borracha, com o dobro da densidade, com a cena pronta: os três quicam
//     como a borracha e a esfera rígida fica com a massa nova.
// Para rodar: `npm run smoke -- materials2`. Resultado: `MATERIALS2 SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    createScene,
    FluidBody,
    GravityField,
    MechanicalMaterial,
    ParticlePhysics,
    PlaneCollider,
    RigidBody,
    SoftBody,
} from 'clayflow/web';
import { bounceHeight } from '../elements/physics/reference/bounce';
import { PBFSchema, SPHSchema, XPBDSoftSchema } from '../elements/physics/bodies/schemas';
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

/** Os limiares do quique por tipo (fração da altura da referência). */
const BOUNCE_TOLERANCE = { rigido: 0.05, particula: 0.05, mole: 0.1 } as const;

/**
 * O quique de uma esfera rígida, de um cubo mole (XPBD, 8 nós com todas as arestas) e de uma partícula solta de um
 * material de restituição `e`, soltos de 1 m sobre um plano: a altura do primeiro quique (a do ponto mais baixo de
 * cada um acima do chão) de cada tipo.
 */
async function bounce(
    material: MechanicalMaterial,
    edit?: (material: MechanicalMaterial) => void,
): Promise<Record<keyof typeof BOUNCE_TOLERANCE, number> & { invMass: number }> {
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
    app.world.insert(new PlaneCollider());
    app.world.insert(material);
    const R = 0.1;
    const r = SoftBody.CONTACT_RADIUS;
    const sphere = new RigidBody({ shape: 'sphere', radius: R, material, position: [0, 1 + R, 0] });
    app.world.insert(sphere);
    // O cubo de 20 cm: os 8 cantos, com o de baixo a 1 m + o raio de contato, e as 28 arestas.
    const corners: number[] = [];
    for (const x of [-0.1, 0.1])
        for (const y of [0, 0.2]) for (const z of [-0.1, 0.1]) corners.push(1 + x, 1 + r + y, z);
    const a: number[] = [];
    const b: number[] = [];
    for (let i = 0; i < 8; i++)
        for (let j = i + 1; j < 8; j++) {
            a.push(i);
            b.push(j);
        }
    app.world.insert(
        new SoftBody({
            algorithm: 'XPBD',
            position: corners,
            mass: 0.1,
            material,
            edges: { a, b },
        }),
    );
    app.world.insert(
        new SoftBody({ algorithm: 'XPBD', position: [-1, 1 + r, 0], mass: 0.1, material }),
    );
    await app.whenReady({ timeoutMs: 120_000 });
    // A edição do material com a cena pronta (C22): chega a todos os corpos feitos dele, o rígido incluído.
    edit?.(material);
    const series: Record<keyof typeof BOUNCE_TOLERANCE, number[]> = {
        rigido: [],
        mole: [],
        particula: [],
    };
    const stride = XPBDSoftSchema.stride / 4;
    let invMass = 0;
    for (let i = 0; i < 120; i++) {
        app.step(1 / 60);
        const body = (await app.resources.read(sphere, 'body')) as { pos: number[] };
        invMass = body.pos[3]!;
        series.rigido.push(body.pos[1]! - R);
        const f = new Float32Array((await readPool(app, XPBDSoftSchema.name)).buffer);
        let low = Infinity;
        for (let k = 0; k < 8; k++) low = Math.min(low, f[k * stride + 1]!);
        series.mole.push(low - r);
        series.particula.push(f[8 * stride + 1]! - r);
    }
    app.dispose();
    canvas.remove();
    // O primeiro quique: o maior valor depois do primeiro mínimo (o choque), até começar a descer de novo.
    const apex = (y: number[]): number => {
        let k = 1;
        while (k < y.length && y[k]! <= y[k - 1]!) k++;
        let top = y[k - 1]!;
        for (; k < y.length && y[k]! >= top; k++) top = y[k]!;
        return top;
    };
    return {
        rigido: apex(series.rigido),
        mole: apex(series.mole),
        particula: apex(series.particula),
        invMass,
    };
}

/**
 * A frente de uma barragem (spec 045, T058): um bloco de 8 × 8 × 8 partículas do líquido de material `material`, solto
 * no canto de um chão largo (até 3 m da parede); a maior distância de uma partícula à parede de trás depois de `frames`
 * quadros (m).
 */
async function spread(
    algorithm: 'SPH' | 'PBF',
    material: MechanicalMaterial,
    frames: number,
): Promise<{ front: number; finite: boolean }> {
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
    app.world.insert(
        new RigidBody({ shape: 'box', mass: 0, halfExtents: [3, 0.5, 1], position: [0, -0.5, 0] }),
    );
    // A parede de trás, em x = −0,6: o bloco encostado nela escorre para +x.
    app.world.insert(
        new RigidBody({
            shape: 'box',
            mass: 0,
            halfExtents: [0.1, 0.5, 1],
            position: [-0.7, 0.5, 0],
        }),
    );
    app.world.insert(material);
    const position: number[] = [];
    for (let y = 0; y < 8; y++)
        for (let z = 0; z < 8; z++)
            for (let x = 0; x < 8; x++)
                position.push(-0.6 + (x + 0.5) * S, (y + 0.5) * S, -0.16 + (z + 0.5) * S);
    app.world.insert(new FluidBody({ solver: algorithm, position, material }));
    await app.whenReady({ timeoutMs: 120_000 });
    for (let i = 0; i < frames; i++) {
        app.step(1 / 60);
        if (i % 30 === 29) await new Promise((r) => setTimeout(r, 0));
    }
    const f = new Float32Array((await readPool(app, schema.name)).buffer);
    const stride = schema.stride / 4;
    let front = 0;
    let finite = true;
    for (let i = 0; i < 512; i++) {
        const x = f[i * stride]!;
        if (!Number.isFinite(x)) finite = false;
        else front = Math.max(front, x + 0.6);
    }
    app.dispose();
    canvas.remove();
    return { front, finite };
}

async function main(): Promise<void> {
    // quique: a borracha e o aço.
    const heights: Record<string, number> = {};
    for (const [name, e] of [
        ['borracha', 0.8],
        ['aço', 0.5],
    ] as const) {
        const material = new MechanicalMaterial({
            restitution: e,
            density: 1100,
            youngModulus: 1e7,
        });
        const got = await bounce(material);
        const want = bounceHeight(1, e, material.options().linearDamping);
        for (const kind of ['rigido', 'mole', 'particula'] as const) {
            const tol = BOUNCE_TOLERANCE[kind];
            log(
                `quique ${name} (e = ${e}), ${kind}: ${(got[kind] * 100).toFixed(1)} cm (referência ${(want * 100).toFixed(1)} cm, ±${tol * 100} %)`,
            );
            check(
                Math.abs(got[kind] - want) <= tol * want,
                `quique ${name} ${kind}: ${(got[kind] * 100).toFixed(1)} cm (referência ${(want * 100).toFixed(1)} ± ${tol * 100} %)`,
            );
            heights[`${name}/${kind}`] = got[kind];
        }
    }
    for (const kind of ['rigido', 'mole', 'particula'] as const)
        check(
            heights[`borracha/${kind}`]! > heights[`aço/${kind}`]!,
            `quique ${kind}: a borracha não quicou mais alto que o aço`,
        );
    // quique-editado (C22): o aço vira borracha (e a densidade dobra) com a cena pronta — os três quicam como a borracha
    // e a esfera rígida fica com a massa nova.
    {
        const material = new MechanicalMaterial({
            restitution: 0.5,
            density: 1100,
            youngModulus: 1e7,
        });
        const got = await bounce(material, (m) => m.set({ restitution: 0.8, density: 2200 }));
        const want = bounceHeight(1, 0.8, material.options().linearDamping);
        for (const kind of ['rigido', 'mole', 'particula'] as const) {
            const tol = BOUNCE_TOLERANCE[kind];
            log(
                `quique-editado ${kind}: ${(got[kind] * 100).toFixed(1)} cm (a referência da borracha ${(want * 100).toFixed(1)} cm, ±${tol * 100} %)`,
            );
            check(
                Math.abs(got[kind] - want) <= tol * want,
                `quique-editado ${kind}: ${(got[kind] * 100).toFixed(1)} cm (referência ${(want * 100).toFixed(1)} ± ${tol * 100} %)`,
            );
        }
        const mass = (2200 * 4 * Math.PI * 0.1 ** 3) / 3;
        log(
            `quique-editado: a esfera rígida com 1/m = ${got.invMass.toFixed(4)} (${(1 / mass).toFixed(4)})`,
        );
        check(
            Math.abs(got.invMass - 1 / mass) <= 1e-4 / mass,
            `quique-editado: 1/m da esfera ${got.invMass} (esperado ${1 / mass})`,
        );
    }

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

        // viscosidade (T058): o líquido de 50 Pa·s (tempo viscoso L²ρ/μ abaixo de 1 s na escala do bloco) espalha ao
        // menos 20 % menos que a água em 0,75 s (a frente ainda no chão) — a exigência do MPM no `fluidBehavior` (SC-006
        // da 030).
        const water = await spread(
            algorithm,
            new MechanicalMaterial({ density: 1000, viscosity: 1e-3 }),
            45,
        );
        const thick = await spread(
            algorithm,
            new MechanicalMaterial({ density: 1000, viscosity: 50 }),
            45,
        );
        log(
            `viscosidade ${algorithm}: em 0,75 s a frente da água a ${(water.front * 100).toFixed(1)} cm, a do líquido de 50 Pa·s a ${(thick.front * 100).toFixed(1)} cm (${((1 - thick.front / water.front) * 100).toFixed(0)} % menos)`,
        );
        check(water.finite && thick.finite, `viscosidade ${algorithm}: posição não finita`);
        check(
            thick.front <= 0.8 * water.front,
            `viscosidade ${algorithm}: o viscoso espalhou ${(thick.front * 100).toFixed(1)} cm contra ${(water.front * 100).toFixed(1)} cm da água (pedia ≥ 20 % menos)`,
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
