import type { BindingSource } from '../../../scene/flows/FlowBinding';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { SET_GROUP } from '../../../scene/graph/GraphFlow';
import { defineSetNode, type SetNodeDefinition } from '../../../scene/graph/SetNode';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import { InstanceWorldSchema } from '../../geometry/GraphInstances';
import { Compaction } from '../../gpu/compute/Compaction';
import { CountToArgs } from '../../gpu/compute/CountToArgs';
import { AtomicAllocCounterSchema } from '../../gpu/compute/schemas';
import { setCount } from '../../gpu/compute/shaders';
import { xformTrs } from '../../gpu/shaders/math';
import instancesKeepSource from '../../gpu/wgsl/nodes/set/set_instances_keep.wgsl?raw';
import instancesOutputSource from '../../gpu/wgsl/nodes/set/set_instances_output.wgsl?raw';
import { INSTANCES, SetAcceptedParamsSchema, SetInstanceSchema } from './schemas';
import { setAccepted, setCommon, setResources as R } from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// A saída das cópias (spec 049, US3): para cada peça, a lista das matrizes das cópias dela e o registro de desenho com a
// quantidade, no `GraphInstances` alvo. Nada volta à CPU.

/** Parâmetros de `set.instancesOutput` por peça: o número da peça, a capacidade por peça e o registro dela. */
export const InstancesOutputParamsSchema = new StructSchema(
    'InstancesOutputParams',
    { piece: FieldType.u32, capacity: FieldType.u32, draw_slot: FieldType.u32 },
    { addressSpace: 'uniform' },
);

const params = wgslResource({
    name: 'instances_output',
    binding: { uniform: true },
    type: { schema: InstancesOutputParamsSchema },
    frequency: 'stage',
    provider: 'private',
});
const list = wgslResource({
    name: 'instances_list',
    binding: { storage: 'read' },
    type: { wgsl: 'u32', array: true },
    frequency: 'stage',
    provider: 'private',
});
const worlds = wgslResource({
    name: 'instances_worlds',
    binding: { storage: 'read_write' },
    type: { schema: InstanceWorldSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

const outputModule = wgslModule({
    name: 'set_instances_output',
    source: instancesOutputSource,
    requires: [setCommon, setCount, xformTrs, params, R.instancesIn, list, worlds],
    structs: [InstancesOutputParamsSchema, SetInstanceSchema, InstanceWorldSchema],
});

const keeps = new Map<number, WgslModule>();
/** O predicado de compactação das cópias da peça `piece`. */
function keepOf(piece: number): WgslModule {
    let m = keeps.get(piece);
    if (m === undefined) {
        m = wgslModule({
            name: `set_instances_keep_${piece}`,
            source: `const INSTANCES_PIECE: u32 = ${piece}u;\n${instancesKeepSource}`,
            requires: [R.instancesIn],
            structs: [SetInstanceSchema],
        });
        keeps.set(piece, m);
    }
    return m;
}

const outputs = new Map<string, SetNodeDefinition>();

/**
 * `set.instancesOutput`: as cópias do conjunto `instances` no `GraphInstances` alvo da entidade — por peça, as matrizes
 * (até a capacidade por peça do alvo; o excesso é descartado e avisado) e o registro de desenho. `indexCounts` são os
 * índices de cada peça (`geometry.indexCount`), um por peça: o registro de desenho de cada uma sai com eles e com a
 * quantidade de instâncias decidida na GPU. Sem alvo, não grava nada.
 *
 * @throws RangeError sem peças.
 */
export function instancesOutput(indexCounts: readonly number[]): SetNodeDefinition {
    if (indexCounts.length === 0) throw new RangeError('instancesOutput: nenhuma peça.');
    const key = indexCounts.join(',');
    const known = outputs.get(key);
    if (known !== undefined) return known;
    const node = defineSetNode({
        name: `set.instancesOutput.${indexCounts.join('.')}`,
        inputs: { instances: INSTANCES },
        create: (c) => {
            const k = new SetNodeKernels(c, InstancesOutputParamsSchema);
            const iin = c.input('instances', 'instances');
            const found = c.target('draw');
            const draw = found?.subkind === 'indirect' ? found : undefined;
            const target = c.target('worlds');
            const pieces = indexCounts.length;
            const ready = draw !== undefined && target !== undefined;
            const capacity =
                target === undefined
                    ? 0
                    : Math.floor(target.byteSize / InstanceWorldSchema.stride / pieces);
            const lanes = ready
                ? indexCounts.map((_, piece) => {
                      const lists = k.storage(`list_${piece}`, iin.capacity * 4);
                      const counter = k.storage(
                          `accepted_${piece}`,
                          AtomicAllocCounterSchema.stride,
                      );
                      const accepted = k.uniform(
                          `accepted_params_${piece}`,
                          SetAcceptedParamsSchema,
                      );
                      const own = k.uniform(`output_${piece}`, InstancesOutputParamsSchema);
                      const compaction = new Compaction(c.work, {
                          discriminator: `${c.id}:compact_${piece}`,
                          predicate: keepOf(piece),
                          capacity: iin.capacity,
                          stable: true,
                          inputCapacity: iin.capacity,
                          bindings: new Map<WgslResource, BindingSource>([
                              [R.instancesIn, iin.buffer],
                          ]),
                      });
                      compaction.prepare(lists, counter, 1, c.counts);
                      k.kernel(`accepted_${piece}`, setAccepted, 'set_accepted_main', [
                          [R.acceptedParams, accepted],
                          [R.accepted, counter],
                          [R.countsWrite, draw],
                      ]);
                      k.kernel(`write_${piece}`, outputModule, 'instances_output_main', [
                          [params, own],
                          [R.countsRead, draw],
                          [R.instancesIn, iin.buffer],
                          [list, lists],
                          [worlds, target],
                      ]);
                      return { piece, lists, counter, accepted, own, compaction };
                  })
                : [];
            const args = new CountToArgs(c.work, { discriminator: `${c.id}:args` });
            if (ready) args.prepare(draw, pieces);
            return {
                update: () => {
                    for (const l of lanes) {
                        k.writeTo(l.accepted, SetAcceptedParamsSchema, {
                            slot: l.piece,
                            capacity,
                        });
                        k.writeTo(l.own, InstancesOutputParamsSchema, {
                            piece: l.piece,
                            capacity,
                            draw_slot: l.piece,
                        });
                    }
                },
                record: (frame) => {
                    if (!ready) return;
                    for (const l of lanes) {
                        l.compaction.record(frame, {
                            count: { counts: c.counts, index: iin.slot },
                            out: l.lists,
                            counter: l.counter,
                        });
                        k.single(frame, 'set.instancesOutput.accepted', `accepted_${l.piece}`);
                        args.record(frame, {
                            counts: draw,
                            index: l.piece,
                            workgroupSize: SET_GROUP,
                            perElement: indexCounts[l.piece]!,
                            instanced: true,
                        });
                        k.indirect(frame, 'set.instancesOutput', `write_${l.piece}`, l.piece, draw);
                    }
                },
                dispose: () => {
                    for (const l of lanes) l.compaction.destroy();
                    args.destroy();
                    k.dispose();
                },
            };
        },
    });
    outputs.set(key, node);
    return node;
}
