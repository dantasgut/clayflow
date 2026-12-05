import { readFileSync } from 'node:fs';
import { TRANSPORT_RANGES } from '../../../scene/transportBudget';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import endsSource from '../../../gpu/wgsl/refraction/refraction_ends.wgsl?raw';
import chainSource from '../../../gpu/wgsl/refraction/refraction_chain.wgsl?raw';

// O registro do caminho por pixel (spec 042, T046): as palavras do registro e da página iguais no WGSL e no tamanho que o
// `RefractionFlow` aloca, e o empacotamento dos pontos de luz (os fins, os nós com luz direta) sem teto de valor nos
// pesos e na luz além do alcance da meia precisão — o peso guardado volta com o erro dela.

/** O código do `RefractionFlow` (o tamanho da página que ele aloca). */
const flowSource = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../RefractionFlow.ts'),
    'utf8',
);

function wgslConstant(source: string, name: string): number {
    const m = new RegExp(`(?:const|override) ${name}: u32 = (\\d+)u;`).exec(source);
    if (m === null) throw new Error(`${name} não encontrada`);
    return Number(m[1]);
}

/** O valor `x` arredondado à meia precisão (o `pack2x16float` / `unpack2x16float` do WGSL, na faixa normal). */
function half(x: number): number {
    if (x === 0) return 0;
    const e = Math.max(Math.floor(Math.log2(Math.abs(x))), -14);
    return (Math.round((x / 2 ** e) * 1024) / 1024) * 2 ** e;
}

describe('registro do caminho (refraction_ends)', () => {
    const slots = wgslConstant(endsSource, 'REFRACTION_ENDS_SLOTS');
    const endWords = wgslConstant(endsSource, 'REFRACTION_ENDS_END_WORDS');
    const nodes = wgslConstant(endsSource, 'REFRACTION_ENDS_NODES');
    const nodeWords = wgslConstant(endsSource, 'REFRACTION_ENDS_NODE_WORDS');
    const words = wgslConstant(endsSource, 'REFRACTION_ENDS_WORDS');
    const records = wgslConstant(endsSource, 'REFRACTION_ENDS_RECORDS');
    const page = wgslConstant(endsSource, 'REFRACTION_ENDS_PAGE');

    it('as palavras do registro: os fins, o fecho (8), a marca e os nós (um por vaga)', () => {
        // As vagas que a cadeia usa vêm do perfil (`transport.pathSlots`), até as que o registro comporta.
        expect(slots).toBe(wgslConstant(chainSource, 'REFRACTION_CHAIN_SLOTS'));
        expect(slots).toBe(TRANSPORT_RANGES.pathSlots[1]);
        expect(nodes).toBe(slots);
        expect(words).toBe(endWords * slots + 8 + 1 + nodeWords * nodes);
        expect(page).toBe(records * words);
    });

    it('a página que o RefractionFlow aloca tem as palavras da do WGSL', () => {
        const m =
            /const ENDS_PAGE_WORDS = ENDS_PAGE_RECORDS \* \((\d+) \* CHAIN_SLOTS \+ (\d+) \+ (\d+) \+ (\d+) \* ENDS_NODES\);/.exec(
                flowSource,
            );
        expect(m).not.toBeNull();
        const [, perEnd, tail, mark, perNode] = m!.map(Number);
        const flowSlots = Number(/const CHAIN_SLOTS = (\d+);/.exec(flowSource)![1]);
        const flowNodes = Number(/const ENDS_NODES = (\d+);/.exec(flowSource)![1]);
        const flowRecords = flowSource.includes('const ENDS_PAGE_RECORDS = ENDS_TILE * ENDS_TILE;')
            ? Number(/const ENDS_TILE = (\d+);/.exec(flowSource)![1]) ** 2
            : NaN;
        expect(flowRecords).toBe(records);
        expect(flowRecords * (perEnd! * flowSlots + tail! + mark! + perNode! * flowNodes)).toBe(
            page,
        );
    });

    it('os pesos e a luz guardados sem teto abaixo do alcance da meia precisão', () => {
        // Todo `min` do empacotamento é o alcance da meia precisão (65504), não um teto de valor.
        const caps = [...endsSource.matchAll(/min\([^;]*?(\d+\.\d+)\)/g)].map((m) => Number(m[1]));
        expect(caps.length).toBeGreaterThan(0);
        for (const c of caps) expect(c).toBeGreaterThanOrEqual(65000);
    });

    it('o peso volta com o erro da meia precisão em toda a faixa dos caminhos', () => {
        for (let x = 1e-4; x <= 1e4; x *= 1.37) {
            expect(Math.abs(half(x) - x) / x).toBeLessThanOrEqual(2 ** -11);
        }
    });
});
