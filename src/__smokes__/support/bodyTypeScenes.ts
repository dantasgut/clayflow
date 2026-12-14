// As cenas do smoke `bodyTypes` (spec 045, T067): um corpo de cada tipo, criado só com o vocabulário do tipo, num chão
// rígido, deslocados todos de `offset` (o caso `longe`). Nada cita algoritmo: cada tipo escolhe o solver dele.
import {
    ArticulatedBody,
    BoxGeometry,
    Cloth,
    FluidBody,
    GranularBody,
    GravityField,
    MechanicalMaterial,
    ParticlePhysics,
    PointSpriteMaterial,
    RigidBody,
    Rod,
    SoftBody,
    StandardMaterial,
    Transform,
} from 'clayflow/web';
import type { Application } from 'clayflow/web';

export type Vec3 = [number, number, number];

export const add = (a: readonly number[], b: readonly number[]): Vec3 => [
    a[0]! + b[0]!,
    a[1]! + b[1]!,
    a[2]! + b[2]!,
];

/** A cor de cada tipo no desenho: os sprites das partículas e o material dos rígidos. */
export const TYPE_COLORS = {
    tecido: [1, 0.05, 0.05],
    corda: [0.05, 1, 0.05],
    gelatina: [0.1, 0.2, 1],
    areia: [1, 0.9, 0.05],
    agua: [0.05, 0.9, 1],
    caixa: [1, 0.1, 0.9],
} as const satisfies Record<string, readonly [number, number, number]>;

export type TypeName = keyof typeof TYPE_COLORS;

/** Os corpos da cena, por tipo. */
export interface TypeScene {
    readonly tecido: Cloth;
    readonly corda: Rod;
    readonly gelatina: SoftBody;
    readonly areia: GranularBody;
    readonly agua: FluidBody;
    readonly caixa: RigidBody;
    readonly braco: ArticulatedBody;
}

const sprite = (color: readonly number[], radius = 0.02): PointSpriteMaterial =>
    new PointSpriteMaterial({ color: [color[0]!, color[1]!, color[2]!, 1], radius });

/** Os nós e os tetraedros de um cubo de `cells`³ células de lado `h` com o canto em `origin` (seis por célula). */
export function cubeMesh(
    cells: number,
    h: number,
    origin: Vec3,
): { position: number[]; tetrahedra: number[] } {
    const side = cells + 1;
    const position: number[] = [];
    for (let z = 0; z < side; z++)
        for (let y = 0; y < side; y++)
            for (let x = 0; x < side; x++)
                position.push(origin[0] + x * h, origin[1] + y * h, origin[2] + z * h);
    const id = (x: number, y: number, z: number): number => x + side * (y + side * z);
    const tetrahedra: number[] = [];
    for (let z = 0; z < cells; z++)
        for (let y = 0; y < cells; y++)
            for (let x = 0; x < cells; x++)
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
    return { position, tetrahedra };
}

/** As arestas (sem repetir) dos tetraedros: o volume no XPBD pelas restrições de distância. */
export function tetraEdges(tetrahedra: readonly number[]): { a: number[]; b: number[] } {
    const seen = new Set<string>();
    const a: number[] = [];
    const b: number[] = [];
    for (let k = 0; k < tetrahedra.length; k += 4)
        for (let i = 0; i < 4; i++)
            for (let j = i + 1; j < 4; j++) {
                const p = Math.min(tetrahedra[k + i]!, tetrahedra[k + j]!);
                const q = Math.max(tetrahedra[k + i]!, tetrahedra[k + j]!);
                if (seen.has(`${p}:${q}`)) continue;
                seen.add(`${p}:${q}`);
                a.push(p);
                b.push(q);
            }
    return { a, b };
}

/**
 * O chão rígido (o topo em y = 0, mais `offset`), desenhado, a gravidade e o domínio das partículas em volta, no
 * espaçamento `spacing` (m).
 */
export function stage(app: Application, offset: Vec3, spacing = 0.04): ParticlePhysics {
    app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));
    const physics = new ParticlePhysics({
        particleSpacing: spacing,
        domainMin: add(offset, [-3, -1, -2]),
        domainMax: add(offset, [3, 3, 2]),
    });
    app.world.insert(physics);
    app.world.insert(
        new RigidBody({
            shape: 'box',
            motion: 'static',
            halfExtents: [3, 0.5, 2],
            position: add(offset, [0, -0.5, 0]),
        })
            .add(new BoxGeometry({ size: [6, 1, 4] }))
            .add(
                new StandardMaterial({
                    albedo: [0.35, 0.35, 0.36, 1],
                    roughness: 0.9,
                    metallic: 0,
                }),
            ),
    );
    return physics;
}

/** Um corpo de cada tipo, ao longo de x, deslocados de `offset`. */
export function typeScene(app: Application, offset: Vec3, physics: ParticlePhysics): TypeScene {
    const at = (p: Vec3): Vec3 => add(offset, p);
    // O tecido: 13 × 13 vértices em 47 cm, a 1 m de altura, preso pelos dois cantos de trás. As coordenadas são exatas
    // em binário (múltiplos de 1/128 m): o comprimento de repouso das arestas sai da diferença das posições do autor, e a
    // 10^6 m a soma −2,4 + 0,04·k em f64 já arredonda diferente de perto da origem — o pano, que dobra, amplifica esse
    // último bit em milímetros (medido: 12 mm em 1 s; com as coordenadas exatas, 0). O motor não muda nada aqui.
    const n = 13;
    const position: number[] = [];
    const triangles: number[] = [];
    for (let z = 0; z < n; z++)
        for (let x = 0; x < n; x++)
            position.push(...at([-2.375 + x * 0.0390625, 1, -0.234375 + z * 0.0390625]));
    for (let z = 0; z + 1 < n; z++)
        for (let x = 0; x + 1 < n; x++) {
            const i = x + n * z;
            triangles.push(i, i + n, i + 1, i + 1, i + n, i + n + 1);
        }
    const cotton = new MechanicalMaterial({ density: 1500, youngModulus: 5e6 });
    app.world.insert(cotton);
    const tecido = new Cloth({
        position,
        triangles,
        material: cotton,
        thickness: 0.0005,
        pinned: [0, n - 1],
    });
    // A corda: 16 pontos na horizontal, presa pela ponta da esquerda.
    const nylon = new MechanicalMaterial({ density: 1150, youngModulus: 3e9 });
    app.world.insert(nylon);
    const corda = new Rod({
        position: Array.from({ length: 16 }, (_, i) => at([-1.5 + i * 0.04, 1, 0])).flat(),
        radius: 0.004,
        material: nylon,
        pinned: [0],
    });
    // A gelatina: um cubo de 20 cm em tetraedros, a 30 cm do chão (o solver pelo que ele declara: FEM).
    const jelly = new MechanicalMaterial({ density: 1050, youngModulus: 3e4 });
    app.world.insert(jelly);
    const gelatina = new SoftBody({ ...cubeMesh(4, 0.05, at([-0.6, 0.3, -0.1])), material: jelly });
    // A areia e a água: volumes a preencher no espaçamento do domínio.
    const areia = new GranularBody({
        fill: {
            shape: { box: { center: at([0.1, 0.25, 0]), halfExtents: [0.12, 0.12, 0.12] } },
            physics,
        },
    });
    const agua = new FluidBody({
        fill: {
            shape: { box: { center: at([0.8, 0.25, 0]), halfExtents: [0.12, 0.12, 0.12] } },
            physics,
        },
    });
    // A caixa de madeira: 20 cm, solta de 50 cm, a massa pela densidade.
    const wood = new MechanicalMaterial({ density: 500, friction: 0.5, restitution: 0.1 });
    app.world.insert(wood);
    const caixa = new RigidBody({
        shape: 'box',
        halfExtents: [0.1, 0.1, 0.1],
        position: at([1.5, 0.5, 0]),
        material: wood,
    });
    // O braço: uma base parada e dois elos de cápsula em dobradiça, começando na horizontal (cai e balança).
    const braco = new ArticulatedBody({
        links: [
            new RigidBody({
                shape: 'box',
                halfExtents: [0.05, 0.05, 0.05],
                position: at([2.2, 1, 0]),
                motion: 'static',
            }),
            new RigidBody({
                shape: 'capsule',
                radius: 0.03,
                halfHeight: 0.12,
                position: at([2.4, 1, 0]),
                rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
                material: wood,
            }),
            new RigidBody({
                shape: 'capsule',
                radius: 0.03,
                halfHeight: 0.12,
                position: at([2.8, 1, 0]),
                rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
                material: wood,
            }),
        ],
        joints: [
            { a: 0, b: 1, kind: 'hinge', anchor: at([2.25, 1, 0]), axis: [0, 0, 1] },
            { a: 1, b: 2, kind: 'hinge', anchor: at([2.6, 1, 0]), axis: [0, 0, 1] },
        ],
    });
    const c = TYPE_COLORS;
    // O tecido é desenhado como malha (a superfície dele): o material de superfície e o `Transform` na entidade.
    app.world.insert(
        tecido
            .add(
                new StandardMaterial({
                    albedo: [c.tecido[0], c.tecido[1], c.tecido[2], 1],
                    roughness: 0.8,
                    metallic: 0,
                }),
            )
            .add(new Transform()),
    );
    app.world.insert(corda.add(sprite(c.corda)));
    app.world.insert(gelatina.add(sprite(c.gelatina)));
    app.world.insert(areia.add(sprite(c.areia)));
    app.world.insert(agua.add(sprite(c.agua)));
    app.world.insert(
        caixa.add(new BoxGeometry({ size: [0.2, 0.2, 0.2] })).add(
            new StandardMaterial({
                albedo: [c.caixa[0], c.caixa[1], c.caixa[2], 1],
                roughness: 0.6,
                metallic: 0,
            }),
        ),
    );
    app.world.insert(braco);
    return { tecido, corda, gelatina, areia, agua, caixa, braco };
}
