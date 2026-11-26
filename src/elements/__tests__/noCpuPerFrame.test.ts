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
// mapas novos, empacotamento (`pack`) e consulta ao mundo. O estágio novo tem de ter zero. Os que já existiam estão em
// `cpuPerFrameDebt.ts` com a contagem de quando o teste entrou (2026-11-25): ela só pode cair, e quando cai a tabela
// tem de acompanhar.
// Limite do teste: segue as chamadas `this.método()` dentro da classe; não entra em funções de outros arquivos.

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

/** As chamadas `this.método(...)` dentro de `node`. */
function ownCalls(node: ts.Node, into: Set<string>): void {
    if (
        ts.isCallExpression(node)
        && ts.isPropertyAccessExpression(node.expression)
        && node.expression.expression.kind === ts.SyntaxKind.ThisKeyword
    )
        into.add(node.expression.name.text);
    ts.forEachChild(node, (child) => ownCalls(child, into));
}

function countProcessing(node: ts.Node): number {
    let n = isProcessing(node) ? 1 : 0;
    ts.forEachChild(node, (child) => {
        n += countProcessing(child);
    });
    return n;
}

/** O que roda a cada quadro no estágio: o `dispatch`, o manipulador de `framePrepare` e o que eles chamam na classe. */
function perFrameCount(cls: ts.ClassDeclaration): number {
    const methods = new Map<string, ts.Node>();
    const roots: ts.Node[] = [];
    const collect = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && node.name.getText() === 'framePrepare')
            roots.push(node.initializer);
        ts.forEachChild(node, collect);
    };
    for (const member of cls.members) {
        if (
            (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member))
            && member.body !== undefined
        ) {
            methods.set(member.name.getText(), member.body);
            if (member.name.getText() === 'dispatch') roots.push(member.body);
        }
        collect(member);
    }
    const reached = new Set<ts.Node>(roots);
    const pending = [...roots];
    while (pending.length > 0) {
        const calls = new Set<string>();
        ownCalls(pending.pop()!, calls);
        for (const name of calls) {
            const body = methods.get(name);
            if (body !== undefined && !reached.has(body)) {
                reached.add(body);
                pending.push(body);
            }
        }
    }
    let total = 0;
    for (const node of reached) total += countProcessing(node);
    return total;
}

/** Todo estágio do motor com a contagem de processamento por quadro na CPU. */
function scan(): Map<string, number> {
    const out = new Map<string, number>();
    for (const file of tsFiles(SRC)) {
        const source = ts.createSourceFile(
            file,
            readFileSync(file, 'utf8'),
            ts.ScriptTarget.Latest,
            true,
        );
        const visit = (node: ts.Node): void => {
            if (
                ts.isClassDeclaration(node)
                && node.name !== undefined
                && node.heritageClauses?.some((h) =>
                    h.types.some((t) => /^Flow\b/.test(t.expression.getText())),
                ) === true
            )
                out.set(
                    `${relative(SRC, file).replace(/\\/g, '/')}#${node.name.text}`,
                    perFrameCount(node),
                );
            ts.forEachChild(node, visit);
        };
        visit(source);
    }
    return out;
}

describe('nada na CPU por quadro: os estágios só repassam à GPU', () => {
    const found = scan();

    it('acha os estágios do motor', () => {
        expect(found.size).toBeGreaterThan(40);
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
