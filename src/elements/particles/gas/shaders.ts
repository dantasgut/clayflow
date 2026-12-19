import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { instantiateModule } from '../../../scene/shaders/instantiate';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import {
    wgslResource,
    type WgslResource,
    type WgslResourceType,
} from '../../../scene/shaders/WgslResource';
import { brickCommon, brickInsert, brickTable, type BrickTable } from '../../gpu/shaders/bricks';
import { colliderSet, positionBlock } from '../../gpu/shaders/math';
import { stepClock } from '../../gpu/shaders/stepClock';
import { timeResource } from '../../scene/resources';
import { SetCountSchema } from '../../../scene/graph/SetCountSchema';
import { particlePoolResource } from '../../material/renderResources';
import { depositWords, particleDepositResources } from '../deposit/shaders';
import { PARTICLE_ALIVE } from '../shaders';
import gasAdvectSource from '../../gpu/wgsl/gas/gas_advect.wgsl?raw';
import gasCommonSource from '../../gpu/wgsl/gas/gas_common.wgsl?raw';
import gasDepositSource from '../../gpu/wgsl/gas/gas_deposit.wgsl?raw';
import gasContentSource from '../../gpu/wgsl/gas/gas_content.wgsl?raw';
import gasFogSource from '../../gpu/wgsl/gas/gas_fog.wgsl?raw';
import gasForcesSource from '../../gpu/wgsl/gas/gas_forces.wgsl?raw';
import gasGridSource from '../../gpu/wgsl/gas/gas_grid.wgsl?raw';
import gasNearSource from '../../gpu/wgsl/gas/gas_near.wgsl?raw';
import gasLinksSource from '../../gpu/wgsl/gas/gas_links.wgsl?raw';
import gasMarkSource from '../../gpu/wgsl/gas/gas_mark.wgsl?raw';
import gasObstaclesSource from '../../gpu/wgsl/gas/gas_obstacles.wgsl?raw';
import gasPressureSource from '../../gpu/wgsl/gas/gas_pressure.wgsl?raw';
import gasSampleSource from '../../gpu/wgsl/gas/gas_sample.wgsl?raw';
import gasTableLiveSource from '../../gpu/wgsl/gas/gas_table_live.wgsl?raw';
import { GasVolumeSchema } from './schemas';

// Módulos do gás em grade (spec 047, fase E): a tabela de blocos (a comum às grades esparsas, em três vistas das fatias
// do canal temporal — a do passo em leitura, a anterior e a do passo em escrita atômica), a amostra do estado e os
// programas do passo. Os recursos são de cada `GasVolume`, ligados pelo estágio (`provider: 'private'`).

const u32s: WgslResourceType = { wgsl: 'u32', array: true };
const f32s: WgslResourceType = { wgsl: 'f32', array: true };
const atomics: WgslResourceType = { wgsl: 'atomic<u32>', array: true };

const priv = (name: string, access: 'read' | 'read_write', type: WgslResourceType): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: 'private',
    });

/** Recursos de um volume de gás. */
export const gasResources = Object.freeze({
    params: wgslResource({
        name: 'gas',
        binding: { uniform: true },
        type: { schema: GasVolumeSchema },
        frequency: 'stage',
        provider: 'private',
    }),
    /** A tabela de blocos: a fatia do passo (leitura), a anterior e a do passo na escrita (atômicos). */
    table: priv('gas_table', 'read', u32s),
    tablePrev: priv('gas_table_prev', 'read', u32s),
    tableLive: priv('gas_table_live', 'read_write', atomics),
    /** O estado: a fatia do passo (escrita), a mesma em leitura e a anterior. */
    state: priv('gas_state', 'read_write', f32s),
    stateRead: priv('gas_state_read', 'read', f32s),
    statePrev: priv('gas_state_prev', 'read', f32s),
    /** As fontes que o depósito das partículas deixou (somas em ponto fixo). */
    sources: priv('gas_sources', 'read_write', atomics),
    /** A vizinhança dos blocos do passo e o trabalho dele. */
    links: priv('gas_links', 'read', u32s),
    linksWrite: priv('gas_links', 'read_write', u32s),
    work: priv('gas_work', 'read_write', f32s),
    /** O trabalho do passo em palavras inteiras atômicas: as somas do transporte conservativo (a advecção). */
    carry: priv('gas_carry', 'read_write', atomics),
    /**
     * Os voxels que os passes do passo percorrem (um registro `SetCount` cada: os dos blocos do passo e os do maior
     * entre o passo e a fatia anterior), convertidos em despachos pelo `CountToArgs`.
     */
    countNow: priv('gas_count_now', 'read_write', { schema: SetCountSchema, array: true }),
    countAll: priv('gas_count_all', 'read_write', { schema: SetCountSchema, array: true }),
    /** As medidas do passo (a soma da densidade, a divergência que sobrou, a maior velocidade). */
    stats: priv('gas_stats', 'read_write', atomics),
    /** A grade do `FogVolume` do gás (a imagem). */
    fogGrid: priv('gas_fog_grid', 'read_write', f32s),
});

const R = gasResources;

/** O formato da grade do gás: as constantes, o lado do voxel, o tempo do passo, a caixa. */
export const gasCommon = wgslModule({
    name: 'gas_common',
    source: gasCommonSource,
    requires: [R.params, timeResource, brickCommon, positionBlock],
});

/** A tabela de blocos de uma fatia em leitura (`suffix`: `_gas`, a do passo; `_gas_prev`, a anterior). */
const readTable = (suffix: string, table: WgslResource): BrickTable =>
    brickTable({
        suffix,
        layout: wgslModule({
            name: `gas_layout${suffix}`,
            source: `fn brick_layout${suffix}() -> BrickLayout {
    return gas_table_layout();
}`,
            requires: [gasCommon],
        }),
        load: wgslModule({
            name: `gas_load${suffix}`,
            source: `fn brick_load${suffix}(w: u32) -> u32 {
    return ${table.name}[w];
}`,
            requires: [table],
        }),
    });

/** A tabela do passo e a anterior, em leitura. */
export const gasBricks = readTable('_gas', R.table);
const gasBricksPrev = readTable('_gas_prev', R.tablePrev);

const gasTableLive = wgslModule({
    name: 'gas_table_live_access',
    source: gasTableLiveSource,
    requires: [brickCommon, gasCommon, R.tableLive],
});

/** A tabela do passo na escrita: a leitura pela vista atômica e a inserção de blocos. */
export const gasBricksLive = brickTable({
    suffix: '_gas_live',
    layout: gasTableLive,
    load: gasTableLive,
});
export const gasBricksInsert = brickInsert({
    suffix: '_gas_live',
    layout: gasTableLive,
    atomic: gasTableLive,
});

const sampleCode = wgslModule({
    name: 'gas_sample',
    source: gasSampleSource,
    requires: [NONE.module, brickCommon, gasCommon],
});

/** A amostra trilinear do estado de uma fatia: a busca de blocos dela e a leitura das palavras do estado. */
const sampleOf = (suffix: string, lookup: WgslModule, state: WgslResource): WgslModule =>
    instantiateModule(sampleCode, suffix, {
        names: ['brick_find', 'gas_word'],
        requires: [
            NONE.module,
            brickCommon,
            gasCommon,
            lookup,
            wgslModule({
                name: `gas_word${suffix}`,
                source: `fn gas_word${suffix}(i: u32) -> f32 {
    return ${state.name}[i];
}`,
                requires: [state],
            }),
        ],
    });

/** A amostra do estado do passo (quem lê o gás fora do passo: a imagem, o campo de força). */
export const gasSample = sampleOf('_gas', gasBricks.lookup, R.stateRead);

/** Os vizinhos de um voxel pelos blocos em volta. */
const gasNear = wgslModule({
    name: 'gas_near',
    source: gasNearSource,
    requires: [NONE.module, brickCommon, R.links],
});

/** Os voxels dos blocos do passo e os vizinhos deles. */
const gasGrid = wgslModule({
    name: 'gas_grid',
    source: gasGridSource,
    requires: [WORKGROUP_SIZE.module, gasCommon, gasNear, R.table],
});

/** A tabela do passo: a limpeza e os blocos que entram (os com conteúdo da fatia anterior e os vizinhos). */
export const gasMark = wgslModule({
    name: 'gas_mark',
    source: gasMarkSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        gasCommon,
        gasBricksLive.layout,
        gasBricksInsert,
        gasBricksPrev.lookup,
        R.tablePrev,
        R.tableLive,
        R.stats,
    ],
});

/** A vizinhança dos blocos do passo. */
export const gasLinks = wgslModule({
    name: 'gas_links_kernel',
    source: gasLinksSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        gasCommon,
        gasBricks.lookup,
        gasBricksPrev.lookup,
        R.table,
        R.linksWrite,
        R.countNow,
        R.countAll,
    ],
    structs: [SetCountSchema],
});

/** A advecção, com as fontes e a dissipação. */
export const gasAdvect = wgslModule({
    name: 'gas_advect',
    source: gasAdvectSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        gasCommon,
        gasGrid,
        gasBricks.lookup,
        gasBricksPrev.lookup,
        R.tablePrev,
        R.statePrev,
        R.state,
        R.sources,
        R.carry,
    ],
});

/** O empuxo e o confinamento de vórtices. */
export const gasForces = wgslModule({
    name: 'gas_forces',
    source: gasForcesSource,
    requires: [WORKGROUP_SIZE.module, NONE.module, gasCommon, gasGrid, R.state, R.work],
});

/** Os obstáculos: as células sólidas e a velocidade dos colisores nas faces delas. */
export const gasObstacles = wgslModule({
    name: 'gas_obstacles',
    source: gasObstaclesSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        gasCommon,
        gasGrid,
        colliderSet,
        stepClock,
        positionBlock,
        R.state,
        R.work,
    ],
});

/** A divergência, as iterações da pressão e a projeção. */
export const gasPressure = wgslModule({
    name: 'gas_pressure',
    source: gasPressureSource,
    requires: [WORKGROUP_SIZE.module, NONE.module, gasCommon, gasGrid, R.state, R.work],
});

/** O conteúdo de cada bloco no fim do passo e as medidas dele. */
export const gasContent = wgslModule({
    name: 'gas_content',
    source: gasContentSource,
    requires: [
        WORKGROUP_SIZE.module,
        NONE.module,
        gasCommon,
        gasNear,
        gasBricksLive.layout,
        R.tableLive,
        R.stateRead,
        R.work,
        R.stats,
    ],
});

/** A imagem: a grade do `FogVolume` pelo estado do passo. */
export const gasFog = wgslModule({
    name: 'gas_fog',
    source: gasFogSource,
    requires: [WORKGROUP_SIZE.module, gasCommon, gasSample, R.fogGrid],
});

const gasDeposits = new WeakMap<WgslModule, WgslModule>();

/**
 * O depósito das partículas de um sistema num volume de gás (spec 047, T060; `gas_deposit.wgsl`). `look`: o módulo do
 * desenho do layout dos atributos do sistema (a temperatura de cada partícula). Memorizado por módulo.
 */
export function gasDepositOf(look: WgslModule): WgslModule {
    let out = gasDeposits.get(look);
    if (out === undefined) {
        out = wgslModule({
            name: `gas_deposit:${look.name}`,
            source: gasDepositSource,
            requires: [
                NONE.module,
                WORKGROUP_SIZE.module,
                PARTICLE_ALIVE.module,
                particlePoolResource,
                depositWords,
                particleDepositResources.life,
                look,
                gasCommon,
                gasBricksLive.lookup,
                gasBricksInsert,
                R.tableLive,
                R.state,
                R.sources,
            ],
        });
        gasDeposits.set(look, out);
    }
    return out;
}
