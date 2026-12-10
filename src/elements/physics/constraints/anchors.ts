import type { RigidBody } from '../bodies/RigidBody';

type Vec3 = readonly [number, number, number];
type Quat = readonly [number, number, number, number];

/** O vetor `v` girado pelo quatérnio `q` (x, y, z, w). */
export function rotate(q: Quat, v: Vec3): [number, number, number] {
    const [x, y, z, w] = q;
    // t = 2·(q.xyz × v); v' = v + w·t + q.xyz × t.
    const tx = 2 * (y * v[2] - z * v[1]);
    const ty = 2 * (z * v[0] - x * v[2]);
    const tz = 2 * (x * v[1] - y * v[0]);
    return [
        v[0] + w * tx + (y * tz - z * ty),
        v[1] + w * ty + (z * tx - x * tz),
        v[2] + w * tz + (x * ty - y * tx),
    ];
}

/** O produto dos quatérnios `a · b`. */
export function multiply(a: Quat, b: Quat): [number, number, number, number] {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
}

/** O conjugado do quatérnio (a rotação inversa, para um quatérnio unitário). */
export function conjugate(q: Quat): [number, number, number, number] {
    return [-q[0], -q[1], -q[2], q[3]];
}

/** A posição e a rotação iniciais de um corpo rígido (as do dado dele na criação). */
export function poseOf(body: RigidBody): { position: Vec3; rotation: Quat } {
    const d = body.data as { pos?: readonly number[]; rot?: readonly number[] };
    const p = d.pos ?? [0, 0, 0];
    const r = d.rot ?? [0, 0, 0, 1];
    return {
        position: [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0],
        rotation: [r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 1],
    };
}

/** O ponto `anchor` (no espaço do corpo) no mundo, pela pose inicial do corpo. */
export function anchorWorld(body: RigidBody, anchor: Vec3): [number, number, number] {
    const { position, rotation } = poseOf(body);
    const r = rotate(rotation, anchor);
    return [position[0] + r[0], position[1] + r[1], position[2] + r[2]];
}
