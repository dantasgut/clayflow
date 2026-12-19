import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/**
 * Parâmetros de um passo de uma fonte (spec 009; spec 047: uma região por passo, offset dinâmico): a taxa por passo em
 * ponto fixo e a base da fonte (o total emitido e a fração acumulada no passo global `base_step`; `emit_clock.wgsl`), a
 * capacidade do sistema alvo, o registro da fonte (o anel do sistema), a semente, o registro da função, a vida, a forma
 * pronta e a matriz de mundo da entidade. A cabeça do anel fica na GPU (`ParticleRing`).
 */
export const EmitterParamsSchema = new StructSchema(
    'EmitterParams',
    {
        /** O slot do registro da fonte (`ParticleSourceRecord`): o anel do sistema alvo. */
        source_slot: FieldType.u32,
        /** A parte inteira da taxa por passo (`rate × stepDt`). */
        rate_whole: FieldType.u32,
        /** O total emitido até a base. */
        base_emitted: FieldType.u32,
        /** A capacidade do sistema alvo. */
        capacity: FieldType.u32,
        /** O passo do quadro desta região: o tempo e a contagem das partículas saem dele e do relógio da cena. */
        step: FieldType.u32,
        /** A fração da taxa por passo, em 2⁻³². */
        rate_fraction: FieldType.u32,
        seed: FieldType.u32,
        record_slot: FieldType.u32,
        lifetime: FieldType.f32,
        shape_kind: FieldType.u32,
        /** O passo global da base (`time.stepCount` quando ela foi escrita). */
        base_step: FieldType.u32,
        /** A fração acumulada da taxa na base, em 2⁻³². */
        base_acc: FieldType.u32,
        /**
         * O slot da matriz de mundo da entidade da fonte (pool `WorldTransform`, spec 044); `NONE` sem `Transform`. As
         * partículas nascem por ela.
         */
        transform_slot: FieldType.u32,
        shape_a: FieldType.vec4f,
        shape_b: FieldType.vec4f,
        shape_s: FieldType.vec4f,
        /** O terceiro vetor da forma (a velocidade da caixa; spec 047, T022). */
        shape_c: FieldType.vec4f,
        /** A rajada (spec 047, T026): as partículas e o passo global em que nascem juntas (`NONE`: sem rajada). */
        burst_count: FieldType.u32,
        burst_step: FieldType.u32,
        /**
         * A fonte de evento (spec 047, T025): o anel do sistema que gera os eventos (`NONE`: não é fonte de evento), as
         * partículas por evento, a fração da velocidade do impacto que elas herdam e a velocidade do espalhamento.
         */
        event_ring: FieldType.u32,
        per_event: FieldType.u32,
        event_inherit: FieldType.f32,
        event_spread: FieldType.f32,
        /** O subemissor (spec 047, T024): a faixa do sistema de origem no pool (`src_count` 0: não é subemissor). */
        src_first: FieldType.u32,
        src_count: FieldType.u32,
        /** A malha (spec 047, T023): os triângulos, os índices de 16 bits (1) e as palavras por vértice. */
        mesh_tris: FieldType.u32,
        mesh_index_u16: FieldType.u32,
        mesh_stride: FieldType.u32,
        /**
         * A torneira (spec 047, T027): o layout do pool do fluido alvo em `vec4f` — o registro, a posição, a velocidade,
         * a posição anterior e o bloco (`NONE` sem eles).
         */
        fluid_stride: FieldType.u32,
        fluid_pos: FieldType.u32,
        fluid_vel: FieldType.u32,
        fluid_pos_old: FieldType.u32,
        fluid_block: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/** Parâmetros da tabela de áreas da malha de uma fonte (spec 047, T023): o peso do maior triângulo (2³¹ / triângulos). */
export const MeshEmitParamsSchema = new StructSchema(
    'MeshEmitParams',
    {
        tris: FieldType.u32,
        index_u16: FieldType.u32,
        stride: FieldType.u32,
        unit: FieldType.f32,
    },
    { addressSpace: 'uniform' },
);

/**
 * Parâmetros de um passo das partículas de efeito (spec 047, T008, T019; uma região por sistema e passo): o passo do
 * quadro, a faixa do sistema no pool, o registro da função `particle_update` dele e a gravidade. As regiões do bloco 0
 * são as da colisão, que percorre o pool inteiro (a faixa toda).
 */
export const EffectStepSchema = new StructSchema(
    'EffectStep',
    {
        step: FieldType.u32,
        /** As partículas do sistema (a faixa dele no pool, a partir de `first`). */
        count: FieldType.u32,
        first: FieldType.u32,
        /** O slot do registro da `UpdateFunction` do sistema no pool da forma dela (0 sem ela). */
        record_slot: FieldType.u32,
        gravity: FieldType.vec3f,
        /** O anel do sistema (a passagem que ele recebe avança a cabeça dele; spec 047, T021). */
        ring: FieldType.u32,
        /** A região do sistema (spec 047, T021): o bloco e os cantos locais a ele; `region_min.w` 1 quando há região. */
        region_block: FieldType.vec4i,
        region_min: FieldType.vec4f,
        region_max: FieldType.vec4f,
        /** O anel do sistema que recebe a partícula que sai da região (`NONE`: ela morre). */
        exit_ring: FieldType.u32,
        /** O slot do registro da `DensityFieldFunction` do sistema no pool da forma dela (0 sem ela; spec 047, T102). */
        field_slot: FieldType.u32,
        /** O caminhante: (o meio lado do salto, os passos por passo da física, a fase na cor ≠ 0, 0). */
        walk: FieldType.vec4f,
        /** O centro da amostragem, no mundo. */
        walk_center: FieldType.vec4f,
    },
    { addressSpace: 'uniform' },
);

/**
 * A partícula de efeito (spec 047, T008): um corpo de partículas em pool, sem interação entre si (o `ParticleSystem`). A
 * posição é local ao bloco (`block.xyz`, spec 044); `block.w` é o registro do sistema (`BodyRecord`, como nos corpos
 * de partículas). A vida fica no pool paralelo `ParticleLife` (o mesmo slot).
 */
export const EffectParticleSchema = new StructSchema('EffectParticle', {
    pos: FieldType.vec4f,
    vel: FieldType.vec4f,
    /** A cor da partícula (a que a fonte deu). */
    color: FieldType.vec4f,
    block: FieldType.vec4i,
});

/** A política do anel cheio (`ParticleRing.policy`; spec 047, R2): substitui a mais velha, ou não nasce. */
export const PARTICLE_RING_POLICY = Object.freeze({ oldest: 0, wait: 1 } as const);

/**
 * O anel de um sistema de partículas (spec 047, T005, T007): a faixa do sistema no pool e a cabeça, que a GPU avança a
 * cada nascimento (o estado entre quadros fica na GPU). Nada é sobrescrito em silêncio: `replaced` conta as vivas que a
 * política `'oldest'` substituiu e `unborn` as que a política `'wait'` não fez nascer.
 */
export const ParticleRingSchema = new StructSchema('ParticleRing', {
    /** O primeiro slot do sistema no pool das partículas (resolvido pela C2). */
    first: FieldType.u32,
    /**
     * Onde o anel começa na faixa (local; 0 nos sistemas): a reserva de um fluido que recebe partículas de uma torneira
     * fica depois das partículas dele (spec 047, T027).
     */
    offset: FieldType.u32,
    capacity: FieldType.u32,
    /** `PARTICLE_RING_POLICY`. */
    policy: FieldType.u32,
    /** O próximo slot do anel (local à faixa). */
    head: FieldType.u32,
    /** O total de nascimentos pedidos (mod 2³²). */
    emitted: FieldType.u32,
    replaced: FieldType.atomicU32,
    unborn: FieldType.atomicU32,
    /** `PARTICLE_RING_FLAG`. */
    flags: FieldType.u32,
    /** As partículas que outro sistema passou a este no passo (spec 047, T021): somadas à cabeça depois dos passos. */
    handoff: FieldType.atomicU32,
    /** As partículas recebidas de outro sistema (mod 2³²). */
    received: FieldType.u32,
    /** O material das partículas no contato (spec 047, T028): a restituição, o atrito estático e o dinâmico, as regras. */
    restitution: FieldType.f32,
    static_friction: FieldType.f32,
    dynamic_friction: FieldType.f32,
    combine: FieldType.u32,
    /** O que a partícula faz ao tocar um collider (`PARTICLE_HIT`). */
    on_hit: FieldType.u32,
    /**
     * Os eventos de colisão (spec 047, T025): o primeiro slot do pool deles (resolvido pela C2; `NONE` sem eventos), a
     * capacidade de cada metade, os pedidos de cada metade (a do passo par e a do ímpar) e os perdidos.
     */
    events_first: FieldType.u32,
    event_capacity: FieldType.u32,
    event_count0: FieldType.atomicU32,
    event_count1: FieldType.atomicU32,
    event_lost: FieldType.atomicU32,
});

/**
 * Um evento de colisão (spec 047, T025): onde a partícula tocou (local ao bloco), a velocidade dela depois do contato e
 * o bloco. Escrito pela colisão num passo, lido pelas fontes de evento no seguinte.
 */
export const ParticleEventSchema = new StructSchema('ParticleEvent', {
    pos: FieldType.vec4f,
    vel: FieldType.vec4f,
    block: FieldType.vec4i,
});

/** O que a partícula de um sistema faz ao tocar um collider (`ParticleRing.on_hit`; spec 047, T028). */
export const PARTICLE_HIT = Object.freeze({ bounce: 0, die: 1, stick: 2 } as const);

/**
 * O grude de uma partícula (spec 047, T029), num pool paralelo no slot dela (na arena da GPU): o corpo dono do sólido em
 * que ela se prendeu (`COLLIDER_NO_OWNER`: o sólido sem corpo), a posição dela no referencial do corpo (no do sólido sem
 * corpo, a da âncora das colisões), e a semente da vida de quem se prendeu — a partícula que nascer depois no mesmo
 * slot tem outra semente e não herda o grude.
 */
export const ParticleStickSchema = new StructSchema('ParticleStick', {
    local: FieldType.vec4f,
    owner: FieldType.u32,
    seed: FieldType.u32,
    stuck: FieldType.u32,
    _pad: FieldType.u32,
});

/** As marcas do sistema (`ParticleRing.flags`): as partículas colidem com os colliders da cena. */
export const PARTICLE_RING_FLAG = Object.freeze({ collides: 1, events: 2 } as const);

/** O registro de uma fonte (spec 047, T006): o anel do sistema em que ela faz nascer (o slot resolvido pela C2). */
export const ParticleSourceRecordSchema = new StructSchema('ParticleSourceRecord', {
    ring: FieldType.u32,
});
