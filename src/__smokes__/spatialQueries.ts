// P9 — Smoke das consultas espaciais contra os colliders: o raio e a esfera lançados (`RayQuery`) e o controlador de
// personagem (`CharacterController`), resolvidos na GPU pelo `SpatialQueryFlow`.
//
//   - ray: raios de cima para baixo acertam a esfera fixa (o ponto, a distância e a normal), o chão, uma malha de
//     triângulos (`MeshCollider`) e um corpo rígido pousado; o raio para cima não acerta nada; a esfera lançada toca a
//     esfera fixa onde a soma dos raios manda; a consulta acompanha a origem quando ela muda.
//   - character: a cápsula solta no ar pousa no chão (o centro a raio + meia altura), anda na velocidade pedida, para na
//     parede, sobe a rampa de 30° sem escorregar, não sobe a de 65° (acima do limite de 50°), pula e volta ao chão; o
//     `Transform` da entidade recebe a posição.
// Para rodar: `npm run smoke -- spatialQueries`. Resultado: `SPATIALQUERIES SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    CharacterController,
    createScene,
    MeshCollider,
    RayQuery,
    RigidBody,
    Transform,
    type CharacterControllerState,
    type RayQueryHit,
} from 'clayflow/web';
import { ground } from './support/particleScenes';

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
    app.world.insert(new RigidBody({ shape: 'sphere', radius: 0.5, mass: 0, position: [0, 1, 0] }));
    app.world.insert(
        new MeshCollider({ triangles: boxTriangles([-0.5, 0, -0.5], [0.5, 0.4, 0.5]) }).add(
            new Transform({ position: [4, 0, 0, 1] }),
        ),
    );
    app.world.insert(
        new RigidBody({ shape: 'sphere', radius: 0.2, mass: 1, position: [-3, 0.6, 0] }),
    );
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
    const b = await hitOf(app, onGround);
    log(`ray: no chão, a ${b.point[3]!.toFixed(4)} m, normal (${fmt(b.normal)})`);
    near('distância até o chão', b.point[3]!, 5, 2e-3);
    near('normal do chão em y', b.normal[1]!, 1, 1e-3, '');
    const m = await hitOf(app, onMesh);
    log(`ray: na malha de triângulos, a ${m.point[3]!.toFixed(4)} m (o tampo a 0,4 m: 4,6)`);
    near('distância até o tampo da malha', m.point[3]!, 4.6, 0.02);
    const d = await hitOf(app, onBall);
    log(
        `ray: no corpo rígido pousado (raio 0,2), a ${d.point[3]!.toFixed(4)} m (o topo a 0,4 m: 4,6)`,
    );
    near('distância até o corpo rígido', d.point[3]!, 4.6, 0.01);
    const u = await hitOf(app, up);
    log(`ray: para cima, distância ${u.point[3]!.toFixed(1)} (negativa: nada no caminho)`);
    check(u.point[3]! < 0, `ray: o raio para cima acertou algo a ${u.point[3]!.toFixed(3)} m`);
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

async function main(): Promise<void> {
    await rays();
    await character();
    if (failures.length > 0) log(`FAIL: ${[...new Set(failures)].join(' | ')}`);
    else log('SPATIALQUERIES SMOKE PASSED');
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
