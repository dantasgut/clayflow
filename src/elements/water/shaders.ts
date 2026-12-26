import { wgslModule } from '../../scene/shaders/WgslModule';
import { NONE, WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { wgslResource } from '../../scene/shaders/WgslResource';
import { fftResources } from '../gpu/compute/shaders';
import { constants, contactReaction, positionBlock } from '../gpu/shaders/math';
import { timeResource } from '../scene/resources';
import { particleLifeSchema } from '../particles/ParticleLife';
import { PARTICLE_ALIVE, PARTICLE_RETIRED } from '../particles/shaders';
import { PBFSchema } from '../physics/bodies/schemas/PBFSchema';
import { ParticleRegion } from '../physics/ParticleRegion';
import { ParticleWallsSchema } from '../physics/schemas/particleWalls';
import { rayReferences } from '../raytrace/shaders';
import { Ocean } from './Ocean';
import { ShallowWater } from './ShallowWater';
import { WaterBodies } from './WaterBodies';
import { WaterCoupling } from './WaterCoupling';
import { WATER_QUERY_POINTS, WaterQuery } from './WaterQuery';
import { WaterNetwork } from './WaterNetwork';
import oceanSource from '../gpu/wgsl/water/ocean.wgsl?raw';
import oceanSampleSource from '../gpu/wgsl/water/ocean_sample.wgsl?raw';
import oceanSpectrumSource from '../gpu/wgsl/water/ocean_spectrum.wgsl?raw';
import shallowWaterSource from '../gpu/wgsl/water/shallow_water.wgsl?raw';
import shallowWaterSampleSource from '../gpu/wgsl/water/shallow_water_sample.wgsl?raw';
import waterBodySource from '../gpu/wgsl/water/water_body.wgsl?raw';
import couplingSource from '../gpu/wgsl/water/water_coupling.wgsl?raw';
import couplingClearSource from '../gpu/wgsl/water/water_coupling_clear.wgsl?raw';
import couplingCountSource from '../gpu/wgsl/water/water_coupling_count.wgsl?raw';
import couplingExchangeSource from '../gpu/wgsl/water/water_coupling_exchange.wgsl?raw';
import couplingParticlesSource from '../gpu/wgsl/water/water_coupling_particles.wgsl?raw';
import couplingPlaceSource from '../gpu/wgsl/water/water_coupling_place.wgsl?raw';
import couplingRegionSource from '../gpu/wgsl/water/water_coupling_region.wgsl?raw';
import couplingRequestSource from '../gpu/wgsl/water/water_coupling_request.wgsl?raw';
import couplingRetireSource from '../gpu/wgsl/water/water_coupling_retire.wgsl?raw';
import waterNetworkSampleSource from '../gpu/wgsl/water/water_network_sample.wgsl?raw';

// Os módulos WGSL das águas (spec 050).

/** Os parâmetros do mar (`Ocean.params`), para quem calcula e para quem lê as ondas. */
export const oceanParamsResource = wgslResource({
    name: 'ocean',
    binding: { uniform: true },
    type: { schema: Ocean.schema },
    frequency: 'frame',
    provider: { consumer: `${Ocean.schema.name}.params` },
});

/** As ondas do mar (`Ocean.waves`), leitura: o que o `OceanFlow` calculou neste quadro. */
export const oceanWavesResource = wgslResource({
    name: 'ocean_waves',
    binding: { storage: 'read' },
    type: { wgsl: 'vec4f', array: true },
    frequency: 'frame',
    provider: { consumer: `${Ocean.schema.name}.waves` },
});

/** Recursos privados do `OceanFlow`: as amplitudes iniciais e as ondas em escrita. */
export const oceanResources = Object.freeze({
    initial: wgslResource({
        name: 'ocean_initial',
        binding: { storage: 'read_write' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    waves: wgslResource({
        name: 'ocean_waves',
        binding: { storage: 'read_write' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
});

/** O espectro de vento e a relação de dispersão. */
export const oceanSpectrum = wgslModule({
    name: 'ocean_spectrum',
    source: oceanSpectrumSource,
    requires: [constants, oceanParamsResource],
    structs: [Ocean.schema],
});

/**
 * Os programas do mar: o espectro grava as amplitudes iniciais; a evolução as lê e grava os campos da transformada; a
 * montagem lê os campos e grava as ondas.
 */
export const oceanKernel = wgslModule({
    name: 'ocean_kernel',
    source: oceanSource,
    requires: [
        WORKGROUP_SIZE.module,
        oceanSpectrum,
        timeResource,
        oceanResources.initial,
        fftResources.data,
        oceanResources.waves,
    ],
});

/**
 * A leitura das ondas do mar num ponto do plano (spec 050): `ocean_sample(xz)` soma as cascatas (interpolação bilinear,
 * com repetição) e devolve o deslocamento, as inclinações e o Jacobiano; `ocean_height`, só a altura acima do nível.
 */
export const oceanSample = wgslModule({
    name: 'ocean_sample',
    source: oceanSampleSource,
    requires: [oceanSpectrum, oceanParamsResource, oceanWavesResource],
    structs: [Ocean.schema],
});

/** Os parâmetros da rede de água (`WaterNetwork.params`). */
export const waterNetworkParamsResource = wgslResource({
    name: 'water_network',
    binding: { uniform: true },
    type: { schema: WaterNetwork.schema },
    frequency: 'frame',
    provider: { consumer: `${WaterNetwork.schema.name}.params` },
});

/** O campo da rede de água (`WaterNetwork.field`), leitura. */
export const waterNetworkFieldResource = wgslResource({
    name: 'water_network_field',
    binding: { storage: 'read' },
    type: { wgsl: 'vec4f', array: true },
    frequency: 'frame',
    provider: { consumer: `${WaterNetwork.schema.name}.field` },
});

/**
 * A leitura da rede de água num ponto do plano (spec 050): o quanto a água escavou (`water_network_cut`), a água parada
 * (`water_network_standing`), o rio mais perto como curva (`water_network_river`) e o chão com o leito escavado
 * (`water_network_channel`).
 */
export const waterNetworkSample = wgslModule({
    name: 'water_network_sample',
    source: waterNetworkSampleSource,
    requires: [waterNetworkParamsResource, waterNetworkFieldResource],
    structs: [WaterNetwork.schema],
});

/** Os recursos privados do `ShallowWaterFlow`: os parâmetros, o estado de entrada e o de saída de um programa, o chão. */
export const shallowResources = Object.freeze({
    params: wgslResource({
        name: 'shallow',
        binding: { uniform: true },
        type: { schema: ShallowWater.schema },
        frequency: 'stage',
        provider: 'private',
    }),
    input: wgslResource({
        name: 'shallow_in',
        binding: { storage: 'read' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    output: wgslResource({
        name: 'shallow_out',
        binding: { storage: 'read_write' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    ground: wgslResource({
        name: 'shallow_ground',
        binding: { storage: 'read' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    /** As células seguradas pela água de partículas (a profundidade imposta mais 1, o volume acumulado). */
    held: wgslResource({
        name: 'shallow_held',
        binding: { storage: 'read_write' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    /** A espuma: a cobertura por célula (x) e a do quadro em preparo (y). */
    foam: wgslResource({
        name: 'shallow_foam',
        binding: { storage: 'read_write' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    /** A esteira dos corpos: a soma por célula (volume submerso, impulso em x e em z, volume deslocado), em ponto fixo. */
    wake: wgslResource({
        name: 'shallow_wake',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<i32>', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
});

/** Os programas das águas rasas: a semente, o transporte da velocidade, a profundidade e a superfície. */
export const shallowKernel = wgslModule({
    name: 'shallow_water_kernel',
    source: shallowWaterSource,
    requires: [
        WORKGROUP_SIZE.module,
        shallowResources.params,
        shallowResources.input,
        shallowResources.output,
        shallowResources.ground,
        shallowResources.wake,
        shallowResources.held,
        shallowResources.foam,
    ],
    structs: [ShallowWater.schema],
});

/** Os parâmetros das águas rasas da cena (`ShallowWater.params`). */
export const shallowWaterParamsResource = wgslResource({
    name: 'shallow_water',
    binding: { uniform: true },
    type: { schema: ShallowWater.schema },
    frequency: 'frame',
    provider: { consumer: `${ShallowWater.schema.name}.params` },
});

/** O estado das águas rasas (`ShallowWater.state`), leitura. */
export const shallowWaterStateResource = wgslResource({
    name: 'shallow_water_state',
    binding: { storage: 'read' },
    type: { wgsl: 'vec4f', array: true },
    frequency: 'frame',
    provider: { consumer: `${ShallowWater.schema.name}.state` },
});

/** O chão das águas rasas (`ShallowWater.ground`), leitura. */
export const shallowWaterGroundResource = wgslResource({
    name: 'shallow_water_ground',
    binding: { storage: 'read' },
    type: { wgsl: 'vec4f', array: true },
    frequency: 'frame',
    provider: { consumer: `${ShallowWater.schema.name}.ground` },
});

/** A leitura das águas rasas num ponto do plano: `shallow_water_at(xz)` (a superfície, a profundidade, a velocidade). */
export const shallowWaterSample = wgslModule({
    name: 'shallow_water_sample',
    source: shallowWaterSampleSource,
    requires: [shallowWaterParamsResource, shallowWaterStateResource, shallowWaterGroundResource],
    structs: [ShallowWater.schema],
});

/** Os parâmetros dos corpos na água (`WaterBodies.params`): o slot `bodies` do `WaterBodyFlow`. */
export const waterBodyParams = wgslResource({
    name: 'water_body',
    binding: { uniform: true },
    type: { schema: WaterBodies.schema },
    frequency: 'stage',
    provider: { slot: 'settings', descriptor: 'params' },
});

/** A água num ponto do mundo: (a altura da superfície, a velocidade em x, em z, 1 se há água ali). */
const waterSurfaceOcean = wgslModule({
    name: 'water_surface_ocean',
    source: /* wgsl */ `
// O mar: a altura das ondas no ponto do plano (um passo de volta pelo deslocamento horizontal); a correnteza é nula.
fn water_surface(world: vec3f) -> vec4f {
    let first = ocean_sample(world.xz, 0.0);
    let s = ocean_sample(world.xz - first.displacement.xz, 0.0);
    return vec4f(ocean.level + s.displacement.y, 0.0, 0.0, 1.0);
}
`,
    requires: [oceanSample],
});

/** A água para a parcela de um corpo, e o que o corpo faz a ela. */
const waterBodyOcean = wgslModule({
    name: 'water_body_wake_ocean',
    source: /* wgsl */ `
// O mar por espectro é função do tempo: não muda com o corpo, que não deixa esteira nele.
fn water_body_level(world: vec3f, edge: vec2f, out: vec2f) -> f32 {
    return water_surface(world).x;
}

fn water_body_deposit(world: vec3f, wet: f32, moved: f32, impulse: vec3f) {
}
`,
    requires: [waterSurfaceOcean],
});

const waterSurfaceShallow = wgslModule({
    name: 'water_surface_shallow',
    source: /* wgsl */ `
// As águas rasas: a superfície e a velocidade no ponto; fora do domínio ou no seco, não há água.
fn water_surface(world: vec3f) -> vec4f {
    let g = (world.xz - shallow_water.origin) / shallow_water.cell;
    let size = vec2f(f32(shallow_water.width - 1u), f32(shallow_water.height - 1u));
    if (any(g < vec2f(0.0)) || any(g > size)) { return vec4f(0.0); }
    let s = shallow_water_at(world.xz);
    return vec4f(s.x, s.z, s.w, select(0.0, 1.0, s.y > shallow_water.dry));
}
`,
    requires: [shallowWaterSample],
});

/** A esteira dos corpos nas águas rasas da cena (`ShallowWater.wake`), para o estágio dos corpos somar. */
export const shallowWaterWakeResource = wgslResource({
    name: 'shallow_water_wake',
    binding: { storage: 'read_write' },
    type: { wgsl: 'atomic<i32>', array: true },
    frequency: 'frame',
    provider: { consumer: `${ShallowWater.schema.name}.wake` },
});

/** A espuma das águas rasas (`ShallowWater.foam`), leitura. */
export const shallowWaterFoamResource = wgslResource({
    name: 'shallow_water_foam',
    binding: { storage: 'read' },
    type: { wgsl: 'vec4f', array: true },
    frequency: 'frame',
    provider: { consumer: `${ShallowWater.schema.name}.foam` },
});

/**
 * A contribuição das águas rasas ao molhado da cena (`scene_wetness`: a película em metros e a saturação): o ponto
 * debaixo da água está saturado; acima da linha dela, a saturação cai até zero numa faixa de 8 cm mais a altura a que a
 * correnteza sobe na margem (v² / 2g). Sem película própria (a água em cima é a da malha). Longe da água, nada.
 */
export const shallowWaterWetness = wgslModule({
    name: 'shallow_water_wetness',
    source: /* wgsl */ `
// O nível da água (x) e o quadrado da velocidade (y) da célula \`c\` (a espuma guarda os dois em z e w); −3·10³⁸ na
// seca e fora do domínio.
fn shallow_wetness_cell(c: vec2i) -> vec2f {
    if (c.x < 0 || c.y < 0 || c.x >= i32(shallow_water.width) || c.y >= i32(shallow_water.height)) {
        return vec2f(-3.0e38, 0.0);
    }
    return shallow_water_foam[u32(c.y) * shallow_water.width + u32(c.x)].zw;
}

fn scene_wetness(p: vec3f, n: vec3f, footprint: f32) -> vec2f {
    let g = (p.xz - shallow_water.origin) / shallow_water.cell;
    let base = vec2i(floor(g));
    // A linha da água das células molhadas em volta (a mais alta delas e a correnteza dela).
    var level = -3.0e38;
    var speed = 0.0;
    for (var k = 0; k < 4; k++) {
        let s = shallow_wetness_cell(base + vec2i(k & 1, k >> 1));
        if (s.x > level) {
            level = s.x;
            speed = s.y;
        }
    }
    if (level < -1.0e38) { return vec2f(0.0); }
    let run = speed / (2.0 * shallow_water.gravity);
    return vec2f(0.0, 1.0 - smoothstep(0.0, 0.08 + run, p.y - level));
}
`,
    requires: [shallowWaterParamsResource, shallowWaterFoamResource],
    structs: [ShallowWater.schema],
});

/** As células seguradas pela água de partículas (`ShallowWater.held`), leitura. */
export const shallowWaterHeldResource = wgslResource({
    name: 'shallow_water_held',
    binding: { storage: 'read' },
    type: { wgsl: 'vec4f', array: true },
    frequency: 'frame',
    provider: { consumer: `${ShallowWater.schema.name}.held` },
});

const waterBodyShallow = wgslModule({
    name: 'water_body_wake_shallow',
    source: /* wgsl */ `
// O nível da água para a parcela de um casco: o da primeira célula além da borda da forma (\`edge\`, na direção
// \`out\` a partir do centro dela). Debaixo do casco não há superfície livre — a coluna ali leva o volume submerso
// dele (\`water_body_deposit\`) —, e a pressão é a do nível da água em volta. Sem água ali (a margem), o do ponto.
fn water_body_level(world: vec3f, edge: vec2f, out: vec2f) -> f32 {
    // Na célula segurada pela água de partículas (spec 050, US4) são elas que empurram o casco.
    let c = vec2i(round((world.xz - shallow_water.origin) / shallow_water.cell));
    if (c.x >= 0 && c.y >= 0 && c.x < i32(shallow_water.width) && c.y < i32(shallow_water.height)) {
        if (shallow_water_held[u32(c.y) * shallow_water.width + u32(c.x)].x > 0.0) { return -3.0e38; }
    }
    let g = round((edge + out * 0.5 * shallow_water.cell - shallow_water.origin) / shallow_water.cell);
    let beside = shallow_water.origin + g * shallow_water.cell;
    let around = water_surface(vec3f(beside.x, 0.0, beside.y));
    if (around.w > 0.0) { return around.x; }
    return water_surface(world).x;
}

// A esteira nas águas rasas: o volume submerso \`wet\` (m³) da parcela, o que ela deslocou no quadro por se mover
// (\`moved\`, m³) e o impulso \`impulse\` (N·s) que deu à água entram na soma da célula dela.
fn water_body_deposit(world: vec3f, wet: f32, moved: f32, impulse: vec3f) {
    let c = vec2i(round((world.xz - shallow_water.origin) / shallow_water.cell));
    if (c.x < 0 || c.y < 0 || c.x >= i32(shallow_water.width) || c.y >= i32(shallow_water.height)) { return; }
    let i = 4u * (u32(c.y) * shallow_water.width + u32(c.x));
    atomicAdd(&shallow_water_wake[i], i32(round(wet * 65536.0)));
    atomicAdd(&shallow_water_wake[i + 1u], i32(round(clamp(impulse.x, -1.0e7, 1.0e7) * 64.0)));
    atomicAdd(&shallow_water_wake[i + 2u], i32(round(clamp(impulse.z, -1.0e7, 1.0e7) * 64.0)));
    atomicAdd(&shallow_water_wake[i + 3u], i32(round(clamp(moved, -100.0, 100.0) * 16777216.0)));
}
`,
    requires: [waterSurfaceShallow, shallowWaterWakeResource, shallowWaterHeldResource],
});

const waterBodyKernelOf = (
    name: string,
    surface: ReturnType<typeof wgslModule>,
): ReturnType<typeof wgslModule> =>
    wgslModule({
        name,
        source: waterBodySource,
        requires: [
            WORKGROUP_SIZE.module,
            NONE.module,
            positionBlock,
            contactReaction,
            timeResource,
            waterBodyParams,
            surface,
        ],
        structs: [WaterBodies.schema],
    });

/** O programa dos corpos na água, com o mar e com as águas rasas. */
export const waterBodyKernels = Object.freeze({
    ocean: waterBodyKernelOf('water_body_ocean', waterBodyOcean),
    shallow: waterBodyKernelOf('water_body_shallow', waterBodyShallow),
});

/** Os recursos privados do `WaterQueryFlow`: os pontos da consulta e os resultados. */
export const waterQueryResources = Object.freeze({
    params: wgslResource({
        name: 'water_query',
        binding: { uniform: true },
        type: { schema: WaterQuery.schema },
        frequency: 'stage',
        provider: 'private',
    }),
    results: wgslResource({
        name: 'water_query_results',
        binding: { storage: 'read_write' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
});

const waterQuerySource = /* wgsl */ `
// A consulta da água (spec 050, US7): para cada ponto, (a altura da superfície, a profundidade do ponto abaixo dela —
// negativa acima da água; −3e38 onde não há água —, a velocidade da correnteza em x, em z).
@compute @workgroup_size(${WATER_QUERY_POINTS})
fn water_query_main(@builtin(global_invocation_id) gid: vec3u) {
    let i = gid.x;
    if (i >= water_query.count) { return; }
    let points = array<vec4f, ${WATER_QUERY_POINTS}>(${Array.from({ length: WATER_QUERY_POINTS }, (_, k) => `water_query.p${k}`).join(', ')});
    let world = points[i].xyz;
    let water = water_surface(world);
    water_query_results[i] = vec4f(water.x, select(-3.0e38, water.x - world.y, water.w > 0.0), water.y, water.z);
}
`;

const waterQueryKernelOf = (
    name: string,
    surface: ReturnType<typeof wgslModule>,
): ReturnType<typeof wgslModule> =>
    wgslModule({
        name,
        source: waterQuerySource,
        requires: [waterQueryResources.params, waterQueryResources.results, surface],
        structs: [WaterQuery.schema],
    });

/** O programa da consulta da água, com o mar e com as águas rasas. */
export const waterQueryKernels = Object.freeze({
    ocean: waterQueryKernelOf('water_query_ocean', waterSurfaceOcean),
    shallow: waterQueryKernelOf('water_query_shallow', waterSurfaceShallow),
});

/** A água de fora da região das partículas para o campo da superfície (o ponto `field_bath`): as águas rasas da cena. */
export const shallowWaterBath = wgslModule({
    name: 'field_bath_level_shallow',
    source: /* wgsl */ `
// As águas rasas no ponto do plano: (a altura da superfície, a do chão); no seco, as duas a do chão.
fn field_bath_level(xz: vec2f) -> vec2f {
    let s = shallow_water_at(xz);
    return vec2f(s.x, s.x - max(s.y, 0.0));
}
`,
    requires: [shallowWaterSample],
});

// ── A água de partículas acionada (spec 050, US4) ──────────────────────────────────────────────────────────────────

const couplingOf = (
    id: string,
    name: string,
    access: 'read' | 'read_write',
    type: NonNullable<Parameters<typeof wgslResource>[0]['type']>,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'frame',
        provider: { consumer: `${WaterCoupling.schema.name}.${id}` },
    });

/** Os recursos do acoplamento: os do `WaterCoupling`, as partículas do PBF e a vida delas, as paredes da região. */
const C = Object.freeze({
    params: wgslResource({
        name: 'coupling',
        binding: { uniform: true },
        type: { schema: WaterCoupling.schema },
        frequency: 'frame',
        provider: { consumer: `${WaterCoupling.schema.name}.params` },
    }),
    region: couplingOf('region', 'coupling_region', 'read_write', {
        schema: WaterCoupling.regionSchema,
    }),
    regionRead: couplingOf('region', 'coupling_region', 'read', {
        schema: WaterCoupling.regionSchema,
    }),
    cells: couplingOf('cells', 'coupling_cells', 'read_write', {
        wgsl: 'atomic<i32>',
        array: true,
    }),
    counters: couplingOf('counters', 'coupling_counters', 'read_write', {
        wgsl: 'atomic<u32>',
        array: true,
    }),
    free: couplingOf('free', 'coupling_free', 'read_write', { wgsl: 'u32', array: true }),
    particles: wgslResource({
        name: 'coupling_particles',
        binding: { storage: 'read_write' },
        type: { schema: PBFSchema, array: true },
        frequency: 'frame',
        provider: { pool: PBFSchema.name },
    }),
    life: wgslResource({
        name: 'coupling_life',
        binding: { storage: 'read_write' },
        type: { schema: particleLifeSchema(PBFSchema), array: true },
        frequency: 'frame',
        provider: { pool: particleLifeSchema(PBFSchema).name },
    }),
    walls: wgslResource({
        name: 'coupling_walls',
        binding: { storage: 'read_write' },
        type: { schema: ParticleWallsSchema },
        frequency: 'frame',
        provider: { consumer: `${ParticleRegion.schema.name}.walls` },
    }),
    foam: wgslResource({
        name: 'coupling_foam',
        binding: { storage: 'read_write' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'frame',
        provider: { consumer: `${ShallowWater.schema.name}.foam` },
    }),
    held: wgslResource({
        name: 'coupling_held',
        binding: { storage: 'read_write' },
        type: { wgsl: 'vec4f', array: true },
        frequency: 'frame',
        provider: { consumer: `${ShallowWater.schema.name}.held` },
    }),
});

const couplingCommon = wgslModule({
    name: 'water_coupling',
    source: couplingSource,
    requires: [C.params, shallowWaterParamsResource],
    structs: [WaterCoupling.schema, ShallowWater.schema],
});
const couplingParticles = wgslModule({
    name: 'water_coupling_particles',
    source: couplingParticlesSource,
    requires: [
        positionBlock,
        PARTICLE_ALIVE.module,
        couplingCommon,
        C.params,
        C.particles,
        C.life,
        C.regionRead,
    ],
    structs: [
        WaterCoupling.schema,
        PBFSchema,
        particleLifeSchema(PBFSchema),
        WaterCoupling.regionSchema,
    ],
});
const couplingRegionOf = (region: ReturnType<typeof wgslResource>): ReturnType<typeof wgslModule> =>
    wgslModule({
        name: 'water_coupling_region',
        source: couplingRegionSource,
        requires: [couplingCommon, region],
        structs: [WaterCoupling.regionSchema],
    });
const own = [WORKGROUP_SIZE.module, couplingCommon] as const;

/** Os programas do acoplamento da água ampla com as partículas, na ordem do quadro. */
export const waterCouplingKernels = Object.freeze({
    clear: wgslModule({
        name: 'water_coupling_clear',
        source: couplingClearSource,
        requires: [...own, C.cells],
    }),
    count: wgslModule({
        name: 'water_coupling_count',
        source: couplingCountSource,
        requires: [...own, couplingParticles, C.cells, C.counters],
    }),
    request: wgslModule({
        name: 'water_coupling_request',
        source: couplingRequestSource,
        requires: [
            ...own,
            positionBlock,
            rayReferences.camera,
            shallowWaterWakeResource,
            C.counters,
            shallowWaterStateResource,
            shallowWaterGroundResource,
        ],
    }),
    place: wgslModule({
        name: 'water_coupling_place',
        source: couplingPlaceSource,
        requires: [
            couplingCommon,
            positionBlock,
            timeResource,
            C.region,
            C.counters,
            C.walls,
            shallowWaterStateResource,
            shallowWaterGroundResource,
        ],
        structs: [WaterCoupling.regionSchema, ParticleWallsSchema],
    }),
    exchange: wgslModule({
        name: 'water_coupling_exchange',
        source: couplingExchangeSource,
        requires: [
            ...own,
            positionBlock,
            timeResource,
            PARTICLE_ALIVE.module,
            couplingRegionOf(C.regionRead),
            C.cells,
            C.counters,
            C.free,
            C.particles,
            C.life,
            C.held,
            C.foam,
            shallowWaterStateResource,
            shallowWaterGroundResource,
        ],
        structs: [PBFSchema, particleLifeSchema(PBFSchema)],
    }),
    retire: wgslModule({
        name: 'water_coupling_retire',
        source: couplingRetireSource,
        requires: [
            ...own,
            PARTICLE_RETIRED.module,
            couplingParticles,
            couplingRegionOf(C.regionRead),
            C.cells,
            C.counters,
            C.free,
            shallowWaterWakeResource,
        ],
    }),
});
