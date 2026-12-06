import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderScene } from './helpers/renderHarness';
import { registerPresentationDefaults } from '../defaults';
import { PHASE_ORDER } from '../../../scene/flows/Phase';
import { frameNodeName, type FlowRegistry } from '../../../scene/flows/FlowRegistry';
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
import { CloudLayer } from '../../../elements/media/clouds/CloudLayer';
import { EnvironmentMap } from '../../../elements/scene/environment/EnvironmentMap';
import { EnergyMeter } from '../../../elements/physics/energy/EnergyMeter';
import { RigidBody } from '../../../elements/physics/bodies/RigidBody';
import { SoftBody } from '../../../elements/physics/bodies/SoftBody';
import { FluidBody } from '../../../elements/physics/bodies/FluidBody';
import type { World } from '../../../scene/world/World';
import { SurfaceCollider } from '../../../elements/physics/colliders/SurfaceCollider';
import { VirtualTextures } from '../../../elements/material/virtual/VirtualTextures';
import { VirtualImage } from '../../../elements/material/virtual/VirtualImage';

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
    /** A ordem que sai das dependências, por cena. */
    readonly order: Readonly<Record<string, readonly string[]>>;
    /** As dependências do grafo, de todas as cenas: `escritor → leitor: dado`. */
    readonly edges: readonly string[];
    /** Os pares de estágios que a ordem das dependências grava ao contrário da ordem de hoje: `antes > depois`. */
    readonly reordered: readonly string[];
}

/**
 * O diagnóstico do grafo do quadro numa cena com a luz, a sombra, o céu, a névoa, um vidro com função de material e a
 * iluminação global — depois de os estágios ficarem prontos.
 */
/** A cena de desenho: luz, sombra, céu com nuvens, névoa, vidro e luz rebatida. */
function drawingScene(world: World): void {
    world.insert(new Camera().add(new Transform({ position: [0, 1, 5, 1] })));
    const sun = new DirectionalLight({ direction: [-0.3, -0.8, -0.5, 0], castShadow: true });
    world.insert(sun);
    world.insert(new RectLight({ position: [0, 3, 0, 1], castShadow: true }));
    world.insert(new Sky({ sun }));
    world.insert(new CloudLayer({ coverage: 0.5 }));
    world.insert(new BoxGeometry().add(new StandardMaterial()).add(new Transform()));
    world.insert(new FogVolume({ density: 0.02 }));
    world.insert(
        new BoxGeometry()
            .add(new StandardMaterial())
            .add(new Transform({ position: [2, 0, 0, 1] }))
            .add(new MaterialFunction({ code: GLASS, lobes: ['specular', 'transmission'] })),
    );
    world.insert(new GlobalIllumination());
}

/** A cena da física: um corpo de cada solver, os medidores de energia e o mapa de ambiente no lugar do céu. */
function physicsScene(world: World): void {
    world.insert(new Camera().add(new Transform({ position: [0, 1, 5, 1] })));
    world.insert(new DirectionalLight({ direction: [-0.3, -0.8, -0.5, 0], castShadow: true }));
    world.insert(
        new EnvironmentMap({ width: 4, height: 2, pixels: new Float32Array(4 * 2 * 4).fill(1) }),
    );
    world.insert(new EnergyMeter());
    world.insert(
        new BoxGeometry()
            .add(new Transform({ position: [3, 0, 0, 1] }))
            .add(new SurfaceCollider({ mode: 'height', resolution: [4, 4] })),
    );
    world.insert(
        new VirtualTextures({
            images: [
                new VirtualImage({ width: 64, height: 64, colorSpace: 'linear', wrap: 'clamp' }),
            ],
        }),
    );
    world.insert(new RigidBody({ shape: 'box', mass: 0, halfExtents: [10, 0.5, 10] }));
    world.insert(
        new BoxGeometry()
            .add(new StandardMaterial())
            .add(new Transform({ position: [0, 2, 0, 1] }))
            .add(new RigidBody({ shape: 'sphere', radius: 0.5, mass: 1 })),
    );
    world.insert(new SoftBody({ algorithm: 'XPBD', position: [0.1, 1, 0], mass: 1 }));
    world.insert(new SoftBody({ algorithm: 'FEM', position: [0.1, 1, 0], mass: 1 }));
    world.insert(new SoftBody({ algorithm: 'MPM', position: [0.1, 1, 0], mass: 1 }));
    for (const algorithm of ['SPH', 'PBF', 'MPM'] as const)
        world.insert(new FluidBody({ algorithm, position: [0, 0, 0] }));
}

async function diagnoseScene(populate: (world: World) => void): Promise<Diagnosis> {
    const name = populate.name;
    const s = await renderScene();
    registerPresentationDefaults(s.scene.flows, { world: s.scene.world, events: s.scene.events });
    let last: FrameGraphDiagnosedPayload | undefined;
    s.scene.events.on('frameGraphDiagnosed', (e) => {
        last = e;
    });
    populate(s.scene.world);
    for (let k = 0; k < 40; k++) {
        s.step();
        for (let i = 0; i < 30; i++) await Promise.resolve();
    }
    if (last === undefined) throw new Error('nenhum frameGraphDiagnosed');
    const ready = s.scene.flows
        .allRegistrations()
        .filter((r) => r.flow?.lifecycle === 'ready')
        .map((r) =>
            r.options.bodyType === undefined
                ? r.options.type
                : `${r.options.type}[${r.options.bodyType}]`,
        );
    // A ordem das dependências contra a de hoje, só entre os estágios prontos da cena.
    const graph = s.scene.flows.frameGraph();
    const graphOrder = (graph?.order ?? []).map(frameNodeName);
    const edges = (graph?.edges ?? []).map(
        (e) => `${frameNodeName(e.from)} → ${frameNodeName(e.to)}: ${e.datum}`,
    );
    const today = [...s.scene.flows.allFlows()]
        .filter((f) => f.lifecycle === 'ready')
        .map((f) => {
            const reg = s.scene.flows.allRegistrations().find((r) => r.flow === f);
            const bodyType = reg?.options.bodyType;
            return bodyType === undefined ? f.type : `${f.type}[${bodyType}]`;
        });
    const reordered: string[] = [];
    for (let i = 0; i < today.length; i++) {
        for (let j = i + 1; j < today.length; j++) {
            const a = graphOrder.indexOf(today[i]!);
            const b = graphOrder.indexOf(today[j]!);
            if (a >= 0 && b >= 0 && a > b) reordered.push(`${today[i]!} > ${today[j]!}`);
        }
    }
    return {
        ready,
        error: last.error ?? null,
        conflicts: [...last.conflicts].sort(),
        inversions: last.inversions.map((i) => `${i.writer} → ${i.reader} por ${i.datum}`).sort(),
        missing: [...last.missing].sort(),
        undeclared: [...last.undeclared].sort(),
        order: { [name]: graphOrder },
        edges: [...new Set(edges)].sort(),
        reordered,
    };
}

/** O diagnóstico das cenas juntas: o que qualquer uma acusa, e os registros que nenhuma deixa prontos. */
async function diagnoseAll(): Promise<Diagnosis & { readonly notReady: readonly string[] }> {
    const scenes = [await diagnoseScene(drawingScene), await diagnoseScene(physicsScene)];
    const union = (pick: (d: Diagnosis) => readonly string[]): string[] =>
        [...new Set(scenes.flatMap(pick))].sort();
    const ready = union((d) => d.ready);
    const s = await renderScene();
    registerPresentationDefaults(s.scene.flows, { world: s.scene.world, events: s.scene.events });
    const all = registeredOrder(s.scene.flows).map((r) =>
        r.bodyType === undefined ? r.type : `${r.type}[${r.bodyType}]`,
    );
    return {
        ready,
        notReady: all.filter((name) => !ready.includes(name)).sort(),
        error: scenes.map((d) => d.error).find((e) => e !== null) ?? null,
        conflicts: union((d) => d.conflicts),
        inversions: union((d) => d.inversions),
        missing: union((d) => d.missing),
        undeclared: union((d) => d.undeclared),
        order: Object.assign({}, ...scenes.map((d) => d.order)) as Record<string, string[]>,
        reordered: union((d) => d.reordered),
        edges: union((d) => d.edges),
    };
}

describe('a ordem do quadro dos estágios padrão (spec 043)', () => {
    /**
     * O grafo do quadro em paralelo à ordem de hoje (fase 3), nas duas cenas que deixam prontos os 51 registros: a
     * fixture guarda o diagnóstico, as arestas e a ordem das dependências. Para regravar: `UPDATE_FRAME_ORDER=1`, e
     * depois o Prettier nas duas fixtures.
     */
    it('o diagnóstico do grafo é o guardado na fixture', async () => {
        const diagnosis = await diagnoseAll();
        if (process.env.UPDATE_FRAME_ORDER === '1' || !existsSync(DIAGNOSIS)) {
            writeFileSync(DIAGNOSIS, `${JSON.stringify(diagnosis, null, 4)}\n`);
        }
        const saved = JSON.parse(readFileSync(DIAGNOSIS, 'utf8')) as Diagnosis;
        expect(diagnosis).toEqual(saved);
        // Fase 4 (T027): todos os registros prontos em alguma cena, tudo declarado, nenhuma sequência faltando e nenhuma
        // dependência que a ordem de hoje grave ao contrário — as diferenças de ordem que restam são entre estágios sem
        // dado em comum (`reordered`), ambas as ordens válidas.
        expect(diagnosis.notReady).toEqual([]);
        expect(diagnosis.error).toBeNull();
        expect(diagnosis.conflicts).toEqual([]);
        expect(diagnosis.undeclared).toEqual([]);
        expect(diagnosis.inversions).toEqual([]);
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
