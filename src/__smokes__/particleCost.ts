// Smoke do custo de GPU dos estágios de partículas (spec 047, T002, T013, T014): o tempo de cada estágio pelo perfil por
// passe (`flowsMs`), a mediana de 90 quadros estáveis depois de 30, como fração do quadro de 60 Hz — o método de
// `specs/047-particulas/baseline.md`. Uma cena por estágio, pelo caminho de autoria:
//   - emissor: 100 000 partículas vivas do `ComputeParticleEmitter` (taxa × vida), num cone, com a gravidade;
//   - secundarias: a represa de PBF de 27 000 partículas com as secundárias (`DiffuseParticles`);
//   - sph, pbf: a represa de 64 000 partículas (5 cm) num domínio largo (a água longe dos lados máximos);
//   - milhao (T046, SC-003): 1 milhão de partículas de efeito vivas (uma fonte em cone, a gravidade), com colisão (um
//     chão) e desenho (sprites, com o recorte pela GPU) — o tempo de cada estágio como fração do quadro de 60 Hz e a
//     soma de todos os estágios da cena dentro do quadro;
//   - ordenacao (T039): um sistema de material transparente com 100 mil e com 1 milhão de partículas vivas, todas na
//     ordenação de trás para a frente — o tempo das chaves e da ordenação (o passe `ParticleCulling.sort`) como fração
//     do quadro nos dois tamanhos, a reta por eles (um custo fixo mais um por partícula), 1 milhão dentro de 10 × o de
//     100 mil, e o orçamento padrão da cena, pela reta, dentro de um quarto do quadro de 60 Hz.
// Para rodar: `npm run smoke -- particleCost [--query "case=pbf"]`. Resultado: `PARTICLECOST SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    PlaneCollider,
    Camera,
    ParticleTransparentMaterial,
    SphereEmitterShape,
    ComputeParticleEmitter,
    ConeEmitterShape,
    ParticleSource,
    ParticleSystem,
    createScene,
    DiffuseParticles,
    FluidBody,
    GravityField,
    ParticlePhysics,
    PointSpriteMaterial,
    Transform,
} from 'clayflow/web';

function log(msg: string): void {
    console.log(`[particleCost] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const only = new URLSearchParams(location.search).get('case');
const FRAME_MS = 1000 / 60;

/** A represa: `n³` partículas de espaçamento `s`, com o canto em (−1, 0, −1). */
function dam(n: number, s: number): number[] {
    const out: number[] = [];
    for (let x = 0; x < n; x++)
        for (let y = 0; y < n; y++)
            for (let z = 0; z < n; z++)
                out.push(-1 + (x + 0.5) * s, (y + 0.5) * s, -1 + (z + 0.5) * s);
    return out;
}

/** A mediana de cada estágio do quadro na última cena medida por `stageMs` (todos os que o perfil viu). */
let lastStages: Record<string, number> = {};

/** O tempo de GPU dos estágios `flows` na cena montada por `build`: a mediana de 90 quadros depois de 30. */
async function stageMs(
    build: (app: Application) => void,
    flows: readonly string[],
    /** Passes somados em `passes` no resultado (pelo rótulo). */
    passes?: RegExp,
    gravity = 9.81,
): Promise<Record<string, number>> {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        profiling: 'passes',
        profilingCapacity: 2000,
    });
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.stage}: ${e.message}`));
    app.world.insert(new GravityField({ acceleration: [0, -gravity, 0, 0] }));
    build(app);
    await app.whenReady({ timeoutMs: 180_000 });
    const per: Record<string, number[]> = Object.fromEntries(flows.map((f) => [f, []]));
    const summed: number[] = [];
    // Todos os estágios do quadro (`all` no resultado: a mediana de cada um).
    const every: Record<string, number>[] = [];
    const off = app.events.on('gpuFrameTimed', (e) => {
        every.push({ ...e.flowsMs });
        for (const f of flows) per[f]!.push(e.flowsMs[f] ?? 0);
        if (passes !== undefined) {
            let sum = 0;
            for (const [label, ms] of Object.entries(e.passesMs)) if (passes.test(label)) sum += ms;
            summed.push(sum);
        }
    });
    for (let i = 0; i < 150; i++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 8));
    }
    off();
    app.dispose();
    canvas.remove();
    const out: Record<string, number> = {};
    for (const f of flows) {
        const steady = per[f]!.slice(30, 120).sort((a, b) => a - b);
        if (steady.length < 60) failures.push(`${f}: ${steady.length} quadros medidos`);
        out[f] = steady[steady.length >> 1] ?? NaN;
    }
    if (passes !== undefined) {
        const steady = summed.slice(30, 120).sort((a, b) => a - b);
        out.passes = steady[steady.length >> 1] ?? NaN;
    }
    lastStages = {};
    const window = every.slice(30, 120);
    for (const name of new Set(window.flatMap((x) => Object.keys(x)))) {
        const steady = window.map((x) => x[name] ?? 0).sort((a, b) => a - b);
        lastStages[name] = steady[steady.length >> 1] ?? 0;
    }
    return out;
}

const pct = (ms: number): string => `${ms.toFixed(3)} ms (${((ms / FRAME_MS) * 100).toFixed(2)} %)`;

const cases: Record<string, () => Promise<void>> = {
    async emissor() {
        const r = await stageMs(
            (app) => {
                const emitter = new ComputeParticleEmitter({
                    maxParticles: 131072,
                    rate: 50_000,
                    lifetime: 2,
                    shape: new ConeEmitterShape([0, 0, 0], [0, 1, 0], Math.PI / 8, 3),
                });
                app.world.insert(emitter.add(new PointSpriteMaterial()).add(new Transform()));
            },
            ['EmitterFlow'],
        );
        log(`emissor: EmitterFlow ${pct(r.EmitterFlow!)} com 100 000 vivas`);
    },
    /**
     * T014: o passo das partículas de efeito sobre a faixa inteira de um sistema de 2²⁰ slots com 0, 10, 50 e 100 %
     * vivas (a taxa × a vida de 0,5 s). A compactação dos vivos (`Compaction`) lê a marca de cada slot da faixa e escreve
     * a lista; ela só ganha se o passo sobre a faixa inteira custar, com poucas vivas, mais que essa leitura.
     */
    async ocupacao() {
        const capacity = 1 << 20;
        const out: string[] = [];
        for (const occupancy of [0, 0.1, 0.5, 1]) {
            const r = await stageMs(
                (app) => {
                    const system = new ParticleSystem({ capacity, collision: false });
                    app.world.insert(system.add(new PointSpriteMaterial()).add(new Transform()));
                    app.world.insert(
                        new ParticleSource({
                            target: system,
                            rate: (occupancy * capacity) / 0.5,
                            lifetime: 0.5,
                            shape: new ConeEmitterShape([0, 0, 0], [0, 1, 0], Math.PI / 8, 3),
                        }).add(new Transform()),
                    );
                },
                ['EmitterFlow'],
            );
            out.push(`${occupancy * 100} % ${pct(r.EmitterFlow!)}`);
        }
        log(`ocupacao: EmitterFlow com 2^20 slots — ${out.join(', ')}`);
    },
    async secundarias() {
        const r = await stageMs(
            (app) => {
                const physics = new ParticlePhysics({
                    particleSpacing: 0.05,
                    domainMin: [-1, 0, -1],
                    domainMax: [3, 3, 3],
                });
                app.world.insert(physics);
                const body = new FluidBody({ solver: 'PBF', position: dam(30, 0.05) });
                app.world.insert(body);
                app.world.insert(new DiffuseParticles({ source: body }));
            },
            ['DiffuseFlow', 'PBFFlow'],
        );
        log(`secundarias: DiffuseFlow ${pct(r.DiffuseFlow!)}, PBFFlow ${pct(r.PBFFlow!)}`);
    },
    async sph() {
        const r = await stageMs(
            (app) => {
                app.world.insert(
                    new ParticlePhysics({
                        particleSpacing: 0.05,
                        domainMin: [-1, 0, -1],
                        domainMax: [20, 3, 20],
                    }),
                );
                app.world.insert(new FluidBody({ solver: 'SPH', position: dam(40, 0.05) }));
            },
            ['SPHFlow'],
        );
        log(`sph: SPHFlow ${pct(r.SPHFlow!)} com 64 000 partículas`);
    },
    async pbf() {
        const r = await stageMs(
            (app) => {
                app.world.insert(
                    new ParticlePhysics({
                        particleSpacing: 0.05,
                        domainMin: [-1, 0, -1],
                        domainMax: [20, 3, 20],
                    }),
                );
                app.world.insert(new FluidBody({ solver: 'PBF', position: dam(40, 0.05) }));
            },
            ['PBFFlow'],
        );
        log(`pbf: PBFFlow ${pct(r.PBFFlow!)} com 64 000 partículas`);
    },
    /**
     * T046 (SC-003): 1 milhão de partículas de efeito vivas com colisão e desenho — cada estágio como fração do quadro
     * e a soma de todos dentro do quadro de 60 Hz.
     */
    async milhao() {
        const count = 1_000_000;
        await stageMs(
            (app) => {
                app.world.insert(
                    new Camera({
                        fov: Math.PI / 4,
                        aspect: 1,
                        aspectMode: 'fixed',
                        near: 0.05,
                        far: 100,
                    }).add(
                        new Transform({
                            position: [0, 3, 12, 1],
                            rotation: Transform.lookRotation([0, 3, 12], [0, 2, 0]),
                        }),
                    ),
                );
                app.world.insert(new PlaneCollider());
                const s = new ParticleSystem({ capacity: count, whenFull: 'wait' });
                app.world.insert(
                    s.add(new PointSpriteMaterial({ radius: 0.01 })).add(new Transform()),
                );
                // O sistema enche em meio segundo (antes dos quadros medidos) e fica cheio: um chafariz em cone que
                // cai no chão e quica.
                app.world.insert(
                    new ParticleSource({
                        target: s,
                        rate: count * 2,
                        lifetime: 1000,
                        shape: new ConeEmitterShape([0, 0.5, 0], [0, 1, 0], Math.PI / 6, 6),
                    }).add(new Transform()),
                );
            },
            ['EmitterFlow', 'ParticleFlow'],
        );
        const stages = Object.entries(lastStages)
            .filter(([, ms]) => ms >= 0.005)
            .sort((a, b) => b[1] - a[1]);
        const total = Object.values(lastStages).reduce((a, b) => a + b, 0);
        log(
            `milhao: ${count} partículas com colisão e desenho — ${stages.map(([name, ms]) => `${name} ${pct(ms)}`).join(', ')}; a soma dos estágios ${pct(total)}`,
        );
        if (!((lastStages.EmitterFlow ?? 0) > 0 && (lastStages.ParticleFlow ?? 0) > 0))
            failures.push('milhao: o passo ou o desenho das partículas sem tempo medido');
        if (!(total <= FRAME_MS))
            failures.push(`milhao: a soma dos estágios ${pct(total)} passa do quadro de 60 Hz`);
    },
    /**
     * T039: a ordenação de trás para a frente das partículas transparentes (as chaves pela distância e o `RadixSort` da
     * lista recortada), com 100 mil e com 1 milhão de partículas vivas, todas dentro do orçamento.
     */
    async ordenacao() {
        const sorts: number[] = [];
        // O orçamento padrão da cena (lido antes de ser trocado pelo do caso).
        let budget = 0;
        for (const count of [100_000, 1_000_000]) {
            const r = await stageMs(
                (app) => {
                    budget = app.defaults.targets.data.particleSortBudget;
                    app.defaults.targets.data.particleSortBudget = count;
                    app.world.insert(
                        new Camera({
                            fov: Math.PI / 4,
                            aspect: 1,
                            aspectMode: 'fixed',
                            near: 0.05,
                            far: 50,
                        }).add(
                            new Transform({
                                position: [0, 0, 6, 1],
                                rotation: Transform.lookRotation([0, 0, 6], [0, 0, 0]),
                            }),
                        ),
                    );
                    const s = new ParticleSystem({
                        capacity: count,
                        whenFull: 'wait',
                        collision: false,
                    });
                    app.world.insert(
                        s
                            .add(
                                new ParticleTransparentMaterial({
                                    color: [1, 1, 1, 0.2],
                                    radius: 0.005,
                                }),
                            )
                            .add(new Transform()),
                    );
                    // O sistema enche em meio segundo (antes dos quadros medidos) e fica cheio.
                    app.world.insert(
                        new ParticleSource({
                            target: s,
                            rate: count * 2,
                            lifetime: 1000,
                            shape: new SphereEmitterShape(1.5, [0, 1, 0], 0),
                        }).add(new Transform()),
                    );
                },
                ['ParticleFlow'],
                /ParticleCulling\.sort/,
                // Sem gravidade: as partículas ficam onde nascem.
                0,
            );
            const sort = r.passes!;
            sorts.push(sort);
            log(
                `ordenacao: ${count} partículas — chaves e ordenação ${pct(sort)}, ${((sort / count) * 1e6).toFixed(2)} ns por partícula; o estágio inteiro ${pct(r.ParticleFlow!)}`,
            );
            if (!(sort > 0)) failures.push(`ordenacao: ${count} partículas sem tempo medido`);
        }
        // A reta pelos dois pontos: um custo fixo (as passadas, mesmo com pouca coisa) mais um por partícula.
        const [small, large] = sorts as [number, number];
        const each = (large - small) / 900_000;
        const fixed = small - each * 100_000;
        const budgetMs = fixed + each * budget;
        log(
            `ordenacao: custo fixo ${fixed.toFixed(3)} ms mais ${(each * 1e6).toFixed(2)} ns por partícula; 1 milhão custa ${(large / small).toFixed(2)} × o de 100 mil; o orçamento padrão (${budget}) custa ${pct(budgetMs)}`,
        );
        // Dez vezes mais partículas não custam mais que dez vezes (a ordenação é linear, com custo fixo).
        if (!(large <= 10 * small))
            failures.push(`ordenacao: 1 milhão custa ${(large / small).toFixed(2)} × o de 100 mil`);
        // O orçamento padrão cabe no quadro: a ordenação dele dentro de um quarto do quadro de 60 Hz.
        if (!(budgetMs <= 0.25 * FRAME_MS))
            failures.push(
                `ordenacao: o orçamento padrão custa ${pct(budgetMs)} (> 25 % do quadro)`,
            );
    },
};

async function main(): Promise<void> {
    for (const [name, run] of Object.entries(cases)) {
        if (only !== null && !only.split('-').includes(name)) continue;
        await run();
    }
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('PARTICLECOST SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
});
