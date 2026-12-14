// Spec 045, fase E — Smoke dos tipos de corpo pelo vocabulário do tipo (US1, SC-001, FR-001, FR-002, FR-013).
//
// Pelo caminho de autoria; cena em `support/bodyTypeScenes.ts`.
//   - cada-tipo (SC-001): um tecido preso por dois cantos, uma corda presa numa ponta, um cubo de gelatina em
//     tetraedros, um volume de areia, um de água, uma caixa de madeira e um braço articulado — nenhum cita algoritmo —
//     simulam 2 s e são desenhados: o tecido cede no meio, a corda pende, a gelatina e a caixa pousam no chão, a areia e
//     a água descem e a água se espalha, o elo da ponta do braço cai e balança; cada tipo aparece na imagem na cor dele;
//     nenhum valor não finito.
//   - solver-trocado (FR-002): o mesmo cubo elástico, com o mesmo material, no FEM, no XPBD (as arestas e os volumes dos tetraedros)
//     e no MPM (o mesmo volume em pontos): assentado, o centro de massa a menos de 5 cm (25 % do lado) do do FEM; a
//     mesma água no PBF, no SPH e no MPM: assentada, o centro de massa a menos de 25 % do que o volume dela dá na área
//     útil do tanque (a folga junto aos sólidos fixos é a de cada solver: nenhuma no PBF e no SPH, meia célula no MPM).
//   - caminho-cru (FR-013): um fluido e um corpo rígido criados por esquema e dados caem.
//   - longe: a cena de cada tipo a ~10^6 m da origem (múltiplo do bloco de 1024 m), motor contra motor: as posições
//     depois de 1 s, menos o deslocamento, a menos de 1 mm das da origem.
//
// `--query case=<nome>` roda um caso só.
// Para rodar: `npm run smoke -- bodyTypes --headless --timeout 600`. Resultado: `BODYTYPES SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    fillPositions,
    MechanicalMaterial,
    Camera,
    createScene,
    DirectionalLight,
    FluidBody,
    PBFSchema,
    LCPSchema,
    RigidBody,
    Rod,
    SoftBody,
    Transform,
} from 'clayflow/web';
import type { Entity } from 'clayflow/web';
import {
    add,
    cubeMesh,
    stage,
    TYPE_COLORS,
    typeScene,
    type TypeName,
    type TypeScene,
    type Vec3,
} from './support/bodyTypeScenes';

const WIDTH = 640;
const HEIGHT = 360;
const failures: string[] = [];

function log(msg: string): void {
    console.log(`[bodyTypes] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

async function open(): Promise<{ app: Application; canvas: HTMLCanvasElement; close: () => void }> {
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    document.body.appendChild(canvas);
    const app = await Application.create({
        antialias: 'msaa',
        canvas,
        scene: createScene(),
        autoResize: false,
        captureErrors: true,
    });
    app.events.on('engineError', (e) => failures.push(`engineError: ${e.stage}: ${e.message}`));
    return {
        app,
        canvas,
        close: () => {
            app.dispose();
            canvas.remove();
        },
    };
}

async function steps(app: Application, frames: number): Promise<void> {
    for (let i = 0; i < frames; i++) {
        app.step(1 / 60);
        if (i % 20 === 19) await new Promise((r) => setTimeout(r, 0));
    }
}

/** As posições de um corpo (absolutas, `x, y, z` por ponto) lidas da GPU. */
async function pointsOf(app: Application, body: Entity<object>): Promise<Vec3[]> {
    const data = (await app.resources.read(body as never)) as
        | { pos?: ArrayLike<number> }
        | undefined;
    const pos = data?.pos ?? [];
    const out: Vec3[] = [];
    for (let i = 0; i + 3 < pos.length; i += 4) out.push([pos[i]!, pos[i + 1]!, pos[i + 2]!]);
    return out;
}

const finite = (p: readonly Vec3[]): boolean => p.every((v) => v.every(Number.isFinite));
const meanOf = (p: readonly Vec3[], axis: number): number =>
    p.reduce((s, v) => s + v[axis]!, 0) / Math.max(1, p.length);
const minOf = (p: readonly Vec3[], axis: number): number => Math.min(...p.map((v) => v[axis]!));
const maxOf = (p: readonly Vec3[], axis: number): number => Math.max(...p.map((v) => v[axis]!));

/** A câmera de frente para a fila de corpos e a luz. */
function view(app: Application): void {
    app.world.insert(
        new Camera({
            fov: Math.PI / 4,
            aspect: WIDTH / HEIGHT,
            aspectMode: 'fixed',
            near: 0.05,
            far: 30,
        }).add(
            new Transform({
                position: [0, 1.4, 5.2, 1],
                rotation: Transform.lookRotation([0, 1.4, 5.2], [0, 0.4, 0]),
            }),
        ),
    );
    app.world.insert(
        new DirectionalLight({
            direction: [-0.3, -1, -0.5, 0],
            color: [1, 1, 1, 1],
            intensity: 1.5,
        }),
    );
}

/** O matiz (graus) e a saturação de uma cor (0–1). */
function hueOf(c: readonly number[]): { hue: number; saturation: number } {
    const top = Math.max(...c);
    const low = Math.min(...c);
    const d = top - low;
    if (top <= 0 || d <= 0) return { hue: 0, saturation: 0 };
    const [r, g, b] = c as [number, number, number];
    let h = top === r ? ((g - b) / d) % 6 : top === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
    return { hue: h < 0 ? h + 360 : h, saturation: d / top };
}

/**
 * Os pixels de cada cor de tipo na imagem, pelo matiz (a luz e o céu mudam o brilho e um pouco a cor dos corpos
 * iluminados; o matiz muda menos): saturação de ao menos 0,5 e o matiz a menos de 25° do da cor do tipo.
 */
function colorPixels(img: ImageData): Record<TypeName, number> {
    const out = Object.fromEntries(Object.keys(TYPE_COLORS).map((k) => [k, 0])) as Record<
        TypeName,
        number
    >;
    const want = (Object.entries(TYPE_COLORS) as [TypeName, readonly number[]][]).map(
        ([name, color]) => [name, hueOf(color).hue] as const,
    );
    for (let i = 0; i < img.data.length; i += 4) {
        const c = [img.data[i]! / 255, img.data[i + 1]! / 255, img.data[i + 2]! / 255];
        if (Math.max(...c) < 0.2) continue;
        const { hue, saturation } = hueOf(c);
        if (saturation < 0.5) continue;
        for (const [name, h] of want) {
            const gap = Math.abs(((hue - h + 540) % 360) - 180);
            if (gap < 25) {
                out[name]++;
                break;
            }
        }
    }
    return out;
}

async function caseEachType(): Promise<void> {
    const { app, canvas, close } = await open();
    view(app);
    const physics = stage(app, [0, 0, 0]);
    const s: TypeScene = typeScene(app, [0, 0, 0], physics);
    await app.whenReady({ timeoutMs: 180_000 });
    const before = {
        agua: await pointsOf(app, s.agua),
        braco: await pointsOf(app, s.braco.links[2]!),
    };
    await steps(app, 120);
    const tecido = await pointsOf(app, s.tecido);
    const corda = await pointsOf(app, s.corda);
    const gelatina = await pointsOf(app, s.gelatina);
    const areia = await pointsOf(app, s.areia);
    const agua = await pointsOf(app, s.agua);
    const caixa = await pointsOf(app, s.caixa);
    const braco = await pointsOf(app, s.braco.links[2]!);
    const middle = tecido[6 + 13 * 6]!;
    const spreadBefore = maxOf(before.agua, 0) - minOf(before.agua, 0);
    const spreadAfter = maxOf(agua, 0) - minOf(agua, 0);
    log(
        `cada-tipo: o meio do tecido a ${(middle[1] * 100).toFixed(1)} cm (os cantos presos a 100); a ponta da corda a ${(corda[15]![1] * 100).toFixed(1)} cm; a gelatina de ${(minOf(gelatina, 1) * 100).toFixed(1)} a ${(maxOf(gelatina, 1) * 100).toFixed(1)} cm; a areia até ${(maxOf(areia, 1) * 100).toFixed(1)} cm; a água de ${(spreadBefore * 100).toFixed(0)} a ${(spreadAfter * 100).toFixed(0)} cm de largura; a caixa a ${(caixa[0]![1] * 100).toFixed(1)} cm; o elo da ponta do braço andou ${(Math.hypot(...braco[0]!.map((v, k) => v - before.braco[0]![k]!)) * 100).toFixed(1)} cm`,
    );
    for (const [name, p] of Object.entries({ tecido, corda, gelatina, areia, agua, caixa, braco }))
        check(finite(p) && p.length > 0, `cada-tipo: ${name} com posição não finita ou vazia`);
    check(
        middle[1] < 0.97,
        `cada-tipo: o tecido não cedeu (meio a ${(middle[1] * 100).toFixed(1)} cm)`,
    );
    check(
        corda[15]![1] < 0.7,
        `cada-tipo: a corda não pendeu (ponta a ${(corda[15]![1] * 100).toFixed(1)} cm)`,
    );
    check(
        minOf(gelatina, 1) > -0.03 && maxOf(gelatina, 1) < 0.3,
        'cada-tipo: a gelatina não pousou no chão',
    );
    check(
        maxOf(areia, 1) < 0.35 && minOf(areia, 1) > -0.03,
        'cada-tipo: a areia não desceu ao chão',
    );
    check(spreadAfter > spreadBefore * 1.3, 'cada-tipo: a água não se espalhou');
    check(
        Math.abs(caixa[0]![1] - 0.1) < 0.02,
        `cada-tipo: a caixa não pousou (${(caixa[0]![1] * 100).toFixed(1)} cm)`,
    );
    check(
        Math.hypot(...braco[0]!.map((v, k) => v - before.braco[0]![k]!)) > 0.05,
        'cada-tipo: o elo da ponta do braço não se moveu',
    );
    // O desenho: cada tipo na cor dele — um quadro a mais e a captura logo depois dele (a tela do WebGPU é apresentada e
    // limpa; depois das leituras de volta ela já não tem o quadro).
    const ctx = new OffscreenCanvas(WIDTH, HEIGHT).getContext('2d', { willReadFrequently: true });
    if (ctx === null) throw new Error('canvas 2D indisponível');
    app.step(1 / 60);
    ctx.drawImage(canvas, 0, 0);
    const pixels = colorPixels(ctx.getImageData(0, 0, WIDTH, HEIGHT));
    log(
        `cada-tipo: pixels por tipo na imagem — ${Object.entries(pixels)
            .map(([k, v]) => `${k} ${v}`)
            .join(', ')}`,
    );
    for (const [name, count] of Object.entries(pixels))
        check(count >= 20, `cada-tipo: ${name} não aparece na imagem (${count} pixels)`);
    close();
}

/** O espaçamento do caso `solver-trocado` (m): o MPM resolve o corpo de 20 a 24 cm em 5 ou 6 células (a célula é o
 * dobro do espaçamento; a 4 cm, em 3, o líquido mal desce). */
const SWAP_SPACING = 0.02;
/** A largura de dentro do tanque da água (m). */
const TANK_INNER = 0.4;

/** A altura do centro de massa e o número de pontos depois de assentar, de um corpo montado por `build` num chão. */
async function settled(
    build: (app: Application, physics: ReturnType<typeof stage>) => Entity<object>,
): Promise<{ com: number; count: number; points: Vec3[] }> {
    const { app, close } = await open();
    const physics = stage(app, [0, 0, 0], SWAP_SPACING);
    const body = build(app, physics);
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 150);
    const p = await pointsOf(app, body);
    close();
    check(finite(p), 'solver-trocado: posição não finita');
    return { com: meanOf(p, 1), count: p.length, points: p };
}

async function caseSolverSwap(): Promise<void> {
    // O cubo elástico de 20 cm, solto de 10 cm.
    const jelly = cubeMesh(4, 0.05, [-0.1, 0.1, -0.1]);
    const elastic: Record<string, number> = {};
    for (const solver of ['FEM', 'XPBD', 'MPM'] as const) {
        const r = await settled((app, physics) => {
            // O mesmo material nos três: sem ele, cada solver tem o seu padrão (a gelatina do FEM, a aresta inextensível
            // do XPBD, o módulo do domínio no MPM) e não seria o mesmo corpo.
            const material = new MechanicalMaterial({ density: 1000, youngModulus: 1e5 });
            app.world.insert(material);
            // No FEM e no XPBD os mesmos tetraedros (no XPBD, as arestas deles e um volume por tetraedro).
            const body =
                solver === 'FEM' || solver === 'XPBD'
                    ? new SoftBody({ solver, ...jelly, material })
                    : // No MPM, o mesmo volume em pontos materiais no espaçamento do domínio.
                      new SoftBody({
                          solver,
                          position: fillPositions({
                              shape: {
                                  box: { center: [0, 0.2, 0], halfExtents: [0.1, 0.1, 0.1] },
                              },
                              physics,
                          }),
                          material,
                      });
            app.world.insert(body);
            return body;
        });
        elastic[solver] = r.com;
    }
    // A água: um volume de 24 cm de lado, solto de 5 cm, num tanque de 40 cm de dentro.
    const liquid: Record<string, { com: number; expected: number }> = {};
    for (const solver of ['PBF', 'SPH', 'MPM'] as const) {
        const r = await settled((app, physics) => {
            for (const [x, z, hx, hz] of [
                [0.25, 0, 0.05, 0.3],
                [-0.25, 0, 0.05, 0.3],
                [0, 0.25, 0.3, 0.05],
                [0, -0.25, 0.3, 0.05],
            ] as const)
                app.world.insert(
                    new RigidBody({
                        shape: 'box',
                        motion: 'static',
                        halfExtents: [hx, 0.4, hz],
                        position: [x, 0.4, z],
                    }),
                );
            const body = new FluidBody({
                solver,
                fill: {
                    shape: { box: { center: [0, 0.17, 0], halfExtents: [0.12, 0.12, 0.12] } },
                    physics,
                },
            });
            app.world.insert(body);
            return body;
        });
        // O que o volume dá em cada solver: no PBF e no SPH o volume de cada partícula vai até o sólido (o centro dela fica a
        // meio espaçamento dele), e a água ocupa o tanque inteiro; no MPM a grade guarda o material a meia célula (um
        // espaçamento) dos sólidos fixos, no chão e em cada parede: a faixa e o nó parado dentro do sólido. O centro de massa esperado: a folga mais metade da altura que o volume
        // das partículas dá na área útil.
        const gap = solver === 'MPM' ? SWAP_SPACING : 0;
        const area = (TANK_INNER - 2 * gap) ** 2;
        const expected = gap + (r.count * SWAP_SPACING ** 3) / area / 2;
        liquid[solver] = { com: r.com, expected };
    }
    log(
        `solver-trocado: o centro de massa do cubo elástico assentado — ${Object.entries(elastic)
            .map(([k, v]) => `${k} ${(v * 100).toFixed(1)} cm`)
            .join(', ')}`,
    );
    log(
        `solver-trocado: o centro de massa da água assentada contra o que o volume dá em cada solver — ${Object.entries(
            liquid,
        )
            .map(
                ([k, v]) =>
                    `${k} ${(v.com * 100).toFixed(1)} (${(v.expected * 100).toFixed(1)}) cm`,
            )
            .join(', ')}`,
    );
    for (const [solver, y] of Object.entries(elastic))
        check(
            Math.abs(y - elastic.FEM!) <= 0.25 * 0.2,
            `solver-trocado: o cubo no ${solver} a ${(y * 100).toFixed(1)} cm, no FEM a ${(elastic.FEM! * 100).toFixed(1)} cm (limite 5 cm)`,
        );
    for (const [solver, v] of Object.entries(liquid))
        check(
            Math.abs(v.com / v.expected - 1) <= 0.25,
            `solver-trocado: a água no ${solver} a ${(v.com * 100).toFixed(1)} cm, o volume dá ${(v.expected * 100).toFixed(1)} cm (limite 25 %)`,
        );
}

async function caseFracture(): Promise<void> {
    // A ruptura pelo vocabulário do tipo (spec 045, T097): a corda e a gelatina de material que rompe (a tensão de
    // ruptura abaixo do peso delas), penduradas pelo topo, partem em pedaços que seguem caindo — só pelas opções do
    // tipo (`Rod`, `SoftBody` com tetraedros) e do material.
    const { app, close } = await open();
    stage(app, [0, 0, 0]);
    const brittle = new MechanicalMaterial({
        density: 1000,
        youngModulus: 1e5,
        poissonRatio: 0.3,
        fractureStress: 1.5e3,
    });
    app.world.insert(brittle);
    const corda = new Rod({
        position: Array.from({ length: 13 }, (_, i) => [-0.5, 2.0 - i * 0.02, 0]).flat(),
        radius: 0.01,
        material: brittle,
        pinned: [0],
    });
    const mesh = cubeMesh(2, 0.04, [0.5, 1.92, 0]);
    // A gelatina presa pelos nós de cima (massa zero).
    const top = Math.max(...mesh.position.filter((_, i) => i % 3 === 1));
    const mass = mesh.position
        .filter((_, i) => i % 3 === 1)
        .map((y) => (y >= top - 1e-6 ? 0 : (1000 * 0.08 ** 3) / 18));
    const gelatina = new SoftBody({ ...mesh, mass, material: brittle });
    app.world.insert(corda);
    app.world.insert(gelatina);
    await app.whenReady({ timeoutMs: 120_000 });
    await steps(app, 60);
    for (const [name, body] of [
        ['corda', corda],
        ['gelatina', gelatina],
    ] as const) {
        const pieces = new Set(SoftBody.piecesOf(await app.resources.read(body))).size;
        log(`ruptura: a ${name} em ${pieces} pedaços`);
        check(pieces >= 2, `ruptura: a ${name} não partiu (${pieces} pedaços)`);
    }
    close();
}

async function caseRawPath(): Promise<void> {
    const { app, close } = await open();
    stage(app, [0, 0, 0]);
    const fluid = new FluidBody({
        schema: PBFSchema,
        count: 2,
        data: { pos: [0, 0.6, 0, 0, 0.04, 0.6, 0, 0] },
    });
    const box = new RigidBody({
        schema: LCPSchema,
        data: {
            pos: [0.5, 0.6, 0, 1],
            pos_pred: [0.5, 0.6, 0, 0],
            rot: [0, 0, 0, 1],
            rot_pred: [0, 0, 0, 1],
            I_inv: [6, 6, 6, 0],
            mat_props: [0.2, 0.5, 0.1, 0.1],
        },
    });
    app.world.insert(fluid);
    app.world.insert(box);
    await app.whenReady({ timeoutMs: 120_000 });
    await steps(app, 20);
    const f = await pointsOf(app, fluid);
    const b = await pointsOf(app, box);
    log(
        `caminho-cru: o fluido a ${(meanOf(f, 1) * 100).toFixed(1)} cm, o rígido a ${(b[0]![1] * 100).toFixed(1)} cm (soltos a 60)`,
    );
    check(finite(f) && meanOf(f, 1) < 0.55, 'caminho-cru: o fluido cru não caiu');
    check(finite(b) && b[0]![1] < 0.55, 'caminho-cru: o rígido cru não caiu');
    close();
}

/** As posições de todos os corpos da cena de tipos em `offset`, menos o deslocamento, depois de 1 s. */
async function sceneAt(offset: Vec3): Promise<Vec3[]> {
    const { app, close } = await open();
    const physics = stage(app, offset);
    const s = typeScene(app, offset, physics);
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 60);
    const out: Vec3[] = [];
    const back = offset.map((v) => -v);
    for (const body of [s.tecido, s.corda, s.gelatina, s.areia, s.agua, s.caixa, ...s.braco.links])
        for (const p of await pointsOf(app, body)) out.push(add(p, back));
    close();
    return out;
}

async function caseFar(): Promise<void> {
    const near = await sceneAt([0, 0, 0]);
    const far = await sceneAt([977 * 1024, 0, -977 * 1024]);
    let worst = 0;
    for (let i = 0; i < near.length; i++)
        worst = Math.max(worst, Math.hypot(...near[i]!.map((v, k) => v - (far[i]?.[k] ?? NaN))));
    log(
        `longe: a ~1e6 m, a maior diferença de posição contra a origem ${(worst * 1000).toFixed(3)} mm (${near.length} pontos)`,
    );
    check(
        near.length === far.length && worst <= 1e-3,
        `longe: ${(worst * 1000).toFixed(3)} mm da origem (limite 1 mm)`,
    );
}

async function main(): Promise<void> {
    const only = new URLSearchParams(location.search).get('case');
    const cases: Record<string, () => Promise<void>> = {
        'cada-tipo': caseEachType,
        'solver-trocado': caseSolverSwap,
        'caminho-cru': caseRawPath,
        longe: caseFar,
        ruptura: caseFracture,
    };
    for (const [name, run] of Object.entries(cases)) {
        if (only !== null && only !== name) continue;
        await run();
    }
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('BODYTYPES SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
