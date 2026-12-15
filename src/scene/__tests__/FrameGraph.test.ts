import { describe, expect, it } from 'vitest';
import {
    buildFrameGraph,
    FrameGraphError,
    frameNodeName,
    type FrameNode,
} from '../flows/FlowRegistry';
import { frameAccess, use, type FrameAccess } from '../flows/frameAccess';
import type { Phase } from '../flows/Phase';
import { StructSchema } from '../descriptors/StructSchema';

const node = (
    type: string,
    phase: Phase,
    accesses: readonly FrameAccess[],
    bodyType?: string,
): FrameNode => ({
    type,
    phase,
    accesses,
    ...(bodyType === undefined ? {} : { bodyType }),
});

const read = (pool: string, lag = 0): FrameAccess => use.pool(pool, { lag });
const write = (pool: string, after: readonly string[] = []): FrameAccess =>
    use.pool(pool, { access: 'write', after });
const readWrite = (pool: string, after: readonly string[] = []): FrameAccess =>
    use.pool(pool, { access: 'readWrite', after });

const types = (nodes: readonly FrameNode[]): string[] => nodes.map(frameNodeName);

/** Todas as ordens de entrada de uma lista pequena. */
function permutations<T>(items: readonly T[]): T[][] {
    if (items.length <= 1) return [[...items]];
    return items.flatMap((item, i) =>
        permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
    );
}

describe('frameAccess (spec 043)', () => {
    it('monta as chaves dos dados e os padrões', () => {
        // Arrange
        const schema = new StructSchema('Alvos', {});

        // Act
        const pool = use.pool('Transform');
        const descriptor = use.descriptor(schema, 'color', { access: 'write' });
        const work = use.work('forward', 'hzb', { lag: 1 });

        // Assert
        expect(pool).toEqual({
            datum: 'pool:Transform',
            access: 'read',
            lag: 0,
            after: [],
            scope: 'all',
            previous: false,
            source: 'uses',
        });
        expect(descriptor.datum).toBe('desc:Alvos.color');
        expect(descriptor.access).toBe('write');
        expect(work.datum).toBe('work:forward.hzb');
        expect(work.lag).toBe(1);
    });

    it("recusa 'after' com atraso e atraso inválido", () => {
        expect(() => use.pool('A', { after: ['x'], lag: 1 })).toThrow(/quadro anterior/);
        expect(() => frameAccess('pool:A', { lag: -1 }, 'slot')).toThrow(/atraso inválido/);
        expect(() => frameAccess('pool:A', { lag: 0.5 }, 'slot')).toThrow(/atraso inválido/);
    });
});

describe('buildFrameGraph (spec 043)', () => {
    it('põe quem escreve um dado antes de quem o lê no mesmo quadro', () => {
        // Arrange: o leitor numa fase anterior à do escritor — a ordem tem de sair do dado, não da fase.
        const reader = node('leitor', 'physics', [read('A')]);
        const writer = node('escritor', 'forward', [write('A')]);

        // Act
        const graph = buildFrameGraph([reader, writer]);

        // Assert
        expect(types(graph.order)).toEqual(['escritor', 'leitor']);
        expect(graph.edges).toEqual([{ from: writer, to: reader, datum: 'pool:A' }]);
    });

    it('não cria dependência para a leitura de um quadro anterior', () => {
        // Arrange: cada um lê do quadro anterior o que o outro escreve — sem atraso seria um ciclo.
        const a = node('a', 'forward', [write('A'), read('B', 1)]);
        const b = node('b', 'shadow', [write('B'), read('A', 1)]);

        // Act
        const graph = buildFrameGraph([a, b]);

        // Assert
        expect(graph.edges).toEqual([]);
        expect(types(graph.order)).toEqual(['b', 'a']);
    });

    it('recusa um ciclo nomeando os estágios e os dados', () => {
        // Arrange
        const a = node('a', 'forward', [write('A'), read('B')]);
        const b = node('b', 'forward', [write('B'), read('A')]);

        // Act
        let error: unknown;
        try {
            buildFrameGraph([a, b]);
        } catch (e) {
            error = e;
        }

        // Assert
        expect(error).toBeInstanceOf(FrameGraphError);
        const e = error as FrameGraphError;
        expect(e.code).toBe('cycle');
        expect([...e.flows].sort()).toEqual(['a', 'b']);
        expect([...e.data].sort()).toEqual(['pool:A', 'pool:B']);
        expect(e.message).toContain("'a'");
        expect(e.message).toContain("'pool:B'");
    });

    it('recusa dois escritores do mesmo dado sem sequência declarada', () => {
        // Arrange
        const a = node('desenho', 'forward', [write('cor')]);
        const b = node('ceu', 'forward', [readWrite('cor')]);

        // Act + Assert
        expect(() => buildFrameGraph([a, b])).toThrow(FrameGraphError);
        try {
            buildFrameGraph([a, b]);
        } catch (e) {
            const error = e as FrameGraphError;
            expect(error.code).toBe('unordered-writers');
            expect([...error.flows].sort()).toEqual(['ceu', 'desenho']);
            expect(error.data).toEqual(['pool:cor']);
        }
    });

    it('quem soma (accumulate) não pede sequência entre si; vem antes de quem lê e de quem aplica o total (C6)', () => {
        // Arrange: os solvers somam a reação nos corpos; o estágio da reação a aplica e zera; outro lê.
        const sum = (pool: string): FrameAccess => use.pool(pool, { access: 'accumulate' });
        const sph = node('sph', 'physics', [sum('reacao')]);
        const pano = node('pano', 'physics', [sum('reacao')]);
        const aplica = node('aplica', 'physics', [readWrite('reacao', ['sph', 'pano'])]);
        const olha = node('olha', 'post', [read('reacao')]);

        // Act
        const graph = buildFrameGraph([olha, aplica, pano, sph]);

        // Assert
        const order = types(graph.order);
        expect(order.indexOf('sph')).toBeLessThan(order.indexOf('aplica'));
        expect(order.indexOf('pano')).toBeLessThan(order.indexOf('aplica'));
        expect(order.indexOf('aplica')).toBeLessThan(order.indexOf('olha'));
        // Quem escreve de outro jeito ainda precisa dizer a sequência com quem soma.
        expect(() => buildFrameGraph([sph, node('zera', 'physics', [write('reacao')])])).toThrow(
            FrameGraphError,
        );
    });

    it("ordena os escritores do mesmo dado pelo 'after' e o leitor depois de todos", () => {
        // Arrange: a cadeia dos alvos do quadro — o desenho, as partículas por cima, o céu por cima, e o pós lendo.
        const post = node('pos', 'post', [read('cor')]);
        const sky = node('ceu', 'forward', [readWrite('cor', ['particulas'])]);
        const particles = node('particulas', 'forward', [readWrite('cor', ['desenho'])]);
        const forward = node('desenho', 'forward', [write('cor')]);

        // Act
        const graph = buildFrameGraph([post, sky, particles, forward]);

        // Assert: `ceu` vem antes de `desenho` na entrada; a cadeia é que o põe por último.
        expect(types(graph.order)).toEqual(['desenho', 'particulas', 'ceu', 'pos']);
    });

    it('põe o leitor de um estado intermediário depois dos escritores nomeados e antes dos seguintes', () => {
        // Arrange: a profundidade dos opacos, lida antes de o vidro ser composto por cima.
        const forward = node('desenho', 'forward', [write('fundo')]);
        const glass = node('avidro', 'forward', [readWrite('fundo', ['desenho'])]);
        const sky = node('ceu', 'forward', [readWrite('fundo', ['avidro'])]);
        const request = node('pedido', 'forward', [use.pool('fundo', { after: ['desenho'] })]);
        const post = node('pos', 'post', [read('fundo')]);

        // Act
        const graph = buildFrameGraph([post, sky, glass, request, forward]);

        // Assert: `avidro` vem antes de `pedido` na entrada; o `after` do pedido é que o põe antes.
        expect(types(graph.order)).toEqual(['desenho', 'pedido', 'avidro', 'ceu', 'pos']);
    });

    it('mantém o leitor antes de quem escreve por cima mesmo sem o escritor nomeado na cena', () => {
        // Arrange: o solver não está na cena; o campo escreve por cima do que ele deixaria.
        const field = node('campo', 'transform', [readWrite('corpos', ['solver'])]);
        const diffuse = node('respingos', 'physics', [use.pool('corpos', { after: ['solver'] })]);

        // Act
        const graph = buildFrameGraph([field, diffuse]);

        // Assert
        expect(graph.edges).toEqual([{ from: diffuse, to: field, datum: 'pool:corpos' }]);
    });

    it('não liga quem lê só as suas entidades a quem escreve só as dele', () => {
        // Arrange
        const surface = node('superficie', 'transform', [
            use.pool('indices', { access: 'write', scope: 'entities' }),
        ]);
        const soft = node('mole', 'transform', [use.pool('indices', { scope: 'entities' })]);
        const draw = node('desenho', 'forward', [read('indices')]);

        // Act
        const graph = buildFrameGraph([draw, soft, surface]);

        // Assert
        expect(graph.edges).toEqual([{ from: surface, to: draw, datum: 'pool:indices' }]);
    });

    it('põe quem lê o valor do quadro anterior de um dado sem série antes de quem o escreve', () => {
        // Arrange: a cópia do quadro anterior lê as transformações antes de a composição as reescrever.
        const history = node('z_historico', 'physics', [use.pool('mundo', { previous: true })]);
        const compose = node('a_compor', 'physics', [write('mundo')]);

        // Act
        const graph = buildFrameGraph([compose, history]);

        // Assert
        expect(types(graph.order)).toEqual(['z_historico', 'a_compor']);
        expect(() => use.pool('mundo', { previous: true, access: 'write' })).toThrow(/previous/);
    });

    it('aceita zerar, escrever e ler o mesmo dado no quadro pela cadeia', () => {
        // Arrange: os pedidos de páginas — um estágio zera, outro preenche, um terceiro lê.
        const clear = node('zera', 'shadow', [write('pedidos')]);
        const fill = node('preenche', 'forward', [readWrite('pedidos', ['zera'])]);
        const consume = node('consome', 'physics', [read('pedidos')]);

        // Act
        const graph = buildFrameGraph([consume, fill, clear]);

        // Assert
        expect(types(graph.order)).toEqual(['zera', 'preenche', 'consome']);
    });

    it('não pede sequência entre escritores de partes do dado', () => {
        // Arrange: dois solvers escrevem as poses dos corpos deles; a composição das transformações lê todas.
        const lcp = node(
            'solver',
            'physics',
            [use.pool('Transform', { access: 'write', scope: 'bodies' })],
            'LCP',
        );
        const xpbd = node(
            'solver',
            'physics',
            [use.pool('Transform', { access: 'write', scope: 'bodies' })],
            'XPBD',
        );
        const compose = node('transform', 'transform', [read('Transform')]);

        // Act
        const graph = buildFrameGraph([compose, xpbd, lcp]);

        // Assert: sem sequência entre os dois, a ordem de entrada.
        expect(types(graph.order)).toEqual(['solver[XPBD]', 'solver[LCP]', 'transform']);
    });

    it('pede sequência entre um escritor do dado inteiro e um de parte dele', () => {
        // Arrange
        const whole = node('tudo', 'physics', [write('Transform')]);
        const part = node('parte', 'physics', [
            use.pool('Transform', { access: 'write', scope: 'entities' }),
        ]);

        // Act + Assert
        expect(() => buildFrameGraph([whole, part])).toThrow(/sem dizer a sequência/);
    });

    it('desempata pela fase e, dentro dela, pela ordem de entrada; a dependência vale para qualquer entrada', () => {
        // Arrange: uma dependência, e três estágios sem relação com ela nem entre si.
        const nodes = [
            node('b', 'forward', [read('A')]),
            node('a', 'forward', [write('A')]),
            node('z', 'physics', []),
            node('m', 'post', []),
            node('solver', 'physics', [], 'B'),
            node('solver', 'physics', [], 'A'),
        ];
        const phase = (name: string): number =>
            ['z', 'solver[A]', 'solver[B]'].includes(name) ? 0 : name === 'm' ? 2 : 1;

        // Act + Assert: a entrada dada.
        expect(types(buildFrameGraph(nodes).order)).toEqual([
            'z',
            'solver[B]',
            'solver[A]',
            'a',
            'b',
            'm',
        ]);
        // Qualquer entrada: as fases em ordem e o escritor antes do leitor.
        for (const p of permutations(nodes)) {
            const order = types(buildFrameGraph(p).order);
            expect(order.map(phase)).toEqual([...order.map(phase)].sort((x, y) => x - y));
            expect(order.indexOf('a')).toBeLessThan(order.indexOf('b'));
        }
    });

    it('conta o acesso mais forte quando o estágio declara o mesmo dado mais de uma vez', () => {
        // Arrange: o shader liga o dado para leitura e o slot diz que o estágio o escreve.
        const both = node('ambos', 'forward', [
            frameAccess('pool:A', {}, 'shader'),
            frameAccess('pool:A', { access: 'write' }, 'slot'),
        ]);
        const reader = node('leitor', 'physics', [read('A')]);

        // Act
        const graph = buildFrameGraph([reader, both]);

        // Assert
        expect(types(graph.order)).toEqual(['ambos', 'leitor']);
    });

    it('avisa a leitura de um dado que só a GPU escreve e que ninguém presente escreve', () => {
        // Arrange
        const reader = node('leitor', 'forward', [read('radiancia'), read('Transform')]);

        // Act
        const graph = buildFrameGraph([reader], { gpuOnly: new Set(['pool:radiancia']) });

        // Assert: `Transform` vem da CPU e não é falta.
        expect(graph.missing).toEqual([{ reader, datum: 'pool:radiancia' }]);
    });

    it("liga o 'after' a todos os estágios do tipo nomeado e ignora o tipo ausente", () => {
        // Arrange
        const a = node('solver', 'physics', [write('X')], 'A');
        const b = node('solver', 'physics', [readWrite('X', ['solver', 'ausente'])], 'B');
        const last = node('depois', 'physics', [readWrite('X', ['solver'])]);

        // Act + Assert: `b` nomeia o próprio tipo (vale para `a`), mas `a` e `b` continuam sem ordem entre si do lado
        // de `a` → comparáveis por `b` vir depois de `a`.
        expect(types(buildFrameGraph([last, b, a]).order)).toEqual([
            'solver[A]',
            'solver[B]',
            'depois',
        ]);
    });
});
