// Smoke do custo de GPU dos estágios de partículas (spec 047, T002, T013, T014): o tempo de cada estágio pelo perfil por
// passe (`flowsMs`), a mediana de 90 quadros estáveis depois de 30, como fração do quadro de 60 Hz — o método de
// `specs/047-particulas/baseline.md`. Uma cena por estágio, pelo caminho de autoria:
//   - emissor: 100 000 partículas vivas do `ComputeParticleEmitter` (taxa × vida), num cone, com a gravidade;
//   - secundarias: a represa de PBF de 27 000 partículas com as secundárias (`DiffuseParticles`);
//   - sph, pbf: a represa de 64 000 partículas (5 cm) num domínio largo (a água longe dos lados máximos).
// Para rodar: `npm run smoke -- particleCost [--query "case=pbf"]`. Resultado: `PARTICLECOST SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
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

/** O tempo de GPU dos estágios `flows` na cena montada por `build`: a mediana de 90 quadros depois de 30. */
async function stageMs(
    build: (app: Application) => void,
    flows: readonly string[],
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
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    build(app);
    await app.whenReady({ timeoutMs: 180_000 });
    const per: Record<string, number[]> = Object.fromEntries(flows.map((f) => [f, []]));
    const off = app.events.on('gpuFrameTimed', (e) => {
        for (const f of flows) per[f]!.push(e.flowsMs[f] ?? 0);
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
