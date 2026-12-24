import type { ExtensionParamValue } from '../../../scene/contracts/ExtensionParams';
import type { AttributeLayout, AttributeType } from '../../../scene/graph/AttributeLayout';
import { attributeTag } from '../../../scene/graph/compileSetGraph';
import { defineNode, type NodeDefinition } from '../../../scene/graph/NodeDefinition';
import { defineSetNode } from '../../../scene/graph/SetNode';
import type { BindablePoint } from '../../../scene/shaders/bindPoints';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { attributeBuffer, VALUE_TYPE, ZERO } from './attributeShaders';
import { setCount } from '../../gpu/compute/shaders';
import type { SetNodeContext } from '../../../scene/graph/SetNode';
import type { StorageBufferSpec } from '../../../scene/contracts/gpu';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { CELLS, CellCopyParamsSchema, CellsParamsSchema } from './schemas';
import { cellFrame, setCells, setCommon, setResources as R } from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// O campo em grade do Grafo de Geometria (spec 050, P1): um conjunto de células numa grade regular do plano xz, com
// valores por célula guardados como atributos com nome (o domínio `cell` do layout da 049). A regra de uma célula é a
// de qualquer atributo (`set.storeAttribute` na geometria `cells`), e lê também as células vizinhas (`cellNeighbor`).

/** A resolução (largura, altura) do campo: inteiros ≥ 1. */
function cellsResolution(
    values: Readonly<Record<string, ExtensionParamValue>>,
): [number, number] {
    const r = (values.resolution as readonly number[] | undefined) ?? [64, 64];
    return [Math.max(1, Math.floor(r[0] ?? 1)), Math.max(1, Math.floor(r[1] ?? 1))];
}

/**
 * `set.cells`: o campo em grade vazio — `resolution` células (padrão 64 × 64) de lado `cell` (m, padrão 1) no plano
 * y = 0, com o centro em `center` (x, z; padrão a origem), no referencial do dono do grafo. A célula (x, y) tem o índice
 * y · largura + x. Os valores entram como atributos por célula (`set.storeAttribute(nome, tipo, 'cell', 'cells')`).
 */
export const cells = defineSetNode({
    name: 'set.cells',
    outputs: { cells: CELLS },
    params: {
        resolution: { type: 'vec2u', default: [64, 64] },
        cell: { type: 'f32', default: 1 },
        center: { type: 'vec2f', default: [0, 0] },
    },
    capacity: ({ values }) => {
        const [w, h] = cellsResolution(values);
        return { 'cells.cells': w * h, 'cells.grid': 1 };
    },
    create: (c) => {
        const k = new SetNodeKernels(c, CellsParamsSchema);
        k.kernel('cells', setCells, 'cells_main', [
            [R.cellsParams, k.params],
            [R.cellsOut, c.output('cells', 'cells').buffer],
            [R.cellGridOut, c.output('cells', 'grid').buffer],
        ]);
        let count = 1;
        return {
            update: () => {
                const values = c.values();
                const [width, height] = cellsResolution(values);
                const cell = Math.max(1e-6, (values.cell as number | undefined) ?? 1);
                const center = (values.center as readonly number[] | undefined) ?? [0, 0];
                count = width * height;
                k.write({
                    width,
                    height,
                    cell,
                    _pad: 0,
                    origin_x: (center[0] ?? 0) - 0.5 * width * cell,
                    origin_z: (center[1] ?? 0) - 0.5 * height * cell,
                    block_x: 0,
                    block_z: 0,
                });
            },
            record: (frame) => {
                k.direct(frame, 'set.cells', 'cells', count);
            },
            dispose: () => {
                k.dispose();
            },
        };
    },
});

const neighborPoints = new Map<string, BindablePoint>();

/**
 * O ponto em que a regra de uma célula lê o atributo `name` de uma vizinha: pronto, o valor nulo; o programa do nó que
 * avalia a regra põe no lugar a leitura do buffer de atributos de entrada (gerada do layout do grafo).
 */
function cellNeighborPoint(name: string, type: AttributeType): BindablePoint {
    const wgsl = VALUE_TYPE[type];
    const key = `${name}:${wgsl}`;
    let point = neighborPoints.get(key);
    if (point === undefined) {
        point = Object.freeze({
            name: `cell_neighbor_${name}_${wgsl}`,
            ready: wgslModule({
                name: `cell_neighbor_${name}_${wgsl}_ready`,
                source: `// Fora de uma regra de célula: o atributo '${name}' da vizinha vale o nulo (spec 050).\nfn cell_neighbor_${name}(offset: vec2i) -> ${wgsl} {\n    return ${ZERO[wgsl]!};\n}`,
            }),
        });
        neighborPoints.set(key, point);
    }
    return point;
}

const neighborReaders = new Map<string, WgslModule>();

/** A leitura do atributo `name` de uma célula vizinha no buffer de atributos de entrada, para o layout do grafo. */
function neighborReader(layout: AttributeLayout, name: string): WgslModule {
    const schema = layout.schema('cell')!;
    const spec = layout.get(name, 'cell')!;
    const key = `${schema.name}:${name}`;
    let module = neighborReaders.get(key);
    if (module === undefined) {
        const buffer = attributeBuffer(schema, 'cell', 'in');
        const field = `${buffer.name}[cell_neighbor_index(offset)].${name}`;
        module = wgslModule({
            name: `cell_neighbor_${name}_${schema.name}`,
            source: [
                `// O atributo '${name}' da célula vizinha a \`offset\` colunas e linhas (spec 050; gerado do layout).`,
                `fn cell_neighbor_${name}(offset: vec2i) -> ${VALUE_TYPE[spec.type]} {`,
                `    return ${spec.type === 'bool' ? `f32(${field} != 0u)` : field};`,
                '}',
            ].join('\n'),
            requires: [cellFrame, buffer],
            structs: [schema],
        });
        neighborReaders.set(key, module);
    }
    return module;
}

/** `root` tem `target` na árvore de dependências. */
function contains(root: WgslModule, target: WgslModule): boolean {
    const seen = new Set<WgslModule>();
    const walk = (m: WgslModule): boolean => {
        if (m === target) return true;
        if (seen.has(m)) return false;
        seen.add(m);
        return m.requires.some(walk);
    };
    return walk(root);
}

/**
 * As trocas que dão à regra `rule` (o módulo de um grafo de ponto fundido) as leituras de células vizinhas que ela
 * usa: ponto de leitura → a leitura no buffer de atributos por célula do layout. Vazio se a regra não lê vizinhas.
 */
export function cellNeighborBindings(
    rule: WgslModule,
    layout: AttributeLayout,
): Map<BindablePoint, WgslModule> {
    const out = new Map<BindablePoint, WgslModule>();
    for (const a of layout.domain('cell')) {
        const point = cellNeighborPoint(a.name, a.type);
        if (contains(rule, point.ready)) out.set(point, neighborReader(layout, a.name));
    }
    return out;
}

const neighbors = new Map<string, NodeDefinition>();

/**
 * O nó de ponto que lê o atributo `name` de uma célula vizinha (spec 050): na regra de uma célula de um campo em grade,
 * o valor da célula a `offset` (colunas, linhas) dela, como estava antes do nó que avalia a regra; fora da grade, o da
 * célula da borda mais perto. O compilador do grafo recusa a leitura de um atributo que nenhum nó antes guardou.
 */
export function cellNeighbor(
    name: string,
    type: AttributeType,
    offset: readonly [number, number],
): NodeDefinition {
    const [dx, dy] = [Math.trunc(offset[0]), Math.trunc(offset[1])];
    const key = `${name}:${type}:${dx}:${dy}`;
    let node = neighbors.get(key);
    if (node === undefined) {
        const wgsl = VALUE_TYPE[type];
        const tag = (v: number): string => (v < 0 ? `m${-v}` : `${v}`);
        const fn = `read_cell_neighbor_${name}_${tag(dx)}_${tag(dy)}`;
        node = defineNode({
            name: `input.cellNeighbor.${name}.${type}.${dx}.${dy}`,
            outputs: { value: wgsl },
            code: wgslModule({
                name: `${fn}_${wgsl}`,
                source: `fn ${fn}() -> ${wgsl} { return cell_neighbor_${name}(vec2i(${dx}, ${dy})); }`,
                requires: [cellNeighborPoint(name, type).ready],
            }),
            fn,
            tags: [attributeTag('cell', name, type)],
        });
        neighbors.set(key, node);
    }
    return node;
}

const copyParams = wgslResource({
    name: 'cell_copy',
    binding: { uniform: true },
    type: { schema: CellCopyParamsSchema },
    frequency: 'stage',
    provider: 'private',
});

const copies = new Map<string, WgslModule>();

/** O programa gerado que copia os atributos por célula de um buffer para outro, para o layout do grafo. */
function copyKernel(layout: AttributeLayout): WgslModule {
    const schema = layout.schema('cell')!;
    let shader = copies.get(schema.name);
    if (shader === undefined) {
        const [from, to] = [
            attributeBuffer(schema, 'cell', 'in'),
            attributeBuffer(schema, 'cell', 'out'),
        ];
        shader = wgslModule({
            name: `set_cell_copy_${schema.name}`,
            source: [
                '// A cópia dos atributos por célula (spec 050): a entrada de uma repetição, e o resultado de uma volta levado',
                '// à entrada da seguinte. Gerado do layout do grafo.',
                '@compute @workgroup_size(SCAN_GROUP)',
                'fn cell_copy_main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {',
                '    let i = set_invocation(gid, nwg);',
                '    if (i >= set_count_level(cell_copy.elements_slot, 0u)) { return; }',
                `    ${to.name}[i] = ${from.name}[i];`,
                '}',
            ].join('\n'),
            requires: [setCommon, setCount, copyParams, from, to],
            structs: [CellCopyParamsSchema, schema],
        });
        copies.set(schema.name, shader);
    }
    return shader;
}

/**
 * A cópia dos atributos por célula de `from` para `to` como kernel `name` de `k`; `undefined` sem atributos por célula
 * no grafo ou quando os dois são o mesmo buffer (nada a copiar).
 */
function copyAttributes(
    k: SetNodeKernels,
    c: SetNodeContext,
    name: string,
    from: StorageBufferSpec | undefined,
    to: StorageBufferSpec | undefined,
): boolean {
    const schema = c.layout.schema('cell');
    if (schema === undefined || from === undefined || to === undefined || from === to) return false;
    k.kernel(name, copyKernel(c.layout), 'cell_copy_main', [
        [copyParams, k.params],
        [R.countsRead, c.counts],
        [attributeBuffer(schema, 'cell', 'in'), from],
        [attributeBuffer(schema, 'cell', 'out'), to],
    ]);
    return true;
}

/**
 * `set.cellsRepeatBegin`: abre uma repetição sobre um campo em grade (spec 050). Os nós ligados entre ele e o
 * `set.cellsRepeatEnd` que o fecha rodam várias vezes; em cada volta leem, na saída deste nó, o resultado da volta
 * anterior (na primeira, o campo que entra).
 */
export const cellsRepeatBegin = defineSetNode({
    name: 'set.cellsRepeatBegin',
    inputs: { cells: CELLS },
    outputs: { cells: CELLS },
    through: { cells: 'cells' },
    attributes: { owns: ['cell'] },
    create: (c) => {
        const k = new SetNodeKernels(c, CellCopyParamsSchema);
        const slot = c.input('cells', 'cells').slot;
        const copy = copyAttributes(
            k,
            c,
            'open',
            c.attributes('input', 'cells', 'cell')?.buffer,
            c.attributes('output', 'cells', 'cell')?.buffer,
        );
        return {
            update: () => {
                k.write({ elements_slot: slot });
            },
            record: (frame) => {
                if (copy) k.indirect(frame, 'set.cellsRepeatBegin', 'open', slot);
            },
            dispose: () => {
                k.dispose();
            },
        };
    },
});

/**
 * `set.cellsRepeatEnd`: fecha a repetição aberta pelo `set.cellsRepeatBegin` ligado em `begin` (spec 050). O trecho
 * entre os dois roda `times` vezes (padrão 1); a cada volta o campo que chega em `cells` é levado à saída do nó que
 * abre. Com `perFrame` > 0, no máximo esse número de voltas por quadro: o grafo continua nos quadros seguintes e o que
 * vem depois da repetição só é gravado no fim (o resultado anterior do grafo segue valendo até lá).
 */
export const cellsRepeatEnd = defineSetNode({
    name: 'set.cellsRepeatEnd',
    inputs: { cells: CELLS, begin: CELLS },
    outputs: { cells: CELLS },
    through: { cells: 'cells' },
    params: {
        times: { type: 'u32', default: 1 },
        perFrame: { type: 'u32', default: 0 },
    },
    repeat: { begin: 'begin' },
    create: (c) => {
        const k = new SetNodeKernels(c, CellCopyParamsSchema);
        const slot = c.input('cells', 'cells').slot;
        const back = copyAttributes(
            k,
            c,
            'back',
            c.attributes('input', 'cells', 'cell')?.buffer,
            c.attributes('input', 'begin', 'cell')?.buffer,
        );
        return {
            update: () => {
                k.write({ elements_slot: slot });
            },
            record: () => {},
            repeats: () => {
                const values = c.values();
                return {
                    times: (values.times as number | undefined) ?? 1,
                    perFrame: (values.perFrame as number | undefined) ?? 0,
                };
            },
            feedback: (frame) => {
                if (back) k.indirect(frame, 'set.cellsRepeatEnd', 'back', slot);
            },
            dispose: () => {
                k.dispose();
            },
        };
    },
});
