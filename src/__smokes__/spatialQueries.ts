// P9 — Smoke das consultas espaciais contra os colliders: o raio e a esfera lançados (`RayQuery`) e o controlador de
// personagem (`CharacterController`), resolvidos na GPU pelo `SpatialQueryFlow`.
//
//   - ray: raios de cima para baixo acertam a esfera fixa (o ponto, a distância e a normal), o chão, uma malha de
//     triângulos (`MeshCollider`) e um corpo rígido pousado; o raio para cima não acerta nada; a esfera lançada toca a
//     esfera fixa onde a soma dos raios manda; a consulta acompanha a origem quando ela muda.
//   - character: a cápsula solta no ar pousa no chão (o centro a raio + meia altura), anda na velocidade pedida, para na
//     parede, sobe a rampa de 30° sem escorregar, não sobe a de 65° (acima do limite de 50°), pula e volta ao chão; o
//     `Transform` da entidade recebe a posição.
//   - characterBodies: o personagem sobe o degrau de 20 cm (sem `stepHeight`, para nele), empurra a caixa de 20 kg (a de
//     uma tonelada, não: o atrito dela passa da força dos pés) e é levado pela plataforma cinemática em que está (C16).
//   - characterWater: o personagem anda por dentro da água de PBF e nenhuma partícula fica dentro dele (C16).
//   - shapes: raios de cima acertam cada forma do corpo rígido parado — a cápsula, o cilindro, o cone (fora do eixo), o
//     casco convexo (um octaedro, numa face) e a composição — onde a geometria manda (spec 046, R14).
//   - filters: o raio cuja máscara não vê a camada de uma caixa passa por ela e acerta o chão; o que vê, acerta a caixa;
//     a bola cuja máscara só vê o chão atravessa a plataforma de outra camada e pousa no chão, e a de controle pousa na
//     plataforma (spec 046, R16).
// Para rodar: `npm run smoke -- spatialQueries`. Resultado: `SPATIALQUERIES SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    CharacterController,
    COLLISION_SHAPE,
    createScene,
    FluidBody,
    GraphGeometry,
    MeshCollider,
    NodeGraph,
    nodes,
    NONE,
    RayQuery,
    RigidBody,
    SetGraph,
    Transform,
    type CharacterControllerState,
    type RayQueryHit,
} from 'clayflow/web';
import { block, ground, SPACING, tank } from './support/particleScenes';
import { readPool } from './support/extensionScenes';
import { PBFSchema } from '../elements/physics/bodies/schemas';

function log(msg: string): void {
    console.log(`[spatialQueries] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

async function open(): Promise<{ app: Application; close: () => void }> {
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
    return {
        app,
        close: () => {
            app.dispose();
            canvas.remove();
        },
    };
}

async function steps(app: Application, frames: number): Promise<void> {
    for (let i = 0; i < frames; i++) {
        app.step(1 / 60);
        if (i % 30 === 29) await new Promise((r) => setTimeout(r, 0));
    }
}

const hitOf = async (app: Application, q: RayQuery): Promise<RayQueryHit> =>
    (await app.resources.read(q, 'hit')) as unknown as RayQueryHit;

const stateOf = async (
    app: Application,
    c: CharacterController,
): Promise<CharacterControllerState> =>
    (await app.resources.read(c, 'state')) as unknown as CharacterControllerState;

const fmt = (v: readonly number[]): string =>
    v
        .slice(0, 3)
        .map((x) => x.toFixed(3))
        .join(', ');

/** Os 12 triângulos de uma caixa de `lo` a `hi`. */
function boxTriangles(lo: readonly number[], hi: readonly number[]): number[] {
    const p = (x: number, y: number, z: number): number[] => [
        x ? hi[0]! : lo[0]!,
        y ? hi[1]! : lo[1]!,
        z ? hi[2]! : lo[2]!,
    ];
    const faces = [
        [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)],
        [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)],
        [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)],
        [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
        [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)],
        [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)],
    ];
    return faces.flatMap(([a, b, c, d]) => [...a!, ...b!, ...c!, ...a!, ...c!, ...d!]);
}

async function rays(): Promise<void> {
    const { app, close } = await open();
    ground(app);
    // Uma esfera fixa de 0,5 m com o centro a 1 m; uma mesa de triângulos com o tampo a 0,4 m; uma bola solta.
    const fixed = new RigidBody({ shape: 'sphere', radius: 0.5, mass: 0, position: [0, 1, 0] });
    app.world.insert(fixed);
    const table = new MeshCollider({
        triangles: boxTriangles([-0.5, 0, -0.5], [0.5, 0.4, 0.5]),
    }).add(new Transform({ position: [4, 0, 0, 1] }));
    app.world.insert(table);
    const ball = new RigidBody({ shape: 'sphere', radius: 0.2, mass: 1, position: [-3, 0.6, 0] });
    app.world.insert(ball);
    const down = (x: number, radius = 0): RayQuery =>
        new RayQuery({ origin: [x, 5, 0], direction: [0, -1, 0], maxDistance: 20, radius });
    const onSphere = down(0);
    const onGround = down(2);
    const onMesh = down(4);
    const onBall = down(-3);
    const up = new RayQuery({ origin: [0, 5, 0], direction: [0, 3, 0], maxDistance: 20 });
    const cast = down(0.6, 0.25);
    const slanted = new RayQuery({ origin: [2, 2, 0], direction: [-1, -0.5, 0], maxDistance: 20 });
    for (const q of [onSphere, onGround, onMesh, onBall, up, cast, slanted]) app.world.insert(q);
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 120);
    const near = (label: string, got: number, want: number, tol: number, unit = 'm'): void => {
        check(
            Math.abs(got - want) <= tol,
            `ray: ${label} ${got.toFixed(4)} ${unit} (${want.toFixed(4)} ± ${tol})`,
        );
    };
    const a = await hitOf(app, onSphere);
    log(
        `ray: na esfera fixa, o ponto (${fmt(a.point)}), a ${a.point[3]!.toFixed(4)} m, normal (${fmt(a.normal)})`,
    );
    near('distância até a esfera', a.point[3]!, 3.5, 2e-3);
    near('altura do ponto na esfera', a.point[1]!, 1.5, 2e-3);
    near('normal da esfera em y', a.normal[1]!, 1, 1e-3, '');
    // O que acertou (C17): a entidade do colisor e o tipo da forma.
    const idOf = (e: object): number => app.world.entityIdOf(e as never)!;
    const named = (label: string, hit: RayQueryHit, entity: number, shape: number): void => {
        log(`ray: ${label}: entidade ${hit.entity} (${entity}), forma ${hit.shape} (${shape})`);
        check(
            hit.entity === entity && hit.shape === shape,
            `ray: ${label} acertou ${hit.entity}/${hit.shape}`,
        );
    };
    named('a esfera fixa', a, idOf(fixed), COLLISION_SHAPE.sphere);
    const b = await hitOf(app, onGround);
    log(`ray: no chão, a ${b.point[3]!.toFixed(4)} m, normal (${fmt(b.normal)})`);
    near('distância até o chão', b.point[3]!, 5, 2e-3);
    near('normal do chão em y', b.normal[1]!, 1, 1e-3, '');
    const m = await hitOf(app, onMesh);
    log(`ray: na malha de triângulos, a ${m.point[3]!.toFixed(4)} m (o tampo a 0,4 m: 4,6)`);
    near('distância até o tampo da malha', m.point[3]!, 4.6, 0.02);
    named('a malha', m, idOf(table), COLLISION_SHAPE.surface);
    const d = await hitOf(app, onBall);
    log(
        `ray: no corpo rígido pousado (raio 0,2), a ${d.point[3]!.toFixed(4)} m (o topo a 0,4 m: 4,6)`,
    );
    near('distância até o corpo rígido', d.point[3]!, 4.6, 0.01);
    named('o corpo rígido', d, idOf(ball), COLLISION_SHAPE.sphere);
    const u = await hitOf(app, up);
    log(`ray: para cima, distância ${u.point[3]!.toFixed(1)} (negativa: nada no caminho)`);
    check(u.point[3]! < 0, `ray: o raio para cima acertou algo a ${u.point[3]!.toFixed(3)} m`);
    check(u.entity === NONE.value, `ray: sem acerto, a entidade é ${u.entity}`);
    const c = await hitOf(app, cast);
    // A esfera de 0,25 a 0,6 do eixo toca a de 0,5 com os centros a 0,75: o centro dela a 1 + √(0,75² − 0,6²).
    const touch = 5 - (1 + Math.sqrt(0.75 ** 2 - 0.6 ** 2));
    log(
        `ray: a esfera lançada (raio 0,25) para a ${c.point[3]!.toFixed(4)} m (${touch.toFixed(4)} pela geometria)`,
    );
    near('distância da esfera lançada', c.point[3]!, touch, 3e-3);
    const s = await hitOf(app, slanted);
    // De (2, 2) na direção (−2, −1)/√5 até a esfera de raio 0,5 em (0, 1): a reta passa pelo centro — distância √5 − 0,5.
    log(
        `ray: o raio inclinado acerta a esfera a ${s.point[3]!.toFixed(4)} m (${(Math.sqrt(5) - 0.5).toFixed(4)})`,
    );
    near('distância do raio inclinado', s.point[3]!, Math.sqrt(5) - 0.5, 2e-3);
    // A consulta acompanha a origem.
    onSphere.origin = [2, 5, 0];
    await steps(app, 3);
    const moved = await hitOf(app, onSphere);
    log(
        `ray: a mesma consulta com a origem levada para x = 2 acerta o chão a ${moved.point[3]!.toFixed(4)} m`,
    );
    near('distância depois de mover a origem', moved.point[3]!, 5, 2e-3);
    close();
}

async function shapes(): Promise<void> {
    const { app, close } = await open();
    ground(app);
    const at = (x: number): [number, number, number] => [x, 1, 0];
    app.world.insert(
        new RigidBody({ shape: 'capsule', radius: 0.3, halfHeight: 0.4, mass: 0, position: at(0) }),
    );
    app.world.insert(
        new RigidBody({
            shape: 'cylinder',
            radius: 0.4,
            halfHeight: 0.5,
            mass: 0,
            position: at(2),
        }),
    );
    app.world.insert(
        new RigidBody({ shape: 'cone', radius: 0.5, halfHeight: 0.5, mass: 0, position: at(4) }),
    );
    const h = 0.5;
    const octahedron = [h, 0, 0, -h, 0, 0, 0, h, 0, 0, -h, 0, 0, 0, h, 0, 0, -h];
    app.world.insert(
        new RigidBody({ shape: 'convex', points: octahedron, mass: 0, position: at(6) }),
    );
    app.world.insert(
        new RigidBody({
            shape: 'compound',
            parts: [
                { shape: 'box', halfExtents: [0.3, 0.1, 0.3], center: [0, 0.4, 0] },
                { shape: 'sphere', radius: 0.2, center: [0, -0.2, 0] },
            ],
            mass: 0,
            position: at(8),
        }),
    );
    // Os raios e o que a geometria manda: o topo da cápsula a 1 + 0,4 + 0,3; o do cilindro a 1,5; o cone a 0,25 do eixo
    // a 1,5 − 0,25 / 0,5 (a base de raio 0,5 a 0,5 e o vértice a 1,5); o octaedro a 0,2 do eixo na face |x| + |y| = 0,5;
    // o tampo da caixa da composição a 1 + 0,4 + 0,1.
    const cases: [string, number, number][] = [
        ['a cápsula', 0, 5 - 1.7],
        ['o cilindro', 2, 5 - 1.5],
        ['o cone', 4.25, 5 - 1.0],
        ['o casco convexo', 6.2, 5 - 1.3],
        ['a composição', 8, 5 - 1.5],
    ];
    const queries = cases.map(
        ([, x]) => new RayQuery({ origin: [x, 5, 0], direction: [0, -1, 0], maxDistance: 20 }),
    );
    for (const q of queries) app.world.insert(q);
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 60);
    for (let i = 0; i < cases.length; i++) {
        const [label, , want] = cases[i]!;
        const got = (await hitOf(app, queries[i]!)).point[3]!;
        log(`shapes: ${label} a ${got.toFixed(4)} m (${want.toFixed(4)})`);
        check(
            Math.abs(got - want) <= 3e-3,
            `shapes: ${label} a ${got.toFixed(4)} m (${want.toFixed(4)} ± 0,003)`,
        );
    }
    close();
}

async function filters(): Promise<void> {
    const { app, close } = await open();
    ground(app);
    // A caixa na camada 2 com o topo a 1,3; a plataforma na camada 2 com o topo a 1,1.
    app.world.insert(
        new RigidBody({
            shape: 'box',
            halfExtents: [0.3, 0.3, 0.3],
            mass: 0,
            position: [0, 1, 0],
            layer: 2,
        }),
    );
    app.world.insert(
        new RigidBody({
            shape: 'box',
            halfExtents: [0.5, 0.1, 1.5],
            mass: 0,
            position: [3, 1, 0],
            layer: 2,
        }),
    );
    const through = new RigidBody({
        shape: 'sphere',
        radius: 0.2,
        mass: 1,
        position: [3, 2, -0.8],
        mask: 1,
    });
    const control = new RigidBody({ shape: 'sphere', radius: 0.2, mass: 1, position: [3, 2, 0.8] });
    app.world.insert(through);
    app.world.insert(control);
    const blind = new RayQuery({
        origin: [0, 5, 0],
        direction: [0, -1, 0],
        maxDistance: 20,
        mask: 1,
    });
    const sees = new RayQuery({
        origin: [0, 5, 0],
        direction: [0, -1, 0],
        maxDistance: 20,
        mask: 2,
    });
    app.world.insert(blind);
    app.world.insert(sees);
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 150);
    const a = (await hitOf(app, blind)).point[3]!;
    const b = (await hitOf(app, sees)).point[3]!;
    log(
        `filters: o raio que não vê a camada 2 acerta o chão a ${a.toFixed(4)} m (5); o que vê, a caixa a ${b.toFixed(4)} m (3,7)`,
    );
    check(Math.abs(a - 5) <= 2e-3, `filters: o raio de máscara 1 a ${a.toFixed(4)} m (5)`);
    check(Math.abs(b - 3.7) <= 2e-3, `filters: o raio de máscara 2 a ${b.toFixed(4)} m (3,7)`);
    const y = async (body: RigidBody): Promise<number> =>
        ((await app.resources.read(body, 'body')) as { pos: number[] }).pos[1]!;
    const yt = await y(through);
    const yc = await y(control);
    log(
        `filters: a bola que só vê o chão pousou a ${yt.toFixed(3)} m (0,2); a de controle, na plataforma a ${yc.toFixed(3)} m (1,3)`,
    );
    check(Math.abs(yt - 0.2) <= 0.01, `filters: a bola de máscara 1 a ${yt.toFixed(3)} m (0,2)`);
    check(Math.abs(yc - 1.3) <= 0.01, `filters: a bola de controle a ${yc.toFixed(3)} m (1,3)`);
    close();
}

async function character(): Promise<void> {
    const { app, close } = await open();
    ground(app);
    const quat = (degrees: number): [number, number, number, number] => {
        const h = (degrees * Math.PI) / 360;
        return [0, 0, Math.sin(h), Math.cos(h)];
    };
    // Uma rampa a `degrees` que nasce do chão em (`x0`, 0) e sobe para +x, na faixa de z em volta de `z`.
    const ramp = (x0: number, z: number, degrees: number): void => {
        const a = (degrees * Math.PI) / 180;
        const mid = [x0 + 2.5 * Math.cos(a), 2.5 * Math.sin(a)];
        app.world.insert(
            new RigidBody({
                shape: 'box',
                mass: 0,
                halfExtents: [2.7, 0.1, 0.9],
                position: [mid[0]! + 0.1 * Math.sin(a), mid[1]! - 0.1 * Math.cos(a), z],
                rotation: quat(degrees),
            }),
        );
    };
    // O chão tem 8 m de lado: quatro raias de 2 m ao longo de z.
    ramp(1, -3, 30);
    ramp(1, -1, 65);
    // Uma parede em x = 3, na raia de z = 1.
    app.world.insert(
        new RigidBody({
            shape: 'box',
            mass: 0,
            halfExtents: [0.2, 2, 0.9],
            position: [3.2, 2, 1],
        }),
    );
    const R = 0.3;
    const H = 0.6;
    const make = (z: number): CharacterController =>
        new CharacterController({ position: [0, 2, z], radius: R, halfHeight: H });
    const climber = make(-3);
    const slider = make(-1);
    const walker = make(1);
    const jumper = make(3);
    for (const c of [climber, slider, walker, jumper]) app.world.insert(c);
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 90);
    const landed = await stateOf(app, jumper);
    log(
        `character: solto a 2 m, pousou com o centro a ${landed.pos[1]!.toFixed(4)} m (raio + meia altura: ${(R + H).toFixed(1)}), no chão: ${landed.vel[3]}`,
    );
    check(
        Math.abs(landed.pos[1]! - (R + H)) < 0.01,
        `character: pousou a ${landed.pos[1]!.toFixed(4)} m (0,9 ± 0,01)`,
    );
    check(landed.vel[3] === 1, 'character: pousado, não se diz no chão');
    // Dois segundos e meio a 1,5 m/s para +x.
    for (const c of [climber, slider, walker]) c.move = [1.5, 0, 0];
    jumper.jump = 4;
    await steps(app, 6);
    jumper.jump = 0;
    const rising = await stateOf(app, jumper);
    await steps(app, 144);
    const up = await stateOf(app, climber);
    const a30 = Math.PI / 6;
    // A 3,75 m da partida: 2,75 m rampa adentro; a esfera de baixo da cápsula encosta com o centro a raio/cos acima.
    const expected = 2.75 * Math.tan(a30) + R / Math.cos(a30) + H;
    log(
        `character: na rampa de 30°, andou até x = ${up.pos[0]!.toFixed(3)} m (3,75) e subiu a ${up.pos[1]!.toFixed(3)} m (${expected.toFixed(3)}), no chão: ${up.vel[3]}`,
    );
    check(
        Math.abs(up.pos[0]! - 3.75) < 0.05,
        `character: na rampa de 30°, x = ${up.pos[0]!.toFixed(3)} (3,75 ± 0,05)`,
    );
    check(
        Math.abs(up.pos[1]! - expected) < 0.05,
        `character: na rampa de 30°, y = ${up.pos[1]!.toFixed(3)} (${expected.toFixed(3)} ± 0,05)`,
    );
    check(up.vel[3] === 1, 'character: na rampa de 30°, não se diz no chão');
    const steep = await stateOf(app, slider);
    log(
        `character: na rampa de 65° (limite de 50°), ficou em x = ${steep.pos[0]!.toFixed(3)} m, y = ${steep.pos[1]!.toFixed(3)} m`,
    );
    check(steep.pos[1]! < 1.3, `character: subiu a rampa de 65° (y = ${steep.pos[1]!.toFixed(3)})`);
    check(steep.pos[0]! < 1.6, `character: subiu a rampa de 65° (x = ${steep.pos[0]!.toFixed(3)})`);
    const wall = await stateOf(app, walker);
    log(
        `character: contra a parede em x = 3, parou em x = ${wall.pos[0]!.toFixed(3)} m (3 − o raio: 2,7)`,
    );
    check(
        Math.abs(wall.pos[0]! - (3 - R)) < 0.02,
        `character: na parede, x = ${wall.pos[0]!.toFixed(3)} (2,7 ± 0,02)`,
    );
    check(
        Math.abs(wall.pos[1]! - (R + H)) < 0.01,
        `character: na parede, y = ${wall.pos[1]!.toFixed(3)} (0,9)`,
    );
    const back = await stateOf(app, jumper);
    log(
        `character: o pulo de 4 m/s — 0,1 s depois a ${rising.pos[1]!.toFixed(3)} m, subindo a ${rising.vel[1]!.toFixed(2)} m/s; 2,4 s depois de volta a ${back.pos[1]!.toFixed(3)} m, no chão: ${back.vel[3]}`,
    );
    check(
        rising.pos[1]! > R + H + 0.2 && rising.vel[1]! > 2,
        'character: o pulo não tirou o personagem do chão',
    );
    check(
        Math.abs(back.pos[1]! - (R + H)) < 0.01 && back.vel[3] === 1,
        'character: depois do pulo, não voltou ao chão',
    );
    // O `Transform` da entidade recebe a posição.
    const transform = climber.transform;
    const t = (await app.resources.read(transform, 'transform')) as { position: number[] };
    log(`character: o Transform da entidade em (${fmt(t.position)}); o estado em (${fmt(up.pos)})`);
    check(
        Math.hypot(
            t.position[0]! - up.pos[0]!,
            t.position[1]! - up.pos[1]!,
            t.position[2]! - up.pos[2]!,
        ) < 1e-4,
        'character: o Transform não recebeu a posição do personagem',
    );
    close();
}

/**
 * O personagem e os corpos (C16): sobe o degrau de 20 cm (com `stepHeight` zero, para nele), empurra a caixa de 20 kg
 * (a de uma tonelada, não),
 * é levado pela plataforma cinemática em que está de pé e pesa nela; a GPU faz tudo, a CPU só move a plataforma.
 */
async function characterBodies(): Promise<void> {
    const { app, close } = await open();
    ground(app);
    const R = 0.3;
    const H = 0.6;
    // Raias de z: o degrau (duas, com e sem degrau), a caixa e a plataforma.
    const step = (z: number): void => {
        app.world.insert(
            new RigidBody({
                shape: 'box',
                mass: 0,
                halfExtents: [1, 0.1, 0.9],
                position: [3, 0.1, z],
            }),
        );
    };
    step(-3);
    step(-1);
    const box = new RigidBody({
        shape: 'box',
        mass: 20,
        halfExtents: [0.25, 0.25, 0.25],
        position: [2, 0.25, 1],
    });
    app.world.insert(box);
    // A caixa de uma tonelada: o atrito dela no chão passa da força dos pés do personagem (0,6 × o peso dele).
    const crate = new RigidBody({
        shape: 'box',
        mass: 1000,
        halfExtents: [0.5, 0.5, 0.4],
        position: [2.25, 0.5, 2],
    });
    app.world.insert(crate);
    const platform = new RigidBody({
        shape: 'box',
        motion: 'kinematic',
        halfExtents: [1, 0.1, 0.9],
        position: [-2, 0.1, 3],
    });
    app.world.insert(platform);
    const make = (x: number, z: number, stepHeight?: number): CharacterController =>
        new CharacterController({
            position: [x, 2, z],
            radius: R,
            halfHeight: H,
            ...(stepHeight === undefined ? {} : { stepHeight }),
        });
    const climber = make(0, -3);
    const blocked = make(0, -1, 0);
    const pusher = make(0, 1);
    const leaner = make(0, 2);
    const rider = make(-2, 3);
    for (const c of [climber, blocked, pusher, leaner, rider]) app.world.insert(c);
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 60);
    const boxStart = (await app.resources.read(box, 'body')) as { pos: number[] };
    const crateStart = (await app.resources.read(crate, 'body')) as { pos: number[] };
    const riderStart = await stateOf(app, rider);
    for (const c of [climber, blocked, pusher, leaner]) c.move = [1.5, 0, 0];
    // A plataforma anda 1 m/s para +x durante 2 s.
    for (let k = 1; k <= 120; k++) {
        platform.moveTo([-2 + k / 60, 0.1, 3]);
        app.step(1 / 60);
        if (k % 30 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    // Em 2 s, a 3 m: em cima do degrau (de 2 a 4 m).
    const up = await stateOf(app, climber);
    await steps(app, 60);
    const stop = await stateOf(app, blocked);
    const boxEnd = (await app.resources.read(box, 'body')) as { pos: number[] };
    const crateEnd = (await app.resources.read(crate, 'body')) as { pos: number[] };
    const ride = await stateOf(app, rider);
    log(
        `characterBodies: o degrau de 20 cm — subiu até x = ${up.pos[0]!.toFixed(3)} m, y = ${up.pos[1]!.toFixed(3)} m (em cima: ${(0.2 + R + H).toFixed(1)}); sem degrau, parou em x = ${stop.pos[0]!.toFixed(3)} m (1,7)`,
    );
    check(
        up.pos[0]! > 2.5 && Math.abs(up.pos[1]! - (0.2 + R + H)) < 0.02,
        `characterBodies: não subiu o degrau (x = ${up.pos[0]!.toFixed(3)}, y = ${up.pos[1]!.toFixed(3)})`,
    );
    check(
        Math.abs(stop.pos[0]! - (2 - R)) < 0.03 && Math.abs(stop.pos[1]! - (R + H)) < 0.02,
        `characterBodies: sem degrau, não parou nele (x = ${stop.pos[0]!.toFixed(3)}, y = ${stop.pos[1]!.toFixed(3)})`,
    );
    const pushed = boxEnd.pos[0]! - boxStart.pos[0]!;
    const leaned = crateEnd.pos[0]! - crateStart.pos[0]!;
    log(
        `characterBodies: a caixa de 20 kg empurrada ${(pushed * 100).toFixed(1)} cm em 3 s (o personagem a 1,5 m/s chega nela em 1 s e a leva 3 m); a de uma tonelada, ${(leaned * 100).toFixed(1)} cm`,
    );
    check(
        pushed > 2.4 && pushed < 3.2,
        `characterBodies: a caixa de 20 kg andou ${(pushed * 100).toFixed(1)} cm (de 240 a 320)`,
    );
    check(
        Math.abs(leaned) < 0.05,
        `characterBodies: a caixa de uma tonelada andou ${(leaned * 100).toFixed(1)} cm (o personagem não a move)`,
    );
    const carried = ride.pos[0]! - riderStart.pos[0]!;
    log(
        `characterBodies: na plataforma que andou 2 m, o personagem parado andou ${carried.toFixed(3)} m, no chão: ${ride.vel[3]}`,
    );
    check(
        Math.abs(carried - 2) < 0.1 && ride.vel[3] === 1,
        `characterBodies: a plataforma não levou o personagem (${carried.toFixed(3)} m)`,
    );
    close();
}

/**
 * O personagem na água (C16): anda 0,6 m por dentro do tanque de PBF com 30 cm de água — as partículas saem da cápsula
 * dele (nenhuma fica dentro) e ele anda o que pediu (a água não o segura: a cápsula é a do que a aplicação manda).
 */
async function characterWater(): Promise<void> {
    const { app, close } = await open();
    tank(app);
    const count = 2400;
    app.world.insert(
        new FluidBody({
            algorithm: 'PBF',
            position: block(count, SPACING, [-0.35, 0.05, -0.35], 7).flat(),
        }),
    );
    const R = 0.15;
    const H = 0.3;
    const walker = new CharacterController({
        position: [-0.3, R + H + 0.02, 0],
        radius: R,
        halfHeight: H,
    });
    app.world.insert(walker);
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 120);
    walker.move = [0.3, 0, 0];
    await steps(app, 120);
    walker.move = [0, 0, 0];
    await steps(app, 30);
    const st = await stateOf(app, walker);
    const f = new Float32Array((await readPool(app, PBFSchema.name)).buffer);
    const stride = PBFSchema.stride / 4;
    let inside = 0;
    for (let i = 0; i < count; i++) {
        const [x, y, z] = [f[i * stride]!, f[i * stride + 1]!, f[i * stride + 2]!];
        const t = Math.min(Math.max(y, st.pos[1]! - H), st.pos[1]! + H);
        const d = Math.hypot(x - st.pos[0]!, y - t, z - st.pos[2]!);
        if (d < R) inside++;
    }
    log(
        `characterWater: o personagem andou até x = ${st.pos[0]!.toFixed(3)} m (0,3) na água; ${inside} partículas dentro da cápsula dele`,
    );
    check(inside === 0, `characterWater: ${inside} partículas dentro do personagem`);
    check(
        Math.abs(st.pos[0]! - 0.3) < 0.03,
        `characterWater: o personagem parou em x = ${st.pos[0]!.toFixed(3)} (0,3)`,
    );
    close();
}

/** O chão de um grafo de geometria (spec 049, T045): o raio e a esfera lançada o acham, e acompanham o grafo. */
async function graphGround(): Promise<void> {
    const { app, close } = await open();
    const side = 16;
    const graph = new NodeGraph({
        nodes: {
            g: nodes.set.grid.with({ resolution: [side + 1, side + 1], size: [4, 4] }),
            h: nodes.math.value.with({ value: 1 }),
            d: nodes.set.displace.with({ scale: 0.3 }),
            n: nodes.set.recomputeNormals,
            out: nodes.set.meshOutput,
        },
        links: [
            ['g.mesh', 'd.mesh'],
            ['h.value', 'd.height'],
            ['d.mesh', 'n.mesh'],
            ['n.mesh', 'out.mesh'],
        ],
    });
    const geometry = new GraphGeometry({
        vertexCapacity: (side + 1) ** 2,
        indexCapacity: 2 * side * side * 3,
    });
    const set = new SetGraph({ graph });
    const floor = set
        .add(geometry)
        .add(new Transform())
        .add(MeshCollider.fromGraph(geometry, { resolution: 24 }));
    app.world.insert(floor);
    const ray = new RayQuery({ origin: [0.3, 5, -0.2], direction: [0, -1, 0], maxDistance: 20 });
    const cast = new RayQuery({
        origin: [-0.5, 5, 0.4],
        direction: [0, -1, 0],
        maxDistance: 20,
        radius: 0.2,
    });
    app.world.insert(ray);
    app.world.insert(cast);
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 120);
    const low = await hitOf(app, ray);
    const lowCast = await hitOf(app, cast);
    log(
        `grafo: raio no chão a ${low.point[1]!.toFixed(4)} m (0,3000), esfera lançada de raio 0,2 com o centro a ${lowCast.point[1]!.toFixed(4)} m (0,5000)`,
    );
    check(
        Math.abs(low.point[1]! - 0.3) < 4e-3,
        `grafo: raio no chão a ${low.point[1]!.toFixed(4)} m (0,3)`,
    );
    check(
        Math.abs(low.normal[1]! - 1) < 2e-2,
        `grafo: normal em y ${low.normal[1]!.toFixed(3)} (1)`,
    );
    check(
        Math.abs(lowCast.point[1]! - 0.5) < 4e-3,
        `grafo: esfera lançada para com o centro a ${lowCast.point[1]!.toFixed(4)} m (0,3 do chão mais o raio, 0,5)`,
    );
    // O grafo sobe o chão: as consultas acompanham, sem leitura de volta.
    set.values.d_scale = 0.6;
    await steps(app, 120);
    const high = await hitOf(app, ray);
    log(`grafo: com o chão a 0,6 m o raio acerta a ${high.point[1]!.toFixed(4)} m`);
    check(
        Math.abs(high.point[1]! - 0.6) < 4e-3,
        `grafo: raio no chão editado a ${high.point[1]!.toFixed(4)} m (0,6)`,
    );
    close();
}

async function main(): Promise<void> {
    if (new URLSearchParams(location.search).get('case') === 'grafo') {
        await graphGround();
        if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
        else log('SPATIALQUERIES SMOKE PASSED');
        return;
    }
    await rays();
    await shapes();
    await filters();
    await character();
    await characterBodies();
    await characterWater();
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('SPATIALQUERIES SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
