import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import {
    defineSetNode,
    setPointInput,
    type SetNodeDefinition,
    type SetType,
} from '../../../scene/graph/SetNode';
import { bindPoints, type BindablePoint } from '../../../scene/shaders/bindPoints';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import type { BindingSource } from '../../../scene/flows/FlowBinding';
import { MeshVertexSchema } from '../../geometry/MeshVertexSchema';
import { setCount } from '../../gpu/compute/shaders';
import { elementFieldTarget } from './attributes';
import { attributesLoad, withAttributes } from './attributeShaders';
import { MESH, POINTS, SetPointSchema } from './schemas';
import { setCommon, setResources as R } from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// `set.setPosition` (spec 049, US2 e US4): a posição de cada ponto por regra, com seleção. Na malha e na nuvem de
// pontos; as três entradas são regras avaliadas por ponto, com os atributos do ponto à mão.

/** Parâmetros de `set.setPosition`: o registro de contagem dos pontos. */
export const SetPositionParamsSchema = new StructSchema(
    'SetPositionParams',
    { points_slot: FieldType.u32 },
    { addressSpace: 'uniform' },
);

const params = wgslResource({
    name: 'set_position',
    binding: { uniform: true },
    type: { schema: SetPositionParamsSchema },
    frequency: 'stage',
    provider: 'private',
});

const ARGS = 'position: vec3f, normal: vec3f, uv: vec2f, index: u32';

/** Uma entrada de regra de `set.setPosition`: o ponto vinculável (pronto com o valor padrão) e o alvo do grafo. */
function rule(name: string, returns: string, ready: string, what: string) {
    const fn = `set_position_${name}`;
    const at: BindablePoint = Object.freeze({
        name: fn,
        ready: wgslModule({
            name: `${fn}_ready`,
            source: `// A regra pronta de \`${name}\` do nó \`set.setPosition\` (spec 049): ${what}.\nfn ${fn}(${ARGS}) -> ${returns} {\n    return ${ready};\n}`,
        }),
    });
    const target = elementFieldTarget(
        `set.setPosition.${name}`,
        `${fn}_graph`,
        `SetPosition${name[0]!.toUpperCase()}${name.slice(1)}Params`,
        returns,
    );
    return { at, target, input: setPointInput(target, at, fn) };
}

const POSITION = rule('position', 'vec3f', 'position', 'a posição fica');
const OFFSET = rule('offset', 'vec3f', 'vec3f(0.0)', 'sem deslocamento');
const SELECTION = rule('selection', 'f32', '1.0', 'todos os pontos (verdadeiro acima de 0,5)');
const RULES = [POSITION, OFFSET, SELECTION] as const;

/** O que muda entre a malha e a nuvem de pontos: o registro do ponto e os recursos de entrada e de saída. */
const CARRIERS = Object.freeze({
    mesh: {
        type: MESH,
        elements: 'vertices',
        read: R.verticesIn,
        write: R.verticesOut,
        schema: MeshVertexSchema,
        load: ['    let m = mesh_vertices_in[i];', '    let uv = vec2f(m.u, m.v);'],
        store: '    mesh_vertices_out[i] = MeshVertex(q.x, q.y, q.z, m.nx, m.ny, m.nz, m.u, m.v);',
    },
    points: {
        type: POINTS,
        elements: 'points',
        read: R.pointsIn,
        write: R.pointsOut,
        schema: SetPointSchema,
        load: ['    let m = set_points_in[i];', '    let uv = vec2f(0.0);'],
        store: '    set_points_out[i] = SetPoint(q.x, q.y, q.z, m.nx, m.ny, m.nz);',
    },
} satisfies Record<string, { type: SetType; [key: string]: unknown }>);

function kernel(carrier: keyof typeof CARRIERS): WgslModule {
    const c = CARRIERS[carrier];
    const source = [
        '// Nó `set.setPosition` (spec 049): cada ponto selecionado vai para `position + offset`, as duas regras avaliadas',
        '// no ponto (a posição, a normal, a coordenada de textura, o índice e os atributos dele); os outros ficam onde',
        '// estão. A normal segue igual (recalcule com `set.recomputeNormals`).',
        '@compute @workgroup_size(SCAN_GROUP)',
        'fn set_position_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {',
        '    let i = set_invocation(gid, nwg);',
        '    if (i >= set_count_level(set_position.points_slot, 0u)) { return; }',
        '    set_load_point_attributes(i);',
        ...c.load,
        '    let p = vec3f(m.px, m.py, m.pz);',
        '    let n = vec3f(m.nx, m.ny, m.nz);',
        '    var q = p;',
        '    if (set_position_selection(p, n, uv, i) > 0.5) {',
        '        q = set_position_position(p, n, uv, i) + set_position_offset(p, n, uv, i);',
        '    }',
        c.store,
        '}',
    ].join('\n');
    return wgslModule({
        name: `set_position_${carrier}`,
        source,
        requires: [
            setCommon,
            setCount,
            attributesLoad.point.ready,
            ...RULES.map((r) => r.at.ready),
            params,
            c.read,
            c.write,
        ],
        structs: [SetPositionParamsSchema, c.schema],
    });
}

function define(carrier: keyof typeof CARRIERS): SetNodeDefinition {
    const c = CARRIERS[carrier];
    const base = kernel(carrier);
    const other = Object.keys(c.type.sets).filter((s) => s !== c.elements);
    return defineSetNode({
        name: carrier === 'mesh' ? 'set.setPosition' : 'set.setPointsPosition',
        inputs: {
            [carrier]: c.type,
            position: POSITION.input,
            offset: OFFSET.input,
            selection: SELECTION.input,
        },
        outputs: { [carrier]: c.type },
        capacity: (ctx) => ({
            [`${carrier}.${c.elements}`]: ctx.input(carrier, c.elements),
        }),
        counts: { [`${carrier}.${c.elements}`]: { same: `${carrier}.${c.elements}` } },
        // Os outros conjuntos da geometria (os triângulos) são os da entrada, sem cópia.
        shares: Object.fromEntries(other.map((s) => [`${carrier}.${s}`, `${carrier}.${s}`])),
        create: (ctx) => {
            const k = new SetNodeKernels(ctx, SetPositionParamsSchema);
            const input = ctx.input(carrier, c.elements);
            const implementations = new Map<BindablePoint, WgslModule>();
            const bindings: (readonly [WgslResource, BindingSource])[] = [];
            for (const [name, r] of [
                ['position', POSITION],
                ['offset', OFFSET],
                ['selection', SELECTION],
            ] as const) {
                const fused = ctx.point(name);
                if (fused === undefined) continue;
                implementations.set(r.at, fused.module);
                bindings.push([fused.resource, fused.params]);
            }
            const withRules = implementations.size === 0 ? base : bindPoints(base, implementations);
            const { shader, bindings: attributes } = withAttributes(
                withRules,
                ctx,
                carrier,
                'point',
            );
            k.kernel('position', shader, 'set_position_main', [
                ...bindings,
                ...attributes,
                [params, k.params],
                [R.countsRead, ctx.counts],
                [c.read, input.buffer],
                [c.write, ctx.output(carrier, c.elements).buffer],
            ]);
            return {
                update: () => {
                    k.write({ points_slot: input.slot });
                },
                record: (frame) => {
                    k.indirect(frame, 'set.setPosition', 'position', input.slot);
                },
                dispose: () => {
                    k.dispose();
                },
            };
        },
    });
}

/**
 * `set.setPosition`: cada vértice selecionado da malha vai para `position + offset`. As entradas `position` (padrão: a
 * posição atual), `offset` (padrão: zero) e `selection` (padrão: todos; verdadeiro acima de 0,5, como os nós de condição) aceitam um grafo de ponto com os argumentos
 * `position`, `normal`, `uv` e `index` do vértice, e os atributos dele pelo nó `attributeInput`. Os triângulos são os da
 * entrada, sem cópia; as normais seguem iguais.
 */
export const setPosition = define('mesh');

/** `set.setPointsPosition`: o mesmo para a nuvem de pontos (porta `points`). */
export const setPointsPosition = define('points');
