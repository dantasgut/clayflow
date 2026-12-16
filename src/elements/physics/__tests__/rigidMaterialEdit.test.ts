/**
 * A edição do material chega ao corpo rígido (C22): o `LCPFlow` regrava no registro do corpo o que vem do material — o
 * inverso da massa, a inércia, o quique, o atrito, o amortecimento —, sem tocar na pose nem na velocidade.
 */
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SOLVER_REGISTRATIONS } from '../flows/defaultFlows';
import {
    renderScene,
    withCollisionScene,
} from '../../../presentation/flows/__tests__/helpers/renderHarness';
import { insertGravity } from './helpers/solverBodies';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
import { RigidBody } from '../bodies/RigidBody';
import { LCPSchema } from '../bodies/schemas/LCPSchema';

describe('a edição do material no corpo rígido (C22)', () => {
    it('regrava o inverso da massa, a inércia e as propriedades do contato; a pose fica', async () => {
        const s = await renderScene();
        withCollisionScene(s.scene);
        for (const r of DEFAULT_SOLVER_REGISTRATIONS) s.scene.flows.register(r.factory, r.options);
        insertGravity(s.scene.world);
        const material = new MechanicalMaterial({ restitution: 0.5, density: 1100 });
        s.scene.world.insert(material);
        const body = new RigidBody({ shape: 'sphere', radius: 0.1, material, position: [0, 1, 0] });
        s.scene.world.insert(body);
        for (let i = 0; i < 3; i++) s.step();
        const writes: { offset: number; bytes: Uint8Array }[] = [];
        // O diretório de recursos que o estágio dos rígidos usa.
        const lcp = [...s.scene.flows.flowsInPhase('physics')].find((f) => f.type === 'LCPFlow')!;
        const directory = (lcp as unknown as { resources: typeof s.scene.resourceSystem })
            .resources;
        vi.spyOn(directory, 'writeNow').mockImplementation(
            (resource, descId, bytes, offset = 0) => {
                if (resource === body && descId === 'body')
                    writes.push({
                        offset,
                        bytes: new Uint8Array(
                            bytes.buffer,
                            bytes.byteOffset,
                            bytes.byteLength,
                        ).slice(),
                    });
            },
        );
        material.set({ restitution: 0.8, density: 2200 });
        s.step();
        const at = (field: string): number => LCPSchema.offsetOf(field);
        expect(writes.map((w) => w.offset)).toEqual([
            at('pos') + 12,
            at('I_inv'),
            at('mat_props'),
            at('_rb_pad') + 4,
        ]);
        const f32 = (w: { bytes: Uint8Array }): number[] => [...new Float32Array(w.bytes.buffer)];
        const mass = (2200 * 4 * Math.PI * 0.1 ** 3) / 3;
        expect(f32(writes[0]!)[0]).toBeCloseTo(1 / mass, 5);
        expect(f32(writes[2]!)[0]).toBeCloseTo(0.8, 6);
        // A inércia da esfera, 2/5 m r², pela massa nova.
        expect(f32(writes[1]!)[0]).toBeCloseTo(1 / (0.4 * mass * 0.01), 3);
    });
});
