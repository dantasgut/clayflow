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
//   - pairs: a matriz de pares do solver de corpos — cada uma de sete formas (esfera, caixa, caixa arredondada,
//     cápsula, cilindro, cone, casco) como corpo, encostada em cada uma das sete como colisor parado (49 pares), sem
//     gravidade: os contatos que a GPU grava num passo são os da referência em 64 bits (`physics/reference/pairs.ts`)
//     na mesma pose — a profundidade do mais fundo, a normal, os pontos na superfície da forma parada e a contagem.
//   - fall: os mesmos 49 pares com gravidade, o corpo solto dez centímetros acima da forma parada, sobre um chão: em
//     3 s nenhum corpo entra na forma parada nem no chão além de 1 cm (pela referência, na pose final) nem é lançado.
// Para rodar: `npm run smoke -- shapePairs`. Resultado: `SHAPEPAIRS SMOKE PASSED` ou `FAIL: …`.
import {
    Application,
    createScene,
    GravityField,
    LCPFlow,
    RayQuery,
    RigidBody,
    SoftBody,
} from 'clayflow/web';
import type { StagingBufferSpec, StorageBufferSpec } from 'clayflow/web';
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
import {
    shapePair,
    worldDistance,
    type PairContact,
    type PlacedShape,
} from '../elements/physics/reference/pairs';
import type { RigidBodyPartShape } from '../elements/physics/bodies';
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

// ── A matriz de pares do solver de corpos ────────────────────────────────────────────────────────────────────────

/** Um colisor de forma convexa (o de um corpo, ou um parado). */
type ShapeCollider =
    | BoxCollider
    | SphereCollider
    | CapsuleCollider
    | CylinderCollider
    | ConeCollider
    | ConvexCollider;

const quatMul = (a: Quat, b: Quat): Quat => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/**
 * A forma de um colisor no mundo, para a referência: o centro e a rotação dele levados pela pose de quem o carrega (a
 * posição do centro de massa e a rotação do corpo; a identidade no colisor parado).
 */
function placedOf(collider: ShapeCollider, pos: Vec3, rot: Quat): PlacedShape {
    const center = collider.data.center as number[];
    const at = rotate(rot, [center[0]!, center[1]!, center[2]!]);
    const position: Vec3 = [pos[0] + at[0], pos[1] + at[1], pos[2] + at[2]];
    if (collider instanceof SphereCollider)
        return { kind: 'sphere', dims: [collider.data.radius, 0, 0, 0], position, rotation: rot };
    if (collider instanceof BoxCollider)
        return { kind: 'box', dims: collider.data.halfExtents, position, rotation: rot };
    const rotation = quatMul(rot, collider.data.rotation as unknown as Quat);
    if (collider instanceof ConvexCollider)
        return {
            kind: 'convex',
            dims: collider.data.dims,
            position,
            rotation,
            hull: collider.hull,
        };
    const kind =
        collider instanceof CapsuleCollider
            ? 'capsule'
            : collider instanceof CylinderCollider
              ? 'cylinder'
              : 'cone';
    return { kind, dims: collider.data.dims, position, rotation };
}

const prismOf = (radius: number, half: number): number[] =>
    Array.from({ length: 12 }, (_, i) => [
        radius * Math.cos((i % 6) * (Math.PI / 3)),
        i < 6 ? -half : half,
        radius * Math.sin((i % 6) * (Math.PI / 3)),
    ]).flat();

/** As formas que caem (corpos), em vocabulário do corpo rígido. */
const MOVING: readonly { name: string; shape: RigidBodyPartShape }[] = [
    { name: 'esfera', shape: { shape: 'sphere', radius: 0.15 } },
    { name: 'caixa', shape: { shape: 'box', halfExtents: [0.15, 0.1, 0.12] } },
    {
        name: 'caixa arredondada',
        shape: { shape: 'box', halfExtents: [0.12, 0.08, 0.1], radius: 0.03 },
    },
    { name: 'cápsula', shape: { shape: 'capsule', radius: 0.08, halfHeight: 0.15 } },
    { name: 'cilindro', shape: { shape: 'cylinder', radius: 0.12, halfHeight: 0.1 } },
    { name: 'cone', shape: { shape: 'cone', radius: 0.12, halfHeight: 0.12 } },
    { name: 'casco', shape: { shape: 'convex', points: prismOf(0.12, 0.1) } },
];

/** As formas paradas (colisores), no centro da célula de cada par. */
const FIXED: readonly { name: string; make: (center: Vec3) => ShapeCollider }[] = [
    { name: 'esfera', make: (c) => new SphereCollider({ radius: 0.3, center: [...c, 1] }) },
    {
        name: 'caixa',
        make: (c) => new BoxCollider({ halfExtents: [0.35, 0.2, 0.3, 0], center: [...c, 1] }),
    },
    {
        name: 'caixa arredondada',
        make: (c) => new BoxCollider({ halfExtents: [0.3, 0.15, 0.25, 0.05], center: [...c, 1] }),
    },
    {
        name: 'cápsula',
        make: (c) =>
            new CapsuleCollider({
                halfHeight: 0.3,
                radius: 0.15,
                center: [...c],
                rotation: [...about([0, 0, 1], 90)],
            }),
    },
    {
        name: 'cilindro',
        make: (c) => new CylinderCollider({ halfHeight: 0.2, radius: 0.3, center: [...c] }),
    },
    {
        name: 'cone',
        make: (c) => new ConeCollider({ halfHeight: 0.25, radius: 0.3, center: [...c] }),
    },
    {
        name: 'casco',
        make: (c) => new ConvexCollider({ points: prismOf(0.3, 0.2), center: [...c] }),
    },
];

const CELL = 2;
const cellOf = (i: number, j: number): Vec3 => [
    (i - (MOVING.length - 1) / 2) * CELL,
    1,
    (j - (FIXED.length - 1) / 2) * CELL,
];

/** A profundidade do contato mais fundo entre as formas (negativa: a folga), pela referência. */
const deepest = (a: PlacedShape, b: PlacedShape): number =>
    Math.max(-Infinity, ...shapePair(a, b, 1).map((c) => c.depth));

interface PairCell {
    readonly name: string;
    readonly body: RigidBody;
    readonly moving: ShapeCollider;
    readonly fixed: PlacedShape;
}

/**
 * Os 49 pares numa cena: em cada célula a forma parada e, acima dela, o corpo — inclinado e deslocado para o lado,
 * na altura em que a folga entre os dois é `gap` (negativa: a penetração), achada por bisseção na referência.
 */
async function pairScene(
    acceleration: readonly [number, number, number],
    gap: number,
    floor: boolean,
): Promise<{ app: Application; flow: LCPFlow; cells: PairCell[]; close: () => void }> {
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
    app.world.insert(new GravityField({ acceleration: [...acceleration, 0] }));
    if (floor)
        app.world.insert(
            new BoxCollider({ halfExtents: [12, 0.5, 12, 0], center: [0, -0.5, 0, 1] }),
        );
    const tilt = about([Math.SQRT1_2, 0, Math.SQRT1_2], 20);
    const cells: PairCell[] = [];
    for (const [i, moving] of MOVING.entries())
        for (const [j, still] of FIXED.entries()) {
            const center = cellOf(i, j);
            const collider = still.make(center);
            app.world.insert(collider);
            const fixed = placedOf(collider, [0, 0, 0], IDENTITY);
            // A altura do corpo: a que deixa a folga pedida (a profundidade cai quando o corpo sobe).
            const at = (y: number): RigidBody =>
                new RigidBody({
                    ...moving.shape,
                    mass: 1,
                    position: [center[0] + 0.04, y, center[2] + 0.03],
                    rotation: [...tilt],
                    linearDamping: 0,
                    angularDamping: 0,
                });
            const shapeOf = (body: RigidBody): ShapeCollider =>
                body.attached.find(
                    (r): r is ShapeCollider =>
                        r instanceof BoxCollider
                        || r instanceof SphereCollider
                        || r instanceof CapsuleCollider
                        || r instanceof CylinderCollider
                        || r instanceof ConeCollider
                        || r instanceof ConvexCollider,
                )!;
            const poseOf = (body: RigidBody): PlacedShape => {
                const pos = body.data.pos as number[];
                return placedOf(shapeOf(body), [pos[0]!, pos[1]!, pos[2]!], tilt);
            };
            let lo = center[1];
            let hi = center[1] + 2;
            for (let k = 0; k < 48; k++) {
                const mid = 0.5 * (lo + hi);
                if (deepest(poseOf(at(mid)), fixed) > -gap) lo = mid;
                else hi = mid;
            }
            const body = at(0.5 * (lo + hi));
            app.world.insert(body);
            cells.push({
                name: `${moving.name} em ${still.name}`,
                body,
                moving: shapeOf(body),
                fixed,
            });
        }
    await app.whenReady({ timeoutMs: 120_000 });
    const flow = app.flows.resolve('LCPSchema')?.flow;
    if (!(flow instanceof LCPFlow)) throw new Error('LCPFlow não registrado para LCPSchema');
    return {
        app,
        flow,
        cells,
        close: () => {
            app.dispose();
            canvas.remove();
        },
    };
}

async function readWords(
    app: Application,
    source: StorageBufferSpec,
    byteSize: number,
    tag: string,
): Promise<ArrayBuffer> {
    const staging = app.core.create<StagingBufferSpec>({
        kind: 'buffer',
        subkind: 'staging',
        discriminator: `shape_pairs_${tag}_${byteSize}`,
        byteSize,
    });
    app.core.record('shape-pairs-readback', (frame) => {
        frame.copy(source, staging, byteSize);
    });
    app.core.submit();
    const data = await app.core.readback(staging);
    app.core.destroy(staging);
    return data;
}

/** A pose do corpo lida da GPU: a posição do centro de massa e a rotação. */
async function bodyPose(app: Application, body: RigidBody): Promise<{ p: Vec3; q: Quat; v: Vec3 }> {
    const r = (await app.resources.read(body, 'body')) as
        | { pos: number[]; rot: number[]; vel: number[] }
        | undefined;
    if (r === undefined) throw new Error('corpo sem leitura');
    return {
        p: [r.pos[0]!, r.pos[1]!, r.pos[2]!],
        q: [r.rot[0]!, r.rot[1]!, r.rot[2]!, r.rot[3]!],
        v: [r.vel[0]!, r.vel[1]!, r.vel[2]!],
    };
}

/** Os contatos num texto curto (o ponto em mm relativos ao primeiro e a profundidade em mm), para o relato de uma falha. */
const listOf = (list: readonly PairContact[]): string =>
    list
        .map(
            (c) =>
                `(${c.point.map((v, k) => ((v - list[0]!.point[k]!) * 1000).toFixed(1)).join(', ')}; ${(c.depth * 1000).toFixed(3)})`,
        )
        .join(' ');

/** Penetração do par no caso `pairs` (m) e as tolerâncias da comparação com a referência. */
const PAIR_DEPTH = 0.005;
const PAIR_DEPTH_TOLERANCE = 1.5e-3;
const PAIR_SURFACE_TOLERANCE = 2e-3;
const PAIR_NORMAL_COSINE = 0.995;
/** Um ponto da referência a menos disto de tocar (m) pode ou não dar contato em 32 bits. */
const PAIR_EDGE = 1e-5;

async function casePairs(): Promise<void> {
    const { app, flow, cells, close } = await pairScene([0, 0, 0], -PAIR_DEPTH, false);
    app.step(1 / 60);
    const buffers = flow.contactBuffers();
    const header = new Uint32Array(
        await readWords(app, buffers.counter, buffers.counter.byteSize, 'counter'),
    );
    const total = Math.min(header[0] ?? 0, buffers.capacity);
    const raw =
        total === 0 || buffers.contacts === null
            ? new ArrayBuffer(0)
            : await readWords(app, buffers.contacts, total * buffers.recordBytes, 'contacts');
    const f = new Float32Array(raw);
    const words = buffers.recordBytes / 4;
    // Os contatos de cada célula, pela posição do ponto (as células estão a 2 m uma da outra).
    const found = new Map<string, PairContact[]>();
    for (let k = 0; k < total; k++) {
        const w = k * words;
        const point: Vec3 = [f[w]!, f[w + 1]!, f[w + 2]!];
        const key = `${Math.round(point[0] / CELL + (MOVING.length - 1) / 2)},${Math.round(point[2] / CELL + (FIXED.length - 1) / 2)}`;
        const list = found.get(key) ?? [];
        list.push({
            point,
            depth: f[w + 3]!,
            normal: [f[w + 4]!, f[w + 5]!, f[w + 6]!],
            feature: 0,
        });
        found.set(key, list);
    }
    let worstDepth = 0;
    let worstSurface = 0;
    let worstNormal = 1;
    let counted = 0;
    for (const [n, cell] of cells.entries()) {
        const key = `${Math.floor(n / FIXED.length)},${n % FIXED.length}`;
        const gpu = found.get(key) ?? [];
        const pos = cell.body.data.pos as number[];
        const rot = cell.body.data.rot as unknown as Quat;
        const moving = placedOf(cell.moving, [pos[0]!, pos[1]!, pos[2]!], rot);
        // Sem velocidade, só os pontos com penetração dão contato (a margem zero na referência: os candidatos que
        // tocam, reduzidos a quatro, como na GPU). Um ponto a menos de `PAIR_EDGE` de tocar pode cair de um lado ou
        // do outro em 32 bits: a contagem da GPU fica entre as duas.
        const reference = shapePair(moving, cell.fixed, PAIR_EDGE);
        const certain = shapePair(moving, cell.fixed, -PAIR_EDGE).length;
        if (gpu.length === 0 || reference.length === 0) {
            check(
                false,
                `pairs/${cell.name}: ${gpu.length} contatos na GPU, ${reference.length} na referência`,
            );
            continue;
        }
        counted += gpu.length;
        const deep = (list: readonly PairContact[]): number =>
            Math.max(...list.map((c) => c.depth));
        const depthError = Math.abs(deep(gpu) - deep(reference));
        worstDepth = Math.max(worstDepth, depthError);
        check(
            depthError <= PAIR_DEPTH_TOLERANCE,
            `pairs/${cell.name}: o mais fundo ${(deep(gpu) * 1000).toFixed(2)} mm na GPU, ${(deep(reference) * 1000).toFixed(2)} mm na referência`,
        );
        for (const c of gpu) {
            // A normal é a do contato da referência mais próximo; o ponto fica na superfície da forma parada.
            const near = reference.reduce((best, r) =>
                Math.hypot(
                    r.point[0] - c.point[0],
                    r.point[1] - c.point[1],
                    r.point[2] - c.point[2],
                )
                < Math.hypot(
                    best.point[0] - c.point[0],
                    best.point[1] - c.point[1],
                    best.point[2] - c.point[2],
                )
                    ? r
                    : best,
            );
            const cosine =
                c.normal[0] * near.normal[0]
                + c.normal[1] * near.normal[1]
                + c.normal[2] * near.normal[2];
            worstNormal = Math.min(worstNormal, cosine);
            check(
                cosine >= PAIR_NORMAL_COSINE,
                `pairs/${cell.name}: a normal difere da referência (cosseno ${cosine.toFixed(4)})`,
            );
            const surface = Math.abs(worldDistance(cell.fixed, c.point).dist);
            worstSurface = Math.max(worstSurface, surface);
            check(
                surface <= PAIR_SURFACE_TOLERANCE,
                `pairs/${cell.name}: um ponto a ${(surface * 1000).toFixed(2)} mm da superfície da forma parada`,
            );
        }
        check(
            gpu.length >= certain && gpu.length <= reference.length,
            `pairs/${cell.name}: ${gpu.length} contatos na GPU, de ${certain} a ${reference.length} na referência — GPU ${listOf(gpu)}; referência ${listOf(reference)}`,
        );
    }
    log(
        `pairs: ${cells.length} pares, ${counted} contatos — pior erro do mais fundo ${worstDepth.toExponential(2)} m; pior ponto a ${worstSurface.toExponential(2)} m da superfície; pior cosseno da normal ${worstNormal.toFixed(7)}`,
    );
    close();
}

/** Altura da queda (m), a duração (quadros) e os limites do caso `fall`. */
const FALL_HEIGHT = 0.1;
const FALL_FRAMES = 180;
const FALL_DEPTH = 0.01;
const FALL_SPEED = 6;

async function caseFall(): Promise<void> {
    const { app, cells, close } = await pairScene([0, -9.81, 0], FALL_HEIGHT, true);
    await steps(app, FALL_FRAMES);
    const floor: PlacedShape = {
        kind: 'box',
        dims: [12, 0.5, 12, 0],
        position: [0, -0.5, 0],
        rotation: IDENTITY,
    };
    let worst = -Infinity;
    let fastest = 0;
    let resting = 0;
    for (const cell of cells) {
        const pose = await bodyPose(app, cell.body);
        if (![...pose.p, ...pose.q, ...pose.v].every(Number.isFinite)) {
            check(false, `fall/${cell.name}: a pose não é finita`);
            continue;
        }
        const moving = placedOf(cell.moving, pose.p, pose.q);
        const depth = Math.max(deepest(moving, cell.fixed), deepest(moving, floor));
        const speed = Math.hypot(...pose.v);
        worst = Math.max(worst, depth);
        fastest = Math.max(fastest, speed);
        if (speed < 0.05) resting++;
        check(
            depth <= FALL_DEPTH,
            `fall/${cell.name}: entrou ${(depth * 100).toFixed(2)} cm (limite ${FALL_DEPTH * 100} cm)`,
        );
        check(speed <= FALL_SPEED, `fall/${cell.name}: a ${speed.toFixed(2)} m/s (lançado)`);
        check(pose.p[1] > -0.05, `fall/${cell.name}: abaixo do chão (y = ${pose.p[1].toFixed(3)})`);
    }
    log(
        `fall: ${cells.length} pares em ${FALL_FRAMES} quadros — a maior penetração ${(worst * 100).toFixed(2)} cm; o corpo mais rápido a ${fastest.toFixed(2)} m/s; ${resting} parados`,
    );
    close();
}

async function main(): Promise<void> {
    await caseRays();
    await caseRest();
    await casePairs();
    await caseFall();
    if (failures.length === 0) log('SHAPEPAIRS SMOKE PASSED');
    else log(`FAIL: ${failures.join(' | ')}`);
}

main().catch((err: unknown) => {
    log(`FAIL: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});
