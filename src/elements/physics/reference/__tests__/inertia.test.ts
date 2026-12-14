import { describe, expect, it } from 'vitest';
import { RigidBody } from '../../bodies/RigidBody';
import { MechanicalMaterial } from '../../material/MechanicalMaterial';
import { boxMass, capsuleMass, composeMass, sphereMass, type RigidMass } from '../inertia';

const RHO = 2700;
const aluminium = (): MechanicalMaterial => new MechanicalMaterial({ density: RHO });

/** A massa, os momentos e o centro de massa que o corpo leva ao solver (o inverso da massa e da inércia, por campo). */
function bodyMass(body: RigidBody): RigidMass {
    const d = body.data as unknown as { pos: number[]; I_inv: number[]; com: number[] };
    return {
        mass: 1 / d.pos[3]!,
        com: [d.com[0]!, d.com[1]!, d.com[2]!],
        inertia: [1 / d.I_inv[0]!, 1 / d.I_inv[1]!, 1 / d.I_inv[2]!],
    };
}

function expectClose(got: RigidMass, want: RigidMass): void {
    expect(got.mass / want.mass).toBeCloseTo(1, 9);
    for (let a = 0; a < 3; a++) {
        expect(got.inertia[a]! / want.inertia[a]!).toBeCloseTo(1, 9);
        expect(got.com[a]!).toBeCloseTo(want.com[a]!, 9);
    }
}

describe('a massa e a inércia dos corpos rígidos pela densidade, contra a referência (spec 045, T064, T065)', () => {
    it('a esfera, a caixa e a cápsula', () => {
        expectClose(
            bodyMass(new RigidBody({ shape: 'sphere', radius: 0.2, material: aluminium() })),
            sphereMass(0.2, RHO),
        );
        expectClose(
            bodyMass(
                new RigidBody({
                    shape: 'box',
                    halfExtents: [0.1, 0.3, 0.2],
                    material: aluminium(),
                }),
            ),
            boxMass([0.1, 0.3, 0.2], RHO),
        );
        expectClose(
            bodyMass(
                new RigidBody({
                    shape: 'capsule',
                    radius: 0.05,
                    halfHeight: 0.2,
                    material: aluminium(),
                }),
            ),
            capsuleMass(0.05, 0.2, RHO),
        );
    });

    it('o composto: a massa somada, o centro de massa comum e os eixos paralelos', () => {
        // Um haltere: duas esferas e a barra entre elas, ao longo de x (os produtos de inércia se anulam).
        const body = new RigidBody({
            shape: 'compound',
            parts: [
                { shape: 'sphere', radius: 0.1, center: [-0.4, 0, 0] },
                { shape: 'sphere', radius: 0.15, center: [0.4, 0, 0] },
                { shape: 'box', halfExtents: [0.3, 0.02, 0.02] },
            ],
            material: aluminium(),
        });
        expectClose(
            bodyMass(body),
            composeMass([
                sphereMass(0.1, RHO, [-0.4, 0, 0]),
                sphereMass(0.15, RHO, [0.4, 0, 0]),
                boxMass([0.3, 0.02, 0.02], RHO),
            ]),
        );
    });

    it('a massa à mão continua valendo: a inércia escala com ela', () => {
        const body = bodyMass(new RigidBody({ shape: 'sphere', radius: 0.2, mass: 3 }));
        expect(body.mass).toBeCloseTo(3, 12);
        expect(body.inertia[0]).toBeCloseTo(0.4 * 3 * 0.04, 12);
    });
});
