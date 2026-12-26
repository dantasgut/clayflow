import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/**
 * Partícula secundária de um fluido (spec 010): posição e tipo (w: 0 spray, 1 espuma, 2 bolha); velocidade. A vida fica no
 * pool paralelo `ParticleLife` (spec 047, T009): o sistema das secundárias é um corpo de partículas em pool.
 */
export const DiffuseParticleSchema = new StructSchema('DiffuseParticle', {
    pos: FieldType.vec4f,
    vel: FieldType.vec4f,
});

/**
 * Parâmetros das partículas secundárias de um quadro (spec 010): faixa e layout do fluido no pool, busca de vizinhos e
 * grade, anel, potenciais de geração (limiares e ganhos de Ihmsen 2012), dinâmica de cada tipo e caixa do domínio.
 */
export const DiffuseParamsSchema = new StructSchema(
    'DiffuseParams',
    {
        fluid_count: FieldType.u32,
        fluid_stride: FieldType.u32,
        pos_offset: FieldType.u32,
        vel_offset: FieldType.u32,
        max_neighbors: FieldType.u32,
        list_stride: FieldType.u32,
        capacity: FieldType.u32,
        /** O registro do corpo de fluido de origem (`block.w` das partículas dele, spec 045): só ele gera. */
        source_record: FieldType.u32,
        grid_x: FieldType.u32,
        grid_y: FieldType.u32,
        grid_z: FieldType.u32,
        spray_max: FieldType.u32,
        grid_origin: FieldType.vec3f,
        cell_size: FieldType.f32,
        gravity: FieldType.vec3f,
        /** O anel do sistema das secundárias (`ParticleRing`; spec 047, T009). */
        ring: FieldType.u32,
        bound_min: FieldType.vec3f,
        h: FieldType.f32,
        bound_max: FieldType.vec3f,
        bubble_min: FieldType.u32,
        ta_min: FieldType.f32,
        ta_max: FieldType.f32,
        wc_min: FieldType.f32,
        wc_max: FieldType.f32,
        k_min: FieldType.f32,
        k_max: FieldType.f32,
        k_ta: FieldType.f32,
        k_wc: FieldType.f32,
        lifetime: FieldType.f32,
        air_drag: FieldType.f32,
        buoyancy: FieldType.f32,
        bubble_drag: FieldType.f32,
        spawn_radius: FieldType.f32,
        spawn_spread: FieldType.f32,
        spray_aging: FieldType.f32,
        /**
         * O passo do quadro desta região (as regiões 1 + k: a dinâmica do passo k). A duração, o tempo e a semente da
         * geração saem do relógio da cena nos kernels (spec 042).
         */
        step: FieldType.u32,
        /** Células por eixo da grade do domínio (`grid_x/y/z` são as da tabela da busca: `ns_table_cell`, spec 034). */
        domain_x: FieldType.u32,
        domain_y: FieldType.u32,
        domain_z: FieldType.u32,
        /** O primeiro slot do sistema das secundárias no pool delas. */
        first: FieldType.u32,
        /** O deslocamento de `block` no registro da partícula do fluido (em floats), `NONE` sem ele. */
        block_offset: FieldType.u32,
        /** O bloco da âncora do domínio (spec 044): as secundárias são locais a ele (para os campos de força). */
        anchor: FieldType.vec4i,
        /** O slot do registro da `UpdateFunction` das secundárias no pool da forma dela (spec 047, T030; 0 sem ela). */
        record_slot: FieldType.u32,
        /**
         * A água ampla como origem (spec 050, T078): as partículas por joule dissipado na quebra, a fração que nasce
         * como borrifo, a menor e a maior vida (s), a velocidade de subida das bolhas (m/s), a potência dissipada numa
         * célula (W) que dá a maior vida, e a meia espessura (m) da faixa da superfície em que a partícula é espuma.
         */
        water_rate: FieldType.f32,
        water_spray: FieldType.f32,
        life_min: FieldType.f32,
        life_max: FieldType.f32,
        water_rise: FieldType.f32,
        water_power: FieldType.f32,
        water_band: FieldType.f32,
    },
    { addressSpace: 'uniform' },
);
