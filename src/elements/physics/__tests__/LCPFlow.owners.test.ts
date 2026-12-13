import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RigidBody } from '../bodies/RigidBody';
import { CollisionScene } from '../collision/CollisionScene';
import { lcpScene } from './helpers/lcpScene';

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

/** A cena de colisão da cena de teste. */
function collisionOf(s: Awaited<ReturnType<typeof lcpScene>>): CollisionScene {
    const scene = s.scene.world.findResource(CollisionScene.schema, CollisionScene);
    if (scene === undefined) throw new Error('sem CollisionScene na cena de teste');
    return scene;
}

describe('LCPFlow — mapas de dono pela cena de colisão (spec 046)', () => {
    it('collider novo além da capacidade: mapa recriado antes da gravação, anterior destruído, a tabela das formas religada', async () => {
        const s = await lcpScene();
        s.scene.world.insert(new RigidBody({ shape: 'sphere', radius: 0.5, mass: 1 }));
        s.step();
        const collision = collisionOf(s);
        const owners = () => s.scene.resourceSystem.bufferOf(collision, 'owners:SphereCollider');
        const first = owners();
        expect(first).toBeDefined();
        const replaced: string[] = [];
        s.scene.events.on('bindGroupReplaced', (e) => replaced.push(e.pipeline));
        // Capacidade mínima do mapa é 4: o 5º collider força a recriação.
        for (let i = 1; i <= 4; i++) {
            s.scene.world.insert(
                new RigidBody({ shape: 'sphere', radius: 0.5, mass: 1, position: [2 * i, 0, 0] }),
            );
        }
        s.step();
        expect(owners()).not.toBe(first);
        expect(s.core.destroy).toHaveBeenCalledWith(first);
        // A tabela das formas lê o mapa de donos (a fase estreita lê a forma da tabela).
        expect(replaced).toContain('collision_table');
        expect(collision.count('SphereCollider')).toBe(5);
        expect(s.createdWhileRecording()).toBe(0);
    });

    it('o solver rígido não guarda cópia dos mapas: sair da cena não destrói nada da cena de colisão', async () => {
        const s = await lcpScene();
        s.scene.world.insert(new RigidBody({ shape: 'sphere', radius: 0.5, mass: 1 }));
        s.step();
        const collision = collisionOf(s);
        const own = collision
            .getDescriptors()
            .map((d) => s.scene.resourceSystem.bufferOf(collision, d.id))
            .filter((b) => b !== undefined);
        expect(own.length).toBeGreaterThan(0);
        s.scene.flows.unregister(s.scene.flows.resolve('LCPSchema')!);
        for (const spec of own) expect(s.core.destroy).not.toHaveBeenCalledWith(spec);
    });
});
