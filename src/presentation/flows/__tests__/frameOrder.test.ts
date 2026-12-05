import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderScene } from './helpers/renderHarness';
import { registerPresentationDefaults } from '../defaults';
import { PHASE_ORDER } from '../../../scene/flows/Phase';
import type { FlowRegistry } from '../../../scene/flows/FlowRegistry';

/** Um estágio registrado, na posição dele no quadro. */
interface OrderedStage {
    readonly phase: string;
    readonly type: string;
    readonly bodyType?: string;
    readonly priority: number;
}

/** A partir da raiz do repositório (o ambiente dos testes não dá um `import.meta.url` de arquivo). */
const FIXTURE = resolve(
    process.cwd(),
    'src/presentation/flows/__tests__/fixtures/frame-order.json',
);

/**
 * A ordem do quadro de todos os registros (também os de `bodyType`, que só ganham instância quando o pool existe), pela
 * regra de hoje: a fase, a prioridade decrescente e, no empate, a ordem de registro.
 */
function registeredOrder(flows: FlowRegistry): OrderedStage[] {
    const all = flows.allRegistrations().map((r, index) => ({ r, index }));
    const out: OrderedStage[] = [];
    for (const phase of PHASE_ORDER) {
        const inPhase = all
            .filter((e) => e.r.options.phase === phase)
            .sort(
                (a, b) =>
                    (b.r.options.priority ?? 0) - (a.r.options.priority ?? 0) || a.index - b.index,
            );
        for (const { r } of inPhase) {
            out.push({
                phase,
                type: r.options.type,
                ...(r.options.bodyType === undefined ? {} : { bodyType: r.options.bodyType }),
                priority: r.options.priority ?? 0,
            });
        }
    }
    return out;
}

describe('a ordem do quadro dos estágios padrão (spec 043)', () => {
    /**
     * A referência do SC-003: a ordem de antes da troca para o grafo, guardada em `fixtures/frame-order.json`. Para
     * regravar de propósito: `UPDATE_FRAME_ORDER=1 npx vitest run src/presentation/flows/__tests__/frameOrder.test.ts`.
     */
    it('é a guardada na fixture', async () => {
        const s = await renderScene();
        registerPresentationDefaults(s.scene.flows, {
            world: s.scene.world,
            events: s.scene.events,
        });
        const order = registeredOrder(s.scene.flows);
        if (process.env.UPDATE_FRAME_ORDER === '1' || !existsSync(FIXTURE)) {
            writeFileSync(FIXTURE, `${JSON.stringify(order, null, 4)}\n`);
        }
        const saved = JSON.parse(readFileSync(FIXTURE, 'utf8')) as OrderedStage[];
        expect(order).toEqual(saved);
    });
});
