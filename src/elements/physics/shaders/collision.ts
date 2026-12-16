import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { AtomicAllocCounterSchema } from '../../gpu/compute/schemas';
import { atomicAlloc, gridKernels, hashGridResources } from '../../gpu/compute/shaders';
import {
    colliderSet,
    collisionHull,
    hashAddress,
    collisionIndexRead,
    collisionLayout,
    collisionNear,
    collisionShapes,
    collisionWorld,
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
import collisionPairExemptSource from '../../gpu/wgsl/math/collision_pair_exempt.wgsl?raw';
import collisionContactSource from '../../gpu/wgsl/math/collision_contact.wgsl?raw';
import collisionNarrowSource from '../../gpu/wgsl/math/collision_narrow.wgsl?raw';
import gjkSource from '../../gpu/wgsl/math/gjk.wgsl?raw';
import satSource from '../../gpu/wgsl/math/sat.wgsl?raw';
import collisionNarrowAnalyticSource from '../../gpu/wgsl/kernels/collision_narrow_analytic.wgsl?raw';
import collisionNarrowGjkSource from '../../gpu/wgsl/kernels/collision_narrow_gjk.wgsl?raw';
import collisionNarrowSatSource from '../../gpu/wgsl/kernels/collision_narrow_sat.wgsl?raw';
import collisionNarrowSdfSource from '../../gpu/wgsl/kernels/collision_narrow_sdf.wgsl?raw';
import collisionSamplesSource from '../../gpu/wgsl/math/collision_samples.wgsl?raw';
import collisionTableSource from '../../gpu/wgsl/kernels/collision_table.wgsl?raw';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { BoxCollider } from '../colliders/BoxCollider';
import { CapsuleCollider } from '../colliders/CapsuleCollider';
import { ConeCollider } from '../colliders/ConeCollider';
import { CylinderCollider } from '../colliders/CylinderCollider';
import { CollisionSceneSchema, colliderResources } from '../colliders/colliderResources';
import { PlaneCollider } from '../colliders/PlaneCollider';
import { SphereCollider } from '../colliders/SphereCollider';
import {
    CollisionBuildSchema,
    CollisionContactSchema,
    CollisionExtraShapeSchema,
    COLLISION_META_WORDS,
} from '../collision/schemas';
import { RayBvhSchema } from '../../raytrace/schemas';
import { CollisionPairParamsSchema, CollisionPairSchema } from '../schemas/broadphase';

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
        COLLISION_META_WORDS.module,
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

// ── Os pares candidatos entre formas (spec 046, R4 e R6) ──────────────────────────────────────────────────────────
// Para o solver de corpos com formas: os programas leem o índice das formas e gravam as listas de pares do solver, uma
// por classe de par (privadas dele: o estágio as liga).

const privateBuffer = (
    name: string,
    access: 'read' | 'read_write',
    type: Parameters<typeof wgslResource>[0]['type'],
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: access },
        type: type!,
        frequency: 'stage',
        provider: 'private',
    });

const pairList = { schema: CollisionPairSchema, array: true } as const;
const contactList = { schema: CollisionContactSchema, array: true } as const;

/**
 * Os recursos dos pares e dos contatos (privados do solver que os usa): os parâmetros; as contagens dos pares por
 * classe (atômicas na fase larga, lidas na estreita); a lista de pares, uma faixa por classe; os argumentos do
 * despacho indireto, uma entrada por classe; as listas da varredura e poda; a lista de contatos, o contador dela e os
 * contatos por corpo.
 */
export const collisionPairResources = Object.freeze({
    params: wgslResource({
        name: 'collision_pairs',
        binding: { uniform: true },
        type: { schema: CollisionPairParamsSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    counts: privateBuffer('pair_counts', 'read_write', atomicWords),
    countsRead: privateBuffer('pair_counts_read', 'read', words),
    list: privateBuffer('collision_pair_list', 'read_write', pairList),
    listRead: privateBuffer('collision_pair_list_read', 'read', pairList),
    args: privateBuffer('np_args', 'read_write', { wgsl: 'vec4u', array: true }),
    /** Os pares de corpos que não colidem entre si (os ligados por junta): escrita pelo dono das juntas, lida aqui. */
    exempt: privateBuffer('collision_pair_exempt', 'read_write', words),
    exemptRead: privateBuffer('collision_pair_exempt_read', 'read', words),
    /** A varredura e poda: a chave de cada forma no eixo e a forma, ordenadas (`PairSweep`). */
    sweepKeys: privateBuffer('collision_sweep_keys', 'read_write', words),
    sweepValues: privateBuffer('collision_sweep_values', 'read_write', words),
    /** A lista compactada de contatos (só geometria), escrita pela fase estreita e lida pelo solver. */
    contacts: privateBuffer('collision_contacts', 'read_write', contactList),
    contactsRead: privateBuffer('collision_contacts', 'read', contactList),
    contactCounter: privateBuffer('collision_contact_counter', 'read_write', {
        schema: AtomicAllocCounterSchema,
    }),
    /** Contatos de cada corpo no subpasso (a divisão de massa do solve). */
    contactBodies: privateBuffer('collision_contact_bodies', 'read_write', atomicWords),
});

const P = collisionPairResources;

/** A tabela dos pares de corpos que não colidem entre si: o endereço de um par. */
export const collisionPairExempt = wgslModule({
    name: 'collision_pair_exempt_table',
    source: collisionPairExemptSource,
    requires: [hashAddress],
});

/** O que as estruturas têm em comum: a classe do par, a margem do subpasso, a decisão do par e a gravação dele. */
const collisionPair = wgslModule({
    name: 'collision_pair',
    source: collisionPairSource,
    requires: [
        collisionIndexRead,
        collisionHull,
        positionBlock,
        stepClock,
        NONE.module,
        colliderResources.bodies,
        P.params,
        P.counts,
        P.list,
        collisionPairExempt,
        P.exemptRead,
    ],
    structs: [LCPSchema, CollisionPairParamsSchema, CollisionPairSchema],
});

/** Os pares candidatos pelo índice das formas, a maior margem do subpasso e os argumentos do despacho indireto. */
const collisionPairs = wgslModule({
    name: 'collision_pair_kernels',
    source: collisionPairsSource,
    requires: [collisionPair, collisionNear, WORKGROUP_SIZE.module, P.args],
});

/** A varredura e poda num eixo: as chaves e os pares. */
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

/** A maior margem de movimento do subpasso (uma invocação por forma), antes dos pares por qualquer estrutura. */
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

// ── A fase estreita entre formas (spec 046, R6) ───────────────────────────────────────────────────────────────────
// Um programa por classe de par, disparado pela lista da classe (despacho indireto); o plano e o colisor de superfície,
// por (forma, plano) e (forma, superfície). Todos gravam o mesmo registro de contato (só geometria).

/** O registro de contato: os candidatos de um par, a redução a quatro, a regra do contato previsto e a gravação. */
const collisionContact = wgslModule({
    name: 'collision_contact',
    source: collisionContactSource,
    requires: [
        collisionWorld,
        atomicAlloc,
        stepClock,
        NONE.module,
        P.params,
        P.contacts,
        P.contactCounter,
        P.contactBodies,
    ],
    structs: [CollisionPairParamsSchema, CollisionContactSchema],
});

/** O par de uma invocação da fase estreita: as duas formas no mundo e a margem do par. */
export const collisionNarrow = wgslModule({
    name: 'collision_narrow',
    source: collisionNarrowSource,
    requires: [collisionPair, collisionWorld, collisionContact, P.listRead, P.countsRead],
    structs: [CollisionPairSchema],
});

/** Eixos separadores entre poliedros, com a face recortada. */
const sat = wgslModule({
    name: 'sat',
    source: satSource,
    requires: [collisionWorld, collisionContact],
});

/** GJK e EPA sobre a função de suporte. */
export const gjk = wgslModule({ name: 'gjk', source: gjkSource, requires: [collisionWorld] });

/** Os pontos de amostra de uma forma (a superfície na fase estreita e no tempo de impacto). */
export const collisionSamples = wgslModule({
    name: 'collision_samples',
    source: collisionSamplesSource,
    requires: [collisionWorld, collisionNarrow, sat],
});

const narrow = (
    name: string,
    source: string,
    requires: Parameters<typeof wgslModule>[0]['requires'],
) =>
    wgslModule({
        name,
        source,
        requires: [collisionNarrow, WORKGROUP_SIZE.module, ...(requires ?? [])],
    });

const collisionNarrowAnalytic = narrow('collision_narrow_analytic', collisionNarrowAnalyticSource, [
    sat,
]);
const collisionNarrowSat = narrow('collision_narrow_sat', collisionNarrowSatSource, [sat]);
const collisionNarrowGjk = narrow('collision_narrow_gjk', collisionNarrowGjkSource, [gjk]);
const collisionNarrowSdf = narrow('collision_narrow_sdf', collisionNarrowSdfSource, [
    collisionSamples,
    colliderSet,
]);

/** A esfera contra qualquer forma (despacho indireto pela lista da classe). */
export const COLLISION_NARROW_POINT = compute(
    'collision_narrow_point',
    collisionNarrowAnalytic,
    'collision_narrow_point_main',
);

/** A cápsula contra qualquer forma. */
export const COLLISION_NARROW_SEGMENT = compute(
    'collision_narrow_segment',
    collisionNarrowAnalytic,
    'collision_narrow_segment_main',
);

/** O plano contra toda forma de corpo que se move (uma invocação por forma e plano). */
export const COLLISION_NARROW_PLANE = compute(
    'collision_narrow_plane',
    collisionNarrowAnalytic,
    'collision_narrow_plane_main',
);

/** Os poliedros, por eixos separadores. */
export const COLLISION_NARROW_SAT = compute(
    'collision_narrow_sat',
    collisionNarrowSat,
    'collision_narrow_sat_main',
);

/** Os convexos quaisquer, por GJK e EPA. */
export const COLLISION_NARROW_GJK = compute(
    'collision_narrow_gjk',
    collisionNarrowGjk,
    'collision_narrow_gjk_main',
);

/** O colisor de superfície contra toda forma de corpo que se move (uma invocação por forma e superfície). */
export const COLLISION_NARROW_SDF = compute(
    'collision_narrow_sdf',
    collisionNarrowSdf,
    'collision_narrow_sdf_main',
);

/** O corpo de malha contra cada plano (uma invocação por superfície e plano; spec 046, T076). */
export const COLLISION_NARROW_MESH_PLANE = compute(
    'collision_narrow_mesh_plane',
    collisionNarrowSdf,
    'collision_narrow_mesh_plane_main',
);

/** O corpo de malha contra as outras superfícies e corpos de malha (uma invocação por par de superfícies). */
export const COLLISION_NARROW_MESH_MESH = compute(
    'collision_narrow_mesh_mesh',
    collisionNarrowSdf,
    'collision_narrow_mesh_mesh_main',
);
