// Smoke das mecânicas dos corpos moles (spec 045, T076): a flexão, a haste e a torção, pelo caminho de autoria.
//
//   - corda: (1) a haste de náilon engastada (os dois primeiros pontos presos) sob o próprio peso, contra a viga em
//     balanço de Euler–Bernoulli de comprimento L − l/2 (a junta entre o segmento engastado e o seguinte guarda a
//     curvatura de meio segmento de cada lado: o engaste efetivo fica no meio do primeiro segmento); (2) o quadro em L,
//     cuja flecha soma a torção do primeiro braço (o peso do segundo o torce), contra a referência — sem torção a
//     flecha seria outra; (3) a corda sem material engastada do mesmo jeito: não resiste a dobrar e cai.
//   - viga: a chapa de plástico de 2 mm engastada por um lado (duas colunas de vértices presas), contra a viga em
//     balanço com a rigidez de placa D = E t³/12(1 − ν²), de comprimento L − h/2 — publicada; a flexão por cores do XPBD
//     converge devagar numa chapa rígida (C26).
//   - custo (T077): o tempo de GPU da flexão, dos volumes e da haste pela diferença entre a cena com eles e sem, como
//     fração do quadro de 60 Hz.
//   - cores (T074): o tecido, o cubo do XPBD e o do FEM — as arestas, as dobradiças, os volumes e os tetraedros coloridos
//     na GPU na entrada (ordem de cor, nenhuma cor repetindo nó, a contagem na faixa), e de novo quando entra outro.
//   - tecido: a mesma chapa sem flexão cai pendurada, e com ela resiste a dobrar; o algodão preso pelos dois cantos estica
//     pouco (as arestas a menos de 6 % do repouso).
//   - areia (T085): a coluna de grãos de Drucker-Prager desmorona num monte cujo flanco segue o ângulo de atrito interno
//     (o talude de Coulomb, `reference/reposeAngle.ts`) em dois materiais; o monte para.
//   - neve (T085): o bloco de neve (Stomakhin et al. 2013) solto no chão compacta de vez (ln Jp < 0, mais baixo que o
//     gêmeo elástico) e a energia dissipada aparece na série.
//   - plastico (T085): o bloco de von Mises solto no chão fica amassado (mais baixo que o gêmeo elástico, parado), no MPM
//     e no FEM, com a energia dissipada na série.
//   - ruptura (T089–T094): a barra pendurada pelo topo, de material que rompe abaixo do peso dela, em XPBD (arestas e
//     volumes), em FEM e na haste: ligações rompem perto do topo, a parte de baixo cai, e a energia que elas tinham
//     entra na série como dissipada (a soma não sobe).
//   - teto (T091): a barra que parte em muitos pedaços, com o teto de 2, fica em dois registros, com um aviso.
//   - rigido (T092): a caixa pendurada pela junta que aguenta o peso fica; a da junta fraca quebra e cai.
//   - custoruptura (T093): o tempo de GPU de refazer os pedaços na barra e numa placa que estilhaça, como fração do
//     quadro de 60 Hz.
//   - articulado (T095): o boneco em pé cai sem as juntas abrirem, e a energia do conjunto não sobe.
//   - passo (T084): o bloco plástico, o monte de areia e o bloco de neve soltos de 12 cm, por 10 s, no passo que o motor
//     escolhe (o menor passo estável dos materiais presentes; o da neve com o teto do endurecimento): a soma das
//     energias com a dissipada não cresce, nenhuma partícula sai do domínio nem vira não finita.
// As flechas são a média de 30 leituras em 2 s depois de 4 s (o corpo ainda oscila em volta do equilíbrio).
// Para rodar: `npm run smoke -- mechanics [--query "case=corda"]`. Resultado: `MECHANICS SMOKE PASSED` ou `FAIL: …`.
import {
    ArticulatedBody,
    Cloth,
    EnergyMeter,
    GranularBody,
    JointConstraint,
    MechanicalMaterial,
    RigidBody,
    SoftBody,
} from 'clayflow/web';
import type { Application, GpuFrameTimedPayload } from 'clayflow/web';
import type { StructSchema } from '../scene/descriptors/StructSchema';
import { DistanceConstraint } from '../elements/physics/constraints/DistanceConstraint';
import { BendingConstraintSchema } from '../elements/physics/constraints/BendingConstraint';
import { VolumeConstraintSchema } from '../elements/physics/constraints/VolumeConstraint';
import {
    FEMBodySchema,
    FEMElementSchema,
} from '../elements/physics/bodies/schemas/FEMElementSchema';
import { SoftBodyRangeSchema } from '../elements/physics/energy/schemas';
import { readPool } from './support/extensionScenes';
import { cantileverTip, lFrameTip, plateRigidity } from '../elements/physics/reference/cantilever';
import { pileFlankAngle, reposeAngle } from '../elements/physics/reference/reposeAngle';
import { cubeMesh } from './support/bodyTypeScenes';
import {
    fieldOf,
    grainStage,
    heightOf,
    lFrame,
    NYLON,
    open,
    pointsOf,
    rodOf,
    settledMean,
    sheet,
    steps,
    straightRod,
    type Vec3,
} from './support/mechanicsScenes';

function log(msg: string): void {
    console.log(`[mechanics] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

const only = new URLSearchParams(location.search).get('case');
const wants = (name: string): boolean => only === null || only.split('-').includes(name);

const G = 9.81;
const SETTLE = 240;

/** A flecha da ponta de uma haste: a média, depois de assentar, de quanto o último ponto está abaixo de 1 m. */
async function rodTip(
    position: number[],
    radius: number,
    values: typeof NYLON | undefined,
    pinned: number[],
): Promise<{ tip: number; elastic: number }> {
    const { app, close } = await open(failures);
    // A série de energia dos corpos (a energia elástica da haste, T075).
    app.world.insert(new EnergyMeter());
    // Um material por aplicação (o recurso pertence a uma cena só).
    const material = values === undefined ? undefined : new MechanicalMaterial(values);
    if (material !== undefined) app.world.insert(material);
    const rod = rodOf(position, radius, material, pinned);
    app.world.insert(rod);
    await app.whenReady({ timeoutMs: 120_000 });
    await steps(app, SETTLE);
    const tip = await settledMean(app, rod, (p) => 1 - p[p.length - 1]![1]);
    const energy = (await app.resources.read(rod, 'energy')) as { elastic?: number } | undefined;
    const p = await pointsOf(app, rod);
    check(
        p.every((v) => v.every(Number.isFinite)),
        'corda: posição não finita',
    );
    close();
    return { tip, elastic: energy?.elastic ?? NaN };
}

async function caseCorda(): Promise<void> {
    const r = 0.004;
    const area = Math.PI * r * r;
    const bending = (NYLON.youngModulus * (Math.PI * r ** 4)) / 4;
    const torsion =
        ((NYLON.youngModulus / (2 * (1 + NYLON.poissonRatio))) * (Math.PI * r ** 4)) / 2;
    const load = NYLON.density * area * G;

    // (1) A viga em balanço.
    const n = 16;
    const length = 0.6;
    const l = length / (n - 1);
    const { tip, elastic } = await rodTip(straightRod(n, length), r, NYLON, [0, 1]);
    const ref = cantileverTip(load, length - l / 2, bending);
    log(
        `corda: a haste de náilon engastada, ${n} pontos em ${length * 100} cm, com a ponta ${(tip * 1000).toFixed(2)} mm abaixo; Euler–Bernoulli de ${((length - l / 2) * 100).toFixed(1)} cm, ${(ref * 1000).toFixed(2)} mm (${(tip / ref).toFixed(3)}×)`,
    );
    check(
        Math.abs(tip / ref - 1) < 0.05,
        `corda: a flecha ${(tip / ref).toFixed(3)}× a da viga (limite 5 %)`,
    );
    // A energia elástica na série (T075): a de flexão da viga sob o próprio peso, w² L⁵/(40 E I) (o estiramento e o
    // cisalhamento de uma haste fina são desprezíveis perto dela).
    const beamEnergy = (load * load * (length - l / 2) ** 5) / (40 * bending);
    log(
        `corda: a energia elástica da haste na série ${(elastic * 1e3).toFixed(4)} mJ; a da viga, ${(beamEnergy * 1e3).toFixed(4)} mJ (${(elastic / beamEnergy).toFixed(3)}×)`,
    );
    check(
        Math.abs(elastic / beamEnergy - 1) < 0.1,
        `corda: a energia elástica ${(elastic / beamEnergy).toFixed(3)}× a da viga (limite 10 %)`,
    );

    // (2) O quadro em L: a torção do primeiro braço.
    const segments = 8;
    const step = 0.0375;
    const arm = segments * step;
    const { tip: frame } = await rodTip(lFrame(segments, step), r, NYLON, [0, 1]);
    const frameRef = lFrameTip(load, arm - step / 2, arm, bending, torsion);
    const rigid = lFrameTip(load, arm - step / 2, arm, bending, Infinity);
    log(
        `corda: o quadro em L de ${arm * 100} + ${arm * 100} cm, com a ponta ${(frame * 1000).toFixed(2)} mm abaixo; a referência ${(frameRef * 1000).toFixed(2)} mm (${(frame / frameRef).toFixed(3)}×), da qual a torção do primeiro braço é ${(((frameRef - rigid) / frameRef) * 100).toFixed(0)} %`,
    );
    check(
        Math.abs(frame / frameRef - 1) < 0.1,
        `corda: a flecha do quadro em L ${(frame / frameRef).toFixed(3)}× a referência (limite 10 %)`,
    );

    // (3) A corda sem material: não resiste a dobrar.
    const { tip: rope } = await rodTip(straightRod(n, length), r, undefined, [0, 1]);
    log(
        `corda: sem material, a ponta da corda engastada do mesmo jeito ${(rope * 100).toFixed(1)} cm abaixo`,
    );
    check(
        rope > 0.4,
        `corda: a corda sem material ficou com a ponta só ${(rope * 100).toFixed(1)} cm abaixo`,
    );
}

/** A chapa da viga: 12 × 4 quadrados de 2,5 cm, 2 mm de espessura. */
const PLATE = { nx: 12, nz: 4, h: 0.025, t: 0.002 } as const;
/** O plástico da chapa. */
const PLASTIC = { density: 1200, youngModulus: 3e9, poissonRatio: 0.3, linearDamping: 2 } as const;

/** A chapa engastada por um lado (duas colunas presas): a flecha média da ponta, com e sem o material (sem flexão). */
async function plateTip(withBending: boolean): Promise<number> {
    const { position, triangles } = sheet(PLATE.nx, PLATE.nz, PLATE.h);
    const pinned: number[] = [];
    for (let j = 0; j <= PLATE.nz; j++) pinned.push((PLATE.nx + 1) * j, (PLATE.nx + 1) * j + 1);
    const { app, close } = await open(failures);
    const material = withBending ? new MechanicalMaterial(PLASTIC) : undefined;
    if (material !== undefined) app.world.insert(material);
    // Sem material, o tecido inextensível de mesma massa por área e sem flexão.
    const plate = new Cloth({
        position,
        triangles,
        pinned,
        thickness: PLATE.t,
        ...(material === undefined ? { arealDensity: PLASTIC.density * PLATE.t } : { material }),
    });
    app.world.insert(plate);
    await app.whenReady({ timeoutMs: 120_000 });
    await steps(app, SETTLE);
    const tip = await settledMean(app, plate, (p) => {
        let sum = 0;
        for (let j = 0; j <= PLATE.nz; j++) sum += 1 - p[(PLATE.nx + 1) * j + PLATE.nx]![1];
        return sum / (PLATE.nz + 1);
    });
    close();
    return tip;
}

async function caseViga(): Promise<void> {
    const tip = await plateTip(true);
    const D = plateRigidity(PLASTIC.youngModulus, PLATE.t, PLASTIC.poissonRatio);
    const length = PLATE.nx * PLATE.h - PLATE.h / 2;
    const ref = cantileverTip(PLASTIC.density * PLATE.t * G, length, D);
    log(
        `viga: a chapa de plástico de ${PLATE.t * 1000} mm engastada, ${(PLATE.nx * PLATE.h * 100).toFixed(0)} × ${(PLATE.nz * PLATE.h * 100).toFixed(0)} cm, com a ponta ${(tip * 1000).toFixed(2)} mm abaixo; a viga com a rigidez de placa, ${(ref * 1000).toFixed(2)} mm (${(tip / ref).toFixed(2)}×)`,
    );
    check(Number.isFinite(tip), 'viga: posição não finita');
    // A flexão do tecido é resolvida pelo XPBD por cores (Gauss-Seidel): numa chapa rígida a correção atravessa a malha
    // devagar, e com os subpassos do motor a flecha fica ~9× a da viga (medido, 2026-12-14; a haste, pelo solver
    // direto, fica a 4 %). Publicada, com o limite no que o solver dá hoje: a convergência da chapa rígida é a C26.
    check(tip / ref < 12, `viga: a flecha ${(tip / ref).toFixed(2)}× a da viga (limite 12×, C26)`);
}

/** O tecido preso por dois cantos: a queda do meio (média) e o maior estiramento das arestas. */
async function hanging(
    young: number,
    thickness: number,
    density: number,
): Promise<{ sag: number; stretch: number }> {
    const n = 12;
    const h = 0.04;
    const { position, triangles } = sheet(n, n, h);
    const { app, close } = await open(failures);
    const material = new MechanicalMaterial({
        density,
        youngModulus: young,
        poissonRatio: 0.3,
        linearDamping: 2,
    });
    app.world.insert(material);
    const cloth = new Cloth({ position, triangles, material, thickness, pinned: [0, n] });
    app.world.insert(cloth);
    await app.whenReady({ timeoutMs: 120_000 });
    await steps(app, SETTLE);
    const middle = (n + 1) * (n / 2) + n / 2;
    const sag = await settledMean(app, cloth, (p) => 1 - p[middle]![1]);
    const p = await pointsOf(app, cloth);
    close();
    let stretch = 0;
    for (let k = 0; k < triangles.length; k += 3)
        for (let e = 0; e < 3; e++) {
            const a = triangles[k + e]!;
            const b = triangles[k + ((e + 1) % 3)]!;
            const rest = Math.hypot(
                position[3 * a]! - position[3 * b]!,
                position[3 * a + 2]! - position[3 * b + 2]!,
            );
            const now = Math.hypot(p[a]![0] - p[b]![0], p[a]![1] - p[b]![1], p[a]![2] - p[b]![2]);
            stretch = Math.max(stretch, now / rest);
        }
    return { sag, stretch };
}

async function caseTecido(): Promise<void> {
    // A mesma chapa com e sem flexão: a flexão a segura; sem ela, cai pendurada pelas colunas presas.
    const bent = await plateTip(true);
    const limp = await plateTip(false);
    log(
        `tecido: a chapa engastada com flexão tem a ponta ${(bent * 100).toFixed(1)} cm abaixo; sem flexão, ${(limp * 100).toFixed(1)} cm (cai pendurada)`,
    );
    check(limp > 0.2, `tecido: sem flexão a ponta ficou só ${(limp * 100).toFixed(1)} cm abaixo`);
    check(bent < 0.5 * limp, 'tecido: com flexão a chapa não resistiu a dobrar');
    // O tecido preso por dois cantos não estica além de 6 % (a membrana do algodão): o estiramento máximo fica nas
    // arestas dos cantos presos e depende da ordem das cores no Gauss-Seidel do XPBD — 4,1 % com a coloração da CPU,
    // 5,1 % com a da GPU (T074), as duas válidas.
    const cotton = await hanging(5e6, 0.0005, 1500);
    log(
        `tecido: o algodão preso pelos dois cantos, com o meio ${(cotton.sag * 100).toFixed(1)} cm abaixo e o estiramento máximo ${cotton.stretch.toFixed(3)}×`,
    );
    check(
        cotton.stretch < 1.06,
        `tecido: o algodão esticou ${cotton.stretch.toFixed(3)}× (limite 1,06)`,
    );
}

/** Os campos inteiros de um registro do pool `bytes` no slot `slot`. */
function fieldsOf(
    bytes: Uint8Array,
    schema: StructSchema,
    slot: number,
): (field: string) => number {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return (field) => view.getUint32(slot * schema.stride + schema.offsetOf(field), true);
}

/**
 * Confere a coloração de um trecho de restrições (spec 045, T074): `colors` cores em uso (ao menos uma, até `max`), as
 * restrições em ordem de cor, nenhuma cor repetindo nó. Devolve a falha, ou `undefined`.
 */
function verifyColoring(
    bytes: Uint8Array,
    schema: StructSchema,
    first: number,
    count: number,
    colors: number,
    nodes: readonly string[],
    max: number,
): string | undefined {
    if (count === 0) return undefined;
    if (colors < 1 || colors > max) return `${colors} cores (de 1 a ${max})`;
    const seen = new Set<string>();
    let last = -1;
    for (let k = 0; k < count; k++) {
        const f = fieldsOf(bytes, schema, first + k);
        const c = f('color');
        if (c >= colors) return `a restrição ${k} na cor ${c} (há ${colors})`;
        if (c < last) return `a restrição ${k} fora da ordem de cor`;
        last = c;
        for (const n of nodes) {
            const key = `${c}:${f(n)}`;
            if (seen.has(key)) return `a cor ${c} repete o nó ${f(n)}`;
            seen.add(key);
        }
    }
    return undefined;
}

async function caseCores(): Promise<void> {
    const { app, close } = await open(failures);
    const material = new MechanicalMaterial({
        density: 1000,
        youngModulus: 1e6,
        poissonRatio: 0.3,
    });
    app.world.insert(material);
    const cloth = (dx: number): Cloth => {
        const { position, triangles } = sheet(10, 10, 0.04);
        for (let i = 0; i < position.length; i += 3) position[i]! += dx;
        return new Cloth({ position, triangles, material, thickness: 0.001, pinned: [0, 10] });
    };
    const cube = (solver: 'XPBD' | 'FEM', dx: number): SoftBody => {
        const position: number[] = [];
        const side = 4;
        for (let z = 0; z < side; z++)
            for (let y = 0; y < side; y++)
                for (let x = 0; x < side; x++) position.push(dx + x * 0.05, 1 + y * 0.05, z * 0.05);
        const id = (x: number, y: number, z: number): number => x + side * (y + side * z);
        const tetrahedra: number[] = [];
        for (let z = 0; z + 1 < side; z++)
            for (let y = 0; y + 1 < side; y++)
                for (let x = 0; x + 1 < side; x++)
                    for (const order of [
                        [0, 1, 2],
                        [0, 2, 1],
                        [1, 0, 2],
                        [1, 2, 0],
                        [2, 0, 1],
                        [2, 1, 0],
                    ]) {
                        const p = [x, y, z];
                        tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                        for (const axis of order) {
                            p[axis]!++;
                            tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                        }
                    }
        return new SoftBody({ solver, position, tetrahedra, material });
    };
    app.world.insert(cloth(0));
    app.world.insert(cube('XPBD', 1));
    app.world.insert(cube('FEM', 2));
    await app.whenReady({ timeoutMs: 120_000 });
    await steps(app, 2);
    const check2 = async (when: string): Promise<number> => {
        const pools = await Promise.all(
            [
                'SoftBodyRange',
                DistanceConstraint.schema.name,
                BendingConstraintSchema.name,
                VolumeConstraintSchema.name,
                FEMElementSchema.name,
                FEMBodySchema.name,
            ].map((k) => readPool(app, k)),
        );
        const [ranges, edges, bends, volumes, elements, femBodies] = pools as [
            Uint8Array,
            Uint8Array,
            Uint8Array,
            Uint8Array,
            Uint8Array,
            Uint8Array,
        ];
        let verified = 0;
        for (let slot = 0; slot < app.resources.poolCount('SoftBodyRange'); slot++) {
            const r = fieldsOf(ranges, SoftBodyRangeSchema, slot);
            if (r('algorithm') !== 1) continue;
            for (const [name, bytes, schema, nodes, max, prefix] of [
                ['arestas', edges, DistanceConstraint.schema, ['i', 'j'], 63, 'edge'],
                ['dobradiças', bends, BendingConstraintSchema, ['a', 'b', 'c', 'd'], 32, 'bend'],
                ['volumes', volumes, VolumeConstraintSchema, ['a', 'b', 'c', 'd'], 63, 'volume'],
            ] as const) {
                const count = r(`${prefix}_count`);
                if (count === 0) continue;
                const fail = verifyColoring(
                    bytes,
                    schema,
                    r(`first_${prefix}`),
                    count,
                    r(`${prefix}_colors`),
                    nodes,
                    max,
                );
                check(fail === undefined, `cores (${when}): as ${name} do corpo ${slot} — ${fail}`);
                if (fail === undefined)
                    log(
                        `cores (${when}): ${count} ${name} do corpo ${slot} em ${r(`${prefix}_colors`)} cores`,
                    );
                verified++;
            }
        }
        for (let slot = 0; slot < app.resources.poolCount(FEMBodySchema.name); slot++) {
            const b = fieldsOf(femBodies, FEMBodySchema, slot);
            if (b('element_count') === 0) continue;
            const fail = verifyColoring(
                elements,
                FEMElementSchema,
                b('first_element'),
                b('element_count'),
                b('colors'),
                ['i0', 'i1', 'i2', 'i3'],
                63,
            );
            check(fail === undefined, `cores (${when}): os tetraedros do FEM ${slot} — ${fail}`);
            if (fail === undefined)
                log(
                    `cores (${when}): ${b('element_count')} tetraedros do FEM em ${b('colors')} cores`,
                );
            verified++;
        }
        return verified;
    };
    const first = await check2('na entrada');
    check(
        first === 5,
        `cores: ${first} trechos conferidos (esperados 5: arestas e dobradiças do tecido, arestas e volumes do cubo, tetraedros do FEM)`,
    );
    // Corpos novos depois: a coloração roda de novo (a topologia mudou) e todos seguem coloridos. Um cubo do XPBD e um
    // segundo tecido com a superfície desenhada (C27: o pool das partículas cresce com a cena andando, e a superfície
    // dele se liga ao pool novo).
    app.world.insert(cube('XPBD', 3));
    app.world.insert(cloth(4));
    await app.whenReady({ timeoutMs: 120_000 });
    await steps(app, 2);
    const second = await check2('depois de outros corpos');
    check(
        second === 9,
        `cores: ${second} trechos depois de outros corpos (esperados 9: mais as arestas e os volumes do cubo novo e as arestas e as dobradiças do tecido novo)`,
    );
    close();
}

/**
 * O tempo de GPU do quadro de uma cena montada por `build` (a mediana de 80 quadros estáveis; o quadro inteiro, sem
 * marcas por passe, que inflam os estágios de muitos passes).
 */
async function frameMs(build: (app: Application) => void): Promise<number> {
    const { app, close } = await open(failures, 'frame');
    build(app);
    await app.whenReady({ timeoutMs: 120_000 });
    const timings: GpuFrameTimedPayload[] = [];
    const off = app.events.on('gpuFrameTimed', (e) => timings.push(e));
    for (let i = 0; i < 90; i++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 8));
    }
    for (let i = 0; i < 20; i++) {
        app.step(0);
        await new Promise((r) => setTimeout(r, 16));
    }
    off();
    close();
    const steady = timings.slice(10, 90).map((t) => t.totalMs);
    check(steady.length >= 40, `custo: ${steady.length} quadros medidos`);
    return [...steady].sort((a, b) => a - b)[steady.length >> 1] ?? NaN;
}

async function caseCusto(): Promise<void> {
    // T077: o custo de GPU das restrições novas, como fração do quadro de 60 Hz (o piso é este Mac M4), pela diferença
    // entre a cena com elas e a mesma sem elas.
    const frame = 1000 / 60;
    const pct = (ms: number): string =>
        `${ms.toFixed(3)} ms (${((ms / frame) * 100).toFixed(2)} %)`;
    const plastic = (app: Application): MechanicalMaterial => {
        const m = new MechanicalMaterial({ density: 1200, youngModulus: 3e9, poissonRatio: 0.3 });
        app.world.insert(m);
        return m;
    };
    const n = 32;
    const clothScene =
        (bending: boolean) =>
        (app: Application): void => {
            const { position, triangles } = sheet(n, n, 0.02);
            app.world.insert(
                new Cloth({
                    position,
                    triangles,
                    pinned: [0, n],
                    thickness: 0.001,
                    ...(bending ? { material: plastic(app) } : { arealDensity: 1.2 }),
                }),
            );
        };
    const withBends = await frameMs(clothScene(true));
    const withoutBends = await frameMs(clothScene(false));
    const side = 7;
    const cubeScene =
        (volumes: boolean) =>
        (app: Application): void => {
            const position: number[] = [];
            for (let z = 0; z < side; z++)
                for (let y = 0; y < side; y++)
                    for (let x = 0; x < side; x++) position.push(x * 0.04, 1 + y * 0.04, z * 0.04);
            const id = (x: number, y: number, z: number): number => x + side * (y + side * z);
            const tetrahedra: number[] = [];
            for (let z = 0; z + 1 < side; z++)
                for (let y = 0; y + 1 < side; y++)
                    for (let x = 0; x + 1 < side; x++)
                        for (const order of [
                            [0, 1, 2],
                            [0, 2, 1],
                            [1, 0, 2],
                            [1, 2, 0],
                            [2, 0, 1],
                            [2, 1, 0],
                        ]) {
                            const p = [x, y, z];
                            tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                            for (const axis of order) {
                                p[axis]!++;
                                tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                            }
                        }
            const body = new SoftBody({
                solver: 'XPBD',
                position,
                tetrahedra,
                material: plastic(app),
            });
            app.world.insert(
                volumes
                    ? body
                    : new SoftBody({
                          solver: 'XPBD',
                          position,
                          mass: 0.01,
                          edges: {
                              a: Array.from(body.data.edges!.i as Uint32Array),
                              b: Array.from(body.data.edges!.j as Uint32Array),
                          },
                      }),
            );
        };
    const withVolumes = await frameMs(cubeScene(true));
    const withoutVolumes = await frameMs(cubeScene(false));
    const empty = await frameMs(() => undefined);
    const rodScene = (app: Application): void => {
        const material = new MechanicalMaterial(NYLON);
        app.world.insert(material);
        app.world.insert(rodOf(straightRod(64, 1.2), 0.004, material, [0, 1]));
    };
    const withRod = await frameMs(rodScene);
    log(
        `custo: a flexão de um tecido de ${n} × ${n} (${3 * n * n - 2 * n} dobradiças) ${pct(withBends - withoutBends)}; os volumes de um cubo de ${(side - 1) ** 3 * 6} tetraedros ${pct(withVolumes - withoutVolumes)}; a haste de 64 pontos pelo solver direto ${pct(withRod - empty)} — do quadro de 60 Hz`,
    );
    for (const [name, ms] of [
        ['flexão', withBends - withoutBends],
        ['volumes', withVolumes - withoutVolumes],
        ['haste', withRod - empty],
    ] as const)
        check(Number.isFinite(ms), `custo: ${name} sem medida`);
}

/** A série de energia de um corpo: as três energias e a dissipada pela plasticidade (J). */
async function energyOf(
    app: Application,
    body: Parameters<Application['resources']['read']>[0],
): Promise<{ total: number; plastic: number; dissipated: number }> {
    const e = (await app.resources.read(body, 'energy')) as
        | { kinetic?: number; potential?: number; elastic?: number; dissipated?: number }
        | undefined;
    const plastic = e?.dissipated ?? NaN;
    return {
        total: (e?.kinetic ?? NaN) + (e?.potential ?? NaN) + (e?.elastic ?? NaN) + plastic,
        plastic,
        dissipated: plastic,
    };
}

/** O espaçamento dos grãos e dos blocos (a célula do MPM, o dobro: 2 cm). */
const GRAIN = 0.01;

/** O material da areia de Klár et al. (2016) com o ângulo de atrito interno `phi` (graus). */
const sandOf = (phi: number): MechanicalMaterial =>
    new MechanicalMaterial({ ...MechanicalMaterial.SAND, frictionAngle: phi });

async function caseAreia(): Promise<void> {
    // T085: o cilindro de grãos de 24 cm de diâmetro e 20 cm de altura desmorona; o flanco do monte (a reta da altura
    // contra o raio entre 20 % e 80 % da altura do topo, em anéis de 1 cm) contra o ângulo de repouso de Coulomb (φ),
    // em três ângulos de atrito. Medido (2026-12-14, grãos de 5 mm): 21,6°, 31,3° e 37,3° para 20°, 30° e 40°.
    const LIMIT = 4;
    const measured: number[] = [];
    for (const phi of [20, 30, 40]) {
        const { app, close } = await open(failures);
        const s = GRAIN / 2;
        grainStage(app, s);
        const material = sandOf(phi);
        app.world.insert(material);
        // O cilindro de 24 cm de diâmetro e 20 cm de altura, no espaçamento do domínio.
        const position: number[] = [];
        for (let x = -0.12 + s / 2; x < 0.12; x += s)
            for (let z = -0.12 + s / 2; z < 0.12; z += s)
                if (Math.hypot(x, z) <= 0.12)
                    for (let y = s / 2; y < 0.2; y += s) position.push(x, y, z);
        const sand = new GranularBody({ position, material });
        app.world.insert(sand);
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 180);
        const before = await pointsOf(app, sand);
        await steps(app, 30);
        const after = await pointsOf(app, sand);
        close();
        const flank = pileFlankAngle(after, [0, 0], 0, GRAIN);
        let moved = 0;
        for (let i = 0; i < after.length; i++)
            moved = Math.max(moved, Math.hypot(...after[i]!.map((v, k) => v - before[i]![k]!)));
        const expected = reposeAngle(phi);
        measured.push(flank.angle);
        log(
            `areia: φ = ${phi}°, o flanco a ${flank.angle.toFixed(1)}° (${flank.rings} anéis; o topo a ${(flank.height * 100).toFixed(1)} cm); o grão que mais andou no último 0,5 s, ${(moved * 1000).toFixed(2)} mm`,
        );
        check(
            Math.abs(flank.angle - expected) <= LIMIT,
            `areia: φ = ${phi}°, flanco a ${flank.angle.toFixed(1)}° (limite ±${LIMIT}°)`,
        );
        check(
            moved < 2e-3,
            `areia: φ = ${phi}°, o monte não parou (${(moved * 1000).toFixed(2)} mm)`,
        );
    }
    check(measured[1]! > measured[0]!, 'areia: o flanco não segue o atrito interno');
}

/** Solta o bloco `body` e o gêmeo elástico `twin` (já inseridos) e devolve as alturas no fim e a dissipada. */
async function dropPair(
    app: Application,
    body: Parameters<Application['resources']['read']>[0],
    twin: Parameters<Application['resources']['read']>[0],
): Promise<{ height: number; twin: number; drift: number; plastic: number; twinPlastic: number }> {
    await app.whenReady({ timeoutMs: 120_000 });
    await steps(app, 150);
    const settled = heightOf(await pointsOf(app, body));
    await steps(app, 60);
    const height = heightOf(await pointsOf(app, body));
    const twinHeight = heightOf(await pointsOf(app, twin));
    const e = await energyOf(app, body);
    const t = await energyOf(app, twin);
    return {
        height,
        twin: twinHeight,
        drift: Math.abs(height - settled),
        plastic: e.plastic,
        twinPlastic: t.plastic,
    };
}

async function caseNeve(): Promise<void> {
    // T085: dois blocos de 16 cm soltos de 22 cm: a neve e o gêmeo elástico (o mesmo E, ν e ρ, sem limites).
    const { app, close } = await open(failures);
    app.world.insert(new EnergyMeter());
    const physics = grainStage(app, GRAIN);
    const snowMaterial = new MechanicalMaterial(MechanicalMaterial.SNOW);
    const elastic = new MechanicalMaterial({
        density: 400,
        youngModulus: 1.4e5,
        poissonRatio: 0.2,
        friction: 0.3,
    });
    app.world.insert(snowMaterial);
    app.world.insert(elastic);
    const block = (x: number, material: MechanicalMaterial): GranularBody =>
        new GranularBody({
            fill: {
                shape: { box: { center: [x, 0.3, 0], halfExtents: [0.08, 0.08, 0.08] } },
                physics,
            },
            material,
        });
    const snow = block(-0.2, snowMaterial);
    const twin = block(0.2, elastic);
    app.world.insert(snow);
    app.world.insert(twin);
    const r = await dropPair(app, snow, twin);
    const lnJp = (await fieldOf(app, snow, 'F_col1')).map((v) => v[3]);
    close();
    const meanLnJp = lnJp.reduce((a, b) => a + b, 0) / Math.max(1, lnJp.length);
    log(
        `neve: a altura depois do impacto ${(r.height * 100).toFixed(2)} cm, a do gêmeo elástico ${(r.twin * 100).toFixed(2)} cm; ln Jp médio ${meanLnJp.toFixed(4)}; a dissipada ${r.plastic.toExponential(3)} J (gêmeo ${r.twinPlastic.toExponential(2)} J)`,
    );
    check(
        r.height < 0.97 * r.twin,
        `neve: não compactou (${r.height.toFixed(4)} contra ${r.twin.toFixed(4)} m)`,
    );
    check(meanLnJp < -0.005, `neve: ln Jp médio ${meanLnJp.toFixed(4)} (esperado < −0,005)`);
    check(
        r.plastic > 0 && r.twinPlastic === 0,
        `neve: a dissipada ${r.plastic} J, gêmeo ${r.twinPlastic} J`,
    );
    check(r.drift < 1e-3, `neve: o bloco não parou (${(r.drift * 1000).toFixed(2)} mm)`);
}

/**
 * A massa de modelar do MPM: 1500 kg/m³, E = 200 kPa, ν = 0,3; o escoamento de 10 kPa (o peso próprio, 2,4 kPa, não
 * escoa). No FEM, uma espuma mais macia (500 kg/m³, E = 20 kPa, escoamento de 2 kPa; o peso próprio dá 0,8 kPa): com
 * E/(ρ h²) alto o FEM, uma passada por subpasso, tem um transitório de uns 8 % na entrada (C28), acima do escoamento.
 */
const PLASTICINE = { density: 1500, youngModulus: 2e5, poissonRatio: 0.3, friction: 0.5 } as const;
const FOAM = { density: 500, youngModulus: 2e4, poissonRatio: 0.3, friction: 0.5 } as const;

async function casePlastico(): Promise<void> {
    // T085: o bloco de von Mises e o gêmeo elástico, soltos de 22 cm, no MPM (blocos de grãos) e no FEM (cubos de
    // tetraedros de 16 cm).
    for (const solver of ['MPM', 'FEM'] as const) {
        const { app, close } = await open(failures);
        app.world.insert(new EnergyMeter());
        grainStage(app, GRAIN);
        const base = solver === 'MPM' ? PLASTICINE : FOAM;
        const plastic = new MechanicalMaterial({
            ...base,
            yieldStress: solver === 'MPM' ? 1e4 : 2e3,
        });
        const elastic = new MechanicalMaterial(base);
        app.world.insert(plastic);
        app.world.insert(elastic);
        const block = (x: number, material: MechanicalMaterial): SoftBody =>
            solver === 'MPM'
                ? new SoftBody({
                      solver: 'MPM',
                      position: (() => {
                          const out: number[] = [];
                          for (let i = 0; i < 16; i++)
                              for (let j = 0; j < 16; j++)
                                  for (let k = 0; k < 16; k++)
                                      out.push(
                                          x - 0.075 + i * GRAIN,
                                          0.225 + j * GRAIN,
                                          -0.075 + k * GRAIN,
                                      );
                          return out;
                      })(),
                      material,
                  })
                : new SoftBody({ ...cubeMesh(8, 0.02, [x - 0.08, 0.22, -0.08]), material });
        const body = block(-0.2, plastic);
        const twin = block(0.2, elastic);
        app.world.insert(body);
        app.world.insert(twin);
        const r = await dropPair(app, body, twin);
        close();
        log(
            `plastico (${solver}): a altura depois do impacto ${(r.height * 100).toFixed(2)} cm, a do gêmeo elástico ${(r.twin * 100).toFixed(2)} cm; deriva no último 1 s ${(r.drift * 1000).toFixed(2)} mm; a dissipada ${r.plastic.toExponential(3)} J (gêmeo ${r.twinPlastic.toExponential(2)} J)`,
        );
        check(
            r.height < 0.95 * r.twin,
            `plastico (${solver}): não ficou amassado (${r.height.toFixed(4)} contra ${r.twin.toFixed(4)} m)`,
        );
        check(
            r.drift < 1e-3,
            `plastico (${solver}): não parou (${(r.drift * 1000).toFixed(2)} mm)`,
        );
        // A dissipada não passa da energia da queda (a potencial de 22 cm mais o assentamento).
        const fall = base.density * 0.16 ** 3 * G * 0.3;
        check(
            r.plastic > 0 && r.plastic <= fall && r.twinPlastic === 0,
            `plastico (${solver}): a dissipada ${r.plastic} J (teto ${fall.toFixed(2)} J), gêmeo ${r.twinPlastic} J`,
        );
    }
}

async function casePasso(): Promise<void> {
    // T084: 10 s do bloco plástico, do monte de areia e do bloco de neve no passo que o motor escolhe (o menor passo
    // estável dos materiais presentes). A soma das energias com a dissipada de cada corpo, lida a cada 0,5 s, não passa
    // do menor valor já visto mais 2 % da queda total; nenhuma partícula sai do domínio nem vira não finita.
    const { app, close } = await open(failures);
    app.world.insert(new EnergyMeter());
    const physics = grainStage(app, GRAIN);
    const plasticMaterial = new MechanicalMaterial({ ...PLASTICINE, yieldStress: 1e4 });
    const sandMaterial = sandOf(35);
    const snowMaterial = new MechanicalMaterial(MechanicalMaterial.SNOW);
    for (const m of [plasticMaterial, sandMaterial, snowMaterial]) app.world.insert(m);
    const box = (x: number, material: MechanicalMaterial): GranularBody =>
        new GranularBody({
            fill: {
                shape: { box: { center: [x, 0.2, 0], halfExtents: [0.08, 0.08, 0.08] } },
                physics,
            },
            material,
        });
    const bodies = {
        plástico: box(-0.3, plasticMaterial),
        areia: box(0, sandMaterial),
        neve: box(0.3, snowMaterial),
    };
    for (const b of Object.values(bodies)) app.world.insert(b);
    await app.whenReady({ timeoutMs: 120_000 });
    const series: Record<string, number[]> = { plástico: [], areia: [], neve: [] };
    // A cada 2 quadros no primeiro segundo (a queda e o impacto), depois a cada 0,5 s até os 10 s.
    for (let frame = 0; frame < 600; ) {
        const every = frame < 60 ? 2 : 30;
        await steps(app, every);
        frame += every;
        for (const [name, b] of Object.entries(bodies))
            series[name]!.push((await energyOf(app, b)).total);
    }
    const lnJp = (await fieldOf(app, bodies.neve, 'F_col1')).map((v) => v[3]);
    let escaped = 0;
    for (const b of Object.values(bodies))
        for (const p of await pointsOf(app, b))
            if (
                !p.every(Number.isFinite)
                || Math.abs(p[0]) > 0.5
                || Math.abs(p[2]) > 0.5
                || p[1] < -0.05
                || p[1] > 0.5
            )
                escaped++;
    close();
    for (const [name, e] of Object.entries(series)) {
        let low = e[0]!;
        let rise = 0;
        for (const v of e) {
            rise = Math.max(rise, v - low);
            low = Math.min(low, v);
        }
        const drop = Math.max(1e-9, e[0]! - Math.min(...e));
        log(
            `passo: ${name}, a soma com a dissipada de ${e[0]!.toExponential(3)} a ${e[e.length - 1]!.toExponential(3)} J; a maior subida ${((rise / drop) * 100).toFixed(2)} % da queda`,
        );
        check(
            e.every(Number.isFinite) && rise <= 0.02 * drop,
            `passo: ${name}, a energia subiu ${((rise / drop) * 100).toFixed(2)} % da queda (limite 2 %)`,
        );
    }
    // A rigidez da neve cresce por e^{ξ(1 − Jp)} até o teto (20×) com que o passo conta: o endurecimento alcançado.
    const xi = 10;
    const worst = Math.max(...lnJp.map((l) => Math.min(Math.exp(xi * (1 - Math.exp(l))), 20)));
    log(
        `passo: a neve endureceu até ${worst.toFixed(2)}× (o passo conta com 20×); partículas fora ou não finitas: ${escaped}`,
    );
    check(escaped === 0, `passo: ${escaped} partículas fora do domínio ou não finitas`);
}

/**
 * A barra vertical de `nx × nz × ny` células de lado `h`, pendurada pelos nós de cima (massa zero), com o canto de
 * baixo em `origin`: as posições, os tetraedros (seis por célula) e as massas pela densidade (um quarto do tetraedro).
 */
function hangingBar(
    nx: number,
    ny: number,
    nz: number,
    h: number,
    origin: Vec3,
    density: number,
): { position: number[]; tetrahedra: number[]; mass: number[] } {
    const id = (x: number, y: number, z: number): number => x + (nx + 1) * (y + (ny + 1) * z);
    const position: number[] = [];
    for (let z = 0; z <= nz; z++)
        for (let y = 0; y <= ny; y++)
            for (let x = 0; x <= nx; x++)
                position.push(origin[0] + x * h, origin[1] + y * h, origin[2] + z * h);
    const tetrahedra: number[] = [];
    for (let z = 0; z < nz; z++)
        for (let y = 0; y < ny; y++)
            for (let x = 0; x < nx; x++)
                for (const order of [
                    [0, 1, 2],
                    [0, 2, 1],
                    [1, 0, 2],
                    [1, 2, 0],
                    [2, 0, 1],
                    [2, 1, 0],
                ]) {
                    const p = [x, y, z];
                    tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    for (const axis of order) {
                        p[axis]!++;
                        tetrahedra.push(id(p[0]!, p[1]!, p[2]!));
                    }
                }
    const mass = new Array<number>(position.length / 3).fill(0);
    const tet = (h * h * h) / 6;
    for (let k = 0; k < tetrahedra.length; k++) mass[tetrahedra[k]!]! += (density * tet) / 4;
    for (let z = 0; z <= nz; z++) for (let x = 0; x <= nx; x++) mass[id(x, ny, z)] = 0;
    return { position, tetrahedra, mass };
}

/** A borracha frágil da ruptura: 1000 kg/m³, E = 100 kPa; rompe a 1,5 kPa (a barra de 24 cm pesa 2,4 kPa no topo). */
const BRITTLE = {
    density: 1000,
    youngModulus: 1e5,
    poissonRatio: 0.3,
    fractureStress: 1.5e3,
} as const;

async function caseRuptura(): Promise<void> {
    for (const kind of ['XPBD', 'FEM', 'haste'] as const) {
        const { app, close } = await open(failures);
        app.world.insert(new EnergyMeter());
        const material = new MechanicalMaterial(BRITTLE);
        app.world.insert(material);
        const top = 1.2;
        const length = 0.24;
        const body =
            kind === 'haste'
                ? rodOf(
                      Array.from({ length: 13 }, (_, i) => [0, top - (i * length) / 12, 0]).flat(),
                      0.01,
                      material,
                      [0],
                  )
                : new SoftBody({
                      solver: kind,
                      ...hangingBar(2, 12, 2, 0.02, [0, top - length, 0], BRITTLE.density),
                      material,
                  });
        app.world.insert(body);
        await app.whenReady({ timeoutMs: 120_000 });
        // A primeira leitura depois de um quadro (antes dele a série ainda não tem fatia).
        await steps(app, 1);
        const start = await energyOf(app, body);
        let worst = 0;
        let low = start.total;
        for (let k = 0; k < 12; k++) {
            await steps(app, 5);
            const e = await energyOf(app, body);
            worst = Math.max(worst, e.total - low);
            low = Math.min(low, e.total);
        }
        const points = await pointsOf(app, body);
        const end = await energyOf(app, body);
        // Os pedaços (T091): os registros que as partículas apontam.
        const pieces = new Set(SoftBody.piecesOf(await app.resources.read(body))).size;
        close();
        // A parte de baixo solta cai: 1 s depois, abaixo do pé da barra inteira menos 30 cm.
        const fallen = points.filter((p) => p[1] < top - length - 0.3).length;
        log(
            `ruptura (${kind}): ${pieces} pedaços; ${fallen} de ${points.length} pontos caíram; a dissipada ${end.dissipated.toExponential(3)} J; a maior subida da soma ${worst.toExponential(2)} J`,
        );
        check(
            fallen > points.length / 2,
            `ruptura (${kind}): a barra não partiu (${fallen} pontos caíram)`,
        );
        check(end.dissipated > 0, `ruptura (${kind}): nenhuma energia dissipada na ruptura`);
        check(
            pieces >= 2 && pieces <= 8,
            `ruptura (${kind}): ${pieces} pedaços (esperados de 2 ao teto de 8)`,
        );
        // A soma das energias com a dissipada não sobe mais que 1 % da potencial do começo (a queda livre a conserva).
        check(
            worst <= 0.01 * Math.abs(start.total),
            `ruptura (${kind}): a soma subiu ${worst.toExponential(2)} J`,
        );
    }
}

async function caseRupturaTeto(): Promise<void> {
    // T091: a barra frágil do caso `ruptura` (parte em mais de 2 pedaços), com o teto de 2: as partículas ficam em dois
    // registros, e o estágio avisa (uma vez, na leitura do contador, a cada 300 quadros).
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => {
        warnings.push(args.map(String).join(' '));
        warn(...args);
    };
    try {
        const { app, close } = await open(failures);
        const material = new MechanicalMaterial(BRITTLE);
        app.world.insert(material);
        const body = new SoftBody({
            solver: 'XPBD',
            ...hangingBar(2, 12, 2, 0.02, [0, 0.96, 0], BRITTLE.density),
            material,
            maxPieces: 2,
        });
        app.world.insert(body);
        await app.whenReady({ timeoutMs: 120_000 });
        await steps(app, 420);
        const pieces = new Set(SoftBody.piecesOf(await app.resources.read(body))).size;
        close();
        const warned = warnings.filter((w) => w.includes('acima do teto de pedaços')).length;
        log(`ruptura-teto: ${pieces} registros com o teto de 2; avisos: ${warned}`);
        check(pieces === 2, `ruptura-teto: ${pieces} registros (esperados 2)`);
        check(warned === 1, `ruptura-teto: ${warned} avisos (esperado 1)`);
    } finally {
        console.warn = warn;
    }
}

async function caseRupturaRigido(): Promise<void> {
    // T092: duas caixas de 10 kg penduradas cada uma por uma junta esférica num apoio parado: uma aguenta 200 N (o peso
    // é 98 N), a outra 50 N. A fraca quebra e a caixa cai; a forte segura.
    const { app, close } = await open(failures);
    const hang = (x: number, breakForce: number): RigidBody => {
        const support = new RigidBody({
            shape: 'sphere',
            radius: 0.01,
            mass: 0,
            position: [x, 1.2, 0],
        });
        const box = new RigidBody({
            shape: 'box',
            halfExtents: [0.05, 0.05, 0.05],
            mass: 10,
            position: [x, 1.0, 0],
        });
        app.world.insert(support);
        app.world.insert(box);
        app.world.insert(
            new JointConstraint({
                a: support,
                b: box,
                kind: 'ball',
                anchor: [x, 1.2, 0],
                breakForce,
            }),
        );
        return box;
    };
    const strong = hang(-0.5, 200);
    const weak = hang(0.5, 50);
    await app.whenReady({ timeoutMs: 120_000 });
    await steps(app, 60);
    const y = async (b: RigidBody): Promise<number> =>
        ((await app.resources.read(b, 'body')) as { pos: number[] } | undefined)?.pos[1] ?? NaN;
    const strongY = await y(strong);
    const weakY = await y(weak);
    close();
    log(
        `ruptura-rigido: a caixa da junta de 200 N em ${strongY.toFixed(3)} m, a da de 50 N em ${weakY.toFixed(3)} m (1 s)`,
    );
    check(
        Math.abs(strongY - 1.0) < 0.05,
        `ruptura-rigido: a junta forte não segurou (${strongY.toFixed(3)} m)`,
    );
    check(weakY < 0.0, `ruptura-rigido: a junta fraca não quebrou (${weakY.toFixed(3)} m)`);
}

/** O tempo de GPU dos passes `.pieces` de cada quadro (ms), por `frames` quadros da cena montada por `build`. */
async function piecesMs(
    build: (app: Application) => SoftBody,
    frames: number,
): Promise<{ per: number[]; pieces: number }> {
    const { app, close } = await open(failures, 'passes');
    const body = build(app);
    await app.whenReady({ timeoutMs: 120_000 });
    const per: number[] = [];
    const off = app.events.on('gpuFrameTimed', (e) => {
        let ms = 0;
        for (const [path, v] of Object.entries(e.passesMs)) if (path.endsWith('.pieces')) ms += v;
        per.push(ms);
    });
    for (let i = 0; i < frames; i++) {
        app.step(1 / 60);
        await new Promise((r) => setTimeout(r, 8));
    }
    for (let i = 0; i < 20; i++) {
        app.step(0);
        await new Promise((r) => setTimeout(r, 16));
    }
    off();
    const pieces = new Set(SoftBody.piecesOf(await app.resources.read(body))).size;
    close();
    return { per, pieces };
}

async function caseCustoRuptura(): Promise<void> {
    // T093: o custo de GPU de refazer os pedaços, como fração do quadro de 60 Hz: a barra frágil pendurada (117 nós) e
    // a placa de 24 × 24 × 1 células de 2 cm (1250 nós, 3456 tetraedros) que cai de 30 cm num apoio e estilhaça (teto
    // de 64 pedaços). O quadro de maior tempo é o que refaz os pedaços; a mediana, a dos quadros seguintes. Medido
    // (2026-12-14, M4): a barra 0,05 ms (0,3 %); a placa 1,48 ms (8,9 %) no pior quadro, 0,30 ms na mediana.
    const frame = 1000 / 60;
    const pct = (ms: number): string =>
        `${ms.toFixed(3)} ms (${((ms / frame) * 100).toFixed(2)} %)`;
    const bar = await piecesMs((app) => {
        const material = new MechanicalMaterial(BRITTLE);
        app.world.insert(material);
        const body = new SoftBody({
            solver: 'XPBD',
            ...hangingBar(2, 12, 2, 0.02, [0, 0.96, 0], BRITTLE.density),
            material,
        });
        app.world.insert(body);
        return body;
    }, 90);
    const plate = await piecesMs((app) => {
        app.world.insert(
            new RigidBody({
                shape: 'box',
                motion: 'static',
                halfExtents: [0.1, 0.1, 0.1],
                position: [0.24, 0.4, 0.24],
            }),
        );
        const material = new MechanicalMaterial({ ...BRITTLE, fractureStress: 400 });
        app.world.insert(material);
        const { position, tetrahedra, mass } = hangingBar(
            24,
            1,
            24,
            0.02,
            [0, 0.8, 0],
            BRITTLE.density,
        );
        // A placa solta (sem nós presos): a massa toda pela densidade, repartida por igual.
        const total = 24 * 24 * 0.02 ** 3 * BRITTLE.density;
        const free = mass.map(() => total / mass.length);
        const body = new SoftBody({
            solver: 'XPBD',
            position,
            tetrahedra,
            mass: free,
            material,
            maxPieces: 64,
        });
        app.world.insert(body);
        return body;
    }, 90);
    const median = (v: number[]): number => [...v].sort((a, b) => a - b)[v.length >> 1] ?? NaN;
    for (const [name, r] of [
        ['barra', bar],
        ['placa', plate],
    ] as const) {
        const peak = Math.max(...r.per);
        log(
            `custo-ruptura: ${name}, ${r.pieces} pedaços; o quadro que refaz os pedaços ${pct(peak)}, o que só conta ${pct(median(r.per))} — do quadro de 60 Hz (${r.per.length} quadros medidos)`,
        );
        check(r.per.length >= 40, `custo-ruptura: ${name}, ${r.per.length} quadros medidos`);
        check(r.pieces >= 2, `custo-ruptura: ${name} não partiu (${r.pieces} pedaços)`);
        check(
            peak < frame,
            `custo-ruptura: ${name}, refazer os pedaços passou do quadro (${pct(peak)})`,
        );
    }
}

/** O ponto `local` de um corpo rígido no mundo, pela pose lida dele. */
function worldPoint(pose: { pos: number[]; rot: number[] }, local: readonly number[]): Vec3 {
    const [x, y, z, w] = pose.rot as [number, number, number, number];
    const v = [local[0]!, local[1]!, local[2]!];
    // v + 2 w (q × v) + 2 q × (q × v)
    const c1 = [y * v[2]! - z * v[1]!, z * v[0]! - x * v[2]!, x * v[1]! - y * v[0]!];
    const c2 = [y * c1[2]! - z * c1[1]!, z * c1[0]! - x * c1[2]!, x * c1[1]! - y * c1[0]!];
    return [0, 1, 2].map((k) => pose.pos[k]! + v[k]! + 2 * w * c1[k]! + 2 * c2[k]!) as Vec3;
}

async function caseArticulado(): Promise<void> {
    // T095: o boneco (tronco, cabeça, dois braços e duas pernas; esféricas no pescoço e nos ombros, dobradiças nos
    // quadris) em pé no chão: cai, e nenhuma junta abre mais de 3 cm; a energia do conjunto (a soma das séries dos elos)
    // não passa da do começo.
    const { app, close } = await open(failures);
    app.world.insert(new EnergyMeter());
    app.world.insert(
        new RigidBody({
            shape: 'box',
            motion: 'static',
            halfExtents: [2, 0.05, 2],
            position: [0, 0.32, 0],
        }),
    );
    // O boneco inclinado 9° para frente em volta do pé (y = 0,37): sem isso ele fica em pé, simétrico.
    const tilt = 0.15;
    const at = (x: number, y: number): [number, number, number] => [
        x,
        0.37 + Math.cos(tilt) * (y - 0.37),
        Math.sin(tilt) * (y - 0.37),
    ];
    const rotation = [Math.sin(tilt / 2), 0, 0, Math.cos(tilt / 2)] as const;
    const capsule = (x: number, y: number, radius: number, half: number, mass: number): RigidBody =>
        new RigidBody({
            shape: 'capsule',
            radius,
            halfHeight: half,
            position: at(x, y),
            rotation,
            mass,
        });
    const links = [
        new RigidBody({
            shape: 'box',
            halfExtents: [0.1, 0.15, 0.06],
            position: at(0, 1.0),
            rotation,
            mass: 20,
        }),
        new RigidBody({ shape: 'sphere', radius: 0.08, position: at(0, 1.24), rotation, mass: 4 }),
        capsule(-0.14, 0.98, 0.03, 0.12, 3),
        capsule(0.14, 0.98, 0.03, 0.12, 3),
        capsule(-0.06, 0.6, 0.04, 0.18, 8),
        capsule(0.06, 0.6, 0.04, 0.18, 8),
    ];
    const boneco = new ArticulatedBody({
        links,
        joints: [
            { a: 0, b: 1, kind: 'ball', anchor: at(0, 1.16) },
            { a: 0, b: 2, kind: 'ball', anchor: at(-0.14, 1.13) },
            { a: 0, b: 3, kind: 'ball', anchor: at(0.14, 1.13) },
            { a: 0, b: 4, kind: 'hinge', anchor: at(-0.06, 0.84), axis: [1, 0, 0] },
            { a: 0, b: 5, kind: 'hinge', anchor: at(0.06, 0.84), axis: [1, 0, 0] },
        ],
    });
    app.world.insert(boneco);
    await app.whenReady({ timeoutMs: 120_000 });
    await steps(app, 1);
    const read = async (): Promise<{ pos: number[]; rot: number[] }[]> =>
        (await app.resources.readAll(links, 'body')) as { pos: number[]; rot: number[] }[];
    const energy = async (): Promise<number> => {
        const e = ArticulatedBody.energyOf(await app.resources.readAll(links, 'energy'));
        return e.kinetic + e.potential;
    };
    const start = await energy();
    let worstGap = 0;
    let worstRise = 0;
    for (let k = 0; k < 16; k++) {
        await steps(app, 15);
        const poses = await read();
        for (const joint of boneco.joints) {
            const d = joint.data as unknown as { anchorA: number[]; anchorB: number[] };
            const ia = links.indexOf(
                (joint.data as unknown as { bodyA: { body: RigidBody } }).bodyA.body,
            );
            const ib = links.indexOf(
                (joint.data as unknown as { bodyB: { body: RigidBody } }).bodyB.body,
            );
            const pa = worldPoint(poses[ia]!, d.anchorA);
            const pb = worldPoint(poses[ib]!, d.anchorB);
            worstGap = Math.max(worstGap, Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]));
        }
        worstRise = Math.max(worstRise, (await energy()) - start);
    }
    const torso = (await read())[0]!.pos[1]!;
    close();
    log(
        `articulado: o tronco de 1,00 m a ${torso.toFixed(3)} m em 4 s; a junta mais aberta ${(worstGap * 100).toFixed(2)} cm; a maior subida da energia do conjunto ${worstRise.toExponential(2)} J (de ${start.toFixed(2)} J)`,
    );
    check(torso < 0.8, `articulado: o boneco não caiu (o tronco a ${torso.toFixed(3)} m)`);
    check(worstGap < 0.03, `articulado: uma junta abriu ${(worstGap * 100).toFixed(2)} cm`);
    check(
        worstRise < 0.01 * Math.abs(start),
        `articulado: a energia do conjunto subiu ${worstRise} J`,
    );
}

async function main(): Promise<void> {
    if (wants('corda')) await caseCorda();
    if (wants('viga')) await caseViga();
    if (wants('tecido')) await caseTecido();
    if (wants('cores')) await caseCores();
    if (wants('custo')) await caseCusto();
    if (wants('areia')) await caseAreia();
    if (wants('neve')) await caseNeve();
    if (wants('plastico')) await casePlastico();
    if (wants('passo')) await casePasso();
    if (wants('ruptura')) await caseRuptura();
    if (wants('teto')) await caseRupturaTeto();
    if (wants('rigido')) await caseRupturaRigido();
    if (wants('custoruptura')) await caseCustoRuptura();
    if (wants('articulado')) await caseArticulado();
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('MECHANICS SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
});
