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
import type { AttributeLayout } from '../../../scene/graph/AttributeLayout';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import type { AttributeChannel, AttributeChannels } from '../../geometry/AttributeChannels';
import { VertexAttributesSchema } from '../../geometry/VertexAttributesSchema';
import { setCount } from '../../gpu/compute/shaders';
import { attributeBuffer } from './attributeShaders';
import { INSTANCES, SetAcceptedParamsSchema } from './schemas';
import { setAccepted, setCommon, setResources as R } from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// A saída das cópias (spec 049, US3): para cada peça, a intenção de `Transform` das cópias dela na faixa de instâncias
// (`InstanceRange`) da entidade da peça. O estágio de transformação compõe a matriz de mundo de cada uma com a do dono,
// e daí em diante são instâncias comuns do desenho, da sombra e dos raios. Nada volta à CPU.

/** O alvo dos atributos de cada instância: o pool `VertexAttributes`, na faixa da peça. */
const instancesAttributesTarget = wgslResource({
    name: 'instances_attr_target',
    binding: { storage: 'read_write' },
    type: { schema: VertexAttributesSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

const attributeKernels = new Map<string, { shader: WgslModule; input: WgslResource }>();

/** O programa gerado que empacota os atributos por instância nos canais do material (zeros nas posições sem cópia). */
function attributesKernel(channels: AttributeChannels, layout: AttributeLayout) {
    const schema = layout.schema('instance')!;
    const key = `${schema.name}:${channels.list.map((c) => `${c.name}@${c.half}${c.first}`).join()}`;
    let kernel = attributeKernels.get(key);
    if (kernel === undefined) {
        const input = attributeBuffer(schema, 'instance', 'in');
        const value = (c: AttributeChannel): string =>
            c.type === 'bool'
                ? `f32(a.${c.name} != 0u)`
                : c.type === 'i32'
                  ? `f32(a.${c.name})`
                  : `a.${c.name}`;
        const source = [
            '// Nó `set.instancesOutput` com atributos (spec 049): os atributos por instância das cópias da peça, nos canais',
            '// do material, no registro da instância no pool `VertexAttributes`; as posições sem cópia, zeros. Gerado.',
            '@compute @workgroup_size(SCAN_GROUP)',
            'fn instances_attributes_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {',
            '    let k = set_invocation(gid, nwg);',
            '    if (k >= instances_output.capacity) { return; }',
            '    var o: VertexAttributes;',
            '    if (k < set_count_level(instances_output.count_slot, 0u)) {',
            `        let a = ${input.name}[instances_list[k]];`,
            ...channels.list.map(
                (c) =>
                    `        o.${'ab'[c.half]}.${'xyzw'.slice(c.first, c.first + c.size)} = ${value(c)};`,
            ),
            '    }',
            '    instances_attr_target[instances_output.attr_first + k] = o;',
            '}',
        ].join('\n');
        kernel = {
            input,
            shader: wgslModule({
                name: `set_instances_attributes_${key.replace(/[^A-Za-z0-9_]/g, '_')}`,
                source,
                requires: [
                    setCommon,
                    setCount,
                    instancesOutputParams,
                    instancesList,
                    input,
                    instancesAttributesTarget,
                ],
                structs: [InstancesOutputParamsSchema, schema, VertexAttributesSchema],
            }),
        };
        attributeKernels.set(key, kernel);
    }
    return kernel;
}

const outputs = new Map<string, SetNodeDefinition>();

/**
 * `set.instancesOutput`: as cópias do conjunto `instances` nas peças do `GraphInstances` da entidade dona do grafo:
 * a cópia de peça `p` vai para a faixa de instâncias de `pieces[p]`, na ordem dos pontos (compactação estável), até a
 * capacidade da faixa; as instâncias que sobram ficam de escala zero. O excesso é descartado e avisado
 * (`graphCapacityExceeded`).
 *
 * @param pieces Quantas peças o `GraphInstances` tem.
 * @throws RangeError sem peças.
 */
export function instancesOutput(pieces: number, channels?: AttributeChannels): SetNodeDefinition {
    if (!Number.isInteger(pieces) || pieces < 1)
        throw new RangeError('instancesOutput: nenhuma peça.');
    const suffix =
        channels === undefined
            ? ''
            : `.attributes${channels.list.map((a) => `.${a.name}.${a.type}`).join('')}`;
    const key = `${pieces}${suffix}`;
    const known = outputs.get(key);
    if (known !== undefined) return known;
    const node = defineSetNode({
        name: `set.instancesOutput.${pieces}${suffix}`,
        inputs: { instances: INSTANCES },
        // Os atributos por instância que o material lê (spec 049): têm de ter sido guardados antes, com o mesmo tipo.
        attributes: {
            reads: (channels?.list ?? []).map((a) => ({
                name: a.name,
                domain: 'instance' as const,
                type: a.type,
            })),
        },
        create: (c) => {
            const k = new SetNodeKernels(c, InstancesOutputParamsSchema);
            const iin = c.input('instances', 'instances');
            const owner = c.resources.find((r): r is GraphInstances => r instanceof GraphInstances);
            const ranges = owner?.pieces.map((piece) => c.poolRange(piece, 'transform'));
            // Os atributos por instância (as peças com canais): a faixa deles no pool, uma por peça.
            const attributeRanges =
                channels === undefined
                    ? undefined
                    : owner?.pieces.map((piece) => c.poolRange(piece, 'attributes'));
            const instanceAttributes =
                channels === undefined ? undefined : c.attributes('input', 'instances', 'instance');
            const ready =
                owner?.pieces.length === pieces
                && ranges?.every((r) => r !== undefined) === true
                && (channels === undefined
                    || (attributeRanges?.every((r) => r !== undefined) === true
                        && instanceAttributes !== undefined));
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
                      // Os atributos de cada instância, empacotados nos canais (zeros nas posições sem cópia).
                      if (channels !== undefined) {
                          const packer = attributesKernel(channels, c.layout);
                          k.kernel(
                              `attributes_${piece}`,
                              packer.shader,
                              'instances_attributes_main',
                              [
                                  [instancesOutputParams, own],
                                  [R.countsRead, records],
                                  [instancesList, lists],
                                  [packer.input, instanceAttributes!.buffer],
                                  [instancesAttributesTarget, attributeRanges![piece]!.buffer],
                              ],
                          );
                      }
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
                            attr_first: attributeRanges?.[l.piece]?.first ?? 0,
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
                        if (channels !== undefined)
                            k.direct(
                                frame,
                                'set.instancesOutput.attributes',
                                `attributes_${l.piece}`,
                                l.range.count,
                            );
                    }
                },
                dispose: () => {
                    for (const l of lanes) l.compaction.destroy();
                    k.dispose();
                },
            };
        },
    });
    outputs.set(key, node);
    return node;
}
