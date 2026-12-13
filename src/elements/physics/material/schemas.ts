import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema, fieldArray } from '../../../scene/descriptors/StructSchema';
import { WET_PINNING_VECS } from '../schemas/simParams';

/**
 * O registro de GPU de um `MechanicalMaterial` (spec 045, R2): as propriedades já nas unidades do solve (SI; ângulos em
 * radianos; os parâmetros de Lamé derivados do módulo de Young e do coeficiente de Poisson). 96 bytes.
 */
export const MechanicalMaterialSchema = new StructSchema('MechanicalMaterial', {
    /** Densidade (kg/m³). */
    density: FieldType.f32,
    /** Módulo de Young (Pa). */
    young_modulus: FieldType.f32,
    /** Coeficiente de Poisson. */
    poisson_ratio: FieldType.f32,
    /** Segundo parâmetro de Lamé, μ (Pa): E / (2 (1 + ν)). */
    lame_mu: FieldType.f32,
    /** Primeiro parâmetro de Lamé, λ (Pa): E ν / ((1 + ν)(1 − 2ν)). */
    lame_lambda: FieldType.f32,
    /** Atrito estático (coeficiente de Coulomb). */
    static_friction: FieldType.f32,
    /** Atrito dinâmico. */
    dynamic_friction: FieldType.f32,
    /** Restituição no contato, em [0, 1]. */
    restitution: FieldType.f32,
    /** Resistência ao rolamento (m). */
    rolling_resistance: FieldType.f32,
    /** Amortecimento linear (1/s). */
    linear_damping: FieldType.f32,
    /** Amortecimento angular (1/s). */
    angular_damping: FieldType.f32,
    /** Viscosidade dinâmica (Pa·s). */
    viscosity: FieldType.f32,
    /** Tensão superficial (N/m). */
    surface_tension: FieldType.f32,
    /** Ângulo de contato com os sólidos (rad). */
    contact_angle: FieldType.f32,
    /** Tensão de escoamento (Pa); 0: não escoa. */
    yield_stress: FieldType.f32,
    /** Módulo de endurecimento (Pa). */
    hardening: FieldType.f32,
    /** Tensão de ruptura (Pa); 0: não rompe. */
    fracture_stress: FieldType.f32,
    /** Ângulo de atrito interno (rad), dos granulares. */
    friction_angle: FieldType.f32,
    /** Coesão (Pa), dos granulares. */
    cohesion: FieldType.f32,
    /** A regra de combinação do atrito no contato (`MATERIAL_COMBINE`). */
    friction_combine: FieldType.u32,
    /** A regra de combinação da restituição no contato (`MATERIAL_COMBINE`). */
    restitution_combine: FieldType.u32,
    _pad0: FieldType.u32,
    _pad1: FieldType.u32,
    _pad2: FieldType.u32,
});

/** As regras de combinação de uma propriedade dos dois materiais de um contato, com o código gravado no registro. */
export const MATERIAL_COMBINE = Object.freeze({
    /** A média aritmética. */
    average: 0,
    /** A média geométrica, √(a b). */
    geometric: 1,
    /** O menor dos dois. */
    min: 2,
    /** O maior dos dois. */
    max: 3,
    /** O produto. */
    multiply: 4,
} as const);

/** O nome de uma regra de combinação. */
export type MaterialCombine = keyof typeof MATERIAL_COMBINE;

/**
 * As grandezas do material de um corpo no domínio de um solver de fluido (spec 045, R2), uma linha por corpo (indexada
 * pelo slot do registro do corpo, que cada partícula guarda em `block.w`): o que depende do material e do espaçamento
 * das partículas, calculado na CPU por evento. 32 bytes.
 */
export const FluidMaterialRowSchema = new StructSchema('FluidMaterialRow', {
    /** A massa de uma partícula: ρ₀s³ (kg). */
    mass: FieldType.f32,
    /** O inverso da massa (1/kg). */
    inv_mass: FieldType.f32,
    /** A densidade de repouso ρ₀ (kg/m³). */
    rest_density: FieldType.f32,
    /** A rigidez da equação de estado do solver (Pa). */
    stiffness: FieldType.f32,
    /** A viscosidade. */
    viscosity: FieldType.f32,
    /** A restituição no contato. */
    restitution: FieldType.f32,
    /** O material do corpo (o slot dele; 0: o padrão): dois corpos do mesmo material têm o mesmo valor. */
    material: FieldType.u32,
    /**
     * O peso do inverso da massa nas restrições por posição (PBF): a massa da partícula do material padrão da cena
     * sobre a deste material — 1 no material padrão; a partícula mais leve se move mais.
     */
    weight: FieldType.f32,
    /**
     * A superfície do líquido do corpo (spec 045, T009; `ParticlePhysics.liquidRow`): o γ da coesão de Akinci, σ/ρ₀ do
     * kernel da tensão contínua, a escala da adesão (m/s²) e o arrasto tangencial dela (1/s) — grampeados pelo teto do
     * passo.
     */
    cohesion_gamma: FieldType.f32,
    surface_tension: FieldType.f32,
    adhesion_accel: FieldType.f32,
    adhesion_tangential: FieldType.f32,
    /** cos θ do ângulo de contato de Young com os sólidos. */
    wet_cos: FieldType.f32,
    /** As vizinhas abaixo das quais a partícula é gota solta (0: o líquido não molha). */
    wet_neighbors: FieldType.u32,
    /** As regras de combinação do material no contato (`combineRules`). */
    combine: FieldType.u32,
    /** O corpo é estático (spec 045, T049: `motion: 'static'`): as partículas dele não se movem — o contorno. */
    fixed: FieldType.u32,
    /** O ancoramento da gota solta em cada superfície física da cena (m/s²), quatro por vetor; a padrão na entrada 0. */
    wet_pinning: fieldArray(FieldType.vec4f, WET_PINNING_VECS),
});

/**
 * As grandezas do material de um corpo no domínio do MPM (spec 045, R2), uma linha por corpo (indexada pelo slot do
 * registro do corpo, `block.w`): a massa da partícula e as constantes da lei do material. 48 bytes.
 */
export const MPMMaterialRowSchema = new StructSchema('MPMMaterialRow', {
    /** A massa de uma partícula: ρ₀s³ (kg). */
    mass: FieldType.f32,
    /** O módulo volumétrico do fluido, K = ρ₀c² (Pa). */
    bulk_modulus: FieldType.f32,
    /** A viscosidade dinâmica do fluido (Pa·s). */
    viscosity: FieldType.f32,
    /** O segundo parâmetro de Lamé do sólido, μ (Pa). */
    mu: FieldType.f32,
    /** O primeiro parâmetro de Lamé do sólido, λ (Pa). */
    lambda: FieldType.f32,
    /** O material do corpo (o slot dele; 0: o padrão). */
    material: FieldType.u32,
    /** As regras de combinação do material no contato (`combineRules`). */
    combine: FieldType.u32,
    /** O atrito dinâmico do material contra os sólidos (spec 045, T037). */
    friction: FieldType.f32,
    /** O corpo é estático (spec 045, T049: `motion: 'static'`): as partículas dele não se movem. */
    fixed: FieldType.u32,
    _pad0: FieldType.u32,
    _pad1: FieldType.u32,
    _pad2: FieldType.u32,
});
