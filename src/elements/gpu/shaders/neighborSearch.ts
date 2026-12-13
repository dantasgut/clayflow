import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResourceType } from '../../../scene/shaders/WgslResource';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import gridCellsTableSource from '../compute/wgsl/grid_cells_table.wgsl?raw';
import gridGatherSource from '../compute/wgsl/grid_gather.wgsl?raw';
import gridNeighborsSource from '../compute/wgsl/grid_neighbors.wgsl?raw';
import gridTableCellSource from '../compute/wgsl/grid_table_cell.wgsl?raw';
import { NsSimParamsSchema } from '../../gpu/schemas';
import { gridKernels, hashGridResources, poolLive } from '../compute/shaders';
import { GridOverflowSchema } from '../compute/schemas';

// A grade de pontos por tabela periódica e as etapas da lista de vizinhos (spec 046, R5): a contagem, o espalhamento e
// a ordenação são os kernels genéricos da grade (`gridKernels`) com a função de célula da tabela; aqui ficam essa
// função, a cópia das posições na ordem por célula e a busca. Recursos (spec 031): privados de quem monta a grade
// (`SpatialHashGrid`), na frequência `stage`.

const u32s: WgslResourceType = { wgsl: 'u32', array: true };
const stage = (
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

export const neighborResources = Object.freeze({
    params: wgslResource({
        name: 'ns_params',
        binding: { uniform: true },
        type: { schema: NsSimParamsSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    /** Os registros do pool de partículas como `f32` (a posição nos três primeiros de cada registro). */
    particles: stage('particle_data', 'read', { wgsl: 'f32', array: true }),
    live: stage('live', 'read', u32s),
    /** Os índices das partículas agrupados por célula (os itens da grade), lidos por quem consulta. */
    sortedParticlesRead: stage('sorted_particles', 'read', u32s),
    /** O início e a contagem de cada célula (os mesmos recursos da ordenação genérica). */
    cellStart: hashGridResources.starts,
    cellCountRead: hashGridResources.countsRead,
    sortedPositions: stage('sorted_positions', 'read_write', { wgsl: 'vec4f', array: true }),
    sortedPositionsRead: stage('sorted_positions', 'read', { wgsl: 'vec4f', array: true }),
    neighborList: stage('neighbor_list', 'read_write', u32s),
    neighborCount: stage('neighbor_count', 'read_write', u32s),
    order: stage('ns_order', 'read_write', u32s),
    orderRead: stage('ns_order', 'read', u32s),
    /** O estouro dos tetos (o mesmo recurso da ordenação). */
    overflow: hashGridResources.overflow,
});
const R = neighborResources;

/** A célula da tabela periódica de uma coordenada da grade do domínio (`ns_table_cell`). */
export const nsTableCell = wgslModule({
    name: 'ns_table_cell',
    source: gridTableCellSource,
    requires: [NONE.module],
});

/** A função da célula por tabela periódica: os registros de um pool de partículas, com o bitset de vivos. */
const gridCellsTable = wgslModule({
    name: 'grid_cells_table',
    source: gridCellsTableSource,
    requires: [poolLive, nsTableCell, NONE.module, R.params, R.particles, R.live],
    structs: [NsSimParamsSchema],
});

/** Os kernels da grade por tabela periódica. */
export const tableGridKernels = gridKernels('table', gridCellsTable);

/** As posições e a ordem por célula, um thread por posto (depois da ordenação). */
export const gridGather = wgslModule({
    name: 'grid_gather',
    source: gridGatherSource,
    requires: [
        WORKGROUP_SIZE.module,
        R.params,
        R.cellStart,
        R.cellCountRead,
        R.sortedParticlesRead,
        R.particles,
        R.sortedPositions,
        R.order,
    ],
    structs: [NsSimParamsSchema],
});

/** A lista de vizinhos de cada partícula. */
export const gridNeighbors = wgslModule({
    name: 'grid_neighbors',
    source: gridNeighborsSource,
    requires: [
        poolLive,
        nsTableCell,
        WORKGROUP_SIZE.module,
        R.params,
        R.particles,
        R.cellStart,
        R.cellCountRead,
        R.sortedParticlesRead,
        R.neighborList,
        R.neighborCount,
        R.live,
        R.sortedPositionsRead,
        R.orderRead,
        R.overflow,
    ],
    structs: [NsSimParamsSchema, GridOverflowSchema],
});
