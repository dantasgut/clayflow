import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { particleLifeSchema } from '../../particles/ParticleLife';
import { ParticleRingSchema } from '../../particles/EmitterSchemas';
import { PARTICLE_ALIVE, updateFnReady } from '../../particles/shaders';
import { particleAttributes } from '../../particles/ParticleAttributes';
import { fieldAccelReady, fieldPointTypes } from './fields';
import { stepClock } from '../../gpu/shaders/stepClock';
import { timeResource } from '../../scene/resources';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResourceType } from '../../../scene/shaders/WgslResource';
import { poolLive } from '../../gpu/compute/shaders';
import { basis, contactResponse, constants, positionBlock, random } from '../../gpu/shaders/math';
import { neighborResources, nsTableCell } from '../../gpu/shaders/neighborSearch';
import diffuseBaseSource from '../../gpu/wgsl/diffuse/diffuse_base.wgsl?raw';
import diffuseCommonSource from '../../gpu/wgsl/diffuse/diffuse_common.wgsl?raw';
import diffuseSpawnSource from '../../gpu/wgsl/diffuse/diffuse_spawn.wgsl?raw';
import diffuseUpdateSource from '../../gpu/wgsl/diffuse/diffuse_update.wgsl?raw';
import diffuseCollideSource from '../../gpu/wgsl/diffuse/diffuse_collide.wgsl?raw';
import { DiffuseParamsSchema, DiffuseParticleSchema } from '../../particles/DiffuseSchemas';

// Partículas secundárias de um fluido (spec 010; Ihmsen et al. 2012): spray, espuma e bolhas.

const stage = (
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
const u32s: WgslResourceType = { wgsl: 'u32', array: true };

/**
 * Recursos das partículas secundárias (spec 031): privados do `DiffuseFlow` (por pipeline: cada entidade tem os seus,
 * o pool do fluido de origem incluído). Os parâmetros (`diffuse_params`: geração na região 0, um passo por região
 * seguinte, offset dinâmico) mudam entre despachos (`draw`). A grade lida no passo é a da busca de vizinhos
 * (`cell_start`, `sorted_particles` de `neighborResources`); a contagem por célula e a lista de vizinhos são lidas
 * como `u32` simples (lá são escritas).
 */
export const diffuseResources = Object.freeze({
    params: wgslResource({
        name: 'diffuse_params',
        binding: { uniform: true },
        type: { schema: DiffuseParamsSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    /** Pool das partículas do fluido de origem, lido em floats (passo e deslocamentos nos parâmetros). */
    fluid: stage('fluid', 'read', { wgsl: 'f32', array: true }),
    fluidLive: stage('fluid_live', 'read', u32s),
    /** A vida das partículas do fluido (`ParticleLife`, 4 palavras por partícula; spec 047, T011). */
    fluidLife: stage('fluid_life', 'read', u32s),
    neighborList: stage('neighbor_list', 'read', u32s),
    neighborCount: stage('neighbor_count', 'read', u32s),
    cellCount: stage('cell_count', 'read', u32s),
    normals: stage('diffuse_normals', 'read_write', { wgsl: 'vec4f', array: true }),
    counts: stage('diffuse_counts', 'read_write', u32s),
    offsets: stage('diffuse_offsets', 'read', u32s),
    /** O pool das secundárias (spec 047, T009: o do sistema delas). */
    particles: stage('diffuse', 'read_write', { schema: DiffuseParticleSchema, array: true }),
    /** A vida das secundárias (o pool paralelo `ParticleLife`). */
    life: stage('diffuse_life', 'read_write', {
        schema: particleLifeSchema(DiffuseParticleSchema),
        array: true,
    }),
    /** Os anéis dos sistemas (`ParticleRing`): a cabeça e as substituídas do das secundárias. */
    rings: stage('diffuse_rings', 'read_write', { schema: ParticleRingSchema, array: true }),
    vertices: stage('diffuse_vertices', 'read_write', { wgsl: 'f32', array: true }),
});
const R = diffuseResources;

/** O que vale para toda origem das secundárias: os tipos, os aleatórios determinísticos e o relógio da geração. */
export const diffuseBase = wgslModule({
    name: 'diffuse_base',
    source: diffuseBaseSource,
    requires: [random, timeResource],
});

/** Leitura do fluido no pool e peso radial. */
export const diffuseCommon = wgslModule({
    name: 'diffuse_common',
    source: diffuseCommonSource,
    requires: [diffuseBase, NONE.module, R.params, R.fluid],
    structs: [DiffuseParamsSchema],
});

/** Geração: normais de superfície, potenciais, criação no anel e avanço do topo. */
export const diffuseSpawn = wgslModule({
    name: 'diffuse_spawn',
    source: diffuseSpawnSource,
    requires: [
        basis,
        constants,
        poolLive,
        diffuseCommon,
        WORKGROUP_SIZE.module,
        R.params,
        R.fluid,
        R.fluidLive,
        R.fluidLife,
        R.neighborList,
        R.neighborCount,
        R.normals,
        R.counts,
        R.offsets,
        R.particles,
        R.life,
        R.rings,
        PARTICLE_ALIVE.module,
    ],
    structs: [
        DiffuseParamsSchema,
        DiffuseParticleSchema,
        particleLifeSchema(DiffuseParticleSchema),
        ParticleRingSchema,
    ],
});

/** Um passo: vizinhança do fluido pela grade, classificação e dinâmica de spray, espuma e bolha. */
export const diffuseUpdate = wgslModule({
    name: 'diffuse_update',
    source: diffuseUpdateSource,
    requires: [
        diffuseCommon,
        nsTableCell,
        WORKGROUP_SIZE.module,
        R.params,
        R.fluid,
        neighborResources.cellStart,
        R.cellCount,
        neighborResources.sortedParticlesRead,
        R.particles,
        R.life,
        fieldPointTypes,
        fieldAccelReady,
        positionBlock,
        stepClock,
        // A vista e a mudança (sem atributos) e o ponto `particle_update` (spec 047, T030).
        particleAttributes().io,
        updateFnReady,
        PARTICLE_ALIVE.module,
    ],
    structs: [
        DiffuseParamsSchema,
        DiffuseParticleSchema,
        particleLifeSchema(DiffuseParticleSchema),
    ],
});

/** Colisão com os colliders e vértices da nuvem de pontos do desenho. */
export const diffuseCollide = wgslModule({
    name: 'diffuse_collide',
    source: diffuseCollideSource,
    requires: [
        contactResponse,
        stepClock,
        WORKGROUP_SIZE.module,
        R.params,
        R.particles,
        R.life,
        R.vertices,
        PARTICLE_ALIVE.module,
    ],
    structs: [
        DiffuseParamsSchema,
        DiffuseParticleSchema,
        particleLifeSchema(DiffuseParticleSchema),
    ],
});
