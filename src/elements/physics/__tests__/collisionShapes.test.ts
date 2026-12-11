import { describe, expect, it } from 'vitest';
import { collisionShapes } from '../../gpu/shaders/math';
import { CapsuleCollider } from '../colliders/CapsuleCollider';
import { ConeCollider } from '../colliders/ConeCollider';
import { CylinderCollider } from '../colliders/CylinderCollider';
import {
    rotate,
    shapeDistance,
    shapeHalf,
    shapeSupport,
    type Quat,
    type ShapeKind,
    type Vec3,
} from '../reference/shapes';

/** Direções quase uniformes na esfera (espiral de Fibonacci). */
function directions(count: number): Vec3[] {
    const out: Vec3[] = [];
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < count; i++) {
        const y = 1 - (2 * (i + 0.5)) / count;
        const r = Math.sqrt(1 - y * y);
        out.push([r * Math.cos(golden * i), y, r * Math.sin(golden * i)]);
    }
    return out;
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Gerador determinístico em [0, 1). */
function random(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

const SHAPES: readonly { kind: ShapeKind; dims: readonly number[] }[] = [
    { kind: 'sphere', dims: [0.4, 0, 0, 0] },
    { kind: 'box', dims: [0.5, 0.3, 0.2, 0] },
    { kind: 'box', dims: [0.5, 0.3, 0.2, 0.1] },
    { kind: 'capsule', dims: [0.5, 0.2, 0, 0] },
    { kind: 'cylinder', dims: [0.4, 0.3, 0, 0] },
    { kind: 'cylinder', dims: [0.4, 0.3, 0, 0.05] },
    { kind: 'cone', dims: [0.5, 0.35, 0, 0] },
    { kind: 'cone', dims: [0.5, 0.35, 0, 0.05] },
];

const DIRS = directions(8000);

/**
 * A distância com sinal a um convexo pela função de suporte: o maior, sobre as direções unitárias, de n·p − h(n) (fora,
 * a distância; dentro, menos a folga até o plano de apoio mais próximo). Outro caminho que o da distância direta: a
 * melhor das direções amostradas, refinada por sorteios cada vez mais próximos dela.
 */
function distanceBySupport(kind: ShapeKind, dims: readonly number[], p: Vec3): number {
    const value = (n: Vec3): number => dot(n, p) - dot(n, shapeSupport(kind, dims, n));
    let best = -Infinity;
    let at: Vec3 = [0, 1, 0];
    for (const n of DIRS) {
        const v = value(n);
        if (v > best) {
            best = v;
            at = n;
        }
    }
    const r = random(11);
    for (let spread = 0.2; spread > 1e-7; spread *= 0.7) {
        for (let i = 0; i < 80; i++) {
            const n: [number, number, number] = [
                at[0] + spread * (r() - 0.5),
                at[1] + spread * (r() - 0.5),
                at[2] + spread * (r() - 0.5),
            ];
            const l = Math.hypot(n[0], n[1], n[2]);
            const u: Vec3 = [n[0] / l, n[1] / l, n[2] / l];
            const v = value(u);
            if (v > best) {
                best = v;
                at = u;
            }
        }
    }
    return best;
}

describe('a geometria das formas de colisão (spec 046, R2 e R6)', () => {
    it('a distância direta é a da função de suporte, fora e dentro de cada forma', () => {
        const r = random(46);
        for (const { kind, dims } of SHAPES) {
            for (let i = 0; i < 60; i++) {
                const p: Vec3 = [(r() - 0.5) * 2.4, (r() - 0.5) * 2.4, (r() - 0.5) * 2.4];
                const direct = shapeDistance(kind, dims, p).dist;
                const bySupport = distanceBySupport(kind, dims, p);
                // A procura pelas direções chega por baixo à distância certa.
                expect(direct, `${kind} ${dims.join(',')} em ${p.join(',')}`).toBeGreaterThan(
                    bySupport - 1e-6,
                );
                expect(direct, `${kind} ${dims.join(',')} em ${p.join(',')}`).toBeLessThan(
                    bySupport + 2e-4,
                );
            }
        }
    });

    it('a direção para fora é unitária e é a derivada da distância (longe das arestas)', () => {
        const r = random(7);
        const e = 1e-5;
        for (const { kind, dims } of SHAPES) {
            let checked = 0;
            for (let i = 0; i < 200 && checked < 40; i++) {
                const p: Vec3 = [(r() - 0.5) * 2.4, (r() - 0.5) * 2.4, (r() - 0.5) * 2.4];
                const hit = shapeDistance(kind, dims, p);
                expect(Math.hypot(...hit.normal)).toBeCloseTo(1, 9);
                const d = (a: 0 | 1 | 2): number => {
                    const hi = [...p] as [number, number, number];
                    const lo = [...p] as [number, number, number];
                    hi[a] += e;
                    lo[a] -= e;
                    return (
                        (shapeDistance(kind, dims, hi).dist - shapeDistance(kind, dims, lo).dist)
                        / (2 * e)
                    );
                };
                const gradient: Vec3 = [d(0), d(1), d(2)];
                // Sobre uma aresta a distância tem bico: a derivada numérica não é unitária ali.
                if (Math.abs(Math.hypot(...gradient) - 1) > 1e-4) continue;
                checked++;
                expect(dot(gradient, hit.normal), `${kind} ${dims.join(',')}`).toBeGreaterThan(
                    1 - 1e-6,
                );
            }
            expect(checked).toBeGreaterThan(20);
        }
    });

    it('a função de suporte devolve um ponto da superfície, o mais distante na direção', () => {
        for (const { kind, dims } of SHAPES) {
            for (const n of DIRS.filter((_, i) => i % 80 === 0)) {
                const s = shapeSupport(kind, dims, n);
                expect(Math.abs(shapeDistance(kind, dims, s).dist)).toBeLessThan(1e-9);
                // Nenhum ponto da forma vai mais longe: um passo além do suporte na direção já está fora.
                const beyond: Vec3 = [s[0] + 1e-6 * n[0], s[1] + 1e-6 * n[1], s[2] + 1e-6 * n[2]];
                expect(shapeDistance(kind, dims, beyond).dist).toBeGreaterThan(0);
            }
        }
    });

    it('a caixa envolvente da forma rodada cobre a forma (justa, fora o cone)', () => {
        const q: Quat = [0.3, -0.2, 0.5, Math.sqrt(1 - 0.09 - 0.04 - 0.25)];
        const inverse: Quat = [-q[0], -q[1], -q[2], q[3]];
        for (const { kind, dims } of SHAPES) {
            const half = shapeHalf(kind, dims, q);
            for (const a of [0, 1, 2] as const) {
                const axis: Vec3 = [a === 0 ? 1 : 0, a === 1 ? 1 : 0, a === 2 ? 1 : 0];
                // O alcance da forma rodada no eixo: o suporte na direção levada ao referencial da forma.
                const reach = dot(
                    rotate(inverse, axis),
                    shapeSupport(kind, dims, rotate(inverse, axis)),
                );
                expect(half[a], `${kind} eixo ${a}`).toBeGreaterThan(reach - 1e-9);
                if (kind !== 'cone')
                    expect(half[a], `${kind} eixo ${a}`).toBeLessThan(reach + 1e-9);
            }
        }
    });

    it('o WGSL trata os mesmos tipos e as mesmas medidas', () => {
        for (const name of ['shape_distance', 'shape_support', 'shape_half'])
            expect(collisionShapes.source).toContain(`fn ${name}(`);
        for (const kind of ['BOX', 'CAPSULE', 'CYLINDER', 'CONE'])
            expect(collisionShapes.source).toContain(`COLLISION_SHAPE_${kind}`);
    });

    it('os colisores de cápsula, cilindro e cone: as medidas, a rotação normalizada e a validação', () => {
        const capsule = new CapsuleCollider({
            halfHeight: 0.5,
            radius: 0.2,
            rotation: [0, 0, 2, 0],
        });
        expect(capsule.data.dims).toEqual([0.5, 0.2, 0, 0]);
        expect(capsule.data.rotation).toEqual([0, 0, 1, 0]);
        expect(new CylinderCollider({ round: 0.05 }).data.dims).toEqual([0.5, 0.25, 0, 0.05]);
        expect(new ConeCollider({ center: [1, 2, 3] }).data.center).toEqual([1, 2, 3, 1]);
        expect(() => new CapsuleCollider({ round: 0.1 })).toThrow(RangeError);
        expect(() => new CylinderCollider({ radius: 0 })).toThrow(RangeError);
        expect(() => new ConeCollider({ halfHeight: -1 })).toThrow(RangeError);
        expect(() => new ConeCollider({ rotation: [0, 0, 0, 0] })).toThrow(RangeError);
        for (const c of [capsule, new CylinderCollider(), new ConeCollider()])
            expect(c.getDescriptors()[0]).toMatchObject({ id: 'collider', storage: 'pool' });
        expect(CapsuleCollider.schema.name).toBe('CapsuleCollider');
        expect(CylinderCollider.schema.name).toBe('CylinderCollider');
        expect(ConeCollider.schema.name).toBe('ConeCollider');
    });
});
