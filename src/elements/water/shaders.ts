import { wgslModule } from '../../scene/shaders/WgslModule';
import { NONE, WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { wgslResource } from '../../scene/shaders/WgslResource';
import { fftResources } from '../gpu/compute/shaders';
import { constants, contactReaction, positionBlock } from '../gpu/shaders/math';
import { timeResource } from '../scene/resources';
import { Ocean } from './Ocean';
import { ShallowWater } from './ShallowWater';
import { WaterBodies } from './WaterBodies';
import { WATER_QUERY_POINTS, WaterQuery } from './WaterQuery';
import { WaterNetwork } from './WaterNetwork';
import oceanSource from '../gpu/wgsl/water/ocean.wgsl?raw';
import oceanSampleSource from '../gpu/wgsl/water/ocean_sample.wgsl?raw';
import oceanSpectrumSource from '../gpu/wgsl/water/ocean_spectrum.wgsl?raw';
import shallowWaterSource from '../gpu/wgsl/water/shallow_water.wgsl?raw';
import shallowWaterSampleSource from '../gpu/wgsl/water/shallow_water_sample.wgsl?raw';
import waterBodySource from '../gpu/wgsl/water/water_body.wgsl?raw';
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

/** A água num ponto do mundo, para os corpos: (a altura da superfície, a velocidade em x, em z, 1 se há água ali). */
const waterBodyOcean = wgslModule({
    name: 'water_body_surface_ocean',
    source: /* wgsl */ `
// O mar: a altura das ondas no ponto do plano (um passo de volta pelo deslocamento horizontal); a correnteza é nula.
fn water_body_surface(world: vec3f) -> vec4f {
    let first = ocean_sample(world.xz, 0.0);
    let s = ocean_sample(world.xz - first.displacement.xz, 0.0);
    return vec4f(ocean.level + s.displacement.y, 0.0, 0.0, 1.0);
}
`,
    requires: [oceanSample],
});

const waterBodyShallow = wgslModule({
    name: 'water_body_surface_shallow',
    source: /* wgsl */ `
// As águas rasas: a superfície e a velocidade da célula; fora do domínio ou no seco, não há água.
fn water_body_surface(world: vec3f) -> vec4f {
    let g = (world.xz - shallow_water.origin) / shallow_water.cell;
    let size = vec2f(f32(shallow_water.width - 1u), f32(shallow_water.height - 1u));
    if (any(g < vec2f(0.0)) || any(g > size)) { return vec4f(0.0); }
    let s = shallow_water_at(world.xz);
    return vec4f(s.x, s.z, s.w, select(0.0, 1.0, s.y > shallow_water.dry));
}
`,
    requires: [shallowWaterSample],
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
    let water = water_body_surface(world);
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
    ocean: waterQueryKernelOf('water_query_ocean', waterBodyOcean),
    shallow: waterQueryKernelOf('water_query_shallow', waterBodyShallow),
});
