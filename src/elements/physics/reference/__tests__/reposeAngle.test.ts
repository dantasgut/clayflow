/** As referências do monte de grãos (spec 045, T085): o talude de Coulomb e a medida do flanco. */
import { describe, expect, it } from 'vitest';
import { pileFlankAngle, reposeAngle } from '../reposeAngle';

/** Um cone cheio de grãos em grade de passo `s`, de raio da base `radius` e inclinação `angle` (graus), sobre y = 0. */
function cone(radius: number, angle: number, s: number): number[][] {
    const slope = Math.tan((angle * Math.PI) / 180);
    const out: number[][] = [];
    for (let x = -radius; x <= radius; x += s)
        for (let z = -radius; z <= radius; z += s) {
            const top = (radius - Math.hypot(x, z)) * slope;
            for (let y = 0; y <= top; y += s) out.push([x, y, z]);
        }
    return out;
}

describe('o monte de grãos (spec 045, T085)', () => {
    it('o ângulo de repouso sem coesão é o ângulo de atrito interno', () => {
        expect(reposeAngle(33)).toBe(33);
        expect(() => reposeAngle(90)).toThrow(/fora de/);
    });

    it('o flanco de um cone sai com a inclinação dele, a menos do passo da grade', () => {
        for (const angle of [20, 33, 45]) {
            const flank = pileFlankAngle(cone(0.3, angle, 0.005), [0, 0], 0, 0.02);
            expect(flank.rings).toBeGreaterThan(4);
            expect(Math.abs(flank.angle - angle)).toBeLessThan(1.5);
        }
    });

    it('o deslocamento do centro e do chão não muda o ângulo', () => {
        const moved = cone(0.3, 33, 0.005).map(([x, y, z]) => [x! + 2, y! + 1, z! - 3]);
        const flank = pileFlankAngle(moved, [2, -3], 1, 0.02);
        expect(Math.abs(flank.angle - 33)).toBeLessThan(1.5);
    });
});
