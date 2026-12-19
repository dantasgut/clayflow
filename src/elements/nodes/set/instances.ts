import type { BindingSource } from '../../../scene/flows/FlowBinding';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type {
    AttributeLayout,
    AttributeSpec,
    AttributeType,
} from '../../../scene/graph/AttributeLayout';
import { SET_GROUP } from '../../../scene/graph/GraphFlow';
import { defineSetNode, setPointInput, type SetNodeDefinition } from '../../../scene/graph/SetNode';
import { bindPoints, type BindablePoint } from '../../../scene/shaders/bindPoints';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import { Compaction } from '../../gpu/compute/Compaction';
import { CountToArgs } from '../../gpu/compute/CountToArgs';
import { AtomicAllocCounterSchema } from '../../gpu/compute/schemas';
import { setCount } from '../../gpu/compute/shaders';
import keepSource from '../../gpu/wgsl/nodes/set/set_instance_keep.wgsl?raw';
import onPointsSource from '../../gpu/wgsl/nodes/set/set_instance_on_points.wgsl?raw';
import { elementFieldTarget } from './attributes';
import { attributeBuffer, attributesLoad, withAttributes } from './attributeShaders';
import {
    INSTANCES,
    POINTS,
    SetAcceptedParamsSchema,
    SetInstanceSchema,
    SetPointSchema,
} from './schemas';
import { setAccepted, setCommon, setResources as R } from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// As cópias de um grafo de geometria (spec 049, US3): uma cópia de uma peça em cada ponto, com a peça, a rotação e a
// escala por regra. As cópias são um conjunto próprio (`INSTANCES`), com atributos por cópia.

/** Parâmetros de `set.instanceOnPoints`: o registro de contagem das cópias e se a cópia se alinha à normal. */
export const InstanceParamsSchema = new StructSchema(
    'InstanceParams',
    { instances_slot: FieldType.u32, align: FieldType.u32 },
    { addressSpace: 'uniform' },
);

const instanceParams = wgslResource({
    name: 'instance_params',
    binding: { uniform: true },
    type: { schema: InstanceParamsSchema },
    frequency: 'stage',
    provider: 'private',
});
const instanceList = wgslResource({
    name: 'instance_list',
    binding: { storage: 'read' },
    type: { wgsl: 'u32', array: true },
    frequency: 'stage',
    provider: 'private',
});
const I = {
    params: instanceParams,
    list: instanceList,
    instancesIn: R.instancesIn,
    instancesOut: R.instancesOut,
};

const ARGS = 'position: vec3f, normal: vec3f, uv: vec2f, index: u32';

/** Uma entrada de regra de `set.instanceOnPoints`: o ponto vinculável (pronto com o valor padrão) e o alvo do grafo. */
function rule(name: string, returns: string, ready: string, what: string) {
    const fn = `instance_${name}`;
    const at: BindablePoint = Object.freeze({
        name: fn,
        ready: wgslModule({
            name: `${fn}_ready`,
            source: `// A regra pronta de \`${name}\` do nó \`set.instanceOnPoints\` (spec 049): ${what}.\nfn ${fn}(${ARGS}) -> ${returns} {\n    return ${ready};\n}`,
        }),
    });
    const target = elementFieldTarget(
        `set.instanceOnPoints.${name}`,
        `${fn}_graph`,
        `Instance${name[0]!.toUpperCase()}${name.slice(1)}Params`,
        returns,
    );
    return { at, input: setPointInput(target, at, fn) };
}

const PIECE = rule('piece', 'f32', '0.0', 'a primeira peça');
const ROTATION = rule('rotation', 'vec3f', 'vec3f(0.0)', 'sem giro');
const SCALE = rule('scale', 'vec3f', 'vec3f(1.0)', 'o tamanho da peça');
const SELECTION = rule('selection', 'f32', '1.0', 'todos os pontos (verdadeiro acima de 0,5)');

const keepPredicate = wgslModule({
    name: 'set_instance_keep',
    source: keepSource,
    requires: [R.pointsIn, attributesLoad.point.ready, SELECTION.at.ready],
    structs: [SetPointSchema],
});
const onPoints = wgslModule({
    name: 'set_instance_on_points',
    source: onPointsSource,
    requires: [
        setCommon,
        setCount,
        I.params,
        R.pointsIn,
        I.list,
        I.instancesOut,
        attributesLoad.point.ready,
        PIECE.at.ready,
        ROTATION.at.ready,
        SCALE.at.ready,
    ],
    structs: [InstanceParamsSchema, SetPointSchema, SetInstanceSchema],
});

/** Um atributo por ponto que as cópias levam com o mesmo nome, por cópia. */
export interface CarriedAttribute {
    readonly name: string;
    readonly type: AttributeType;
}

const carriers = new Map<string, { shader: WgslModule; points: WgslResource; out: WgslResource }>();

/** O programa gerado que copia os atributos levados do ponto de origem de cada cópia. */
function carryKernel(carry: readonly CarriedAttribute[], layout: AttributeLayout) {
    const point = layout.schema('point')!;
    const instance = layout.schema('instance')!;
    const key = `${point.name}:${instance.name}:${carry.map((a) => a.name).join()}`;
    let kernel = carriers.get(key);
    if (kernel === undefined) {
        const points = attributeBuffer(point, 'point', 'in');
        const out = attributeBuffer(instance, 'instance', 'out');
        const source = [
            '// Nó `set.instanceOnPoints` (spec 049): os atributos levados — cada cópia recebe, com o mesmo nome, o valor do',
            '// ponto de origem dela. Os outros atributos por cópia começam em zero. Gerado do layout do grafo.',
            '@compute @workgroup_size(SCAN_GROUP)',
            'fn instance_carry_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {',
            '    let i = set_invocation(gid, nwg);',
            '    if (i >= set_count_level(instance_params.instances_slot, 0u)) { return; }',
            `    let origin = ${points.name}[set_instances_in[i].source];`,
            `    var a: ${instance.name};`,
            ...carry.map((x) => `    a.${x.name} = origin.${x.name};`),
            `    ${out.name}[i] = a;`,
            '}',
        ].join('\n');
        kernel = {
            points,
            out,
            shader: wgslModule({
                name: `set_instance_carry_${key.replace(/[^A-Za-z0-9_]/g, '_')}`,
                source,
                requires: [setCommon, setCount, I.params, I.instancesIn, points, out],
                structs: [InstanceParamsSchema, SetInstanceSchema, point, instance],
            }),
        };
        carriers.set(key, kernel);
    }
    return kernel;
}

const definitions = new Map<string, SetNodeDefinition>();

/**
 * `set.instanceOnPoints`: uma cópia em cada ponto selecionado (spec 049, FR-013). As entradas são regras avaliadas no
 * ponto, com a posição, a normal, o índice e os atributos dele:
 *
 * - `piece` (número): a peça da cópia — a parte inteira, a contar de 0 (padrão: 0). A lista de peças é do alvo das
 *   cópias; o número além dela vale a última.
 * - `rotation` (vetor): ângulos de Euler em radianos, aplicados em x, depois y, depois z (padrão: sem giro).
 * - `scale` (vetor): por eixo (padrão: 1).
 * - `selection` (número): só os pontos em que passa de 0,5 recebem cópia (padrão: todos).
 *
 * O parâmetro `align` (padrão 1) gira a cópia, depois da rotação, para o eixo +y dela ficar na normal do ponto.
 *
 * `carry` lista os atributos por ponto que as cópias levam, com o mesmo nome, como atributo por cópia (o material das
 * peças os lê). Contagem da GPU, por compactação estável: as cópias saem na ordem dos pontos.
 */
export function instanceOnPoints(carry: readonly CarriedAttribute[] = []): SetNodeDefinition {
    const key = carry.map((a) => `.${a.name}.${a.type}`).join('');
    const known = definitions.get(key);
    if (known !== undefined) return known;
    const stores: AttributeSpec[] = carry.map((a) => ({ ...a, domain: 'instance' }));
    const node = defineSetNode({
        name: `set.instanceOnPoints${carry.length > 0 ? `.carry${key}` : ''}`,
        inputs: {
            points: POINTS,
            piece: PIECE.input,
            rotation: ROTATION.input,
            scale: SCALE.input,
            selection: SELECTION.input,
        },
        outputs: { instances: INSTANCES },
        params: { align: { type: 'u32', default: 1 } },
        capacity: (c) => ({ 'instances.instances': c.input('points', 'points') }),
        counts: { 'instances.instances': 'gpu' },
        attributes: {
            stores,
            reads: carry.map((a) => ({ name: a.name, domain: 'point' as const, type: a.type })),
        },
        create: (c) => {
            const k = new SetNodeKernels(c, InstanceParamsSchema);
            const pin = c.input('points', 'points');
            const out = c.output('instances', 'instances');
            const list = k.storage('list', pin.capacity * 4);
            const counter = k.storage('accepted', AtomicAllocCounterSchema.stride);
            const acceptedParams = k.uniform('accepted_params', SetAcceptedParamsSchema);
            /** O programa com as regras ligadas (as de `rules`) e os atributos do ponto à mão. */
            const fused = (
                base: WgslModule,
                rules: readonly (readonly [string, { at: BindablePoint }])[],
            ): { shader: WgslModule; bindings: (readonly [WgslResource, BindingSource])[] } => {
                const implementations = new Map<BindablePoint, WgslModule>();
                const bindings: (readonly [WgslResource, BindingSource])[] = [];
                for (const [name, r] of rules) {
                    const point = c.point(name);
                    if (point === undefined) continue;
                    implementations.set(r.at, point.module);
                    bindings.push([point.resource, point.params]);
                }
                const loaded = withAttributes(
                    implementations.size === 0 ? base : bindPoints(base, implementations),
                    c,
                    'points',
                    'point',
                );
                return { shader: loaded.shader, bindings: [...bindings, ...loaded.bindings] };
            };
            const keep = fused(keepPredicate, [['selection', SELECTION]]);
            const compaction = new Compaction(c.work, {
                discriminator: `${c.id}:compact`,
                predicate: keep.shader,
                capacity: pin.capacity,
                stable: true,
                inputCapacity: pin.capacity,
                bindings: new Map([...keep.bindings, [R.pointsIn, pin.buffer]]),
            });
            compaction.prepare(list, counter, 1, c.counts);
            const args = new CountToArgs(c.work, { discriminator: `${c.id}:args` });
            args.prepare(c.counts, 1);
            k.kernel('accepted', setAccepted, 'set_accepted_main', [
                [R.acceptedParams, acceptedParams],
                [R.accepted, counter],
                [R.countsWrite, c.counts],
            ]);
            const place = fused(onPoints, [
                ['piece', PIECE],
                ['rotation', ROTATION],
                ['scale', SCALE],
            ]);
            k.kernel('instances', place.shader, 'instance_on_points_main', [
                ...place.bindings,
                [I.params, k.params],
                [R.countsRead, c.counts],
                [R.pointsIn, pin.buffer],
                [I.list, list],
                [I.instancesOut, out.buffer],
            ]);
            const attributesOut = c.attributes('output', 'instances', 'instance');
            const attributesIn = c.attributes('input', 'points', 'point');
            const carried =
                carry.length > 0 && attributesOut !== undefined && attributesIn !== undefined;
            if (carried) {
                const kernel = carryKernel(carry, c.layout);
                k.kernel('carry', kernel.shader, 'instance_carry_main', [
                    [I.params, k.params],
                    [R.countsRead, c.counts],
                    [I.instancesIn, out.buffer],
                    [kernel.points, attributesIn.buffer],
                    [kernel.out, attributesOut.buffer],
                ]);
            }
            return {
                update: () => {
                    const align = (c.values().align as number | undefined) ?? 1;
                    k.write({ instances_slot: out.slot, align: align !== 0 ? 1 : 0 });
                    k.writeTo(acceptedParams, SetAcceptedParamsSchema, {
                        slot: out.slot,
                        capacity: out.capacity,
                    });
                },
                record: (frame) => {
                    compaction.record(frame, {
                        count: { counts: c.counts, index: pin.slot },
                        out: list,
                        counter,
                    });
                    k.single(frame, 'set.instanceOnPoints.accepted', 'accepted');
                    args.record(frame, {
                        counts: c.counts,
                        index: out.slot,
                        workgroupSize: SET_GROUP,
                    });
                    k.indirect(frame, 'set.instanceOnPoints', 'instances', out.slot);
                    if (carried) k.indirect(frame, 'set.instanceOnPoints.carry', 'carry', out.slot);
                },
                dispose: () => {
                    compaction.destroy();
                    args.destroy();
                    k.dispose();
                },
            };
        },
    });
    definitions.set(key, node);
    return node;
}
