import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderScene } from './helpers/renderHarness';
import { registerPresentationDefaults } from '../defaults';
import { PHASE_ORDER } from '../../../scene/flows/Phase';
import type { FlowRegistry } from '../../../scene/flows/FlowRegistry';
import type { FrameGraphDiagnosedPayload } from '../../../scene/events/EventMap';
import { BoxGeometry } from '../../../elements/geometry/BoxGeometry';
import { StandardMaterial } from '../../../elements/material/StandardMaterial';
import { Camera } from '../../../elements/scene/Camera';
import { DirectionalLight } from '../../../elements/scene/DirectionalLight';
import { RectLight } from '../../../elements/scene/RectLight';
import { Transform } from '../../../elements/scene/Transform';
import { Sky } from '../../../elements/scene/sky/Sky';
import { FogVolume } from '../../../elements/media/FogVolume';
import { GlobalIllumination } from '../../../elements/lighting/GlobalIllumination';
import { MaterialFunction } from '../../../elements/extension/MaterialFunction';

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

const DIAGNOSIS = resolve(
    process.cwd(),
    'src/presentation/flows/__tests__/fixtures/frame-graph-diagnosis.json',
);

const GLASS = /* wgsl */ `
fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> Closure {
    return closure_add(closure_dielectric(1.5, vec3f(1.0), 0.0, 0.0, vec3f(0.0)), closure_transmission(1.5, vec3f(1.0), 0.0, 0.0, 0.0));
}`;

/** O que o diagnóstico do grafo do quadro diz de uma cena, em forma estável para guardar. */
interface Diagnosis {
    /** Os estágios prontos na cena, na ordem em que o quadro é gravado hoje. */
    readonly ready: readonly string[];
    readonly error: string | null;
    readonly conflicts: readonly string[];
    readonly inversions: readonly string[];
    readonly missing: readonly string[];
    readonly undeclared: readonly string[];
}

/**
 * O diagnóstico do grafo do quadro numa cena com a luz, a sombra, o céu, a névoa, um vidro com função de material e a
 * iluminação global — depois de os estágios ficarem prontos.
 */
async function diagnoseScene(): Promise<Diagnosis> {
    const s = await renderScene();
    registerPresentationDefaults(s.scene.flows, { world: s.scene.world, events: s.scene.events });
    let last: FrameGraphDiagnosedPayload | undefined;
    s.scene.events.on('frameGraphDiagnosed', (e) => {
        last = e;
    });
    const world = s.scene.world;
    world.insert(new Camera().add(new Transform({ position: [0, 1, 5, 1] })));
    const sun = new DirectionalLight({ direction: [-0.3, -0.8, -0.5, 0], castShadow: true });
    world.insert(sun);
    world.insert(new RectLight({ position: [0, 3, 0, 1], castShadow: true }));
    world.insert(new Sky({ sun }));
    world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
    world.insert(new FogVolume({ density: 0.02 }));
    world.insert(
        new BoxGeometry()
            .add(new StandardMaterial())
            .add(new Transform({ position: [2, 0, 0, 1] }))
            .add(new MaterialFunction({ code: GLASS, lobes: ['specular', 'transmission'] })),
    );
    world.insert(new GlobalIllumination());
    for (let k = 0; k < 40; k++) {
        s.step();
        for (let i = 0; i < 30; i++) await Promise.resolve();
    }
    if (last === undefined) throw new Error('nenhum frameGraphDiagnosed');
    const ready = [...s.scene.flows.allFlows()]
        .filter((f) => f.lifecycle === 'ready')
        .map((f) => f.type);
    return {
        ready,
        error: last.error ?? null,
        conflicts: [...last.conflicts].sort(),
        inversions: last.inversions.map((i) => `${i.writer} → ${i.reader} por ${i.datum}`).sort(),
        missing: [...last.missing].sort(),
        undeclared: [...last.undeclared].sort(),
    };
}

describe('a ordem do quadro dos estágios padrão (spec 043)', () => {
    /**
     * O grafo do quadro em paralelo à ordem de hoje (fase 3): o que falta declarar para a ordem sair das dependências.
     * A fixture guarda o diagnóstico; a fase 4 o encolhe até não sobrar erro, inversão nem acesso não declarado. Para
     * regravar: `UPDATE_FRAME_ORDER=1`, e depois o Prettier nas duas fixtures.
     */
    it('o diagnóstico do grafo é o guardado na fixture', async () => {
        const diagnosis = await diagnoseScene();
        if (process.env.UPDATE_FRAME_ORDER === '1' || !existsSync(DIAGNOSIS)) {
            writeFileSync(DIAGNOSIS, `${JSON.stringify(diagnosis, null, 4)}\n`);
        }
        const saved = JSON.parse(readFileSync(DIAGNOSIS, 'utf8')) as Diagnosis;
        expect(diagnosis).toEqual(saved);
    }, 180_000);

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
