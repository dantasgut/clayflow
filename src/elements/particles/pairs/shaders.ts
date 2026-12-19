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
import { constants, random } from '../../gpu/shaders/math';
import { nsTableCell } from '../../gpu/shaders/neighborSearch';
import pairBuiltinSource from '../../gpu/wgsl/kernels/pair_builtin.wgsl?raw';
import pairDriftSource from '../../gpu/wgsl/kernels/pair_drift.wgsl?raw';
import pairForceFnReadySource from '../../gpu/wgsl/kernels/pair_force_fn_ready.wgsl?raw';
import pairForcePointTypesSource from '../../gpu/wgsl/kernels/pair_force_point_types.wgsl?raw';
import pairForcesSource from '../../gpu/wgsl/kernels/pair_forces.wgsl?raw';
import pairKickSource from '../../gpu/wgsl/kernels/pair_kick.wgsl?raw';
import pairThermostatSource from '../../gpu/wgsl/kernels/pair_thermostat.wgsl?raw';
import {
    PAIR_KIND,
    PAIR_SPECIES_LIMIT,
    PairEntrySchema,
    PairParamsSchema,
    PairParticleSchema,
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
});

const R = pairResources;

/** Os tipos de interação da linha da tabela (os bits de `PairEntry.ids.x`). */
const kinds = [
    sharedConstant('PAIR_KIND_LENNARD_JONES', PAIR_KIND.lennardJones, 'u32'),
    sharedConstant('PAIR_KIND_COULOMB', PAIR_KIND.coulomb, 'u32'),
    sharedConstant('PAIR_KIND_HEAT', PAIR_KIND.heat, 'u32'),
    sharedConstant('PAIR_KIND_CUSTOM', PAIR_KIND.custom, 'u32'),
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
