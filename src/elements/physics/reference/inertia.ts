/**
 * As referências de massa e inércia dos corpos rígidos (spec 045, T065), em f64 e pelas fórmulas fechadas, sem o código
 * do motor (`bodies/massProperties.ts`): a massa e o tensor de inércia em volta do centro de massa de uma esfera, uma
 * caixa e uma cápsula de densidade uniforme, e a composição de várias pelo teorema dos eixos paralelos.
 */

/** Massa (kg), centro de massa (m) e o tensor de inércia em volta dele, diagonal nos eixos dados (kg·m²). */
export interface RigidMass {
    readonly mass: number;
    readonly com: readonly [number, number, number];
    /** Os momentos nos eixos x, y e z (as peças desta referência não giram: o tensor de cada uma é diagonal). */
    readonly inertia: readonly [number, number, number];
}

/** A esfera de raio `r` e densidade `rho` centrada em `at`: I = 2/5 m r². */
export function sphereMass(
    r: number,
    rho: number,
    at: readonly [number, number, number] = [0, 0, 0],
): RigidMass {
    const mass = rho * (4 / 3) * Math.PI * r ** 3;
    const i = 0.4 * mass * r * r;
    return { mass, com: at, inertia: [i, i, i] };
}

/** A caixa de meias medidas `h` e densidade `rho` centrada em `at`: Ix = m (a² + b²) / 12, com as medidas inteiras. */
export function boxMass(
    h: readonly [number, number, number],
    rho: number,
    at: readonly [number, number, number] = [0, 0, 0],
): RigidMass {
    const [x, y, z] = [2 * h[0], 2 * h[1], 2 * h[2]];
    const mass = rho * x * y * z;
    return {
        mass,
        com: at,
        inertia: [
            (mass * (y * y + z * z)) / 12,
            (mass * (x * x + z * z)) / 12,
            (mass * (x * x + y * y)) / 12,
        ],
    };
}

/**
 * A cápsula de eixo y, raio `r` e meia altura do cilindro `halfHeight`, de densidade `rho`, centrada em `at`: o
 * cilindro de altura H = 2·halfHeight e as duas meias esferas, cada meia esfera com o centro de massa a 3r/8 da base
 * dela. Iy = mc r²/2 + ms·2r²/5; Ix = mc (H²/12 + r²/4) + ms (2r²/5 + H²/4 + 3Hr/8), com ms a massa das duas.
 */
export function capsuleMass(
    r: number,
    halfHeight: number,
    rho: number,
    at: readonly [number, number, number] = [0, 0, 0],
): RigidMass {
    const height = 2 * halfHeight;
    const cylinder = rho * Math.PI * r * r * height;
    const spheres = rho * (4 / 3) * Math.PI * r ** 3;
    const iy = (cylinder * r * r) / 2 + (spheres * 2 * r * r) / 5;
    const ix =
        cylinder * ((height * height) / 12 + (r * r) / 4)
        + spheres * ((2 * r * r) / 5 + (height * height) / 4 + (3 * height * r) / 8);
    return { mass: cylinder + spheres, com: at, inertia: [ix, iy, ix] };
}

/**
 * A composição de peças rígidas (sem giro entre elas): a massa somada, o centro de massa comum e o tensor em volta dele
 * pelos eixos paralelos (cada peça soma m·d² nos dois eixos perpendiculares ao deslocamento). Só os momentos da diagonal:
 * as peças desta referência ficam numa linha de um eixo, e os produtos de inércia se anulam.
 */
export function composeMass(parts: readonly RigidMass[]): RigidMass {
    const mass = parts.reduce((s, p) => s + p.mass, 0);
    const com = [0, 1, 2].map((a) => parts.reduce((s, p) => s + p.mass * p.com[a]!, 0) / mass) as [
        number,
        number,
        number,
    ];
    const inertia = [0, 1, 2].map((a) =>
        parts.reduce((s, p) => {
            const d = [p.com[0] - com[0], p.com[1] - com[1], p.com[2] - com[2]];
            const perpendicular = d.reduce((q, v, k) => (k === a ? q : q + v * v), 0);
            return s + p.inertia[a]! + p.mass * perpendicular;
        }, 0),
    ) as [number, number, number];
    return { mass, com, inertia };
}
