import type { BindingSource } from '../../../scene/flows/FlowBinding';

import { SetCountSchema } from '../../../scene/graph/SetCountSchema';
import { defineSetNode, type SetNodeDefinition } from '../../../scene/graph/SetNode';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { GraphInstances } from '../../geometry/GraphInstances';
import { Compaction } from '../../gpu/compute/Compaction';
import { AtomicAllocCounterSchema } from '../../gpu/compute/schemas';
import {
    InstancesOutputParamsSchema,
    instancesKeepOf,
    instancesList,
    instancesOutputModule,
    instancesOutputParams,
    instancesTransforms,
} from './ops/shaders';
import { INSTANCES, SetAcceptedParamsSchema } from './schemas';
import { setAccepted, setResources as R } from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// A saída das cópias (spec 049, US3): para cada peça, a intenção de `Transform` das cópias dela na faixa de instâncias
// (`InstanceRange`) da entidade da peça. O estágio de transformação compõe a matriz de mundo de cada uma com a do dono,
// e daí em diante são instâncias comuns do desenho, da sombra e dos raios. Nada volta à CPU.

const outputs = new Map<number, SetNodeDefinition>();

/**
 * `set.instancesOutput`: as cópias do conjunto `instances` nas peças do `GraphInstances` da entidade dona do grafo:
 * a cópia de peça `p` vai para a faixa de instâncias de `pieces[p]`, na ordem dos pontos (compactação estável), até a
 * capacidade da faixa; as instâncias que sobram ficam de escala zero. O excesso é descartado e avisado
 * (`graphCapacityExceeded`).
 *
 * @param pieces Quantas peças o `GraphInstances` tem.
 * @throws RangeError sem peças.
 */
export function instancesOutput(pieces: number): SetNodeDefinition {
    if (!Number.isInteger(pieces) || pieces < 1)
        throw new RangeError('instancesOutput: nenhuma peça.');
    const known = outputs.get(pieces);
    if (known !== undefined) return known;
    const node = defineSetNode({
        name: `set.instancesOutput.${pieces}`,
        inputs: { instances: INSTANCES },
        create: (c) => {
            const k = new SetNodeKernels(c, InstancesOutputParamsSchema);
            const iin = c.input('instances', 'instances');
            const owner = c.resources.find((r): r is GraphInstances => r instanceof GraphInstances);
            const ranges = owner?.pieces.map((piece) => c.poolRange(piece, 'transform'));
            const ready =
                owner?.pieces.length === pieces && ranges?.every((r) => r !== undefined) === true;
            // As cópias de cada peça: o registro de contagem próprio (uma por peça), lido pelo kernel da escrita.
            const records = k.records('copies', pieces * SetCountSchema.stride);
            const lanes = ready
                ? ranges.map((range, piece) => {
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
                          [R.countsWrite, records],
                      ]);
                      k.kernel(`write_${piece}`, instancesOutputModule, 'instances_output_main', [
                          [instancesOutputParams, own],
                          [R.countsRead, records],
                          [R.instancesIn, iin.buffer],
                          [instancesList, lists],
                          [instancesTransforms, range!.buffer],
                      ]);
                      return { piece, range: range!, lists, counter, accepted, own, compaction };
                  })
                : [];
            return {
                update: () => {
                    for (const l of lanes) {
                        k.writeTo(l.accepted, SetAcceptedParamsSchema, {
                            slot: l.piece,
                            capacity: l.range.count,
                        });
                        k.writeTo(l.own, InstancesOutputParamsSchema, {
                            count_slot: l.piece,
                            first: l.range.first,
                            capacity: l.range.count,
                        });
                    }
                },
                record: (frame) => {
                    for (const l of lanes) {
                        l.compaction.record(frame, {
                            count: { counts: c.counts, index: iin.slot },
                            out: l.lists,
                            counter: l.counter,
                        });
                        k.single(frame, 'set.instancesOutput.accepted', `accepted_${l.piece}`);
                        k.direct(frame, 'set.instancesOutput', `write_${l.piece}`, l.range.count);
                    }
                },
                dispose: () => {
                    for (const l of lanes) l.compaction.destroy();
                    k.dispose();
                },
            };
        },
    });
    outputs.set(pieces, node);
    return node;
}
