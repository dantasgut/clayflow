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
//     e a velocidade em x é a carga × o tempo de vida;
//   - regiao (T021): partículas a 1 m/s em +x num sistema com a região x < 0,5 m, que passa quem sai a um segundo
//     sistema, e num terceiro que só mata: nenhuma do primeiro e do terceiro fora da região; as do segundo do outro lado,
//     com a vida que restava (a duração delas é a vida da fonte menos o tempo até a borda, a um passo) e a contagem das
//     recebidas igual à das que saíram do primeiro;
//   - formas (T022, T032): ponto, esfera, cone e caixa sem gravidade — cada partícula onde a forma a põe mais a
//     velocidade × a idade (a 10⁻⁴ m), a caixa coberta (os cantos sorteados chegam a 10 % da borda);
//   - rajada (T026): uma fonte só de rajada (50 partículas aos 0,5 s) e outra de 1 por passo com uma rajada de 20 a 1 s —
//     as 50 nascem no mesmo passo (a mesma idade), as emitidas da segunda são os passos mais 20, e o índice global de
//     cada partícula (a semente da vida) não se repete;
//   - quique (T028): uma partícula cai de 1 m a 1 m/s em x sobre o chão em três sistemas — borracha (restituição 0,8,
//     atrito 0,9: sobe a e² · 1 m ± 5 % e o atrito do impulso normal para o x), sem material (0,3, sem atrito: sobe a
//     0,09 m ± 15 % e segue em x a 1 m/s) e um que morre ao tocar;
//   - evento (T025): 20 partículas caem juntas no chão num sistema que morre ao tocar e grava eventos; uma fonte de
//     evento faz nascer 3 faíscas por impacto no passo seguinte, junto ao chão — 60 faíscas, nenhum evento perdido; com
//     espaço para 5 eventos, 5 × 3 faíscas e 15 eventos perdidos contados;
//   - subemissor (T024): 4 partículas a 1 m/s em x, cada uma soltando 30 por segundo num rastro de vida 0,5 s — as
//     recebidas pelo rastro são 4 × 30 × o tempo (± 4), as vivas ≈ 4 × 30 × 0,5 (± 4), todas na reta das de origem e
//     atrás delas;
//   - malha (T023): uma malha de dois triângulos no plano y = 0,5 — um de área 1 m² e outro de 0,25 m² (índices de 16
//     bits) — com a velocidade de 1 m/s pela normal: toda partícula nasce na superfície (a 10⁻⁵ m), sobe a 1 m/s, e a
//     fração das que nascem no triângulo pequeno é 0,2 ± 0,04;
//   - grude (T029): 10 partículas caem numa plataforma cinemática num sistema que gruda; a plataforma anda 0,5 m em x —
//     as presas andam o mesmo (a 2 mm) e ficam na altura do topo dela;
//   - torneira (T027): uma fonte de 20 partículas por segundo a 2 m/s para baixo (10 cm entre uma e outra, acima do
//     espaçamento de 5 cm) num corpo de PBF de 1000 partículas com reserva de 400 — em 2 s nascem 40 na reserva (as
//     emitidas pelo relógio), todas vivas como água, nenhuma estacionada, nenhuma acima da torneira (a do último passo
//     está nela: entra no solver no quadro seguinte) e todas dentro do domínio;
//   - acumulo (spec 050): o desenho das secundárias por acúmulo — a cobertura de uma partícula sozinha a 1 m, a de um
//     aglomerado denso e a luminância dele contra uma parede branca difusa sob a mesma luz; o custo dos dois passes
//     com 0, 10 mil e 100 mil partículas; o borrifo que toca um sólido acaba;
//   - secundarias (T030): uma represa de PBF que cai e respinga, com as secundárias — sem função, há secundárias vivas;
//     com uma `UpdateFunction` nas secundárias que mata as de idade acima de 0, nenhuma viva;
//   - limites (T032): um sistema vazio (sem fonte) e um de uma partícula só, que cai — o vazio sem nada emitido, a
//     partícula na altura do passo de Euler semi-implícito (y₀ − g Δt² n(n+1)/2, a 10⁻⁴ m);
//   - longe (T032): a fonte a 10⁷ m da origem, 0,25 m antes da fronteira de um bloco, soltando partículas a 1 m/s em +x
//     — elas passam da fronteira, e a posição no mundo (bloco · 1024 + local, em f64) é a da fonte mais a velocidade ×
//     a idade a 5 mm;
//   - passagem (C18): uma esfera cinemática a 3 m/s atravessa, em quatro passos por quadro, uma partícula parada que fica
//     a 10 cm dela nos dois fins de quadro: com a pose de cada passo ela a empurra (mais de 1 cm);
//   - saida (C33): um bloco de PBF num domínio aberto, apoiado num plano mais largo que o domínio, escorre pelas bordas;
//     cada gota que sai faz nascer 2 partículas de borrifo onde saiu (`FluidExitEmitterShape`) — as nascidas são 2 × as
//     retiradas, e cada saída foi gravada junto à fronteira da caixa (fora dela, a até 5 cm);
//   - subfluido (C33): o subemissor sobre as partículas vivas de um fluido (`ParticleEmitterShape` com o fluido de
//     origem), 3 por segundo de cada uma — as recebidas ≈ 3 × as vivas × o tempo.
//   - cartao (T037, T044): o material de cartão — dois cartões vermelhos de razão 2 e meia-altura 0,2 m, um deitado e
//     outro girado de 90° pelo atributo `rotation`, e um cartão com a função `material` (um xadrez 4 × 4 pelo uv, as
//     casas pares sem opacidade): na imagem, a caixa do primeiro tem largura/altura 2 e a do segundo 0,5 (± 10 %), com a
//     altura esperada pela câmera (± 3 px); o terceiro é um quadrado com metade das casas recortadas (± 8 %), a casa do
//     canto de cima à esquerda vazia e a vizinha à direita cheia (a origem do uv em cima à esquerda).
//   - idade (T035, T044): duas partículas de sprite, uma nascida 1 s antes da outra, com uma `particle_update` que faz
//     o tamanho crescer (5 cm + 10 cm por segundo de idade) e a cor ir do vermelho ao verde em 4 s: na imagem (com 4 amostras por pixel), o
//     diâmetro de cada uma é 2 × o tamanho pela idade lida da GPU (± 3 px), a mais velha é maior e mais verde, a mais
//     nova mais vermelha;
//   - malhaInstanciada (T040, T044): duas partículas com o material de malha (um cubo de 1 m na escala 0,3), a segunda
//     girada de 45° em torno de y pelo atributo `rotation`: na imagem (com 4 amostras por pixel), a largura da primeira
//     é a do cubo visto fora do eixo (a face da frente e a lateral) e a da segunda a da diagonal dele (± 3 px), e a face de frente para a luz é mais
//     clara que as duas faces a 45° da segunda;
//   - rastro (T041, T044): uma partícula a 1 m/s em +x com o material de rastro (0,5 s de duração), que vive 0,8 s e
//     renasce no mesmo slot, no ponto de partida: na imagem (com 4 amostras por pixel), a fita vai da cabeça (a posição
//     pela idade lida da GPU, ± 4 px) até onde a partícula estava 0,5 s antes — ou até o nascimento, se é mais nova
//     (± 6 px: um intervalo entre pontos) —, tem a largura do material na cabeça (± 3 px) e afina para a ponta; nada é
//     desenhado à frente da cabeça (o renascimento não risca do lugar onde a anterior morreu);
//   - sombra (T042, T044): sobre um chão, sob uma luz direcional a pino com sombra, uma partícula de malha (um cubo),
//     uma de cartão e uma de cartão que não projeta, a 0,8 m do chão: o chão debaixo das duas primeiras escurece (menos
//     de 75 % do brilho do chão ao lado) e debaixo da que não projeta fica igual (mais de 90 %);
//   - transparencia (T038, T044): dois cartões transparentes (opacidade 0,5) do mesmo sistema que se sobrepõem — o
//     vermelho nasce primeiro e fica 0,4 m à frente do azul (em +z) —, vistos de frente (+z) e de trás (−z): na
//     sobreposição, o da frente na vista domina (de frente o vermelho passa do azul; de trás, o azul do vermelho), e
//     o fundo aparece através dos dois (nenhum canal saturado). A ordem do nascimento é a mesma nas duas vistas: é a
//     ordenação pela distância que troca quem é desenhado por último.
//   - ponderada (T038, T039): os mesmos dois cartões com o orçamento da ordenação em zero — os dois pela mistura
//     ponderada independente de ordem: a sobreposição tem a mesma cor de frente e de trás (± 3 %), os dois cartões
//     aparecem nela, e a diferença contra a ordenada fica dentro do limiar publicado (`PONDERADA_GAP`).
// Para rodar: `npm run smoke -- particleEffects [--query "case=ring"]`. Resultado: `PARTICLEEFFECTS SMOKE PASSED` ou
// `FAIL: …`.
import {
    Application,
    Camera,
    DirectionalLight,
    MaterialFunction,
    ParticleBillboardMaterial,
    ParticleMeshMaterial,
    ParticleTrailMaterial,
    PlaneGeometry,
    StandardMaterial,
    BoxGeometry,
    ParticleTransparentMaterial,
    createScene,
    GravityField,
    EmitFunction,
    FieldFunction,
    MechanicalMaterial,
    PARTICLE_LIFE_FLAG,
    PlaneCollider,
    RigidBody,
    FluidBody,
    DiffuseParticles,
    DiffuseMaterial,
    ParticlePhysics,
    PointEmitterShape,
    SphereEmitterShape,
    ConeEmitterShape,
    BoxEmitterShape,
    EventEmitterShape,
    ParticleEmitterShape,
    MeshEmitterShape,
    FluidExitEmitterShape,
    MeshGeometry,
    ParticleSource,
    ParticleSystem,
    PointSpriteMaterial,
    Transform,
    UpdateFunction,
} from 'clayflow/web';
import { capture } from './support/extensionScenes';
import { luminance, srgbDecode } from '../elements/math/reference/color';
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

async function createApp(gravity = 0, size = 64, msaa = false): Promise<Application> {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    document.body.appendChild(canvas);
    const app = await Application.create({
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
        ...(msaa ? { antialias: 'msaa' as const } : {}),
    });
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.stage}: ${e.message}`));
    app.events.on('extensionRejected', (e) => failures.push(`extensionRejected: ${e.message}`));
    app.world.insert(new GravityField({ acceleration: [0, -gravity, 0, 0] }));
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

/** Os dois cartões do caso `cartao`: o de índice 1 girado de 90°. */
const EMIT_CARDS = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    p.position = vec3f(-0.8 + 0.8 * f32(i), 0.0, 0.0);
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    emitted_attributes.size = 0.2;
    emitted_attributes.rotation = 1.5707963 * f32(i);
    return p;
}`;

/** O cartão com grafo do caso `cartao`, parado à direita. */
const EMIT_CARD_RIGHT = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    p.position = vec3f(0.8, 0.0, 0.0);
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    return p;
}`;

/** Um xadrez 4 × 4 pelo uv do cartão: as casas de soma par sem opacidade (recortadas). */
const CARD_CHECKER = `
fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> SurfaceParams {
    let cell = floor(s.uv * 4.0);
    let on = (cell.x + cell.y) % 2.0;
    return SurfaceParams(vec4f(m.albedo.rgb, on), m.roughness, 0.0, vec3f(0.0));
}`;

/** A maior diferença de cor aceita entre a mistura ponderada e a ordenada no caso `ponderada` (fração de 255). */
const PONDERADA_GAP = 0.1;

/** As duas partículas do caso `idade`, a 1 m uma da outra. */
const EMIT_AGES = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    p.position = vec3f(-0.5 + f32(i), 0.0, 0.0);
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    emitted_attributes.size = 0.05;
    return p;
}`;

/** O tamanho cresce com a idade e a cor vai do vermelho ao verde em 4 s. */
const UPDATE_AGES = `
fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange {
    var c = particle_keep(p);
    c.attributes.size = 0.05 + 0.1 * p.age;
    let t = clamp(p.age / 4.0, 0.0, 1.0);
    c.attributes.color = vec4f(1.0 - t, t, 0.0, 1.0);
    return c;
}`;

/** Os dois cubos do caso `malhaInstanciada`: o de índice 1 girado de 45° em torno de y. */
const EMIT_CUBES = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    p.position = vec3f(-0.5 + f32(i), 0.0, 0.0);
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    emitted_attributes.rotation = 0.7853982 * f32(i);
    return p;
}`;

/** A partícula do caso `rastro`: nasce em x = −1 a 1 m/s em +x. */
const EMIT_RUNNER = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    p.position = vec3f(-1.0, 0.0, 0.0);
    p.velocity = vec3f(1.0, 0.0, 0.0);
    p.life = 0.8;
    p.color = vec4f(1.0);
    return p;
}`;

/** As três partículas do caso `sombra`, cada uma no seu sistema (`data.x`, `data.z`), a 0,8 m do chão. */
const EMIT_ABOVE = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    p.position = vec3f(data.x, 0.8, data.z);
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = vec4f(1.0);
    return p;
}`;

/** Os dois cartões do caso `transparencia`: o vermelho (o primeiro a nascer) à esquerda e 0,4 m à frente do azul. */
const EMIT_OVERLAP = `
fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    let first = i == 0u;
    p.position = vec3f(select(0.15, -0.15, first), 0.0, select(-0.2, 0.2, first));
    p.velocity = vec3f(0.0);
    p.life = 1000.0;
    p.color = select(vec4f(0.0, 0.0, 1.0, 1.0), vec4f(1.0, 0.0, 0.0, 1.0), first);
    return p;
}`;

/**
 * A cor média de um quadrado de 5 × 5 px no centro da imagem dos dois cartões transparentes sobrepostos, vistos de `side`
 * (+z ou −z); `budget`: o orçamento da ordenação (0: os dois pela mistura ponderada); `msaa`: a cena com 4 amostras por
 * pixel no lugar do antisserrilhado temporal.
 */
async function overlapOf(
    side: 1 | -1,
    budget?: number,
    msaa = false,
): Promise<[number, number, number]> {
    const SIZE = 128;
    const distance = 3;
    const app = await createApp(0, SIZE, msaa);
    if (budget !== undefined) app.defaults.targets.data.particleSortBudget = budget;
    app.world.insert(
        new Camera({
            fov: Math.PI / 4,
            aspect: 1,
            aspectMode: 'fixed',
            near: 0.05,
            far: 20,
        }).add(
            new Transform({
                position: [0, 0, side * distance, 1],
                rotation: Transform.lookRotation([0, 0, side * distance], [0, 0, 0]),
            }),
        ),
    );
    // Uma luz de cada lado: o cartão está sempre de frente para a câmera.
    for (const z of [-1, 1])
        app.world.insert(
            new DirectionalLight({
                direction: [0, 0, z, 0],
                color: [1, 1, 1, 1],
                intensity: 1,
            }),
        );
    const pair = new ParticleSystem({ capacity: 2, whenFull: 'wait', collision: false });
    app.world.insert(
        pair
            .add(new ParticleTransparentMaterial({ color: [1, 1, 1, 0.5], radius: 0.4 }))
            .add(new Transform()),
    );
    app.world.insert(
        new ParticleSource({ target: pair, rate: 1 / DT, lifetime: 1000 })
            .add(new Transform())
            .add(new EmitFunction({ code: EMIT_OVERLAP })),
    );
    await app.whenReady({ timeoutMs: 120_000 });
    for (let k = 0; k < 40; k++) {
        app.step(DT);
        await new Promise((r) => setTimeout(r, 4));
    }
    // O quadro é lido no mesmo turno em que foi apresentado.
    app.step(DT);
    const image = capture(app.canvas as HTMLCanvasElement);
    const sum = [0, 0, 0];
    for (let y = SIZE / 2 - 2; y <= SIZE / 2 + 2; y++)
        for (let x = SIZE / 2 - 2; x <= SIZE / 2 + 2; x++)
            for (let c = 0; c < 3; c++) sum[c]! += image.data[(y * SIZE + x) * 4 + c]!;
    app.dispose();
    return [sum[0]! / 25, sum[1]! / 25, sum[2]! / 25];
}

/** A caixa dos pixels de `image` que passam em `is`, nas colunas `[x0, x1)`, e quantos são. */
function boxOf(
    image: ImageData,
    x0: number,
    x1: number,
    is: (r: number, g: number, b: number) => boolean,
): { left: number; right: number; top: number; bottom: number; count: number } {
    const box = { left: x1, right: x0 - 1, top: image.height, bottom: -1, count: 0 };
    for (let y = 0; y < image.height; y++)
        for (let x = x0; x < x1; x++) {
            const k = (y * image.width + x) * 4;
            if (!is(image.data[k]!, image.data[k + 1]!, image.data[k + 2]!)) continue;
            box.left = Math.min(box.left, x);
            box.right = Math.max(box.right, x);
            box.top = Math.min(box.top, y);
            box.bottom = Math.max(box.bottom, y);
            box.count++;
        }
    return box;
}

/** Um bloco de PBF de `n`³ partículas a 5 cm, com o canto em `at`. */
function block(n: number, at: readonly [number, number, number]): number[] {
    const out: number[] = [];
    for (let x = 0; x < n; x++)
        for (let y = 0; y < n; y++)
            for (let z = 0; z < n; z++)
                out.push(at[0] + x * 0.05, at[1] + y * 0.05, at[2] + z * 0.05);
    return out;
}

const cases: Record<string, () => Promise<void>> = {
    async saida() {
        const app = await createApp(9.81);
        app.world.insert(
            new ParticlePhysics({
                particleSpacing: 0.05,
                domainMin: [-0.5, -0.5, -0.5],
                domainMax: [0.5, 1, 0.5],
                bounds: 'open',
            }),
        );
        // O chão mais largo que o domínio: a água escorre pelas bordas dele.
        app.world.insert(new PlaneCollider());
        const water = new FluidBody({ solver: 'PBF', position: block(8, [0.05, 0.025, -0.2]) });
        app.world.insert(water);
        const spray = new ParticleSystem({ capacity: 4096, collision: false });
        app.world.insert(spray.add(new PointSpriteMaterial()).add(new Transform()));
        app.world.insert(
            new ParticleSource({
                target: spray,
                lifetime: 10,
                shape: new FluidExitEmitterShape(water, { perExit: 2, inherit: 1, spread: 0 }),
            }).add(new Transform()),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 120; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const life = (await app.resources.read(water, 'life')) as { flags: number[] };
        const exits = (await app.resources.read(water, 'exits')) as { pos: number[] };
        const ring = (await app.resources.read(spray, 'ring')) as Record<string, number[]>;
        let retired = 0;
        let edge = 0;
        for (let i = 0; i < water.count; i++) {
            if ((life.flags[i]! & PARTICLE_LIFE_FLAG.retired) === 0) continue;
            retired++;
            // A distância da saída à caixa do domínio (fora dela).
            const p = [0, 1, 2].map((k) => exits.pos[4 * i + k]!);
            const lo = [-0.5, -0.5, -0.5];
            const hi = [0.5, 1, 0.5];
            const out = Math.max(...p.map((v, k) => Math.max(lo[k]! - v, v - hi[k]!)));
            if (out >= 0 && out <= 0.05) edge++;
        }
        const born = ring.received![0]!;
        log(
            `saida: ${retired} gotas saíram (${edge} gravadas junto à fronteira), ${born} partículas de borrifo nasceram`,
        );
        check(retired > 20, `saida: ${retired} gotas saíram`);
        check(born === 2 * retired, `saida: ${born} nascidas para ${retired} saídas`);
        check(edge === retired, `saida: ${retired - edge} saídas longe da fronteira`);
        app.dispose();
    },
    async subfluido() {
        const app = await createApp(0);
        app.world.insert(
            new ParticlePhysics({
                particleSpacing: 0.05,
                domainMin: [-1, 0, -1],
                domainMax: [1, 2, 1],
            }),
        );
        const water = new FluidBody({ solver: 'PBF', position: block(4, [0, 0.5, 0]) });
        app.world.insert(water);
        const trail = new ParticleSystem({ capacity: 8192, collision: false });
        app.world.insert(trail.add(new PointSpriteMaterial()).add(new Transform()));
        app.world.insert(
            new ParticleSource({
                target: trail,
                lifetime: 10,
                shape: new ParticleEmitterShape(water, { rate: 3 }),
            }).add(new Transform()),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 120; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const ring = (await app.resources.read(trail, 'ring')) as Record<string, number[]>;
        const received = ring.received![0]!;
        const want = 3 * 64 * 2;
        log(
            `subfluido: ${received} recebidas de 64 partículas de água em 2 s (esperado ≈ ${want})`,
        );
        check(
            Math.abs(received - want) <= 64,
            `subfluido: ${received} recebidas (esperado ≈ ${want})`,
        );
        app.dispose();
    },
    async limites() {
        const app = await createApp(9.81);
        const empty = new ParticleSystem({ capacity: 4, collision: false });
        const one = new ParticleSystem({ capacity: 1, collision: false });
        for (const sys of [empty, one])
            app.world.insert(sys.add(new PointSpriteMaterial()).add(new Transform()));
        app.world.insert(
            new ParticleSource({
                target: one,
                rate: 0,
                lifetime: 30,
                shape: new PointEmitterShape([0, 10, 0], [0, 0, 0]),
                burst: { count: 1, at: 0.1 },
            }).add(new Transform()),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 60; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const emptyRing = (await app.resources.read(empty, 'ring')) as Record<string, number[]>;
        const emptyLife = (await app.resources.read(empty, 'life')) as { flags: number[] };
        const body = (await app.resources.read(one, 'body')) as { pos: number[] };
        const life = (await app.resources.read(one, 'life')) as { age: number[]; flags: number[] };
        const n = Math.round(life.age[0]! / DT);
        const want = 10 - (9.81 * DT * DT * (n * (n + 1))) / 2;
        const err = Math.abs(body.pos[1]! - want);
        log(
            `limites: o vazio com ${emptyRing.emitted![0]} emitidas e ${emptyLife.flags.filter((f) => f !== 0).length} vivas; a partícula só a ${body.pos[1]!.toFixed(4)} m depois de ${n} passos (esperado ${want.toFixed(4)})`,
        );
        check(
            emptyRing.emitted![0] === 0 && emptyLife.flags.every((f) => f === 0),
            'limites: o vazio tem partículas',
        );
        check(
            (life.flags[0]! & PARTICLE_LIFE_FLAG.alive) !== 0 && err <= 1e-4,
            `limites: a partícula só erra ${err} m`,
        );
        app.dispose();
    },
    async longe() {
        const app = await createApp();
        // A 10⁷ m: o bloco 9766 começa em 9766 · 1024 = 10 000 384 m; a fonte 0,25 m antes dele.
        const boundary = 9766 * 1024;
        const at = [boundary - 0.25, 1.5, -2_000_000.5] as const;
        const sys = new ParticleSystem({ capacity: 256, collision: false });
        app.world.insert(sys.add(new PointSpriteMaterial()).add(new Transform()));
        app.world.insert(
            new ParticleSource({
                target: sys,
                rate: 60,
                lifetime: 2,
                shape: new PointEmitterShape([0, 0, 0], [1, 0, 0]),
            }).add(new Transform({ position: [...at, 1] })),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 90; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const body = (await app.resources.read(sys, 'body')) as { pos: number[]; block: number[] };
        const life = (await app.resources.read(sys, 'life')) as { age: number[]; flags: number[] };
        let n = 0;
        let crossed = 0;
        let worst = 0;
        for (let i = 0; i < sys.count; i++) {
            if ((life.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
            n++;
            const world = [0, 1, 2].map(
                (k) => body.block[4 * i + k]! * 1024 + body.pos[4 * i + k]!,
            );
            const age = life.age[i]!;
            if (world[0]! > boundary) crossed++;
            worst = Math.max(
                worst,
                Math.hypot(world[0]! - at[0] - age, world[1]! - at[1], world[2]! - at[2]),
            );
        }
        log(
            `longe: ${n} vivas, ${crossed} passaram da fronteira do bloco; erro máximo no mundo ${worst.toExponential(2)} m`,
        );
        check(n > 60 && crossed > 20, `longe: ${n} vivas, ${crossed} passaram`);
        check(worst <= 5e-3, `longe: partícula a ${worst} m de onde devia estar`);
        app.dispose();
    },
    async secundarias() {
        const run = async (kill: boolean) => {
            const app = await createApp(9.81);
            app.world.insert(
                new ParticlePhysics({
                    particleSpacing: 0.05,
                    domainMin: [-1, 0, -1],
                    domainMax: [1, 2, 1],
                }),
            );
            const dam: number[] = [];
            for (let x = 0; x < 12; x++)
                for (let y = 0; y < 12; y++)
                    for (let z = 0; z < 12; z++)
                        dam.push(-0.9 + x * 0.05, 0.5 + y * 0.05, -0.9 + z * 0.05);
            const water = new FluidBody({ solver: 'PBF', position: dam });
            app.world.insert(water);
            const spray = new DiffuseParticles({ source: water, maxParticles: 8192 });
            if (kill)
                spray.add(
                    new UpdateFunction({
                        code: `fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange {
    var c = particle_keep(p);
    if (p.age > 0.0) { c.kill = 1u; }
    return c;
}`,
                    }),
                );
            app.world.insert(spray);
            await app.whenReady({ timeoutMs: 120_000 });
            for (let k = 0; k < 60; k++) {
                app.step(DT);
                await new Promise((r) => setTimeout(r, 4));
            }
            const life = (await app.resources.read(spray.system, 'life')) as { flags: number[] };
            const ring = (await app.resources.read(spray.system, 'ring')) as Record<
                string,
                number[]
            >;
            let alive = 0;
            for (const f of life.flags) if ((f & PARTICLE_LIFE_FLAG.alive) !== 0) alive++;
            app.dispose();
            return { alive, emitted: ring.emitted![0]! };
        };
        const free = await run(false);
        const killed = await run(true);
        log(
            `secundarias: sem função ${free.alive} vivas (${free.emitted} geradas); com a função que mata ${killed.alive} vivas (${killed.emitted} geradas)`,
        );
        check(free.alive > 0, 'secundarias: o respingo não gerou secundárias');
        check(
            killed.emitted > 0 && killed.alive === 0,
            `secundarias: a função não matou (${killed.alive})`,
        );
    },
    async acumulo() {
        const SIZE = 256;
        // A parede branca difusa a 3 m, de frente para a câmera (na origem, olhando para −z), sob uma luz de frente.
        // As secundárias são os vértices de uma malha (posição; uv = tipo e fração de vida) com o `DiffuseMaterial`.
        const stage = async (
            points: readonly (readonly [number, number, number, number])[],
            look: ConstructorParameters<typeof DiffuseMaterial>[0],
            size: readonly [number, number] = [SIZE, SIZE],
            profiling = false,
        ) => {
            const canvas = document.createElement('canvas');
            canvas.width = size[0];
            canvas.height = size[1];
            document.body.appendChild(canvas);
            const app = await Application.create({
                canvas,
                scene: createScene(),
                autoResize: false,
                captureErrors: true,
                antialias: 'off',
                ...(profiling ? { profiling: 'passes' as const } : {}),
            });
            app.events.on('engineError', (e) =>
                failures.push(`engineError: ${e.stage}: ${e.message}`),
            );
            app.world.remove(app.defaults.ambient);
            app.defaults.renderer.output.data.operator = 'linear';
            app.world.insert(
                new Camera({
                    fov: Math.PI / 3,
                    aspect: size[0] / size[1],
                    aspectMode: 'fixed',
                    near: 0.05,
                    far: 50,
                }).add(new Transform()),
            );
            app.world.insert(new DirectionalLight({ direction: [0, 0, -1, 0], intensity: 1.5 }));
            app.world.insert(
                new BoxGeometry()
                    .add(new StandardMaterial({ albedo: [1, 1, 1, 1], roughness: 1, metallic: 0 }))
                    .add(new Transform({ position: [0, 0, -3.5, 1], scale: [20, 20, 1] })),
            );
            if (points.length > 0) {
                const n = Math.max(points.length, 3);
                const positions = new Float32Array(n * 3).fill(1e9);
                const normals = new Float32Array(n * 3);
                const uvs = new Float32Array(n * 2);
                points.forEach((q, i) => {
                    positions.set([q[0], q[1], q[2]], i * 3);
                    uvs.set([q[3], 1], i * 2);
                });
                for (let i = 0; i < n; i++) normals[i * 3 + 1] = 1;
                app.world.insert(
                    new MeshGeometry({ positions, normals, uvs, indices: [0, 1, 2] })
                        .add(new DiffuseMaterial(look))
                        .add(new Transform()),
                );
            }
            await app.whenReady({ timeoutMs: 120_000 });
            return app;
        };
        const shot = async (app: Application): Promise<ImageData> => {
            for (let k = 0; k < 8; k++) {
                app.step(DT);
                await new Promise((r) => setTimeout(r, 4));
            }
            app.step(DT);
            return capture(app.canvas as HTMLCanvasElement);
        };
        // A luminância linear do pixel (a saída com o operador linear, em sRGB).
        const lum = (image: ImageData, x: number, y: number): number => {
            const o = (y * image.width + x) * 4;
            return luminance([
                srgbDecode(image.data[o]! / 255),
                srgbDecode(image.data[o + 1]! / 255),
                srgbDecode(image.data[o + 2]! / 255),
            ]);
        };
        // O pixel de um ponto da vista a 1 m (fov 60°).
        const pixelOf = (x: number, y: number): [number, number] => {
            const k = SIZE / 2 / Math.tan(Math.PI / 6);
            return [Math.round(SIZE / 2 + x * k), Math.round(SIZE / 2 - y * k)];
        };
        // Uma espuma sozinha em (−0,3; 0,25), um borrifo sozinho em (0; 0,25) e um aglomerado de 500 num disco de 6 cm
        // em (0,25; −0,1), todos a 1 m.
        let seed = 12345;
        const rnd = (): number => {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            return seed / 4294967296;
        };
        const points: [number, number, number, number][] = [
            [-0.3, 0.25, -1, 1],
            [0, 0.25, -1, 0],
        ];
        for (let i = 0; i < 500; i++) {
            const r = 0.06 * Math.sqrt(rnd());
            const a = 2 * Math.PI * rnd();
            points.push([0.25 + r * Math.cos(a), -0.1 + r * Math.sin(a), -1, 1]);
        }
        const radii = { foamRadius: 0.03, sprayRadius: 0.015, bubbleRadius: 0.02 };
        // 1) A cobertura: as manchas pretas sobre a parede iluminada — o pixel é a parede vezes (1 − cobertura).
        const black = [0, 0, 0, 1];
        const dark = await stage(points, {
            ...radii,
            foamColor: black,
            sprayColor: black,
            bubbleColor: black,
        });
        const cover = await shot(dark);
        dark.dispose();
        const wall = lum(cover, 8, SIZE - 8);
        const coverAt = (x: number, y: number, reach: number): number => {
            const [cx, cy] = pixelOf(x, y);
            let least = Infinity;
            for (let dy = -reach; dy <= reach; dy++)
                for (let dx = -reach; dx <= reach; dx++)
                    least = Math.min(least, lum(cover, cx + dx, cy + dy));
            return 1 - least / wall;
        };
        const lone = coverAt(-0.3, 0.25, 3);
        const drop = coverAt(0, 0.25, 3);
        const [mx, my] = pixelOf(0.25, -0.1);
        // O miolo do aglomerado (3 cm de raio: 6 pixels): a menor cobertura ali.
        let dense = Infinity;
        for (let dy = -4; dy <= 4; dy++)
            for (let dx = -4; dx <= 4; dx++)
                dense = Math.min(dense, 1 - lum(cover, mx + dx, my + dy) / wall);
        log(
            `acumulo: parede ${wall.toFixed(3)}; cobertura da espuma sozinha a 1 m ${lone.toFixed(3)} `
                + `(1 − exp(−0,12) = ${(1 - Math.exp(-0.12)).toFixed(3)}), do borrifo sozinho ${drop.toFixed(3)} `
                + `(${(1 - Math.exp(-0.05)).toFixed(3)}), do miolo do aglomerado ${dense.toFixed(3)}`,
        );
        check(wall > 0.2 && wall < 0.9, `acumulo: a parede fora da faixa de medida (${wall})`);
        check(lone > 0.05 && lone < 0.15, `acumulo: a espuma sozinha cobre ${lone}`);
        check(drop > 0.015 && drop < lone, `acumulo: o borrifo sozinho cobre ${drop}`);
        check(dense > 0.9, `acumulo: o aglomerado denso cobre só ${dense}`);
        // 2) A luz: as manchas brancas — o miolo do aglomerado com a luminância da parede branca difusa.
        const white = [1, 1, 1, 1];
        const lit = await stage(points, {
            ...radii,
            foamColor: white,
            sprayColor: white,
            bubbleColor: white,
        });
        const light = await shot(lit);
        lit.dispose();
        const wallLit = lum(light, 8, SIZE - 8);
        let core = 0;
        let low = Infinity;
        let high = 0;
        for (let dy = -4; dy <= 4; dy++)
            for (let dx = -4; dx <= 4; dx++) {
                const v = lum(light, mx + dx, my + dy);
                core += v / 81;
                low = Math.min(low, v);
                high = Math.max(high, v);
            }
        // Nenhum pixel da imagem abaixo de zero ou sem valor: com as manchas brancas sobre a parede branca, nenhum
        // pixel fica mais escuro que 60 % da parede (o canto ralo do aglomerado tem metade da luz de trás) nem acima.
        let darkest = Infinity;
        let brightest = 0;
        for (let y = 0; y < SIZE; y++)
            for (let x = 0; x < SIZE; x++) {
                const v = lum(light, x, y);
                darkest = Math.min(darkest, v);
                brightest = Math.max(brightest, v);
            }
        log(
            `acumulo: luminância do miolo ${core.toFixed(3)} (de ${low.toFixed(3)} a ${high.toFixed(3)}) contra a `
                + `parede ${wallLit.toFixed(3)} (razão ${(core / wallLit).toFixed(3)}); a imagem de `
                + `${darkest.toFixed(3)} a ${brightest.toFixed(3)}`,
        );
        check(
            core / wallLit > 0.9 && core / wallLit < 1.1,
            `acumulo: o aglomerado com ${core / wallLit} da luminância da parede branca`,
        );
        check(
            darkest > 0.6 * wallLit && brightest < 1.1 * wallLit,
            `acumulo: pixel fora da faixa (${darkest} a ${brightest}; a parede ${wallLit})`,
        );
        // 3) O custo dos dois passes a 1280 × 720: 0, 10 mil e 100 mil partículas numa faixa de 4 × 2 × 1 m a 4 m.
        const cost: string[] = [];
        for (const count of [0, 10_000, 100_000]) {
            const cloud: [number, number, number, number][] = [];
            for (let i = 0; i < count; i++)
                cloud.push([4 * rnd() - 2, 2 * rnd() - 1, -3.5 - rnd(), i % 3]);
            const app = await stage(cloud, { ...radii }, [1280, 720], true);
            const timings: { passesMs: Readonly<Record<string, number>>; spanMs: number }[] = [];
            const off = app.events.on('gpuFrameTimed', (e) => timings.push(e));
            for (let k = 0; k < 90; k++) {
                app.step(DT);
                await new Promise((r) => setTimeout(r, 4));
            }
            for (let k = 0; k < 20; k++) {
                app.step(0);
                await new Promise((r) => setTimeout(r, 16));
            }
            off();
            app.dispose();
            const steady = timings.slice(-60);
            const middle = (v: number[]): number => v.sort((a, b) => a - b)[v.length >> 1] ?? 0;
            const of = (label: string): number =>
                middle(
                    steady.map((t) =>
                        Object.entries(t.passesMs)
                            .filter(([key]) => key.endsWith(label))
                            .reduce((sum, [, ms]) => sum + ms, 0),
                    ),
                );
            const sum = of('DiffuseDrawFlow.accumulate');
            const composite = of('DiffuseDrawFlow.composite');
            const span = middle(steady.map((t) => t.spanMs));
            cost.push(
                `${count}: soma ${sum.toFixed(3)} ms, composição ${composite.toFixed(3)} ms, quadro ${span.toFixed(2)} ms`,
            );
            check(timings.length > 0, `acumulo: sem medida de tempo com ${count} partículas`);
            check(sum + composite < 8, `acumulo: ${count} partículas custam ${sum + composite} ms`);
        }
        log(`acumulo: custo a 1280 × 720 — ${cost.join('; ')}`);
        // 4) O borrifo que toca um sólido acaba: uma represa que desaba sobre um plano; 0,5 s depois de parar de gerar
        // (a origem vazia), nenhum borrifo vivo parado.
        const app = await createApp(9.81);
        app.world.insert(
            new ParticlePhysics({
                particleSpacing: 0.05,
                domainMin: [-1, -0.5, -1],
                domainMax: [1, 2, 1],
            }),
        );
        app.world.insert(new PlaneCollider());
        const dam: number[] = [];
        for (let x = 0; x < 12; x++)
            for (let y = 0; y < 12; y++)
                for (let z = 0; z < 12; z++)
                    dam.push(-0.9 + x * 0.05, 0.5 + y * 0.05, -0.9 + z * 0.05);
        const water = new FluidBody({ solver: 'PBF', position: dam });
        app.world.insert(water);
        // O borrifo quase não envelhece (vive 30 s: só o contato o tira) e a represa gera muito.
        const spray = new DiffuseParticles({
            source: water,
            maxParticles: 8192,
            sprayAging: 0.05,
            trappedAir: [1, 6],
            kinetic: [0.5, 4],
            trappedAirRate: 300,
            waveCrestRate: 300,
        });
        app.world.insert(spray);
        await app.whenReady({ timeoutMs: 120_000 });
        let born = 0;
        let resting = 0;
        let flying = 0;
        let most = 0;
        for (let k = 0; k < 150; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
            if (k % 30 !== 29) continue;
            const body = (await app.resources.read(spray.system, 'body')) as {
                pos: number[];
                vel: number[];
            };
            const life = (await app.resources.read(spray.system, 'life')) as {
                flags: number[];
                age: number[];
            };
            const ring = (await app.resources.read(spray.system, 'ring')) as Record<
                string,
                number[]
            >;
            born = ring.emitted![0]!;
            resting = 0;
            flying = 0;
            life.flags.forEach((f, i) => {
                if ((f & PARTICLE_LIFE_FLAG.alive) === 0) return;
                const kind = Math.round(body.pos[i * 4 + 3]!);
                if (kind !== 0) return;
                const speed = Math.hypot(
                    body.vel[i * 4]!,
                    body.vel[i * 4 + 1]!,
                    body.vel[i * 4 + 2]!,
                );
                // Parado há mais de 0,5 s: vivo, com mais de 0,5 s de idade e sem velocidade.
                if (speed < 0.05 && life.age[i]! > 0.5) resting++;
                else flying++;
            });
            most = Math.max(most, flying);
            check(resting === 0, `acumulo: ${resting} borrifos parados no passo ${k + 1}`);
        }
        app.dispose();
        log(
            `acumulo: borrifo — ${born} secundárias geradas; até ${most} borrifos no ar numa leitura; no fim ${flying} no ar e ${resting} parados`,
        );
        check(
            born > 0 && most > 0,
            `acumulo: a represa não gerou borrifo (${born} geradas, ${most} no ar)`,
        );
    },
    async torneira() {
        const app = await createApp(9.81);
        app.world.insert(
            new ParticlePhysics({
                particleSpacing: 0.05,
                domainMin: [-1, 0, -1],
                domainMax: [1, 2, 1],
            }),
        );
        const dam: number[] = [];
        for (let x = 0; x < 10; x++)
            for (let y = 0; y < 10; y++)
                for (let z = 0; z < 10; z++)
                    dam.push(-0.9 + x * 0.05, 0.025 + y * 0.05, -0.9 + z * 0.05);
        const water = new FluidBody({ solver: 'PBF', position: dam, capacity: 1400 });
        app.world.insert(water.add(new PointSpriteMaterial()));
        const tap = new ParticleSource({
            target: water,
            rate: 20,
            lifetime: 1,
            shape: new PointEmitterShape([0.5, 1, 0.5], [0, -2, 0]),
        });
        app.world.insert(tap.add(new Transform()));
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 120; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const body = (await app.resources.read(water, 'body')) as { pos: number[] };
        const life = (await app.resources.read(water, 'life')) as { flags: number[] };
        const ring = (await app.resources.read(water, 'ring')) as Record<string, number[]>;
        let alive = 0;
        let born = 0;
        let parked = 0;
        let high = 0;
        let outside = 0;
        for (let i = 0; i < water.count; i++) {
            const y = body.pos[4 * i + 1]!;
            if ((life.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
            alive++;
            if (y < -1e6) parked++;
            if (y < -0.01 || y > 2.01) outside++;
            if (i >= 1000) {
                born++;
                high = Math.max(high, y);
            }
        }
        const emitted = ring.emitted![0]!;
        log(
            `torneira: ${emitted} emitidas, ${born} nascidas na reserva (${ring.unborn![0]} sem lugar), ${alive} vivas; ${parked} estacionadas, ${outside} fora do domínio; a mais alta das nascidas a ${high.toFixed(3)} m`,
        );
        check(Math.abs(emitted - 40) <= 1, `torneira: ${emitted} emitidas (esperado 40)`);
        check(
            born === emitted && alive === 1000 + born,
            `torneira: ${born} nascidas, ${alive} vivas`,
        );
        check(parked === 0 && outside === 0, `torneira: ${parked} estacionadas, ${outside} fora`);
        check(high < 1 - 0.01, `torneira: nascida não simulada no passo dela (${high})`);
        app.dispose();
    },
    async grude() {
        const app = await createApp(9.81);
        const platform = new RigidBody({
            shape: 'box',
            halfExtents: [1, 0.1, 1],
            mass: 1,
            motion: 'kinematic',
            position: [0, 0, 0],
        });
        app.world.insert(platform);
        const sys = new ParticleSystem({ capacity: 16, onHit: 'stick' });
        app.world.insert(sys.add(new PointSpriteMaterial()).add(new Transform()));
        app.world.insert(
            new ParticleSource({
                target: sys,
                rate: 0,
                lifetime: 30,
                shape: new BoxEmitterShape([0, 0.6, 0], [0.5, 0, 0.5], [0, 0, 0]),
                burst: { count: 10, at: 0.1 },
            }).add(new Transform()),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 60; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const read = async () => ({
            body: (await app.resources.read(sys, 'body')) as { pos: number[] },
            life: (await app.resources.read(sys, 'life')) as { flags: number[] },
        });
        const before = await read();
        for (let k = 1; k <= 60; k++) {
            platform.moveTo([0.5 * (k / 60), 0, 0]);
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        for (let k = 0; k < 5; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const after = await read();
        const plat = ((await app.resources.read(platform, 'body')) as { pos: number[] }).pos;
        let n = 0;
        let dx = 0;
        let dy = 0;
        for (let i = 0; i < sys.count; i++) {
            if ((after.life.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
            n++;
            dx = Math.max(
                dx,
                Math.abs(after.body.pos[4 * i]! - before.body.pos[4 * i]! - plat[0]!),
            );
            dy = Math.max(dy, Math.abs(after.body.pos[4 * i + 1]! - 0.1));
        }
        log(
            `grude: ${n} presas; a plataforma andou ${plat[0]!.toFixed(4)} m, o erro do x das presas ${dx.toExponential(2)} m, a altura a ${dy.toExponential(2)} m do topo`,
        );
        check(n === 10, `grude: ${n} vivas`);
        check(Math.abs(plat[0]! - 0.5) <= 1e-3, `grude: a plataforma em ${plat[0]}`);
        check(dx <= 2e-3, `grude: as presas não seguiram a plataforma (${dx} m)`);
        check(dy <= 5e-3, `grude: as presas fora do topo (${dy} m)`);
        app.dispose();
    },
    async malha() {
        const app = await createApp();
        // O triângulo grande (0,0)–(2,0)–(0,1) e o pequeno (3,0)–(4,0)–(3,0,5), no plano y = 0,5 com a normal +y.
        const mesh = new MeshGeometry({
            positions: [0, 0.5, 0, 0, 0.5, 1, 2, 0.5, 0, 3, 0.5, 0, 3, 0.5, 0.5, 4, 0.5, 0],
            indices: new Uint16Array([0, 1, 2, 3, 4, 5]),
        });
        app.world.insert(mesh);
        const sys = new ParticleSystem({ capacity: 2048, collision: false });
        app.world.insert(sys.add(new PointSpriteMaterial()).add(new Transform()));
        app.world.insert(
            new ParticleSource({
                target: sys,
                rate: 30 / DT,
                lifetime: 10,
                shape: new MeshEmitterShape(mesh, 1),
            }).add(new Transform()),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 40; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const body = (await app.resources.read(sys, 'body')) as { pos: number[]; vel: number[] };
        const life = (await app.resources.read(sys, 'life')) as { age: number[]; flags: number[] };
        let n = 0;
        let small = 0;
        let off = 0;
        let speed = 0;
        for (let i = 0; i < sys.count; i++) {
            if ((life.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
            n++;
            const age = life.age[i]!;
            const y0 = body.pos[4 * i + 1]! - body.vel[4 * i + 1]! * age;
            off = Math.max(off, Math.abs(y0 - 0.5));
            speed = Math.max(
                speed,
                Math.hypot(body.vel[4 * i]!, body.vel[4 * i + 1]! - 1, body.vel[4 * i + 2]!),
            );
            if (body.pos[4 * i]! > 2.5) small++;
        }
        const fraction = small / Math.max(n, 1);
        log(
            `malha: ${n} vivas, ${(fraction * 100).toFixed(1)} % no triângulo pequeno (esperado 20 %); fora da superfície ${off.toExponential(2)} m, erro da velocidade ${speed.toExponential(2)} m/s`,
        );
        check(n > 900, `malha: ${n} vivas`);
        check(Math.abs(fraction - 0.2) <= 0.04, `malha: ${fraction} no triângulo pequeno`);
        check(off <= 1e-5, `malha: nasceu fora da superfície (${off})`);
        check(speed <= 1e-5, `malha: velocidade fora da normal (${speed})`);
        app.dispose();
    },
    async subemissor() {
        const app = await createApp();
        const heads = new ParticleSystem({ capacity: 8, collision: false });
        const trail = new ParticleSystem({ capacity: 256, collision: false });
        for (const sys of [heads, trail])
            app.world.insert(sys.add(new PointSpriteMaterial()).add(new Transform()));
        app.world.insert(
            new ParticleSource({
                target: heads,
                rate: 0,
                lifetime: 10,
                shape: new PointEmitterShape([0, 0.5, 0], [1, 0, 0]),
                burst: { count: 4, at: 0.1 },
            }).add(new Transform()),
        );
        app.world.insert(
            new ParticleSource({
                target: trail,
                lifetime: 0.5,
                shape: new ParticleEmitterShape(heads, { rate: 30 }),
            }).add(new Transform()),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 90; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const hb = (await app.resources.read(heads, 'body')) as { pos: number[] };
        const hl = (await app.resources.read(heads, 'life')) as { age: number[]; flags: number[] };
        const tb = (await app.resources.read(trail, 'body')) as { pos: number[] };
        const tl = (await app.resources.read(trail, 'life')) as { flags: number[] };
        const ring = (await app.resources.read(trail, 'ring')) as Record<string, number[]>;
        let headX = -Infinity;
        let age = 0;
        for (let i = 0; i < heads.count; i++)
            if ((hl.flags[i]! & PARTICLE_LIFE_FLAG.alive) !== 0) {
                headX = Math.max(headX, hb.pos[4 * i]!);
                age = hl.age[i]!;
            }
        let alive = 0;
        let off = 0;
        let ahead = 0;
        for (let i = 0; i < trail.count; i++) {
            if ((tl.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
            alive++;
            off = Math.max(off, Math.hypot(tb.pos[4 * i + 1]! - 0.5, tb.pos[4 * i + 2]!));
            if (tb.pos[4 * i]! > headX + 1e-5) ahead++;
        }
        const received = ring.received![0]!;
        const want = 4 * 30 * age;
        log(
            `subemissor: ${received} recebidas em ${age.toFixed(3)} s (esperado ${want.toFixed(1)}), ${alive} vivas (esperado 60); fora da reta ${off.toExponential(2)} m, ${ahead} à frente das de origem`,
        );
        check(
            Math.abs(received - want) <= 4,
            `subemissor: ${received} recebidas (esperado ${want})`,
        );
        check(Math.abs(alive - 60) <= 4, `subemissor: ${alive} vivas (esperado 60)`);
        check(
            off <= 1e-5 && ahead === 0,
            `subemissor: rastro fora da reta (${off}) ou à frente (${ahead})`,
        );
        app.dispose();
    },
    async evento() {
        const app = await createApp(9.81);
        app.world.insert(new PlaneCollider());
        const run = (capacity: number) => {
            const drops = new ParticleSystem({ capacity: 32, onHit: 'die', events: { capacity } });
            const sparks = new ParticleSystem({ capacity: 256, collision: false });
            for (const sys of [drops, sparks])
                app.world.insert(sys.add(new PointSpriteMaterial()).add(new Transform()));
            app.world.insert(
                new ParticleSource({
                    target: drops,
                    rate: 0,
                    lifetime: 10,
                    shape: new BoxEmitterShape([0, 1, 0], [0.5, 0, 0.5], [0, 0, 0]),
                    burst: { count: 20, at: 0.1 },
                }).add(new Transform()),
            );
            app.world.insert(
                new ParticleSource({
                    target: sparks,
                    lifetime: 10,
                    shape: new EventEmitterShape(drops, { perEvent: 3, inherit: 0, spread: 0.5 }),
                }).add(new Transform()),
            );
            return { drops, sparks };
        };
        const full = run(64);
        const small = run(5);
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 90; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        for (const [name, c, want, lost] of [
            ['cheio', full, 60, 0],
            ['pequeno', small, 15, 15],
        ] as const) {
            const ring = (await app.resources.read(c.drops, 'ring')) as Record<string, number[]>;
            const sparkRing = (await app.resources.read(c.sparks, 'ring')) as Record<
                string,
                number[]
            >;
            const body = (await app.resources.read(c.sparks, 'body')) as {
                pos: number[];
                vel: number[];
            };
            const life = (await app.resources.read(c.sparks, 'life')) as {
                age: number[];
                flags: number[];
            };
            let high = 0;
            for (let i = 0; i < c.sparks.count; i++) {
                if ((life.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
                // Onde nasceu, pelo passo de Euler semi-implícito: y₀ = y − v t − g t²/2 + g t Δt/2.
                const t = life.age[i]!;
                const y0 =
                    body.pos[4 * i + 1]!
                    - body.vel[4 * i + 1]! * t
                    - 0.5 * 9.81 * t * t
                    + 0.5 * 9.81 * t * DT;
                high = Math.max(high, Math.abs(y0));
            }
            const emitted = sparkRing.emitted![0]!;
            const lostGpu = ring.event_lost![0]!;
            log(
                `evento ${name}: ${emitted} faíscas, ${lostGpu} eventos perdidos; a mais alta nasceu a ${high.toFixed(4)} m do chão`,
            );
            check(emitted === want, `evento ${name}: ${emitted} faíscas (esperado ${want})`);
            check(lostGpu === lost, `evento ${name}: ${lostGpu} perdidos (esperado ${lost})`);
            check(high <= 0.03, `evento ${name}: faísca nasceu a ${high} m do chão`);
        }
        app.dispose();
    },
    async passagem() {
        const app = await createApp(0);
        const sys = new ParticleSystem({ capacity: 4 });
        app.world.insert(sys.add(new PointSpriteMaterial()).add(new Transform()));
        app.world.insert(
            new ParticleSource({
                target: sys,
                rate: 0,
                lifetime: 100,
                shape: new PointEmitterShape([0, 0, 0], [0, 0, 0]),
                burst: { count: 1, at: 0.05 },
            }).add(new Transform()),
        );
        const ball = new RigidBody({
            shape: 'sphere',
            radius: 0.05,
            motion: 'kinematic',
            position: [-0.3, 0, 0],
        });
        app.world.insert(ball);
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 10; k++) app.step(DT);
        // Dois quadros de quatro passos: a esfera termina o primeiro em x = −0,1 e o segundo em +0,1 (a 10 cm da partícula
        // nos dois), e passa por x = 0 no segundo passo do segundo quadro.
        for (const x of [-0.1, 0.1]) {
            ball.moveTo([x, 0, 0]);
            app.step(4 * DT);
        }
        const body = (await app.resources.read(sys, 'body')) as { pos: number[]; vel: number[] };
        const life = (await app.resources.read(sys, 'life')) as { flags: number[] };
        const i = life.flags.findIndex((f) => (f & PARTICLE_LIFE_FLAG.alive) !== 0);
        const moved =
            i < 0 ? 0 : Math.hypot(body.pos[4 * i]!, body.pos[4 * i + 1]!, body.pos[4 * i + 2]!);
        log(
            `passagem: a esfera que passa entre dois fins de quadro empurrou a partícula ${(moved * 100).toFixed(2)} cm (a pose de cada passo, C18)`,
        );
        check(i >= 0, 'passagem: a partícula não nasceu');
        check(moved > 0.01, `passagem: a esfera passou sem tocar a partícula (${moved} m)`);
        app.dispose();
    },
    async quique() {
        const app = await createApp(9.81);
        app.world.insert(new PlaneCollider());
        const rubber = new MechanicalMaterial(MechanicalMaterial.RUBBER);
        app.world.insert(rubber);
        const systems = {
            borracha: new ParticleSystem({ capacity: 4, material: rubber }),
            padrao: new ParticleSystem({ capacity: 4 }),
            morre: new ParticleSystem({ capacity: 4, onHit: 'die' }),
        };
        for (const sys of Object.values(systems)) {
            app.world.insert(sys.add(new PointSpriteMaterial()).add(new Transform()));
            app.world.insert(
                new ParticleSource({
                    target: sys,
                    rate: 0,
                    lifetime: 10,
                    shape: new PointEmitterShape([0, 1, 0], [1, 0, 0]),
                    burst: { count: 1, at: 0.25 },
                }).add(new Transform()),
            );
        }
        await app.whenReady({ timeoutMs: 120_000 });
        const track: Record<string, { y: number[]; x: number[]; alive: boolean[] }> = {};
        for (const name of Object.keys(systems)) track[name] = { y: [], x: [], alive: [] };
        for (let k = 0; k < 150; k++) {
            app.step(DT);
            for (const [name, sys] of Object.entries(systems)) {
                const body = (await app.resources.read(sys, 'body')) as { pos: number[] };
                const life = (await app.resources.read(sys, 'life')) as { flags: number[] };
                const i = life.flags.findIndex((f) => (f & PARTICLE_LIFE_FLAG.alive) !== 0);
                track[name]!.alive.push(i >= 0);
                track[name]!.y.push(i >= 0 ? body.pos[4 * i + 1]! : NaN);
                track[name]!.x.push(i >= 0 ? body.pos[4 * i]! : NaN);
            }
        }
        // O primeiro contato: o quadro em que a altura volta a subir.
        const bounce = (y: number[]) => {
            let low = -1;
            for (let k = 1; k < y.length - 1; k++)
                if (y[k]! < y[k - 1]! && y[k]! <= y[k + 1]!) {
                    low = k;
                    break;
                }
            return low;
        };
        const apex = (y: number[], from: number) => {
            let top = -Infinity;
            for (let k = from; k < y.length; k++) {
                if (k > from + 1 && y[k]! < y[k - 1]! && y[k - 1]! >= top) break;
                top = Math.max(top, y[k]!);
            }
            return top;
        };
        const r = track.borracha!;
        const d = track.padrao!;
        const kr = bounce(r.y);
        const kd = bounce(d.y);
        const apexR = apex(r.y, kr);
        const apexD = apex(d.y, kd);
        const xDrift = Math.abs(r.x[kr + 10]! - r.x[kr + 2]!);
        const xFree = (d.x[kd + 10]! - d.x[kd + 2]!) / (8 * DT);
        const dies = track.morre!;
        const deadAfter = dies.alive.lastIndexOf(true);
        log(
            `quique: borracha sobe a ${apexR.toFixed(3)} m (e² = 0,64), x anda ${xDrift.toExponential(2)} m depois do contato; sem material sobe a ${apexD.toFixed(3)} m (0,09) e segue a ${xFree.toFixed(3)} m/s em x; a que morre vive até o quadro ${deadAfter} (contato da borracha no ${kr})`,
        );
        check(kr > 0 && kd > 0, 'quique: nenhum contato com o chão');
        check(Math.abs(apexR / 0.64 - 1) <= 0.05, `quique: a borracha sobe a ${apexR} m`);
        check(xDrift <= 1e-3, `quique: o atrito não parou a borracha em x (${xDrift} m)`);
        check(Math.abs(apexD / 0.09 - 1) <= 0.15, `quique: o sem material sobe a ${apexD} m`);
        check(
            Math.abs(xFree - 1) <= 1e-3,
            `quique: o sem material perdeu velocidade em x (${xFree})`,
        );
        check(deadAfter >= 0 && deadAfter <= kr + 1, `quique: a que morre viveu até ${deadAfter}`);
        app.dispose();
    },
    async rajada() {
        const app = await createApp();
        const only = new ParticleSystem({ capacity: 128, collision: false });
        const mixed = new ParticleSystem({ capacity: 512, collision: false });
        for (const sys of [only, mixed])
            app.world.insert(sys.add(new PointSpriteMaterial()).add(new Transform()));
        app.world.insert(
            new ParticleSource({
                target: only,
                rate: 0,
                lifetime: 10,
                burst: { count: 50, at: 0.5 },
            }).add(new Transform()),
        );
        app.world.insert(
            new ParticleSource({
                target: mixed,
                rate: 1 / DT,
                lifetime: 10,
                burst: { count: 20, at: 1 },
            }).add(new Transform()),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 150; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const read = async (sys: ParticleSystem) => ({
            life: (await app.resources.read(sys, 'life')) as {
                age: number[];
                seed: number[];
                flags: number[];
            },
            ring: (await app.resources.read(sys, 'ring')) as Record<string, number[]>,
        });
        const a = await read(only);
        const b = await read(mixed);
        const ages = new Set<number>();
        let aliveA = 0;
        for (let i = 0; i < only.count; i++)
            if ((a.life.flags[i]! & PARTICLE_LIFE_FLAG.alive) !== 0) {
                aliveA++;
                ages.add(a.life.age[i]!);
            }
        const seeds = new Set<number>();
        let aliveB = 0;
        for (let i = 0; i < mixed.count; i++)
            if ((b.life.flags[i]! & PARTICLE_LIFE_FLAG.alive) !== 0) {
                aliveB++;
                seeds.add(b.life.seed[i]!);
            }
        const emittedB = b.ring.emitted![0]!;
        log(
            `rajada: ${aliveA} vivas da rajada só (${ages.size} idade(s), emitidas ${a.ring.emitted![0]}); a mista com ${emittedB} emitidas, ${aliveB} vivas e ${seeds.size} índices distintos`,
        );
        check(
            aliveA === 50 && a.ring.emitted![0] === 50,
            `rajada: ${aliveA} vivas da rajada de 50`,
        );
        check(ages.size === 1, `rajada: a rajada nasceu em ${ages.size} passos`);
        check(
            emittedB >= 140 + 20 && emittedB === aliveB,
            `rajada: ${emittedB} emitidas, ${aliveB} vivas`,
        );
        check(seeds.size === aliveB, `rajada: índices repetidos (${seeds.size} de ${aliveB})`);
        app.dispose();
    },
    async formas() {
        const app = await createApp();
        const half = Math.PI / 6;
        const shapes = {
            ponto: new PointEmitterShape([0.1, 0.2, 0.3], [0, 1, 0]),
            esfera: new SphereEmitterShape(0.5, [0, 1, 0], 2),
            cone: new ConeEmitterShape([0, 0, 0], [0, 1, 0], half, 2),
            caixa: new BoxEmitterShape([1, 2, 3], [0.5, 0.25, 1], [0, 0, 1]),
        };
        const systems = Object.fromEntries(
            Object.entries(shapes).map(([name, shape]) => {
                const sys = new ParticleSystem({ capacity: 512, collision: false });
                app.world.insert(sys.add(new PointSpriteMaterial()).add(new Transform()));
                app.world.insert(
                    new ParticleSource({ target: sys, rate: 4 / DT, lifetime: 1, shape }).add(
                        new Transform(),
                    ),
                );
                return [name, sys];
            }),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 40; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        for (const [name, sys] of Object.entries(systems)) {
            const body = (await app.resources.read(sys, 'body')) as {
                pos: number[];
                vel: number[];
            };
            const life = (await app.resources.read(sys, 'life')) as {
                age: number[];
                flags: number[];
            };
            let n = 0;
            let worst = 0;
            const lo = [Infinity, Infinity, Infinity];
            const hi = [-Infinity, -Infinity, -Infinity];
            for (let i = 0; i < sys.count; i++) {
                if ((life.flags[i]! & PARTICLE_LIFE_FLAG.alive) === 0) continue;
                n++;
                const age = life.age[i]!;
                const p = [0, 1, 2].map((k) => body.pos[4 * i + k]!);
                const v = [0, 1, 2].map((k) => body.vel[4 * i + k]!);
                // Onde nasceu: a posição menos o que andou.
                const b = p.map((x, k) => x - v[k]! * age);
                let err = 0;
                if (name === 'ponto')
                    err =
                        Math.hypot(b[0]! - 0.1, b[1]! - 0.2, b[2]! - 0.3)
                        + Math.hypot(v[0]!, v[1]! - 1, v[2]!);
                else if (name === 'esfera') {
                    const d = [b[0]!, b[1]! - 1, b[2]!];
                    err = Math.abs(Math.hypot(...d) - 0.5) + Math.abs(Math.hypot(...v) - 2);
                } else if (name === 'cone') {
                    err = Math.hypot(...b) + Math.abs(Math.hypot(...v) - 2);
                    if (v[1]! / Math.hypot(...v) < Math.cos(half) - 1e-5) err += 1;
                } else {
                    const c = [1, 2, 3];
                    const h = [0.5, 0.25, 1];
                    for (let k = 0; k < 3; k++) {
                        err += Math.max(0, Math.abs(b[k]! - c[k]!) - h[k]!);
                        lo[k] = Math.min(lo[k]!, (b[k]! - c[k]!) / h[k]!);
                        hi[k] = Math.max(hi[k]!, (b[k]! - c[k]!) / h[k]!);
                    }
                    err += Math.hypot(v[0]!, v[1]!, v[2]! - 1);
                }
                worst = Math.max(worst, err);
            }
            log(`formas ${name}: ${n} vivas, erro máximo ${worst.toExponential(2)}`);
            check(n > 100, `formas ${name}: ${n} vivas`);
            check(worst <= 1e-4, `formas ${name}: erro ${worst}`);
            if (name === 'caixa')
                check(
                    lo.every((x) => x < -0.9) && hi.every((x) => x > 0.9),
                    `formas caixa: a caixa não foi coberta (${lo.join(', ')} a ${hi.join(', ')})`,
                );
        }
        app.dispose();
    },
    async regiao() {
        const app = await createApp();
        const life = 3;
        const out = new ParticleSystem({ capacity: 512, collision: false });
        const inside = new ParticleSystem({
            capacity: 512,
            collision: false,
            region: { min: [-1, -1, -1], max: [0.5, 1, 1], onExit: out },
        });
        const dies = new ParticleSystem({
            capacity: 512,
            collision: false,
            region: { min: [-1, -1, -1], max: [0.5, 1, 1] },
        });
        for (const s of [out, inside, dies]) {
            app.world.insert(s.add(new PointSpriteMaterial()).add(new Transform()));
        }
        for (const s of [inside, dies])
            app.world.insert(
                new ParticleSource({
                    target: s,
                    rate: 1 / DT,
                    lifetime: life,
                    shape: new PointEmitterShape([0, 0, 0], [1, 0, 0]),
                }).add(new Transform()),
            );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 120; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const read = async (s: ParticleSystem) => ({
            body: (await app.resources.read(s, 'body')) as { pos: number[] },
            life: (await app.resources.read(s, 'life')) as {
                age: number[];
                duration: number[];
                flags: number[];
            },
            ring: (await app.resources.read(s, 'ring')) as Record<string, number[]>,
        });
        const a = await read(inside);
        const b = await read(out);
        const c = await read(dies);
        const alive = (r: Awaited<ReturnType<typeof read>>, i: number) =>
            (r.life.flags[i]! & PARTICLE_LIFE_FLAG.alive) !== 0;
        let outsideA = 0;
        let outsideC = 0;
        let insideB = 0;
        let nA = 0;
        let nB = 0;
        let nC = 0;
        let lifeErr = 0;
        for (let i = 0; i < 512; i++) {
            if (alive(a, i)) {
                nA++;
                if (a.body.pos[4 * i]! > 0.5) outsideA++;
            }
            if (alive(c, i)) {
                nC++;
                if (c.body.pos[4 * i]! > 0.5) outsideC++;
            }
            if (alive(b, i)) {
                nB++;
                if (b.body.pos[4 * i]! <= 0.5) insideB++;
                // A vida que restava: a da fonte menos o tempo até passar da borda (0,5 s a 1 m/s), a um passo.
                lifeErr = Math.max(lifeErr, Math.abs(b.life.duration[i]! - (life - 0.5)));
            }
        }
        const received = b.ring.received![0]!;
        log(
            `regiao: ${nA} vivas dentro, ${nB} passadas (${received} recebidas), ${nC} no sistema que só mata; fora da região ${outsideA}/${outsideC}, dentro no segundo ${insideB}; erro da vida que restava ${lifeErr.toFixed(4)} s`,
        );
        check(nA > 20 && nB > 20 && nC > 20, `regiao: vivas ${nA}/${nB}/${nC}`);
        check(outsideA === 0 && outsideC === 0, `regiao: ${outsideA + outsideC} fora da região`);
        check(insideB === 0, `regiao: ${insideB} passadas ainda dentro da região`);
        check(received === nB, `regiao: ${received} recebidas, ${nB} vivas no segundo`);
        check(nC === nA, `regiao: o que só mata tem ${nC} vivas, o que passa ${nA}`);
        check(lifeErr <= 1.5 * DT, `regiao: a vida que restava erra ${lifeErr} s`);
        app.dispose();
    },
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
    async cartao() {
        const SIZE = 256;
        const app = await createApp(0, SIZE);
        const distance = 3;
        const fov = Math.PI / 4;
        app.world.insert(
            new Camera({ fov, aspect: 1, aspectMode: 'fixed', near: 0.05, far: 20 }).add(
                new Transform({
                    position: [0, 0, distance, 1],
                    rotation: Transform.lookRotation([0, 0, distance], [0, 0, 0]),
                }),
            ),
        );
        app.world.insert(
            new DirectionalLight({ direction: [0, 0, -1, 0], color: [1, 1, 1, 1], intensity: 3 }),
        );
        const half = 0.2;
        const cards = new ParticleSystem({
            capacity: 2,
            whenFull: 'wait',
            collision: false,
            attributes: { size: 'f32', rotation: 'f32' },
        });
        app.world.insert(
            cards
                .add(new ParticleBillboardMaterial({ color: [1, 0, 0, 1], aspect: 2, cutoff: 0 }))
                .add(new Transform()),
        );
        app.world.insert(
            new ParticleSource({ target: cards, rate: 1 / DT, lifetime: 1000 })
                .add(new Transform())
                .add(new EmitFunction({ code: EMIT_CARDS })),
        );
        const graph = new ParticleSystem({ capacity: 1, whenFull: 'wait', collision: false });
        app.world.insert(
            graph
                .add(new ParticleBillboardMaterial({ color: [0, 1, 0, 1], radius: half }))
                .add(new MaterialFunction({ code: CARD_CHECKER }))
                .add(new Transform()),
        );
        app.world.insert(
            new ParticleSource({ target: graph, rate: 1 / DT, lifetime: 1000 })
                .add(new Transform())
                .add(new EmitFunction({ code: EMIT_CARD_RIGHT })),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 40; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        // O quadro é lido no mesmo turno em que foi apresentado (depois, o canvas já foi entregue à página).
        app.step(DT);
        const image = capture(app.canvas as HTMLCanvasElement);
        // Pixels por metro no plano dos cartões (a altura da imagem cobre 2 · distância · tan(fov / 2)).
        const scale = SIZE / (2 * distance * Math.tan(fov / 2));
        const tall = 2 * half * scale;
        // O vermelho e o verde dos cartões dominam (o fundo é o céu, azulado).
        const red = (r: number, g: number, b: number): boolean =>
            r > 60 && r > 1.3 * g && r > 1.3 * b;
        const green = (r: number, g: number, b: number): boolean =>
            g > 60 && g > 1.3 * r && g > 1.3 * b;
        // As três faixas da imagem: os centros a 0,8 m um do outro; o deitado acaba a 0,4 m do centro da imagem e o
        // girado a 0,2 m — a divisa fica a 0,3 m.
        const third = Math.round(0.3 * scale);
        const mid = SIZE / 2;
        const flat = boxOf(image, 0, mid - third, red);
        const turned = boxOf(image, mid - third, mid + third, red);
        const cut = boxOf(image, mid + third, SIZE, green);
        const dims = (b: ReturnType<typeof boxOf>): [number, number] => [
            b.right - b.left + 1,
            b.bottom - b.top + 1,
        ];
        const [fw, fh] = dims(flat);
        const [tw, th] = dims(turned);
        const [cw, ch] = dims(cut);
        const fill = cut.count / Math.max(cw * ch, 1);
        // O centro da casa (0, 0) do xadrez (em cima à esquerda) e o da vizinha à direita.
        const cellAt = (cx: number, cy: number): boolean => {
            const x = Math.round(cut.left + ((cx + 0.5) * cw) / 4);
            const y = Math.round(cut.top + ((cy + 0.5) * ch) / 4);
            const k = (y * image.width + x) * 4;
            return green(image.data[k]!, image.data[k + 1]!, image.data[k + 2]!);
        };
        // A caixa do xadrez perde as casas vazias dos cantos só na diagonal: a linha de cima e a coluna da esquerda têm
        // casas cheias, então a caixa é a do cartão.
        log(
            `cartao: deitado ${fw} × ${fh} px, girado ${tw} × ${th} px (altura esperada ${tall.toFixed(1)} px); com grafo ${cw} × ${ch} px, ${(fill * 100).toFixed(1)} % cheio; casa (0, 0) ${cellAt(0, 0) ? 'cheia' : 'vazia'}, casa (1, 0) ${cellAt(1, 0) ? 'cheia' : 'vazia'}`,
        );
        check(
            flat.count > 0 && turned.count > 0 && cut.count > 0,
            'cartao: um cartão não foi desenhado',
        );
        check(Math.abs(fw / fh - 2) < 0.2, `cartao: deitado com razão ${(fw / fh).toFixed(2)} ≠ 2`);
        check(
            Math.abs(fh - tall) <= 3,
            `cartao: deitado com ${fh} px de altura ≠ ${tall.toFixed(1)}`,
        );
        check(
            Math.abs(tw / th - 0.5) < 0.05,
            `cartao: girado com razão ${(tw / th).toFixed(2)} ≠ 0,5`,
        );
        check(
            Math.abs(cw - tall) <= 3 && Math.abs(ch - tall) <= 3,
            `cartao: com grafo ${cw} × ${ch} px ≠ ${tall.toFixed(1)}`,
        );
        check(Math.abs(fill - 0.5) < 0.08, `cartao: ${(fill * 100).toFixed(1)} % cheio ≠ 50 %`);
        check(!cellAt(0, 0), 'cartao: a casa de cima à esquerda devia estar recortada');
        check(cellAt(1, 0), 'cartao: a casa à direita dela devia estar cheia');
        app.dispose();
    },
    async idade() {
        const SIZE = 256;
        // Com 4 amostras por pixel: a borda do sprite que cresce fica nítida (o temporal a borra de um quadro ao outro).
        const app = await createApp(0, SIZE, true);
        const distance = 3;
        const fov = Math.PI / 4;
        app.world.insert(
            new Camera({ fov, aspect: 1, aspectMode: 'fixed', near: 0.05, far: 20 }).add(
                new Transform({
                    position: [0, 0, distance, 1],
                    rotation: Transform.lookRotation([0, 0, distance], [0, 0, 0]),
                }),
            ),
        );
        app.world.insert(
            new DirectionalLight({ direction: [0, 0, -1, 0], color: [1, 1, 1, 1], intensity: 3 }),
        );
        const s = new ParticleSystem({
            capacity: 2,
            whenFull: 'wait',
            collision: false,
            attributes: { color: 'vec4f', size: 'f32' },
        });
        app.world.insert(
            s
                .add(new PointSpriteMaterial())
                .add(new Transform())
                .add(new UpdateFunction({ code: UPDATE_AGES })),
        );
        app.world.insert(
            new ParticleSource({ target: s, rate: 1, lifetime: 1000 })
                .add(new Transform())
                .add(new EmitFunction({ code: EMIT_AGES })),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 200; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        const life = (await app.resources.read(s, 'life')) as { age: number[]; flags: number[] };
        // O quadro é lido no mesmo turno em que foi apresentado (mais um passo: as idades andam `DT`).
        app.step(DT);
        const image = capture(app.canvas as HTMLCanvasElement);
        const scale = SIZE / (2 * distance * Math.tan(fov / 2));
        // O sprite contra o fundo (o céu, lido no canto da imagem): o pixel que difere dele.
        const sky = [image.data[0]!, image.data[1]!, image.data[2]!];
        const sprite = (r: number, g: number, b: number): boolean =>
            Math.abs(r - sky[0]!) + Math.abs(g - sky[1]!) + Math.abs(b - sky[2]!) > 24;
        const out: string[] = [];
        const tones: number[] = [];
        const widths: number[] = [];
        for (const i of [0, 1]) {
            const alive = (life.flags[i]! & PARTICLE_LIFE_FLAG.alive) !== 0;
            check(alive, `idade: a partícula ${i} não nasceu`);
            const age = life.age[i]! + DT;
            const expected = 2 * (0.05 + 0.1 * age) * scale;
            const box = boxOf(image, i === 0 ? 0 : SIZE / 2, i === 0 ? SIZE / 2 : SIZE, sprite);
            const width = box.right - box.left + 1;
            const height = box.bottom - box.top + 1;
            // A cor no centro do sprite: a fração de verde.
            const k =
                (Math.round((box.top + box.bottom) / 2) * SIZE
                    + Math.round((box.left + box.right) / 2))
                * 4;
            const tone = image.data[k + 1]! / Math.max(image.data[k]! + image.data[k + 1]!, 1);
            tones.push(tone);
            widths.push(width);
            out.push(
                `a de ${age.toFixed(2)} s com ${width} × ${height} px (esperado ${expected.toFixed(1)}) e ${(tone * 100).toFixed(0)} % de verde`,
            );
            check(
                Math.abs(width - expected) <= 3 && Math.abs(height - expected) <= 3,
                `idade: a partícula de ${age.toFixed(2)} s com ${width} × ${height} px ≠ ${expected.toFixed(1)}`,
            );
        }
        log(`idade: ${out.join('; ')}`);
        check(widths[0]! > widths[1]! + 10, 'idade: a mais velha não é maior');
        // A mais velha é mais verde (a cor na tela passa pela curva da apresentação: vale a ordem, com folga).
        check(
            tones[0]! > tones[1]! + 0.03,
            `idade: a cor não segue a idade (verde ${tones.map((t) => t.toFixed(2)).join(' e ')})`,
        );
        app.dispose();
    },
    async malhaInstanciada() {
        const SIZE = 256;
        const app = await createApp(0, SIZE, true);
        const distance = 3;
        const fov = Math.PI / 4;
        const side = 0.3;
        app.world.insert(
            new Camera({ fov, aspect: 1, aspectMode: 'fixed', near: 0.05, far: 20 }).add(
                new Transform({
                    position: [0, 0, distance, 1],
                    rotation: Transform.lookRotation([0, 0, distance], [0, 0, 0]),
                }),
            ),
        );
        app.world.insert(
            new DirectionalLight({ direction: [0, 0, -1, 0], color: [1, 1, 1, 1], intensity: 3 }),
        );
        // A malha empresta os vértices: entra na cena sozinha, sem material nem transformação.
        const cube = new BoxGeometry({ size: [1, 1, 1] });
        app.world.insert(cube);
        const s = new ParticleSystem({
            capacity: 2,
            whenFull: 'wait',
            collision: false,
            attributes: { rotation: 'f32' },
        });
        app.world.insert(
            s
                .add(
                    new ParticleMeshMaterial({
                        geometry: cube,
                        color: [1, 0.2, 0.2, 1],
                        radius: side,
                    }),
                )
                .add(new Transform()),
        );
        app.world.insert(
            new ParticleSource({ target: s, rate: 1 / DT, lifetime: 1000 })
                .add(new Transform())
                .add(new EmitFunction({ code: EMIT_CUBES })),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 40; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        // O quadro é lido no mesmo turno em que foi apresentado.
        app.step(DT);
        const image = capture(app.canvas as HTMLCanvasElement);
        const sky = [image.data[0]!, image.data[1]!, image.data[2]!];
        const mesh = (r: number, g: number, b: number): boolean =>
            Math.abs(r - sky[0]!) + Math.abs(g - sky[1]!) + Math.abs(b - sky[2]!) > 24;
        const scale = SIZE / (2 * distance * Math.tan(fov / 2));
        // Em perspectiva, o primeiro cubo está 0,5 m à esquerda do eixo da câmera: a borda esquerda é a da face da
        // frente (meio lado mais perto) e a direita, a aresta de trás da face lateral que a câmera vê (meio lado mais
        // longe). A diagonal do segundo passa pelo centro dele.
        const h = side / 2;
        const front =
            scale
            * (((0.5 + h) * distance) / (distance - h) - ((0.5 - h) * distance) / (distance + h));
        const diagonal = side * Math.SQRT2 * scale;
        const boxes = [boxOf(image, 0, SIZE / 2, mesh), boxOf(image, SIZE / 2, SIZE, mesh)];
        const widths = boxes.map((b) => b.right - b.left + 1);
        const red = boxes.map((b) => {
            const k =
                (Math.round((b.top + b.bottom) / 2) * SIZE + Math.round((b.left + b.right) / 2 - 4))
                * 4;
            return image.data[k]!;
        });
        log(
            `malhaInstanciada: o cubo de frente com ${widths[0]} px de largura (esperado ${front.toFixed(1)}) e vermelho ${red[0]}; o girado de 45° com ${widths[1]} px (esperado ${diagonal.toFixed(1)}) e vermelho ${red[1]}`,
        );
        check(
            boxes[0]!.count > 0 && boxes[1]!.count > 0,
            'malhaInstanciada: um cubo não foi desenhado',
        );
        check(
            Math.abs(widths[0]! - front) <= 3,
            `malhaInstanciada: o cubo de frente com ${widths[0]} px ≠ ${front.toFixed(1)}`,
        );
        check(
            Math.abs(widths[1]! - diagonal) <= 3,
            `malhaInstanciada: o cubo girado com ${widths[1]} px ≠ ${diagonal.toFixed(1)}`,
        );
        check(
            red[0]! > red[1]! + 8,
            `malhaInstanciada: a face de frente para a luz (${red[0]}) não é mais clara que a de 45° (${red[1]})`,
        );
        app.dispose();
    },
    async rastro() {
        // Na origem e a 10⁷ m dela, com a partícula nascendo 0,25 m antes da fronteira do bloco 9766 (10 000 384 m) e
        // atravessando-a: a fita não quebra na travessia.
        await trailRun('na origem', 0);
        await trailRun('na fronteira de bloco', 9766 * 1024 + 0.75);
    },
};

/** O caso `rastro` com a cena em torno de `x0` (a partícula nasce em `x0 − 1` e anda em +x). */
async function trailRun(where: string, x0: number): Promise<void> {
    {
        const SIZE = 256;
        const app = await createApp(0, SIZE, true);
        const distance = 3;
        const fov = Math.PI / 4;
        const half = 0.05;
        const duration = 0.5;
        app.world.insert(
            new Camera({ fov, aspect: 1, aspectMode: 'fixed', near: 0.05, far: 20 }).add(
                new Transform({
                    position: [x0, 0, distance, 1],
                    rotation: Transform.lookRotation([0, 0, distance], [0, 0, 0]),
                }),
            ),
        );
        app.world.insert(
            new DirectionalLight({ direction: [0, 0, -1, 0], color: [1, 1, 1, 1], intensity: 3 }),
        );
        const s = new ParticleSystem({ capacity: 1, whenFull: 'wait', collision: false });
        app.world.insert(
            s
                .add(
                    new ParticleTrailMaterial({
                        color: [1, 0.3, 0.1, 1],
                        radius: half,
                        duration,
                        emission: 2,
                    }),
                )
                .add(new Transform()),
        );
        app.world.insert(
            new ParticleSource({ target: s, rate: 1, lifetime: 0.8 })
                .add(new Transform({ position: [x0, 0, 0, 1] }))
                .add(new EmitFunction({ code: EMIT_RUNNER })),
        );
        await app.whenReady({ timeoutMs: 120_000 });
        const scale = SIZE / (2 * distance * Math.tan(fov / 2));
        const sky: number[] = [];
        const trail = (r: number, g: number, b: number): boolean =>
            Math.abs(r - sky[0]!) + Math.abs(g - sky[1]!) + Math.abs(b - sky[2]!) > 24;
        /** Anda `steps` passos e mede a fita: a caixa, a idade da partícula e a altura perto da cabeça e da ponta. */
        const measure = async (steps: number) => {
            for (let k = 0; k < steps; k++) {
                app.step(DT);
                await new Promise((r) => setTimeout(r, 4));
            }
            const life = (await app.resources.read(s, 'life')) as {
                age: number[];
                flags: number[];
            };
            // O quadro é lido no mesmo turno em que foi apresentado (mais um passo: a idade anda `DT`).
            app.step(DT);
            const image = capture(app.canvas as HTMLCanvasElement);
            if (sky.length === 0) sky.push(image.data[0]!, image.data[1]!, image.data[2]!);
            const box = boxOf(image, 0, SIZE, trail);
            const column = (x: number): number => {
                let n = 0;
                for (let y = 0; y < SIZE; y++) {
                    const k = (y * SIZE + x) * 4;
                    if (trail(image.data[k]!, image.data[k + 1]!, image.data[k + 2]!)) n++;
                }
                return n;
            };
            return {
                alive: (life.flags[0]! & PARTICLE_LIFE_FLAG.alive) !== 0,
                age: life.age[0]! + DT,
                box,
                head: column(box.right - 2),
                tail: column(box.left + 4),
            };
        };
        // A primeira partícula nasce em 1 s; a segunda, em 2 s (a primeira morreu aos 1,8 s, em x = −0,2).
        const out: string[] = [];
        for (const [name, steps] of [
            ['a primeira', 100],
            ['a renascida', 50],
        ] as const) {
            const m = await measure(steps);
            check(m.alive, `rastro ${where}: ${name} não está viva`);
            const head = SIZE / 2 + (-1 + m.age) * scale;
            const length = Math.min(m.age, duration) * scale;
            const width = m.box.right - m.box.left + 1;
            out.push(
                `${name} (${m.age.toFixed(2)} s): a cabeça em ${m.box.right} px (esperado ${head.toFixed(1)}), a fita com ${width} px (esperado ${length.toFixed(1)}), ${m.head} px de altura na cabeça (esperado ${(2 * half * scale).toFixed(1)}) e ${m.tail} na ponta`,
            );
            check(m.box.count > 0, `rastro ${where}: ${name} sem fita`);
            // À frente da cabeça não há nada: o renascimento não risca do lugar onde a anterior morreu.
            check(
                Math.abs(m.box.right - head) <= 4,
                `rastro ${where}: ${name} com a cabeça em ${m.box.right} px ≠ ${head.toFixed(1)}`,
            );
            check(
                Math.abs(width - length) <= 6,
                `rastro ${where}: ${name} com ${width} px de fita ≠ ${length.toFixed(1)}`,
            );
            check(
                Math.abs(m.head - 2 * half * scale) <= 3,
                `rastro ${where}: ${name} com ${m.head} px de altura na cabeça ≠ ${(2 * half * scale).toFixed(1)}`,
            );
            check(
                m.tail < m.head - 3,
                `rastro ${where}: ${name} não afina (${m.tail} px na ponta)`,
            );
        }
        log(`rastro ${where}: ${out.join('; ')}`);
        app.dispose();
    }
}

const moreCases: Record<string, () => Promise<void>> = {
    async sombra() {
        const SIZE = 256;
        const app = await createApp(0, SIZE);
        const eye = [0, 2.5, 3] as const;
        const fov = Math.PI / 4;
        app.world.insert(
            new Camera({ fov, aspect: 1, aspectMode: 'fixed', near: 0.05, far: 30 }).add(
                new Transform({
                    position: [...eye, 1],
                    rotation: Transform.lookRotation([...eye], [0, 0, 0]),
                }),
            ),
        );
        app.world.insert(
            new DirectionalLight({
                direction: [0, -1, 0, 0],
                color: [1, 1, 1, 1],
                intensity: 3,
                castShadow: true,
            }),
        );
        const floor = new PlaneGeometry({ size: [8, 8] });
        floor.add(
            new StandardMaterial({ albedo: [0.6, 0.6, 0.6, 1], roughness: 0.9, metallic: 0 }),
        );
        floor.add(new Transform());
        app.world.insert(floor);
        const cube = new BoxGeometry({ size: [1, 1, 1] });
        app.world.insert(cube);
        const quiet = new ParticleBillboardMaterial({ color: [0.2, 1, 0.2, 1], radius: 0.25 });
        quiet.castsShadow = false;
        const spots = [
            [
                'a malha',
                -0.8,
                0,
                new ParticleMeshMaterial({ geometry: cube, color: [1, 0.2, 0.2, 1], radius: 0.4 }),
            ],
            [
                'o cartão',
                0.8,
                0,
                new ParticleBillboardMaterial({ color: [0.2, 0.2, 1, 1], radius: 0.25 }),
            ],
            ['o cartão sem sombra', 0, -1.4, quiet],
        ] as const;
        for (const [, x, z, material] of spots) {
            const s = new ParticleSystem({ capacity: 1, whenFull: 'wait', collision: false });
            app.world.insert(s.add(material).add(new Transform()));
            app.world.insert(
                new ParticleSource({ target: s, rate: 1 / DT, lifetime: 1000 })
                    .add(new Transform())
                    .add(
                        new EmitFunction({
                            code: EMIT_ABOVE,
                            params: { x: 'f32', z: 'f32' },
                            values: { x, z },
                        }),
                    ),
            );
        }
        await app.whenReady({ timeoutMs: 120_000 });
        for (let k = 0; k < 60; k++) {
            app.step(DT);
            await new Promise((r) => setTimeout(r, 4));
        }
        // O quadro é lido no mesmo turno em que foi apresentado.
        app.step(DT);
        const image = capture(app.canvas as HTMLCanvasElement);
        // O pixel de um ponto do chão, pela câmera (olhando para a origem, y para cima).
        const len = Math.hypot(...eye);
        const forward = eye.map((v) => -v / len);
        const right = [-forward[2]!, 0, forward[0]!].map(
            (v) => v / Math.hypot(forward[0]!, forward[2]!),
        );
        const up = [
            right[1]! * forward[2]! - right[2]! * forward[1]!,
            right[2]! * forward[0]! - right[0]! * forward[2]!,
            right[0]! * forward[1]! - right[1]! * forward[0]!,
        ];
        const brightness = (x: number, z: number): number => {
            const d = [x - eye[0], -eye[1], z - eye[2]];
            const dot = (a: readonly number[]): number =>
                a[0]! * d[0]! + a[1]! * d[1]! + a[2]! * d[2]!;
            const depth = dot(forward);
            const px = Math.round((dot(right) / depth / Math.tan(fov / 2) / 2 + 0.5) * SIZE);
            const py = Math.round((0.5 - dot(up) / depth / Math.tan(fov / 2) / 2) * SIZE);
            let sum = 0;
            for (let y = py - 1; y <= py + 1; y++)
                for (let xx = px - 1; xx <= px + 1; xx++) {
                    const k = (y * SIZE + xx) * 4;
                    sum += image.data[k]! + image.data[k + 1]! + image.data[k + 2]!;
                }
            return sum / 9;
        };
        const lit = brightness(0, 0);
        const out: string[] = [];
        for (const [name, x, z, material] of spots) {
            const ratio = brightness(x, z) / lit;
            out.push(`${name} ${(ratio * 100).toFixed(0)} %`);
            if (material.castsShadow)
                check(
                    ratio < 0.75,
                    `sombra: o chão sob ${name} com ${(ratio * 100).toFixed(0)} % do brilho`,
                );
            else
                check(
                    ratio > 0.9,
                    `sombra: o chão sob ${name} com ${(ratio * 100).toFixed(0)} % do brilho`,
                );
        }
        log(
            `sombra: o brilho do chão debaixo de cada partícula sobre o do chão ao lado — ${out.join(', ')}`,
        );
        app.dispose();
    },
    async transparencia() {
        const front = await overlapOf(1);
        const back = await overlapOf(-1);
        const text = (c: readonly number[]): string => c.map((v) => v.toFixed(0)).join(', ');
        log(
            `transparencia: a sobreposição vista de frente (${text(front)}) e de trás (${text(back)}) — vermelho/azul ${(front[0] / front[2]).toFixed(2)} e ${(back[0] / back[2]).toFixed(2)}`,
        );
        // Sem a ordenação, a ordem do nascimento valeria nas duas vistas e uma das razões cairia do outro lado de 1.
        check(
            front[0] > 1.05 * front[2],
            `transparencia: de frente o vermelho (${front[0].toFixed(0)}) não domina o azul (${front[2].toFixed(0)})`,
        );
        check(
            back[2] > 1.05 * back[0],
            `transparencia: de trás o azul (${back[2].toFixed(0)}) não domina o vermelho (${back[0].toFixed(0)})`,
        );
        // Os dois aparecem na sobreposição: o de trás não some (o canal dele acima do fundo sozinho não é medido aqui;
        // basta não estar em zero) e nada satura.
        check(
            front[2] > 20 && back[0] > 20 && Math.max(...front, ...back) < 250,
            `transparencia: um dos cartões não aparece na sobreposição ou a cor saturou`,
        );
    },
    async ponderada() {
        // Os mesmos dois cartões com o orçamento da ordenação em zero: os dois pela mistura ponderada.
        const front = await overlapOf(1, 0);
        const back = await overlapOf(-1, 0);
        const sorted = await overlapOf(1);
        // Com 4 amostras por pixel (os alvos da mistura com as amostras da cena e os resolvidos deles).
        const multisampled = await overlapOf(1, 0, true);
        const sortedMultisampled = await overlapOf(1, undefined, true);
        const text = (c: readonly number[]): string => c.map((v) => v.toFixed(0)).join(', ');
        const gap = (a: readonly number[], b: readonly number[]): number =>
            Math.max(...a.map((v, k) => Math.abs(v - b[k]!))) / 255;
        const views = gap(front, back);
        const order = gap(front, sorted);
        log(
            `ponderada: a sobreposição vista de frente (${text(front)}) e de trás (${text(back)}) — diferença entre as vistas ${(views * 100).toFixed(1)} %; contra a ordenada de frente (${text(sorted)}): ${(order * 100).toFixed(1)} %`,
        );
        // Os dois cartões aparecem, e a mistura não depende de quem está na frente (a 0,4 m um do outro, a 3 m da
        // câmera, os pesos são iguais): as duas vistas dão a mesma cor.
        check(
            front[0] > 20 && front[2] > 20,
            'ponderada: um dos cartões não aparece na sobreposição',
        );
        check(views < 0.03, `ponderada: as vistas diferem em ${(views * 100).toFixed(1)} %`);
        // Contra a ordenada (o limiar publicado da T039): a ponderada troca a ordem pela média.
        check(order < PONDERADA_GAP, `ponderada: ${(order * 100).toFixed(1)} % da ordenada`);
        const samples = gap(multisampled, sortedMultisampled);
        log(
            `ponderada com 4 amostras: (${text(multisampled)}) contra a ordenada (${text(sortedMultisampled)}): ${(samples * 100).toFixed(1)} %`,
        );
        check(
            multisampled[0] > 20 && multisampled[2] > 20 && samples < PONDERADA_GAP,
            `ponderada com 4 amostras: ${(samples * 100).toFixed(1)} % da ordenada`,
        );
    },
};

async function main(): Promise<void> {
    for (const [name, run] of Object.entries({ ...cases, ...moreCases })) {
        if (only !== null && !only.split('.').includes(name)) continue;
        await run();
    }
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('PARTICLEEFFECTS SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
});
