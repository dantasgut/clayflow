import { frameReferenceResource } from '../scene/resources';
import { positionBlock } from '../gpu/shaders/math';
import type { BindablePoint } from '../../scene/shaders/bindPoints';
import { wgslModule } from '../../scene/shaders/WgslModule';
import {
    wgslResource,
    type WgslResource,
    type WgslResourceType,
} from '../../scene/shaders/WgslResource';
import { NONE, WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { SetCountSchema } from '../../scene/graph/SetCountSchema';
import { HashGridParamsSchema } from '../gpu/compute/schemas';
import { ParticleRegion } from '../physics/ParticleRegion';
import { ParticleWallsSchema } from '../physics/schemas/particleWalls';
import { FieldBath } from './FieldBath';
import { poolLive, spatialHash } from '../gpu/compute/shaders';
import fieldCommonSource from '../gpu/wgsl/fields/field_common.wgsl?raw';
import fieldBricksAtomicSource from '../gpu/wgsl/fields/field_bricks_atomic.wgsl?raw';
import fieldLookupSource from '../gpu/wgsl/fields/field_lookup.wgsl?raw';
import fieldAtlasSource from '../gpu/wgsl/fields/field_atlas.wgsl?raw';
import fieldGatherSource from '../gpu/wgsl/fields/field_gather.wgsl?raw';
import fieldBathSource from '../gpu/wgsl/fields/field_bath.wgsl?raw';
import fieldBathFillSource from '../gpu/wgsl/fields/field_bath_fill.wgsl?raw';
import fieldBathMarkSource from '../gpu/wgsl/fields/field_bath_mark.wgsl?raw';
import fieldFunctionMarkSource from '../gpu/wgsl/fields/field_function_mark.wgsl?raw';
import fieldFunctionFillSource from '../gpu/wgsl/fields/field_function_fill.wgsl?raw';
import fieldSortSource from '../gpu/wgsl/fields/field_sort.wgsl?raw';
import fieldKernelsSource from '../gpu/wgsl/fields/field_kernels.wgsl?raw';
import fieldLiquidsSource from '../gpu/wgsl/fields/field_liquids.wgsl?raw';
import fieldMarkSource from '../gpu/wgsl/fields/field_mark.wgsl?raw';
import fieldLinksSource from '../gpu/wgsl/fields/field_links.wgsl?raw';
import fieldRayOccupiedSource from '../gpu/wgsl/fields/field_ray_occupied.wgsl?raw';
import fieldDensitySource from '../gpu/wgsl/fields/field_density.wgsl?raw';
import fieldRedistanceSource from '../gpu/wgsl/fields/field_redistance.wgsl?raw';
import fieldApronSource from '../gpu/wgsl/fields/field_apron.wgsl?raw';
import fieldsSource from '../gpu/wgsl/fields/fields.wgsl?raw';
import fieldRayHitSource from '../gpu/wgsl/fields/field_ray_hit.wgsl?raw';
import fieldRayTransmittanceSource from '../gpu/wgsl/fields/field_ray_transmittance.wgsl?raw';
import fieldSurfaceSource from '../gpu/wgsl/fields/field_surface.wgsl?raw';
import fieldBodyClosuresSource from '../gpu/wgsl/fields/field_body_closures.wgsl?raw';
import fieldRaySurfaceSource from '../gpu/wgsl/fields/field_ray_surface.wgsl?raw';
import fieldFilmSource from '../gpu/wgsl/fields/field_film.wgsl?raw';
import fieldFilmUpdateSource from '../gpu/wgsl/fields/field_film_update.wgsl?raw';
import fieldFilmDepositSource from '../gpu/wgsl/fields/field_film_deposit.wgsl?raw';
import fieldFilmStepSource from '../gpu/wgsl/fields/field_film_step.wgsl?raw';
import fieldFilmSolidSource from '../gpu/wgsl/fields/field_film_solid.wgsl?raw';
import fieldFilmDripSource from '../gpu/wgsl/fields/field_film_drip.wgsl?raw';
import { PARTICLE_ALIVE, PARTICLE_RETIRED } from '../particles/shaders';
import fieldReviveSource from '../gpu/wgsl/fields/field_revive.wgsl?raw';
import fieldDropsSource from '../gpu/wgsl/fields/field_drops.wgsl?raw';
import fieldFilmAbsorbSource from '../gpu/wgsl/fields/field_film_absorb.wgsl?raw';
import fieldAbsorbPrepareSource from '../gpu/wgsl/fields/field_absorb_prepare.wgsl?raw';
import fieldFilmPreviousSource from '../gpu/wgsl/fields/field_film_previous.wgsl?raw';
import fieldLightTransmissionSource from '../gpu/wgsl/fields/field_light_transmission.wgsl?raw';
import fieldLightMapSource from '../gpu/wgsl/fields/field_light_map.wgsl?raw';
import fieldLightFrameSource from '../gpu/wgsl/fields/field_light_frame.wgsl?raw';
import fieldMeshSource from '../gpu/wgsl/fields/field_mesh.wgsl?raw';
import { rayVolumeMaterial, rayVolumeScatterTypes, rayVolumeTypes } from '../raytrace/points';
import { rayWave } from '../raytrace/wave/shaders';
import { lightIncoming } from '../scene/points/lightContributions';
import { lightsResource, timeResource } from '../scene/resources';
import { closure } from '../material/pbr/shaders';
import {
    FIELD_FILM_DRIPS,
    FIELD_FILM_LIQUIDS,
    FIELD_FILM_SURFACES,
    FIELD_FILM_WORDS,
    FieldFunctionSchema,
    FieldGatherSchema,
    FluidFieldSchema,
} from './schemas';
import { densityFieldFnReady, densityFieldPointTypes } from '../particles/shaders';
import {
    bsdf,
    colliderSurface,
    constants,
    fluidBounds,
    hashAddress,
    linalg,
    random,
} from '../gpu/shaders/math';
import { brickCommon, brickInsert, brickTable } from '../gpu/shaders/bricks';
import { slot } from '../../scene/flows/slots';

// Módulos do campo dos fluidos (spec 033, R11): a construção por quadro (junção das partículas, núcleos anisotrópicos,
// marcação dos blocos, vizinhança, densidade, redistanciamento, borda) e a consulta (φ, normal, marcha). Os buffers que
// quem consulta lê são do Resource `FluidField` (resolvers `FluidField.*`); os de trabalho, do `FluidFieldFlow`.

const u32s: WgslResourceType = { wgsl: 'u32', array: true };
const f32s: WgslResourceType = { wgsl: 'f32', array: true };
const vec4fs: WgslResourceType = { wgsl: 'vec4f', array: true };

const consumer = (
    name: string,
    id: string,
    access: 'read' | 'read_write',
    type: WgslResourceType,
): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'frame',
        provider: { consumer: `FluidField.${id}` },
    });

const priv = (name: string, access: 'read' | 'read_write', type: WgslResourceType): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: 'private',
    });

/** Recursos do campo. */
export const fieldResources = Object.freeze({
    params: wgslResource({
        name: 'fluid_field',
        binding: { uniform: true },
        type: { schema: FluidFieldSchema },
        frequency: 'frame',
        provider: { consumer: 'FluidField.params' },
    }),
    /** O que as consultas leem (limites, tabela, blocos, voxels): uma ligação só. */
    data: consumer('field_data', 'data', 'read', u32s),
    /** O mesmo buffer na limpeza e na marcação (atômicos). */
    dataAtomic: consumer('field_data_atomic', 'data', 'read_write', {
        wgsl: 'atomic<u32>',
        array: true,
    }),
    /** O mesmo buffer na escrita dos voxels com a borda. */
    dataVoxels: consumer('field_data_voxels', 'data', 'read_write', f32s),
    /** Os carimbos das páginas do atlas (a série por páginas) e o relógio dela, na construção. */
    atlasStamps: priv('field_atlas_stamps', 'read_write', u32s),
    atlasClock: wgslResource({
        name: 'field_atlas_clock',
        binding: { uniform: true },
        type: { wgsl: 'vec4u' },
        frequency: 'stage',
        provider: 'private',
    }),
    /**
     * O mapa da luz pela água (spec 039 refeita): o que `light_transmission` lê, e a escrita dele — o reservatório da
     * vista de meio em intervalos do atlas das vistas da luz da cena (spec 042, R17).
     */
    lightMap: wgslResource({
        name: 'field_light_map',
        binding: { storage: 'read' },
        type: f32s,
        frequency: 'frame',
        provider: { consumer: 'LightViewAtlas.intervals' },
    }),
    lightMapOut: wgslResource({
        name: 'field_light_map_out',
        binding: { storage: 'read_write' },
        type: f32s,
        frequency: 'frame',
        provider: { consumer: 'LightViewAtlas.intervals' },
    }),
    /** A malha da superfície (spec 039 refeita): a escrita, os argumentos e a leitura de quem a desenha. */
    meshOut: consumer('field_mesh', 'mesh', 'read_write', u32s),
    meshArgs: consumer('field_mesh_args', 'meshArgs', 'read_write', {
        wgsl: 'atomic<u32>',
        array: true,
    }),
    mesh: consumer('field_mesh_vertices', 'mesh', 'read', u32s),
    counts: consumer('field_counts', 'counts', 'read', { schema: SetCountSchema, array: true }),
    countsWrite: consumer('field_counts', 'counts', 'read_write', {
        wgsl: 'atomic<u32>',
        array: true,
    }),
    gather: wgslResource({
        name: 'field_gather',
        binding: { uniform: true },
        type: { schema: FieldGatherSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    /** A superfície de nível de um campo de densidade (spec 047, T104): a caixa, o corpo e o nível, por função. */
    fn: wgslResource({
        name: 'field_function',
        binding: { uniform: true },
        type: { schema: FieldFunctionSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    particles: priv('field_particles', 'read', vec4fs),
    /** O pool de um corpo de água para o pingo da película (T066d): a partícula retirada volta a ele. */
    particlesWrite: priv('field_particles_rw', 'read_write', vec4fs),
    live: priv('field_live', 'read', u32s),
    /** A vida das partículas do pool do corpo (`ParticleLife`, 4 palavras por partícula; spec 047, T011). */
    life: priv('field_life', 'read', u32s),
    /** A mesma, escrita na devolução: a gota passada à película fica retirada, o pingo volta à vida. */
    lifeWrite: priv('field_life_rw', 'read_write', u32s),
    /**
     * As retiradas e os pingos do quadro (T066d, `field_film_drip.wgsl`): a junção lista as partículas retiradas, a
     * película pede os pingos e cada corpo devolve os seus ao pool.
     */
    drips: priv('field_drips', 'read_write', { wgsl: 'atomic<u32>', array: true }),
    dripsRead: priv('field_drips_read', 'read', u32s),
    /** A pressão da película em cada célula do quadro anterior (T066d: o espalhamento no plano). */
    filmPressure: priv('field_film_pressure', 'read_write', f32s),
    items: priv('field_items', 'read', vec4fs),
    itemsWrite: priv('field_items', 'read_write', vec4fs),
    /** As partículas na ordem das células da grade (cópia depois dela). */
    sorted: priv('field_sorted', 'read', vec4fs),
    sortedWrite: priv('field_sorted', 'read_write', vec4fs),
    /** O sólido mais próximo de cada partícula (normal, distância; normal zero sem), na junção e na ordem da grade. */
    contacts: priv('field_contacts', 'read', vec4fs),
    contactsWrite: priv('field_contacts', 'read_write', vec4fs),
    sortedContacts: priv('field_sorted_contacts', 'read', vec4fs),
    sortedContactsWrite: priv('field_sorted_contacts', 'read_write', vec4fs),
    /** A velocidade de cada partícula na junção (T066d: a lâmina passada à película espalha pelo impacto). */
    velocities: priv('field_velocities', 'read', vec4fs),
    velocitiesWrite: priv('field_velocities', 'read_write', vec4fs),
    kernel: priv('field_kernel', 'read', vec4fs),
    kernelWrite: priv('field_kernel', 'read_write', vec4fs),
    links: priv('field_links', 'read', u32s),
    linksWrite: priv('field_links', 'read_write', u32s),
    density: priv('field_density', 'read', u32s),
    densityWrite: priv('field_density', 'read_write', { wgsl: 'atomic<u32>', array: true }),
    phi0: priv('field_phi0', 'read_write', f32s),
    /** Interface (a distância fixa) ou o sinal dos outros voxels (±1e30), para as iterações da eikonal. */
    flags: priv('field_flags', 'read_write', f32s),
    src: priv('field_src', 'read', f32s),
    dst: priv('field_dst', 'read_write', f32s),
    grid: wgslResource({
        name: 'grid',
        binding: { uniform: true },
        type: { schema: HashGridParamsSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    /**
     * O estado do campo entre quadros (T060f; constituição VII), canal temporal da spec 037: na fatia do quadro, o nível
     * da superfície (f32) e o volume somado (ponto fixo); a do anterior, lida na limpeza.
     */
    state: wgslResource({
        name: 'field_state',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<u32>', array: true },
        frequency: 'stage',
        provider: { slot: 'fieldState', lag: 0 },
    }),
    statePrevious: wgslResource({
        name: 'field_state_previous',
        binding: { storage: 'read' },
        type: u32s,
        frequency: 'stage',
        provider: { slot: 'fieldState', lag: 1 },
    }),
    /**
     * A película de água nos sólidos entre quadros (T060f; constituição VII), canal temporal: o passo lê a tabela do
     * anterior e escreve a do quadro (a deposição também); a do quadro vai ao buffer das consultas, que quem sombreia lê.
     */
    film: wgslResource({
        name: 'field_film_cells',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<u32>', array: true },
        frequency: 'stage',
        provider: { slot: 'fieldFilm', lag: 0 },
    }),
    filmPrevious: wgslResource({
        name: 'field_film_previous',
        binding: { storage: 'read' },
        type: u32s,
        frequency: 'stage',
        provider: { slot: 'fieldFilm', lag: 1 },
    }),
    cellStart: priv('cell_start', 'read', u32s),
    cellCount: priv('cell_count', 'read', u32s),
    cellItems: priv('cell_items', 'read', u32s),
});

const R = fieldResources;

/** Constantes, chave e balde dos blocos, índices dos voxels. */
/**
 * O campo mora no referencial da âncora do domínio das partículas (spec 044, `fluid_field.anchor`): o que a cena passa
 * (do referencial do quadro, a câmera ativa em `frame_reference`) chega a ele somando o canto do quadro visto da âncora
 * — a diferença exata.
 */
export const fieldFrame = wgslModule({
    name: 'field_frame',
    requires: [positionBlock, frameReferenceResource, fieldResources.params],
    source: `fn field_frame_offset() -> vec3f {
    let r = frame_reference[0];
    return relative_point(r.block.xyz, r.origin.xyz, fluid_field.anchor.xyz, vec3f(0.0));
}`,
});

export const fieldCommon = wgslModule({
    name: 'field_common',
    source: fieldCommonSource,
    requires: [R.params, brickCommon],
});

/**
 * A tabela de blocos do campo (spec 047, T057): a comum às grades esparsas (`brickTable`), sobre o buffer das consultas
 * — a leitura por `field_data` e a inserção pela vista atômica dele, com o contador em `field_counts`.
 */
const fieldBricks = brickTable({
    suffix: '_field',
    layout: fieldCommon,
    load: wgslModule({
        name: 'field_data_read',
        source: fieldLookupSource,
        requires: [R.params, fieldCommon, R.data],
    }),
});
const fieldBricksInsert = brickInsert({
    suffix: '_field',
    layout: fieldCommon,
    atomic: wgslModule({
        name: 'field_bricks_atomic',
        source: fieldBricksAtomicSource,
        requires: [brickCommon, R.dataAtomic, R.countsWrite],
    }),
});

/** Leitura do buffer das consultas: a busca de um bloco, o bloco, os limites e o nível da superfície. */
export const fieldLookup = fieldBricks.lookup;

/** O atlas dos voxels (T060f): a leitura pontual e a trilinear na página de um bloco. */
export const fieldAtlas = wgslModule({
    name: 'field_atlas_read',
    source: fieldAtlasSource,
    requires: [fieldCommon, R.data],
});

/** As listas do quadro entre as partículas e a película: as retiradas, os pingos e as gotas passadas a ela (T066d). */
const fieldDrops = wgslModule({
    name: 'field_drops',
    source: fieldDropsSource,
    requires: [FIELD_FILM_DRIPS.module],
});

/** Junção das partículas dos corpos de água no array compacto. */
export const fieldGather = wgslModule({
    name: 'field_gather_kernel',
    source: fieldGatherSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        R.gather,
        R.particles,
        R.live,
        R.life,
        PARTICLE_RETIRED.module,
        poolLive,
        R.itemsWrite,
        R.contactsWrite,
        R.velocitiesWrite,
        R.drips,
        fieldDrops,
    ],
});

/** As partículas na ordem das células (as mortas, além das vivas da grade, ficam mortas). */
export const fieldSort = wgslModule({
    name: 'field_sort',
    source: fieldSortSource,
    requires: [
        WORKGROUP_SIZE.module,
        R.params,
        R.grid,
        R.cellStart,
        R.cellCount,
        R.cellItems,
        R.items,
        R.sortedWrite,
        R.contacts,
        R.sortedContactsWrite,
    ],
});

/** Os líquidos do campo (C20): o líquido corrente de cada passe, o de cada corpo e o da palavra da célula da película. */
const fieldLiquids = wgslModule({
    name: 'field_liquids',
    source: fieldLiquidsSource,
    requires: [R.params, FIELD_FILM_LIQUIDS.module],
});

/** Núcleos anisotrópicos das partículas. */
export const fieldKernels = wgslModule({
    name: 'field_kernels',
    source: fieldKernelsSource,
    requires: [
        WORKGROUP_SIZE.module,
        R.params,
        fieldLiquids,
        spatialHash,
        R.grid,
        R.cellStart,
        R.cellCount,
        R.sorted,
        R.kernelWrite,
        R.sortedContacts,
        R.cellItems,
        R.drips,
        fieldDrops,
        NONE.module,
    ],
});

/** Limpeza da tabela, marcação dos blocos e limites do campo (em voxels). */
export const fieldMark = wgslModule({
    name: 'field_mark',
    source: fieldMarkSource,
    requires: [
        timeResource,
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        fieldCommon,
        fieldBricks.layout,
        fieldBricksInsert,
        R.sorted,
        R.kernel,
        R.dataAtomic,
        R.countsWrite,
        R.state,
        R.statePrevious,
    ],
});

/**
 * Os blocos da superfície de nível de um campo de densidade (spec 047, T104): o hospedeiro em que a função do ponto
 * `density_field` é composta, um programa por função.
 */
export const fieldFunctionMark = wgslModule({
    name: 'field_function_mark',
    source: fieldFunctionMarkSource,
    requires: [
        timeResource,
        NONE.module,
        R.params,
        fieldCommon,
        fieldBricks.layout,
        fieldBricksInsert,
        R.dataAtomic,
        R.countsWrite,
        R.fn,
        densityFieldPointTypes,
        densityFieldFnReady,
    ],
});

/** A densidade do campo de densidade nos voxels dos blocos da superfície de nível dele (spec 047, T104). */
export const fieldFunctionFill = wgslModule({
    name: 'field_function_fill',
    source: fieldFunctionFillSource,
    requires: [
        timeResource,
        WORKGROUP_SIZE.module,
        R.params,
        fieldCommon,
        fieldLookup,
        R.counts,
        R.densityWrite,
        R.fn,
        densityFieldPointTypes,
        densityFieldFnReady,
    ],
});

/** O ponto da água de fora da região das partículas (spec 050, T076): `field_bath_level(xz) -> vec2f`; pronto = sem água. */
export const fieldBathPoint: BindablePoint = Object.freeze({
    name: 'field_bath_level',
    ready: wgslModule({
        name: 'field_bath_level_ready',
        source: '// A água de fora pronta (spec 050, T076): nenhuma — a superfície e o chão na mesma altura.\nfn field_bath_level(xz: vec2f) -> vec2f {\n    return vec2f(0.0);\n}\n',
    }),
});

/** A região com a faixa: os parâmetros do `FieldBath` e as paredes da `ParticleRegion` da cena. */
const fieldBath = wgslModule({
    name: 'field_bath_region',
    source: fieldBathSource,
    requires: [
        wgslResource({
            name: 'field_bath',
            binding: { uniform: true },
            type: { schema: FieldBath.schema },
            frequency: 'frame',
            provider: { consumer: `${FieldBath.schema.name}.params` },
        }),
        wgslResource({
            name: 'field_bath_walls',
            binding: { storage: 'read' },
            type: { schema: ParticleWallsSchema },
            frequency: 'frame',
            provider: { consumer: `${ParticleRegion.schema.name}.walls` },
        }),
    ],
    structs: [FieldBath.schema, ParticleWallsSchema],
});

/** Os blocos da faixa da água de fora e os limites do campo no plano (spec 050, T076). */
export const fieldBathMark = wgslModule({
    name: 'field_bath_mark',
    source: fieldBathMarkSource,
    requires: [
        NONE.module,
        R.params,
        fieldCommon,
        fieldBricks.layout,
        fieldBricksInsert,
        R.dataAtomic,
        R.countsWrite,
        fieldBath,
        fieldBathPoint.ready,
    ],
});

/** A densidade da água de fora nos voxels da faixa (spec 050, T076). */
export const fieldBathFill = wgslModule({
    name: 'field_bath_fill',
    source: fieldBathFillSource,
    requires: [
        WORKGROUP_SIZE.module,
        R.params,
        fieldCommon,
        fieldLookup,
        R.counts,
        R.densityWrite,
        R.state,
        fieldBath,
        fieldBathPoint.ready,
    ],
});

/** Vizinhança dos blocos. */
export const fieldLinks = wgslModule({
    name: 'field_links_kernel',
    source: fieldLinksSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        fieldCommon,
        fieldLookup,
        R.counts,
        R.linksWrite,
    ],
});

/** Densidade nos voxels, por espalhamento dos núcleos (ponto fixo). */
export const fieldDensity = wgslModule({
    name: 'field_density_kernel',
    source: fieldDensitySource,
    requires: [
        linalg,
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        fieldCommon,
        fieldLookup,
        R.sorted,
        R.kernel,
        R.densityWrite,
    ],
});

/** Filtro da densidade, φ inicial, interface e as iterações da eikonal. */
export const fieldRedistance = wgslModule({
    name: 'field_redistance',
    source: fieldRedistanceSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        fieldCommon,
        fieldLookup,
        R.counts,
        R.links,
        R.density,
        R.phi0,
        R.flags,
        R.src,
        R.dst,
    ],
});

/** Voxels finais com a borda. */
export const fieldApron = wgslModule({
    name: 'field_apron',
    source: fieldApronSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        fieldCommon,
        R.counts,
        R.links,
        R.src,
        R.dataVoxels,
        R.atlasStamps,
        R.atlasClock,
        R.state,
    ],
});

/** A película de água nos sólidos (spec 034): a tabela, as chaves, as células e a tabela das superfícies. */
const fieldFilm = wgslModule({
    name: 'field_film',
    source: fieldFilmSource,
    requires: [
        R.params,
        fieldCommon,
        hashAddress,
        random,
        FIELD_FILM_WORDS.module,
        FIELD_FILM_SURFACES.module,
        fieldLiquids,
    ],
});

/** A tabela da película escrita com atômicos: a busca e a inserção de uma célula. */
const fieldFilmUpdate = wgslModule({
    name: 'field_film_update',
    source: fieldFilmUpdateSource,
    requires: [NONE.module, R.params, fieldCommon, fieldFilm, R.film],
});

/** Os sólidos da película: a distância, a normal e a superfície física do mais próximo (colliders e paredes). */
const fieldFilmSolid = wgslModule({
    name: 'field_film_solid',
    source: fieldFilmSolidSource,
    requires: [R.params, fieldCommon, fieldFilm, colliderSurface],
});

/** Deposição da película por partícula encostada num sólido: o disco do contato dela. */
export const fieldFilmDeposit = wgslModule({
    name: 'field_film_deposit',
    source: fieldFilmDepositSource,
    requires: [
        WORKGROUP_SIZE.module,
        R.params,
        fieldCommon,
        fieldFilm,
        fieldFilmUpdate,
        R.sorted,
        R.sortedContacts,
        R.kernel,
    ],
});

/** O pingo: a água pendente com o volume de uma partícula volta a ser uma (das retiradas do corpo). */
export const fieldFilmDrip = wgslModule({
    name: 'field_film_drip',
    source: fieldFilmDripSource,
    requires: [
        WORKGROUP_SIZE.module,
        R.params,
        fieldCommon,
        fieldFilm,
        fieldFilmUpdate,
        fieldFilmSolid,
        R.drips,
        fieldDrops,
    ],
});

/** A gota que desliza passada à película: o volume dela na poça em que se abre (T066d). */
export const fieldFilmAbsorb = wgslModule({
    name: 'field_film_absorb',
    source: fieldFilmAbsorbSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        constants,
        R.params,
        fieldCommon,
        fieldFilm,
        fieldFilmUpdate,
        fieldFilmSolid,
        R.dripsRead,
        fieldDrops,
    ],
});

/** A busca de uma célula na fatia do quadro anterior da película (só leitura). */
const fieldFilmPrevious = wgslModule({
    name: 'field_film_previous_read',
    source: fieldFilmPreviousSource,
    requires: [NONE.module, R.params, fieldCommon, fieldFilm, R.filmPrevious],
});

/** O contato das gotas passadas à película, do array compacto (T066d). */
export const fieldAbsorbPrepare = wgslModule({
    name: 'field_absorb_prepare',
    source: fieldAbsorbPrepareSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        constants,
        R.items,
        R.contacts,
        R.velocities,
        R.drips,
        fieldDrops,
        R.params,
        fieldLiquids,
        fieldFilm,
        fieldFilmPrevious,
    ],
});

/** O pingo e a gota passada à película no pool do corpo de água deles (um pipeline por pool, como a junção). */
export const fieldRevive = wgslModule({
    name: 'field_revive',
    source: fieldReviveSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        fieldCommon,
        fieldFilm,
        fieldFilmUpdate,
        R.gather,
        R.particlesWrite,
        R.lifeWrite,
        PARTICLE_ALIVE.module,
        PARTICLE_RETIRED.module,
        R.dripsRead,
        fieldDrops,
        fluidBounds,
    ],
});

/**
 * Um passo da película por célula: a superfície física dela, a absorção, a evaporação e o escoamento sobre a superfície
 * dos sólidos (o conjunto de colliders).
 */
export const fieldFilmStep = wgslModule({
    name: 'field_film_step',
    source: fieldFilmStepSource,
    requires: [
        timeResource,
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        fieldCommon,
        fieldFilm,
        fieldFilmUpdate,
        R.filmPrevious,
        R.filmPressure,
        fieldFilmSolid,
        fieldFilmPrevious,
        random,
    ],
});

/** Consulta ao campo: φ, normal, a marcha de um raio e a película nos sólidos. */
export const fields = wgslModule({
    name: 'fields',
    source: fieldsSource,
    requires: [
        NONE.module,
        R.params,
        fieldCommon,
        fieldLookup,
        fieldAtlas,
        fieldFilm,
        random,
        constants,
    ],
});

/** Contribuição do campo ao ponto `scene_wetness`: a película livre e a saturação dos poros no ponto do sólido. */
export const fieldWetness = wgslModule({
    name: 'field_wetness',
    source: 'fn scene_wetness(p: vec3f, n: vec3f, footprint: f32) -> vec2f {\n    return field_film_at(p + field_frame_offset(), n, footprint);\n}',
    requires: [fieldFrame, fields],
});

/**
 * Contribuição do campo ao ponto `scene_wetness_slope`: a inclinação da película e a curvatura da água no ponto do
 * sólido (T066d).
 */
export const fieldWetnessSlope = wgslModule({
    name: 'field_wetness_slope',
    source: 'fn scene_wetness_slope(p: vec3f, n: vec3f, footprint: f32) -> vec4f {\n    return field_film_slope(p + field_frame_offset(), n, footprint);\n}',
    requires: [fieldFrame, fields],
});

/** Contribuição do campo ao ponto `scene_wetness_moving`: a película corre no ponto do sólido (o filete, T066d). */
export const fieldWetnessMoving = wgslModule({
    name: 'field_wetness_moving',
    source: 'fn scene_wetness_moving(p: vec3f, n: vec3f, footprint: f32) -> bool {\n    return field_film_moving(p + field_frame_offset(), n, footprint);\n}',
    requires: [fieldFrame, fields],
});

/** Contribuição do campo ao ponto `ray_volume_hit`: o cruzamento com a superfície da água. */
export const fieldRayHit = wgslModule({
    name: 'field_ray_hit',
    source: fieldRayHitSource,
    requires: [fieldFrame, rayVolumeTypes, fields],
});

/** O material da água num acerto do campo: a função `material` do corpo (o grafo). */
const fieldSurface = wgslModule({
    name: 'field_surface',
    source: fieldSurfaceSource,
    requires: [rayVolumeTypes, fields, closure, R.data],
});

/**
 * O material de cada corpo na onda dos acertos (spec 039): o acerto sintético no centro da caixa do campo por corpo e,
 * depois do material avaliado por classe, o meio dele (a absorção, o índice, o Abbe) no buffer das consultas.
 */
export const fieldBodyClosures = wgslModule({
    name: 'field_body_material',
    source: fieldBodyClosuresSource,
    requires: [
        timeResource,
        WORKGROUP_SIZE.module,
        fields,
        closure,
        rayVolumeMaterial,
        rayWave,
        R.dataVoxels,
    ],
});

/** Contribuição do campo ao ponto `ray_volume_surface`: o material da água no acerto. */
export const fieldRaySurface = wgslModule({
    name: 'field_ray_surface',
    source: fieldRaySurfaceSource,
    requires: [rayVolumeTypes, fieldSurface],
});

/** Contribuição do campo ao ponto `ray_volume_transmittance`: a absorção pelos trechos dentro da água. */
export const fieldRayTransmittance = wgslModule({
    name: 'field_ray_transmittance',
    source: fieldRayTransmittanceSource,
    requires: [fieldFrame, fields, rayVolumeTypes, rayVolumeMaterial, fieldSurface],
});

/** Contribuição do campo ao ponto `ray_volume_begin`: o orçamento de passos da marcha renovado a cada raio. */
export const fieldRayBegin = wgslModule({
    name: 'field_ray_begin',
    source: 'fn ray_volume_begin() {\n    field_steps_left = FIELD_STEP_BUDGET;\n}',
    requires: [fields],
});

/** Contribuição do campo ao ponto `ray_volume_bounds`: a caixa dele (spec 034, T067c: um alvo dos fótons). */
export const fieldRayBounds = wgslModule({
    name: 'field_ray_bounds',
    source: 'fn ray_volume_bounds() -> array<vec3f, 2> {\n    let b = field_box();\n    let off = field_frame_offset();\n    return array<vec3f, 2>(b[0] - off, b[1] - off);\n}',
    requires: [fieldFrame, fields],
});

/**
 * Contribuição do campo ao ponto `ray_volume_occupied`: o raio passa por algum bloco do campo (spec 034, T067c: a
 * emissão dos fótons só onde há água).
 */
export const fieldRayOccupied = wgslModule({
    name: 'field_ray_occupied',
    source: fieldRayOccupiedSource,
    requires: [fieldFrame, fields],
});

/**
 * A malha da superfície da água (spec 039 refeita, D3): tetraedros marchantes por bloco ocupado, os triângulos com a
 * normal pelo gradiente, a contagem e os argumentos do desenho indireto.
 */
export const fieldMesh = wgslModule({
    name: 'field_mesh_extract',
    source: fieldMeshSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        R.params,
        fieldCommon,
        R.counts,
        fieldLookup,
        fieldAtlas,
        R.meshOut,
        R.meshArgs,
    ],
});

/** O referencial de cada luz direcional sobre a caixa do campo e o mapa de cada luz (spec 039 refeita). */
const fieldLightFrame = wgslModule({
    name: 'field_light_frame',
    source: fieldLightFrameSource,
    requires: [NONE.module, fields, lightsResource],
});

/**
 * O mapa da luz pela água (spec 039 refeita): por luz direcional, um texel por raio paralelo a ela sobre a caixa do
 * campo, com as duas primeiras camadas de água, o Fresnel da entrada e os corpos — uma marcha por texel por quadro.
 */
export const fieldLightMap = wgslModule({
    name: 'field_light_map_write',
    source: fieldLightMapSource,
    requires: [WORKGROUP_SIZE.module, fields, fieldLightFrame, fieldSurface, bsdf, R.lightMapOut],
});

/**
 * Contribuição do campo ao ponto `light_transmission`: a luz das fontes que atravessa a superfície da água até o ponto
 * em linha reta, com o Fresnel e Beer–Lambert, numa marcha só (spec 034, T067c; as cáusticas corrigem para o caminho
 * refratado).
 */
const fieldLightThrough = wgslModule({
    name: 'field_light_through',
    source: fieldLightTransmissionSource,
    requires: [
        fields,
        rayVolumeTypes,
        rayVolumeMaterial,
        fieldSurface,
        fieldLightFrame,
        bsdf,
        lightIncoming,
        lightsResource,
        R.lightMap,
    ],
});

/** Contribuição do campo ao ponto `light_transmission`: a luz pela água até o ponto. */
export const fieldLightTransmission = wgslModule({
    name: 'field_light_transmission',
    source: 'fn light_transmission(light: u32, p: vec3f) -> vec3f {\n    return field_light_through(light, p + field_frame_offset());\n}',
    requires: [fieldFrame, fieldLightThrough],
});

/** Contribuição do campo ao ponto `ray_volume_light`: a mesma luz pela água (só a dos volumes). */
export const fieldRayLight = wgslModule({
    name: 'field_ray_light',
    source: 'fn ray_volume_light(light: u32, p: vec3f) -> vec3f {\n    return field_light_through(light, p + field_frame_offset());\n}',
    requires: [fieldFrame, fieldLightThrough],
});

/**
 * Contribuição do campo ao ponto `ray_volume_scatter` (spec 042, T090): o que o corpo da água espalha no ponto — o meio
 * do corpo ali (`field_medium`: o espalhamento e a anisotropia do fechamento dele); fora da água, nada.
 */
export const fieldRayScatter = wgslModule({
    name: 'field_ray_scatter',
    source: `fn ray_volume_scatter(p_frame: vec3f) -> RayVolumeScatter {
    let p = p_frame + field_frame_offset();
    if (field_phi_at(p) >= 0.0) { return RayVolumeScatter(vec3f(0.0), 0.0, medium_phase_of_hg(0.0)); }
    let c = field_medium(field_body_at(p));
    let s = c.transmission_scatter;
    let e = closure_extinction(c);
    return RayVolumeScatter(s, (s.r + s.g + s.b) / max(e.r + e.g + e.b, 1e-12),
        medium_phase_of_hg(c.transmission_anisotropy));
}`,
    requires: [fieldFrame, rayVolumeScatterTypes, fields, fieldSurface],
});

/** Os canais temporais do campo (T060f; constituição VII): o nível e o volume, e a película nos sólidos. */
export const fieldChannelSlots = Object.freeze({
    fieldState: slot.channel(FluidFieldSchema, 'state'),
    fieldFilm: slot.channel(FluidFieldSchema, 'film'),
});
