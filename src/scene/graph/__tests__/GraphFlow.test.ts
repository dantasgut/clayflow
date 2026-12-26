import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProbeBodySchema, probeScene } from '../../__tests__/helpers/probeFlow';
import { Entity } from '../../contracts/Entity';
import type { Resource } from '../../contracts/Resource';
import { ResourceState } from '../../contracts/ResourceState';
import { FieldType } from '../../descriptors/FieldType';
import type { GPUDescriptor } from '../../descriptors/GPUDescriptor';
import { StructSchema } from '../../descriptors/StructSchema';
import type { PipelineDescriptor } from '../../descriptors/PipelineDescriptor';
import { GraphFlow } from '../GraphFlow';
import { graphArgument, NodeGraph } from '../NodeGraph';
import { SetCountSchema } from '../SetCountSchema';
import { SetGraph } from '../SetGraph';
import { defineSetNode } from '../SetNode';
import { add } from './probeGraph';
import { clock, created, filter, map, NUMS, sink, source } from './probeSetGraph';

const chain = (n = 100) =>
    new NodeGraph({
        nodes: {
            src: source.with({ n }),
            m: map,
            f: filter,
            snk: sink,
            x: graphArgument('x'),
            w: add,
        },
        links: [
            ['src.out', 'm.in'],
            ['m.out', 'f.in'],
            ['f.out', 'snk.in'],
            ['x.value', 'w.a'],
            ['w.value', 'm.weight'],
        ],
    });

async function scene(graph: NodeGraph) {
    const s = await probeScene();
    const registration = s.scene.flows.register((ctx) => new GraphFlow(ctx), {
        type: 'setGraph',
        phase: 'transform',
    });
    const set = new SetGraph({ graph });
    const id = s.scene.world.insert(set);
    const flow = registration.flow;
    return { ...s, set, id, flow };
}

/** Geometria escrita pelo grafo (o alvo): só os vértices, escritos pela GPU. */
class ProbeTarget extends Entity implements Resource {
    state: ResourceState = ResourceState.Uninitialized;
    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'vertices',
                role: 'storage-rw',
                schema: ProbeBodySchema,
                count: 4,
                upload: 'never',
            },
        ];
    }
    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}

/** Uma peça com faixa num pool (o que as cópias de um grafo escrevem). */
const ProbePieceSchema = new StructSchema('ProbePiece', { v: FieldType.vec4f });
class ProbePiece extends Entity implements Resource {
    state: ResourceState = ResourceState.Uninitialized;
    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'transform',
                role: 'storage-rw',
                schema: ProbePieceSchema,
                storage: 'pool',
                count: 4,
                upload: 'never',
            },
        ];
    }
    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}

const recorded = (): number[] => created.map((i) => i.record.mock.calls.length);

describe('GraphFlow (spec 031, T068)', () => {
    beforeEach(() => {
        created.length = 0;
    });

    it('cria uma instância por nó, com conjuntos, registros de contagem e grafo de ponto fundido', async () => {
        const s = await scene(chain());
        s.frame();
        expect(created).toHaveLength(4);
        const [src, m, f] = created;
        const so = src!.ctx.output('out', 'values');
        expect(so.capacity).toBe(100);
        expect(so.buffer.byteSize).toBe(100 * 4 > 16 ? 400 : 16);
        expect(m!.ctx.input('in', 'values')).toEqual(so);
        expect(m!.ctx.output('out', 'values').slot).toBe(so.slot);
        expect(f!.ctx.output('out', 'values').slot).toBe(1);
        expect(m!.ctx.point('weight')?.module.source).toContain('fn probe_weight(x: f32)');
        expect(src!.ctx.point('weight')).toBeUndefined();
        expect(src!.ctx.values()).toEqual({ n: 100 });
        expect(src!.ctx.counts.byteSize).toBe(2 * SetCountSchema.stride);
        expect(s.counting.stats().creates.get('buffer/indirect')).toBe(1);
        for (const i of created) expect(i.update).toHaveBeenCalledTimes(1);
    });

    it('grava em ordem só quando desatualizado; parado, nada é refeito; valor novo refaz sem recriar', async () => {
        const s = await scene(chain());
        s.frame();
        expect(recorded()).toEqual([1, 1, 1, 1]);
        const order = created.map((i) => i.record.mock.invocationCallOrder[0]!);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        s.frame();
        s.frame();
        expect(recorded()).toEqual([1, 1, 1, 1]);
        expect(s.flow!.isStale(s.id)).toBe(false);
        // Valor novo sem mudar capacidade (peso do filtro): as instâncias recebem update e o grafo é refeito.
        s.set.values.f_keep = 0.25;
        s.frame();
        expect(created).toHaveLength(4);
        expect(created[2]!.update).toHaveBeenCalledTimes(2);
        expect(recorded()).toEqual([2, 2, 2, 2]);
        s.frame();
        expect(recorded()).toEqual([2, 2, 2, 2]);
    });

    it('capacidade nova (valor) ou topologia nova (setGraph): instâncias recriadas e conjuntos realocados', async () => {
        const s = await scene(chain(100));
        s.frame();
        const first = [...created];
        s.set.values.src_n = 300;
        s.frame();
        expect(created).toHaveLength(8);
        for (const i of first) expect(i.dispose).toHaveBeenCalledTimes(1);
        expect(created[4]!.ctx.output('out', 'values').capacity).toBe(300);
        s.set.setGraph(
            new NodeGraph({ nodes: { a: source, b: sink }, links: [['a.out', 'b.in']] }),
        );
        s.frame();
        expect(created).toHaveLength(10);
        expect(created.slice(-2).map((i) => i.record.mock.calls.length)).toEqual([1, 1]);
    });

    it('nó dependente do tempo: refeito a cada quadro', async () => {
        const s = await scene(
            new NodeGraph({ nodes: { c: clock, k: sink }, links: [['c.out', 'k.in']] }),
        );
        s.frame();
        s.frame();
        s.frame();
        expect(recorded()).toEqual([3, 3]);
    });

    it('com alvo, marca os vértices dele como produzidos nos quadros em que grava (spec 033)', async () => {
        const s = await probeScene();
        s.scene.flows.register((ctx) => new GraphFlow(ctx, { target: ProbeTarget }), {
            type: 'setGraph',
            phase: 'transform',
        });
        const target = new ProbeTarget();
        s.scene.world.insert(new SetGraph({ graph: chain() }).add(target));
        s.frame();
        expect(s.scene.resourceSystem.isProduced(target, 'vertices')).toBe(true);
        s.frame();
        expect(s.scene.resourceSystem.isProduced(target, 'vertices')).toBe(false);
    });

    it('nó que pede o alvo sem a entidade o ter: avisa; o alvo acrescentado depois é entregue ao nó (N2)', async () => {
        const s = await probeScene();
        s.scene.flows.register((ctx) => new GraphFlow(ctx, { target: ProbeTarget }), {
            type: 'setGraph',
            phase: 'transform',
        });
        const missing: { nodes: readonly string[]; target: string }[] = [];
        s.scene.events.on('graphTargetMissing', (e) => missing.push(e));
        const set = new SetGraph({ graph: chain() });
        s.scene.world.insert(set);
        s.frame();
        // Os nós de prova não pedem o alvo ao serem criados: nenhum aviso.
        expect(missing).toEqual([]);
        const sinkOf = () => created.findLast((i) => i.ctx.id.endsWith(':snk'))!;
        expect(sinkOf().ctx.target('vertices')).toBeUndefined();
        // Um nó que pede o alvo na criação (como `set.meshOutput`): o grafo refeito avisa.
        const asking = {
            ...sink,
            create: (c: Parameters<typeof sink.create>[0]) => (
                c.target('vertices'),
                sink.create(c)
            ),
        };
        set.setGraph(
            new NodeGraph({
                nodes: { src: source.with({ n: 8 }), snk: asking },
                links: [['src.out', 'snk.in']],
            }),
        );
        s.frame();
        expect(missing).toEqual([
            { entityId: expect.anything(), nodes: ['snk'], target: 'ProbeTarget' },
        ]);
        // A geometria entra depois: a entidade troca de entrada no slot e o grafo é refeito com o alvo.
        const target = new ProbeTarget();
        s.scene.world.attach(set, target);
        s.frame();
        expect(missing).toHaveLength(1);
        expect(sinkOf().ctx.target('vertices')).toBe(
            s.scene.resourceSystem.bufferOf(target, 'vertices'),
        );
        expect(s.scene.resourceSystem.isProduced(target, 'vertices')).toBe(true);
    });

    it('as contagens do grafo podem ser lidas sob pedido: o descritor dos registros e os conjuntos (N3)', async () => {
        const s = await scene(chain(100));
        s.frame();
        const counts = s.flow!.countsOf(s.id)!;
        expect(counts.descriptor).toMatch(/:counts$/);
        expect(counts.sets.map((c) => c.capacity)).toEqual([100, 100, 100]);
        // O descritor é o dos registros `SetCount` do trabalho do estágio (com o campo `dropped`): lido de volta só sob
        // pedido (`resourceSystem.read`); a leitura na GPU é conferida no smoke `nodeGraphs`.
        const descriptor = counts.resource.getDescriptors().find((d) => d.id === counts.descriptor);
        expect(descriptor?.schema).toBe(SetCountSchema);
        expect(SetCountSchema.unpack(SetCountSchema.pack({ dropped: 7 })).dropped).toBe(7);
        expect(s.flow!.countsOf(999 as never)).toBeUndefined();
    });

    it('faixa de uma peça que entra: só o grafo que pediu um pool é refeito — o outro guarda instâncias e conjuntos', async () => {
        const s = await probeScene();
        const pieces = [new ProbePiece(), new ProbePiece()];
        s.scene.world.insert(pieces[0]!);
        const registration = s.scene.flows.register(
            (ctx) =>
                new GraphFlow(ctx, {
                    ranges: [
                        { type: ProbePiece, descId: 'transform', poolKey: ProbePieceSchema.name },
                    ],
                }),
            { type: 'setGraph', phase: 'transform' },
        );
        expect(registration.flow).toBeDefined();
        // O grafo que não escreve em pool nenhum (a fonte e o destino de prova).
        const plain = new NodeGraph({
            nodes: { src: source.with({ n: 8 }), snk: sink },
            links: [['src.out', 'snk.in']],
        });
        // O grafo cujo destino pede a faixa da peça no pool.
        const ranged = defineSetNode({
            name: 'probe.ranged',
            inputs: { in: NUMS },
            create: (ctx) => {
                ctx.poolRange(pieces[0]!, 'transform');
                const i = {
                    ctx,
                    update: vi.fn<() => void>(),
                    record: vi.fn<(frame: unknown) => void>(),
                    dispose: vi.fn<() => void>(),
                };
                created.push(i);
                return i;
            },
        });
        const pooled = new NodeGraph({
            nodes: { src: source.with({ n: 8 }), out: ranged },
            links: [['src.out', 'out.in']],
        });
        s.scene.world.insert(new SetGraph({ graph: plain }));
        s.frame();
        s.scene.world.insert(new SetGraph({ graph: pooled }));
        s.frame();
        expect(created).toHaveLength(4);
        const [plainSource, plainSink, pooledSource, pooledOut] = created;
        // Outra peça entra na cena: as faixas do pool mudam.
        s.scene.world.insert(pieces[1]!);
        s.frame();
        expect(plainSource!.dispose).not.toHaveBeenCalled();
        expect(plainSink!.dispose).not.toHaveBeenCalled();
        expect(pooledSource!.dispose).toHaveBeenCalledTimes(1);
        expect(pooledOut!.dispose).toHaveBeenCalledTimes(1);
        // Só o grafo com pool foi criado de novo: duas instâncias a mais.
        expect(created).toHaveLength(6);
    });

    it('saída da entidade: instâncias liberadas', async () => {
        const s = await scene(chain());
        s.frame();
        s.scene.world.remove(s.set);
        s.frame();
        for (const i of created) expect(i.dispose).toHaveBeenCalledTimes(1);
    });

    it('capacidade excedida: avisa os conjuntos e os tetos dos nós que passaram, uma vez por excesso (spec 049, FR-028)', async () => {
        const s = await scene(chain());
        const events: {
            entityId: number;
            sets: readonly { key: string; capacity: number; requested: number }[];
        }[] = [];
        s.scene.events.on('graphCapacityExceeded', (e) => events.push(e as never));
        s.frame();
        const flow = s.flow as unknown as {
            running: Map<number, { instances: { limits?: () => unknown }[] }>;
            reportCapacity(r: unknown, record: Record<string, unknown> | undefined): void;
        };
        const r = flow.running.get(s.id)!;
        // Sem leitura, ou sem excesso: nada.
        flow.reportCapacity(r, undefined);
        flow.reportCapacity(r, { count: [100, 40], dropped: [0, 0] });
        expect(events).toEqual([]);
        // O filtro (contagem da GPU, registro 1, capacidade 100) pediu 130.
        flow.reportCapacity(r, { count: [100, 100], dropped: [0, 30] });
        expect(events).toHaveLength(1);
        expect(events[0]!.entityId).toBe(s.id);
        expect(events[0]!.sets).toEqual([{ key: 'f.out.values', capacity: 100, requested: 130 }]);
        // O mesmo excesso não avisa de novo; outro excesso, sim.
        flow.reportCapacity(r, { count: [100, 100], dropped: [0, 30] });
        expect(events).toHaveLength(1);
        // O teto de um nó (a saída no alvo): o conjunto do registro 1 chega com 100, o nó só grava 64.
        r.instances[3]!.limits = () => [{ name: 'vertices', slot: 1, capacity: 64 }];
        flow.reportCapacity(r, { count: [100, 100], dropped: [0, 0] });
        expect(events).toHaveLength(2);
        expect(events[1]!.sets).toEqual([{ key: 'snk.vertices', capacity: 64, requested: 100 }]);
        // Voltou a caber: o aviso seguinte de excesso sai de novo.
        flow.reportCapacity(r, { count: [100, 60], dropped: [0, 0] });
        flow.reportCapacity(r, { count: [100, 100], dropped: [0, 0] });
        expect(events).toHaveLength(3);
    });
});
