import { describe, expect, it } from 'vitest';
import type {
    EngineCore,
    IndirectBufferSpec,
    StorageBufferSpec,
} from '../../../scene/contracts/gpu';
import { AttributeLayout, type AttributeDomain } from '../../../scene/graph/AttributeLayout';
import {
    compileSetGraph,
    scheduleOf,
    type PlannedNode,
    type SetGraphPlan,
} from '../../../scene/graph/compileSetGraph';
import { NodeGraph, graphArgument } from '../../../scene/graph/NodeGraph';
import { NodeGraphError } from '../../../scene/graph/NodeGraphError';
import { SetCountSchema } from '../../../scene/graph/SetCountSchema';
import type { SetNodeContext, SetNodeDefinition } from '../../../scene/graph/SetNode';
import { specName, workHarness } from '../../gpu/__tests__/helpers/workHarness';
import { recordingFrame } from '../../physics/__tests__/helpers/recordingFrame';
import { defaultNodeRegistry, nodes } from '../index';
import { storeAttribute } from '../set/attributes';
import { averageRule, cellAt, cellRepeat } from '../reference/cells';
import { cellNeighbor } from '../set/cellNeighbor';
import { cells, cellsRepeatBegin, cellsRepeatEnd } from '../set/cells';

// O campo em grade (spec 050, fase A): o conjunto de células, a regra por célula e a leitura das vizinhas. Aqui se
// confere a montagem dos programas, os passes e o plano; os números, contra a referência, em `setCellsReference`.

const counts: IndirectBufferSpec = {
    kind: 'buffer',
    subkind: 'indirect',
    discriminator: 'counts',
    byteSize: 8 * SetCountSchema.stride,
};

const storage = (discriminator: string): StorageBufferSpec => ({
    kind: 'buffer',
    subkind: 'storage',
    discriminator,
    byteSize: 1024,
});

function context(
    h: ReturnType<typeof workHarness>,
    layout: AttributeLayout,
    values: Record<string, unknown> = {},
    point: SetNodeContext['point'] = () => undefined,
): SetNodeContext {
    const set = (side: string, port: string, name: string) => ({
        buffer: storage(`${side}:${port}.${name}`),
        capacity: 64,
        slot: 2,
    });
    return {
        core: h.core,
        work: h.ctx,
        id: 'n',
        counts,
        input: (port, name) => set('in', port, name),
        output: (port, name) => set('out', port, name),
        point,
        layout,
        attributes: (side, port, domain: AttributeDomain) =>
            layout.schema(domain) === undefined
                ? undefined
                : { buffer: storage(`${side}:${port}.@${domain}`), capacity: 64, slot: 2 },
        values: () => values as never,
        target: () => undefined,
        targetSource: () => undefined,
        targetPool: () => undefined,
        resources: [],
        poolRange: () => undefined,
        track: () => undefined,
    };
}

const sourceOf = (core: EngineCore, discriminator: string): string => {
    const calls = (core.create as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const p = calls
        .map((c) => c[0] as { kind: string; shader?: { source: string } })
        .find((s) => s.kind === 'pipeline' && specName(s) === discriminator);
    if (p === undefined) throw new Error(`sem pipeline ${discriminator}`);
    return p.shader!.source;
};

function run(def: SetNodeDefinition, ctx: SetNodeContext) {
    const instance = def.create(ctx);
    instance.update();
    const rec = recordingFrame();
    instance.record(rec.frame);
    instance.dispose();
    return rec.passes.map((p) => [p.label, p.dispatches[0]]);
}

const layout = AttributeLayout.of([
    { name: 'height', type: 'f32', domain: 'cell' },
    { name: 'wet', type: 'bool', domain: 'cell' },
]);

describe('set.cells (spec 050, T001–T004)', () => {
    it('o layout tem o domínio da célula, com o registro gerado', () => {
        expect(layout.domain('cell').map((a) => a.name)).toEqual(['height', 'wet']);
        expect(layout.schema('cell')!.name).toMatch(/^CellAttributes_[0-9a-f]{8}$/);
        expect(layout.schema('point')).toBeUndefined();
    });

    it('cria largura × altura células e o registro da grade, num despacho', () => {
        const h = workHarness();
        const passes = run(cells, context(h, layout, { resolution: [8, 4], cell: 2 }));
        expect(passes).toEqual([['set.cells', [1, 256]]]);
        const source = sourceOf(h.core, 'n:cells_pipeline');
        expect(source).toContain('cell_grid_out[level] = CellGrid(');
        // Sem regra ligada, o centro é o do parâmetro.
        expect(source).toMatch(/fn cells_center\([^)]*\) -> vec3f \{\s*return position;/);
    });

    it('a capacidade é a da resolução, e a grade tem um registro', () => {
        const capacity = cells.capacity({ values: { resolution: [8, 4] }, input: () => 0 });
        expect(capacity).toEqual({ 'cells.cells': 32, 'cells.grid': 1 });
        const leveled = cells.capacity({
            values: { resolution: [8, 4], levels: 3 },
            input: () => 0,
        });
        expect(leveled).toEqual({ 'cells.cells': 96, 'cells.grid': 3 });
    });
});

describe('a regra por célula (spec 050, T005–T006)', () => {
    it('guarda o atributo com o contexto da célula: o centro, a posição na grade e a coluna e a linha', () => {
        const h = workHarness();
        const store = storeAttribute('height', 'f32', 'cell', 'cells');
        expect(run(store, context(h, layout)).map((p) => p[0])).toEqual(['set.storeAttribute']);
        const source = sourceOf(h.core, 'n:store_pipeline');
        expect(source).toContain('let grid = cell_grid_in[cell_level];');
        expect(source).toContain('if (grid.fresh == 0u) { return; }');
        expect(source).toContain(
            'cell_coord = vec2i(i32(within % grid.width), i32(within / grid.width));',
        );
        expect(source).toContain('var a = cell_attributes_in[i];');
        expect(source).toContain('a.height = store_attribute_value(position, normal, uv, i);');
        expect(source).toContain('cell_attributes_out[i] = a;');
        expect(store.through).toEqual({ cells: 'cells' });
    });

    it('por célula numa malha é recusado', () => {
        expect(() => storeAttribute('height', 'f32', 'cell', 'mesh')).toThrow(RangeError);
    });

    const position = graphArgument('position');
    const build = (first: boolean): NodeGraph =>
        new NodeGraph({
            nodes: {
                c: cells.with({ resolution: [8, 8] }),
                u: position,
                x: nodes.math.length,
                ...(first ? { seed: storeAttribute('height', 'f32', 'cell', 'cells') } : {}),
                left: cellNeighbor('height', 'f32', [-1, 0]).with({}),
                right: cellNeighbor('height', 'f32', [1, 0]).with({}),
                sum: nodes.math.add,
                blur: storeAttribute('height', 'f32', 'cell', 'cells'),
            },
            links: [
                ...(first
                    ? ([
                          ['c.cells', 'seed.cells'],
                          ['u.value', 'x.v'],
                          ['x.value', 'seed.value'],
                          ['seed.cells', 'blur.cells'],
                      ] as const)
                    : ([['c.cells', 'blur.cells']] as const)),
                ['left.value', 'sum.a'],
                ['right.value', 'sum.b'],
                ['sum.value', 'blur.value'],
            ],
        });
    const planOf = (g: NodeGraph): SetGraphPlan => compileSetGraph(g, (id) => g.node(id).values);

    it('a regra que lê vizinhas: a leitura sai do buffer de entrada do nó, com a borda repetida', () => {
        const g = build(true);
        const plan = planOf(g);
        const blur = plan.nodes.find((n) => n.id === 'blur')!;
        // Lê o buffer de quem guardou antes e grava num próprio: nunca lê o que escreve.
        expect(blur.attributeInputs.get('cells.cell')!.key).toBe('seed.cells.@cell');
        expect(blur.attributeOutputs.get('cells.cell')!.key).toBe('blur.cells.@cell');
        const fused = blur.points.get('value')!;
        const h = workHarness();
        run(
            blur.definition,
            context(h, plan.attributes, {}, () => ({
                module: fused.module,
                resource: fused.resource,
                params: {
                    kind: 'buffer',
                    subkind: 'uniform',
                    discriminator: 'params',
                    byteSize: 16,
                } as never,
            })),
        );
        const source = sourceOf(h.core, 'n:store_pipeline');
        expect(source).toContain('fn cell_neighbor_index(offset: vec2i) -> u32 {');
        expect(source).toContain('return cell_attributes_in[cell_neighbor_index(offset)].height;');
        expect(source).toContain('return cell_neighbor_height(vec2i(-1, 0));');
        expect(source).toContain('return cell_neighbor_height(vec2i(1, 0));');
        // O pronto (o valor nulo) saiu: só a leitura de verdade define a função.
        expect(source.match(/fn cell_neighbor_height\(/g)).toHaveLength(1);
    });

    it('ler a vizinha de um atributo que ninguém guardou antes é recusado na montagem', () => {
        expect(() => planOf(build(false))).toThrow(NodeGraphError);
    });
});

describe('a repetição (spec 050, T007)', () => {
    const position = graphArgument('position');
    const graph = (): NodeGraph =>
        new NodeGraph({
            nodes: {
                c: cells.with({ resolution: [8, 8] }),
                p: position,
                len: nodes.math.length,
                seed: storeAttribute('height', 'f32', 'cell', 'cells'),
                open: cellsRepeatBegin,
                left: cellNeighbor('height', 'f32', [-1, 0]).with({}),
                right: cellNeighbor('height', 'f32', [1, 0]).with({}),
                sum: nodes.math.add,
                blur: storeAttribute('height', 'f32', 'cell', 'cells'),
                close: cellsRepeatEnd.with({ times: 5, perFrame: 2 }),
            },
            links: [
                ['c.cells', 'seed.cells'],
                ['p.value', 'len.v'],
                ['len.value', 'seed.value'],
                ['seed.cells', 'open.cells'],
                ['open.cells', 'blur.cells'],
                ['left.value', 'sum.a'],
                ['right.value', 'sum.b'],
                ['sum.value', 'blur.value'],
                ['blur.cells', 'close.cells'],
                ['open.cells', 'close.begin'],
            ],
        });

    it('o plano tem a repetição: o nó que abre, o trecho e o que fecha', () => {
        const g = graph();
        const plan = compileSetGraph(g, (id) => g.node(id).values);
        const at = (id: string): number => plan.nodes.findIndex((n) => n.id === id);
        expect(plan.schedule).toEqual([
            { kind: 'node', node: at('c') },
            { kind: 'node', node: at('seed') },
            { kind: 'repeat', begin: at('open'), body: [at('blur')], end: at('close') },
        ]);
        // O nó que abre tem buffer próprio: é nele que o trecho lê, e para ele que a volta anterior é levada.
        const open = plan.nodes[at('open')]!;
        expect(open.attributeOutputs.get('cells.cell')!.key).toBe('open.cells.@cell');
        expect(plan.nodes[at('blur')]!.attributeInputs.get('cells.cell')).toBe(
            open.attributeOutputs.get('cells.cell'),
        );
        expect(plan.nodes[at('close')]!.attributeInputs.get('begin.cell')).toBe(
            open.attributeOutputs.get('cells.cell'),
        );
    });

    it('o nó que fecha diz as voltas e leva o resultado à entrada do trecho', () => {
        const h = workHarness();
        const instance = cellsRepeatEnd.create(context(h, layout, { times: 5, perFrame: 2 }));
        instance.update();
        expect(instance.repeats!()).toEqual({ times: 5, perFrame: 2 });
        const rec = recordingFrame();
        instance.record(rec.frame);
        expect(rec.passes).toHaveLength(0);
        instance.feedback!(rec.frame);
        expect(rec.passes.map((p) => p.label)).toEqual(['set.cellsRepeatEnd']);
        const source = sourceOf(h.core, 'n:back_pipeline');
        expect(source).toContain('cell_attributes_out[i] = cell_attributes_in[i];');
        instance.dispose();
    });

    /** Nós de mentira para a ordem de gravação: `fechos` dizem em que porta abre a repetição. */
    const fake = (ids: readonly string[], closers: Record<string, string>): PlannedNode[] =>
        ids.map(
            (id) =>
                ({
                    id,
                    definition: { repeat: id in closers ? { begin: closers[id] } : undefined },
                }) as unknown as PlannedNode,
        );

    it('um nó de fora no meio da ordem vai para antes; o que lê o trecho, para depois', () => {
        // a → abre → corpo → fecha; `lado` não depende do trecho; `leitor` lê o corpo.
        const nodes = fake(['a', 'abre', 'lado', 'corpo', 'leitor', 'fecha'], { fecha: 'begin' });
        const links: Record<string, Record<string, string>> = {
            abre: { cells: 'a' },
            lado: { cells: 'a' },
            corpo: { cells: 'abre' },
            leitor: { cells: 'corpo' },
            fecha: { cells: 'corpo', begin: 'abre' },
        };
        const schedule = scheduleOf(nodes, (id) => new Map(Object.entries(links[id] ?? {})));
        expect(schedule).toEqual([
            { kind: 'node', node: 0 },
            { kind: 'repeat', begin: 1, body: [3], end: 5 },
            { kind: 'node', node: 2 },
            { kind: 'node', node: 4 },
        ]);
    });

    it('uma repetição dentro de outra é recusada', () => {
        const nodes = fake(['a', 'abre1', 'abre2', 'fecha2', 'fecha1'], {
            fecha1: 'begin',
            fecha2: 'begin',
        });
        const links: Record<string, Record<string, string>> = {
            abre1: { cells: 'a' },
            abre2: { cells: 'abre1' },
            fecha2: { cells: 'abre2', begin: 'abre2' },
            fecha1: { cells: 'fecha2', begin: 'abre1' },
        };
        expect(() => scheduleOf(nodes, (id) => new Map(Object.entries(links[id] ?? {})))).toThrow(
            NodeGraphError,
        );
    });
});

describe('a referência do campo em grade (spec 050, T009)', () => {
    it('a borda repete a célula mais perto', () => {
        const field = { width: 2, height: 2, values: Float64Array.of(1, 2, 3, 4) };
        expect(cellAt(field, 0, 0, -1, 0)).toBe(1);
        expect(cellAt(field, 1, 1, 1, 1)).toBe(4);
        expect(cellAt(field, 0, 1, 0, -1)).toBe(1);
    });

    it('a difusão de um pico conserva a soma no interior e alarga a cada volta', () => {
        const n = 33;
        const values = new Float64Array(n * n);
        values[16 * n + 16] = 1;
        const out = cellRepeat({ width: n, height: n, values }, 10, averageRule);
        const sum = out.values.reduce((a, v) => a + v, 0);
        // Em 10 voltas o pico não chega à borda (a 16 células): a soma é a de antes.
        expect(sum).toBeCloseTo(1, 12);
        expect(out.values[16 * n + 16]!).toBeLessThan(0.1);
        expect(out.values[16 * n + 26]!).toBeGreaterThan(0);
        expect(out.values[16 * n + 27]!).toBe(0);
    });
});

describe('a serialização dos nós do campo em grade (spec 050, T010)', () => {
    it('o registro refaz pelo nome o nó que lê a vizinha, o que guarda por célula e os da repetição', () => {
        const neighbor = cellNeighbor('height', 'f32', [-1, 2]);
        expect(neighbor.name).toBe('input.cellNeighbor.height.f32.-1.2');
        expect(defaultNodeRegistry.get(neighbor.name)).toBe(neighbor);
        const store = storeAttribute('height', 'f32', 'cell', 'cells');
        expect(defaultNodeRegistry.get(store.name)).toBe(store);
        expect(defaultNodeRegistry.get('set.cells')).toBe(cells);
        expect(defaultNodeRegistry.get('set.cellsRepeatBegin')).toBe(cellsRepeatBegin);
        expect(defaultNodeRegistry.get('set.cellsRepeatEnd')).toBe(cellsRepeatEnd);
        expect(defaultNodeRegistry.get('input.cellNeighbor.height.f32.x.0')).toBeUndefined();
    });
});
