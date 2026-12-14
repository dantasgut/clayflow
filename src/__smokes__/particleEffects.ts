// Smoke das partículas de efeito (spec 047). Casos, pelo caminho de autoria (`ParticleSystem` e `ParticleSource`):
//   - ring (T007, T015): o anel com política declarada contra a referência na mesma representação
//     (`reference/ring.ts`): um sistema de 100 com uma fonte de 1 partícula por passo que vive 180 passos (o anel enche)
//     em `'oldest'` (substitui a mais velha e conta) e em `'wait'` (não nasce e conta), e um sistema de 64 com duas
//     fontes (2 e 1 por passo, 10 passos de vida) na mesma faixa — a cabeça, os nascimentos pedidos, as substituídas, as
//     não nascidas e as vivas iguais às da referência pelo número de passos que a GPU emitiu;
//   - atributos (T018–T021, T032): um sistema com atributos do autor (cor, tamanho, carga, `turno`); a função `emit` dá o
//     tamanho 0,5, a carga e o turno (o índice da partícula); a `particle_update` faz o tamanho crescer com a idade
//     (0,5 + idade) e mata as de turno ímpar depois de 1 s; um campo de força do autor empurra em +x pela carga
//     (`body.charge`): a cor é a da fonte, o tamanho segue a idade a 10⁻⁵, nenhuma de turno ímpar com mais de 1 s vive,
//     e a velocidade em x é a carga × o tempo de vida.
// Para rodar: `npm run smoke -- particleEffects [--query "case=ring"]`. Resultado: `PARTICLEEFFECTS SMOKE PASSED` ou
// `FAIL: …`.
import {
    Application,
    createScene,
    GravityField,
    EmitFunction,
    FieldFunction,
    PARTICLE_LIFE_FLAG,
    ParticleSource,
    ParticleSystem,
    PointSpriteMaterial,
    Transform,
    UpdateFunction,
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

const EMIT_ATTRIBUTES = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    p.position = vec3f(0.0, f32(i) * 0.01, 0.0);
    p.velocity = vec3f(0.0);
    p.life = 10.0;
    p.color = vec4f(1.0, 0.5, 0.25, 1.0);
    emitted_attributes.size = 0.5;
    emitted_attributes.charge = data.charge;
    emitted_attributes.turn = i;
    return p;
}`;

const UPDATE_ATTRIBUTES = `
fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange {
    var c = particle_keep(p);
    c.attributes.size = 0.5 + p.age;
    if ((p.attributes.turn & 1u) == 1u && p.age > data.kill_age) { c.kill = 1u; }
    return c;
}`;

const FIELD_CHARGE = `
fn field_fn(x: WorldPoint, v: vec3f, time: f32, body: FieldBody, data: FieldFnParams) -> vec3f {
    return vec3f(body.charge * data.e, 0.0, 0.0);
}`;

const cases: Record<string, () => Promise<void>> = {
    async atributos() {
        const app = await createApp();
        const charge = 0.25;
        const s = new ParticleSystem({
            capacity: 256,
            collision: false,
            attributes: { color: 'vec4f', size: 'f32', charge: 'f32', turn: 'u32' },
        });
        app.world.insert(
            s
                .add(new PointSpriteMaterial())
                .add(new Transform())
                .add(
                    new UpdateFunction({
                        code: UPDATE_ATTRIBUTES,
                        params: { kill_age: 'f32' },
                        values: { kill_age: 1 },
                    }),
                ),
        );
        app.world.insert(
            new ParticleSource({ target: s, rate: 1 / DT, lifetime: 10 }).add(new Transform()).add(
                new EmitFunction({
                    code: EMIT_ATTRIBUTES,
                    params: { charge: 'f32' },
                    values: { charge },
                }),
            ),
        );
        app.world.insert(
            new FieldFunction({ code: FIELD_CHARGE, params: { e: 'f32' }, values: { e: 1 } }),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 150; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const attrs = (await app.resources.read(s, 'attributes')) as Record<string, number[]>;
        const life = (await app.resources.read(s, 'life')) as { age: number[]; flags: number[] };
        const body = (await app.resources.read(s, 'body')) as { vel: number[] };
        let alive = 0;
        let size = 0;
        let color = 0;
        let field = 0;
        let oddOld = 0;
        let odd = 0;
        for (let i = 0; i < s.count; i++) {
            if ((life.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
            alive++;
            const age = life.age[i]!;
            size = Math.max(size, Math.abs(attrs.size![i]! - (0.5 + age)));
            const c = attrs.color!.slice(4 * i, 4 * i + 4);
            color = Math.max(color, Math.hypot(c[0]! - 1, c[1]! - 0.5, c[2]! - 0.25, c[3]! - 1));
            // O campo age desde o primeiro passo: v_x = carga × idade.
            field = Math.max(field, Math.abs(body.vel[4 * i]! - charge * age));
            if ((attrs.turn![i]! & 1) === 1) {
                odd++;
                if (age > 1 + DT) oddOld++;
            }
        }
        log(
            `atributos: ${alive} vivas (${odd} de turno ímpar); erro do tamanho ${size.toExponential(2)}, da cor ${color.toExponential(2)}, da velocidade pela carga ${field.toExponential(2)}; ímpares com mais de 1 s: ${oddOld}`,
        );
        check(alive > 80, `atributos: ${alive} vivas`);
        check(odd > 0, 'atributos: nenhuma de turno ímpar viva (a função matou cedo demais)');
        check(size <= 1e-5, `atributos: o tamanho não segue a idade (${size})`);
        check(color <= 1e-6, `atributos: a cor não é a da fonte (${color})`);
        check(field <= 1e-4, `atributos: a velocidade não segue a carga (${field})`);
        check(oddOld === 0, `atributos: ${oddOld} de turno ímpar viva depois de 1 s`);
        app.dispose();
    },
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
