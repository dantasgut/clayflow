import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { sharedConstant } from '../../../scene/shaders/SharedConstant';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { POINT_PARAMS, wgslPoint } from '../../../scene/shaders/WgslPoint';
import {
    wgslResource,
    type WgslResource,
    type WgslResourceType,
} from '../../../scene/shaders/WgslResource';
import { combinePairForces } from '../../extension/combinePairForces';
import { colorPick, poolLive } from '../../gpu/compute/shaders';
import { lbvhResources, rayCommon, rayReduce } from '../../gpu/shaders/lbvh';
import { constants, random, xpbd } from '../../gpu/shaders/math';
import { coloringKernel } from '../../physics/shaders/coloring';
import { collisionTreeResources } from '../../physics/shaders/collision';
import { nsTableCell } from '../../gpu/shaders/neighborSearch';
import angleForceSource from '../../gpu/wgsl/kernels/angle_force.wgsl?raw';
import bondForceSource from '../../gpu/wgsl/kernels/bond_force.wgsl?raw';
import pairBondedSource from '../../gpu/wgsl/kernels/pair_bonded.wgsl?raw';
import pairBuiltinSource from '../../gpu/wgsl/kernels/pair_builtin.wgsl?raw';
import pairDriftSource from '../../gpu/wgsl/kernels/pair_drift.wgsl?raw';
import pairForceFnReadySource from '../../gpu/wgsl/kernels/pair_force_fn_ready.wgsl?raw';
import pairForcePointTypesSource from '../../gpu/wgsl/kernels/pair_force_point_types.wgsl?raw';
import pairForcesSource from '../../gpu/wgsl/kernels/pair_forces.wgsl?raw';
import pairKickSource from '../../gpu/wgsl/kernels/pair_kick.wgsl?raw';
import pairTreeBoxesSource from '../../gpu/wgsl/kernels/pair_tree_boxes.wgsl?raw';
import pairTreeForceSource from '../../gpu/wgsl/kernels/pair_tree_force.wgsl?raw';
import pairTreeMomentsSource from '../../gpu/wgsl/kernels/pair_tree_moments.wgsl?raw';
import pairThermostatSource from '../../gpu/wgsl/kernels/pair_thermostat.wgsl?raw';
import bondRigidSource from '../../gpu/wgsl/kernels/bond_rigid.wgsl?raw';
import torsionForceSource from '../../gpu/wgsl/kernels/torsion_force.wgsl?raw';
import { particleLifeSchema } from '../ParticleLife';
import { particleLife } from '../shaders';
import {
    PAIR_BOND_RIGID,
    PAIR_EXCLUSION_LIMIT,
    PAIR_KIND,
    PAIR_RIGID_COLORS,
    PAIR_SPECIES_LIMIT,
    PAIR_STAT,
    PairAngleSchema,
    PairBondRangeSchema,
    PairBondSchema,
    PairEntrySchema,
    PairExclusionSchema,
    PairParamsSchema,
    PairParticleSchema,
    PairTorsionSchema,
} from './schemas';

// Módulos das partículas que interagem aos pares (spec 047, fase G): o ponto `pair_force`, as interações prontas e o
// passo de Verlet de velocidade. Os recursos: as partículas pelo slot dos corpos; a tabela de pares, a grade de
// vizinhos e as medidas, privados do estágio.

const priv = (name: string, access: 'read' | 'read_write', type: WgslResourceType): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: 'private',
    });

const u32s: WgslResourceType = { wgsl: 'u32', array: true };

/** Um pool de um slot do estágio (`part: 'live'`: o conjunto de vivos dele). */
const pool = (
    name: string,
    slot: string,
    access: 'read' | 'read_write',
    type: WgslResourceType,
    part?: 'live',
): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: part === undefined ? { slot } : { slot, part },
    });

/** Recursos do passo dos pares. */
export const pairResources = Object.freeze({
    params: wgslResource({
        name: 'pair',
        binding: { uniform: true },
        type: { schema: PairParamsSchema },
        frequency: 'draw',
        provider: { slot: 'work', descriptor: 'pair_params' },
    }),
    particles: wgslResource({
        name: 'pair_particles',
        binding: { storage: 'read_write' },
        type: { schema: PairParticleSchema, array: true },
        frequency: 'stage',
        provider: { slot: 'bodies' },
    }),
    /** A tabela de pares (uma linha por par ordenado de espécies). */
    table: priv('pair_table', 'read', { schema: PairEntrySchema, array: true }),
    /** A grade de vizinhos (a tabela por células da grade de pontos do motor). */
    cellStart: priv('pair_cell_start', 'read', u32s),
    cellCount: priv('pair_cell_count', 'read', u32s),
    cellItems: priv('pair_cell_items', 'read', u32s),
    /** A posição de cada partícula quando a grade foi feita. */
    origin: priv('pair_origin', 'read_write', { wgsl: 'vec4f', array: true }),
    /** As medidas do passo (os passos dados, o maior deslocamento desde a grade). */
    stats: priv('pair_stats', 'read_write', { wgsl: 'atomic<u32>', array: true }),
    /** A soma das forças das ligações do passo em cada partícula (a força e a energia: os bits do f32). */
    bonded: priv('pair_bonded', 'read_write', { wgsl: 'atomic<u32>', array: true }),
    /** As exclusões (spec 047, T091): as listas das partículas, no pool delas. */
    exclusions: pool('pair_exclusions', 'exclusions', 'read', {
        schema: PairExclusionSchema,
        array: true,
    }),
    /** As ligações (T088): os pools por tipo e os conjuntos de vivos deles. */
    bonds: pool('pair_bonds', 'bonds', 'read_write', { schema: PairBondSchema, array: true }),
    bondLive: pool('pair_bond_live', 'bonds', 'read', u32s, 'live'),
    /** As faixas das ligações rígidas dos corpos (T090) e os vivos delas. */
    bondRanges: pool('pair_bond_ranges', 'bondRanges', 'read', {
        schema: PairBondRangeSchema,
        array: true,
    }),
    bondRangeLive: pool('pair_bond_range_live', 'bondRanges', 'read', u32s, 'live'),
    angles: pool('pair_angles', 'angles', 'read', { schema: PairAngleSchema, array: true }),
    angleLive: pool('pair_angle_live', 'angles', 'read', u32s, 'live'),
    torsions: pool('pair_torsions', 'torsions', 'read', { schema: PairTorsionSchema, array: true }),
    torsionLive: pool('pair_torsion_live', 'torsions', 'read', u32s, 'live'),
    /** Os momentos dos nós da árvore das partículas (T093): quatro `vec4f` por nó; o temporário e os contadores. */
    moments: priv('pair_moments', 'read_write', { wgsl: 'vec4f', array: true }),
    momentsRead: priv('pair_moments_read', 'read', { wgsl: 'vec4f', array: true }),
    momentTmp: priv('pair_moment_tmp', 'read_write', { wgsl: 'atomic<u32>', array: true }),
    momentCounters: priv('pair_moment_counters', 'read_write', {
        wgsl: 'atomic<u32>',
        array: true,
    }),
    /** Os vivos e a vida das partículas (a ligação com partícula morta é desligada, T092). */
    live: pool('pair_live', 'bodies', 'read', u32s, 'live'),
    life: pool('pair_life', 'life', 'read_write', {
        schema: particleLifeSchema(PairParticleSchema),
        array: true,
    }),
});

const R = pairResources;

/** Os tipos de interação da linha da tabela (os bits de `PairEntry.ids.x`). */
const kinds = [
    sharedConstant('PAIR_KIND_LENNARD_JONES', PAIR_KIND.lennardJones, 'u32'),
    sharedConstant('PAIR_KIND_COULOMB', PAIR_KIND.coulomb, 'u32'),
    sharedConstant('PAIR_KIND_HEAT', PAIR_KIND.heat, 'u32'),
    sharedConstant('PAIR_KIND_CUSTOM', PAIR_KIND.custom, 'u32'),
].map((c) => c.module);

/** As medidas da soma por árvore em `pair_stats` (zeradas no começo do quadro, somadas na descida). */
const treeStats = [
    sharedConstant('PAIR_STAT_TREE_CUT', PAIR_STAT.treeCut, 'u32'),
    sharedConstant('PAIR_STAT_TREE_VISITED', PAIR_STAT.treeVisited, 'u32'),
].map((c) => c.module);

/** Os tipos do ponto `pair_force`: os dois lados do par e o resultado. */
export const pairForcePointTypes = wgslModule({
    name: 'pair_force_point_types',
    source: pairForcePointTypesSource,
});

/** O ponto pronto: nenhuma função do autor. */
export const pairForceReady = wgslModule({
    name: 'pair_force_fn_ready',
    source: pairForceFnReadySource,
    requires: [pairForcePointTypes],
});

/** As interações prontas: Lennard-Jones, a força elétrica de curto alcance e a troca de calor. */
export const pairBuiltin = wgslModule({
    name: 'pair_builtin',
    source: pairBuiltinSource,
    requires: [pairForcePointTypes, ...kinds],
    structs: [PairEntrySchema],
});

const pairDrift = wgslModule({ name: 'pair_drift', source: pairDriftSource, requires: [R.params] });
const pairKick = wgslModule({
    name: 'pair_kick',
    source: pairKickSource,
    requires: [R.params, R.particles],
});
const pairThermostat = wgslModule({
    name: 'pair_thermostat',
    source: pairThermostatSource,
    requires: [R.params, random, constants],
});

/** A soma das forças das ligações por partícula (`pair_push`, `pair_take`). */
const pairBonded = wgslModule({
    name: 'pair_bonded_sum',
    source: pairBondedSource,
    requires: [R.bonded],
});

/** O teste de vida das partículas de pares (`pair_alive`). */
const pairLife = particleLife('pair', R.live, R.life);

const bonded = [
    WORKGROUP_SIZE.module,
    poolLive,
    R.params,
    R.particles,
    pairLife,
    pairDrift,
    pairBonded,
] as const;

/** As ligações de distância como força (T089). */
export const bondForce = wgslModule({
    name: 'bond_force',
    source: bondForceSource,
    requires: [...bonded, PAIR_BOND_RIGID.module, R.bonds, R.bondLive],
    structs: [PairParticleSchema],
});

/** As ligações rígidas (T090): a restrição de distância por cor, pela conta do XPBD. */
export const bondRigid = wgslModule({
    name: 'bond_rigid',
    source: bondRigidSource,
    requires: [
        WORKGROUP_SIZE.module,
        poolLive,
        xpbd,
        colorPick,
        R.params,
        R.particles,
        pairLife,
        pairDrift,
        PAIR_BOND_RIGID.module,
        R.bonds,
        R.bondLive,
        R.bondRanges,
        R.bondRangeLive,
    ],
    structs: [PairParticleSchema, PairBondRangeSchema],
});

/** A coloração das ligações rígidas dos corpos na GPU (a peça das restrições do motor, spec 045, T074). */
export const PAIR_COLORING = [
    {
        kernel: coloringKernel({
            key: 'pair_bonds',
            schema: PairBondSchema,
            records: { slot: 'bonds' },
            nodes: ['i', 'j'],
            color: 'color',
            rangeSchema: PairBondRangeSchema,
            ranges: { slot: 'bondRanges' },
            first: 'first',
            count: 'count',
            colors: 'colors',
            filter: 'true',
            maxColors: PAIR_RIGID_COLORS,
        }),
        schema: PairBondSchema,
    },
];

/** As ligações de ângulo como força (T089). */
export const angleForce = wgslModule({
    name: 'angle_force',
    source: angleForceSource,
    requires: [...bonded, R.angles, R.angleLive],
    structs: [PairParticleSchema],
});

/** As ligações de torção como força (T089). */
export const torsionForce = wgslModule({
    name: 'torsion_force',
    source: torsionForceSource,
    requires: [...bonded, R.torsions, R.torsionLive],
    structs: [PairParticleSchema],
});

/** O passo: a grade guardada, as forças, o Verlet de velocidade com o termostato e a medida do deslocamento. */
export const pairStep = wgslModule({
    name: 'pair_step',
    source: pairForcesSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        PAIR_SPECIES_LIMIT.module,
        ...kinds,
        nsTableCell,
        R.params,
        R.particles,
        R.table,
        R.cellStart,
        R.cellCount,
        R.cellItems,
        R.origin,
        R.stats,
        R.exclusions,
        PAIR_EXCLUSION_LIMIT.module,
        ...treeStats,
        pairBonded,
        pairForcePointTypes,
        pairBuiltin,
        pairForceReady,
        pairDrift,
        pairKick,
        pairThermostat,
    ],
    structs: [PairEntrySchema, PairParticleSchema],
});

/**
 * Ponto `pair_force` (spec 047, T077) — de cena: `fn pair_force_fn(a: PairSide, b: PairSide, r: vec3f, data:
 * PairForceFnParams) -> PairResult` (a força em `a`, a energia do par e a taxa de calor de `a`; `r` vai de `b` até
 * `a`). As funções da cena são chamadas pela chave do par de espécies da linha da tabela (`pair_force_custom`; a C2
 * compõe e troca o pronto); cada função traz o pool da sua forma, lido pelo carregador dela.
 */
export const pairForcePoint = wgslPoint({
    name: 'pair_force',
    required: {
        name: 'pair_force_fn',
        params: ['PairSide', 'PairSide', 'vec3f', POINT_PARAMS],
        returns: 'PairResult',
        names: ['a', 'b', 'r', 'data'],
    },
    paramsAlias: 'PairForceFnParams',
    ready: pairForceReady,
    hosts: () => [pairStep],
    scene: {
        globals: {},
        combine: (entries) => combinePairForces(entries, [pairForcePointTypes]),
    },
});

// ── A força elétrica de longo alcance pela árvore das partículas (spec 047, T093) ────────────────────────────────

/** As caixas das partículas para o construtor da árvore de volumes do motor. */
export const pairTreeBoxes = wgslModule({
    name: 'pair_tree_boxes',
    source: pairTreeBoxesSource,
    requires: [
        WORKGROUP_SIZE.module,
        rayCommon,
        rayReduce,
        lbvhResources.build,
        lbvhResources.aabbs,
        R.particles,
    ],
    structs: [PairParticleSchema],
});

/** Os momentos (carga, dipolo, quadrupolo) de cada nó, de baixo para cima. */
export const pairTreeMoments = wgslModule({
    name: 'pair_tree_moments',
    source: pairTreeMomentsSource,
    requires: [
        WORKGROUP_SIZE.module,
        rayCommon,
        lbvhResources.build,
        lbvhResources.parentsRead,
        collisionTreeResources.nodes,
        R.particles,
        R.moments,
        R.momentTmp,
        R.momentCounters,
    ],
    structs: [PairParticleSchema],
});

/** A soma da força elétrica pela descida da árvore, com o ângulo de abertura e o orçamento de nós. */
export const pairTreeForce = wgslModule({
    name: 'pair_tree_force',
    source: pairTreeForceSource,
    requires: [
        WORKGROUP_SIZE.module,
        rayCommon,
        PAIR_EXCLUSION_LIMIT.module,
        ...treeStats,
        R.params,
        R.particles,
        R.exclusions,
        R.stats,
        R.momentsRead,
        collisionTreeResources.nodes,
        constants,
        pairDrift,
        pairBonded,
    ],
    structs: [PairParticleSchema],
});
