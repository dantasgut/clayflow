import { describe, expect, it } from 'vitest';
import { FluidBody } from '../bodies/FluidBody';
import { RigidBody } from '../bodies/RigidBody';
import { SoftBody } from '../bodies/SoftBody';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
import { SOLVER_SUPPORT, solversReading } from '../material/support';

const TETRA = [0, 0, 0, 0.1, 0, 0, 0, 0.1, 0, 0, 0, 0.1];

describe('a tabela de suporte do material mecânico (spec 045, T058)', () => {
    it('o material guarda o que o autor declarou; `friction` conta como o atrito dinâmico', () => {
        const m = new MechanicalMaterial({ density: 800, friction: 0.4, frictionCombine: 'max' });
        expect([...m.declared].sort()).toEqual(['density', 'dynamicFriction']);
        m.set({ viscosity: 0.1 });
        expect(m.declared.has('viscosity')).toBe(true);
        expect(new MechanicalMaterial().declared.size).toBe(0);
    });

    it('o que não se aplica ao tipo é ignorado: o aço num corpo rígido (elasticidade e escoamento)', () => {
        const steel = new MechanicalMaterial(MechanicalMaterial.STEEL);
        expect(
            () => new RigidBody({ shape: 'sphere', radius: 0.1, material: steel }),
        ).not.toThrow();
    });

    it('viscosidade e tensão superficial não se aplicam a sólidos: a água pronta num tecido não é erro', () => {
        const water = new MechanicalMaterial(MechanicalMaterial.WATER);
        expect(
            () => new SoftBody({ solver: 'XPBD', position: TETRA, mass: 0.1, material: water }),
        ).not.toThrow();
        expect(
            () => new RigidBody({ shape: 'sphere', radius: 0.1, material: water }),
        ).not.toThrow();
    });

    it('o que se aplica e o solver não lê é erro, com os solvers que a leem', () => {
        // O Poisson no XPBD (as restrições de distância não o têm).
        const rubber = new MechanicalMaterial(MechanicalMaterial.RUBBER);
        expect(
            () => new SoftBody({ solver: 'XPBD', position: TETRA, mass: 0.1, material: rubber }),
        ).toThrow(
            /'poissonRatio' \(lida por: corpo mole \(FEM\), corpo mole \(MPM\)\).*corpo mole \(XPBD\) não a lê/,
        );
        // A tensão superficial no MPM.
        const water = new MechanicalMaterial(MechanicalMaterial.WATER);
        expect(
            () => new FluidBody({ solver: 'MPM', position: [0, 0, 0], material: water }),
        ).toThrow(/'surfaceTension' \(lida por: líquido \(SPH\), líquido \(PBF\)\)/);
        // O escoamento ainda não tem solver (a plasticidade é da fase G).
        const steel = new MechanicalMaterial(MechanicalMaterial.STEEL);
        expect(
            () => new SoftBody({ position: TETRA, tetrahedra: [0, 1, 2, 3], material: steel }),
        ).toThrow(/'yieldStress' \(lida por: nenhum solver ainda\)/);
    });

    it('a água pronta vale no líquido padrão (PBF) e no SPH; a borracha no FEM; o atrito único no MPM', () => {
        const water = new MechanicalMaterial(MechanicalMaterial.WATER);
        expect(() => new FluidBody({ position: [0, 0, 0], material: water })).not.toThrow();
        expect(
            () => new FluidBody({ solver: 'SPH', position: [0, 0, 0], material: water }),
        ).not.toThrow();
        const rubber = new MechanicalMaterial(MechanicalMaterial.RUBBER);
        expect(
            () => new SoftBody({ position: TETRA, tetrahedra: [0, 1, 2, 3], material: rubber }),
        ).not.toThrow();
        const grip = new MechanicalMaterial({ density: 1100, friction: 0.9, youngModulus: 5e6 });
        expect(
            () => new SoftBody({ solver: 'MPM', position: TETRA, material: grip }),
        ).not.toThrow();
    });

    it('a tabela: toda propriedade lida por algum solver, menos as das fases G e H', () => {
        expect(solversReading('viscosity')).toEqual([
            'líquido (SPH)',
            'líquido (PBF)',
            'líquido (MPM)',
        ]);
        for (const p of [
            'yieldStress',
            'hardening',
            'fractureStress',
            'frictionAngle',
            'cohesion',
        ] as const)
            expect(solversReading(p)).toEqual([]);
        // Nenhuma propriedade é lida e ignorada pelo mesmo solver.
        for (const s of Object.values(SOLVER_SUPPORT))
            expect(s.reads.filter((p) => s.notApplicable.includes(p))).toEqual([]);
    });
});
