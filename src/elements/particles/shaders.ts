import { sharedConstant } from '../../scene/shaders/SharedConstant';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import particleLifeSource from '../gpu/wgsl/math/particle_life.wgsl?raw';
import { PARTICLE_LIFE_FLAG, fluidExitSchema, particleLifeSchema } from './ParticleLife';
import {
    basis,
    contactResponseMaterial,
    finite,
    noise,
    positionBlock,
    constants,
    random,
    sampling,
} from '../gpu/shaders/math';
import { worldsResource } from '../scene/resources';
import emitFrameSource from '../gpu/wgsl/kernels/emit_frame.wgsl?raw';
import { stepClock } from '../gpu/shaders/stepClock';
import emitClockSource from '../gpu/wgsl/kernels/emit_clock.wgsl?raw';
import { NONE, WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { wgslModule, type WgslModule } from '../../scene/shaders/WgslModule';
import { poolLive } from '../gpu/compute/shaders';
import { wgslResource } from '../../scene/shaders/WgslResource';
import { POINT_PARAMS, wgslPoint } from '../../scene/shaders/WgslPoint';
import emitPointTypesSource from '../gpu/wgsl/kernels/emit_point_types.wgsl?raw';
import emitFnReadySource from '../gpu/wgsl/kernels/emit_fn_ready.wgsl?raw';
import emitAdvanceSource from '../gpu/wgsl/kernels/emit_advance.wgsl?raw';
import emitFromFluidSource from '../gpu/wgsl/kernels/emit_from_fluid.wgsl?raw';
import emitFluidSource from '../gpu/wgsl/kernels/emit_fluid.wgsl?raw';
import emitMeshSource from '../gpu/wgsl/kernels/emit_mesh.wgsl?raw';
import emitVolumeSource from '../gpu/wgsl/kernels/emit_volume.wgsl?raw';
import emitMeshPrepSource from '../gpu/wgsl/kernels/emit_mesh_prep.wgsl?raw';
import emitStoreSource from '../gpu/wgsl/kernels/emit_store.wgsl?raw';
import emitSpawnSource from '../gpu/wgsl/kernels/emit_spawn.wgsl?raw';
import emitUpdateSource from '../gpu/wgsl/kernels/emit_update.wgsl?raw';
import updateFnReadySource from '../gpu/wgsl/kernels/particle_update_fn_ready.wgsl?raw';
import { particleAttributes, type ParticleAttributeLayout } from './ParticleAttributes';
import emitCollideSource from '../gpu/wgsl/kernels/emit_collide.wgsl?raw';
import densityFieldFnReadySource from '../gpu/wgsl/kernels/density_field_fn_ready.wgsl?raw';
import densityFieldPointTypesSource from '../gpu/wgsl/kernels/density_field_point_types.wgsl?raw';
import densityWalkSource from '../gpu/wgsl/kernels/density_walk.wgsl?raw';
import hydrogenOrbitalSource from '../gpu/wgsl/kernels/hydrogen_orbital.wgsl?raw';
import { HYDROGEN_MAX_N } from './reference/hydrogen';
import { fieldAccelReady, fieldPointTypes } from '../physics/shaders/fields';
import {
    EffectParticleSchema,
    EffectStepSchema,
    MeshEmitParamsSchema,
    EmitterParamsSchema,
    PARTICLE_HIT,
    PARTICLE_RING_FLAG,
    PARTICLE_RING_POLICY,
    ParticleEventSchema,
    ParticleRingSchema,
    ParticleSourceRecordSchema,
    ParticleStickSchema,
} from './EmitterSchemas';
import { poolArenaWriter } from '../../scene/shaders/poolArena';

/** As marcas da vida como constantes comuns da CPU e da GPU (`PARTICLE_ALIVE`, `PARTICLE_RETIRED`). */
export const PARTICLE_ALIVE = sharedConstant('PARTICLE_ALIVE', PARTICLE_LIFE_FLAG.alive, 'u32');
export const PARTICLE_RETIRED = sharedConstant(
    'PARTICLE_RETIRED',
    PARTICLE_LIFE_FLAG.retired,
    'u32',
);

/**
 * O teste de vida das partículas de um pool (`particle_life.wgsl`; spec 047, T004), sobre o conjunto de vivos `live`
 * e a vida `life` dele: as funções `${prefix}_alive`, `_retired`, `_retire` e `_revive`.
 */
export function particleLife(prefix: string, live: WgslResource, life: WgslResource): WgslModule {
    return wgslModule({
        name: `particle_life_${prefix}`,
        source: particleLifeSource
            .replaceAll('{{P}}', prefix)
            .replaceAll('{{LIVE}}', live.name)
            .replaceAll('{{LIFE}}', life.name),
        requires: [poolLive, PARTICLE_ALIVE.module, PARTICLE_RETIRED.module, live, life],
    });
}

/** A política `'wait'` do anel e a marca de colisão do sistema, comuns à CPU e à GPU (spec 047, T007). */
export const PARTICLE_RING_EVENTS = sharedConstant(
    'PARTICLE_RING_EVENTS',
    PARTICLE_RING_FLAG.events,
    'u32',
);
export const PARTICLE_HIT_STICK = sharedConstant('PARTICLE_HIT_STICK', PARTICLE_HIT.stick, 'u32');

/** O grude das partículas (spec 047, T029): o pool `ParticleStick` lido e escrito pela arena da GPU. */
const stickWriter = poolArenaWriter({
    name: 'particle_stick',
    pool: ParticleStickSchema.name,
    schema: ParticleStickSchema,
});
export const PARTICLE_HIT_DIE = sharedConstant('PARTICLE_HIT_DIE', PARTICLE_HIT.die, 'u32');
export const PARTICLE_RING_WAIT = sharedConstant(
    'PARTICLE_RING_WAIT',
    PARTICLE_RING_POLICY.wait,
    'u32',
);
export const PARTICLE_RING_COLLIDES = sharedConstant(
    'PARTICLE_RING_COLLIDES',
    PARTICLE_RING_FLAG.collides,
    'u32',
);

/**
 * Recursos das partículas de efeito (spec 009, 031; spec 047): os parâmetros de cada passo de uma fonte (`emit_params`) e
 * das partículas (`effect_step`), uma região por passo, offset dinâmico (`draw`); o pool das partículas, a vida, os anéis
 * e os registros das fontes pelos slots do `EmitterFlow`. O registro da `EmitFunction` chega com o módulo dela (pool da
 * forma, R8).
 */
export const emitResources = Object.freeze({
    params: wgslResource({
        name: 'emit_params',
        binding: { uniform: true },
        type: { schema: EmitterParamsSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    step: wgslResource({
        name: 'effect_step',
        binding: { uniform: true },
        type: { schema: EffectStepSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    particles: wgslResource({
        name: 'effect_particles',
        binding: { storage: 'read_write' },
        type: { schema: EffectParticleSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'particles' },
    }),
    live: wgslResource({
        name: 'effect_live',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'particles', part: 'live' },
    }),
    life: wgslResource({
        name: 'particle_life',
        binding: { storage: 'read_write' },
        type: { schema: particleLifeSchema(EffectParticleSchema), array: true },
        frequency: 'stage',
        provider: { slot: 'life' },
    }),
    rings: wgslResource({
        name: 'particle_rings',
        binding: { storage: 'read_write' },
        type: { schema: ParticleRingSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'rings' },
    }),
    /**
     * Os eventos de colisão (spec 047, T025): o pool deles, ligado pelo estágio (garantido vazio quando nenhum sistema
     * os tem: os programas o ligam sempre).
     */
    events: wgslResource({
        name: 'particle_events',
        binding: { storage: 'read_write' },
        type: { schema: ParticleEventSchema, array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    sources: wgslResource({
        name: 'particle_sources',
        binding: { storage: 'read' },
        type: { schema: ParticleSourceRecordSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'sources' },
    }),
});
const R = emitResources;

/** O teste de vida das partículas de efeito (`particle_alive`; spec 047, T004). */
const effectLife = particleLife('particle', R.live, R.life);

/** Tipos do ponto `emit`: `EmittedParticle` e o sorteio `emit_rand(i, semente, canal)`. */
export const emitPointTypes = wgslModule({
    name: 'emit_point_types',
    source: emitPointTypesSource,
    requires: [noise],
});

/** Função pronta do ponto `emit`: as formas do emissor (ponto, esfera, cone). */
export const emitFnReady = wgslModule({
    name: 'emit_fn_ready',
    source: emitFnReadySource,
    requires: [emitPointTypes, R.params, basis, sampling],
    structs: [EmitterParamsSchema],
});

/** A contagem das partículas, o anel e o tempo de cada passo de um emissor, pelo relógio da cena (spec 042). */
export const emitClock = wgslModule({
    name: 'emit_clock',
    source: emitClockSource,
    requires: [stepClock, R.params, NONE.module],
    structs: [EmitterParamsSchema],
});

/** O referencial das partículas (spec 044): a matriz de mundo da entidade da fonte. */
export const emitFrame = wgslModule({
    name: 'emit_frame',
    source: emitFrameSource,
    requires: [positionBlock, NONE.module, worldsResource, R.params],
    structs: [EmitterParamsSchema],
});

/** Criação das partículas de um passo de uma fonte pela função `emit_fn`, no anel do sistema, e o avanço do anel. */
/** O recurso privado de um buffer da malha (spec 047, T023). */
const meshStorage = (name: string, access: 'read' | 'read_write', wgsl: string) =>
    wgslResource({
        name,
        binding: { storage: access },
        type: { wgsl, array: true },
        frequency: 'stage',
        provider: 'private',
    });

/**
 * Os recursos da malha de uma fonte (spec 047, T023): os vértices e os índices da geometria (em palavras), a tabela
 * acumulada dos pesos, o total (`mesh_meta[1]`) e, na preparação, as áreas, os pesos e os parâmetros.
 */
export const meshResources = Object.freeze({
    vertices: meshStorage('mesh_vertices', 'read', 'f32'),
    indices: meshStorage('mesh_indices', 'read', 'u32'),
    cumulative: meshStorage('mesh_cumulative', 'read', 'u32'),
    meta: meshStorage('mesh_meta', 'read', 'u32'),
    metaWrite: meshStorage('mesh_meta_rw', 'read_write', 'atomic<u32>'),
    areas: meshStorage('mesh_areas', 'read_write', 'f32'),
    weights: meshStorage('mesh_weights', 'read_write', 'u32'),
    params: wgslResource({
        name: 'mesh_params',
        binding: { uniform: true },
        type: { schema: MeshEmitParamsSchema },
        frequency: 'stage',
        provider: 'private',
    }),
});
const M = meshResources;

/** A tabela de áreas da malha de uma fonte: as áreas, a maior, os pesos e o total (spec 047, T023). */
export const emitMeshPrep = wgslModule({
    name: 'emit_mesh_prep',
    source: emitMeshPrepSource,
    requires: [
        WORKGROUP_SIZE.module,
        M.params,
        M.vertices,
        M.indices,
        M.areas,
        M.weights,
        M.cumulative,
        M.metaWrite,
    ],
    structs: [MeshEmitParamsSchema],
});

const meshSpawns = new Map<string, WgslModule>();

/** O nascer pela malha (spec 047, T023), pelo layout dos atributos do sistema alvo. */
export function emitMeshSpawnFor(layout: ParticleAttributeLayout): WgslModule {
    let m = meshSpawns.get(layout.hash);
    if (m === undefined) {
        m = wgslModule({
            name: `emit_mesh_spawn_${layout.hash}`,
            source: emitMeshSource,
            requires: [
                emitPointTypes,
                noise,
                emitFnReady,
                WORKGROUP_SIZE.module,
                R.params,
                emitClock,
                emitFrame,
                R.sources,
                R.rings,
                NONE.module,
                layout.io,
                emitStoreFor(layout),
                M.vertices,
                M.indices,
                M.cumulative,
                M.meta,
            ],
            structs: [EmitterParamsSchema, ParticleSourceRecordSchema, ParticleRingSchema],
        });
        meshSpawns.set(layout.hash, m);
    }
    return m;
}

/** A grade do volume de uma fonte de volume (spec 047, T051): o descritor `grid` do `FogVolume`, em palavras. */
export const volumeSourceResources = Object.freeze({
    grid: meshStorage('volume_grid', 'read', 'f32'),
});

const volumeSpawns = new Map<string, WgslModule>();

/** O nascer pelo volume (spec 047, T051), pelo layout dos atributos do sistema alvo. */
export function emitVolumeSpawnFor(layout: ParticleAttributeLayout): WgslModule {
    let m = volumeSpawns.get(layout.hash);
    if (m === undefined) {
        m = wgslModule({
            name: `emit_volume_spawn_${layout.hash}`,
            source: emitVolumeSource,
            requires: [
                emitPointTypes,
                noise,
                emitFnReady,
                WORKGROUP_SIZE.module,
                R.params,
                emitClock,
                R.sources,
                R.rings,
                NONE.module,
                layout.io,
                emitStoreFor(layout),
                volumeSourceResources.grid,
            ],
            structs: [EmitterParamsSchema, ParticleSourceRecordSchema, ParticleRingSchema],
        });
        volumeSpawns.set(layout.hash, m);
    }
    return m;
}

/** A torneira (spec 047, T027): o pool do fluido alvo (em `vec4f`) e a vida dele, ligados pelo estágio. */
export const fluidTargetResources = Object.freeze({
    particles: meshStorage('fluid_target', 'read_write', 'vec4f'),
    life: wgslResource({
        name: 'fluid_target_life',
        binding: { storage: 'read_write' },
        type: { schema: particleLifeSchema(EffectParticleSchema), array: true },
        frequency: 'stage',
        provider: 'private',
    }),
});

/** O nascer num corpo de fluido (a torneira; spec 047, T027): um programa para os três solvers, pelo layout do pool. */
export const emitFluidSpawn = wgslModule({
    name: 'emit_fluid_spawn',
    source: emitFluidSource,
    requires: [
        emitPointTypes,
        noise,
        emitFnReady,
        finite,
        WORKGROUP_SIZE.module,
        R.params,
        emitClock,
        emitFrame,
        R.sources,
        R.rings,
        NONE.module,
        PARTICLE_ALIVE.module,
        particleAttributes().io,
        fluidTargetResources.particles,
        fluidTargetResources.life,
    ],
    structs: [
        EmitterParamsSchema,
        ParticleSourceRecordSchema,
        ParticleRingSchema,
        particleLifeSchema(EffectParticleSchema),
    ],
});

/** A contagem do passo de uma fonte (com os eventos) e o avanço do anel do alvo (spec 047, T007, T025, T027). */
export const emitAdvance = wgslModule({
    name: 'emit_advance',
    source: emitAdvanceSource,
    requires: [WORKGROUP_SIZE.module, R.params, emitClock, R.sources, R.rings, NONE.module],
    structs: [EmitterParamsSchema, ParticleSourceRecordSchema, ParticleRingSchema],
});

/**
 * As fontes com origem num fluido (spec 047, C33): o pool do fluido (em `vec4f`), a vida dele e as saídas do domínio
 * aberto, ligados pelo estágio.
 */
export const fluidOriginResources = Object.freeze({
    particles: meshStorage('fluid_origin', 'read', 'vec4f'),
    life: wgslResource({
        name: 'fluid_origin_life',
        binding: { storage: 'read' },
        type: { schema: particleLifeSchema(EffectParticleSchema), array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    exits: wgslResource({
        name: 'fluid_origin_exits',
        binding: { storage: 'read' },
        type: { schema: fluidExitSchema(EffectParticleSchema), array: true },
        frequency: 'stage',
        provider: 'private',
    }),
});

const fromFluid = new Map<string, WgslModule>();

/** As fontes com origem num fluido (o subemissor e a saída), pelo layout dos atributos do sistema alvo (spec 047, C33). */
export function emitFromFluidFor(layout: ParticleAttributeLayout): WgslModule {
    let m = fromFluid.get(layout.hash);
    if (m === undefined) {
        const O = fluidOriginResources;
        m = wgslModule({
            name: `emit_from_fluid_${layout.hash}`,
            source: emitFromFluidSource,
            requires: [
                WORKGROUP_SIZE.module,
                R.params,
                emitClock,
                emitPointTypes,
                noise,
                sampling,
                R.sources,
                R.rings,
                NONE.module,
                PARTICLE_ALIVE.module,
                layout.io,
                emitStoreFor(layout),
                O.particles,
                O.life,
                O.exits,
            ],
            structs: [
                EmitterParamsSchema,
                ParticleSourceRecordSchema,
                ParticleRingSchema,
                EffectParticleSchema,
                particleLifeSchema(EffectParticleSchema),
                fluidExitSchema(EffectParticleSchema),
            ],
        });
        fromFluid.set(layout.hash, m);
    }
    return m;
}

const stores = new Map<string, WgslModule>();

/** O miolo comum do nascer (o slot do anel e a gravação da partícula), pelo layout dos atributos (spec 047, T023). */
export function emitStoreFor(layout: ParticleAttributeLayout): WgslModule {
    let m = stores.get(layout.hash);
    if (m === undefined) {
        m = wgslModule({
            name: `emit_store_${layout.hash}`,
            source: emitStoreSource,
            requires: [
                emitPointTypes,
                finite,
                R.particles,
                R.life,
                R.rings,
                NONE.module,
                PARTICLE_ALIVE.module,
                PARTICLE_RING_WAIT.module,
                layout.io,
            ],
            structs: [
                EffectParticleSchema,
                ParticleRingSchema,
                particleLifeSchema(EffectParticleSchema),
            ],
        });
        stores.set(layout.hash, m);
    }
    return m;
}

const spawns = new Map<string, WgslModule>();

/**
 * Criação das partículas de um passo de uma fonte pela função `emit_fn`, no anel do sistema alvo, e o avanço do anel;
 * os atributos do autor do layout do sistema alvo (`particle_io`; spec 047, T018) nascem com a cor da fonte.
 */
export function emitSpawnFor(layout: ParticleAttributeLayout): WgslModule {
    let m = spawns.get(layout.hash);
    if (m === undefined) {
        m = wgslModule({
            name: `emit_spawn_${layout.hash}`,
            source: emitSpawnSource,
            // `emit_rand` e o ruído ficam à mão da função do usuário.
            requires: [
                emitPointTypes,
                noise,
                emitFnReady,
                finite,
                WORKGROUP_SIZE.module,
                R.params,
                emitClock,
                emitFrame,
                R.particles,
                R.life,
                R.rings,
                R.sources,
                R.events,
                NONE.module,
                PARTICLE_ALIVE.module,
                PARTICLE_RING_WAIT.module,
                layout.io,
                emitStoreFor(layout),
                emitAdvance,
                // O subemissor (spec 047, T024): o teste de vida da origem e o sorteio da direção.
                effectLife,
                sampling,
            ],
            structs: [
                EmitterParamsSchema,
                EffectParticleSchema,
                ParticleRingSchema,
                ParticleSourceRecordSchema,
                ParticleEventSchema,
                particleLifeSchema(EffectParticleSchema),
            ],
        });
        spawns.set(layout.hash, m);
    }
    return m;
}

/** A criação sem atributos do autor (o hospedeiro em que a função `emit` é conferida). */
export const emitSpawn = emitSpawnFor(particleAttributes());

/** Um passo das partículas de efeito, sobre o pool: idade e morte, gravidade e campos. */
/** Função pronta do ponto `particle_update`: a partícula segue como está (spec 047, T019). */
export const updateFnReady = wgslModule({
    name: 'particle_update_fn_ready',
    source: updateFnReadySource,
});

const updates = new Map<string, WgslModule>();

/**
 * Um passo das partículas de efeito de um sistema, sobre a faixa dele: idade e morte, gravidade e campos, e a função
 * `particle_update` (ponto; spec 047, T019) com a vista dos atributos do layout do sistema (`particle_io`).
 */
export function emitUpdateFor(layout: ParticleAttributeLayout): WgslModule {
    let m = updates.get(layout.hash);
    if (m === undefined) {
        m = wgslModule({
            name: `emit_update_${layout.hash}`,
            source: emitUpdateSource,
            requires: [
                fieldPointTypes,
                fieldAccelReady,
                WORKGROUP_SIZE.module,
                stepClock,
                positionBlock,
                R.step,
                R.particles,
                effectLife,
                layout.io,
                updateFnReady,
                R.rings,
                NONE.module,
                emitStoreFor(layout),
            ],
            structs: [
                EffectStepSchema,
                EffectParticleSchema,
                particleLifeSchema(EffectParticleSchema),
            ],
        });
        updates.set(layout.hash, m);
    }
    return m;
}

/** O passo sem atributos do autor (o hospedeiro em que a função `particle_update` é conferida). */
export const emitUpdate = emitUpdateFor(particleAttributes());

/**
 * Ponto `particle_update` (spec 047, T019): `fn particle_update_fn(p: ParticleView, data: UpdateFnParams) ->
 * ParticleChange` — a partícula depois da gravidade e dos campos do passo; devolve a velocidade, os atributos e a morte.
 * Pronta: deixa como está (`particle_keep(p)`).
 */
export const updatePoint = wgslPoint({
    name: 'particle_update',
    required: {
        name: 'particle_update_fn',
        params: ['ParticleView', POINT_PARAMS],
        returns: 'ParticleChange',
        names: ['p', 'data'],
    },
    paramsAlias: 'UpdateFnParams',
    ready: updateFnReady,
    hosts: () => [emitUpdate],
});

// ── O campo de densidade amostrado pelas partículas (spec 047, fase I) ────────────────────────────────────────────

/** O maior número quântico principal das funções do hidrogênio (`HYDROGEN_MAX_N`, a referência em CPU). */
const HYDROGEN_LIMIT = sharedConstant('HYDROGEN_MAX_N', HYDROGEN_MAX_N, 'u32');

/** As funções de onda do átomo de hidrogênio (`hydrogen_psi`; spec 047, T101). */
export const hydrogenOrbital = wgslModule({
    name: 'hydrogen_orbital',
    source: hydrogenOrbitalSource,
    requires: [HYDROGEN_LIMIT.module],
});

/** Os tipos do ponto `density_field`: a densidade e a cor da fase de uma amplitude. */
export const densityFieldPointTypes = wgslModule({
    name: 'density_field_point_types',
    source: densityFieldPointTypesSource,
    requires: [constants],
});

/** Função pronta do ponto `density_field`: a densidade uniforme. */
export const densityFieldFnReady = wgslModule({
    name: 'density_field_fn_ready',
    source: densityFieldFnReadySource,
});

const walks = new Map<string, WgslModule>();

/**
 * O caminhante de Metropolis das partículas de um sistema (spec 047, T102), sobre a faixa dele, com a função
 * `density_field` (ponto) e os atributos do layout do sistema (a cor).
 */
export function densityWalkFor(layout: ParticleAttributeLayout): WgslModule {
    let m = walks.get(layout.hash);
    if (m === undefined) {
        m = wgslModule({
            name: `density_walk_${layout.hash}`,
            source: densityWalkSource,
            requires: [
                WORKGROUP_SIZE.module,
                stepClock,
                positionBlock,
                random,
                R.step,
                R.particles,
                effectLife,
                layout.io,
                densityFieldPointTypes,
                densityFieldFnReady,
            ],
            structs: [
                EffectStepSchema,
                EffectParticleSchema,
                particleLifeSchema(EffectParticleSchema),
            ],
        });
        walks.set(layout.hash, m);
    }
    return m;
}

/** O caminhante sem atributos do autor (o hospedeiro em que a função `density_field` é conferida). */
export const densityWalk = densityWalkFor(particleAttributes());

/**
 * Ponto `density_field` (spec 047, T100): `fn density_field_fn(x: vec3f, time: f32, data: DensityFieldFnParams) ->
 * vec2f` — a amplitude ψ (real, imaginária) do campo no ponto `x` (a partir do centro da amostragem) e no tempo
 * `time`. Uma função por sistema, anexada à entidade dele. Pronta: a densidade uniforme.
 */
export const densityFieldPoint = wgslPoint({
    name: 'density_field',
    required: {
        name: 'density_field_fn',
        params: ['vec3f', 'f32', POINT_PARAMS],
        returns: 'vec2f',
        names: ['x', 'time', 'data'],
    },
    paramsAlias: 'DensityFieldFnParams',
    ready: densityFieldFnReady,
    hosts: () => [densityWalk],
});

/** Colisão das partículas vivas com os colliders, depois do passo (spec 010; só com colliders na cena). */
export const emitCollide = wgslModule({
    name: 'emit_collide',
    source: emitCollideSource,
    requires: [
        contactResponseMaterial,
        WORKGROUP_SIZE.module,
        stepClock,
        positionBlock,
        R.step,
        R.particles,
        R.rings,
        effectLife,
        PARTICLE_RING_COLLIDES.module,
        PARTICLE_RING_EVENTS.module,
        PARTICLE_HIT_DIE.module,
        PARTICLE_HIT_STICK.module,
        R.events,
        stickWriter,
    ],
    structs: [EffectStepSchema, EffectParticleSchema, ParticleRingSchema, ParticleEventSchema],
});

/**
 * Ponto `emit` (spec 009): `fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle` — a
 * partícula de índice global `i` (posição, velocidade, vida, cor). Pronta: a forma do emissor (ponto, esfera, cone).
 * Disponíveis para a função: `emit_rand(i, seed, canal)` e `noise`.
 */
export const emitPoint = wgslPoint({
    name: 'emit',
    required: {
        name: 'emit_fn',
        params: ['u32', 'f32', 'u32', POINT_PARAMS],
        returns: 'EmittedParticle',
        names: ['i', 'time', 'seed', 'data'],
    },
    paramsAlias: 'EmitFnParams',
    ready: emitFnReady,
    hosts: () => [emitSpawn],
});
