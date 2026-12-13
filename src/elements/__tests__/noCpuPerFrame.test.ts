import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { KNOWN_CPU_PER_FRAME } from './cpuPerFrameDebt';

// Nada na CPU por quadro (regra dura do projeto, desde o início): a CPU só repassa à GPU o que entra pelo JavaScript; não
// processa. Este teste lê o código de todo estágio (classe que estende `Flow`) e conta, no que roda A CADA QUADRO — o
// `dispatch`, o manipulador de `framePrepare` e os métodos da classe que eles chamam —, as construções de
// processamento: laços, percursos de coleção, aritmética, `Math`, montagem de texto, `JSON.stringify`, vetores e
// mapas novos, empacotamento (`pack`) e consulta ao mundo. O que só roda quando um evento marcou o estágio
// (`if (this.xDirty)`) não conta: é trabalho do evento, não do quadro. A gravação dos passes (a função passada a
// `frame.compute`/`frame.render`) também não: gravar comandos é gerenciamento, da CPU. O estágio novo tem de ter zero. Os que já existiam estão em
// `cpuPerFrameDebt.ts` com a contagem de quando o teste entrou (2026-11-25): ela só pode cair, e quando cai a tabela
// tem de acompanhar.
// Segue as chamadas `this.método()` da classe e as dos campos dela que guardam outra classe do motor
// (`this.campo.método()`). Limite: não entra em funções soltas de outros arquivos.

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../..');

function tsFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
        const p = join(dir, entry);
        if (statSync(p).isDirectory()) {
            if (entry === '__tests__' || entry === '__smokes__' || entry === 'reference') continue;
            out.push(...tsFiles(p));
        } else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) out.push(p);
    }
    return out;
}

/** Percursos de coleção: processamento de uma lista na CPU. */
const ITERATION = new Set([
    'map',
    'filter',
    'reduce',
    'forEach',
    'find',
    'findIndex',
    'some',
    'every',
    'sort',
    'flatMap',
    'join',
    'entries',
    'keys',
    'values',
]);
/** Consulta ao mundo: percorrer ou procurar entidades e recursos. */
const WORLD = new Set([
    'allRecords',
    'resourcesOf',
    'entityIdOfResource',
    'queryBySchemaName',
    'queryByPool',
    'query',
]);
const CONTAINERS = new Set([
    'Array',
    'Map',
    'Set',
    'Float32Array',
    'Float64Array',
    'Uint32Array',
    'Int32Array',
    'Uint16Array',
    'Uint8Array',
]);
const ARITHMETIC = new Set([
    ts.SyntaxKind.PlusToken,
    ts.SyntaxKind.MinusToken,
    ts.SyntaxKind.AsteriskToken,
    ts.SyntaxKind.SlashToken,
    ts.SyntaxKind.PercentToken,
    ts.SyntaxKind.AsteriskAsteriskToken,
    ts.SyntaxKind.LessThanLessThanToken,
    ts.SyntaxKind.GreaterThanGreaterThanToken,
    ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
    ts.SyntaxKind.AmpersandToken,
    ts.SyntaxKind.BarToken,
    ts.SyntaxKind.CaretToken,
    ts.SyntaxKind.PlusEqualsToken,
    ts.SyntaxKind.MinusEqualsToken,
    ts.SyntaxKind.AsteriskEqualsToken,
    ts.SyntaxKind.SlashEqualsToken,
]);

/** A construção em `node` é processamento na CPU? */
function isProcessing(node: ts.Node): boolean {
    if (
        ts.isForStatement(node)
        || ts.isForOfStatement(node)
        || ts.isForInStatement(node)
        || ts.isWhileStatement(node)
        || ts.isDoStatement(node)
    )
        return true;
    if (ts.isBinaryExpression(node)) return ARITHMETIC.has(node.operatorToken.kind);
    if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
        return (
            node.operator === ts.SyntaxKind.PlusPlusToken
            || node.operator === ts.SyntaxKind.MinusMinusToken
        );
    if (ts.isTemplateExpression(node)) return true;
    if (ts.isNewExpression(node))
        return ts.isIdentifier(node.expression) && CONTAINERS.has(node.expression.text);
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression))
        return node.expression.text === 'Math' || node.expression.text === 'JSON';
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const name = node.expression.name.text;
        return ITERATION.has(name) || WORLD.has(name) || name === 'pack';
    }
    return false;
}

/** Uma classe do motor: os corpos dos métodos e, por campo, a classe do objeto que ele guarda. */
interface ClassInfo {
    readonly methods: Map<string, ts.Node>;
    readonly fields: Map<string, string>;
    /** O manipulador de `framePrepare` (nos estágios). */
    readonly roots: ts.Node[];
}

/** Os métodos, os campos com a classe deles (`campo: Classe`, `campo = new Classe(`) e as raízes por quadro de `cls`. */
function describeClass(cls: ts.ClassDeclaration): ClassInfo {
    const info: ClassInfo = { methods: new Map(), fields: new Map(), roots: [] };
    const walk = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && node.name.getText() === 'framePrepare')
            info.roots.push(node.initializer);
        // `this.campo = new Classe(...)`.
        if (
            ts.isBinaryExpression(node)
            && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
            && ts.isPropertyAccessExpression(node.left)
            && node.left.expression.kind === ts.SyntaxKind.ThisKeyword
            && ts.isNewExpression(node.right)
            && ts.isIdentifier(node.right.expression)
        )
            info.fields.set(node.left.name.text, node.right.expression.text);
        ts.forEachChild(node, walk);
    };
    for (const member of cls.members) {
        if (
            (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member))
            && member.body !== undefined
        ) {
            info.methods.set(member.name.getText(), member.body);
            if (member.name.getText() === 'dispatch') info.roots.push(member.body);
        }
        if (ts.isPropertyDeclaration(member)) {
            const type = member.type;
            if (type !== undefined && ts.isTypeReferenceNode(type))
                info.fields.set(member.name.getText(), type.typeName.getText());
            const init = member.initializer;
            if (init !== undefined && ts.isNewExpression(init) && ts.isIdentifier(init.expression))
                info.fields.set(member.name.getText(), init.expression.text);
        }
        walk(member);
    }
    return info;
}

/** A condição é só uma marca de evento do estágio: `this.<algo>Dirty` ou `this.dirty` (ou a negação dela)? */
function isDirtyFlag(condition: ts.Expression): boolean {
    const inner =
        ts.isPrefixUnaryExpression(condition)
        && condition.operator === ts.SyntaxKind.ExclamationToken
            ? condition.operand
            : condition;
    return (
        ts.isPropertyAccessExpression(inner)
        && inner.expression.kind === ts.SyntaxKind.ThisKeyword
        && (inner.name.text.endsWith('Dirty') || inner.name.text === 'dirty')
    );
}

/** A negação de uma marca de evento, sozinha ou à frente de um `&&` (`!this.dirty && this.jáPreparado`). */
function isCleanCheck(condition: ts.Expression): boolean {
    if (
        ts.isBinaryExpression(condition)
        && condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    )
        return isCleanCheck(condition.left);
    return (
        ts.isPrefixUnaryExpression(condition)
        && condition.operator === ts.SyntaxKind.ExclamationToken
        && isDirtyFlag(condition)
    );
}

/**
 * O que só roda quando um evento marcou o estágio não é trabalho por quadro: o bloco de `if (this.xDirty) { … }` e o
 * resto do método que começa por `if (!this.xDirty) return;` (também `if (!this.xDirty && …) return;`: o resto só roda
 * marcado ou na primeira vez). A marca tem de ser ligada por um evento (`entitiesChanged`,
 * `poolWritten`, `canvasReconfigured`, `resourceDirty`…), nunca pelo próprio quadro.
 */
function eventMarked(node: ts.Node): ts.Node | undefined {
    if (!ts.isIfStatement(node)) return undefined;
    const negated = isCleanCheck(node.expression);
    if (!negated && !isDirtyFlag(node.expression)) return undefined;
    if (!negated) return node.thenStatement;
    const exits =
        ts.isReturnStatement(node.thenStatement)
        || (ts.isBlock(node.thenStatement)
            && node.thenStatement.statements.length === 1
            && ts.isReturnStatement(node.thenStatement.statements[0]!));
    return exits ? node.parent : undefined;
}

/**
 * A gravação de um passe: a função passada a `frame.compute(…)` ou `frame.render(…)`. Gravar comandos (ligar, despachar,
 * percorrer os grupos a desenhar) é gerenciamento, trabalho da CPU pelo limite da regra (2026-11-26) — não é
 * processamento de conteúdo de cena e não conta. Vale o mesmo para a função que uma peça de compute executa dentro do
 * passe que ela mesma abre (`grade.record(frame, …, (pass) => …)`, spec 046): uma função de um parâmetro `pass` passada
 * a uma chamada cujo primeiro argumento é `frame`.
 */
function isPassRecording(node: ts.Node): boolean {
    if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return false;
    const call = node.parent;
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return false;
    if (
        ts.isIdentifier(call.expression.expression)
        && call.expression.expression.text === 'frame'
        && (call.expression.name.text === 'compute' || call.expression.name.text === 'render')
    )
        return true;
    const first = call.arguments[0];
    const param = node.parameters.length === 1 ? node.parameters[0]!.name : undefined;
    return (
        first !== undefined
        && ts.isIdentifier(first)
        && first.text === 'frame'
        && param !== undefined
        && ts.isIdentifier(param)
        && param.text === 'pass'
    );
}

/** As construções de processamento em `node`, fora do que só roda marcado por evento e da gravação dos passes. */
function countProcessing(node: ts.Node, skip = new Set<ts.Node>()): number {
    if (skip.has(node) || isPassRecording(node)) return 0;
    if (ts.isBlock(node))
        for (const statement of node.statements) {
            const marked = eventMarked(statement);
            if (marked === node) {
                // `if (!this.xDirty) return;`: o resto do bloco só roda marcado.
                const at = node.statements.indexOf(statement);
                for (const later of node.statements.slice(at + 1)) skip.add(later);
            } else if (marked !== undefined) skip.add(marked);
        }
    else {
        const marked = eventMarked(node);
        if (marked !== undefined && marked !== node.parent) skip.add(marked);
    }
    let n = isProcessing(node) ? 1 : 0;
    ts.forEachChild(node, (child) => {
        n += countProcessing(child, skip);
    });
    return n;
}

/** As chamadas em `node` fora do que só roda marcado por evento (o mesmo critério de `countProcessing`). */
function liveCalls(node: ts.Node, into: [string, string][], skip = new Set<ts.Node>()): void {
    if (skip.has(node) || isPassRecording(node)) return;
    if (ts.isBlock(node))
        for (const statement of node.statements) {
            const marked = eventMarked(statement);
            if (marked === node) {
                const at = node.statements.indexOf(statement);
                for (const later of node.statements.slice(at + 1)) skip.add(later);
            } else if (marked !== undefined) skip.add(marked);
        }
    else {
        const marked = eventMarked(node);
        if (marked !== undefined && marked !== node.parent) skip.add(marked);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const target = node.expression.expression;
        if (target.kind === ts.SyntaxKind.ThisKeyword) into.push(['', node.expression.name.text]);
        else if (
            ts.isPropertyAccessExpression(target)
            && target.expression.kind === ts.SyntaxKind.ThisKeyword
        )
            into.push([target.name.text, node.expression.name.text]);
    }
    ts.forEachChild(node, (child) => liveCalls(child, into, skip));
}

/**
 * O que roda a cada quadro no estágio `name`: o `dispatch`, o manipulador de `framePrepare`, os métodos da classe que
 * eles chamam e os métodos das outras classes do motor chamados pelos campos dela (`this.campo.método()`).
 */
function perFrameCount(name: string, classes: Map<string, ClassInfo>): number {
    const start = classes.get(name)!;
    const reached = new Set<ts.Node>(start.roots);
    const pending: [ts.Node, ClassInfo][] = start.roots.map((r) => [r, start]);
    while (pending.length > 0) {
        const [node, owner] = pending.pop()!;
        const found: [string, string][] = [];
        liveCalls(node, found);
        for (const [field, method] of found) {
            const cls = field === '' ? owner : classes.get(owner.fields.get(field) ?? '');
            const body = cls?.methods.get(method);
            if (cls !== undefined && body !== undefined && !reached.has(body)) {
                reached.add(body);
                pending.push([body, cls]);
            }
        }
    }
    let total = 0;
    for (const node of reached) total += countProcessing(node);
    return total;
}

/** Todo estágio do motor (classe que estende `Flow` ou `RenderFlow`) com a contagem de processamento por quadro na CPU. */
function scan(): Map<string, number> {
    const classes = new Map<string, ClassInfo>();
    const flows: [string, string][] = [];
    for (const file of tsFiles(SRC)) {
        const source = ts.createSourceFile(
            file,
            readFileSync(file, 'utf8'),
            ts.ScriptTarget.Latest,
            true,
        );
        const visit = (node: ts.Node): void => {
            if (ts.isClassDeclaration(node) && node.name !== undefined) {
                classes.set(node.name.text, describeClass(node));
                if (
                    node.heritageClauses?.some((h) =>
                        h.types.some((t) => /^(Render)?Flow$/.test(t.expression.getText())),
                    ) === true
                )
                    flows.push([node.name.text, relative(SRC, file).replace(/\\/g, '/')]);
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
    }
    return new Map(flows.map(([name, file]) => [`${file}#${name}`, perFrameCount(name, classes)]));
}

describe('nada na CPU por quadro: os estágios só repassam à GPU', () => {
    const found = scan();

    it('acha os estágios do motor', () => {
        expect(found.size).toBeGreaterThan(48);
    });

    it('nenhum estágio novo processa na CPU por quadro', () => {
        const fresh = [...found]
            .filter(([flow, n]) => !(flow in KNOWN_CPU_PER_FRAME) && n > 0)
            .map(([flow, n]) => `${flow}: ${n}`);
        expect(fresh).toEqual([]);
    });

    it('nenhum estágio da dívida conhecida piora', () => {
        const worse = [...found]
            .filter(([flow, n]) => n > (KNOWN_CPU_PER_FRAME[flow] ?? 0))
            .map(([flow, n]) => `${flow}: ${n} (era ${KNOWN_CPU_PER_FRAME[flow] ?? 0})`);
        expect(worse).toEqual([]);
    });

    it('a dívida conhecida acompanha o que foi corrigido (a tabela só encolhe)', () => {
        const stale = Object.entries(KNOWN_CPU_PER_FRAME)
            .filter(([flow, n]) => (found.get(flow) ?? 0) < n)
            .map(([flow, n]) => `${flow}: ${found.get(flow) ?? 0} (a tabela diz ${n})`);
        expect(stale).toEqual([]);
    });
});
