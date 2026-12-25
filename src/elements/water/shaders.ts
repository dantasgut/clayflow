import { wgslModule } from '../../scene/shaders/WgslModule';
import { WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { wgslResource } from '../../scene/shaders/WgslResource';
import { fftResources } from '../gpu/compute/shaders';
import { constants } from '../gpu/shaders/math';
import { timeResource } from '../scene/resources';
import { Ocean } from './Ocean';
import { WaterNetwork } from './WaterNetwork';
import oceanSource from '../gpu/wgsl/water/ocean.wgsl?raw';
import oceanSampleSource from '../gpu/wgsl/water/ocean_sample.wgsl?raw';
import oceanSpectrumSource from '../gpu/wgsl/water/ocean_spectrum.wgsl?raw';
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
