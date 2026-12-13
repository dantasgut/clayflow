/**
 * P2: colisor de malha — um colisor de superfície em modo distância com os vértices dos triângulos num descritor
 * próprio; o estágio do colisor de superfície constrói o campo dele.
 */
import { describe, expect, it } from 'vitest';
import { MeshCollider } from '../colliders/MeshCollider';
import { SurfaceCollider } from '../colliders/SurfaceCollider';
import { CollisionSceneSchema } from '../colliders/colliderResources';
import { COLLIDER_POOLS } from '../collision/CollisionScene';

const TRIANGLE = [0, 0, 0, 1, 0, 0, 0, 1, 0];

describe('MeshCollider (P2)', () => {
    it('é um colisor de superfície em modo distância: o mesmo registro e o mesmo campo, 64³ por padrão', () => {
        const c = new MeshCollider({ triangles: TRIANGLE });
        expect(c).toBeInstanceOf(SurfaceCollider);
        expect(c.mode).toBe('distance');
        expect([c.data.nx, c.data.ny, c.data.nz]).toEqual([64, 64, 64]);
        expect(c.triangleCount).toBe(1);
        expect(c.closed).toBe(true);
        // Uma cópia só: a malha não anima por dentro (quando a entidade se move, muda só a transformação).
        expect(c.data.copies).toBe(1);
        const ids = c.getDescriptors().map((d) => d.id);
        expect(ids).toEqual([
            ...new SurfaceCollider().getDescriptors().map((d) => d.id),
            'triangles',
        ]);
    });

    it('os vértices vão num descritor enviado na inserção: x, y, z, 1 por vértice, três por triângulo', () => {
        const c = new MeshCollider({
            triangles: [...TRIANGLE, 0, 0, 1, 1, 0, 1, 0, 1, 1],
            resolution: 32,
            margin: 0.01,
            band: 3,
            closed: false,
        });
        expect(c.triangleCount).toBe(2);
        expect(c.closed).toBe(false);
        expect([c.data.nx, c.data.band]).toEqual([32, 3]);
        expect(c.data.margin).toBeCloseTo(0.01);
        const d = c.getDescriptors().find((x) => x.id === 'triangles')!;
        expect(d).toMatchObject({
            role: 'storage-ro',
            schema: MeshCollider.vertexSchema,
            count: 6,
            upload: 'initial',
        });
        expect(Array.from(c.vertices.slice(0, 12))).toEqual([0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 1]);
        expect(c.vertices.length).toBe(24);
    });

    it('valida: 9 números por triângulo, ao menos um, todos finitos', () => {
        expect(() => new MeshCollider({ triangles: [] })).toThrow(RangeError);
        expect(() => new MeshCollider({ triangles: [0, 0, 0, 1, 0, 0] })).toThrow(RangeError);
        expect(() => new MeshCollider({ triangles: [0, 0, 0, 1, 0, 0, 0, Number.NaN, 0] })).toThrow(
            RangeError,
        );
    });

    it('não há pool próprio da malha: os solvers a veem como colisor de superfície', () => {
        expect(COLLIDER_POOLS.map((s) => s.name)).toEqual([
            'PlaneCollider',
            'BoxCollider',
            'SphereCollider',
            'CapsuleCollider',
            'CylinderCollider',
            'ConeCollider',
            'SurfaceCollider',
        ]);
        expect([...CollisionSceneSchema.fields.keys()]).not.toContain('mesh_count');
    });
});
