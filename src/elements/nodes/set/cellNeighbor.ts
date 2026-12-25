import type { AttributeLayout, AttributeType } from '../../../scene/graph/AttributeLayout';
import { attributeTag } from '../../../scene/graph/compileSetGraph';
import { defineNode, type NodeDefinition } from '../../../scene/graph/NodeDefinition';
import type { BindablePoint } from '../../../scene/shaders/bindPoints';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { attributeBuffer, VALUE_TYPE, ZERO } from './attributeShaders';
import { cellFrame } from './shaders';

// A leitura das células vizinhas na regra de uma célula de um campo em grade (spec 050, P1): o nó de ponto
// `cellNeighbor` e as trocas que o programa do nó que avalia a regra aplica para ele ler o buffer de entrada.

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

/**
 * O módulo pronto da leitura do atributo `name` das células vizinhas (`cell_neighbor_<name>(offset: vec2i)`), para o nó
 * de ponto que lê várias vizinhas de uma vez no próprio código (o escoamento, spec 050): o nó o requer e leva a marca
 * `attributeTag('cell', name, type)`; o programa do nó que avalia a regra põe a leitura do buffer no lugar.
 */
export function cellNeighborReady(name: string, type: AttributeType): WgslModule {
    return cellNeighborPoint(name, type).ready;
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

/**
 * `cellEdge`: 1 na célula que está na borda do campo em grade (a primeira ou a última coluna ou linha), 0 nas de dentro
 * (spec 050: a borda aberta de um corpo de águas rasas).
 */
export const cellEdge = defineNode({
    name: 'input.cellEdge',
    outputs: { value: 'f32' },
    code: wgslModule({
        name: 'read_cell_edge',
        source: 'fn read_cell_edge() -> f32 {\n    let c = cell_coord;\n    let edge = c.x == 0 || c.y == 0 || c.x == cell_extent.x - 1 || c.y == cell_extent.y - 1;\n    return select(0.0, 1.0, edge);\n}',
        requires: [cellFrame],
    }),
    fn: 'read_cell_edge',
});

/**
 * `cellSize`: o lado da célula (m) do nível da célula em avaliação (spec 050). Num campo de vários níveis, a regra o usa
 * para não pôr num nível grosso o detalhe que ele não representa (a largura de filtro de um ruído).
 */
export const cellSize = defineNode({
    name: 'input.cellSize',
    outputs: { value: 'f32' },
    code: wgslModule({
        name: 'read_cell_size',
        source: 'fn read_cell_size() -> f32 { return cell_size; }',
        requires: [cellFrame],
    }),
    fn: 'read_cell_size',
});
