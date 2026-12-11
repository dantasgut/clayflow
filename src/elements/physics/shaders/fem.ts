import femRebaseSource from '../../gpu/wgsl/kernels/fem_rebase.wgsl?raw';
import { positionBlock, contactReaction } from '../../gpu/shaders/math';
import { stepClock } from '../../gpu/shaders/stepClock';
import { poolLive } from '../../gpu/compute/shaders';
import { fieldAccelReady, fieldPointTypes } from './fields';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import femPredictSource from '../../gpu/wgsl/kernels/fem_predict.wgsl?raw';
import femCollideSource from '../../gpu/wgsl/kernels/fem_collide.wgsl?raw';
import femVelocityUpdateSource from '../../gpu/wgsl/kernels/fem_velocity_update.wgsl?raw';
import femSolveSource from '../../gpu/wgsl/kernels/fem_solve.wgsl?raw';
import { FEMBodySchema, FEMElementSchema } from '../../physics/bodies/schemas/FEMElementSchema';
import { XPBDSoftSchema } from '../../physics/bodies/schemas/XPBDSoftSchema';
import { FEMSimParamsSchema } from '../../physics/schemas/simParams';

// Kernels do FEM: a predição, o solve elástico dos tetraedros (P1), a colisão e a velocidade.

/**
 * Recursos do FEM (spec 031): os parâmetros da iteração (uma região por iteração, offset dinâmico), o pool de nós do
 * `bodyType` e o bitset de vivos dele (slot `bodies`).
 */
export const femResources = Object.freeze({
    params: wgslResource({
        name: 'fem_params',
        binding: { uniform: true },
        type: { schema: FEMSimParamsSchema },
        frequency: 'draw',
        // Uma região por iteração do uniforme por região do Resource de trabalho (offset dinâmico, spec 039).
        provider: { slot: 'work', descriptor: 'fem_sim_params' },
    }),
    nodes: wgslResource({
        name: 'nodes',
        binding: { storage: 'read_write' },
        type: { schema: XPBDSoftSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'bodies' },
    }),
    /** Slots vivos do pool de nós (spec 008). */
    live: wgslResource({
        name: 'live',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'bodies', part: 'live' },
    }),
    /** Os tetraedros dos corpos (pool `FEMElement`) e os vivos dele. */
    elements: wgslResource({
        name: 'fem_elements',
        binding: { storage: 'read' },
        type: { schema: FEMElementSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'elements' },
    }),
    elementLive: wgslResource({
        name: 'fem_element_live',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'elements', part: 'live' },
    }),
    /** As faixas dos tetraedros por corpo (pool `FEMBody`: um grupo de trabalho por corpo) e os vivos dele. */
    femBodies: wgslResource({
        name: 'fem_bodies',
        binding: { storage: 'read' },
        type: { schema: FEMBodySchema, array: true },
        frequency: 'stage',
        provider: { slot: 'femBodies' },
    }),
    femBodyLive: wgslResource({
        name: 'fem_body_live',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'femBodies', part: 'live' },
    }),
});

const R = femResources;

/** Predição dos nós. */
export const femPredict = wgslModule({
    name: 'fem_predict',
    source: femPredictSource,
    requires: [
        positionBlock,
        poolLive,
        fieldPointTypes,
        fieldAccelReady,
        stepClock,
        WORKGROUP_SIZE.module,
        R.params,
        R.nodes,
        R.live,
    ],
});

/** O solve elástico dos tetraedros (P1): um grupo de trabalho por corpo, uma cor depois da outra. */
export const femSolve = wgslModule({
    name: 'fem_solve',
    source: femSolveSource,
    requires: [
        poolLive,
        stepClock,
        R.params,
        R.nodes,
        R.live,
        R.elements,
        R.elementLive,
        R.femBodies,
        R.femBodyLive,
    ],
});

/** Colisão dos nós com os colliders (spec 010; só com colliders na cena). */
export const femCollide = wgslModule({
    name: 'fem_collide',
    source: femCollideSource,
    requires: [
        poolLive,
        contactReaction,
        stepClock,
        WORKGROUP_SIZE.module,
        R.params,
        R.nodes,
        R.live,
    ],
});

/** Velocidade e avanço dos nós. */
export const femVelocityUpdate = wgslModule({
    name: 'fem_velocity_update',
    source: femVelocityUpdateSource,
    requires: [poolLive, stepClock, WORKGROUP_SIZE.module, R.params, R.nodes, R.live],
});

/** A mudança das partículas para a âncora do domínio (spec 044), antes do passo. */
export const femRebase = wgslModule({
    name: 'fem_rebase',
    source: femRebaseSource,
    requires: [positionBlock, WORKGROUP_SIZE.module, femResources.params, femResources.nodes],
    structs: [FEMSimParamsSchema, XPBDSoftSchema],
});
