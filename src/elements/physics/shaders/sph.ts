import { bodySleeping } from '../sleep/shaders';
import { poolLive } from '../../gpu/compute/shaders';
import { stepClock } from '../../gpu/shaders/stepClock';
import { fieldAccelReady, fieldPointTypes } from './fields';
import { fluidMaterial } from '../material/shaders';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResourceType } from '../../../scene/shaders/WgslResource';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import {
    positionBlock,
    contactReaction,
    fluidAdhesion,
    colliderSurface,
    fluidBoundary,
    fluidBounds,
    sphKernels,
} from '../../gpu/shaders/math';
import sphDensitySource from '../../gpu/wgsl/kernels/sph_density.wgsl?raw';
import sphPressureSource from '../../gpu/wgsl/kernels/sph_pressure.wgsl?raw';
import sphNormalsSource from '../../gpu/wgsl/kernels/sph_normals.wgsl?raw';
import sphForcesSource from '../../gpu/wgsl/kernels/sph_forces.wgsl?raw';
import sphIntegrateSource from '../../gpu/wgsl/kernels/sph_integrate.wgsl?raw';
import sphCollisionSource from '../../gpu/wgsl/kernels/sph_collision.wgsl?raw';
import sphBoundarySource from '../../gpu/wgsl/kernels/sph_boundary.wgsl?raw';
import neighborParticleSource from '../../gpu/wgsl/kernels/neighbor_particle.wgsl?raw';
import { fluidExitSchema, particleLifeSchema } from '../../particles/ParticleLife';
import { particleLife } from '../../particles/shaders';
import fluidExitSource from '../../gpu/wgsl/kernels/fluid_exit.wgsl?raw';
import sphExitSource from '../../gpu/wgsl/kernels/sph_exit.wgsl?raw';
import { SPHSchema } from '../../physics/bodies/schemas/SPHSchema';
import { SPHSimParamsSchema } from '../../physics/schemas/simParams';

// Kernels do SPH fracamente compressível.
// Recursos (spec 031): parâmetros por iteração (offset dinâmico, `draw`), o pool do slot `bodies` e o bitset de vivos,
// a vizinhança e as normais privadas do `SPHFlow` (`stage`).

const u32s: WgslResourceType = { wgsl: 'u32', array: true };
const vec4s: WgslResourceType = { wgsl: 'vec4f', array: true };
const privateStorage = (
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
/** Pool de trabalho por partícula do corpo (spec 039), pelo slot do Flow que o declara. */
const slotStorage = (
    name: string,
    access: 'read' | 'read_write',
    slot: string,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: access },
        type: vec4s,
        frequency: 'stage',
        provider: { slot },
    });

/** Recursos dos kernels do SPH. */
export const sphResources = Object.freeze({
    params: wgslResource({
        name: 'sph_params',
        binding: { uniform: true },
        type: { schema: SPHSimParamsSchema },
        frequency: 'draw',
        // Uma região por iteração do uniforme por região do Resource de trabalho (offset dinâmico, spec 039).
        provider: { slot: 'work', descriptor: 'sph_params' },
    }),
    particles: wgslResource({
        name: 'particles',
        binding: { storage: 'read_write' },
        type: { schema: SPHSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'bodies' },
    }),
    live: wgslResource({
        name: 'live',
        binding: { storage: 'read' },
        type: u32s,
        frequency: 'stage',
        provider: { slot: 'bodies', part: 'live' },
    }),
    /** A vida de cada partícula (spec 047, T004; o pool paralelo `ParticleLife` do slot `life`). */
    life: wgslResource({
        name: 'particle_life',
        binding: { storage: 'read_write' },
        type: { schema: particleLifeSchema(SPHSchema), array: true },
        frequency: 'stage',
        provider: { slot: 'life' },
    }),
    /** As saídas do domínio aberto (spec 047, C33; o pool paralelo `FluidExit` do slot `exits`). */
    exits: wgslResource({
        name: 'fluid_exits',
        binding: { storage: 'read_write' },
        type: { schema: fluidExitSchema(SPHSchema), array: true },
        frequency: 'stage',
        provider: { slot: 'exits' },
    }),
    neighborList: privateStorage('neighbor_list', 'read', u32s),
    neighborCount: privateStorage('neighbor_count', 'read', u32s),
    /** A ordem por célula da busca (`SpatialHashGrid.neighborOrder`): no posto, a partícula + 1. */
    neighborOrder: privateStorage('neighbor_order', 'read', u32s),
    normal: slotStorage('sph_normal', 'read_write', 'normals'),
    normalRead: slotStorage('sph_normal', 'read', 'normals'),
    /** Fronteira sólida por partícula (Σ −B' n, Σ B), escrita antes da densidade. */
    boundary: slotStorage('sph_boundary', 'read_write', 'boundary'),
    boundaryRead: slotStorage('sph_boundary', 'read', 'boundary'),
});
const R = sphResources;

/**
 * O teste de vida das partículas dos fluidos (spec 047, T004): a faixa do corpo e a marca da GPU (`particle_alive`). Só na
 * colisão, onde a retirada acontece: a retirada segue estacionada fora da cena, e os outros programas do solver não
 * ligam o pool da vida (com uma função de campo do autor, `sph_forces` e `pbf_predict` chegam a 11 buffers ligados).
 */
export const fluidParticleLife = particleLife('particle', R.live, R.life);
const own = [WORKGROUP_SIZE.module, stepClock, R.params, R.particles, R.live] as const;

/** A partícula de um posto da ordem por célula: os kernels que leem vizinhos rodam nessa ordem (SPH e PBF). */
export const neighborParticle = wgslModule({
    name: 'neighbor_particle',
    source: neighborParticleSource,
    requires: [NONE.module, poolLive, R.neighborOrder, R.live],
});

const neighbors = [neighborParticle, R.neighborList, R.neighborCount] as const;

/** Fronteira sólida por partícula (Akinci et al. 2012): o volume do núcleo nos sólidos e o gradiente dele. */
export const sphBoundary = wgslModule({
    name: 'sph_boundary_pass',
    source: sphBoundarySource,
    requires: [
        poolLive,
        fluidBoundary,
        fluidBounds,
        colliderSurface,
        fluidMaterial,
        ...own,
        R.boundary,
    ],
    structs: [SPHSimParamsSchema, SPHSchema],
});

/** Densidade por soma dos vizinhos e da fronteira sólida. */
export const sphDensity = wgslModule({
    name: 'sph_density',
    source: sphDensitySource,
    requires: [poolLive, sphKernels, fluidMaterial, ...own, ...neighbors, R.boundaryRead],
    structs: [SPHSimParamsSchema, SPHSchema],
});

/** Pressão (Tait). */
export const sphPressure = wgslModule({
    name: 'sph_pressure',
    source: sphPressureSource,
    requires: [poolLive, fluidMaterial, ...own],
    structs: [SPHSimParamsSchema, SPHSchema],
});

/** Normais de superfície da tensão superficial contínua (spec 030; CSF, spec 034 T066e). */
export const sphNormals = wgslModule({
    name: 'sph_normals',
    source: sphNormalsSource,
    requires: [poolLive, sphKernels, fluidMaterial, ...own, ...neighbors, R.normal],
    structs: [SPHSimParamsSchema, SPHSchema],
});

/** Forças de pressão, viscosidade, tensão superficial e XSPH. */
export const sphForces = wgslModule({
    name: 'sph_forces',
    source: sphForcesSource,
    requires: [
        positionBlock,
        poolLive,
        sphKernels,
        fieldPointTypes,
        fieldAccelReady,
        fluidMaterial,
        ...own,
        ...neighbors,
        R.normalRead,
        R.boundaryRead,
    ],
    structs: [SPHSimParamsSchema, SPHSchema],
});

/** Integração. */
export const sphIntegrate = wgslModule({
    name: 'sph_integrate',
    source: sphIntegrateSource,
    requires: [bodySleeping, poolLive, fluidMaterial, ...own],
    structs: [SPHSimParamsSchema, SPHSchema],
});

/** A gravação da saída de uma partícula de fluido do domínio aberto (spec 047, C33). */
export const fluidExit = wgslModule({
    name: 'fluid_exit',
    source: fluidExitSource,
    requires: [R.exits],
    structs: [fluidExitSchema(SPHSchema)],
});

/** A retirada no domínio aberto antes da colisão, com a saída gravada (spec 047, C33). */
export const sphExit = wgslModule({
    name: 'sph_exit',
    source: sphExitSource,
    requires: [poolLive, fluidBounds, ...own, fluidParticleLife, fluidExit],
    structs: [SPHSimParamsSchema, SPHSchema],
});

/** Colisão com o domínio e os colliders. */
export const sphCollision = wgslModule({
    name: 'sph_collision',
    source: sphCollisionSource,
    requires: [
        poolLive,
        contactReaction,
        fluidAdhesion,
        fluidBounds,
        fluidMaterial,
        ...own,
        fluidParticleLife,
        neighborParticle,
        R.neighborCount,
        R.boundaryRead,
    ],
    structs: [SPHSimParamsSchema, SPHSchema],
});
