// Spec 046, fase D — Smoke das formas de colisão e dos pares de forma.
//
// Pelo caminho de autoria, contra a referência em 64 bits na mesma representação (`physics/reference/shapes.ts`):
//   - rays: uma esfera, uma caixa, uma caixa arredondada, uma cápsula, um cilindro, um cone, um casco convexo (um
//     prisma de seis lados, arredondado) e uma composição (uma caixa e uma cápsula em T), rodados, sobre um chão; dez
//     raios (`RayQuery`) por forma, de direções espalhadas: a distância do acerto é a da referência e a normal, a da
//     forma acertada.
//   - rest: uma folha de partículas soltas (XPBD) cai sobre as mesmas formas: ao longo da queda, toda forma é tocada
//     (uma partícula chega à distância do raio de contato da superfície dela) e nenhuma partícula entra numa forma
//     além da tolerância; as que pousam nas formas planas ficam.
// Para rodar: `npm run smoke -- shapePairs`. Resultado: `SHAPEPAIRS SMOKE PASSED` ou `FAIL: …`.
import { Application, createScene, RayQuery, SoftBody } from 'clayflow/web';
import { XPBDSoftSchema } from '../elements/physics/bodies/schemas';
import {
    BoxCollider,
    CapsuleCollider,
    CompoundCollider,
    ConeCollider,
    ConvexCollider,
    CylinderCollider,
    SphereCollider,
} from '../elements/physics/colliders';
import {
    hullDistance,
    rotate,
    rotateInverse,
    shapeDistance,
    type Quat,
    type ShapeKind,
    type Vec3,
} from '../elements/physics/reference/shapes';
import { readPool } from './support/extensionScenes';
import { gravity, rng } from './support/particleScenes';

function log(msg: string): void {
    console.log(`[shapePairs] ${msg}`);
    const el = document.getElementById('log');
    if (el !== null) el.textContent += `${msg}\n`;
}

const failures: string[] = [];
function check(ok: boolean, msg: string): void {
    if (!ok) failures.push(msg);
}

/** Uma forma parada da cena: o tipo, as medidas, o centro e a rotação; o casco convexo, pelos pontos dele. */
interface Placed {
    readonly name: string;
    readonly kind: ShapeKind;
    readonly dims: readonly number[];
    readonly center: Vec3;
    readonly rotation: Quat;
    /** Os pontos do casco convexo (a forma é o casco deles, com o arredondamento de `dims[3]`). */
    readonly points?: readonly number[];
    /** A forma é filha de uma composição com este nome (inserida uma vez, com as irmãs). */
    readonly compound?: string;
}

const about = (axis: Vec3, degrees: number): Quat => {
    const half = (degrees * Math.PI) / 360;
    const s = Math.sin(half);
    return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
};
const IDENTITY: Quat = [0, 0, 0, 1];

const GROUND: Placed = {
    name: 'chão',
    kind: 'box',
    dims: [8, 0.5, 6, 0],
    center: [0, -0.5, 0],
    rotation: IDENTITY,
};

const SHAPES: readonly Placed[] = [
    {
        name: 'esfera',
        kind: 'sphere',
        dims: [0.35, 0, 0, 0],
        center: [-3.75, 0.6, 0],
        rotation: IDENTITY,
    },
    {
        name: 'caixa',
        kind: 'box',
        dims: [0.4, 0.25, 0.3, 0],
        center: [-2.25, 0.6, 0],
        rotation: IDENTITY,
    },
    {
        name: 'caixa arredondada',
        kind: 'box',
        dims: [0.3, 0.2, 0.25, 0.08],
        center: [-0.75, 0.6, 0],
        rotation: IDENTITY,
    },
    {
        name: 'cápsula',
        kind: 'capsule',
        dims: [0.35, 0.2, 0, 0],
        center: [0.75, 0.6, 0],
        rotation: about([0, 0, 1], 60),
    },
    {
        name: 'cilindro',
        kind: 'cylinder',
        dims: [0.3, 0.3, 0, 0.04],
        center: [2.25, 0.6, 0],
        rotation: about([1, 0, 0], 40),
    },
    {
        name: 'cone',
        kind: 'cone',
        dims: [0.4, 0.35, 0, 0.03],
        center: [3.75, 0.7, 0],
        rotation: about([0, 0, 1], -25),
    },
    {
        name: 'casco',
        kind: 'box',
        dims: [0, 0, 0, 0.03],
        center: [5.25, 0.65, 0],
        rotation: about([Math.SQRT1_2, 0, Math.SQRT1_2], 35),
        points: Array.from({ length: 12 }, (_, i) => [
            0.3 * Math.cos((i % 6) * (Math.PI / 3)),
            i < 6 ? -0.25 : 0.25,
            0.3 * Math.sin((i % 6) * (Math.PI / 3)),
        ]).flat(),
    },
    // A composição: uma caixa deitada e uma cápsula em pé sobre ela (um T), paradas.
    {
        name: 'composição',
        kind: 'box',
        dims: [0.4, 0.1, 0.15, 0],
        center: [-5.25, 0.5, 0],
        rotation: about([0, 1, 0], 30),
        compound: 'T',
    },
    {
        name: 'composição',
        kind: 'capsule',
        dims: [0.2, 0.1, 0, 0],
        center: [-5.25, 0.85, 0],
        rotation: about([0, 0, 1], 10),
        compound: 'T',
    },
];

/** O colisor de casco de uma forma dada por pontos (o casco e o centro da caixa dele). */
const convexOf = (s: Placed): ConvexCollider =>
    new ConvexCollider({
        points: s.points!,
        center: [...s.center],
        rotation: [...s.rotation],
        round: s.dims[3] ?? 0,
    });
const HULLS = new Map(SHAPES.filter((s) => s.points !== undefined).map((s) => [s, convexOf(s)]));

/** O colisor de uma forma analítica. */
function colliderOf(
    s: Placed,
): BoxCollider | SphereCollider | CapsuleCollider | CylinderCollider | ConeCollider {
    const [a, b, c, round] = s.dims as [number, number, number, number];
    const center = [...s.center];
    const rotation = [...s.rotation];
    if (s.kind === 'sphere') return new SphereCollider({ radius: a, center: [...center, 1] });
    if (s.kind === 'box')
        return new BoxCollider({ halfExtents: [a, b, c, round], center: [...center, 0] });
    if (s.kind === 'capsule')
        return new CapsuleCollider({ halfHeight: a, radius: b, center, rotation });
    if (s.kind === 'cylinder')
        return new CylinderCollider({ halfHeight: a, radius: b, round, center, rotation });
    return new ConeCollider({ halfHeight: a, radius: b, round, center, rotation });
}

function insert(app: Application, s: Placed): void {
    if (s.points !== undefined) {
        app.world.insert(convexOf(s));
        return;
    }
    if (s.compound === undefined) {
        app.world.insert(colliderOf(s));
        return;
    }
    // A composição entra uma vez, com a primeira filha: as filhas com a pose delas (a caixa com rotação própria).
    const parts = SHAPES.filter((x) => x.compound === s.compound);
    if (parts[0] !== s) return;
    app.world.insert(
        new CompoundCollider(
            parts.map((part) => {
                const collider = colliderOf(part);
                return collider instanceof BoxCollider
                    ? { shape: collider, rotation: [...part.rotation] }
                    : collider;
            }),
        ),
    );
}

/** A distância com sinal de `p` à cena de referência e a normal da forma mais próxima. */
function sceneDistance(p: Vec3): { dist: number; normal: Vec3; shape: string } {
    let best = { dist: Infinity, normal: [0, 1, 0] as Vec3, shape: '' };
    for (const s of [GROUND, ...SHAPES]) {
        // O casco: no referencial dele (em volta do centro da caixa dos pontos).
        const convex = HULLS.get(s);
        const center = convex === undefined ? s.center : (convex.data.center as unknown as Vec3);
        const local = rotateInverse(s.rotation, [
            p[0] - center[0],
            p[1] - center[1],
            p[2] - center[2],
        ]);
        const hit =
            convex === undefined
                ? shapeDistance(s.kind, s.dims, local)
                : hullDistance(convex.hull, s.dims[3] ?? 0, local);
        if (hit.dist < best.dist)
            best = { dist: hit.dist, normal: rotate(s.rotation, hit.normal), shape: s.name };
    }
    return best;
}

/** O raio na cena de referência, pela mesma marcha (em 64 bits, até encostar): a distância, ou −1 sem acerto. */
function marchReference(origin: Vec3, dir: Vec3, reach: number): number {
    let t = 0;
    for (let k = 0; k < 4096; k++) {
        const d = sceneDistance([
            origin[0] + dir[0] * t,
            origin[1] + dir[1] * t,
            origin[2] + dir[2] * t,
        ]).dist;
        if (d < 1e-9) return t;
        t += d;
        if (t > reach) return -1;
    }
    return t;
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
    gravity(app);
    for (const s of [GROUND, ...SHAPES]) insert(app, s);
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

async function caseRays(): Promise<void> {
    const { app, close } = await open();
    const r = rng(46);
    const rays: { shape: Placed; origin: Vec3; dir: Vec3; query: RayQuery }[] = [];
    for (const shape of SHAPES) {
        // A composição: os dez raios miram a primeira filha (a segunda é acertada pelos que passam por ela).
        if (
            shape.compound !== undefined
            && SHAPES.find((x) => x.compound === shape.compound) !== shape
        )
            continue;
        for (let i = 0; i < 10; i++) {
            // De cima e dos lados (não de baixo do chão), mirando perto do centro da forma.
            const y = 0.15 + 0.8 * r();
            const phi = 2 * Math.PI * r();
            const out: Vec3 = [
                Math.sqrt(1 - y * y) * Math.cos(phi),
                y,
                Math.sqrt(1 - y * y) * Math.sin(phi),
            ];
            const origin: Vec3 = [
                shape.center[0] + 2 * out[0],
                shape.center[1] + 2 * out[1],
                shape.center[2] + 2 * out[2],
            ];
            const aim: Vec3 = [
                shape.center[0] + 0.1 * (r() - 0.5) - origin[0],
                shape.center[1] + 0.1 * (r() - 0.5) - origin[1],
                shape.center[2] + 0.1 * (r() - 0.5) - origin[2],
            ];
            const l = Math.hypot(aim[0], aim[1], aim[2]);
            const dir: Vec3 = [aim[0] / l, aim[1] / l, aim[2] / l];
            const query = new RayQuery({ origin, direction: dir, maxDistance: 6 });
            app.world.insert(query);
            rays.push({ shape, origin, dir, query });
        }
    }
    await app.whenReady({ timeoutMs: 180_000 });
    await steps(app, 4);
    let worst = 0;
    let worstNormal = 1;
    let normals = 0;
    for (const ray of rays) {
        const hit = (await app.resources.read(ray.query, 'hit')) as {
            point: number[];
            normal: number[];
        };
        const got = hit.point[3]!;
        const want = marchReference(ray.origin, ray.dir, 6);
        const error = Math.abs(got - want);
        worst = Math.max(worst, error);
        check(
            want > 0 && error <= 3e-3 * Math.max(1, want),
            `rays/${ray.shape.name}: o raio acertou a ${got.toFixed(5)} m (referência ${want.toFixed(5)})`,
        );
        if (!(want > 0)) continue;
        const at: Vec3 = [
            ray.origin[0] + ray.dir[0] * want,
            ray.origin[1] + ray.dir[1] * want,
            ray.origin[2] + ray.dir[2] * want,
        ];
        // Longe de uma aresta (a normal não muda a 1 cm em volta): a normal da GPU é a da forma acertada.
        const here = sceneDistance(at).normal;
        const steady = [
            [0.01, 0, 0],
            [0, 0.01, 0],
            [0, 0, 0.01],
        ].every((e) => {
            const a = sceneDistance([at[0] + e[0]!, at[1] + e[1]!, at[2] + e[2]!]).normal;
            const b = sceneDistance([at[0] - e[0]!, at[1] - e[1]!, at[2] - e[2]!]).normal;
            const dot = (n: Vec3): number => n[0] * here[0] + n[1] * here[1] + n[2] * here[2];
            return dot(a) > 0.995 && dot(b) > 0.995;
        });
        if (!steady) continue;
        normals++;
        const cos = hit.normal[0]! * here[0] + hit.normal[1]! * here[1] + hit.normal[2]! * here[2];
        worstNormal = Math.min(worstNormal, cos);
        check(
            cos > 0.99,
            `rays/${ray.shape.name}: a normal difere da referência (cosseno ${cos.toFixed(4)})`,
        );
    }
    log(
        `rays: ${rays.length} raios; maior erro de distância ${worst.toExponential(2)} m; ${normals} normais `
            + `conferidas, o menor cosseno ${worstNormal.toFixed(5)}`,
    );
    check(normals >= rays.length / 2, `rays: só ${normals} normais conferidas`);
    close();
}

/** Partículas por fileira da folha (ao longo de x, sobre todas as formas). */
const COLUMNS = 80;

async function caseRest(): Promise<void> {
    const { app, close } = await open();
    const r = rng(9);
    const side = 13;
    const position: number[] = [];
    for (let i = 0; i < side * COLUMNS; i++) {
        const x = -5.9 + (11.8 * (i % COLUMNS)) / (COLUMNS - 1) + (r() - 0.5) * 0.02;
        const z = -0.45 + (0.9 * Math.floor(i / COLUMNS)) / (side - 1) + (r() - 0.5) * 0.02;
        position.push(x, 1.6, z);
    }
    app.world.insert(new SoftBody({ algorithm: 'XPBD', position, mass: 0.01 }));
    await app.whenReady({ timeoutMs: 180_000 });
    const stride = XPBDSoftSchema.stride / 4;
    const radius = SoftBody.CONTACT_RADIUS;
    /** A menor distância de uma partícula a cada forma, ao longo da queda e no repouso. */
    const closest = new Map<string, number>(SHAPES.map((s) => [s.name, Infinity]));
    let deepest = Infinity;
    const sample = async (): Promise<Float32Array> => {
        const all = new Float32Array((await readPool(app, XPBDSoftSchema.name)).buffer);
        for (let i = 0; i < side * COLUMNS; i++) {
            const p: Vec3 = [all[i * stride]!, all[i * stride + 1]!, all[i * stride + 2]!];
            const near = sceneDistance(p);
            deepest = Math.min(deepest, near.dist);
            if (near.shape !== GROUND.name)
                closest.set(near.shape, Math.min(closest.get(near.shape)!, near.dist));
        }
        return all;
    };
    // A queda: as partículas tocam cada forma (e escorregam das redondas); lidas a cada 2 quadros.
    for (let frame = 0; frame < 60; frame += 2) {
        await steps(app, 2);
        await sample();
    }
    await steps(app, 120);
    const all = await sample();
    let onShapes = 0;
    for (let i = 0; i < side * COLUMNS; i++) {
        const p: Vec3 = [all[i * stride]!, all[i * stride + 1]!, all[i * stride + 2]!];
        const near = sceneDistance(p);
        if (near.shape !== GROUND.name && near.dist < radius + 0.02) onShapes++;
    }
    log(
        `rest: a partícula mais funda a ${deepest.toFixed(4)} m da superfície (o raio de contato é ${radius}); a mais `
            + `próxima de cada forma: ${[...closest].map(([k, v]) => `${k} ${v.toFixed(4)}`).join(', ')}; `
            + `${onShapes} pousadas nas formas`,
    );
    check(
        deepest >= radius - 5e-3,
        `rest: uma partícula entrou ${(radius - deepest).toFixed(4)} m numa forma`,
    );
    for (const [name, d] of closest)
        check(
            d <= radius + 0.01,
            `rest: nenhuma partícula tocou a forma ${name} (a mais próxima a ${d} m)`,
        );
    check(onShapes >= 6, `rest: só ${onShapes} partículas pousadas nas formas`);
    close();
}

async function main(): Promise<void> {
    await caseRays();
    await caseRest();
    if (failures.length === 0) log('SHAPEPAIRS SMOKE PASSED');
    else log(`FAIL: ${failures.join(' | ')}`);
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
