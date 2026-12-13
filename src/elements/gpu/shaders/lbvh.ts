import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import {
    wgslResource,
    type WgslResource,
    type WgslResourceType,
} from '../../../scene/shaders/WgslResource';
import { RayBuildParamsSchema } from '../../raytrace/schemas';
import rayCommonSource from '../wgsl/raytrace/ray_common.wgsl?raw';
import rayLbvhSource from '../wgsl/raytrace/ray_lbvh.wgsl?raw';
import rayMortonSource from '../wgsl/raytrace/ray_morton.wgsl?raw';
import rayReduceSource from '../wgsl/raytrace/ray_reduce.wgsl?raw';
import rayRefitSource from '../wgsl/raytrace/ray_refit.wgsl?raw';

// O construtor de árvore de volumes (LBVH; spec 033, R1) — um só no motor (spec 046, R4): das caixas das primitivas
// (`ray_aabbs`) e da caixa do conjunto saem os códigos de Morton, a hierarquia (nós internos e folhas) e as caixas de
// baixo para cima. Quem constrói liga os temporários (privados) e diz onde ficam os nós: a estrutura de raios, no pool
// dela; a cena de colisão, num buffer do trabalho do solver.

/** Constantes, Morton, ordem de floats, o nó da hierarquia e as interseções de raio. */
export const rayCommon = wgslModule({
    name: 'ray_common',
    source: rayCommonSource,
    requires: [NONE.module],
});

const priv = (name: string, access: 'read' | 'read_write', type: WgslResourceType): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: 'private',
    });

const words = { wgsl: 'u32', array: true } as const;
const atomicWords = { wgsl: 'atomic<u32>', array: true } as const;

/**
 * Os recursos da construção de uma hierarquia (privados de quem constrói): os parâmetros (uma região por hierarquia,
 * offset dinâmico) e os temporários — as caixas das primitivas, a caixa do conjunto, as chaves e os valores da
 * ordenação, os pais, os contadores e as caixas da subida.
 */
export const lbvhResources = Object.freeze({
    build: wgslResource({
        name: 'build',
        binding: { uniform: true },
        type: { schema: RayBuildParamsSchema },
        frequency: 'draw',
        provider: 'private',
    }),
    aabbs: priv('ray_aabbs', 'read_write', { wgsl: 'vec4f', array: true }),
    aabbsRead: priv('ray_aabbs', 'read', { wgsl: 'vec4f', array: true }),
    bounds: priv('ray_bounds', 'read_write', atomicWords),
    boundsRead: priv('ray_bounds', 'read', words),
    keys: priv('ray_keys', 'read_write', words),
    keysRead: priv('ray_keys', 'read', words),
    values: priv('ray_values', 'read_write', words),
    valuesRead: priv('ray_values', 'read', words),
    parents: priv('ray_parents', 'read_write', words),
    parentsRead: priv('ray_parents', 'read', words),
    counters: priv('ray_counters', 'read_write', atomicWords),
    boxes: priv('ray_boxes', 'read_write', atomicWords),
});

const B = lbvhResources;

/** Caixa do conjunto reduzida no grupo de trabalho. */
export const rayReduce = wgslModule({
    name: 'ray_build_reduce',
    source: rayReduceSource,
    requires: [WORKGROUP_SIZE.module, rayCommon, B.build, B.bounds],
});

/** Códigos de Morton das primitivas. */
export const rayMorton = wgslModule({
    name: 'ray_build_morton',
    source: rayMortonSource,
    requires: [
        WORKGROUP_SIZE.module,
        rayCommon,
        B.build,
        B.aabbsRead,
        B.boundsRead,
        B.keys,
        B.values,
    ],
});

/**
 * A hierarquia (nós internos e folhas) e as caixas de baixo para cima, gravadas nos nós de `nodes` (o recurso
 * `ray_bvh_out` de quem constrói: um pool, ou um buffer privado). `variant` distingue os módulos de cada destino.
 */
export function lbvhModules(
    nodes: WgslResource,
    variant = '',
): { readonly lbvh: WgslModule; readonly refit: WgslModule } {
    return {
        lbvh: wgslModule({
            name: `ray_build_lbvh${variant}`,
            source: rayLbvhSource,
            requires: [
                WORKGROUP_SIZE.module,
                rayCommon,
                B.build,
                B.keysRead,
                B.valuesRead,
                nodes,
                B.parents,
            ],
        }),
        refit: wgslModule({
            name: `ray_build_refit${variant}`,
            source: rayRefitSource,
            requires: [
                WORKGROUP_SIZE.module,
                rayCommon,
                B.build,
                B.aabbsRead,
                nodes,
                B.parentsRead,
                B.counters,
                B.boxes,
            ],
        }),
    };
}
