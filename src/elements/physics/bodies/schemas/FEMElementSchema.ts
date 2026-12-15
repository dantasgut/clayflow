import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';

/**
 * Cores dos tetraedros de um corpo FEM, no máximo: os da mesma cor não compartilham nó e são resolvidos em paralelo; o
 * grupo de trabalho do corpo percorre uma cor depois da outra (`fem_solve.wgsl`). Uma malha de cubos cortados em
 * tetraedros pede de 20 a 40.
 */
export const FEM_MAX_COLORS = 63;

/**
 * Um tetraedro de um corpo FEM (pool `FEMElement`, enviado na inserção): os quatro nós (slots resolvidos pela C2 na
 * faixa do corpo), as três linhas da inversa da matriz de repouso `D_m⁻¹` (`q0`, `q1`, `q2`: o gradiente de deformação
 * é `F = Σ (pⱼ₊₁ − p₀) ⊗ qⱼ`), o volume de repouso (`q0.w`, m³), os parâmetros de Lamé do material (`q1.w` = μ,
 * `q2.w` = λ, Pa) e a cor. A plasticidade (spec 045, T082): o escoamento e o endurecimento do material (Pa; 0: não
 * escoa) e o estado do elemento — a deformação plástica equivalente e a energia dissipada por volume de repouso (J/m³).
 * O escoamento move a forma de repouso: o retorno reescreve `q0`–`q2` na GPU.
 */
export const FEMElementSchema = new StructSchema('FEMElement', {
    i0: FieldType.u32,
    i1: FieldType.u32,
    i2: FieldType.u32,
    i3: FieldType.u32,
    q0: FieldType.vec4f,
    q1: FieldType.vec4f,
    q2: FieldType.vec4f,
    color: FieldType.u32,
    plastic_strain: FieldType.f32,
    dissipated: FieldType.f32,
    yield_stress: FieldType.f32,
    hardening: FieldType.f32,
    /**
     * A deformação de ruptura (spec 045, T090): o elemento cujo maior estiramento principal passa de 1 + `break_strain`
     * cai (passa a negativa; o solve e a energia o pulam). 0 nunca cai.
     */
    break_strain: FieldType.f32,
    /** A energia elástica do elemento no momento em que caiu (J). */
    released: FieldType.f32,
    /**
     * Os multiplicadores das duas restrições (a desviadora e a hidrostática) acumulados entre as passadas do solve num
     * subpasso (C28); a primeira passada parte de zero.
     */
    lambda_d: FieldType.f32,
    lambda_h: FieldType.f32,
    _pad0: FieldType.u32,
    _pad1: FieldType.u32,
    _pad2: FieldType.u32,
});

/**
 * A faixa dos tetraedros de um corpo FEM (pool `FEMBody`, um registro por corpo com tetraedros): o primeiro elemento
 * (resolvido pela C2), quantos e as cores deles — o solver resolve cada corpo num grupo de trabalho. E o passo estável
 * do solve elástico do corpo (C28; `SoftBody.elasticStableDt`, s; 0 sem limite): o solve faz, em cada subpasso, as
 * passadas que ele pede.
 */
export const FEMBodySchema = new StructSchema('FEMBody', {
    first_element: FieldType.u32,
    element_count: FieldType.u32,
    colors: FieldType.u32,
    stable_dt: FieldType.f32,
});
