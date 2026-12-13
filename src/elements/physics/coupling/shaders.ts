import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema, fieldArray } from '../../../scene/descriptors/StructSchema';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResourceType } from '../../../scene/shaders/WgslResource';
import { poolLive, spatialHash } from '../../gpu/compute/shaders';
import { timeResource } from '../../scene/resources';
import { FluidMaterialRowSchema } from '../material/schemas';
import { fluidMaterialRows } from '../material/shaders';
import particleContactSource from '../../gpu/wgsl/kernels/particle_contact.wgsl?raw';

/** Pools que entram no contato entre solvers, no máximo (`CONTACT_KINDS` no kernel). */
export const PARTICLE_CONTACT_KINDS = 8;

/**
 * Um pool de partículas no contato entre solvers (P7): como ler as partículas dele em palavras e onde elas ficam na
 * lista comum.
 */
export const ParticleContactKindSchema = new StructSchema(
    'ParticleContactKind',
    {
        /** Palavras (f32) por partícula no pool. */
        stride: FieldType.u32,
        /** A palavra da velocidade dentro da partícula. */
        vel: FieldType.u32,
        /** Partículas do pool. */
        count: FieldType.u32,
        /** O início do pool na lista comum. */
        base: FieldType.u32,
        /** O raio de contato das partículas do pool (m), quando a partícula não guarda o dela (`radius_at`). */
        radius: FieldType.f32,
        /**
         * De onde vem o inverso da massa de cada partícula: negativo — ela o guarda em `pos.w` (corpo mole); senão, do
         * material do corpo dela (a tabela por corpo, pelo registro em `body_at`).
         */
        inv_mass: FieldType.f32,
        /** A palavra, dentro da partícula, do raio de contato dela; `NONE`: o raio é o do pool. */
        radius_at: FieldType.u32,
        /** 1: o pool é de um solver de grade (MPM) — a correção de posição entra como velocidade (ver o kernel). */
        by_velocity: FieldType.u32,
        /** A palavra, dentro da partícula, do registro do corpo dela (`block.w`, spec 045). */
        body_at: FieldType.u32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
        _pad2: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/** A lista comum do contato entre solvers: o início de cada pool nela (os que não entram, no fim) e a grade. */
export const ParticleContactRangesSchema = new StructSchema(
    'ParticleContactRanges',
    {
        base: fieldArray(FieldType.vec4u, PARTICLE_CONTACT_KINDS / 4),
        /** Partículas na lista. */
        total: FieldType.u32,
        /** Baldes da grade menos um (a tabela da grade de pontos, potência de dois). */
        table_mask: FieldType.u32,
        /** O lado da célula da grade (m): o dobro do maior raio de contato. */
        cell_size: FieldType.f32,
        _pad: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/**
 * A rodada do contato (spec 045, T051b), uma região por número de rodadas do quadro (offset dinâmico): `slots` rodadas
 * no quadro; `interleaved` 1 quando os solvers avançam entre elas (o grupo de subpassos) — cada rodada vê o movimento de
 * um subpasso —, 0 quando as rodadas rodam depois dos solvers, sobre as mesmas posições.
 */
export const ParticleContactRoundSchema = new StructSchema(
    'ParticleContactRound',
    {
        slots: FieldType.u32,
        interleaved: FieldType.u32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/** Um `vec4f` da lista comum (o centro e o raio; a velocidade e o inverso da massa; as correções). */
export const ParticleContactVec4Schema = new StructSchema('ParticleContactVec4', {
    v: FieldType.vec4f,
});

const priv = (
    name: string,
    access: 'read' | 'read_write',
    type: WgslResourceType,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: 'private',
    });

const vec4s = { wgsl: 'vec4f', array: true } as const;
const words = { wgsl: 'u32', array: true } as const;

/** Recursos do contato entre solvers: ligados por kernel pelo `ParticleContactFlow` (o pool muda de um para o outro). */
export const particleContactResources = Object.freeze({
    /** O pool de partículas, em palavras. */
    pool: priv('contact_pool', 'read_write', { wgsl: 'f32', array: true }),
    /** Os slots vivos do pool. */
    live: priv('contact_live', 'read', words),
    /** Como ler o pool. */
    kind: wgslResource({
        name: 'contact_kind',
        binding: { uniform: true },
        type: { schema: ParticleContactKindSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    /** O início de cada pool na lista comum. */
    ranges: wgslResource({
        name: 'contact_ranges',
        binding: { uniform: true },
        type: { schema: ParticleContactRangesSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    /** A rodada: quantas no quadro e se os solvers avançam entre elas (uma região por número de rodadas). */
    round: wgslResource({
        name: 'contact_round',
        binding: { uniform: true },
        type: { schema: ParticleContactRoundSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    /** A lista comum: o centro e o raio (negativo: fora do contato). */
    proxies: priv('contact_proxies', 'read_write', vec4s),
    /** A velocidade e o inverso da massa de cada partícula da lista. */
    state: priv('contact_state', 'read_write', vec4s),
    /** A correção de posição (com a marca de contato em `w`) e a de velocidade, dois `vec4f` por partícula. */
    deltas: priv('contact_deltas', 'read_write', vec4s),
    /** A grade sobre a lista comum (`SpatialHashGrid`): o início de cada balde nos itens. */
    cellStart: priv('contact_cell_start', 'read', words),
    /** As partículas de cada balde. */
    cellCount: priv('contact_cell_count', 'read', words),
    /** Os índices das partículas da lista comum, agrupados por balde e em ordem dentro dele. */
    cellItems: priv('contact_cell_items', 'read', words),
});
const R = particleContactResources;

/** O contato entre partículas de solvers diferentes (P7): juntar, resolver, devolver. */
export const particleContact = wgslModule({
    name: 'particle_contact',
    source: particleContactSource,
    requires: [
        spatialHash,
        poolLive,
        NONE.module,
        timeResource,
        WORKGROUP_SIZE.module,
        R.pool,
        R.live,
        R.kind,
        R.ranges,
        R.round,
        R.proxies,
        R.state,
        R.deltas,
        R.cellStart,
        R.cellCount,
        R.cellItems,
        fluidMaterialRows,
    ],
    structs: [
        ParticleContactKindSchema,
        ParticleContactRangesSchema,
        ParticleContactRoundSchema,
        FluidMaterialRowSchema,
    ],
});
