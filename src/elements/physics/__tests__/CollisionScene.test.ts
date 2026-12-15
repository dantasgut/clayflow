import { describe, expect, it, vi } from 'vitest';
import { COLLISION_POOL_SCHEMAS, CollisionScene, NO_OWNER } from '../collision/CollisionScene';
import { CollisionPoolResolver } from '../collision/CollisionPoolResolver';
import { BoxCollider } from '../colliders/BoxCollider';
import { CapsuleCollider } from '../colliders/CapsuleCollider';
import { CompoundCollider } from '../colliders/CompoundCollider';
import { ConvexCollider } from '../colliders/ConvexCollider';
import { HULL_ARENA_START } from '../collision/hullArena';
import { PlaneCollider } from '../colliders/PlaneCollider';
import { SphereCollider } from '../colliders/SphereCollider';
import { SurfaceCollider } from '../colliders/SurfaceCollider';
import { SurfacePhysics } from '../wetting/SurfacePhysics';
import { RigidBody } from '../bodies/RigidBody';
import { colliderResources } from '../colliders/colliderResources';
import {
    COLLISION_DIRECT_BACK,
    COLLISION_DIRECT_MAX,
    COLLISION_MODE,
    COLLISION_SHAPE,
    CollisionExtraShapeSchema,
} from '../collision/schemas';
import type { StorageBufferSpec } from '../../../scene/contracts/gpu';
import { workHarness } from '../../gpu/__tests__/helpers/workHarness';

function setup() {
    const h = workHarness();
    const scene = new CollisionScene();
    h.world.insert(scene);
    const writes = (): number => vi.mocked(h.core.write).mock.calls.length;
    const rebuild = (): void => {
        scene.rebuild(h.world, h.resources);
    };
    /** Conteúdo do descritor `id` na GPU depois do envio do quadro, como u32. */
    const words = (id: string): number[] => {
        h.frame();
        const bytes = h.bytesOf(h.resources.bufferOf(scene, id) as StorageBufferSpec);
        return Array.from(new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4));
    };
    return { ...h, scene, writes, rebuild, words };
}

describe('CollisionScene', () => {
    it('mapa de dono: collider de corpo → slot do corpo; collider sem corpo → NO_OWNER', () => {
        const s = setup();
        s.world.insert(new RigidBody({ shape: 'box', mass: 0, halfExtents: [5, 0.5, 5] }));
        s.world.insert(
            new RigidBody({ shape: 'sphere', radius: 0.3, mass: 1, position: [0, 2, 0] }),
        );
        s.world.insert(new SphereCollider({ radius: 1, center: [3, 0, 0, 1] }));
        s.rebuild();

        expect(s.scene.count('BoxCollider')).toBe(1);
        expect(s.words('owners:BoxCollider')[0]).toBe(0); // corpo do chão no slot 0 do LCPSchema
        expect(s.scene.count('SphereCollider')).toBe(2);
        const owners = s.words('owners:SphereCollider');
        expect(owners[0]).toBe(1); // esfera dinâmica (slot 1 do LCPSchema)
        expect(owners[1]).toBe(NO_OWNER); // collider solto, estático
        expect(s.scene.totalCount).toBe(3);
    });

    it('um descritor por dado derivado e um buffer mínimo por pool que pode faltar, desde a inserção', () => {
        const s = setup();
        const ids = s.scene.getDescriptors().map((d) => d.id);
        expect(ids).toEqual(
            expect.arrayContaining([
                'counts',
                'meta',
                'extra',
                'hulls',
                'index',
                'owners:BoxCollider',
            ]),
        );
        for (const schema of COLLISION_POOL_SCHEMAS) {
            const empty = s.resources.bufferOf(s.scene, `empty:${schema.name}`);
            expect(empty?.byteSize).toBeGreaterThanOrEqual(schema.stride);
        }
        expect(s.scene.ready).toBe(false);
        s.rebuild();
        expect(s.scene.ready).toBe(true);
    });

    it('pool ausente: o resolvedor entrega o buffer mínimo da cena de colisão; presente, o pool', () => {
        const s = setup();
        const resolver = new CollisionPoolResolver('PlaneCollider', PlaneCollider.schema);
        const ctx = { world: s.world, resources: s.resources };
        const empty = resolver.resolve(ctx);
        expect(empty).toMatchObject({
            kind: 'buffer',
            buffer: s.resources.bufferOf(s.scene, 'empty:PlaneCollider'),
        });
        s.world.insert(new PlaneCollider({}));
        expect(resolver.resolve(ctx)).toMatchObject({
            kind: 'buffer',
            buffer: s.resources.poolBufferSpec('PlaneCollider'),
        });
        // Sem cena de colisão e sem o pool: o pipeline espera.
        const bare = workHarness();
        expect(resolver.resolve({ world: bare.world, resources: bare.resources })).toBeUndefined();
    });

    it('os recursos do shader vêm do slot `collision` (derivados) ou do resolvedor do pool: nenhum privado', () => {
        for (const r of Object.values(colliderResources))
            expect(r.resource.provider).not.toBe('private');
        expect(colliderResources.counts.resource.provider).toEqual({
            slot: 'collision',
            descriptor: 'counts',
        });
        expect(colliderResources.boxes.resource.provider).toEqual({
            consumer: 'CollisionScene.pool.BoxCollider',
        });
    });

    it('contagens escritas pelo schema CollisionScene', () => {
        const s = setup();
        s.world.insert(new PlaneCollider({ normal: [0, 1, 0, 0], offset: 0 }));
        s.world.insert(new SphereCollider({ radius: 1 }));
        s.world.insert(new SphereCollider({ radius: 2 }));
        s.rebuild();
        expect(s.words('counts').slice(0, 8)).toEqual([1, 0, 2, 0, 0, 0, 0, 0]);
    });

    it('sem reconstrução nada é reenviado; a revisão sobe a cada reconstrução; o mapa cresce com os colliders', () => {
        const s = setup();
        s.world.insert(new SphereCollider({ radius: 1 }));
        s.rebuild();
        s.frame();
        const revision = s.scene.revision;
        const writesBefore = s.writes();
        s.frame();
        expect(s.writes()).toBe(writesBefore);

        // Inserir mais colliders além da capacidade do mapa (4) recria o buffer de dono.
        const before = s.resources.bufferOf(s.scene, 'owners:SphereCollider');
        for (let i = 0; i < 4; i++) s.world.insert(new SphereCollider({ radius: 1 }));
        s.rebuild();
        expect(s.scene.count('SphereCollider')).toBe(5);
        expect(s.scene.revision).toBeGreaterThan(revision);
        expect(s.resources.bufferOf(s.scene, 'owners:SphereCollider')).not.toBe(before);
        expect(s.words('owners:SphereCollider').length).toBeGreaterThanOrEqual(5);
    });

    it('superfícies (spec 010): contagem e início do campo', () => {
        const s = setup();
        s.world.insert(new SurfaceCollider({ mode: 'height', resolution: [4, 4] }));
        s.rebuild();
        expect(s.scene.surfaceCount).toBe(1);
        const words = s.words('counts');
        expect(words.slice(0, 8)).toEqual([0, 0, 0, 0, 1, 0, 0, 0]);
        // Início do campo do colisor 0 (slot do pool de campo).
        expect(words[8]).toBe(0);
    });

    it('o dono, a superfície física, a camada e a máscara de cada forma dos pools, e a entidade (C17), na ordem da tabela (cinco palavras por forma)', () => {
        const s = setup();
        const plane = new PlaneCollider();
        s.world.insert(plane);
        const box = new BoxCollider()
            .filter(0b10, 0b01)
            .add(new SurfacePhysics(SurfacePhysics.CONCRETE));
        s.world.insert(box);
        const sphere = new SphereCollider({ radius: 1 }).add(
            new SurfacePhysics(SurfacePhysics.GLASS),
        );
        s.world.insert(sphere);
        const body = new RigidBody({ shape: 'sphere', radius: 0.3, mass: 1 });
        s.world.insert(body);
        const id = (e: object): number => s.world.entityIdOf(e as never)!;
        s.rebuild();
        // As contagens: plano, caixa, esferas, cápsulas, superfícies, formas sem pool de tipo, cilindros, cones.
        expect(s.words('counts').slice(0, 8)).toEqual([1, 1, 2, 0, 0, 0, 0, 0]);
        // Plano, caixa, esferas: o plano sem dono nem superfície; a caixa com a 1ª superfície da cena; a esfera solta
        // com a 2ª; a do corpo rígido com o corpo (slot 0) por dono.
        // A caixa na camada 2, colidindo só com a 1; os demais com o padrão (a camada 1, todas na máscara).
        const ALL = 0xffffffff;
        expect(s.words('meta').slice(0, 20)).toEqual([
            NO_OWNER,
            0,
            1,
            ALL,
            id(plane),
            NO_OWNER,
            1,
            0b10,
            0b01,
            id(box),
            NO_OWNER,
            2,
            1,
            ALL,
            id(sphere),
            0,
            0,
            1,
            ALL,
            id(body),
        ]);
        expect(CollisionScene.surfacePhysics(s.world)).toHaveLength(2);
        expect(s.scene.hasOwners).toBe(true);
    });

    it('as formas sem pool de tipo: o casco convexo e as filhas de uma composição, com a arena de cascos', () => {
        const s = setup();
        const cube: number[] = [];
        for (const x of [-1, 1])
            for (const y of [-1, 1]) for (const z of [-1, 1]) cube.push(x, y, z);
        s.world.insert(new ConvexCollider({ points: cube, center: [5, 0, 0] }).filter(2, 5));
        s.world.insert(
            new RigidBody({ shape: 'sphere', radius: 0.3, mass: 1 }).add(
                new CompoundCollider([
                    new BoxCollider({ halfExtents: [0.5, 0.1, 0.1, 0], center: [0.5, 0, 0, 0] }),
                    new CapsuleCollider({ halfHeight: 0.3, radius: 0.1, center: [0, 0.4, 0] }),
                ]),
            ),
        );
        s.rebuild();
        // A esfera do corpo (pool) e três formas sem pool de tipo.
        expect(s.scene.indexLayout.shapes).toBe(4);
        expect(s.words('counts')[5]).toBe(3);
        const stride = CollisionExtraShapeSchema.stride / 4;
        const extra = s.words('extra');
        const kinds = [0, 1, 2].map((i) => extra[i * stride + 16]);
        expect(kinds).toEqual([
            COLLISION_SHAPE.convex,
            COLLISION_SHAPE.box,
            COLLISION_SHAPE.capsule,
        ]);
        // O casco não tem dono e aponta a arena; as filhas da composição são do corpo (slot 0).
        expect(extra[17]).toBe(NO_OWNER);
        expect(extra[18]).toBe(HULL_ARENA_START);
        expect([extra[stride + 17], extra[2 * stride + 17]]).toEqual([0, 0]);
        // A camada e a máscara: as do casco dado; as filhas da composição com o padrão dela.
        expect([extra[20], extra[21]]).toEqual([2, 5]);
        expect([extra[stride + 20], extra[stride + 21]]).toEqual([1, 0xffffffff]);
        // O cubo na arena: 8 vértices, 6 faces, 12 arestas.
        expect(s.words('hulls').slice(HULL_ARENA_START, HULL_ARENA_START + 3)).toEqual([8, 6, 12]);
    });

    it('o índice das formas: o formato acompanha a contagem e o descritor cresce com ela; corpo dono marca a cena', () => {
        const s = setup();
        s.rebuild();
        expect(s.scene.indexLayout).toMatchObject({ shapes: 0, mode: COLLISION_MODE.direct });
        expect(s.scene.hasOwners).toBe(false);
        for (let i = 0; i < 4; i++) s.world.insert(new SphereCollider({ radius: 0.5 }));
        s.world.insert(new BoxCollider({ halfExtents: [20, 1, 20, 0] }));
        s.rebuild();
        expect(s.scene.indexLayout).toMatchObject({ shapes: 5, mode: COLLISION_MODE.direct });
        const index = s.scene.getDescriptors().find((d) => d.id === 'index');
        expect(index).toMatchObject({ role: 'storage-rw', upload: 'never' });
        expect(index?.count).toBe(s.scene.indexLayout.words);
        s.world.insert(new RigidBody({ shape: 'sphere', radius: 0.3, mass: 1 }));
        s.rebuild();
        expect(s.scene.hasOwners).toBe(true);
    });

    it('a escolha pela contagem, com histerese: poucas formas, todas; muitas, a grade e a árvore; a volta tem folga', () => {
        const s = setup();
        const spheres = Array.from(
            { length: COLLISION_DIRECT_MAX + 1 },
            () => new SphereCollider({ radius: 0.5 }),
        );
        for (const c of spheres.slice(0, COLLISION_DIRECT_MAX)) s.world.insert(c);
        s.rebuild();
        expect(s.scene.indexLayout.mode).toBe(COLLISION_MODE.direct);
        expect(s.scene.pairStructure).toBe('grid');
        s.world.insert(spheres[COLLISION_DIRECT_MAX]!);
        s.rebuild();
        expect(s.scene.indexLayout.mode).toBe(COLLISION_MODE.grid);
        expect(s.scene.pairStructure).toBe('tree');
        // De volta para baixo do limiar, mas dentro da folga: a cena não troca.
        for (const c of spheres.slice(COLLISION_DIRECT_BACK)) s.world.remove(c);
        s.rebuild();
        expect(s.scene.indexLayout.shapes).toBe(COLLISION_DIRECT_BACK);
        expect(s.scene.indexLayout.mode).toBe(COLLISION_MODE.grid);
        expect(s.scene.pairStructure).toBe('tree');
        s.world.remove(spheres[0]!);
        s.rebuild();
        expect(s.scene.indexLayout.mode).toBe(COLLISION_MODE.direct);
        expect(s.scene.pairStructure).toBe('grid');
        // Fixar é diagnóstico: vale em qualquer contagem, a partir da reconstrução.
        s.scene.pairMode = 'sweep';
        s.scene.indexMode = 'grid';
        s.rebuild();
        expect(s.scene.pairStructure).toBe('sweep');
        expect(s.scene.indexLayout.mode).toBe(COLLISION_MODE.grid);
    });

    it('os buffers são da cena de colisão: a C2 os libera quando ela sai da cena', () => {
        const s = setup();
        s.rebuild();
        const own = s.scene
            .getDescriptors()
            .map((d) => s.resources.bufferOf(s.scene, d.id))
            .filter((b) => b !== undefined);
        s.world.remove(s.scene);
        for (const spec of own) expect(s.core.destroy).toHaveBeenCalledWith(spec);
    });
});

describe('Collider — a camada e a máscara (spec 046, R16)', () => {
    it('padrão: a camada 1 e todas na máscara; `filter` valida inteiros de 32 bits', () => {
        const c = new BoxCollider();
        expect([c.layer, c.mask]).toEqual([1, 0xffffffff]);
        expect(c.filter(4, 6)).toBe(c);
        expect([c.layer, c.mask]).toEqual([4, 6]);
        expect(() => new BoxCollider().filter(-1)).toThrow(RangeError);
        expect(() => new BoxCollider().filter(1, 2 ** 32)).toThrow(RangeError);
        expect(() => new BoxCollider().filter(0.5)).toThrow(RangeError);
    });

    it('o corpo rígido passa a camada e a máscara ao colisor dele', () => {
        const body = new RigidBody({ shape: 'sphere', radius: 0.3, mass: 1, layer: 8, mask: 3 });
        const collider = body.attached.find((r) => r instanceof SphereCollider)!;
        expect([collider.layer, collider.mask]).toEqual([8, 3]);
    });
});
