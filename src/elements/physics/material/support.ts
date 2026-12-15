import type { DeclaredProperty, MechanicalMaterial } from './MechanicalMaterial';

/**
 * Os solvers de corpo, cada um com o tipo de corpo que simula (spec 045, T058): o MPM aparece duas vezes, o do sólido e
 * o do fluido, com propriedades diferentes.
 */
export type BodySolver =
    | 'rígido (LCP)'
    | 'corpo mole (XPBD)'
    | 'corpo mole (FEM)'
    | 'corpo mole (MPM)'
    | 'líquido (SPH)'
    | 'líquido (PBF)'
    | 'líquido (MPM)';

/** O que cada solver faz com cada propriedade do material mecânico. */
interface SolverSupport {
    /** As propriedades que o solver lê. */
    readonly reads: readonly DeclaredProperty[];
    /**
     * As que não se aplicam ao tipo dele — ignoradas sem erro: o rígido é o ideal infinitamente rígido (sem elasticidade
     * nem plasticidade); o corpo de partículas não gira (sem amortecimento angular nem rolamento); o líquido não tem
     * módulo de cisalhamento, escoamento nem ruptura; a viscosidade, a tensão superficial e o ângulo de contato são só de
     * líquido; o ângulo de atrito interno e a coesão, só de granular.
     */
    readonly notApplicable: readonly DeclaredProperty[];
}

/** O que não se aplica a nenhum corpo de partículas: a rotação do corpo. */
const NO_ROTATION: readonly DeclaredProperty[] = ['angularDamping', 'rollingResistance'];
/** O que é só de líquido: a viscosidade, a tensão superficial e o ângulo de contato. */
const LIQUID_ONLY: readonly DeclaredProperty[] = ['viscosity', 'surfaceTension', 'contactAngle'];
/** O que é só de tecido: a permeância ao fluido (C21; lida pelo contato entre solvers). */
const FABRIC_ONLY: readonly DeclaredProperty[] = ['permeability'];
/** O que é só de granular: o ângulo de atrito interno e a coesão (a areia) e os limites críticos da neve. */
const GRANULAR_ONLY: readonly DeclaredProperty[] = [
    'frictionAngle',
    'cohesion',
    'criticalCompression',
    'criticalStretch',
    'hardeningExponent',
];
/** O que não se aplica a um líquido. */
const NOT_A_SOLID: readonly DeclaredProperty[] = [
    ...NO_ROTATION,
    ...FABRIC_ONLY,
    'youngModulus',
    'poissonRatio',
    'yieldStress',
    'hardening',
    'fractureStress',
    ...GRANULAR_ONLY,
];
/** O atrito, estático e dinâmico. */
const FRICTION: readonly DeclaredProperty[] = ['staticFriction', 'dynamicFriction'];

/**
 * A tabela de suporte (spec 045, T058; publicada no guia de física): quem lê o quê, conferida contra o código dos
 * solvers. Uma propriedade declarada que se aplica ao tipo do corpo e que o solver dele não lê é erro na criação; a
 * que não se aplica ao tipo é ignorada. A plasticidade (MPM e FEM) e o granular entraram na fase G; a ruptura entra
 * com a fase H.
 */
export const SOLVER_SUPPORT: Readonly<Record<BodySolver, SolverSupport>> = Object.freeze({
    'rígido (LCP)': {
        reads: [
            'density',
            ...FRICTION,
            'restitution',
            'rollingResistance',
            'linearDamping',
            'angularDamping',
        ],
        notApplicable: [
            'youngModulus',
            'poissonRatio',
            'yieldStress',
            'hardening',
            ...LIQUID_ONLY,
            ...GRANULAR_ONLY,
            ...FABRIC_ONLY,
        ],
    },
    'corpo mole (XPBD)': {
        // A densidade dá a massa do tecido e da haste pela área e pelo raio (`Cloth`, `Rod`); com a massa à mão, ela vale.
        // O coeficiente de Poisson, com o módulo de Young e a espessura, dá a rigidez de flexão do tecido (T071).
        reads: [
            'density',
            'youngModulus',
            'poissonRatio',
            ...FRICTION,
            'restitution',
            'linearDamping',
            // A ruptura das ligações (spec 045, T089).
            'fractureStress',
            // A permeância do pano ao fluido, no contato entre solvers (C21).
            'permeability',
        ],
        notApplicable: [...NO_ROTATION, ...LIQUID_ONLY, ...GRANULAR_ONLY],
    },
    'corpo mole (FEM)': {
        // O escoamento por elemento (spec 045, T082): von Mises com endurecimento linear.
        reads: [
            'density',
            'youngModulus',
            'poissonRatio',
            ...FRICTION,
            'restitution',
            'linearDamping',
            'yieldStress',
            'hardening',
            // A ruptura dos elementos (spec 045, T090).
            'fractureStress',
            // A permeância ao fluido da superfície, no contato entre solvers (C21).
            'permeability',
        ],
        notApplicable: [...NO_ROTATION, ...LIQUID_ONLY, ...GRANULAR_ONLY],
    },
    'corpo mole (MPM)': {
        // A plasticidade (spec 045, T081): von Mises pelo escoamento e o endurecimento, a neve pelos limites críticos,
        // Drucker-Prager pelo ângulo de atrito interno e a coesão.
        reads: [
            'density',
            'youngModulus',
            'poissonRatio',
            'dynamicFriction',
            'yieldStress',
            'hardening',
            ...GRANULAR_ONLY,
        ],
        notApplicable: [...NO_ROTATION, ...LIQUID_ONLY],
    },
    'líquido (SPH)': {
        reads: ['density', 'viscosity', 'surfaceTension', 'contactAngle', 'restitution'],
        notApplicable: NOT_A_SOLID,
    },
    'líquido (PBF)': {
        reads: ['density', 'viscosity', 'surfaceTension', 'contactAngle', 'restitution'],
        notApplicable: NOT_A_SOLID,
    },
    'líquido (MPM)': {
        reads: ['density', 'viscosity', 'dynamicFriction'],
        notApplicable: NOT_A_SOLID,
    },
});

/** Os solvers que leem a propriedade `p`. */
export function solversReading(p: DeclaredProperty): BodySolver[] {
    return (Object.keys(SOLVER_SUPPORT) as BodySolver[]).filter((s) =>
        SOLVER_SUPPORT[s].reads.includes(p),
    );
}

/**
 * Confere o material de um corpo contra o solver dele (spec 045, T058).
 * @throws Error com cada propriedade declarada que se aplica ao tipo do corpo e que o solver não lê, e os solvers que a
 *   leem.
 */
export function checkSupport(
    kind: string,
    solver: BodySolver,
    material: MechanicalMaterial | undefined,
): void {
    if (material === undefined) return;
    const support = SOLVER_SUPPORT[solver];
    const missing = [...material.declared].filter(
        (p) => !support.reads.includes(p) && !support.notApplicable.includes(p),
    );
    if (missing.length === 0) return;
    const lines = missing.map((p) => {
        const readers = solversReading(p);
        return `'${p}' (lida por: ${readers.length === 0 ? 'nenhum solver ainda' : readers.join(', ')})`;
    });
    throw new Error(
        `${kind}: o material declara ${lines.join('; ')} — o solver ${solver} não a lê. Troque o solver ou tire a propriedade do material.`,
    );
}
