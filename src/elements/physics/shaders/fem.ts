import { stepClock } from '../../gpu/shaders/stepClock';
import { bondBreak, fem, mpmMaterial } from '../../gpu/shaders/math';
import piecesFemSource from '../../gpu/wgsl/kernels/body_pieces_fem.wgsl?raw';
import { SOFT_ENERGY_ALGORITHM, SoftBodyRangeSchema } from '../energy/schemas';
import { piecesBonds, piecesKernel } from './pieces';
import { colorPick } from '../../gpu/compute/shaders';
import { poolLive } from '../../gpu/compute/shaders';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import femSolveSource from '../../gpu/wgsl/kernels/fem_solve.wgsl?raw';
import {
    FEM_MAX_COLORS,
    FEMBodySchema,
    FEMElementSchema,
} from '../../physics/bodies/schemas/FEMElementSchema';
import { coloringKernel } from './coloring';
import { XPBDSoftSchema } from '../../physics/bodies/schemas/XPBDSoftSchema';
import { FEMSimParamsSchema } from '../../physics/schemas/simParams';
import { bodySleeping } from '../sleep/shaders';

// Kernels do FEM: o solve elástico dos tetraedros (P1) e a velocidade. A predição e a colisão são as fases comuns dos
// corpos resolvidos por posição (`positionStep.ts`, spec 045).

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
    /** Os tetraedros (o solve reescreve a forma de repouso e o estado plástico de quem escoa; spec 045, T082). */
    elements: wgslResource({
        name: 'fem_elements',
        binding: { storage: 'read_write' },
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

/** O solve elástico dos tetraedros (P1): um grupo de trabalho por corpo, uma cor depois da outra. */
export const femSolve = wgslModule({
    name: 'fem_solve',
    source: femSolveSource,
    requires: [
        WORKGROUP_SIZE.module,
        poolLive,
        stepClock,
        R.params,
        R.nodes,
        R.live,
        R.elements,
        R.elementLive,
        R.femBodies,
        R.femBodyLive,
        bodySleeping,
        mpmMaterial,
        bondBreak,
        fem,
        colorPick,
    ],
});

/** A coloração dos tetraedros dos corpos do FEM na GPU (spec 045, T074): até `FEM_MAX_COLORS` cores. */
export const FEM_COLORING = [
    {
        kernel: coloringKernel({
            key: 'fem_elements',
            schema: FEMElementSchema,
            records: { slot: 'elements' },
            nodes: ['i0', 'i1', 'i2', 'i3'],
            color: 'color',
            rangeSchema: FEMBodySchema,
            ranges: { slot: 'femBodies' },
            first: 'first_element',
            count: 'element_count',
            colors: 'colors',
            filter: 'true',
            maxColors: FEM_MAX_COLORS,
        }),
        schema: FEMElementSchema,
    },
] as const;

/** As faixas dos corpos (spec 045, T091): os pedaços leem as partículas e os tetraedros de cada corpo por elas. */
const femRanges = wgslResource({
    name: 'fem_ranges',
    binding: { storage: 'read' },
    type: { schema: SoftBodyRangeSchema, array: true },
    frequency: 'stage',
    provider: { slot: 'ranges' },
});

/** Os pedaços dos corpos do FEM que partem (spec 045, T091): as ligações são os tetraedros (`body_pieces_fem.wgsl`). */
export const FEM_PIECES = piecesKernel({
    key: 'fem',
    particles: R.nodes,
    ranges: femRanges,
    filter: `r.algorithm == ${SOFT_ENERGY_ALGORITHM.FEM}u`,
    bonds: piecesBonds('fem', piecesFemSource, [R.elements, bondBreak], [FEMElementSchema]),
});
