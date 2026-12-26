import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderScene } from './helpers/renderHarness';
import { registerPresentationDefaults } from '../defaults';
import { frameNodeName, type FlowRegistry } from '../../../scene/flows/FlowRegistry';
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
import { PairBody } from '../../../elements/particles/pairs/PairBody';
import { PairDomain } from '../../../elements/particles/pairs/PairDomain';
import { PairInteraction } from '../../../elements/particles/pairs/PairInteraction';
import { Species } from '../../../elements/particles/pairs/Species';
import type { World } from '../../../scene/world/World';
import { SurfaceCollider } from '../../../elements/physics/colliders/SurfaceCollider';
import { VirtualTextures } from '../../../elements/material/virtual/VirtualTextures';
import { VirtualImage } from '../../../elements/material/virtual/VirtualImage';

/** Um estágio registrado, na posição dele na ordem de antes da troca. */
interface OrderedStage {
    readonly type: string;
    readonly bodyType?: string;
}

/** A partir da raiz do repositório (o ambiente dos testes não dá um `import.meta.url` de arquivo). */
const FIXTURE = resolve(
    process.cwd(),
    'src/presentation/flows/__tests__/fixtures/frame-order.json',
);

/** O nome de um registro como o grafo o escreve. */
const nameOf = (type: string, bodyType?: string): string =>
    bodyType === undefined ? type : `${type}[${bodyType}]`;

/**
 * A ordem de antes da troca (fase, prioridade, registro), guardada em `fixtures/frame-order.json` na fase 1, pelo nome
 * do registro; com `stages`, pelo nome do estágio (o `Flow.type`) de cada registro instanciado.
 */
function previousOrder(stages?: ReadonlyMap<string, string>): string[] {
    const saved = JSON.parse(readFileSync(FIXTURE, 'utf8')) as OrderedStage[];
    return saved.map((r) => nameOf(stages?.get(r.type) ?? r.type, r.bodyType));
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
    /** Os registros prontos na cena. */
    readonly ready: readonly string[];
    /** Os estágios recusados por erro de declaração: a mensagem. */
    readonly rejected: readonly string[];
    /** As leituras de um dado da GPU que nenhum estágio pronto escreve: `leitor ← dado`. */
    readonly missing: readonly string[];
    /** A ordem do quadro, por cena. */
    readonly order: Readonly<Record<string, readonly string[]>>;
    /** As dependências do grafo, de todas as cenas: `escritor → leitor: dado`. */
    readonly edges: readonly string[];
    /** Os pares que a ordem do grafo grava ao contrário da de antes da troca: `antes > depois`. */
    readonly reordered: readonly string[];
    /** As dependências que a ordem de antes da troca gravava ao contrário (o que a troca corrigiu). */
    readonly fixed: readonly string[];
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
    // As partículas que interagem aos pares (spec 047, US5): o domínio, uma interação e um corpo.
    const species = new Species({ mass: 1 });
    const domain = new PairDomain({ species: [species], size: [4, 4, 4], timeStep: 0.005 });
    world.insert(domain);
    world.insert(
        new PairInteraction({
            a: species,
            b: species,
            kind: 'lennardJones',
            epsilon: 1,
            sigma: 1,
            cutoff: 2.5,
        }),
    );
    world.insert(new PairBody({ domain, species, positions: [0, 0, 0, 1.2, 0, 0] }));
}

/**
 * Registra de novo, na ordem de `permute`, os estágios que os padrões registraram (SC-005): a ordem do quadro não pode
 * depender da ordem de registro.
 */
function reregister(flows: FlowRegistry, permute: <T>(items: readonly T[]) => T[]): void {
    const all = flows.allRegistrations();
    for (const r of all) flows.unregister(r);
    for (const r of permute(all)) flows.register(r.factory, r.options);
}

/** Uma permutação com semente fixa (Fisher–Yates sobre um LCG). */
function seededPermutation(seed: number): <T>(items: readonly T[]) => T[] {
    return <T>(items: readonly T[]): T[] => {
        let state = seed >>> 0;
        const next = (): number => {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            return state / 2 ** 32;
        };
        const out = [...items];
        for (let i = out.length - 1; i > 0; i--) {
            const j = Math.floor(next() * (i + 1));
            [out[i], out[j]] = [out[j]!, out[i]!];
        }
        return out;
    };
}

async function diagnoseScene(
    populate: (world: World) => void,
    permute?: <T>(items: readonly T[]) => T[],
): Promise<Diagnosis> {
    const name = populate.name;
    const s = await renderScene();
    registerPresentationDefaults(s.scene.flows, { world: s.scene.world, events: s.scene.events });
    if (permute !== undefined) reregister(s.scene.flows, permute);
    const rejected = new Set<string>();
    const missing = new Set<string>();
    s.scene.events.on('frameGraphChanged', (e) => {
        for (const r of e.rejected) rejected.add(r.message);
    });
    s.scene.events.on('frameDatumMissing', (e) => missing.add(`${e.reader} ← ${e.datum}`));
    populate(s.scene.world);
    for (let k = 0; k < 40; k++) {
        s.step();
        for (let i = 0; i < 30; i++) await Promise.resolve();
    }
    const graph = s.scene.flows.frameGraph();
    if (graph === undefined) throw new Error('a ordem do quadro não foi montada');
    const ready = s.scene.flows
        .allRegistrations()
        .filter((r) => r.flow?.lifecycle === 'ready')
        .map((r) => nameOf(r.options.type, r.options.bodyType));
    const order = graph.order.map(frameNodeName);
    const edges = graph.edges.map(
        (e) => `${frameNodeName(e.from)} → ${frameNodeName(e.to)}: ${e.datum}`,
    );
    // A ordem do grafo contra a de antes da troca, só entre os estágios prontos da cena.
    const stages = new Map<string, string>();
    for (const r of s.scene.flows.allRegistrations())
        if (r.flow !== undefined) stages.set(r.options.type, r.flow.type);
    const before = previousOrder(stages).filter((n) => order.includes(n));
    const reordered: string[] = [];
    for (let i = 0; i < before.length; i++) {
        for (let j = i + 1; j < before.length; j++) {
            if (order.indexOf(before[i]!) > order.indexOf(before[j]!))
                reordered.push(`${before[i]!} > ${before[j]!}`);
        }
    }
    const fixed = graph.edges
        .filter((e) => before.indexOf(frameNodeName(e.from)) > before.indexOf(frameNodeName(e.to)))
        .map((e) => `${frameNodeName(e.from)} → ${frameNodeName(e.to)}: ${e.datum}`);
    return {
        ready,
        rejected: [...rejected].sort(),
        missing: [...missing].sort(),
        order: { [name]: order },
        edges: [...new Set(edges)].sort(),
        reordered,
        fixed: [...new Set(fixed)].sort(),
    };
}

/** As cenas juntas: o que qualquer uma acusa, e os registros que nenhuma deixa prontos. */
async function diagnoseAll(): Promise<Diagnosis & { readonly notReady: readonly string[] }> {
    const scenes = [await diagnoseScene(drawingScene), await diagnoseScene(physicsScene)];
    const union = (pick: (d: Diagnosis) => readonly string[]): string[] =>
        [...new Set(scenes.flatMap(pick))].sort();
    const ready = union((d) => d.ready);
    // Os registros de hoje (o histórico do movimento saiu na fase 7: o quadro anterior é a série).
    const s = await renderScene();
    registerPresentationDefaults(s.scene.flows, { world: s.scene.world, events: s.scene.events });
    const all = s.scene.flows
        .allRegistrations()
        .map((r) => nameOf(r.options.type, r.options.bodyType));
    return {
        ready,
        notReady: all.filter((name) => !ready.includes(name)).sort(),
        rejected: union((d) => d.rejected),
        missing: union((d) => d.missing),
        order: Object.assign({}, ...scenes.map((d) => d.order)) as Record<string, string[]>,
        edges: union((d) => d.edges),
        reordered: union((d) => d.reordered),
        fixed: union((d) => d.fixed),
    };
}

describe('a ordem do quadro dos estágios padrão (spec 043)', () => {
    /**
     * A ordem do quadro pelas dependências, nas duas cenas que deixam prontos os 51 registros: a fixture guarda as
     * dependências, a ordem e as diferenças contra a ordem de antes da troca (`fixtures/frame-order.json`, a referência
     * do SC-003, que não se regrava mais). Para regravar o diagnóstico: `UPDATE_FRAME_ORDER=1`, e depois o Prettier.
     */
    it('é a guardada na fixture, sem recusa e sem dependência que a ordem de antes invertia', async () => {
        const diagnosis = await diagnoseAll();
        if (process.env.UPDATE_FRAME_ORDER === '1' || !existsSync(DIAGNOSIS)) {
            writeFileSync(DIAGNOSIS, `${JSON.stringify(diagnosis, null, 4)}\n`);
        }
        const saved = JSON.parse(readFileSync(DIAGNOSIS, 'utf8')) as Diagnosis;
        expect(diagnosis).toEqual(saved);
        // Todos os registros prontos em alguma cena e nenhum recusado. A ordem de antes respeitava todas as
        // dependências declaradas (`fixed` vazio): os pares em ordem trocada (`reordered`) não têm dado em comum.
        expect(diagnosis.notReady).toEqual([]);
        expect(diagnosis.rejected).toEqual([]);
        // Spec 044: as luzes do quadro (`LightFrame`, a posição no referencial da câmera) são escritas pelo estado das
        // luzes; o céu, o ruído das nuvens e as matrizes de sombra, que rodavam antes dele, passam a rodar depois.
        // O estágio dos dados da névoa (`FroxelFrameFlow`) não existia na ordem de antes: a dependência dele da câmera
        // conta aqui.
        // O estágio da reação nos corpos rígidos (`RigidReactionFlow`, P7) também não existia: as dependências dele (depois
        // do solver rígido e dos solvers de partículas, antes de quem lê os corpos prontos) contam, e só elas.
        // O do contato entre partículas de solvers diferentes (`ParticleContactFlow`, P7), idem: depois de cada solver.
        const reaction = diagnosis.fixed.filter(
            (edge) =>
                edge.includes('RigidReactionFlow')
                || edge.includes('ParticleContactFlow')
                // As consultas espaciais (`SpatialQueryFlow`, P9), idem: depois do solver rígido.
                || edge.includes('SpatialQueryFlow')
                // O índice das formas da cena de colisão (`CollisionIndexFlow`, spec 046), idem: depois do solver
                // rígido (a pose dos corpos donos) e antes de quem colide.
                || edge.includes('CollisionIndexFlow'),
        );
        expect(reaction).toContain('LCPFlow[LCPSchema] → RigidReactionFlow: pool:LCPSchema');
        expect(reaction).toContain('PBFFlow[PBFSchema] → RigidReactionFlow: pool:RigidReaction');
        expect(reaction).toContain('PBFFlow[PBFSchema] → ParticleContactFlow: pool:PBFSchema');
        expect(reaction).toContain('LCPFlow[LCPSchema] → CollisionIndexFlow: pool:LCPSchema');
        expect(diagnosis.fixed.filter((edge) => !reaction.includes(edge))).toEqual([
            'CameraFlow → FroxelFrameFlow: pool:CameraMatrices',
            // As rodadas da geometria (spec 049, FR-023): o estágio dos grafos que consultam a cena roda depois da composição
            // das matrizes, da câmera e da estrutura de raios do quadro, e escreve depois do `GraphFlow` e dos estágios que
            // escrevem a intenção no `Transform`; a composição da rodada refaz as matrizes de mundo depois dele.
            'CameraFlow → TransformRoundFlow: pool:WorldTransform',
            // As secundárias com a água ampla como origem (spec 050, T078) leem o chão das águas rasas depois do estágio
            // dos grafos e antes de o estágio tardio dos grafos o gravar (o trecho de rio): desse, o do quadro anterior.
            'DiffuseFlow → GraphQueryFlow: desc:ShallowWater.ground',
            // A fonte de volume (spec 047, T051) lê a grade do volume do quadro anterior: vem antes de quem a reescreve
            // — o depósito das partículas e, depois dele, o gás (T062: a imagem dele).
            'EmitterFlow → GasFlow: desc:FogVolume.grid',
            'EmitterFlow → ParticleDepositFlow: desc:FogVolume.grid',
            // O sono dos corpos moles (spec 045, T047) e a energia dos fluidos (T044) leem os pools que os solvers e o
            // campo dos fluidos escrevem: vêm depois deles.
            'FEMFlow[FEMSchema] → BodySleepFlow: pool:FEMSchema',
            // O sono dos fluidos (C29) lê os pools deles depois dos solvers e do campo.
            'FluidFieldFlow → BodySleepFlow: pool:MPMFluidSchema',
            'FluidFieldFlow → BodySleepFlow: pool:PBFSchema',
            'FluidFieldFlow → BodySleepFlow: pool:SPHSchema',
            // As fontes com origem num fluido (spec 047, C33) leem o fluido depois do campo dos fluidos.
            'FluidFieldFlow → EmitterFlow: pool:MPMFluidSchema',
            'FluidFieldFlow → EmitterFlow: pool:PBFSchema',
            'FluidFieldFlow → EmitterFlow: pool:SPHSchema',
            // A água de fora em volta da região das partículas (spec 050, T076): o campo lê o chão das águas rasas
            // antes de o estágio tardio dos grafos o gravar (o trecho de rio): desse, o do quadro anterior.
            'FluidFieldFlow → GraphQueryFlow: desc:ShallowWater.ground',
            'FluidFieldFlow → SoftEnergyFlow: pool:MPMFluidSchema',
            'FluidFieldFlow → SoftEnergyFlow: pool:PBFSchema',
            'FluidFieldFlow → SoftEnergyFlow: pool:SPHSchema',
            // O desenho das secundárias por acúmulo (spec 050) não existia na ordem de antes: a soma lê a profundidade
            // dos opacos (depois do desenho principal e das partículas, antes da composição da refração) e a
            // composição escreve a cor depois de tudo o que a compõe.
            'ForwardFlow → DiffuseCompositeFlow: desc:FrameTargets.color',
            'ForwardFlow → DiffuseCompositeFlow: desc:FrameTargets.depth',
            'ForwardFlow → DiffuseCompositeFlow: desc:FrameTargets.samples',
            'ForwardFlow → DiffuseDrawFlow: desc:FrameTargets.depth',
            'GraphFlow → DiffuseFlow: desc:ShallowWater.ground',
            // Os níveis de altura do colisor do terreno (spec 050): o grafo os grava; o estágio dos colisores lê os do
            // quadro anterior.
            'GraphFlow → GraphQueryFlow: desc:Collider.levels',
            'GraphFlow → GraphQueryFlow: desc:Geometry.indices',
            'GraphFlow → GraphQueryFlow: desc:Geometry.indirect',
            'GraphFlow → GraphQueryFlow: desc:Geometry.vertices',
            'GraphFlow → GraphQueryFlow: desc:Geometry.wireEdges',
            // As águas rasas (spec 050): o grafo da entidade grava o chão num dos dois estágios (o que lê a rede de
            // água, no de consulta).
            'GraphFlow → GraphQueryFlow: desc:ShallowWater.ground',
            'GraphFlow → GraphQueryFlow: desc:VirtualTextures.requests',
            // A rede de água do relevo (spec 050): o grafo dela a grava; o do relevo, que lê a vista, a lê depois.
            'GraphFlow → GraphQueryFlow: desc:WaterNetwork.field',
            'GraphFlow → GraphQueryFlow: pool:Transform',
            'GraphFlow → GraphQueryFlow: pool:VertexAttributes',
            'GraphFlow → TransformFlow: pool:Transform',
            'GraphFlow → TransformRoundFlow: pool:Transform',
            // O sono dos corpos rígidos pelo mesmo canal (spec 045, T047): a marca lê o pool que o solver rígido escreve.
            'LCPFlow[LCPSchema] → BodySleepFlow: pool:LCPSchema',
            // A torneira (spec 047, T027) fica junto dos solvers de partículas: depois do solver rígido e dos colisores.
            'LCPFlow[LCPSchema] → FluidSourceFlow: pool:LCPSchema',
            // O gás (spec 047, T059) contorna os colisores: depois do solver rígido e dos colisores de superfície.
            'LCPFlow[LCPSchema] → GasFlow: pool:LCPSchema',
            'LCPFlow[LCPSchema] → TransformRoundFlow: pool:Transform',
            // Os corpos na água (spec 050): o empuxo lê os corpos como o solver rígido os deixa.
            'LCPFlow[LCPSchema] → WaterBodyFlow: pool:LCPSchema',
            'LightStateFlow → CloudNoiseFlow: pool:LightFrame',
            'LightStateFlow → ShadowMatrixFlow: pool:LightFrame',
            'LightStateFlow → SkyFlow: pool:LightFrame',
            'MPMFlow[MPMFluidSchema] → BodySleepFlow: pool:MPMFluidSchema',
            'MPMFlow[MPMSoftSchema] → BodySleepFlow: pool:MPMSoftSchema',
            'PBFFlow[PBFSchema] → BodySleepFlow: pool:PBFSchema',
            'ParticleFlow → DiffuseCompositeFlow: desc:FrameTargets.color',
            'ParticleFlow → DiffuseCompositeFlow: desc:FrameTargets.depth',
            'ParticleFlow → DiffuseCompositeFlow: desc:FrameTargets.samples',
            'ParticleFlow → DiffuseDrawFlow: desc:FrameTargets.depth',
            'RaySceneFlow → GraphQueryFlow: desc:Geometry.indices',
            'RaySceneFlow → GraphQueryFlow: desc:Geometry.indirect',
            'RaySceneFlow → GraphQueryFlow: desc:Geometry.vertices',
            'RaySceneFlow → TransformRoundFlow: pool:WorldInverse',
            'RaySceneFlow → TransformRoundFlow: pool:WorldTransform',
            'RefractionCompositeFlow → DiffuseCompositeFlow: desc:FrameTargets.color',
            'RefractionCompositeFlow → DiffuseCompositeFlow: desc:FrameTargets.depth',
            'RefractionCompositeFlow → DiffuseCompositeFlow: desc:FrameTargets.samples',
            'SPHFlow[SPHSchema] → BodySleepFlow: pool:SPHSchema',
            'SkyCompositeFlow → DiffuseCompositeFlow: desc:FrameTargets.color',
            'SurfaceColliderFlow[SurfaceCollider] → FluidSourceFlow: pool:SurfaceColliderCell',
            'SurfaceColliderFlow[SurfaceCollider] → GasFlow: pool:SurfaceColliderCell',
            'SurfaceColliderFlow[SurfaceCollider] → GraphQueryFlow: desc:Collider.levels',
            'SurfaceColliderFlow[SurfaceCollider] → GraphQueryFlow: desc:Geometry.indices',
            'SurfaceColliderFlow[SurfaceCollider] → GraphQueryFlow: desc:Geometry.indirect',
            'SurfaceColliderFlow[SurfaceCollider] → GraphQueryFlow: desc:Geometry.vertices',
            'SurfaceColliderFlow[SurfaceCollider] → GraphQueryFlow: pool:Transform',
            'SurfaceColliderFlow[SurfaceCollider] → WaterBodyFlow: pool:SurfaceColliderCell',
            // A fonte de malha (spec 047, T023) lê os índices das geometrias que o estágio das superfícies escreve.
            'SurfaceFlow → EmitterFlow: desc:Geometry.indices',
            'SurfaceFlow → TransformRoundFlow: pool:WorldTransform',
            'TransformFlow → GraphQueryFlow: pool:Transform',
            'TransformFlow → GraphQueryFlow: pool:WorldTransform',
            'TransformFlow → TransformRoundFlow: pool:WorldInverse',
            'TransformFlow → TransformRoundFlow: pool:WorldTransform',
            // Os pedidos de página das texturas virtuais (spec 049): o estágio delas zera a fatia e o grafo de geometria que
            // amostra uma imagem numa regra a preenche, antes do desenho.
            'VirtualTextureFlow → GraphFlow: desc:VirtualTextures.requests',
            'VirtualTextureFlow → GraphQueryFlow: desc:VirtualTextures.requests',
            'XPBDFlow[XPBDSoftSchema] → BodySleepFlow: pool:XPBDSoftSchema',
        ]);
    }, 180_000);

    /**
     * SC-005: registrados em três ordens embaralhadas, os mesmos estágios entram no quadro e cada um vem depois de tudo de
     * que depende. A ordem entre estágios sem dado em comum segue o registro (o desempate), sem efeito no resultado.
     */
    it('não depende da ordem de registro no que importa: as dependências e os estágios', async () => {
        const saved = JSON.parse(readFileSync(DIAGNOSIS, 'utf8')) as Diagnosis;
        for (const seed of [1, 42, 2026]) {
            for (const [name, scene] of [
                ['drawingScene', drawingScene],
                ['physicsScene', physicsScene],
            ] as const) {
                const d = await diagnoseScene(scene, seededPermutation(seed));
                const order = d.order[name]!;
                expect([...order].sort()).toEqual([...saved.order[name]!].sort());
                for (const edge of d.edges) {
                    const [from, rest] = edge.split(' → ') as [string, string];
                    const to = rest.slice(0, rest.indexOf(':'));
                    expect(order.indexOf(from), edge).toBeLessThan(order.indexOf(to));
                }
                expect(d.rejected).toEqual([]);
            }
        }
    }, 600_000);
});
