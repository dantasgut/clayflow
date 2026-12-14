// Smoke das partículas de efeito (spec 047). Casos, pelo caminho de autoria (`ParticleSystem` e `ParticleSource`):
//   - ring (T007, T015): o anel com política declarada contra a referência na mesma representação
//     (`reference/ring.ts`): um sistema de 100 com uma fonte de 1 partícula por passo que vive 180 passos (o anel enche)
//     em `'oldest'` (substitui a mais velha e conta) e em `'wait'` (não nasce e conta), e um sistema de 64 com duas
//     fontes (2 e 1 por passo, 10 passos de vida) na mesma faixa — a cabeça, os nascimentos pedidos, as substituídas, as
//     não nascidas e as vivas iguais às da referência pelo número de passos que a GPU emitiu.
// Para rodar: `npm run smoke -- particleEffects [--query "case=ring"]`. Resultado: `PARTICLEEFFECTS SMOKE PASSED` ou
// `FAIL: …`.
import {
    Application,
    createScene,
    GravityField,
    PARTICLE_LIFE_FLAG,
    ParticleSource,
    ParticleSystem,
    PointSpriteMaterial,
    Transform,
} from 'clayflow/web';
import { ringRate, ringRun, type RingState } from '../elements/particles/reference/ring';

function log(msg: string): void {
    console.log(`[particleEffects] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
const only = new URLSearchParams(location.search).get('case');
const DT = 1 / 60;

function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

async function createApp(): Promise<Application> {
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
    app.events.on('extensionRejected', (e) => failures.push(`extensionRejected: ${e.message}`));
    app.world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
    return app;
}

/** O anel e as vivas de um sistema, lidos da GPU. */
async function ringOf(app: Application, system: ParticleSystem): Promise<RingState> {
    const ring = (await app.resources.read(system, 'ring')) as Record<string, number[]>;
    const life = (await app.resources.read(system, 'life')) as { flags: number[] };
    let alive = 0;
    for (const f of life.flags) if ((f & PARTICLE_LIFE_FLAG.alive) !== 0) alive++;
    return {
        head: ring.head![0]!,
        emitted: ring.emitted![0]!,
        replaced: ring.replaced![0]!,
        unborn: ring.unborn![0]!,
        alive,
    };
}

/** Um sistema com fontes de `rates` partículas por passo e `life` passos de vida (a duração meio passo antes). */
function system(
    app: Application,
    capacity: number,
    whenFull: 'oldest' | 'wait',
    rates: readonly number[],
    life: number,
): ParticleSystem {
    const s = new ParticleSystem({ capacity, whenFull });
    app.world.insert(s.add(new PointSpriteMaterial()).add(new Transform()));
    for (const rate of rates)
        app.world.insert(
            new ParticleSource({ target: s, rate: rate / DT, lifetime: (life - 0.5) * DT }).add(
                new Transform(),
            ),
        );
    return s;
}

const cases: Record<string, () => Promise<void>> = {
    async ring() {
        const app = await createApp();
        const life = 180;
        const oldest = system(app, 100, 'oldest', [1], life);
        const wait = system(app, 100, 'wait', [1], life);
        const shared = system(app, 64, 'oldest', [2, 1], 10);
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 300; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        for (const [name, s, sources, perStep] of [
            ['oldest', oldest, [{ ...ringRate(1), life }], 1],
            ['wait', wait, [{ ...ringRate(1), life }], 1],
            [
                'duas fontes',
                shared,
                [
                    { ...ringRate(2), life: 10 },
                    { ...ringRate(1), life: 10 },
                ],
                3,
            ],
        ] as const) {
            const gpu = await ringOf(app, s);
            const steps = gpu.emitted / perStep;
            const ref = ringRun(s.count, s.policy, sources, steps);
            log(
                `ring ${name}: ${steps} passos — GPU ${JSON.stringify(gpu)}, referência ${JSON.stringify(ref)}`,
            );
            check(
                Number.isInteger(steps) && steps >= 250,
                `ring ${name}: ${steps} passos emitidos`,
            );
            for (const k of ['head', 'emitted', 'replaced', 'unborn', 'alive'] as const)
                check(gpu[k] === ref[k], `ring ${name}: ${k} ${gpu[k]} ≠ referência ${ref[k]}`);
        }
        check(
            (await ringOf(app, oldest)).replaced > 0 && (await ringOf(app, wait)).unborn > 0,
            'ring: o anel não encheu',
        );
        app.dispose();
    },
};

async function main(): Promise<void> {
    for (const [name, run] of Object.entries(cases)) {
        if (only !== null && !only.split('.').includes(name)) continue;
        await run();
    }
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('PARTICLEEFFECTS SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
});
