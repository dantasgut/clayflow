import { FieldType } from '../../../scene/descriptors/FieldType';
import { fieldArray, StructSchema } from '../../../scene/descriptors/StructSchema';

// Parâmetros por iteração dos estágios de física (uniform, uma região por iteração em `PerStepUniforms`). Cada schema
// é a fonte única do struct WGSL correspondente e do empacotamento (spec 005, R5).

/**
 * XPBD (as restrições de distância): o que não muda de uma iteração para a outra — uma região só. A
 * gravidade, a âncora, o raio de colisão e a iteração são das fases comuns (`PositionStepParams`); o amortecimento, do
 * material do corpo (spec 045).
 */
export const SimParamsSchema = new StructSchema(
    'SimParams',
    {
        /** Substeps por passo: a duração de um sai do relógio da cena (`time_substep_dt`, spec 042). */
        substeps: FieldType.u32,
        constraint_count: FieldType.u32,
        /** Iterações das restrições por substep (spec 034, T061b). */
        constraint_iterations: FieldType.u32,
        _pad0: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/**
 * FEM (o solve elástico): uma região só. As constantes elásticas são dos elementos (`FEMElement`, do material do
 * corpo); a gravidade, a âncora, o raio de colisão, a contagem e a iteração, das fases comuns (`PositionStepParams`); o
 * amortecimento, do material do corpo (spec 045).
 */
export const FEMSimParamsSchema = new StructSchema(
    'FEMSimParams',
    {
        /** Substeps por passo: a duração de um sai do relógio da cena (`time_substep_dt`, spec 042). */
        substeps: FieldType.u32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
        _pad2: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/** MLS-MPM (fluido e sólido). Massa, volume, K e Lamé vêm do `ParticlePhysics`. */
export const MPMSimParamsSchema = new StructSchema(
    'MPMSimParams',
    {
        gravity: FieldType.vec3f,
        /**
         * A duração de um substep (s), escrita por evento (o passo do relógio dividido pelos substeps do passo estável,
         * em precisão dupla: o mesmo valor de antes da spec 042, bit a bit).
         */
        dt_sub: FieldType.f32,
        fixed_scale: FieldType.f32,
        particle_volume: FieldType.f32,
        _msp_pad1: FieldType.f32,
        particle_count: FieldType.u32,
        grid_x: FieldType.u32,
        grid_y: FieldType.u32,
        grid_z: FieldType.u32,
        grid_origin: FieldType.vec3f,
        cell_size: FieldType.f32,
        _reserved0: FieldType.u32,
        material_id: FieldType.u32,
        /** Substeps por passo: a duração de um sai do relógio da cena (`time_substep_dt`, spec 042). */
        substep_count: FieldType.u32,
        inv_dx: FieldType.f32,
        /**
         * A iteração do quadro desta região: o tempo simulado que as funções dos campos recebem (spec 009) sai dela e do
         * relógio da cena (`time_substep`).
         */
        iteration: FieldType.u32,
        /** Densidade do corpo para os campos (empuxo); 0 = sem densidade (spec 009). */
        field_density: FieldType.f32,
        _field_pad0: FieldType.f32,
        _field_pad1: FieldType.f32,
        /** Canto máximo do domínio (spec 010: com `open_bounds`, o que sai da caixa é retirado). */
        bound_max: FieldType.vec3f,
        /** Domínio aberto (spec 010): sem paredes nem adesão nos planos do domínio; quem sai da caixa é retirado. */
        open_bounds: FieldType.u32,
        /** A âncora do domínio das partículas (spec 044): o bloco de que as posições são locais. */
        anchor: FieldType.vec4i,
    },
    { addressSpace: 'uniform' },
);

/** `vec4f` da tabela do ancoramento das gotas: as `SurfacePhysics.MAX` + 1 entradas, quatro por vetor. */
export const WET_PINNING_VECS = 9;

/**
 * SPH fracamente compressível (Tait). O que é do material de cada corpo (a massa da partícula, a densidade de repouso,
 * a rigidez, a viscosidade, a restituição) não está aqui: vem da tabela por material do solver (`FluidMaterialRow`,
 * spec 045).
 */
export const SPHSimParamsSchema = new StructSchema(
    'SPHSimParams',
    {
        gravity: FieldType.vec3f,
        /** Substeps por passo: a duração de um sai do relógio da cena (`time_substep_dt`, spec 042). */
        substeps: FieldType.u32,
        h: FieldType.f32,
        gamma: FieldType.f32,
        xsph_c: FieldType.f32,
        /**
         * A duração de um substep (s), escrita por evento (o passo do relógio dividido pelos substeps do passo estável,
         * em precisão dupla: o mesmo valor de antes da spec 042, bit a bit).
         */
        dt: FieldType.f32,
        collision_radius: FieldType.f32,
        particle_count: FieldType.u32,
        max_neighbors: FieldType.u32,
        bound_min: FieldType.vec3f,
        /** Passo da lista de vizinhos intercalada (`k * neighbor_stride + i`). */
        neighbor_stride: FieldType.u32,
        /** γ da coesão de Akinci, a tensão da borda não resolvida (0 = desligada; spec 030, T066e). */
        cohesion_gamma: FieldType.f32,
        /** Escala da adesão às fronteiras, m/s² (0 = desligada; spec 030; com tensão, só a borda não resolvida). */
        adhesion_accel: FieldType.f32,
        /** Arrasto tangencial da adesão no contato, 1/s (spec 030). */
        adhesion_tangential: FieldType.f32,
        /** Suporte H da vizinhança (2h no SPH, h no PBF): alcance da coesão e da adesão (spec 030). */
        support: FieldType.f32,
        /**
         * A iteração do quadro desta região: o tempo simulado que as funções dos campos recebem (spec 009) sai dela e do
         * relógio da cena (`time_substep`).
         */
        iteration: FieldType.u32,
        /**
         * Gota solta (spec 034): a partícula com menos vizinhas que isto (0 = desligado) encostada num sólido que a
         * água molha tem a borda ancorada nele, com a aceleração de `wet_pinning` da superfície dele.
         */
        wet_neighbors: FieldType.u32,
        /** Tensão superficial contínua σ/ρ₀, m³/s² (0 = desligada; spec 034, T066e). */
        surface_tension: FieldType.f32,
        /** cos θ do ângulo de contato de Young com os sólidos (a normal da borda junto deles; spec 034, T066e). */
        wet_cos: FieldType.f32,
        /** Canto máximo do domínio (spec 010: com `open_bounds`, o que sai da caixa é retirado). */
        bound_max: FieldType.vec3f,
        /** Domínio aberto (spec 010): sem paredes nem adesão nos planos do domínio; quem sai da caixa é retirado. */
        open_bounds: FieldType.u32,
        /**
         * Ancoramento da borda da gota solta por superfície (spec 034, T066d; `ParticlePhysics.dropPinning`, m/s²): a
         * entrada k da tabela das `SurfacePhysics` (0 a padrão; `collider_surfaces`) em `[k / 4][k % 4]`.
         */
        wet_pinning: fieldArray(FieldType.vec4f, WET_PINNING_VECS),
        /** A âncora do domínio das partículas (spec 044): o bloco de que as posições são locais. */
        /**
         * 1: os corpos do solver têm mais de um material (spec 045) — o laço dos vizinhos lê o material de cada vizinho;
         * 0: um material só, e a linha da própria partícula vale para todos.
         */
        mixed_materials: FieldType.u32,
        anchor: FieldType.vec4i,
    },
    { addressSpace: 'uniform' },
);

/**
 * Position Based Fluids (Macklin & Müller 2013). O que é do material de cada corpo (a massa da partícula, a densidade
 * de repouso, a restituição) vem da tabela por corpo do solver (`FluidMaterialRow`, spec 045); `mass_over_density` é
 * o volume de repouso da partícula (s³), o mesmo em todo material.
 */
export const PBFSimParamsSchema = new StructSchema(
    'PBFSimParams',
    {
        gravity: FieldType.vec3f,
        /** Substeps por passo: a duração de um sai do relógio da cena (`time_substep_dt`, spec 042). */
        substeps: FieldType.u32,
        h: FieldType.f32,
        relaxation: FieldType.f32,
        s_corr_k: FieldType.f32,
        s_corr_n: FieldType.f32,
        vorticity_eps: FieldType.f32,
        xsph_c: FieldType.f32,
        /**
         * A duração de um substep (s), escrita por evento (o passo do relógio dividido pelos substeps do passo estável,
         * em precisão dupla: o mesmo valor de antes da spec 042, bit a bit).
         */
        dt: FieldType.f32,
        particle_count: FieldType.u32,
        max_neighbors: FieldType.u32,
        collision_radius: FieldType.f32,
        bound_min: FieldType.vec3f,
        mass_over_density: FieldType.f32,
        /** Passo da lista de vizinhos intercalada (`k * neighbor_stride + i`). */
        neighbor_stride: FieldType.u32,
        /** γ da coesão de Akinci, a tensão da borda não resolvida (0 = desligada; spec 030, T066e). */
        cohesion_gamma: FieldType.f32,
        /** Escala da adesão às fronteiras, m/s² (0 = desligada; spec 030; com tensão, só a borda não resolvida). */
        adhesion_accel: FieldType.f32,
        /** Arrasto tangencial da adesão no contato, 1/s (spec 030). */
        adhesion_tangential: FieldType.f32,
        /** Suporte H da vizinhança (2h no SPH, h no PBF): alcance da coesão e da adesão (spec 030). */
        support: FieldType.f32,
        /**
         * A iteração do quadro desta região: o tempo simulado que as funções dos campos recebem (spec 009) sai dela e do
         * relógio da cena (`time_substep`).
         */
        iteration: FieldType.u32,
        /**
         * Gota solta (spec 034): a partícula com menos vizinhas que isto (0 = desligado) encostada num sólido que a
         * água molha tem a borda ancorada nele, com a aceleração de `wet_pinning` da superfície dele.
         */
        wet_neighbors: FieldType.u32,
        /** Tensão superficial contínua σ/ρ₀, m³/s² (0 = desligada; spec 034, T066e). */
        surface_tension: FieldType.f32,
        /** cos θ do ângulo de contato de Young com os sólidos (a normal da borda junto deles; spec 034, T066e). */
        wet_cos: FieldType.f32,
        /** Canto máximo do domínio (spec 010: com `open_bounds`, o que sai da caixa é retirado). */
        bound_max: FieldType.vec3f,
        /** Domínio aberto (spec 010): sem paredes nem adesão nos planos do domínio; quem sai da caixa é retirado. */
        open_bounds: FieldType.u32,
        /**
         * Ancoramento da borda da gota solta por superfície (spec 034, T066d; `ParticlePhysics.dropPinning`, m/s²): a
         * entrada k da tabela das `SurfacePhysics` (0 a padrão; `collider_surfaces`) em `[k / 4][k % 4]`.
         */
        wet_pinning: fieldArray(FieldType.vec4f, WET_PINNING_VECS),
        /** A âncora do domínio das partículas (spec 044): o bloco de que as posições são locais. */
        /**
         * 1: os corpos do solver têm mais de um material (spec 045) — o laço dos vizinhos lê o material de cada vizinho;
         * 0: um material só, e a linha da própria partícula vale para todos.
         */
        mixed_materials: FieldType.u32,
        anchor: FieldType.vec4i,
        /** Iterações do solver por substep: a colisão roda em cada uma (a fração do quadro de cada passada, P7). */
        solver_iters: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/**
 * Parâmetros de uma região do solver de corpos rígidos (uma por passo, uma por subpasso e, em cada subpasso, uma por cor do solve; por offset dinâmico):
 * `gravity.w` é a duração da região (o passo inteiro, ou o subpasso).
 */
export const RBSimParamsSchema = new StructSchema(
    'RBSimParams',
    {
        gravity: FieldType.vec4f,
        body_count: FieldType.u32,
        max_contacts: FieldType.u32,
        /**
         * A posição da região dentro do passo: 0 na do passo, k + 1 no subpasso k. O tempo dos campos sai dela e do
         * relógio da cena (`rb_clock.wgsl`, spec 042).
         */
        substep: FieldType.u32,
        /** O passo do quadro desta região. */
        step: FieldType.u32,
        /** A duração do passo inteiro (s). */
        dt_frame: FieldType.f32,
        /** A penetração tolerada (m): abaixo dela o contato não empurra. */
        penetration_slop: FieldType.f32,
        /**
         * A frequência (Hz) e o amortecimento (razão) da mola que desfaz a penetração (a restrição mole de `lcp.wgsl`).
         */
        contact_hertz: FieldType.f32,
        contact_damping: FieldType.f32,
        /** O teto da velocidade com que o contato desfaz a penetração (m/s). */
        push_limit: FieldType.f32,
        /** A velocidade de aproximação (m/s) abaixo da qual o contato não devolve restituição. */
        restitution_threshold: FieldType.f32,
        sleep_lin_threshold: FieldType.f32,
        warm_start_factor: FieldType.f32,
        warm_capacity: FieldType.u32,
        /** Substeps por passo. */
        substeps: FieldType.u32,
        /** Densidade do corpo para os campos (empuxo); 0 = sem densidade (spec 009). */
        field_density: FieldType.f32,
        /** A cor que a região resolve (as regiões do solve por cores: uma por cor em cada subpasso). */
        color: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);
