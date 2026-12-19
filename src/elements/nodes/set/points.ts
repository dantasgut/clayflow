import type { ExtensionParamValue } from '../../../scene/contracts/ExtensionParams';
import { SET_GROUP } from '../../../scene/graph/GraphFlow';
import { SetCountSchema } from '../../../scene/graph/SetCountSchema';
import {
    defineSetNode,
    setPointInput,
    type SetNodeContext,
    type SetNodeDefinition,
} from '../../../scene/graph/SetNode';
import type { Frame, IndirectBufferSpec, StorageBufferSpec } from '../../../scene/contracts/gpu';
import type { BindingSource } from '../../../scene/flows/FlowBinding';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { SpatialHashGrid } from '../../gpu/compute/SpatialHashGrid';
import { hashGridResources } from '../../gpu/compute/shaders';
import { withMixedAttributes } from './attributeShaders';
import { OriginTransfer } from './originTransfer';
import { Compaction } from '../../gpu/compute/Compaction';
import { CountToArgs } from '../../gpu/compute/CountToArgs';
import { AtomicAllocCounterSchema } from '../../gpu/compute/schemas';
import { fusedKernel } from './mesh';
import {
    DistributeParamsSchema,
    MESH,
    POINTS,
    RealizeParamsSchema,
    SetAcceptedParamsSchema,
    SpacedParamsSchema,
} from './schemas';
import {
    distributeDensity,
    distributeDensityTarget,
    setAccepted,
    setDistributeCount,
    setDistributePoints,
    setDistributePredicate,
    setRealize,
    setRealizeCount,
    setResources as R,
    setSpaced,
    setSpacedItems,
    setSpacedKeep,
    spacedResources,
} from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// Nós de conjunto de pontos (spec 031, US3): distribuição sobre uma malha por densidade (contagem decidida na GPU) e
// uma esfera por ponto.

/** Candidatos por triângulo de `set.distributeOnMesh` (inteiro ≥ 1). */
export function distributePerTriangle(
    values: Readonly<Record<string, ExtensionParamValue>>,
): number {
    return Math.max(1, Math.floor((values.per_triangle as number | undefined) ?? 1));
}

/** Resolução (segmentos ≥ 3, anéis ≥ 2) da esfera de `set.realizeInstances`. */
export function realizeResolution(
    values: Readonly<Record<string, ExtensionParamValue>>,
): [number, number] {
    return [
        Math.max(3, Math.floor((values.segments as number | undefined) ?? 8)),
        Math.max(2, Math.floor((values.rings as number | undefined) ?? 6)),
    ];
}

/**
 * `set.distributeOnMesh`: até `per_triangle` pontos (K, padrão 1) por triângulo da malha. O candidato (t, k) tem
 * posição baricêntrica uniforme na área pelo hash de (`seed`, t, 3k) e (`seed`, t, 3k + 1), normal e uv
 * interpolados, e é aceito quando o hash de (`seed`, t, 3k + 2) em [0, 1) fica abaixo da densidade — a entrada de
 * ponto `density` (grafo com `position`, `normal`, `uv` → `f32`, presa em [0, 1]; sem grafo: 1). Determinística: a
 * decisão só depende de (semente, t, k) e os aceitos são compactados de forma estável (flags + soma de prefixos), na
 * ordem (t, k) — nunca na ordem dos atômicos.
 *
 * Contagem da GPU: candidatos (triângulos · K) num registro próprio, compactação com a contagem da GPU, o total aceito
 * no registro `SetCount` dos pontos e `CountToArgs` — sem leitura de volta. Capacidade: triângulos · K.
 */
export const distributeOnMesh = defineDistribute(false);

/**
 * `set.distributeSpaced`: os pontos de `set.distributeOnMesh` (os mesmos candidatos e a mesma densidade), mantidos só
 * os que ficam a pelo menos `distance` (padrão 0,1) uns dos outros. A escolha é feita na GPU por rodadas sobre uma
 * grade de células de lado `distance`: cada candidato tem uma prioridade tirada do hash (`seed`, candidato); em cada
 * rodada, sai quem tem um vizinho que já ficou, e fica quem não tem vizinho por decidir com prioridade maior. São
 * `rounds` rodadas (padrão 16, arredondado para par); quem chega ao fim por decidir sai — a distância mínima vale
 * sempre. Determinística: o resultado não depende da ordem das invocações. Cada candidato examina até 512 vizinhos por
 * célula.
 */
export const distributeSpaced = defineDistribute(true);

/** A distância mínima e as rodadas (par, ≥ 2) de `set.distributeSpaced`. */
export function spacedValues(values: Readonly<Record<string, ExtensionParamValue>>): {
    distance: number;
    rounds: number;
} {
    const rounds = Math.max(2, Math.floor((values.rounds as number | undefined) ?? 16));
    return {
        distance: Math.max(0, (values.distance as number | undefined) ?? 0.1),
        rounds: rounds + (rounds % 2),
    };
}

/** Os dois nós que distribuem pontos numa malha: o simples e o com distância mínima. */
function defineDistribute(spaced: boolean): SetNodeDefinition {
    const name = spaced ? 'set.distributeSpaced' : 'set.distributeOnMesh';
    return defineSetNode({
        name,
        inputs: {
            mesh: MESH,
            density: setPointInput(
                distributeDensityTarget,
                distributeDensity,
                'distribute_density',
            ),
        },
        outputs: { points: POINTS },
        params: {
            per_triangle: { type: 'u32', default: 1 },
            seed: { type: 'u32', default: 0 },
            ...(spaced
                ? {
                      distance: { type: 'f32' as const, default: 0.1 },
                      rounds: { type: 'u32' as const, default: 16 },
                  }
                : {}),
        },
        capacity: (c) => ({
            'points.points': c.input('mesh', 'triangles') * distributePerTriangle(c.values),
        }),
        counts: { 'points.points': 'gpu' },
        attributes: { remaps: ['points'] },
        create: (c) => {
            const k = new SetNodeKernels(c, DistributeParamsSchema);
            const vin = c.input('mesh', 'vertices');
            const tin = c.input('mesh', 'triangles');
            const out = c.output('points', 'points');
            const candidates = out.capacity;
            // Registro 0: os candidatos; registro 1 (só com a distância mínima): os aceitos pela densidade.
            const records = k.records('candidates', (spaced ? 2 : 1) * SetCountSchema.stride);
            const list = k.storage('list', candidates * 4);
            const counter = k.storage('accepted', AtomicAllocCounterSchema.stride);
            const acceptedParams = k.uniform('accepted_params', SetAcceptedParamsSchema);
            const fused = fusedKernel(
                setDistributePredicate,
                distributeDensity,
                c.point('density'),
            );
            // A regra da densidade lê os atributos por ponto da malha, interpolados no candidato (spec 049).
            const mixed = withMixedAttributes(fused.shader, c, 'mesh');
            const sample: (readonly [WgslResource, BindingSource])[] = [
                [R.distribute, k.params],
                [R.verticesIn, vin.buffer],
                [R.trianglesIn, tin.buffer],
            ];
            const compaction = new Compaction(c.work, {
                discriminator: `${c.id}:compact`,
                predicate: mixed.shader,
                capacity: candidates,
                stable: true,
                inputCapacity: candidates,
                bindings: new Map([...fused.bindings, ...mixed.bindings, ...sample]),
            });
            compaction.prepare(list, counter, 1, records);
            const args = new CountToArgs(c.work, { discriminator: `${c.id}:args` });
            args.prepare(records, 3);
            args.prepare(c.counts, 3);
            k.kernel('candidates', setDistributeCount, 'distribute_candidates_main', [
                [R.distribute, k.params],
                [R.countsWrite, c.counts],
                [R.distributeRecords, records],
            ]);
            // O total aceito pela densidade: a contagem dos pontos, ou (com a distância mínima) o registro 1 próprio.
            k.kernel('accepted', setAccepted, 'set_accepted_main', [
                [R.acceptedParams, acceptedParams],
                [R.accepted, counter],
                [R.countsWrite, spaced ? records : c.counts],
            ]);
            const spacing = spaced
                ? spacingOf(c, k, { candidates, records, list, sample })
                : undefined;
            // Os atributos por ponto da malha seguem para os pontos, pelos pesos do candidato.
            const transfer = new OriginTransfer(c, k, 'points', ['mesh'], POINTS.domains);
            const points = transfer.bind(setDistributePoints, 'point');
            k.kernel('points', points.shader, 'distribute_points_main', [
                ...sample,
                ...points.bindings,
                [R.countsRead, c.counts],
                [R.distributeList, spacing?.kept ?? list],
                [R.pointsOut, out.buffer],
            ]);
            return {
                update: () => {
                    const values = c.values();
                    const seed = Math.floor((values.seed as number | undefined) ?? 0) >>> 0;
                    k.write({
                        triangles_slot: tin.slot,
                        points_slot: out.slot,
                        per_triangle: distributePerTriangle(values),
                        seed,
                        triangle_capacity: tin.capacity,
                    });
                    k.writeTo(
                        acceptedParams,
                        SetAcceptedParamsSchema,
                        spaced
                            ? { slot: 1, capacity: candidates }
                            : { slot: out.slot, capacity: out.capacity },
                    );
                    spacing?.update(seed, out);
                    transfer.update();
                },
                record: (frame) => {
                    k.single(frame, `${name}.candidates`, 'candidates');
                    args.record(frame, { counts: records, index: 0, workgroupSize: SET_GROUP });
                    compaction.record(frame, {
                        count: { counts: records, index: 0 },
                        out: list,
                        counter,
                    });
                    k.single(frame, `${name}.accepted`, 'accepted');
                    if (spacing !== undefined) {
                        args.record(frame, { counts: records, index: 1, workgroupSize: SET_GROUP });
                        spacing.record(frame);
                    }
                    args.record(frame, {
                        counts: c.counts,
                        index: out.slot,
                        workgroupSize: SET_GROUP,
                    });
                    k.indirect(frame, `${name}.points`, 'points', out.slot);
                    transfer.record(frame, name);
                },
                dispose: () => {
                    spacing?.dispose();
                    compaction.destroy();
                    args.destroy();
                    k.dispose();
                },
            };
        },
    });
}

/**
 * A etapa da distância mínima de `set.distributeSpaced`: os lugares dos aceitos na grade de células, as rodadas e a
 * compactação final dos que ficam (`kept`: os candidatos, em ordem), com a contagem deles no registro dos pontos.
 */
function spacingOf(
    c: SetNodeContext,
    k: SetNodeKernels,
    o: {
        readonly candidates: number;
        readonly records: IndirectBufferSpec;
        readonly list: StorageBufferSpec;
        readonly sample: readonly (readonly [WgslResource, BindingSource])[];
    },
) {
    const S = spacedResources;
    const params = k.uniform('spaced', SpacedParamsSchema);
    const items = k.storage('spaced_items', o.candidates * 16);
    const stateA = k.storage('spaced_state_a', o.candidates * 4);
    const stateB = k.storage('spaced_state_b', o.candidates * 4);
    const kept = k.storage('spaced_kept', o.candidates * 4);
    const counter = k.storage('spaced_accepted', AtomicAllocCounterSchema.stride);
    const acceptedParams = k.uniform('spaced_accepted_params', SetAcceptedParamsSchema);
    const grid = new SpatialHashGrid(c.work, {
        discriminator: `${c.id}:grid`,
        label: 'set.distributeSpaced.grid',
    });
    grid.prepare(items, o.candidates, 0.1);
    k.kernel('spaced_items', setSpacedItems, 'spaced_items_main', [
        ...o.sample,
        [S.params, params],
        [S.records, o.records],
        [S.list, o.list],
        [S.itemsOut, items],
    ]);
    const round = (from: StorageBufferSpec, to: StorageBufferSpec) =>
        [
            [S.params, params],
            [hashGridResources.grid, grid.params],
            [S.records, o.records],
            [S.list, o.list],
            [S.items, items],
            [S.cellStart, grid.cellStart],
            [S.cellCount, grid.cellCount],
            [S.cellItems, grid.cellItems],
            [S.stateIn, from],
            [S.stateOut, to],
        ] as const;
    k.kernel('spaced_round_ab', setSpaced, 'spaced_round_main', round(stateA, stateB));
    k.kernel('spaced_round_ba', setSpaced, 'spaced_round_main', round(stateB, stateA));
    const compaction = new Compaction(c.work, {
        discriminator: `${c.id}:spaced_compact`,
        predicate: setSpacedKeep,
        capacity: o.candidates,
        stable: true,
        inputCapacity: o.candidates,
        bindings: new Map([
            [S.stateIn, stateA],
            [S.list, o.list],
        ]),
    });
    compaction.prepare(kept, counter, 1, o.records);
    k.kernel('spaced_accepted', setAccepted, 'set_accepted_main', [
        [R.acceptedParams, acceptedParams],
        [R.accepted, counter],
        [R.countsWrite, c.counts],
    ]);
    let rounds = 16;
    return {
        kept,
        update: (seed: number, out: { slot: number; capacity: number }) => {
            const values = spacedValues(c.values());
            rounds = values.rounds;
            k.writeTo(params, SpacedParamsSchema, {
                distance: values.distance,
                seed,
                capacity: o.candidates,
            });
            k.writeTo(acceptedParams, SetAcceptedParamsSchema, {
                slot: out.slot,
                capacity: out.capacity,
            });
            // O lado da célula é a distância: os vizinhos a menos dela estão nas 27 células em volta.
            grid.prepare(items, o.candidates, Math.max(values.distance, 1e-4));
        },
        record: (frame: Frame) => {
            frame.clear(stateA);
            k.direct(frame, 'set.distributeSpaced.items', 'spaced_items', o.candidates);
            grid.record(frame);
            for (let r = 0; r < rounds; r += 2) {
                k.direct(frame, 'set.distributeSpaced.round', 'spaced_round_ab', o.candidates);
                k.direct(frame, 'set.distributeSpaced.round', 'spaced_round_ba', o.candidates);
            }
            compaction.record(frame, {
                count: { counts: o.records, index: 1 },
                out: kept,
                counter,
            });
            k.single(frame, 'set.distributeSpaced.kept', 'spaced_accepted');
        },
        dispose: () => {
            compaction.destroy();
            grid.destroy();
        },
    };
}

/**
 * Tabela de senos e cossenos da esfera de `set.realizeInstances` (a da GPU, em f32): `rings + 1` pares
 * (sen θ, cos θ), θ = π·r/rings, seguidos de `segments + 1` pares (cos φ, sen φ), φ = 2π·s/segments.
 */
export function realizeTable(segments: number, rings: number): Float32Array {
    const out = new Float32Array(2 * (rings + 1 + segments + 1));
    for (let r = 0; r <= rings; r++) {
        const theta = (Math.PI * r) / rings;
        out[2 * r] = Math.sin(theta);
        out[2 * r + 1] = Math.cos(theta);
    }
    for (let s = 0; s <= segments; s++) {
        const phi = (2 * Math.PI * s) / segments;
        out[2 * (rings + 1 + s)] = Math.cos(phi);
        out[2 * (rings + 1 + s) + 1] = Math.sin(phi);
    }
    return out;
}

/**
 * `set.realizeInstances`: uma esfera UV de raio `radius` (padrão 0,05) por ponto — `segments` (≥ 3, padrão 8) por
 * `rings` (≥ 2, padrão 6): (segments + 1)(rings + 1) vértices com normal radial e uv, 2·segments·rings triângulos
 * anti-horários vistos de fora (os dos polos degenerados). Contagem da GPU, derivada da dos pontos no próprio fluxo.
 */
export const realizeInstances = defineSetNode({
    name: 'set.realizeInstances',
    inputs: { points: POINTS },
    outputs: { mesh: MESH },
    params: {
        radius: { type: 'f32', default: 0.05 },
        segments: { type: 'u32', default: 8 },
        rings: { type: 'u32', default: 6 },
    },
    capacity: (c) => {
        const [segments, rings] = realizeResolution(c.values);
        const points = c.input('points', 'points');
        return {
            'mesh.vertices': points * (segments + 1) * (rings + 1),
            'mesh.triangles': points * 2 * segments * rings,
        };
    },
    counts: { 'mesh.vertices': 'gpu', 'mesh.triangles': 'gpu' },
    create: (c) => {
        const k = new SetNodeKernels(c, RealizeParamsSchema);
        const pin = c.input('points', 'points');
        const vout = c.output('mesh', 'vertices');
        const tout = c.output('mesh', 'triangles');
        const [segments, rings] = realizeResolution(c.values());
        const table = k.constant('table', realizeTable(segments, rings));
        const args = new CountToArgs(c.work, { discriminator: `${c.id}:args` });
        args.prepare(c.counts, 2);
        k.kernel('count', setRealizeCount, 'realize_count_main', [
            [R.realize, k.params],
            [R.countsWrite, c.counts],
        ]);
        k.kernel('vertices', setRealize, 'realize_vertices_main', [
            [R.realize, k.params],
            [R.countsRead, c.counts],
            [R.realizeTable, table],
            [R.pointsIn, pin.buffer],
            [R.verticesOut, vout.buffer],
        ]);
        k.kernel('triangles', setRealize, 'realize_triangles_main', [
            [R.realize, k.params],
            [R.countsRead, c.counts],
            [R.trianglesOut, tout.buffer],
        ]);
        return {
            update: () => {
                const values = c.values();
                k.write({
                    points_slot: pin.slot,
                    vertices_slot: vout.slot,
                    triangles_slot: tout.slot,
                    segments,
                    rings,
                    radius: values.radius ?? 0.05,
                    vertex_capacity: vout.capacity,
                    triangle_capacity: tout.capacity,
                });
            },
            record: (frame) => {
                k.single(frame, 'set.realizeInstances.count', 'count');
                args.record(frame, {
                    counts: c.counts,
                    index: vout.slot,
                    workgroupSize: SET_GROUP,
                });
                args.record(frame, {
                    counts: c.counts,
                    index: tout.slot,
                    workgroupSize: SET_GROUP,
                });
                k.indirect(frame, 'set.realizeInstances.vertices', 'vertices', vout.slot);
                k.indirect(frame, 'set.realizeInstances.triangles', 'triangles', tout.slot);
            },
            dispose: () => {
                args.destroy();
                k.dispose();
            },
        };
    },
});
