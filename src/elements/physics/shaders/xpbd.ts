import { bodySleeping } from '../sleep/shaders';
import { poolLive } from '../../gpu/compute/shaders';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { SoftBodyRangeSchema } from '../energy/schemas';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { sharedConstant } from '../../../scene/shaders/SharedConstant';
import { SOFT_ENERGY_ALGORITHM } from '../energy/schemas';
import { bondBreak, constants, mat, quat, xpbd } from '../../gpu/shaders/math';
import piecesXpbdSource from '../../gpu/wgsl/kernels/body_pieces_xpbd.wgsl?raw';
import { piecesBonds, piecesKernel } from './pieces';
import { colorPick } from '../../gpu/compute/shaders';
import { stepClock } from '../../gpu/shaders/stepClock';
import bendingSolveSource from '../../gpu/wgsl/kernels/bending_solve.wgsl?raw';
import distanceSolveSource from '../../gpu/wgsl/kernels/distance_solve.wgsl?raw';
import shellSolveSource from '../../gpu/wgsl/kernels/shell_solve.wgsl?raw';
import torsionSolveSource from '../../gpu/wgsl/kernels/torsion_solve.wgsl?raw';
import volumeSolveSource from '../../gpu/wgsl/kernels/volume_solve.wgsl?raw';
import {
    VolumeConstraintSchema,
    XPBD_VOLUME_COLORS,
} from '../../physics/constraints/VolumeConstraint';
import { coloringKernel } from './coloring';
import {
    BendingConstraintSchema,
    XPBD_BEND_COLORS,
} from '../../physics/constraints/BendingConstraint';
import { DistanceConstraint, XPBD_EDGE_COLORS } from '../../physics/constraints/DistanceConstraint';
import { RodScratchSchema, RodSegmentSchema } from '../../physics/constraints/TorsionConstraint';
import { XPBDSoftSchema } from '../../physics/bodies/schemas/XPBDSoftSchema';
import { SimParamsSchema } from '../../physics/schemas/simParams';

// Kernels do XPBD de partículas: as restrições de distância e a velocidade. A predição e a colisão são as fases comuns
// dos corpos resolvidos por posição (`positionStep.ts`, spec 045).

/**
 * Recursos do XPBD (spec 031): os parâmetros da iteração (uma região por iteração, offset dinâmico), o pool de
 * partículas do `bodyType` e o bitset de vivos dele (slot `bodies`) e o pool de restrições com o bitset dele (slot
 * `constraints`).
 */
export const xpbdResources = Object.freeze({
    params: wgslResource({
        name: 'params',
        binding: { uniform: true },
        type: { schema: SimParamsSchema },
        frequency: 'draw',
        // Uma região por iteração do uniforme por região do Resource de trabalho (offset dinâmico, spec 039).
        provider: { slot: 'work', descriptor: 'xpbd_sim_params' },
    }),
    particles: wgslResource({
        name: 'particles',
        binding: { storage: 'read_write' },
        type: { schema: XPBDSoftSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'bodies' },
    }),
    /** Slots vivos do pool de partículas (spec 008). */
    live: wgslResource({
        name: 'live',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'bodies', part: 'live' },
    }),
    constraints: wgslResource({
        name: 'constraints',
        // O multiplicador acumulado (`lambda`) é escrito pelo solve (spec 045, T051).
        binding: { storage: 'read_write' },
        type: { schema: DistanceConstraint.schema, array: true },
        frequency: 'stage',
        provider: { slot: 'constraints' },
    }),
    /** As faixas dos corpos moles (spec 034, T061b): um grupo de trabalho por corpo nas restrições, com as cores dele. */
    ranges: wgslResource({
        name: 'xpbd_ranges',
        binding: { storage: 'read' },
        type: { schema: SoftBodyRangeSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'ranges' },
    }),
    /**
     * As dobradiças dos corpos (spec 045, T071): o slot `bends` (o pool garantido pelo `XPBDFlow`, vazio sem tecido com
     * flexão; o slot religa quando ele realoca); o multiplicador acumulado é escrito pelo solve.
     */
    bends: wgslResource({
        name: 'bends',
        binding: { storage: 'read_write' },
        type: { schema: BendingConstraintSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'bends' },
    }),
    /** Os volumes dos tetraedros (spec 045, T073): o slot `volumes` (o pool garantido pelo `XPBDFlow`). */
    volumes: wgslResource({
        name: 'volumes',
        binding: { storage: 'read_write' },
        type: { schema: VolumeConstraintSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'volumes' },
    }),
    /** Os segmentos das hastes de Cosserat (spec 045, T072): o slot `segments` (o pool garantido pelo `XPBDFlow`). */
    segments: wgslResource({
        name: 'rod_segments',
        binding: { storage: 'read_write' },
        type: { schema: RodSegmentSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'segments' },
    }),
    /** O rascunho do solver direto das hastes (escrito e lido no mesmo despacho). */
    scratch: wgslResource({
        name: 'rod_scratch',
        binding: { storage: 'read_write' },
        type: { schema: RodScratchSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'rodScratch' },
    }),
    /** Slots vivos do pool de restrições. */
    constraintLive: wgslResource({
        name: 'constraint_live',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'constraints', part: 'live' },
    }),
});

const R = xpbdResources;

/** O algoritmo XPBD na faixa do corpo (`SoftBodyRange.algorithm`, `SOFT_ENERGY_ALGORITHM.XPBD`): os solves o filtram. */
const XPBD_RANGE_ALGORITHM = sharedConstant(
    'XPBD_RANGE_ALGORITHM',
    SOFT_ENERGY_ALGORITHM.XPBD,
    'u32',
);

/** A flexão entre triângulos vizinhos (spec 045, T071): a dobradiça resolvida pelo grupo de trabalho do corpo. */
const xpbdBendingSolve = wgslModule({
    name: 'xpbd_bending_solve',
    source: bendingSolveSource,
    requires: [constants, bondBreak, poolLive, xpbd, R.particles, R.live, R.bends],
    structs: [BendingConstraintSchema],
});

/** O volume dos tetraedros no XPBD (spec 045, T073): resolvido pelo grupo de trabalho do corpo. */
const xpbdVolumeSolve = wgslModule({
    name: 'xpbd_volume_solve',
    source: volumeSolveSource,
    requires: [bondBreak, poolLive, xpbd, R.particles, R.live, R.volumes],
    structs: [VolumeConstraintSchema],
});

/**
 * Restrições de distância por cor (spec 034 T061b): um grupo de trabalho por corpo, as cores em sequência com barreira
 * (Gauss-Seidel por cor, em paralelo dentro da cor); as avulsas por uma invocação.
 */
export const xpbdDistanceSolve = wgslModule({
    name: 'xpbd_distance_solve',
    source: distanceSolveSource,
    requires: [
        bodySleeping,
        bondBreak,
        poolLive,
        xpbd,
        xpbdBendingSolve,
        xpbdVolumeSolve,
        stepClock,
        WORKGROUP_SIZE.module,
        XPBD_RANGE_ALGORITHM.module,
        colorPick,
        R.params,
        R.particles,
        R.constraints,
        R.live,
        R.constraintLive,
        R.ranges,
    ],
    structs: [SoftBodyRangeSchema],
});

/**
 * As hastes de Cosserat pelo solver direto (spec 045, T072): uma invocação por faixa de corpo, as que têm segmentos
 * resolvem a cadeia inteira (`torsion_solve.wgsl`).
 */
export const xpbdRodSolve = wgslModule({
    name: 'xpbd_rod_solve',
    source: torsionSolveSource,
    requires: [
        bodySleeping,
        bondBreak,
        quat,
        mat,
        stepClock,
        WORKGROUP_SIZE.module,
        XPBD_RANGE_ALGORITHM.module,
        R.params,
        R.particles,
        R.ranges,
        R.segments,
        R.scratch,
    ],
    structs: [SoftBodyRangeSchema, RodSegmentSchema, RodScratchSchema],
});

/**
 * A casca rígida pelo gradiente conjugado (C26): um grupo de trabalho por faixa de corpo; as que têm `shell` resolvem as
 * arestas e as dobradiças juntas (`shell_solve.wgsl`), com o rascunho do corpo.
 */
export const xpbdShellSolve = wgslModule({
    name: 'xpbd_shell_solve',
    source: shellSolveSource,
    requires: [
        bodySleeping,
        bondBreak,
        poolLive,
        xpbdBendingSolve,
        stepClock,
        XPBD_RANGE_ALGORITHM.module,
        R.params,
        R.particles,
        R.constraints,
        R.live,
        R.constraintLive,
        R.ranges,
        R.scratch,
    ],
    structs: [SoftBodyRangeSchema, RodScratchSchema],
});

/** A faixa dos corpos do XPBD na coloração (o algoritmo na faixa, `SOFT_ENERGY_ALGORITHM.XPBD`). */
const XPBD_RANGES = {
    rangeSchema: SoftBodyRangeSchema,
    ranges: { slot: 'ranges' },
    filter: `r.algorithm == ${SOFT_ENERGY_ALGORITHM.XPBD}u`,
} as const;

/**
 * A coloração das restrições dos corpos do XPBD na GPU (spec 045, T074): as arestas (até `XPBD_EDGE_COLORS` cores, a
 * fila do grupo do corpo), as dobradiças e os volumes.
 */
export const XPBD_COLORING = [
    {
        kernel: coloringKernel({
            key: 'xpbd_edges',
            schema: DistanceConstraint.schema,
            records: { slot: 'constraints' },
            nodes: ['i', 'j'],
            color: 'color',
            first: 'first_edge',
            count: 'edge_count',
            colors: 'edge_colors',
            maxColors: XPBD_EDGE_COLORS,
            ...XPBD_RANGES,
        }),
        schema: DistanceConstraint.schema,
    },
    {
        kernel: coloringKernel({
            key: 'xpbd_bends',
            schema: BendingConstraintSchema,
            records: { slot: 'bends' },
            nodes: ['a', 'b', 'c', 'd'],
            color: 'color',
            first: 'first_bend',
            count: 'bend_count',
            colors: 'bend_colors',
            maxColors: XPBD_BEND_COLORS,
            ...XPBD_RANGES,
        }),
        schema: BendingConstraintSchema,
    },
    {
        kernel: coloringKernel({
            key: 'xpbd_volumes',
            schema: VolumeConstraintSchema,
            records: { slot: 'volumes' },
            nodes: ['a', 'b', 'c', 'd'],
            color: 'color',
            first: 'first_volume',
            count: 'volume_count',
            colors: 'volume_colors',
            maxColors: XPBD_VOLUME_COLORS,
            ...XPBD_RANGES,
        }),
        schema: VolumeConstraintSchema,
    },
] as const;

/**
 * Os pedaços dos corpos do XPBD que partem (spec 045, T091): as ligações são as arestas, os volumes e os segmentos da
 * haste (`body_pieces_xpbd.wgsl`).
 */
export const XPBD_PIECES = piecesKernel({
    key: 'xpbd',
    particles: R.particles,
    ranges: R.ranges,
    filter: `r.algorithm == ${SOFT_ENERGY_ALGORITHM.XPBD}u`,
    bonds: piecesBonds(
        'xpbd',
        piecesXpbdSource,
        [R.constraints, R.volumes, R.segments, bondBreak],
        [DistanceConstraint.schema, VolumeConstraintSchema, RodSegmentSchema],
    ),
});
