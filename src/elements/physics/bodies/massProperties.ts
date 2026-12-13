import { convexHull } from '../colliders/convexHull';

// As propriedades de massa de um corpo rígido pela forma (setup-time; spec 046, T041): o volume, o centro de massa e o
// tensor de inércia de cada forma de densidade uniforme, a soma de várias formas com pose (a composição) e os eixos
// principais do tensor — o solver guarda a inércia como uma diagonal nesses eixos (`LCPSchema.I_inv`,
// `inertia_axes`).

type Vec3 = readonly [number, number, number];
type Quat = readonly [number, number, number, number];
/** Matriz 3×3 simétrica, por linhas. */
type Mat3 = readonly [Vec3, Vec3, Vec3];

/** Uma forma convexa de corpo rígido, em vocabulário de domínio. */
export type RigidBodyPartShape =
    | {
          /** Esfera. */
          readonly shape: 'sphere';
          /** Raio em metros. */
          readonly radius: number;
      }
    | {
          /** Caixa. */
          readonly shape: 'box';
          /** Meias-extensões em metros (x, y, z). */
          readonly halfExtents: readonly [number, number, number];
          /**
           * Raio de arredondamento em metros (P8): a superfície fica a `radius` da caixa de meias medidas `halfExtents`
           * (a medida total em cada eixo é `halfExtents + radius`). Default 0: cantos vivos.
           */
          readonly radius?: number;
      }
    | {
          /** Cápsula: um cilindro de eixo y fechado por duas meias esferas (P8). */
          readonly shape: 'capsule';
          /** Raio em metros. */
          readonly radius: number;
          /** Meia altura do eixo em metros (do centro ao centro de cada meia esfera). */
          readonly halfHeight: number;
      }
    | {
          /** Cilindro de eixo y. */
          readonly shape: 'cylinder';
          /** Raio em metros. */
          readonly radius: number;
          /** Meia altura em metros. */
          readonly halfHeight: number;
          /** Raio de arredondamento em metros (a superfície fica a `round` do cilindro). Default 0. */
          readonly round?: number;
      }
    | {
          /** Cone de eixo y: a base em `−halfHeight`, o vértice em `+halfHeight`. */
          readonly shape: 'cone';
          /** Raio da base em metros. */
          readonly radius: number;
          /** Meia altura em metros. */
          readonly halfHeight: number;
          /** Raio de arredondamento em metros. Default 0. */
          readonly round?: number;
      }
    | {
          /** Casco convexo de uma nuvem de pontos. */
          readonly shape: 'convex';
          /** Os pontos (x, y, z seguidos), no referencial da forma. */
          readonly points: readonly number[];
          /** Raio de arredondamento em metros. Default 0. */
          readonly round?: number;
      };

/** Uma forma filha de uma composição: a forma e a pose dela no referencial do corpo. */
export type RigidBodyPart = RigidBodyPartShape & {
    /** O centro da forma no referencial do corpo. Default [0, 0, 0]. */
    readonly center?: readonly [number, number, number];
    /** A orientação da forma no referencial do corpo (quatérnio xyzw). Default [0, 0, 0, 1]. */
    readonly orientation?: readonly [number, number, number, number];
};

/**
 * Forma associada a um RigidBody, em vocabulário de domínio: uma forma convexa, ou uma composição de formas convexas
 * (`compound`: uma forma côncava declarada como a união de convexas). Determina a massa, o centro de massa, a inércia e
 * o colisor anexado automaticamente.
 */
export type RigidBodyShape =
    | RigidBodyPartShape
    | {
          /** Composição de formas convexas com pose. */
          readonly shape: 'compound';
          /** As formas filhas (ao menos uma). */
          readonly parts: readonly RigidBodyPart[];
      }
    | {
          /**
           * Malha de triângulos fechada, côncava ou não (spec 046, T076): o corpo carrega o campo de distância assado
           * dela e os triângulos com a árvore deles (`MeshCollider` com o contato pelos triângulos). A massa pelo volume
           * fechado.
           */
          readonly shape: 'mesh';
          /** Os triângulos, 9 números por triângulo, no referencial do corpo, com a face de fora anti-horária. */
          readonly triangles: ArrayLike<number>;
          /** Resolução do campo de distância (padrão 64³). */
          readonly resolution?: number;
      };

/** O volume, o centro de massa e o tensor de inércia por unidade de massa (em volta do centro de massa). */
export interface MassProperties {
    /** Volume em m³. */
    readonly volume: number;
    /** O centro de massa, no referencial da forma. */
    readonly com: Vec3;
    /** O tensor de inércia por unidade de massa, em volta do centro de massa, no referencial da forma. */
    readonly inertia: Mat3;
}

const diagonal = (x: number, y: number, z: number): Mat3 => [
    [x, 0, 0],
    [0, y, 0],
    [0, 0, z],
];

/** A matriz de rotação do quatérnio (por linhas). */
function rotationOf(q: Quat): Mat3 {
    const l = Math.hypot(q[0], q[1], q[2], q[3]);
    const [x, y, z, w] = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
    return [
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ];
}

const apply = (m: Mat3, v: Vec3): Vec3 => [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];

/** R · M · Rᵀ. */
function rotated(r: Mat3, m: Mat3): Mat3 {
    const out = [
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
    ];
    for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++)
            for (let k = 0; k < 3; k++)
                for (let l = 0; l < 3; l++) out[i]![j]! += r[i]![k]! * m[k]![l]! * r[j]![l]!;
    return out as unknown as Mat3;
}

/** O tensor por unidade de massa de um ponto a `d` do eixo de referência (eixos paralelos): |d|²·1 − d·dᵀ. */
function offsetTensor(d: Vec3): Mat3 {
    const s = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    return [
        [s - d[0] * d[0], -d[0] * d[1], -d[0] * d[2]],
        [-d[1] * d[0], s - d[1] * d[1], -d[1] * d[2]],
        [-d[2] * d[0], -d[2] * d[1], s - d[2] * d[2]],
    ];
}

/** As propriedades de massa do casco convexo dos pontos: a soma dos tetraedros da origem a cada triângulo das faces. */
function hullMass(points: readonly number[]): MassProperties {
    const hull = convexHull(points);
    const triangles: Vec3[] = [];
    for (const face of hull.faces) {
        const a = hull.vertices[face.loop[0]!]!;
        for (let k = 1; k + 1 < face.loop.length; k++)
            triangles.push(a, hull.vertices[face.loop[k]!]!, hull.vertices[face.loop[k + 1]!]!);
    }
    return polyhedronMass(triangles, 'o casco convexo');
}

/** As propriedades de massa de uma malha fechada (9 números por triângulo, a face de fora anti-horária). */
export function trianglesMass(triangles: ArrayLike<number>): MassProperties {
    if (triangles.length < 36 || triangles.length % 9 !== 0)
        throw new RangeError(
            `RigidBody: a malha tem ${triangles.length} números (9 por triângulo, ao menos 4).`,
        );
    const vertices: Vec3[] = [];
    for (let k = 0; k < triangles.length; k += 3)
        vertices.push([triangles[k]!, triangles[k + 1]!, triangles[k + 2]!]);
    return polyhedronMass(vertices, 'a malha');
}

/**
 * As propriedades de massa de um poliedro fechado (os vértices de três em três, a face de fora anti-horária): a soma dos
 * tetraedros da origem a cada triângulo — a fórmula vale para o côncavo também (os de fora somam com sinal).
 */
function polyhedronMass(vertices: readonly Vec3[], what: string): MassProperties {
    let volume = 0;
    const first = [0, 0, 0];
    // ∫ x·xᵀ dV em volta da origem.
    const second = [
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
    ];
    for (let t = 0; t + 2 < vertices.length; t += 3) {
        const [a, b, c] = [vertices[t]!, vertices[t + 1]!, vertices[t + 2]!];
        const v =
            (a[0] * (b[1] * c[2] - b[2] * c[1])
                + a[1] * (b[2] * c[0] - b[0] * c[2])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
            / 6;
        volume += v;
        const sum = [a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]];
        for (let i = 0; i < 3; i++) {
            first[i]! += (v * sum[i]!) / 4;
            for (let j = 0; j < 3; j++)
                second[i]![j]! +=
                    (v / 20) * (a[i]! * a[j]! + b[i]! * b[j]! + c[i]! * c[j]! + sum[i]! * sum[j]!);
        }
    }
    if (!(volume > 0))
        throw new RangeError(
            `RigidBody: ${what} não tem volume (fechada, com as faces para fora?).`,
        );
    const com: Vec3 = [first[0]! / volume, first[1]! / volume, first[2]! / volume];
    const trace = second[0]![0]! + second[1]![1]! + second[2]![2]!;
    const shift = offsetTensor(com);
    const inertia = [0, 1, 2].map((i) =>
        [0, 1, 2].map((j) => ((i === j ? trace : 0) - second[i]![j]!) / volume - shift[i]![j]!),
    ) as unknown as Mat3;
    return { volume, com, inertia };
}

/**
 * As propriedades de massa de uma forma convexa de densidade uniforme. Esfera: I = 2/5·r². Caixa de meias medidas h:
 * Ix = (hy² + hz²)/3; a arredondada (e o cilindro, o cone e o casco arredondados), pelas medidas de fora ou sem a casca
 * do arredondamento — ela tem pouca massa. Cápsula de eixo y: o cilindro e as duas meias esferas, pela parte de cada um
 * no volume. Cilindro: Iy = r²/2, Ix = r²/4 + h²/3. Cone (base em −h, vértice em +h): o centro de massa a um quarto da
 * altura acima da base; Iy = 3r²/10, Ix = 3r²/20 + 3H²/80, com H = 2h. Casco: a soma dos tetraedros.
 */
export function partMass(shape: RigidBodyPartShape): MassProperties {
    switch (shape.shape) {
        case 'sphere': {
            const i = (2 / 5) * shape.radius * shape.radius;
            return {
                volume: (4 / 3) * Math.PI * shape.radius ** 3,
                com: [0, 0, 0],
                inertia: diagonal(i, i, i),
            };
        }
        case 'box': {
            const round = shape.radius ?? 0;
            const [hx, hy, hz] = shape.halfExtents.map((v) => v + round) as [
                number,
                number,
                number,
            ];
            return {
                volume: 8 * hx * hy * hz,
                com: [0, 0, 0],
                inertia: diagonal(
                    (hy * hy + hz * hz) / 3,
                    (hx * hx + hz * hz) / 3,
                    (hx * hx + hy * hy) / 3,
                ),
            };
        }
        case 'capsule': {
            const r = shape.radius;
            const h = shape.halfHeight;
            const cylinder = Math.PI * r * r * 2 * h;
            const caps = (4 / 3) * Math.PI * r * r * r;
            const mc = cylinder / (cylinder + caps);
            const ms = 1 - mc;
            const along = (mc * r * r) / 2 + (ms * 2 * r * r) / 5;
            const across =
                mc * ((r * r) / 4 + (h * h) / 3) + ms * ((2 * r * r) / 5 + h * h + (3 * h * r) / 4);
            return {
                volume: cylinder + caps,
                com: [0, 0, 0],
                inertia: diagonal(across, along, across),
            };
        }
        case 'cylinder': {
            const r = shape.radius + (shape.round ?? 0);
            const h = shape.halfHeight + (shape.round ?? 0);
            const across = (r * r) / 4 + (h * h) / 3;
            return {
                volume: Math.PI * r * r * 2 * h,
                com: [0, 0, 0],
                inertia: diagonal(across, (r * r) / 2, across),
            };
        }
        case 'cone': {
            const r = shape.radius;
            const height = 2 * shape.halfHeight;
            const across = (3 * r * r) / 20 + (3 * height * height) / 80;
            return {
                volume: (Math.PI * r * r * height) / 3,
                com: [0, -shape.halfHeight / 2, 0],
                inertia: diagonal(across, (3 * r * r) / 10, across),
            };
        }
        case 'convex':
            return hullMass(shape.points);
    }
}

/** As formas convexas de uma forma de corpo, com a pose de cada uma no referencial do corpo. */
export function partsOf(
    shape: Exclude<RigidBodyShape, { shape: 'mesh' }>,
): readonly RigidBodyPart[] {
    return shape.shape === 'compound' ? shape.parts : [shape];
}

/**
 * As propriedades de massa da forma inteira: a soma das formas filhas (cada uma pelo volume dela), o centro de massa
 * comum e o tensor em volta dele (cada filha girada para o referencial do corpo e levada ao centro comum pelos eixos
 * paralelos).
 */
export function shapeMass(shape: RigidBodyShape): MassProperties {
    if (shape.shape === 'mesh') return trianglesMass(shape.triangles);
    const parts = partsOf(shape).map((part) => {
        const own = partMass(part);
        const rotation = rotationOf(part.orientation ?? [0, 0, 0, 1]);
        const center = part.center ?? [0, 0, 0];
        const lifted = apply(rotation, own.com);
        const com: Vec3 = [center[0] + lifted[0], center[1] + lifted[1], center[2] + lifted[2]];
        return { volume: own.volume, com, inertia: rotated(rotation, own.inertia) };
    });
    if (parts.length === 1) return parts[0]!;
    const volume = parts.reduce((sum, p) => sum + p.volume, 0);
    const com = [0, 1, 2].map(
        (a) => parts.reduce((sum, p) => sum + p.volume * p.com[a]!, 0) / volume,
    ) as unknown as Vec3;
    const inertia = [0, 1, 2].map((i) =>
        [0, 1, 2].map((j) =>
            parts.reduce((sum, p) => {
                const shift = offsetTensor([
                    p.com[0] - com[0],
                    p.com[1] - com[1],
                    p.com[2] - com[2],
                ]);
                return sum + (p.volume / volume) * (p.inertia[i]![j]! + shift[i]![j]!);
            }, 0),
        ),
    ) as unknown as Mat3;
    return { volume, com, inertia };
}

/** Rotações de Jacobi, no máximo, na busca dos eixos principais. */
const JACOBI_SWEEPS = 32;

/**
 * Os eixos principais de um tensor de inércia simétrico: os três momentos e a rotação dos eixos no referencial do tensor
 * (quatérnio xyzw de parte real ≥ 0). Um tensor já diagonal fica como está (eixos = identidade).
 */
export function principalAxes(tensor: Mat3): { moments: Vec3; axes: Quat } {
    const a = tensor.map((row) => [...row]);
    const scale = Math.max(Math.abs(a[0]![0]!), Math.abs(a[1]![1]!), Math.abs(a[2]![2]!));
    const off = (): number =>
        Math.max(Math.abs(a[0]![1]!), Math.abs(a[0]![2]!), Math.abs(a[1]![2]!));
    if (off() <= 1e-12 * scale)
        return { moments: [a[0]![0]!, a[1]![1]!, a[2]![2]!], axes: [0, 0, 0, 1] };
    // Os autovetores nas colunas de `v`.
    const v = [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
    ];
    for (let sweep = 0; sweep < JACOBI_SWEEPS && off() > 1e-15 * scale; sweep++) {
        for (const [p, q] of [
            [0, 1],
            [0, 2],
            [1, 2],
        ] as const) {
            if (Math.abs(a[p]![q]!) <= 1e-300) continue;
            const theta = (a[q]![q]! - a[p]![p]!) / (2 * a[p]![q]!);
            const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
            const c = 1 / Math.sqrt(t * t + 1);
            const s = t * c;
            for (let k = 0; k < 3; k++) {
                const kp = a[k]![p]!;
                const kq = a[k]![q]!;
                a[k]![p] = c * kp - s * kq;
                a[k]![q] = s * kp + c * kq;
            }
            for (let k = 0; k < 3; k++) {
                const pk = a[p]![k]!;
                const qk = a[q]![k]!;
                a[p]![k] = c * pk - s * qk;
                a[q]![k] = s * pk + c * qk;
            }
            for (let k = 0; k < 3; k++) {
                const kp = v[k]![p]!;
                const kq = v[k]![q]!;
                v[k]![p] = c * kp - s * kq;
                v[k]![q] = s * kp + c * kq;
            }
        }
    }
    // Uma rotação (não um espelho): o terceiro eixo é o produto dos dois primeiros.
    const x: Vec3 = [v[0]![0]!, v[1]![0]!, v[2]![0]!];
    const y: Vec3 = [v[0]![1]!, v[1]![1]!, v[2]![1]!];
    const z: Vec3 = [
        x[1] * y[2] - x[2] * y[1],
        x[2] * y[0] - x[0] * y[2],
        x[0] * y[1] - x[1] * y[0],
    ];
    const r: Mat3 = [
        [x[0], y[0], z[0]],
        [x[1], y[1], z[1]],
        [x[2], y[2], z[2]],
    ];
    return { moments: [a[0]![0]!, a[1]![1]!, a[2]![2]!], axes: quaternionOf(r) };
}

/** O quatérnio (xyzw, parte real ≥ 0) da matriz de rotação. */
function quaternionOf(r: Mat3): Quat {
    const trace = r[0][0] + r[1][1] + r[2][2];
    let q: [number, number, number, number];
    if (trace > 0) {
        const s = 2 * Math.sqrt(trace + 1);
        q = [(r[2][1] - r[1][2]) / s, (r[0][2] - r[2][0]) / s, (r[1][0] - r[0][1]) / s, s / 4];
    } else if (r[0][0] > r[1][1] && r[0][0] > r[2][2]) {
        const s = 2 * Math.sqrt(1 + r[0][0] - r[1][1] - r[2][2]);
        q = [s / 4, (r[0][1] + r[1][0]) / s, (r[0][2] + r[2][0]) / s, (r[2][1] - r[1][2]) / s];
    } else if (r[1][1] > r[2][2]) {
        const s = 2 * Math.sqrt(1 + r[1][1] - r[0][0] - r[2][2]);
        q = [(r[0][1] + r[1][0]) / s, s / 4, (r[1][2] + r[2][1]) / s, (r[0][2] - r[2][0]) / s];
    } else {
        const s = 2 * Math.sqrt(1 + r[2][2] - r[0][0] - r[1][1]);
        q = [(r[0][2] + r[2][0]) / s, (r[1][2] + r[2][1]) / s, s / 4, (r[1][0] - r[0][1]) / s];
    }
    const l = Math.hypot(...q) * (q[3] < 0 ? -1 : 1);
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** O vetor `v` do referencial da forma girado pelo quatérnio `q`. */
export function rotate(q: Quat, v: Vec3): Vec3 {
    return apply(rotationOf(q), v);
}
