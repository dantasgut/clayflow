import type { ExtensionParamValue } from '../../../scene/contracts/ExtensionParams';
import type { AttributeLayout } from '../../../scene/graph/AttributeLayout';
import { defineSetNode, setPointInput } from '../../../scene/graph/SetNode';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { attributeBuffer } from './attributeShaders';
import { setCount } from '../../gpu/compute/shaders';
import type { SetNodeContext } from '../../../scene/graph/SetNode';
import type { StorageBufferSpec } from '../../../scene/contracts/gpu';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { bindPoints } from '../../../scene/shaders/bindPoints';
import {
    CELLS,
    CellCopyParamsSchema,
    CellsMeshParamsSchema,
    CellsParamsSchema,
    MESH,
} from './schemas';
import {
    cellsCenter,
    cellsMeshHeight,
    cellsMeshMark,
    cellsMeshShift,
    setCells,
    setCellsMesh,
    setCellsMeshTriangles,
    setCommon,
    setResources as R,
} from './shaders';
import { fusedKernel } from './mesh';
import { elementFieldTarget } from './attributes';
import { SetNodeKernels } from './SetNodeKernels';

// O campo em grade do Grafo de Geometria (spec 050, P1): um conjunto de células numa grade regular do plano xz, com
// valores por célula guardados como atributos com nome (o domínio `cell` do layout da 049). A regra de uma célula é a
// de qualquer atributo (`set.storeAttribute` na geometria `cells`), e lê também as células vizinhas (`cellNeighbor`).

/** A resolução (largura, altura) do campo: inteiros ≥ 1. */
function cellsResolution(values: Readonly<Record<string, ExtensionParamValue>>): [number, number] {
    const r = (values.resolution as readonly number[] | undefined) ?? [64, 64];
    return [Math.max(1, Math.floor(r[0] ?? 1)), Math.max(1, Math.floor(r[1] ?? 1))];
}

/** Os níveis do campo: inteiro de 1 a 16. */
function cellsLevels(values: Readonly<Record<string, ExtensionParamValue>>): number {
    return Math.min(16, Math.max(1, Math.floor((values.levels as number | undefined) ?? 1)));
}

const centerTarget = elementFieldTarget(
    'set.cells.center',
    'cells_center_graph',
    'CellsCenterParams',
    'vec3f',
);

/**
 * `set.cells`: o campo em grade vazio — `resolution` amostras (padrão 64 × 64) de lado `cell` (m, padrão 1) no plano
 * y = 0, em volta de `center` (x, z; padrão a origem), no referencial do dono do grafo. A amostra (x, y) fica em
 * origem + (x, y) · célula. Os valores entram como atributos por célula
 * (`storeAttribute(nome, tipo, 'cell', 'cells')`).
 *
 * Com `levels` > 1, o campo tem vários níveis em volta do mesmo centro, o nível l com a célula dobrada l vezes (o
 * detalhe perto, a extensão longe), e o centro de cada um fica preso à grade dele: as amostras caem sempre nos mesmos
 * pontos do plano, e o nível só é refeito quando o centro anda duas células dele. A entrada `center` aceita uma regra
 * (o centro que acompanha a vista: `nodes.view.position`); ela recebe o parâmetro `center` em `position` e o
 * nível em `index`. Um nível que não mudou de lugar não é refeito pelos nós seguintes — a menos que o conteúdo mude com
 * o tempo (`animated: 1`: as ondas de um mar). Com `reach` > 0 o detalhe acompanha também a altura: com o centro a mais
 * de `reach` do plano do campo (y = `ground`), a célula de todos os níveis dobra a cada vez que a altura dobra — de
 * cima se vê mais longe e com menos detalhe.
 */
export const cells = defineSetNode({
    name: 'set.cells',
    inputs: { center: setPointInput(centerTarget, cellsCenter, 'cells_center') },
    outputs: { cells: CELLS },
    params: {
        resolution: { type: 'vec2u', default: [64, 64] },
        cell: { type: 'f32', default: 1 },
        center: { type: 'vec2f', default: [0, 0] },
        levels: { type: 'u32', default: 1 },
        animated: { type: 'u32', default: 0 },
        reach: { type: 'f32', default: 0 },
        ground: { type: 'f32', default: 0 },
    },
    capacity: ({ values }) => {
        const [w, h] = cellsResolution(values);
        const levels = cellsLevels(values);
        return { 'cells.cells': w * h * levels, 'cells.grid': levels };
    },
    create: (c) => {
        const k = new SetNodeKernels(c, CellsParamsSchema);
        const { shader, bindings } = fusedKernel(setCells, cellsCenter, c.point('center'));
        k.kernel('cells', shader, 'cells_main', [
            ...bindings,
            [R.cellsParams, k.params],
            [R.cellGridOut, c.output('cells', 'grid').buffer],
        ]);
        let levels = 1;
        let generation = 0;
        return {
            update: () => {
                const values = c.values();
                const [width, height] = cellsResolution(values);
                const center = (values.center as readonly number[] | undefined) ?? [0, 0];
                levels = cellsLevels(values);
                // Valores novos no grafo: todos os níveis são refeitos na próxima gravação.
                generation = (generation + 1) >>> 0;
                k.write({
                    width,
                    height,
                    cell: Math.max(1e-6, (values.cell as number | undefined) ?? 1),
                    levels,
                    center_x: center[0] ?? 0,
                    center_z: center[1] ?? 0,
                    generation,
                    always: ((values.animated as number | undefined) ?? 0) > 0 ? 1 : 0,
                    reach: (values.reach as number | undefined) ?? 0,
                    ground: (values.ground as number | undefined) ?? 0,
                    _pad0: 0,
                    _pad1: 0,
                });
            },
            record: (frame) => {
                k.direct(frame, 'set.cells', 'cells', levels);
            },
            dispose: () => {
                k.dispose();
            },
        };
    },
});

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

/** Os vértices de um anel da malha em anéis de `n` células por lado (o mesmo número do kernel). */
function ringVertices(n: number): number {
    const [q, h] = [n / 4, n / 2];
    return (
        (n + 1) * (q + 1)
        + (n + 1) * q
        + (q + 1) * (h + 2)
        + q * (h + 2)
        + 2 * (h + 2)
        + 2 * (h + 1)
    );
}

const heightReaders = new Map<string, WgslModule>();

/**
 * A leitura do atributo de altura `name` no buffer de atributos por célula, para o layout do grafo: a implementação
 * do ponto `cellsMeshHeight` (`cells_mesh_height(índice)`), para quem lê as alturas de um campo em grade.
 */
export function cellHeightReader(layout: AttributeLayout, name: string): WgslModule {
    const schema = layout.schema('cell')!;
    const key = `${schema.name}:${name}`;
    let module = heightReaders.get(key);
    if (module === undefined) {
        const buffer = attributeBuffer(schema, 'cell', 'in');
        module = wgslModule({
            name: `cells_mesh_height_${name}_${schema.name}`,
            source: `// A altura da amostra \`index\`: o atributo '${name}' por célula (spec 050; gerado do layout).\nfn cells_mesh_height(index: u32) -> f32 {\n    return ${buffer.name}[index].${name};\n}`,
            requires: [buffer],
            structs: [schema],
        });
        heightReaders.set(key, module);
    }
    return module;
}

const shiftReaders = new Map<string, WgslModule>();

/** A leitura do atributo de deslocamento `name` (um `vec3f`) por célula, para o layout do grafo. */
function cellShiftReader(layout: AttributeLayout, name: string): WgslModule {
    const schema = layout.schema('cell')!;
    const key = `${schema.name}:${name}`;
    let module = shiftReaders.get(key);
    if (module === undefined) {
        const buffer = attributeBuffer(schema, 'cell', 'in');
        module = wgslModule({
            name: `cells_mesh_shift_${name}_${schema.name}`,
            source: `// O deslocamento da amostra \`index\`: o atributo '${name}' por célula (spec 050; gerado do layout).\nfn cells_mesh_shift(index: u32) -> vec3f {\n    return ${buffer.name}[index].${name};\n}`,
            requires: [buffer],
            structs: [schema],
        });
        shiftReaders.set(key, module);
    }
    return module;
}

const markReaders = new Map<string, WgslModule>();

/** A leitura do atributo de marcas `name` (um `vec3f`: x e y vão à coordenada de textura) por célula. */
function cellMarkReader(layout: AttributeLayout, name: string): WgslModule {
    const schema = layout.schema('cell')!;
    const key = `${schema.name}:${name}`;
    let module = markReaders.get(key);
    if (module === undefined) {
        const buffer = attributeBuffer(schema, 'cell', 'in');
        module = wgslModule({
            name: `cells_mesh_mark_${name}_${schema.name}`,
            source: `// A coordenada de textura da amostra \`index\`: x e y do atributo '${name}' por célula (spec 050; gerado do layout).\nfn cells_mesh_mark(index: u32, plane: vec2f) -> vec2f {\n    return ${buffer.name}[index].${name}.xy;\n}`,
            requires: [buffer],
            structs: [schema],
        });
        markReaders.set(key, module);
    }
    return module;
}

const meshes = new Map<string, ReturnType<typeof defineSetNode>>();

/**
 * `cellsMesh(altura, deslocamento?, marcas?)`: a malha em anéis de um campo em grade (spec 050) — o nível 0 inteiro e, de cada nível seguinte, o
 * anel em volta do anterior, com a altura do atributo por célula `height` (um `f32`), a normal pela inclinação e, como
 * coordenada de textura, a posição no plano em metros. Com `shift` (um atributo `vec3f` por célula: as ondas de um mar),
 * o vértice sai do lugar em x e em z pelo deslocamento; a coordenada de textura segue sendo o ponto do plano de antes. Com
 * `marks` (um atributo `vec3f` por célula), a coordenada de textura leva o x e o y dele no lugar do ponto do plano — as
 * marcas do relevo que o material lê (o leito e a margem dos rios). Sem fresta entre níveis: junto à borda de fora de um nível os
 * vértices e as alturas passam aos do nível seguinte.
 *
 * A contagem de vértices e de triângulos e os índices são fixos — não dependem de onde o campo está —, então quem lê a
 * malha a cada quadro (a estrutura de raios) só a reajusta. O campo tem de ser quadrado, com n + 1 amostras por lado e
 * n múltiplo de 8 (n ≥ 16): com `resolution: [257, 257]` e 10 níveis, cerca de 1 milhão de triângulos.
 *
 * @throws RangeError na criação do grafo se a resolução do campo não serve.
 */
export function cellsMesh(
    height = 'height',
    shift?: string,
    marks?: string,
): ReturnType<typeof defineSetNode> {
    const key =
        marks !== undefined
            ? `${height}.${shift ?? '-'}.${marks}`
            : shift === undefined
              ? height
              : `${height}.${shift}`;
    const known = meshes.get(key);
    if (known !== undefined) return known;
    /** As células por lado e os níveis do campo de entrada, pelas capacidades dele. */
    const shape = (samples: number, levels: number): [number, number] => {
        const side = Math.round(Math.sqrt(samples / levels));
        const n = side - 1;
        if (side * side * levels !== samples || n < 16 || n % 8 !== 0)
            throw new RangeError(
                `set.cellsMesh: o campo tem de ser quadrado com n + 1 amostras por lado, n múltiplo de 8 e ≥ 16 (${samples} amostras em ${levels} níveis).`,
            );
        return [n, levels];
    };
    const node = defineSetNode({
        name: `set.cellsMesh.${key}`,
        inputs: { cells: CELLS },
        outputs: { mesh: MESH },
        attributes: {
            reads: [
                { name: height, domain: 'cell' },
                ...(shift === undefined ? [] : [{ name: shift, domain: 'cell' as const }]),
                ...(marks === undefined ? [] : [{ name: marks, domain: 'cell' as const }]),
            ],
        },
        capacity: ({ input }) => {
            const [n, levels] = shape(input('cells', 'cells'), input('cells', 'grid'));
            return {
                'mesh.vertices': (n + 1) * (n + 1) + (levels - 1) * ringVertices(n),
                'mesh.triangles': 2 * n * n + (levels - 1) * ((3 * n * n) / 2),
            };
        },
        create: (c) => {
            const k = new SetNodeKernels(c, CellsMeshParamsSchema);
            const cellsIn = c.input('cells', 'cells');
            const [n, levels] = shape(cellsIn.capacity, c.input('cells', 'grid').capacity);
            const attributes = c.attributes('input', 'cells', 'cell');
            const schema = c.layout.schema('cell');
            const shader =
                attributes === undefined || schema === undefined
                    ? setCellsMesh
                    : bindPoints(
                          setCellsMesh,
                          new Map([
                              [cellsMeshHeight, cellHeightReader(c.layout, height)],
                              ...(shift === undefined
                                  ? []
                                  : ([
                                        [cellsMeshShift, cellShiftReader(c.layout, shift)],
                                    ] as const)),
                              ...(marks === undefined
                                  ? []
                                  : ([[cellsMeshMark, cellMarkReader(c.layout, marks)]] as const)),
                          ]),
                      );
            const vertices = c.output('mesh', 'vertices');
            const triangles = c.output('mesh', 'triangles');
            k.kernel('vertices', shader, 'cells_mesh_vertices_main', [
                [R.cellsMesh, k.params],
                [R.cellGridIn, c.input('cells', 'grid').buffer],
                ...(attributes === undefined || schema === undefined
                    ? []
                    : [[attributeBuffer(schema, 'cell', 'in'), attributes.buffer] as const]),
                [R.verticesOut, vertices.buffer],
            ]);
            k.kernel('triangles', setCellsMeshTriangles, 'cells_mesh_triangles_main', [
                [R.cellsMesh, k.params],
                [R.trianglesOut, triangles.buffer],
            ]);
            return {
                update: () => {
                    k.write({ cells: n, levels });
                },
                record: (frame) => {
                    k.direct(frame, 'set.cellsMesh', 'vertices', vertices.capacity);
                    k.direct(frame, 'set.cellsMesh', 'triangles', triangles.capacity / 2);
                },
                dispose: () => {
                    k.dispose();
                },
            };
        },
    });
    meshes.set(key, node);
    return node;
}
