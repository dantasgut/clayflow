import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { gridKernels, hashGridResources } from '../../gpu/compute/shaders';
import {
    collisionLayout,
    collisionShapes,
    collisionNear,
    collisionIndexRead,
    positionBlock,
    quat,
} from '../../gpu/shaders/math';
import { lbvhModules, lbvhResources, rayCommon, rayReduce } from '../../gpu/shaders/lbvh';
import { stepClock } from '../../gpu/shaders/stepClock';
import collisionGridCellsSource from '../../gpu/wgsl/kernels/collision_grid_cells.wgsl?raw';
import collisionIndexPackSource from '../../gpu/wgsl/kernels/collision_index_pack.wgsl?raw';
import collisionPairsSource from '../../gpu/wgsl/kernels/collision_pairs.wgsl?raw';
import collisionPairsSweepSource from '../../gpu/wgsl/kernels/collision_pairs_sweep.wgsl?raw';
import collisionPairsTreeSource from '../../gpu/wgsl/kernels/collision_pairs_tree.wgsl?raw';
import collisionTreeBoxesSource from '../../gpu/wgsl/kernels/collision_tree_boxes.wgsl?raw';
import collisionPairSource from '../../gpu/wgsl/math/collision_pair.wgsl?raw';
import collisionTableSource from '../../gpu/wgsl/kernels/collision_table.wgsl?raw';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { BoxCollider } from '../colliders/BoxCollider';
import { CapsuleCollider } from '../colliders/CapsuleCollider';
import { ConeCollider } from '../colliders/ConeCollider';
import { CylinderCollider } from '../colliders/CylinderCollider';
import { CollisionSceneSchema, colliderResources } from '../colliders/colliderResources';
import { PlaneCollider } from '../colliders/PlaneCollider';
import { SphereCollider } from '../colliders/SphereCollider';
import { CollisionBuildSchema, CollisionExtraShapeSchema } from '../collision/schemas';
import { RayBvhSchema } from '../../raytrace/schemas';
import {
    CandidatePairCountsSchema,
    CandidatePairSchema,
    CollisionPairParamsSchema,
    NarrowphaseDispatchSchema,
} from '../schemas/broadphase';

// A montagem do índice das formas da cena de colisão (spec 046, R3 e R4): a tabela de formas, a grade por níveis
// (`SpatialHashGrid` com a função de célula das formas) e a passagem da grade ao índice. Programas escritos contra o
// slot `collision` e os parâmetros no slot `work` (`ShapeIndex`): o estágio que monta o índice os declara e dispara.

/** O id do descritor dos parâmetros da montagem no Resource de trabalho do estágio. */
export const COLLISION_BUILD_PARAMS = 'collision_build';

const atomicWords = { wgsl: 'atomic<u32>', array: true } as const;
const words = { wgsl: 'u32', array: true } as const;

const grid = (name: string): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: 'read' },
        type: words,
        frequency: 'stage',
        provider: 'private',
    });

/** Os recursos da montagem: os parâmetros, o índice (escrita atômica) e a grade pronta (fornecida pelo estágio). */
export const collisionBuildResources = Object.freeze({
    params: wgslResource({
        name: 'collision_build',
        binding: { uniform: true },
        type: { schema: CollisionBuildSchema },
        frequency: 'draw',
        provider: { slot: 'work', descriptor: COLLISION_BUILD_PARAMS },
    }),
    index: wgslResource({
        name: 'collision_index_out',
        binding: { storage: 'read_write' },
        type: atomicWords,
        frequency: 'stage',
        provider: { slot: 'collision', descriptor: 'index' },
    }),
    cellStart: grid('collision_cell_start'),
    cellCount: grid('collision_cell_count'),
    cellItems: grid('collision_cell_items'),
});

const R = collisionBuildResources;

/** O cabeçalho e a tabela de formas: a caixa com o movimento do passo, o tipo, o dono, o nível, a superfície. */
const collisionTable = wgslModule({
    name: 'collision_table',
    source: collisionTableSource,
    requires: [
        collisionLayout,
        collisionShapes,
        quat,
        stepClock,
        NONE.module,
        WORKGROUP_SIZE.module,
        colliderResources.counts,
        colliderResources.planes,
        colliderResources.boxes,
        colliderResources.spheres,
        colliderResources.capsules,
        colliderResources.cylinders,
        colliderResources.cones,
        colliderResources.meta,
        colliderResources.extra,
        colliderResources.bodies,
        R.params,
        R.index,
    ],
    structs: [
        CollisionSceneSchema,
        PlaneCollider.schema,
        BoxCollider.schema,
        SphereCollider.schema,
        CapsuleCollider.schema,
        CylinderCollider.schema,
        ConeCollider.schema,
        CollisionExtraShapeSchema,
        LCPSchema,
        CollisionBuildSchema,
    ],
});

/** A grade (as células e os itens) passada ao índice. */
const collisionIndexPack = wgslModule({
    name: 'collision_index_pack',
    source: collisionIndexPackSource,
    requires: [
        collisionLayout,
        WORKGROUP_SIZE.module,
        R.params,
        R.index,
        R.cellStart,
        R.cellCount,
        R.cellItems,
    ],
    structs: [CollisionBuildSchema],
});

/** A função da célula da grade das formas: o canto mínimo da caixa, no nível do tamanho dela. */
const collisionGridCells = wgslModule({
    name: 'collision_grid_cells',
    source: collisionGridCellsSource,
    requires: [NONE.module, collisionIndexRead, hashGridResources.grid],
});

/**
 * Os programas da grade das formas (`SpatialHashGrid` com `cells`): as formas são lidas do índice da cena de colisão,
 * pelo slot `collision` do estágio.
 */
export const collisionGrid = Object.freeze({
    kernels: gridKernels('collision', collisionGridCells),
});

const compute = (id: string, shader: PipelineDescriptor['shader'], entry: string) =>
    ({ id, role: 'compute', shader, entryPoints: [entry] }) as const satisfies PipelineDescriptor;

/** O cabeçalho do índice (um grupo de trabalho), antes da tabela. */
export const COLLISION_INDEX_BEGIN = compute(
    'collision_index_begin',
    collisionTable,
    'collision_index_begin_main',
);

/** A tabela de formas (uma invocação por forma). */
export const COLLISION_TABLE = compute('collision_table', collisionTable, 'collision_table_main');

/** A grade passada ao índice (uma invocação por célula). */
export const COLLISION_INDEX_PACK = compute(
    'collision_index_pack',
    collisionIndexPack,
    'collision_index_pack_main',
);

// ── Os pares candidatos entre formas (spec 046, R4) ───────────────────────────────────────────────────────────────
// Para o solver de corpos com formas: os programas leem o índice das formas e gravam as listas de pares do solver
// (privadas dele: o estágio as liga).

const pairBuffer = (
    name: string,
    type: Parameters<typeof wgslResource>[0]['type'],
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: 'read_write' },
        type: type!,
        frequency: 'stage',
        provider: 'private',
    });

/** Os recursos dos pares: os parâmetros, as contagens (atômicas), as listas por tipo e os argumentos do despacho. */
export const collisionPairResources = Object.freeze({
    params: wgslResource({
        name: 'collision_pairs',
        binding: { uniform: true },
        type: { schema: CollisionPairParamsSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    counts: pairBuffer('pair_counts', { schema: CandidatePairCountsSchema }),
    boxPairs: pairBuffer('box_pairs', { schema: CandidatePairSchema, array: true }),
    spherePairs: pairBuffer('sphere_pairs', { schema: CandidatePairSchema, array: true }),
    args: pairBuffer('np_args', { schema: NarrowphaseDispatchSchema }),
    /** A varredura e poda: a chave de cada forma no eixo e a forma, ordenadas (`PairSweep`). */
    sweepKeys: pairBuffer('collision_sweep_keys', words),
    sweepValues: pairBuffer('collision_sweep_values', words),
});

const P = collisionPairResources;

const pairStructs = [
    LCPSchema,
    CollisionPairParamsSchema,
    CandidatePairSchema,
    CandidatePairCountsSchema,
];

/** O que as estruturas têm em comum: quem gera par, a margem do subpasso, o filtro, o toque e a gravação do par. */
const collisionPair = wgslModule({
    name: 'collision_pair',
    source: collisionPairSource,
    requires: [
        collisionIndexRead,
        positionBlock,
        stepClock,
        NONE.module,
        colliderResources.bodies,
        P.params,
        P.counts,
        P.boxPairs,
        P.spherePairs,
    ],
    structs: pairStructs,
});

/** Os pares candidatos pelo índice das formas e os argumentos do despacho indireto da fase estreita. */
const collisionPairs = wgslModule({
    name: 'collision_pair_kernels',
    source: collisionPairsSource,
    requires: [collisionPair, collisionNear, WORKGROUP_SIZE.module, P.args],
    structs: [NarrowphaseDispatchSchema],
});

/** A varredura e poda num eixo: as chaves, a maior margem do subpasso e os pares. */
const collisionPairsSweep = wgslModule({
    name: 'collision_pair_sweep',
    source: collisionPairsSweepSource,
    requires: [collisionPair, WORKGROUP_SIZE.module, P.sweepKeys, P.sweepValues],
});

/** Os pares pelo índice das formas (uma invocação por forma). */
export const COLLISION_PAIRS_GRID = compute(
    'collision_pairs_grid',
    collisionPairs,
    'collision_pairs_grid_main',
);

/** Os argumentos do despacho indireto da fase estreita (um grupo de trabalho). */
export const COLLISION_PAIRS_ARGS = compute(
    'collision_pairs_args',
    collisionPairs,
    'collision_pairs_args_main',
);

/** A chave de cada forma no eixo da varredura e poda (uma invocação por forma; uma vez por passo, antes de ordenar). */
export const COLLISION_SWEEP_KEYS = compute(
    'collision_sweep_keys',
    collisionPairsSweep,
    'collision_sweep_keys_main',
);

/** A maior margem de movimento do subpasso (uma invocação por forma), antes dos pares pelo índice ou pela varredura. */
export const COLLISION_PAIRS_MARGIN = compute(
    'collision_pairs_margin',
    collisionPairs,
    'collision_pairs_margin_main',
);

/** Os pares pela varredura e poda (uma invocação por forma, na ordem do eixo). */
export const COLLISION_PAIRS_SWEEP = compute(
    'collision_pairs_sweep',
    collisionPairsSweep,
    'collision_pairs_sweep_main',
);

// ── A árvore de volumes das formas (spec 046, R4) ─────────────────────────────────────────────────────────────────
// O construtor é o único do motor (`gpu/shaders/lbvh.ts`), com os nós num buffer do trabalho do solver.

const treeNodes = { schema: RayBvhSchema, array: true } as const;

/** Os nós da árvore das formas: em escrita para o construtor (`ray_bvh_out`) e em leitura para a descida. */
export const collisionTreeResources = Object.freeze({
    nodesOut: wgslResource({
        name: 'ray_bvh_out',
        binding: { storage: 'read_write' },
        type: treeNodes,
        frequency: 'stage',
        provider: 'private',
    }),
    nodes: wgslResource({
        name: 'collision_tree_nodes',
        binding: { storage: 'read' },
        type: treeNodes,
        frequency: 'stage',
        provider: 'private',
    }),
});

/** A hierarquia e as caixas de baixo para cima, nos nós da árvore das formas. */
export const collisionTreeBuild = lbvhModules(collisionTreeResources.nodesOut, '_collision');

/** As caixas das formas para o construtor e a caixa do conjunto. */
const collisionTreeBoxes = wgslModule({
    name: 'collision_tree_boxes',
    source: collisionTreeBoxesSource,
    requires: [
        collisionPair,
        rayCommon,
        rayReduce,
        WORKGROUP_SIZE.module,
        lbvhResources.build,
        lbvhResources.aabbs,
    ],
});

/** Os pares pela descida da árvore. */
const collisionPairsTree = wgslModule({
    name: 'collision_pair_tree',
    source: collisionPairsTreeSource,
    requires: [collisionPair, rayCommon, WORKGROUP_SIZE.module, collisionTreeResources.nodes],
});

/** As caixas das formas para o construtor da árvore e a caixa do conjunto (uma invocação por forma). */
export const COLLISION_TREE_BOXES = compute(
    'collision_tree_boxes',
    collisionTreeBoxes,
    'collision_tree_boxes_main',
);

/** Os pares pela descida da árvore (uma invocação por forma). */
export const COLLISION_PAIRS_TREE = compute(
    'collision_pairs_tree',
    collisionPairsTree,
    'collision_pairs_tree_main',
);
