import softEnergySourceFluid from '../../gpu/wgsl/kernels/soft_energy_source_fluid.wgsl?raw';
import softEnergySourcePair from '../../gpu/wgsl/kernels/soft_energy_source_pair.wgsl?raw';
import { PairParticleSchema } from '../../particles/pairs/schemas';
import softEnergyPressureSph from '../../gpu/wgsl/kernels/soft_energy_pressure_sph.wgsl?raw';
import softEnergyPressurePbf from '../../gpu/wgsl/kernels/soft_energy_pressure_pbf.wgsl?raw';
import softEnergySourceMpmFluid from '../../gpu/wgsl/kernels/soft_energy_source_mpm_fluid.wgsl?raw';
import { SPHSchema } from '../bodies/schemas/SPHSchema';
import { PBFSchema } from '../bodies/schemas/PBFSchema';
import { MPMFluidSchema } from '../bodies/schemas/MPMFluidSchema';
import { FluidMaterialRowSchema } from '../material/schemas';
import { fluidMaterialRows } from '../material/shaders';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import { timeResource } from '../../scene/resources';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { slot } from '../../../scene/flows/slots';
import type { BindablePoint } from '../../../scene/shaders/bindPoints';
import {
    bondBreak,
    constants,
    fem,
    linalg,
    mpmMaterial,
    positionBlock,
    quat,
    rigidInertia,
} from '../../gpu/shaders/math';
import bodyEnergySource from '../../gpu/wgsl/kernels/body_energy.wgsl?raw';
import softEnergySource from '../../gpu/wgsl/kernels/soft_energy.wgsl?raw';
import softEnergyPartialSource from '../../gpu/wgsl/kernels/soft_energy_partial.wgsl?raw';
import softEnergyReadySource from '../../gpu/wgsl/kernels/soft_energy_source_ready.wgsl?raw';
import softEnergyNodesSource from '../../gpu/wgsl/kernels/soft_energy_nodes.wgsl?raw';
import softEnergySourceNodes from '../../gpu/wgsl/kernels/soft_energy_source_nodes.wgsl?raw';
import softEnergySourceEdges from '../../gpu/wgsl/kernels/soft_energy_source_edges.wgsl?raw';
import softEnergySourceElements from '../../gpu/wgsl/kernels/soft_energy_source_elements.wgsl?raw';
import { FEMElementSchema } from '../bodies/schemas/FEMElementSchema';
import softEnergySourceMpm from '../../gpu/wgsl/kernels/soft_energy_source_mpm.wgsl?raw';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { XPBDSoftSchema } from '../bodies/schemas/XPBDSoftSchema';
import { FEMSchema } from '../bodies/schemas/FEMSchema';
import { MPMSoftSchema } from '../bodies/schemas/MPMSoftSchema';
import { DistanceConstraint } from '../constraints/DistanceConstraint';
import { BendingConstraintSchema } from '../constraints/BendingConstraint';
import { VolumeConstraintSchema } from '../constraints/VolumeConstraint';
import { RodSegmentSchema } from '../constraints/TorsionConstraint';
import {
    BODY_ENERGY_HISTORY,
    BodyEnergySchema,
    EnergyMeterSchema,
    SOFT_ENERGY_CHUNK,
    SoftBodyChunkSchema,
    SoftBodyEnergySchema,
    SoftBodyPartialSchema,
    SoftBodyRangeSchema,
    SoftEnergyParamsSchema,
} from './schemas';
import { mpmMaterialRows } from '../material/shaders';
import { MPMMaterialRowSchema } from '../material/schemas';

// Módulos da energia dos corpos rígidos (spec 037): os corpos do LCP (lidos), a série `BodyEnergy` (canal temporal da C2:
// a fatia do passo, a anterior e a mais antiga da janela) e os parâmetros do medidor.

/** Os slots do estágio da energia: o canal do pool `BodyEnergy`. */
export const bodyEnergySlots = Object.freeze({
    bodyEnergy: slot.poolChannel(BodyEnergySchema.name),
});

const energy = (name: string, lag: number, access: 'read' | 'read_write') =>
    wgslResource({
        name,
        binding: { storage: access },
        type: { schema: BodyEnergySchema, array: true },
        frequency: 'stage',
        provider: { slot: 'bodyEnergy', lag },
    });

/** Recursos do kernel da energia. */
export const bodyEnergyResources = Object.freeze({
    meter: wgslResource({
        name: 'energy_meter',
        binding: { uniform: true },
        type: { schema: EnergyMeterSchema },
        frequency: 'frame',
        provider: { consumer: 'EnergyMeter.params' },
    }),
    bodies: wgslResource({
        name: 'energy_bodies',
        binding: { storage: 'read' },
        type: { schema: LCPSchema, array: true },
        frequency: 'stage',
        provider: { pool: LCPSchema.name },
    }),
    current: energy('body_energy', 0, 'read_write'),
    previous: energy('body_energy_previous', 1, 'read'),
    oldest: energy('body_energy_oldest', BODY_ENERGY_HISTORY - 1, 'read'),
});

/** O kernel da energia: uma invocação por corpo do pool do LCP. */
export const bodyEnergy = wgslModule({
    name: 'body_energy_kernel',
    source: bodyEnergySource,
    requires: [
        positionBlock,
        timeResource,
        WORKGROUP_SIZE.module,
        quat,
        rigidInertia,
        bodyEnergyResources.meter,
        bodyEnergyResources.bodies,
        bodyEnergyResources.current,
        bodyEnergyResources.previous,
        bodyEnergyResources.oldest,
    ],
    structs: [LCPSchema, BodyEnergySchema],
});

// Módulos da energia dos corpos moles (spec 037): os registros das faixas e dos blocos, as somas dos blocos, a série
// `SoftBodyEnergy` (canal da C2), os parâmetros por algoritmo (uma região por despacho) e o ponto da fonte das
// partículas, com as fontes de cada algoritmo. Duas passadas: um grupo por bloco (a soma dele, pela fonte do algoritmo)
// e um grupo por corpo (a soma dos blocos e a fatia da série).

/** Os slots do estágio da energia dos corpos moles: o canal do pool `SoftBodyEnergy`. */
export const softEnergySlots = Object.freeze({
    softEnergy: slot.poolChannel(SoftBodyEnergySchema.name),
});

const softEnergy = (name: string, lag: number, access: 'read' | 'read_write') =>
    wgslResource({
        name,
        binding: { storage: access },
        type: { schema: SoftBodyEnergySchema, array: true },
        frequency: 'stage',
        provider: { slot: 'softEnergy', lag },
    });

const particles = (name: string, schema: typeof XPBDSoftSchema) =>
    wgslResource({
        name,
        binding: { storage: 'read' },
        type: { schema, array: true },
        frequency: 'stage',
        provider: { pool: schema.name },
    });

/** Recursos do kernel da energia dos corpos moles. */
export const softEnergyResources = Object.freeze({
    /** Uma região por algoritmo (offset dinâmico): o despacho toma só os registros dele. */
    params: wgslResource({
        name: 'soft_energy_params',
        binding: { uniform: true },
        type: { schema: SoftEnergyParamsSchema },
        frequency: 'draw',
        // Uma região por algoritmo do uniforme por região do Resource de trabalho (offset dinâmico, spec 039).
        provider: { slot: 'work', descriptor: 'soft_energy_params' },
    }),
    ranges: wgslResource({
        name: 'soft_ranges',
        binding: { storage: 'read' },
        type: { schema: SoftBodyRangeSchema, array: true },
        frequency: 'stage',
        provider: { pool: SoftBodyRangeSchema.name },
    }),
    chunks: wgslResource({
        name: 'soft_chunks',
        binding: { storage: 'read' },
        type: { schema: SoftBodyChunkSchema, array: true },
        frequency: 'stage',
        provider: { pool: SoftBodyChunkSchema.name },
    }),
    /** As somas dos blocos: escritas na passada 1, lidas na 2. */
    partials: wgslResource({
        name: 'soft_partials',
        binding: { storage: 'read_write' },
        type: { schema: SoftBodyPartialSchema, array: true },
        frequency: 'stage',
        provider: { pool: SoftBodyPartialSchema.name },
    }),
    partialsRead: wgslResource({
        name: 'soft_partials_read',
        binding: { storage: 'read' },
        type: { schema: SoftBodyPartialSchema, array: true },
        frequency: 'stage',
        provider: { pool: SoftBodyPartialSchema.name },
    }),
    current: softEnergy('soft_energy', 0, 'read_write'),
    previous: softEnergy('soft_energy_previous', 1, 'read'),
    oldest: softEnergy('soft_energy_oldest', BODY_ENERGY_HISTORY - 1, 'read'),
    /** As partículas do XPBD e os nós do FEM (o mesmo struct `Particle`, pools distintos: nunca no mesmo pipeline). */
    xpbdNodes: particles('soft_nodes', XPBDSoftSchema),
    femNodes: particles('soft_nodes', FEMSchema),
    edges: wgslResource({
        name: 'soft_edges',
        binding: { storage: 'read' },
        type: { schema: DistanceConstraint.schema, array: true },
        frequency: 'stage',
        provider: { pool: DistanceConstraint.schema.name },
    }),
    /**
     * As dobradiças, os volumes e os segmentos das hastes dos corpos XPBD (spec 045, T075): os slots do estágio (o slot
     * religa na realocação do pool).
     */
    bends: wgslResource({
        name: 'soft_bends',
        binding: { storage: 'read' },
        type: { schema: BendingConstraintSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'bends' },
    }),
    volumes: wgslResource({
        name: 'soft_volumes',
        binding: { storage: 'read' },
        type: { schema: VolumeConstraintSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'volumes' },
    }),
    segments: wgslResource({
        name: 'soft_segments',
        binding: { storage: 'read' },
        type: { schema: RodSegmentSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'segments' },
    }),
    /** Os tetraedros dos corpos FEM (P1). */
    elements: wgslResource({
        name: 'soft_elements',
        binding: { storage: 'read' },
        type: { schema: FEMElementSchema, array: true },
        frequency: 'stage',
        provider: { pool: FEMElementSchema.name },
    }),
    mpm: particles('soft_mpm_particles', MPMSoftSchema),
    /** As partículas dos fluidos (spec 045, T044). */
    sph: particles('soft_fluid_particles', SPHSchema),
    pbf: particles('soft_fluid_particles', PBFSchema),
    mpmFluid: particles('soft_mpm_fluid_particles', MPMFluidSchema),
    /** As partículas que interagem aos pares (spec 047, T081). */
    pair: particles('soft_pair_particles', PairParticleSchema as typeof XPBDSoftSchema),
});

const SR = softEnergyResources;

/** A fonte de um fluido de partículas com a energia de pressão do modelo do solver dele (spec 045, T044). */
function fluidSource(
    name: string,
    resource: typeof SR.sph,
    pressure: string,
    schema: StructSchema,
): WgslModule {
    return wgslModule({
        name: `soft_energy_source_${name}`,
        source: softEnergySourceFluid,
        requires: [
            softEnergyTerms,
            WORKGROUP_SIZE.module,
            SOFT_ENERGY_CHUNK.module,
            SR.params,
            resource,
            fluidMaterialRows,
            wgslModule({
                name: `soft_energy_pressure_${name}`,
                source: pressure,
                requires: [SR.params],
                structs: [FluidMaterialRowSchema, schema],
            }),
        ],
        structs: [SoftBodyRangeSchema, FluidMaterialRowSchema, schema],
    });
}

/**
 * O que uma fonte devolve da fatia de um corpo (spec 045, T083): a cinética, a potencial, a elástica (ou de pressão) e as
 * grampeadas em `sums`, e a energia que a plasticidade e a ruptura dissiparam até agora em `dissipated` (J).
 */
const softEnergyTerms = wgslModule({
    name: 'soft_energy_terms',
    source:
        'struct SoftEnergyTerms {\n    sums: vec4f,\n    dissipated: f32,\n}\n'
        // A cinética e a potencial no campo uniforme de um ponto de massa `m` (a mesma conta em toda fonte).
        + 'fn soft_energy_point(m: f32, v: vec3f, x: vec3f, g: vec3f) -> vec2f {\n'
        + '    return vec2f(0.5 * m * dot(v, v), -m * dot(g, x));\n}\n',
});

/** Fonte pronta: sem partículas, sem energia. */
export const softEnergySourceReady = wgslModule({
    name: 'soft_energy_source_ready',
    source: softEnergyReadySource,
    requires: [softEnergyTerms],
    structs: [SoftBodyRangeSchema],
});

/** Ponto da fonte das partículas: os três termos da fatia estriada de um corpo. */
export const softEnergySourcePoint: BindablePoint = {
    name: 'soft_energy_source',
    ready: softEnergySourceReady,
};

/** Passada 1: um grupo por bloco dos corpos do algoritmo, a soma dele pela fonte (o ponto `soft_energy_source`). */
export const softEnergyPartialKernel = wgslModule({
    name: 'soft_energy_partial_kernel',
    source: softEnergyPartialSource,
    requires: [
        WORKGROUP_SIZE.module,
        SR.params,
        SR.ranges,
        SR.chunks,
        SR.partials,
        softEnergyTerms,
        softEnergySourceReady,
    ],
    structs: [SoftBodyRangeSchema, SoftBodyChunkSchema, SoftBodyPartialSchema],
});

/** Passada 2: um grupo por corpo, a soma dos blocos dele e a fatia da série. */
export const softEnergySeriesKernel = wgslModule({
    name: 'soft_energy_series_kernel',
    source: softEnergySource,
    requires: [
        timeResource,
        WORKGROUP_SIZE.module,
        SR.params,
        SR.ranges,
        SR.partialsRead,
        SR.current,
        SR.previous,
        SR.oldest,
    ],
    structs: [SoftBodyRangeSchema, SoftBodyPartialSchema, SoftBodyEnergySchema],
});

const nodes = (name: string, resource: typeof SR.xpbdNodes) =>
    wgslModule({
        name,
        source: softEnergyNodesSource,
        requires: [
            softEnergyTerms,
            WORKGROUP_SIZE.module,
            SOFT_ENERGY_CHUNK.module,
            SR.params,
            resource,
        ],
        structs: [SoftBodyRangeSchema],
    });

const xpbdNodes = nodes('soft_energy_nodes_xpbd', SR.xpbdNodes);
const femNodes = nodes('soft_energy_nodes_fem', SR.femNodes);

/** As fontes de cada algoritmo (o lugar do ponto `soft_energy_source`). */
export const softEnergySources = Object.freeze({
    /**
     * XPBD com as restrições (os pools `DistanceConstraint`, `BendingConstraint`, `VolumeConstraint` e `RodSegment` na
     * cena): as arestas, as dobradiças, os volumes e as hastes.
     */
    xpbdEdges: wgslModule({
        name: 'soft_energy_source_edges',
        source: softEnergySourceEdges,
        requires: [
            softEnergyTerms,
            bondBreak,
            WORKGROUP_SIZE.module,
            SOFT_ENERGY_CHUNK.module,
            constants,
            quat,
            xpbdNodes,
            SR.xpbdNodes,
            SR.edges,
            SR.bends,
            SR.volumes,
            SR.segments,
        ],
        structs: [SoftBodyRangeSchema],
    }),
    /** XPBD sem restrições na cena. */
    xpbdNodes: wgslModule({
        name: 'soft_energy_source_nodes_xpbd',
        source: softEnergySourceNodes,
        requires: [softEnergyTerms, xpbdNodes],
        structs: [SoftBodyRangeSchema],
    }),
    /** FEM com tetraedros (o pool `FEMElement` na cena): o Neo-Hookeano que o solve minimiza. */
    femElements: wgslModule({
        name: 'soft_energy_source_elements',
        source: softEnergySourceElements,
        requires: [
            softEnergyTerms,
            bondBreak,
            fem,
            WORKGROUP_SIZE.module,
            SOFT_ENERGY_CHUNK.module,
            femNodes,
            SR.femNodes,
            SR.elements,
        ],
        structs: [SoftBodyRangeSchema],
    }),
    /** FEM sem tetraedros na cena (os nós só caem e colidem: sem energia elástica). */
    femNodes: wgslModule({
        name: 'soft_energy_source_nodes_fem',
        source: softEnergySourceNodes,
        requires: [softEnergyTerms, femNodes],
        structs: [SoftBodyRangeSchema],
    }),
    /** MPM: a elástica pela lei do material do corpo e a energia dissipada pela plasticidade (T083). */
    mpm: wgslModule({
        name: 'soft_energy_source_mpm',
        source: softEnergySourceMpm,
        requires: [
            softEnergyTerms,
            WORKGROUP_SIZE.module,
            SOFT_ENERGY_CHUNK.module,
            mpmMaterial,
            SR.params,
            SR.mpm,
            mpmMaterialRows,
        ],
        structs: [SoftBodyRangeSchema, MPMMaterialRowSchema],
    }),
    /** Os fluidos (spec 045, T044): a energia de pressão do modelo de cada solver. */
    /** Os pares (spec 047, T081): a cinética e a energia potencial dos pares, guardada em cada partícula. */
    pair: wgslModule({
        name: 'soft_energy_source_pair',
        source: softEnergySourcePair,
        requires: [softEnergyTerms, WORKGROUP_SIZE.module, SOFT_ENERGY_CHUNK.module, SR.pair],
        structs: [SoftBodyRangeSchema, PairParticleSchema],
    }),
    sph: fluidSource('sph', SR.sph, softEnergyPressureSph, SPHSchema),
    pbf: fluidSource('pbf', SR.pbf, softEnergyPressurePbf, PBFSchema),
    mpmFluid: wgslModule({
        name: 'soft_energy_source_mpm_fluid',
        source: softEnergySourceMpmFluid,
        requires: [
            softEnergyTerms,
            WORKGROUP_SIZE.module,
            SOFT_ENERGY_CHUNK.module,
            linalg,
            SR.params,
            SR.mpmFluid,
            mpmMaterialRows,
        ],
        structs: [SoftBodyRangeSchema, MPMMaterialRowSchema],
    }),
});
