import type { BindingSource } from '../../../scene/flows/FlowBinding';
import { SET_GROUP } from '../../../scene/graph/GraphFlow';
import { defineSetNode, type SetNodeDefinition } from '../../../scene/graph/SetNode';
import { type WgslResource } from '../../../scene/shaders/WgslResource';
import { InstanceWorldSchema } from '../../geometry/GraphInstances';
import { Compaction } from '../../gpu/compute/Compaction';
import { CountToArgs } from '../../gpu/compute/CountToArgs';
import { AtomicAllocCounterSchema } from '../../gpu/compute/schemas';
import { INSTANCES, SetAcceptedParamsSchema } from './schemas';
import { setAccepted, setResources as R } from './shaders';
import {
    InstancesOutputParamsSchema,
    instancesKeepOf,
    instancesList,
    instancesOutputModule,
    instancesOutputParams,
    instancesWorlds,
} from './ops/shaders';
import { SetNodeKernels } from './SetNodeKernels';

// A saída das cópias (spec 049, US3): para cada peça, a lista das matrizes das cópias dela e o registro de desenho com a
// quantidade, no `GraphInstances` alvo. Nada volta à CPU.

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
                          predicate: instancesKeepOf(piece),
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
                      k.kernel(`write_${piece}`, instancesOutputModule, 'instances_output_main', [
                          [instancesOutputParams, own],
                          [R.countsRead, draw],
                          [R.instancesIn, iin.buffer],
                          [instancesList, lists],
                          [instancesWorlds, target],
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
