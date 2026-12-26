import { ParticlePhysics } from '../physics/ParticlePhysics';
import { sourceOfDescriptor } from '../../scene/consumers/strategies/sourceOfDescriptor';
import { MPMSoftSchema } from '../../elements/physics/bodies/schemas/MPMSoftSchema';
import { FEMSchema } from '../../elements/physics/bodies/schemas/FEMSchema';
import { XPBDSoftSchema } from '../../elements/physics/bodies/schemas/XPBDSoftSchema';
import { MPMFluidSchema } from '../../elements/physics/bodies/schemas/MPMFluidSchema';
import { PBFSchema } from '../../elements/physics/bodies/schemas/PBFSchema';
import { SPHSchema } from '../../elements/physics/bodies/schemas/SPHSchema';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import { WORKGROUP_SIZE as ENGINE_WORKGROUP_SIZE, NONE } from '../../scene/shaders/engineConstants';
import type { ComputePass } from '../../scene/contracts/gpu';
import type {
    AnyBufferSpec,
    EngineCore,
    Frame,
    StagingBufferSpec,
    StorageBufferSpec,
} from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { EventBus } from '../../scene/events/EventBus';
import { Flow } from '../../scene/flows/Flow';
import { FlowWork, type WorkContext } from '../../scene/flows/FlowWork';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import {
    slot,
    type EntitiesSlot,
    type EntityEntry,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../scene/flows/slots';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import type { World } from '../../scene/world/World';
import type { EntityId } from '../../scene/world/EntityId';
import { PerStepUniforms } from '../gpu/compute/PerStepUniforms';
import { RadixSort } from '../gpu/compute/RadixSort';
import { GpuWordSchema, wordBuffer } from '../gpu/compute/schemas';
import { Geometry } from '../geometry/Geometry';
import { expandRange, instanceRangeOfEntity, instanceTotal, rangeExtraOf } from './instanceRanges';
import { Material } from '../material/Material';
import { PointSpriteMaterial } from '../material/PointSpriteMaterial';
import { ParticleBody } from '../physics/bodies/ParticleBody';
import { particleAttributes } from '../particles/ParticleAttributes';
import { ParticleSystem } from '../particles/ParticleSystem';
import { FluidBody } from '../physics/bodies/FluidBody';
import { isFieldBody } from '../fields/fieldBody';
import { DensitySurface } from '../fields/DensitySurface';
import { StandardMaterial } from '../material/StandardMaterial';
import { materialPoint } from '../material/point/shaders';
import { MaterialFunction } from '../extension/MaterialFunction';
import { LOBES } from '../material/pbr/lobes';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import { renderableRecord } from '../scene/Renderable';
import { GEOMETRY_ROUNDS } from '../../scene/graph/geometryRounds';
import { orderGraphs } from '../../scene/graph/graphOrder';
import { queriedEntities } from '../../scene/graph/queryRuntime';
import { SetGraph } from '../../scene/graph/SetGraph';
import { VertexAttributesSchema } from '../geometry/VertexAttributesSchema';
import { Transform } from '../scene/Transform';
import { Camera } from '../scene/Camera';
import { MeshVertexSchema } from '../geometry/MeshVertexSchema';
import { RayScene, type RaySceneCapacity } from './RayScene';
import {
    RayAabbSchema,
    RayBuildParamsSchema,
    RayInstanceSourceSchema,
    RAY_WORDS,
    RayBvhSchema,
    RayGeometrySchema,
} from './schemas';
import {
    rayBounds,
    rayBuildResources as B,
    rayGather,
    rayGatherSpheresOf,
    rayInstances,
    rayLbvh,
    rayMorton,
    rayRefit,
    rayRefitPrims,
    rayReorder,
} from './shaders';

const WORKGROUP_SIZE = ENGINE_WORKGROUP_SIZE.value;
/** Tipos de primitiva (os `RAY_KIND_*` do WGSL). */
const KIND_TRIANGLES = 0;
const KIND_SPHERES = 1;
/** Primitivas da hierarquia de cima (instâncias; não são reordenadas). */
const KIND_INSTANCES = 3;
/** Bits das chaves de Morton da hierarquia de cima (8 por eixo): 6 passadas da ordenação em vez de 8. */
const TLAS_KEY_BITS = 24;
/**
 * Triângulos consecutivos (em ordem de Morton) por folha das hierarquias de baixo: um oitavo dos nós de folhas de um
 * triângulo, menos memória e menos reajuste (1 milhão de triângulos em ≤ 1 ms), com caixas justas (vizinhos).
 */
const LEAF_SIZE = 8;
/**
 * Quadros só de reajuste entre topologias novas da hierarquia de cima e das hierarquias de esferas (as instâncias e as
 * partículas andam; nos outros quadros só as caixas são reajustadas).
 */
const REFIT_FRAMES = 8;
/** A espera, em quadros do relógio da cena, entre uma topologia nova e a seguinte (os reajustes e a construção). */
const REBUILD_WAIT = REFIT_FRAMES + 1;

/** Slots do estágio da estrutura de raios. */
export interface RaySceneSlots extends SlotMap {
    /** A estrutura da cena (sem ela o estágio não faz nada). */
    readonly scene: SingletonSlot<false>;
    /** A câmera ativa, se houver: o referencial da hierarquia de cima (spec 044). Sem ela, a origem. */
    readonly camera: SingletonSlot<true>;
    /** Tudo o que é desenhado: geometria, material e transformação, com o registro `Renderable` do forward. */
    readonly renderables: EntitiesSlot;
    /** Corpos de partículas desenhados como sprites: esferas na estrutura (a posição lida do pool do corpo). */
    readonly particles: EntitiesSlot;
    /**
     * Corpos de fluido com a função `material` (spec 034 T065d): entram como volume pelo campo dos fluidos, e a função
     * deles entra na composição dos acertos (o campo guarda o índice dela por corpo).
     */
    readonly fluids: EntitiesSlot;
    /** As superfícies de nível de campos de densidade com a função `material` (spec 047, T104): como os fluidos. */
    readonly levelSets: EntitiesSlot;
    /** O espaço de trabalho da construção: temporários, a ordenação e os parâmetros por hierarquia (spec 039). */
    readonly work: WorkSlot<RaySceneWork>;
}

/** Resource de trabalho do `RaySceneFlow` (spec 039). */
class RaySceneWork extends FlowWork {
    static readonly schema = new StructSchema('RaySceneWork', {});
}

/** Capacidades dos temporários da construção (crescem por dobra). */
/** Palavras do registro de origem de uma instância (`RayInstanceSource`). */
const SOURCE_WORDS = RayInstanceSourceSchema.stride / 4;

interface ScratchSize {
    /** Primitivas comportadas (caixas, chaves, valores, contadores). */
    readonly prims: number;
    /** Hierarquias comportadas (caixa do conjunto). */
    readonly slots: number;
    /** Nós comportados (pais). */
    readonly nodes: number;
    /** Instâncias comportadas (origens). */
    readonly instances: number;
}

type Ctx = TransitionContext<RaySceneSlots>;

/** Buffers de uma geometria ligados aos kernels de cópia (outros buffers = kernels refeitos). */
interface SourceBuffers {
    /** Os vértices: a chave (o buffer da geometria da CPU, ou a geometria de série, spec 043) e a fonte ligada. */
    readonly vertices: { readonly key: object; readonly source: BindingSource };
    readonly indices: AnyBufferSpec;
    readonly indirect: AnyBufferSpec | undefined;
}

/**
 * A origem de uma hierarquia de esferas: um corpo de partículas (a faixa dele no pool) ou os vértices de uma geometria
 * desenhada como sprites (spec 042, T084: `vertices` — as esferas no espaço do objeto, a instância com a matriz dele);
 * o raio e a cor do sprite.
 */
interface SphereSource {
    readonly entity: EntityId;
    readonly body: ParticleBody | undefined;
    readonly poolKey: string | undefined;
    /** A geometria cujos vértices são os centros (sem corpo de partículas). */
    readonly vertices: Geometry | undefined;
    /** A escala uniforme do objeto (o raio do sprite é de mundo: no espaço do objeto, dividido por ela). */
    readonly scale: number;
    /** O material: a esfera de cada partícula vem dele (`Material.particleOccluder`: o raio e a cor). */
    readonly material: Pick<Material, 'particleOccluder' | 'castsShadow' | 'particleEmitter'>;
    /** O módulo do desenho do layout dos atributos do corpo (a cor e a temperatura de cada partícula, para a emissão). */
    readonly look: WgslModule;
    /** O deslocamento da cor no registro da partícula (`NONE` sem ela). */
    readonly colorOffsetVec4: number;
    /**
     * A emissão das partículas para a cópia das esferas (spec 047, T070): a intensidade e de onde vem a cor (0 a cor
     * da partícula, 1 o corpo negro à temperatura dela), e a cor do material.
     */
    emission: readonly number[];
    tint: readonly number[];
    /** As marcas da instância das esferas: a cor constante e, se o material não projeta sombra, `MATERIAL_NO_SHADOW`. */
    marks: number;
    /**
     * A âncora do domínio das partículas (spec 044, com o 0 de `vec4i`) e o deslocamento do campo `block` no registro
     * (`NONE` sem ele): as esferas locais a ela. Sem corpo de partículas, 0 e `NONE`.
     */
    readonly anchor: readonly number[];
    readonly blockOffsetVec4: number;
}

/** Hierarquia de baixo de um conteúdo de geometria ou de um corpo de partículas (esferas). */
interface Blas {
    readonly key: string;
    /** Triângulos (geometria) ou esferas (corpo de partículas, uma por folha, na ordem do pool). */
    readonly kind: typeof KIND_TRIANGLES | typeof KIND_SPHERES;
    /** A geometria (triângulos). */
    readonly geometry: Geometry | undefined;
    /** O corpo (esferas). */
    readonly particles: SphereSource | undefined;
    /** Primitivas (capacidade de triângulos). */
    readonly count: number;
    /** Folhas (`LEAF_SIZE` triângulos ou uma esfera cada). */
    readonly leaves: number;
    /** Primitivas por folha. */
    readonly leafSize: number;
    readonly vertexCount: number;
    /** Índices `uint16`. */
    readonly u16: boolean;
    /** Contagem só na GPU (registro indireto): a topologia muda com a produção — reconstrói em vez de reajustar. */
    readonly indirect: boolean;
    /** Entidades que a usam. */
    readonly users: Set<EntityId>;
    /** Faixas na estrutura (relativas ao início de cada pool). */
    nodeBase: number;
    primBase: number;
    vertexBase: number;
    /** Índice nos registros de hierarquia e na caixa do conjunto. */
    index: number;
    /** Construída alguma vez com os dados atuais. */
    built: boolean;
    /** A geometria (escrita pela GPU) já foi gravada alguma vez: pode ser construída. */
    written: boolean;
    /** O que gravar neste quadro (decidido no `framePrepare`). */
    action: 'build' | 'refit' | 'none';
    /** A geração dos parâmetros da construção com que os programas de cópia foram ligados. */
    buildGeneration?: number;
    /**
     * Topologia nova no próximo quadro (esferas: marcada quando a espera do relógio vence, a cada
     * `REFIT_FRAMES` reajustes).
     */
    rebuild: boolean;
    /** Buffers ligados aos kernels de cópia. */
    sources: SourceBuffers | undefined;
    gatherVertices: string | undefined;
    gatherTriangles: string | undefined;
    /** Cópia das esferas (o pool do corpo ligado; outro buffer = refeita). */
    gatherSpheres: string | undefined;
    /** A chave dos pontos ligados (o pool, o buffer dos vértices, ou a geometria de série). */
    particlePool: object | undefined;
}

/** Kernels genéricos (ligados aos temporários e aos pools, os mesmos para todas as hierarquias). */
interface SharedKernels {
    readonly bounds: string;
    readonly boundsSpheres: string;
    readonly morton: string;
    readonly lbvh: string;
    readonly leaves: string;
    readonly clear: string;
    readonly leavesTriangles: string;
    readonly leavesSpheres: string;
    readonly leavesAabbs: string;
    readonly climb: string;
    readonly reorderGather: string;
    readonly reorderStore: string;
    readonly instances: string;
}

/** Temporários da construção. */
interface Scratch {
    /** Primitivas comportadas (caixas, chaves, valores, contadores). */
    readonly prims: number;
    /** Hierarquias comportadas (caixa do conjunto). */
    readonly slots: number;
    /** Nós comportados (pais). */
    readonly nodes: number;
    /** Instâncias comportadas (origens). */
    readonly instances: number;
    readonly aabbs: StorageBufferSpec;
    readonly bounds: StorageBufferSpec;
    readonly keys: StorageBufferSpec;
    readonly values: StorageBufferSpec;
    readonly parents: StorageBufferSpec;
    readonly counters: StorageBufferSpec;
    /** Caixas do reajuste (seis palavras atômicas por nó). */
    readonly boxes: StorageBufferSpec;
    /** Triângulos permutados (reordenação na ordem das folhas). */
    readonly tris: StorageBufferSpec;

    readonly sources: StorageBufferSpec;
}

/** Instância de um quadro: a hierarquia, os slots e o material (bit `StandardMaterial` + índice da função, ou cor). */
interface Instance {
    readonly blas: Blas;
    readonly renderable: number;
    readonly world: number;
    readonly material: number;
    /** Albedo da cor constante (`MATERIAL_CONSTANT`). */
    readonly color: readonly [number, number, number];
    /** A âncora das esferas de partículas (spec 044, `vec4i`); sem ela, 0. */
    readonly anchor?: readonly number[];
    /** O meio da folha que a luz atravessa em linha reta (a extinção por metro e o índice); sem ele, 0. */
    readonly through?: readonly [number, number, number, number];
}

/** Material de uma entidade: `StandardMaterial` (o slot aponta o pool dele) e a função `material`, se houver. */
interface EntityMaterial {
    readonly standard: boolean;
    /** As marcas do material na instância: `MATERIAL_STANDARD` e, se ele não projeta sombra, `MATERIAL_NO_SHADOW`. */
    readonly marks: number;
    /**
     * As marcas com `MATERIAL_EMITTER`, as da instância quando a função `material` dela pode emitir; `undefined` na que
     * só tapa luz (o arame), que não é superfície para a luz.
     */
    readonly emitterMarks: number | undefined;
    readonly fn: MaterialFunction | undefined;
}

/** Bit das instâncias com `StandardMaterial` (o `GI_HIT_STANDARD` do WGSL). */
const MATERIAL_STANDARD = 0x80000000;
/** Bit das instâncias de cor constante (o `RAY_MATERIAL_CONSTANT` do WGSL): as esferas dos sprites. */
const MATERIAL_CONSTANT = 0x40000000;
/**
 * Bit das instâncias que não projetam sombra (o `RAY_INSTANCE_NO_SHADOW` do WGSL; `Material.castsShadow` falso): os
 * raios de sombra passam por elas, os outros as atingem.
 */
const MATERIAL_NO_SHADOW = 0x20000000;
/**
 * Bit das instâncias que só tapam luz (o `RAY_INSTANCE_SHADOW_ONLY` do WGSL): o material desenhado como linhas com
 * `castsShadow` — os raios de sombra as atingem como a malha cheia (o que as páginas desenham), os outros passam.
 */
const MATERIAL_SHADOW_ONLY = 0x10000000;
/**
 * Bit das instâncias cujo material pode emitir (o `RAY_INSTANCE_EMITTER` do WGSL; spec 042, R9): a função `material`
 * dela declara o lobo de emissão. Elas vêm primeiro na lista das instâncias (`RayScene.emitterCount`): a iluminação
 * global sorteia pontos nelas a cada quadro e lê a emissão que o material dá em cada ponto.
 */
const MATERIAL_EMITTER = 0x08000000;
/**
 * Bit das instâncias que emitem só pelos pontos sorteados (o `RAY_INSTANCE_POINT_EMITTER` do WGSL): as esferas das
 * partículas que emitem luz — os raios de quem junta luz passam por elas.
 */
const MATERIAL_POINT_EMITTER = 0x04000000;
/**
 * Bit das instâncias que a luz das fontes atravessa em linha reta (o `RAY_INSTANCE_LIGHT_THROUGH` do WGSL; a função
 * `material` com `straightLight`: a folha de água ampla): não projetam sombra (levam também `MATERIAL_NO_SHADOW`) e
 * quem ilumina um ponto do outro lado aplica a perda da travessia (`ray_light_through`, o meio na última palavra).
 */
const MATERIAL_LIGHT_THROUGH = 0x02000000;
/**
 * As marcas da instância de uma malha com o material `material` e a função `fn` (lidas na inserção, como os grupos de
 * desenho).
 */
function materialMarks(material: Material, fn: MaterialFunction | undefined): number {
    const straight = fn?.straightLight !== undefined && material.topology === 'triangle-list';
    return (
        ((material instanceof StandardMaterial ? MATERIAL_STANDARD : 0)
            | (material.castsShadow && !straight ? 0 : MATERIAL_NO_SHADOW)
            | (straight ? MATERIAL_LIGHT_THROUGH : 0)
            | (material.topology === 'triangle-list' ? 0 : MATERIAL_SHADOW_ONLY))
        >>> 0
    );
}

/** As marcas da instância de uma malha cuja função `material` pode emitir; `undefined` na que só tapa luz. */
function emitterMarks(material: Material, fn: MaterialFunction | undefined): number | undefined {
    const marks = materialMarks(material, fn);
    return (marks & MATERIAL_SHADOW_ONLY) !== 0 ? undefined : (marks | MATERIAL_EMITTER) >>> 0;
}

/** As funções `material` de `functions` que declaram o lobo de emissão. */
function emittingFunctions(functions: Iterable<MaterialFunction>): Set<MaterialFunction> {
    const out = new Set<MaterialFunction>();
    for (const fn of functions) if ((fn.lobeMask & LOBES.emission) !== 0) out.add(fn);
    return out;
}

/** A emissão das partículas de um corpo desenhado com `material`, para a cópia das esferas. */
function sphereEmission(material: Pick<Material, 'particleEmitter'>): number[] {
    const e = material.particleEmitter;
    return [e?.intensity ?? 0, e?.from === 'temperature' ? 1 : 0, 0, 0];
}

/** O layout sem atributos: o desenho dos corpos que não são sistemas de partículas de efeito (a cor do registro). */
const NO_ATTRIBUTES = particleAttributes(undefined);

/** A função `material` entre os recursos da entidade, se há. */
function materialFunctionOf(resources: readonly unknown[]): MaterialFunction | undefined {
    return resources.find((r): r is MaterialFunction => r instanceof MaterialFunction);
}

/**
 * O meio da folha que a luz atravessa em linha reta (a extinção e o índice), como campo da instância: o da função
 * `material` da malha marcada como folha; sem a marca, nada.
 */
function throughOf(
    source: { readonly marks?: number; readonly fn?: MaterialFunction | undefined } | undefined,
): { through?: readonly [number, number, number, number] } {
    const straight =
        ((source?.marks ?? 0) & MATERIAL_LIGHT_THROUGH) !== 0
            ? source?.fn?.straightLight
            : undefined;
    if (straight === undefined) return {};
    const [r, g, b] = straight.extinction;
    return { through: [r, g, b, straight.ior] };
}

/** Há alguma folha que a luz atravessa entre as instâncias? */
function anyThrough(instances: readonly { readonly through?: unknown }[]): boolean {
    return instances.some((inst) => inst.through !== undefined);
}

/** Grava o meio da folha da instância (se ela tem) na última palavra do registro que começa em `base`. */
function putThrough(
    floats: Float32Array,
    inst: { readonly through?: readonly [number, number, number, number] },
    base: number,
): void {
    if (inst.through !== undefined) floats.set(inst.through, base + 12);
}

/** As marcas da instância das esferas de um corpo de partículas desenhado com `material`. */
function sphereMarks(material: Pick<Material, 'castsShadow' | 'particleEmitter'>): number {
    return (
        (MATERIAL_CONSTANT
            | (material.castsShadow ? 0 : MATERIAL_NO_SHADOW)
            // As partículas que emitem luz (spec 047, T068): a instância das esferas entre as emissoras.
            | (material.particleEmitter === undefined
                ? 0
                : MATERIAL_EMITTER | MATERIAL_POINT_EMITTER))
        >>> 0
    );
}

/** Funções que leem derivadas de tela só valem no desenho (nos acertos, as constantes). */
const FRAGMENT_ONLY = /\b(dpdx|dpdy|fwidth)\w*\s*\(/;

/** Pools da estrutura (chaves) e os seus buffers ligados. */
const POOLS = [RayGeometrySchema, RayBvhSchema] as const;

/** Palavras por caixa do conjunto (mínimo e máximo em ordem de u32, com folga para 8). */
const BOUNDS_WORDS = 8;

/**
 * O que as hierarquias das geometrias dos grafos que consultam a cena gravam na rodada delas (spec 049): as já
 * construídas (as que estão no leiaute) são refeitas se o grafo delas gravou neste quadro — construção quando a contagem
 * é só da GPU, reajuste senão. As ainda não construídas entram pelo preparo do quadro seguinte (o leiaute muda).
 */
function decideConsulting(
    order: readonly {
        readonly kind: number;
        readonly users: ReadonlySet<EntityId>;
        readonly built: boolean;
        readonly indirect: boolean;
        readonly geometry?: Geometry | undefined;
        written: boolean;
        action: 'build' | 'refit' | 'none';
    }[],
    world: World,
    resources: ResourceDirectory,
): void {
    for (const b of order) {
        if (b.geometry === undefined || !consultingBlas(b, world)) continue;
        const produced = resources.isProduced(b.geometry, 'vertices');
        if (produced) b.written = true;
        if (!b.built) continue;
        b.action = produced ? (b.indirect ? 'build' : 'refit') : 'none';
    }
}

/** Alguma hierarquia de baixo é construída neste quadro, ou a de cima é refeita? */
function structureChanged(
    order: readonly { readonly action: string; readonly built: boolean }[],
    tlasStale: boolean,
): boolean {
    // Só o que muda o conteúdo sem a geometria consultada ter sido gravada: uma hierarquia construída pela primeira vez.
    void tlasStale;
    return order.some((b) => b.action === 'build' && !b.built);
}

/** Os estágios que produzem geometria antes da estrutura de raios (os `type`): o estado que ela lê. */
const GEOMETRY_WRITERS = ['SurfaceFlow', 'SoftSurfaceFlow', 'DiffuseFlow', 'GraphFlow'] as const;

/**
 * A hierarquia de baixo é da geometria de um grafo do estágio de depois da cena — o que consulta outra geometria (spec
 * 049) ou lê a vista (spec 050) —, gravada depois, nas rodadas?
 */
function consultingBlas(b: { readonly users: ReadonlySet<EntityId> }, world: World): boolean {
    for (const id of b.users)
        for (const r of world.resourcesOf(id)) if (r instanceof SetGraph && r.late) return true;
    return false;
}

/**
 * O nível de cada grafo tardio da cena nas rodadas da geometria (spec 049): 0 se não consulta a geometria de outro grafo
 * tardio; senão, um a mais que o maior nível dos que consulta — a mesma ordem em que o estágio deles os grava.
 */
function lateGraphLevels(world: World): ReadonlyMap<EntityId, number> {
    const reads = new Map<EntityId, EntityId[]>();
    for (const id of world.queryBySchema(SetGraph.schema))
        for (const r of world.resourcesOf(id))
            if (r instanceof SetGraph && r.late) reads.set(id, queriedEntities(r.consults, world));
    return orderGraphs(reads).levels;
}

/** O nível do grafo tardio dono da geometria da hierarquia `b` (o maior entre os donos; 0 sem dono tardio). */
function blasLevel(
    b: { readonly users: ReadonlySet<EntityId> },
    levels: ReadonlyMap<EntityId, number>,
): number {
    let level = 0;
    for (const id of b.users) level = Math.max(level, levels.get(id) ?? 0);
    return level;
}

/**
 * A capacidade de primitivas dos temporários para `needed`: o pedido arredondado para cima num passo de 1/8 da potência
 * de 2 abaixo dele — folga de até 1/8, não de até o dobro. Cada primitiva custa ~110 B de temporários (as caixas, as
 * chaves, os contadores, os triângulos e a ordenação): com a malha de 1,16 milhão de triângulos de uma cena, o dobro
 * seguinte eram 0,1 GB sem uso.
 */
function steppedPrims(current: number, needed: number): number {
    if (current >= needed) return current;
    const step = Math.max(1, 2 ** Math.floor(Math.log2(needed)) / 8);
    return Math.ceil(needed / step) * step;
}

/**
 * RaySceneFlow — constrói e mantém a estrutura de raios da cena na GPU (spec 033, R1). Por conteúdo de geometria, uma
 * hierarquia de baixo: os vértices e os triângulos copiados para os pools da `RayScene`, as caixas, os códigos de
 * Morton ordenados pela ordenação radix, a hierarquia LBVH e as caixas de baixo para cima. Geometria escrita na GPU
 * (superfícies, grafos, corpos moles) é reajustada nos quadros em que o seu produtor a marca (`produced('vertices')`):
 * caixas novas na mesma topologia; com a contagem só na GPU (registro indireto), reconstruída. Por quadro, a hierarquia
 * de cima sobre as instâncias (as matrizes de mundo lidas na GPU). Nenhuma leitura de volta.
 *
 * Vem depois dos estágios que escrevem geometria pela ordem do quadro (spec 043): lê os vértices e os índices deles, e o
 * `framePrepare` dele, que segue a mesma ordem, vê as marcas de produção do quadro. Sem `RayScene` na cena o estágio fica
 * pendente e não custa nada.
 */
export class RaySceneFlow extends Flow<RaySceneSlots, 'idle'> {
    readonly type = 'RaySceneFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        // A geometria como os estágios que a produzem a deixam — antes de os grafos que consultam a cena (spec 049)
        // escreverem a deles por cima: esses rodam depois da estrutura, e a rodada seguinte do grupo a refaz com eles.
        use.resource(Geometry, 'vertices', { after: GEOMETRY_WRITERS }),
        use.resource(Geometry, 'indices', { after: GEOMETRY_WRITERS }),
        use.resource(Geometry, 'indirect', { after: GEOMETRY_WRITERS }),
        // As partículas dos corpos, como os solvers e o campo de fluido as deixam.
        use.pool(SPHSchema.name),
        use.pool(PBFSchema.name),
        use.pool(MPMFluidSchema.name),
        use.pool(XPBDSoftSchema.name),
        use.pool(FEMSchema.name),
        use.pool(MPMSoftSchema.name),
        // As matrizes de mundo como a composição do quadro as deixa; a rodada da geometria as refaz depois (spec 049).
        use.pool(Transform.worldSchema.name, { after: ['TransformFlow'] }),
        use.pool(Transform.worldInverseSchema.name, { after: ['TransformFlow'] }),
    ];
    readonly slots: RaySceneSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly work: WorkContext;
    private readonly resources: ResourceDirectory;
    private readonly world: World;
    private readonly events: EventBus;
    private readonly params: PerStepUniforms;
    private readonly blas = new Map<string, Blas>();
    private readonly blasOf = new Map<EntityId, Blas>();
    /** Hierarquia de esferas de cada corpo de sprites. */
    private readonly sphereOf = new Map<EntityId, Blas>();
    /** Os pools dos materiais com esfera vistos nos corpos (um material deles enviado muda o raio ou a cor). */
    private readonly occluderPools = new Set<string>();
    private readonly materialOf = new Map<EntityId, EntityMaterial>();
    /** A função `material` dos corpos de fluido (volume pelo campo). */
    private readonly fluidFunctions = new Map<EntityId, MaterialFunction>();
    /** Módulos das funções na ordem dos índices gravados (outros módulos = refaz). */
    private functionModules: readonly WgslModule[] = [];
    /** As funções `material` da cena que declaram o lobo de emissão (refeito quando um evento marca as funções). */
    private emitting: ReadonlySet<MaterialFunction> = new Set();
    private instances: Instance[] = [];
    private order: Blas[] = [];
    private scratchSize: ScratchSize | undefined;
    private sort: RadixSort | undefined;
    private sortCapacity = 0;
    private shared: SharedKernels | undefined;
    /** Buffers dos pools ligados aos kernels (outro buffer = kernels refeitos). */
    private pools: readonly (StorageBufferSpec | undefined)[] = [];
    /** O pool das inversas de mundo (spec 037), pedido por este estágio; trocado, os kernels religam. */
    private inverses: StorageBufferSpec | undefined;
    private scene: RayScene | undefined;
    /** O conjunto mudou: refaz o leiaute, os registros e as origens das instâncias. */
    private layoutDirty = true;
    /** Primeiro quadro depois de uma realocação: toda hierarquia é reconstruída. */
    private rebuildAll = true;
    private unsupported = false;

    constructor(ctx: FlowContext) {
        super();
        const work = new RaySceneWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            scene: slot.singleton(RayScene.schema),
            camera: slot.singleton(Camera.schema, { optional: true }),
            renderables: slot.entities({
                all: [Geometry, Material, Transform],
                record: renderableRecord,
            }),
            // Os corpos de partículas com material (os que têm a esfera dos raios: `Material.particleOccluder`).
            particles: slot.entities({ all: [ParticleBody, Material] }),
            fluids: slot.entities({ all: [FluidBody, MaterialFunction] }),
            levelSets: slot.entities({ all: [DensitySurface, MaterialFunction] }),
            work: slot.work(() => work),
        };
        this.resources = ctx.resources;
        this.world = ctx.world;
        this.events = ctx.events;
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (r instanceof MaterialFunction) this.functionsDirty = true;
                if (r instanceof Material && r.particleOccluder !== undefined)
                    this.paramsDirty = true;
            }),
            ctx.events.on('poolWritten', (e) => {
                if (materialPoint.isRecord(e.schema)) this.functionsDirty = true;
                if (
                    e.schema.name === PointSpriteMaterial.schema.name
                    || this.occluderPools.has(e.schema.name)
                ) {
                    this.paramsDirty = true;
                    // O material das esferas mudou: a emissão e a cor delas (spec 047, T070).
                    for (const b of this.sphereOf.values()) {
                        const source = b.particles;
                        if (source === undefined) continue;
                        source.emission = sphereEmission(source.material);
                        // Passou a emitir, ou deixou: a instância muda de lugar entre as emissoras.
                        const marks = sphereMarks(source.material);
                        if (marks !== source.marks) {
                            source.marks = marks;
                            this.layoutDirty = true;
                        }
                        source.tint = source.material.particleOccluder?.color ?? source.tint;
                    }
                }
            }),
            ctx.events.on('entitiesRecomposed', () => {
                this.functionsDirty = true;
            }),
        ];
        work.use({ descriptors: () => this.scratchDescriptors() });
        this.params = new PerStepUniforms(this.work, {
            id: 'ray_build_params',
            schema: RayBuildParamsSchema,
        });
        this.params.reserve(2);
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.track(c.bound.slots.renderables.entries, []);
                        this.trackParticles(c.bound.slots.particles.entries, []);
                        this.trackFluids(c.bound.slots.fluids.entries, []);
                        this.trackFluids(c.bound.slots.levelSets.entries, []);
                        this.functionsDirty = true;
                        // Uma espera pedida antes se perdeu.
                        this.timerArmed = false;
                    },
                },
                entitiesChanged: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type !== 'entitiesChanged') return;
                        const set =
                            e.slot === 'particles'
                                ? c.bound.slots.particles
                                : e.slot === 'fluids'
                                  ? c.bound.slots.fluids
                                  : e.slot === 'levelSets'
                                    ? c.bound.slots.levelSets
                                    : c.bound.slots.renderables;
                        const added = e.added
                            .map((id) => set.entry(id))
                            .filter((x) => x !== undefined);
                        if (e.slot === 'particles') this.trackParticles(added, e.removed);
                        else if (e.slot === 'fluids' || e.slot === 'levelSets')
                            this.trackFluids(added, e.removed);
                        else this.track(added, e.removed);
                        this.functionsDirty = true;
                    },
                },
                slotChanged: 'ignore',
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.hasCamera = c.bound.slots.camera !== undefined;
                        this.round = 0;
                        const scene = c.bound.slots.scene.resource as RayScene;
                        this.prepare(scene);
                        // Quem consulta a estrutura (os grafos de geometria, spec 049) sabe quando ela muda de conteúdo sem
                        // que a geometria consultada tenha sido gravada: uma hierarquia construída, a de cima refeita.
                        c.produced(scene, 'bvh', structureChanged(this.order, this.tlasStale));
                    },
                },
                // Gravada uma topologia nova (a hierarquia de cima, as esferas), a seguinte fica marcada para daqui a
                // `REBUILD_WAIT` quadros do relógio da cena — nos de entremeio, só os reajustes.
                frameRecorded: {
                    to: 'idle',
                    run: (_e, c) => {
                        if (this.rebuiltNow && !this.timerArmed) {
                            c.timer(REBUILD_WAIT);
                            this.timerArmed = true;
                        }
                        this.rebuiltNow = false;
                    },
                },
                timerElapsed: {
                    to: 'idle',
                    run: () => {
                        this.timerArmed = false;
                        this.tlasStale = true;
                        for (const b of this.blas.values()) b.rebuild = true;
                    },
                },
            },
        };
    }

    /** Grava as hierarquias de baixo pendentes ou produzidas e a hierarquia de cima. */
    dispatch(frame: Frame, _bound: BoundFlow<RaySceneSlots>): void {
        this.recordPart(frame, 'all');
    }

    /** O grupo de rodadas da geometria (spec 049): a estrutura é refeita entre as rodadas dos grafos que a consultam. */
    readonly substepGroup = GEOMETRY_ROUNDS;

    /**
     * Uma rodada do grupo (spec 049, FR-023). A primeira grava a estrutura do quadro — sem as geometrias dos grafos que
     * consultam a cena, que ainda não rodaram. Depois de cada nível desses grafos: a rodada ímpar grava as hierarquias
     * das geometrias deles (a composição das matrizes das cópias vem na mesma rodada, depois), e a par seguinte, a
     * hierarquia de cima com as matrizes já compostas. Com uma rodada só (nenhum grafo de consulta a gravar), tudo de
     * uma vez.
     */
    recordCoupling(frame: Frame, _bound: BoundFlow, slots: number): void {
        const round = this.round++;
        if (slots === 1) this.recordPart(frame, 'all');
        else if (round === 0) {
            this.lateLevels = lateGraphLevels(this.world);
            this.recordPart(frame, 'early');
        } else this.recordPart(frame, round % 2 === 1 ? 'lateBlas' : 'lateTlas', (round - 1) >> 1);
    }

    /** O nível de cada grafo tardio nas rodadas deste quadro (calculado na primeira rodada). */
    private lateLevels: ReadonlyMap<EntityId, number> = new Map();

    /** A rodada do quadro (zerada no `framePrepare`). */
    private round = 0;

    /**
     * Grava uma parte da estrutura: tudo (`all`); tudo menos as geometrias dos grafos que consultam a cena (`early`); só as
     * hierarquias de baixo delas (`lateBlas`); ou só a hierarquia de cima, reajustada (`lateTlas`).
     */
    private recordPart(
        frame: Frame,
        part: 'all' | 'early' | 'lateBlas' | 'lateTlas',
        level = 0,
    ): void {
        const scratch = this.scratch;
        const shared = this.shared;
        if (scratch === undefined || shared === undefined || this.unsupported) return;
        frame.clear(scratch.bounds);
        // As geometrias dos grafos que consultam a cena anunciam a gravação depois do preparo deste estágio (eles vêm
        // depois na ordem): na rodada delas, o que gravar sai da marca de produção de agora.
        if (part === 'lateBlas') decideConsulting(this.order, this.world, this.resources);
        const work = this.order.filter(
            (b) =>
                b.action !== 'none'
                && part !== 'lateTlas'
                && (part === 'all' || consultingBlas(b, this.world) === (part === 'lateBlas'))
                // Na rodada de um nível, só as geometrias que os grafos desse nível acabaram de gravar.
                && (part !== 'lateBlas' || blasLevel(b, this.lateLevels) === level)
                && (b.kind === KIND_SPHERES
                    ? b.gatherSpheres !== undefined
                    : b.gatherVertices !== undefined && b.gatherTriangles !== undefined),
        );
        const late = part === 'lateBlas' || part === 'lateTlas';
        if (!late)
            this.lastFrame = {
                built: 0,
                refit: 0,
                instances: this.instances.length,
                tlasRebuilt: false,
            };
        // Hierarquias de baixo num passe só (os despachos do mesmo passe já se ordenam pelas escritas).
        if (work.length > 0) {
            frame.compute('RaySceneFlow.blas', (pass) => {
                for (const b of work) {
                    const build = b.action === 'build';
                    const offset = [this.params.offset(b.index)];
                    if (b.kind === KIND_SPHERES) {
                        this.recordSpheres(frame, pass, shared, scratch, b, offset, build);
                        continue;
                    }
                    this.run(pass, b.gatherVertices!, offset, b.vertexCount);
                    if (build) {
                        this.run(pass, b.gatherTriangles!, offset, b.count);
                        this.run(pass, shared.bounds, offset, b.count);
                        this.recordHierarchy(
                            frame,
                            pass,
                            shared,
                            scratch,
                            offset,
                            b.count,
                            b.leaves,
                            32,
                        );
                        this.run(pass, shared.reorderGather, offset, b.count);
                        this.run(pass, shared.reorderStore, offset, b.count);
                    }
                    this.run(pass, shared.leavesTriangles, offset, b.leaves);
                    this.run(pass, shared.clear, offset, b.leaves - 1);
                    this.run(pass, shared.climb, offset, b.leaves);
                    b.built = true;
                    if (build) this.lastFrame.built++;
                    else this.lastFrame.refit++;
                }
            });
        }
        if (part === 'all' || part === 'lateBlas') this.rebuildAll = false;
        if (part === 'lateBlas') return;
        // Hierarquia de cima (região depois das de baixo), refeita a cada quadro.
        const n = this.instances.length;
        if (n === 0) return;
        const offset = [this.params.offset(this.order.length)];
        // Topologia nova quando o conjunto muda e a cada `REFIT_FRAMES` quadros de reajuste (as instâncias que andam muito
        // afrouxam as caixas); nos outros, só as caixas são reajustadas.
        const rebuild = this.tlasStale && !late;
        frame.compute('RaySceneFlow.tlas', (pass) => {
            const camera = this.instancesCamera;
            const instances =
                this.hasCamera
                && camera !== undefined
                && this.work.work.pipelines.compute(camera) !== undefined
                    ? camera
                    : shared.instances;
            this.run(pass, instances, offset, n);
            if (rebuild)
                this.recordHierarchy(frame, pass, shared, scratch, offset, n, n, TLAS_KEY_BITS);
            this.run(pass, shared.clear, offset, n - 1);
            this.run(pass, shared.leavesAabbs, offset, n);
            this.run(pass, shared.climb, offset, n);
        });
        if (rebuild) {
            this.tlasStale = false;
            this.rebuiltNow = true;
        }
        this.lastFrame.tlasRebuilt = rebuild;
    }

    /** O que o último quadro gravou (para testes e depuração): construções, reajustes e instâncias. */
    lastFrame: { built: number; refit: number; instances: number; tlasRebuilt: boolean } = {
        built: 0,
        refit: 0,
        instances: 0,
        tlasRebuilt: false,
    };
    /**
     * A topologia da hierarquia de cima não vale (o conjunto de instâncias mudou, ou a espera do relógio venceu: as
     * instâncias que andam muito afrouxam as caixas).
     */
    private tlasStale = true;
    /** Uma topologia nova foi gravada neste quadro; a espera da seguinte está pedida ao relógio da cena. */
    private rebuiltNow = false;
    private timerArmed = false;
    /**
     * As funções `material` da cena podem ter mudado (um evento) e os parâmetros das hierarquias esperam ser escritos
     * (o leiaute refeito, o material dos sprites enviado).
     */
    private functionsDirty = true;
    private paramsDirty = true;
    /** Os cancelamentos das escutas do barramento. */
    private readonly offs: readonly (() => void)[];

    /** Libera kernels, temporários, a ordenação e os parâmetros. */
    override dispose(): void {
        for (const off of this.offs) off();
        for (const b of this.blas.values()) this.releaseGather(b);
        this.blas.clear();
        this.blasOf.clear();
        this.sphereOf.clear();
        this.releaseShared();
        this.sort?.destroy();
    }

    private get core(): EngineCore {
        return this.work.core;
    }

    /** Os temporários no Resource de trabalho, pelas capacidades atuais (spec 039). */
    private scratchDescriptors(): readonly GPUDescriptor[] {
        const n = this.scratchSize;
        if (n === undefined) return [];
        const id = (name: string): string => `ray_scene:${name}`;
        return [
            wordBuffer(id('aabbs'), n.prims * RayAabbSchema.stride),
            wordBuffer(id('bounds'), n.slots * BOUNDS_WORDS * 4),
            wordBuffer(id('keys'), n.prims * 4),
            wordBuffer(id('values'), n.prims * 4),
            wordBuffer(id('parents'), n.nodes * 4),
            wordBuffer(id('counters'), n.prims * 2 * 4),
            wordBuffer(id('boxes'), n.prims * 2 * 6 * 4),
            wordBuffer(id('tris'), n.prims * RAY_WORDS.triangle * RayGeometrySchema.stride),
            // As origens das instâncias vêm da CPU (enviadas pela C2 antes da gravação).
            {
                id: id('sources'),
                role: 'storage-ro',
                schema: GpuWordSchema,
                count: Math.max(4, (n.instances * RayInstanceSourceSchema.stride) / 4),
            },
        ];
    }

    /** Os temporários que a C2 alocou (ou `undefined` antes do primeiro dimensionamento). */
    private get scratch(): Scratch | undefined {
        const n = this.scratchSize;
        if (n === undefined) return undefined;
        const of = (name: string): StorageBufferSpec =>
            this.resources.bufferOf(this.work.work, `ray_scene:${name}`) as StorageBufferSpec;
        return {
            ...n,
            aabbs: of('aabbs'),
            bounds: of('bounds'),
            keys: of('keys'),
            values: of('values'),
            parents: of('parents'),
            counters: of('counters'),
            boxes: of('boxes'),
            tris: of('tris'),
            sources: of('sources'),
        };
    }

    /**
     * Esferas de um corpo de partículas: a cópia das posições do pool a cada quadro; na construção, as caixas, os
     * códigos e a hierarquia (folhas na ordem do pool, sem reordenar); sempre as caixas das folhas e a subida.
     */
    private recordSpheres(
        frame: Frame,
        pass: ComputePass,
        shared: SharedKernels,
        scratch: Scratch,
        b: Blas,
        offset: number[],
        build: boolean,
    ): void {
        this.run(pass, b.gatherSpheres!, offset, b.count);
        if (build) {
            this.run(pass, shared.boundsSpheres, offset, b.count);
            this.recordHierarchy(frame, pass, shared, scratch, offset, b.count, b.leaves, 32);
        }
        this.run(pass, shared.leavesSpheres, offset, b.leaves);
        this.run(pass, shared.clear, offset, b.leaves - 1);
        this.run(pass, shared.climb, offset, b.leaves);
        b.built = true;
        if (build) {
            b.rebuild = false;
            this.rebuiltNow = true;
        }
        if (build) this.lastFrame.built++;
        else this.lastFrame.refit++;
    }

    /** Morton → ordenação (chaves de `bits` bits) → hierarquia (nós internos e folhas), no passe aberto. */
    private recordHierarchy(
        frame: Frame,
        pass: ComputePass,
        shared: SharedKernels,
        scratch: Scratch,
        offset: number[],
        count: number,
        leaves: number,
        bits: number,
    ): void {
        this.run(pass, shared.morton, offset, count);
        this.sort!.record(frame, { keys: scratch.keys, values: scratch.values, count, bits, pass });
        if (leaves > 1) this.run(pass, shared.lbvh, offset, leaves - 1);
        this.run(pass, shared.leaves, offset, leaves);
    }

    private run(pass: ComputePass, kernel: string, offset: number[], count: number): void {
        if (count <= 0) return;
        this.work.work.pipelines.use(pass.bind, kernel, { draw: offset });
        pass.dispatch.invocations(count, WORKGROUP_SIZE);
    }

    /** Entidades que entraram (hierarquia do conteúdo criada ou compartilhada) e saíram (liberada sem usuários). */
    private track(added: readonly EntityEntry[], removed: readonly EntityId[]): void {
        for (const id of removed) {
            const spheres = this.sphereOf.get(id);
            if (spheres?.particles?.vertices !== undefined) {
                this.sphereOf.delete(id);
                this.releaseGather(spheres);
                this.blas.delete(spheres.key);
            }
            const b = this.blasOf.get(id);
            if (b === undefined) continue;
            this.blasOf.delete(id);
            this.materialOf.delete(id);
            b.users.delete(id);
            if (b.users.size === 0) {
                this.releaseGather(b);
                this.blas.delete(b.key);
            }
        }
        for (const entry of added) {
            const geometry = entry.get(Geometry);
            // Só triângulos indexados desenhados como triângulos entram (nuvens de pontos e arames não são superfícies;
            // a malha desenhada como sprites pelo material também não — a esfera de sprites não é uma bola). O arame com
            // `castsShadow` entra só para os raios de sombra, como a malha cheia que as páginas desenham (T084).
            const material = entry.get(Material);
            // A malha desenhada como sprites que projetam (T084): uma esfera por vértice, como as páginas a desenham.
            if (
                material instanceof PointSpriteMaterial
                && material.castsShadow
                && geometry.vertexCount > 0
                && !this.sphereOf.has(entry.entityId)
                && !entry.resources.some((r) => r instanceof ParticleBody)
            ) {
                this.trackVertexSprites(entry, geometry, material);
                continue;
            }
            const shadowOnly = material.topology === 'line-list' && material.castsShadow;
            if (
                geometry.indexCount < 3
                || (material.topology !== 'triangle-list' && !shadowOnly)
                || this.blasOf.has(entry.entityId)
            )
                continue;
            const key = geometry.contentKey ?? `entity:${entry.entityId}`;
            let b = this.blas.get(key);
            if (b === undefined) {
                b = {
                    key,
                    kind: KIND_TRIANGLES,
                    geometry,
                    particles: undefined,
                    count: Math.floor(geometry.indexCount / 3),
                    leaves: Math.ceil(Math.floor(geometry.indexCount / 3) / LEAF_SIZE),
                    leafSize: LEAF_SIZE,
                    vertexCount: geometry.vertexCount,
                    u16: geometry.indexFormat === 'uint16',
                    indirect: geometry.getDescriptors().some((d) => d.role === 'indirect'),
                    users: new Set(),
                    nodeBase: 0,
                    primBase: 0,
                    vertexBase: 0,
                    index: 0,
                    built: false,
                    written: false,
                    action: 'none',
                    rebuild: false,
                    sources: undefined,
                    gatherVertices: undefined,
                    gatherTriangles: undefined,
                    gatherSpheres: undefined,
                    particlePool: undefined,
                };
                this.blas.set(key, b);
            }
            b.users.add(entry.entityId);
            this.blasOf.set(entry.entityId, b);
            const fn = materialFunctionOf(entry.resources);
            this.materialOf.set(entry.entityId, {
                standard: entry.get(Material) instanceof StandardMaterial,
                marks: materialMarks(entry.get(Material), fn),
                emitterMarks: emitterMarks(entry.get(Material), fn),
                fn,
            });
        }
        this.layoutDirty = true;
    }

    /** A hierarquia de esferas dos vértices de uma geometria desenhada como sprites (uma por entidade). */
    private trackVertexSprites(
        entry: EntityEntry,
        geometry: Geometry,
        material: PointSpriteMaterial,
    ): void {
        const id = entry.entityId;
        const s = entry.get(Transform).data.scale;
        const scale = Math.cbrt(Math.abs((s[0] ?? 1) * (s[1] ?? 1) * (s[2] ?? 1))) || 1;
        const b: Blas = {
            key: `sprites:${id}`,
            kind: KIND_SPHERES,
            geometry: undefined,
            particles: {
                entity: id,
                body: undefined,
                poolKey: undefined,
                vertices: geometry,
                scale,
                material,
                marks: sphereMarks(material),
                look: NO_ATTRIBUTES.look,
                colorOffsetVec4: NONE.value,
                emission: sphereEmission(material),
                tint: material.particleOccluder?.color ?? [1, 1, 1, 1],
                anchor: [0, 0, 0, 0],
                blockOffsetVec4: NONE.value,
            },
            count: geometry.vertexCount,
            leaves: geometry.vertexCount,
            leafSize: 1,
            vertexCount: 0,
            u16: false,
            indirect: false,
            users: new Set([id]),
            nodeBase: 0,
            primBase: 0,
            vertexBase: 0,
            index: 0,
            built: false,
            written: false,
            action: 'none',
            rebuild: false,
            sources: undefined,
            gatherVertices: undefined,
            gatherTriangles: undefined,
            gatherSpheres: undefined,
            particlePool: undefined,
        };
        this.blas.set(b.key, b);
        this.sphereOf.set(id, b);
    }

    /**
     * Corpos de partículas desenhados pelo material deles que entraram (uma hierarquia de esferas cada, do raio e da
     * cor da esfera do material: `Material.particleOccluder`) e saíram. Os corpos da superfície de água ficam de fora: entram como volume pelo campo.
     */
    private trackParticles(added: readonly EntityEntry[], removed: readonly EntityId[]): void {
        for (const id of removed) {
            const b = this.sphereOf.get(id);
            if (b === undefined || b.particles?.vertices !== undefined) continue;
            this.sphereOf.delete(id);
            this.releaseGather(b);
            this.blas.delete(b.key);
        }
        for (const entry of added) {
            const id = entry.entityId;
            if (this.sphereOf.has(id) || isFieldBody(entry.resources)) continue;
            // A esfera de cada partícula pelo material (o sprite, o cartão, a malha, a cabeça do rastro; spec 047,
            // T042); o corpo com geometria (a superfície de um corpo mole) entra como malha; sem esfera, fica fora.
            const material = entry.get(Material);
            if (material.particleOccluder === undefined) continue;
            if (entry.resources.some((r) => r instanceof Geometry)) continue;
            const pooled = material.getDescriptors()[0]?.schema?.name;
            if (pooled !== undefined) this.occluderPools.add(pooled);
            const body = entry.get(ParticleBody);
            const poolKey = this.resources.poolKeyForResource(body);
            if (poolKey === undefined) continue;
            const b: Blas = {
                key: `particles:${id}`,
                kind: KIND_SPHERES,
                geometry: undefined,
                particles: {
                    entity: id,
                    body,
                    poolKey,
                    vertices: undefined,
                    scale: 1,
                    material,
                    marks: sphereMarks(material),
                    look:
                        body instanceof ParticleSystem ? body.attributes.look : NO_ATTRIBUTES.look,
                    colorOffsetVec4:
                        body.colorField === undefined
                            ? NONE.value
                            : body.particleSchema.offsetOf(body.colorField) / 16,
                    emission: sphereEmission(material),
                    tint: material.particleOccluder.color,
                    anchor: [...ParticlePhysics.of(this.world).anchor, 0],
                    blockOffsetVec4: body.particleSchema.fields.has('block')
                        ? body.particleSchema.offsetOf('block') / 16
                        : NONE.value,
                },
                count: body.count,
                leaves: body.count,
                leafSize: 1,
                vertexCount: 0,
                u16: false,
                indirect: false,
                users: new Set([id]),
                nodeBase: 0,
                primBase: 0,
                vertexBase: 0,
                index: 0,
                built: false,
                written: false,
                action: 'none',
                rebuild: false,
                sources: undefined,
                gatherVertices: undefined,
                gatherTriangles: undefined,
                gatherSpheres: undefined,
                particlePool: undefined,
            };
            this.blas.set(b.key, b);
            this.sphereOf.set(id, b);
        }
        this.layoutDirty = true;
    }

    /** Corpos de fluido com a função `material` que entraram e saíram (a função entra na composição dos acertos). */
    private trackFluids(added: readonly EntityEntry[], removed: readonly EntityId[]): void {
        for (const id of removed) this.fluidFunctions.delete(id);
        for (const entry of added) {
            if (!isFieldBody(entry.resources)) continue;
            const fn = entry.resources.find(
                (r): r is MaterialFunction => r instanceof MaterialFunction,
            );
            if (fn !== undefined) this.fluidFunctions.set(entry.entityId, fn);
        }
        this.layoutDirty = true;
    }

    /** As funções `material` da cena: as das entidades desenhadas e as dos corpos de fluido. */
    private *sceneFunctions(): Iterable<MaterialFunction> {
        for (const m of this.materialOf.values()) if (m.fn !== undefined) yield m.fn;
        yield* this.fluidFunctions.values();
    }

    /** Instâncias comportadas: as entidades desenhadas e os corpos de sprites. */
    private get instanceCount(): number {
        return instanceTotal(this.blasOf.size, this.sphereOf.size, this.rangeExtra);
    }

    /** As instâncias além de uma por entidade (spec 049: a faixa de cada peça de grafo), refeito a cada layout. */
    private rangeExtra = 0;

    /** A faixa de matrizes de mundo das instâncias da entidade (spec 049), ou `undefined` sem `InstanceRange`. */
    private instanceRangeOf(
        id: EntityId,
    ): { readonly first: number; readonly count: number } | undefined {
        return instanceRangeOfEntity(this.world, this.resources, id);
    }

    /** Antes da gravação: capacidades, faixas, registros, temporários, kernels e parâmetros. */
    private prepare(scene: RayScene): void {
        if (this.unsupported) return;
        if (scene !== this.scene) {
            this.scene = scene;
            this.layoutDirty = true;
            this.rebuildAll = true;
        }
        // As funções `material` só são percorridas quando um evento as marca.
        if (this.functionsDirty) {
            this.functionsDirty = false;
            if (this.functionsChanged()) this.layoutDirty = true;
            // As que declaram o lobo de emissão (as instâncias delas vêm primeiro, com a marca).
            const emitting = emittingFunctions(this.sceneFunctions());
            if (
                emitting.size !== this.emitting.size
                || [...emitting].some((fn) => !this.emitting.has(fn))
            )
                this.layoutDirty = true;
            this.emitting = emitting;
        }
        if (this.layoutDirty) this.layout(scene);
        const pools = POOLS.map((s) => this.resources.poolBufferSpec(s.name));
        if (pools.some((p) => p === undefined)) return;
        if (pools.some((p, k) => p !== this.pools[k])) {
            // Pools realocados: o conteúdo de GPU se perdeu e os kernels ligam os buffers novos.
            this.pools = pools;
            this.releaseShared();
            for (const b of this.blas.values()) this.releaseGather(b);
            this.rebuildAll = true;
            this.layoutDirty = true;
            this.layout(scene);
        }
        if (this.rebuildAll) for (const b of this.blas.values()) b.built = false;
        this.ensureScratch();
        if (this.unsupported) return;
        this.ensureKernels();
        if (this.decide()) this.layout(scene);
        this.writeParams(scene);
    }

    /**
     * O que cada hierarquia grava neste quadro: construção (nova, topologia ou buffers novos, contagem só na GPU
     * produzida), reajuste (produzida, mesma topologia) ou nada. Geometria escrita na GPU entra depois da primeira
     * produção. Devolve `true` quando o conjunto de hierarquias prontas mudou (refaz as instâncias).
     */
    private decide(): boolean {
        let changed = false;
        for (const b of this.order) {
            const wasReady = b.built || b.action === 'build';
            if (b.kind === KIND_SPHERES) {
                // As partículas andam a cada quadro: reajuste sempre, topologia nova de tempos em tempos.
                if (b.gatherSpheres === undefined) b.action = 'none';
                else b.action = !b.built || b.rebuild ? 'build' : 'refit';
                if ((b.built || b.action === 'build') !== wasReady) changed = true;
                continue;
            }
            const geometry = b.geometry!;
            const gpuWritten = this.resources.hasGpuWriter(geometry, 'vertices');
            const produced = this.resources.isProduced(geometry, 'vertices');
            // A geometria escrita pela GPU só é construída depois de gravada uma vez — e a marca de gravação vale um
            // quadro só: fica guardado que ela já foi gravada, para a construção acontecer quando os programas ficarem
            // prontos (um grafo parado não grava de novo).
            if (produced) b.written = true;
            if (b.gatherVertices === undefined || (gpuWritten && !b.built && !b.written))
                b.action = 'none';
            else if (!b.built || (produced && b.indirect)) b.action = 'build';
            else b.action = produced ? 'refit' : 'none';
            const ready = b.built || b.action === 'build';
            if (ready !== wasReady) changed = true;
        }
        return changed;
    }

    /** Faixas das hierarquias, capacidades, uniform da estrutura, registros de hierarquia e origens das instâncias. */
    private layout(scene: RayScene): void {
        this.layoutDirty = false;
        this.paramsDirty = true;
        this.order = [...this.blas.values()];
        // A faixa de instâncias de uma peça de grafo (spec 049): uma instância por posição, não uma por entidade.
        this.rangeExtra = rangeExtraOf(this.blasOf, (id) => this.instanceRangeOf(id));
        let vertices = 0;
        let triangles = 0;
        let spheres = 0;
        let nodes = 0;
        this.order.forEach((b, i) => {
            b.index = i;
            b.vertexBase = vertices;
            b.primBase = b.kind === KIND_SPHERES ? spheres : triangles;
            b.nodeBase = nodes;
            vertices += b.vertexCount;
            if (b.kind === KIND_SPHERES) spheres += b.count;
            else triangles += b.count;
            nodes += 2 * b.leaves - 1;
        });
        const functions = this.composeFunctions(scene);
        // As instâncias cujo material pode emitir (a função dela nos acertos declara o lobo de emissão) vêm primeiro.
        const emitters: Instance[] = [];
        const others: Instance[] = [];
        for (const [id, b] of this.blasOf) {
            if (!b.built && b.action !== 'build') continue;
            const renderable = this.recordSlotOf(id);
            if (renderable === undefined) continue;
            const instances = this.instanceRangeOf(id);
            const world = this.resources.poolSlotOf(Transform.worldSchema.name, id) ?? NONE.value;
            const m = this.materialOf.get(id);
            const composite = m?.fn?.composite?.module;
            const index = composite === undefined ? -1 : functions.indexOf(composite);
            const emitting =
                m?.fn !== undefined && index >= 0 && this.emitting.has(m.fn)
                    ? m.emitterMarks
                    : undefined;
            const material = (emitting ?? m?.marks ?? 0) | (index + 1);
            // Uma instância por posição da faixa (spec 049): o registro e a matriz de cada uma; as demais, uma só.
            (emitting === undefined ? others : emitters).push(
                ...expandRange(
                    {
                        blas: b,
                        renderable,
                        world,
                        material: material >>> 0,
                        color: [0, 0, 0],
                        ...throughOf(m),
                    } satisfies Instance,
                    instances,
                ),
            );
        }
        // As esferas dos corpos cujas partículas emitem luz (spec 047, T068) também, entre as emissoras.
        const plain: Instance[] = [];
        // As esferas dos corpos já estão em mundo (sem matriz); as dos vértices de uma geometria, no espaço do objeto (a
        // matriz dele). Sem registro de desenho: a cor do sprite como albedo.
        for (const b of this.sphereOf.values()) {
            if (!b.built && b.action !== 'build') continue;
            const c = b.particles!.material.particleOccluder?.color ?? [1, 1, 1, 1];
            const world =
                b.particles!.vertices === undefined
                    ? NONE.value
                    : (this.resources.poolSlotOf(Transform.worldSchema.name, b.particles!.entity)
                      ?? NONE.value);
            (b.particles!.material.particleEmitter === undefined ? plain : emitters).push({
                blas: b,
                renderable: NONE.value,
                world,
                material: b.particles!.marks,
                color: [c[0]!, c[1]!, c[2]!],
                // As esferas de um corpo de partículas: locais à âncora do domínio (spec 044).
                anchor: b.particles!.anchor,
            });
        }
        this.instances = [...emitters, ...others, ...plain];
        // Com alguma folha que a luz atravessa em linha reta, a estrutura dá a perda da travessia a `light_transmission`.
        scene.setLightThrough(anyThrough(this.instances));
        // Capacidades por todas as instâncias (prontas ou não): ficar pronta não realoca os pools.
        const tlasNodes = Math.max(1, 2 * this.instanceCount - 1);
        const needed: RaySceneCapacity = {
            vertices: Math.max(1, vertices),
            triangles: Math.max(1, triangles),
            spheres: Math.max(1, spheres),
            nodes: nodes + tlasNodes,
            blas: Math.max(1, this.order.length),
            instances: Math.max(1, this.instanceCount),
        };
        if (scene.reserve(needed)) this.rebuildAll = true;
        const sceneId = this.world.entityIdOfResource(scene);
        const first = (schema: { readonly name: string }): number =>
            (sceneId === undefined
                ? undefined
                : this.resources.poolRangeOf(schema.name, sceneId)?.first) ?? 0;
        const info = scene.data;
        // Regiões nos dois pools (palavras): vértices, triângulos e esferas; nós, hierarquias e instâncias.
        const cap = scene.data;
        info.vertexFirst = first(RayGeometrySchema);
        info.triangleFirst = info.vertexFirst + RAY_WORDS.vertex * cap.vertices;
        info.sphereFirst = info.triangleFirst + RAY_WORDS.triangle * cap.triangles;
        info.nodeFirst = first(RayBvhSchema);
        info.blasFirst = info.nodeFirst + RAY_WORDS.node * cap.nodes;
        info.instanceFirst = info.blasFirst + RAY_WORDS.blas * cap.blas;
        info.instanceCount = this.instances.length;
        info.emitterCount = emitters.length;
        this.tlasStale = true;
        info.tlasRoot = nodes;
        this.writeRecords(scene);
    }

    /**
     * As funções `material` das entidades (a versão renomeada, uma por código) publicadas na `RayScene` para quem
     * sombreia os acertos; as que leem derivadas de tela ficam de fora (as constantes valem nos acertos).
     */
    private composeFunctions(scene: RayScene): readonly WgslModule[] {
        const list: { module: WgslModule; fn: MaterialFunction }[] = [];
        for (const fn of this.sceneFunctions()) {
            const composite = fn.composite;
            if (composite === undefined || FRAGMENT_ONLY.test(fn.code)) continue;
            if (!list.some((e) => e.module === composite.module))
                list.push({ module: composite.module, fn });
        }
        const modules = list.map((e) => e.module);
        if (
            modules.length !== this.functionModules.length
            || modules.some((m, k) => m !== this.functionModules[k])
        ) {
            this.functionModules = modules;
            scene.materialFunctions = list.map(({ fn }) => ({
                ...fn.composite!,
                returnsClosure: fn.returnsClosure,
            }));
            scene.materialRevision++;
        }
        return modules;
    }

    /** O código de alguma função `material` mudou desde o leiaute (refaz os índices). */
    private functionsChanged(): boolean {
        let k = 0;
        const seen = new Set<WgslModule>();
        for (const fn of this.sceneFunctions()) {
            const composite = fn.composite?.module;
            if (composite === undefined || FRAGMENT_ONLY.test(fn.code) || seen.has(composite))
                continue;
            seen.add(composite);
            if (this.functionModules[k++] !== composite) return true;
        }
        return k !== this.functionModules.length;
    }

    /** Slot do registro `Renderable` da entidade (o `firstInstance` do desenho). */
    private recordSlotOf(id: EntityId): number | undefined {
        return this.resources.poolSlotOf(renderableRecord.schema.name, id);
    }

    /** Registros de hierarquia (CPU conhece as faixas) e origens das instâncias, escritos quando o conjunto muda. */
    private writeRecords(scene: RayScene): void {
        const blasPool = this.resources.poolBufferSpec(RayBvhSchema.name);
        if (blasPool !== undefined && this.order.length > 0) {
            const words = new Uint32Array(this.order.length * 8);
            this.order.forEach((b, i) => {
                words.set(
                    [
                        b.nodeBase,
                        b.primBase,
                        b.count,
                        b.kind,
                        b.vertexBase,
                        NONE.value,
                        b.leafSize,
                        0,
                    ],
                    i * 8,
                );
            });
            // Na faixa da cena no pool das hierarquias, depois dos nós (pela C2: o pool é do `RayScene`).
            this.resources.writeNow(
                scene,
                'bvh',
                words,
                (scene.data.blasFirst - scene.data.nodeFirst) * RayBvhSchema.stride,
            );
        }
        this.ensureScratch();
        if (this.scratchSize !== undefined && this.instances.length > 0) {
            const words = new Uint32Array(this.instances.length * SOURCE_WORDS);
            const floats = new Float32Array(words.buffer);
            this.instances.forEach((inst, i) => {
                const base = i * SOURCE_WORDS;
                words.set(
                    [inst.blas.index, inst.renderable, inst.world, inst.blas.kind, inst.material],
                    base,
                );
                floats.set(inst.color, base + 5);
                // A âncora em i32 (spec 044): o `Uint32Array` guarda os mesmos bits do complemento de dois.
                if (inst.anchor !== undefined) words.set(inst.anchor, base + 8);
                putThrough(floats, inst, base);
            });
            this.work.work.data['ray_scene:sources'] = words;
        }
    }

    /**
     * Temporários pelo maior conjunto de primitivas, de hierarquias, de nós e de instâncias (as primitivas crescem com
     * folga de até 1/8; os outros, por dobra).
     */
    private ensureScratch(): void {
        const scene = this.scene;
        if (scene === undefined) return;
        const prims = Math.max(1, this.instanceCount, ...this.order.map((b) => b.count));
        const slotCount = this.order.length + 1;
        const nodes = scene.data.nodes;
        const instances = Math.max(1, this.instanceCount);
        const s = this.scratchSize;
        if (
            s !== undefined
            && s.prims >= prims
            && s.slots >= slotCount
            && s.nodes >= nodes
            && s.instances >= instances
        )
            return;
        const limit = this.core.capabilities().limits.maxStorageBufferBindingSize ?? 134217728;
        const grown = (current: number, needed: number): number => {
            let c = Math.max(1, current);
            while (c < needed) c *= 2;
            return c;
        };
        const next = {
            prims: steppedPrims(s?.prims ?? 1024, prims),
            slots: grown(s?.slots ?? 16, slotCount),
            nodes: grown(s?.nodes ?? 4096, nodes),
            instances: grown(s?.instances ?? 64, instances),
        };
        if (
            next.prims * RayAabbSchema.stride > limit
            || next.nodes * RAY_WORDS.node * RayBvhSchema.stride > limit
        ) {
            this.unsupported = true;
            this.events.emit('raySceneUnsupported', {
                reason: `estrutura de raios acima do limite de binding do dispositivo (${limit} bytes)`,
            });
            return;
        }
        this.releaseShared();
        // A C2 realoca os temporários no tamanho novo (o Resource de trabalho se redescreve).
        this.scratchSize = next;
        this.work.work.refresh();
        if (this.sortCapacity < next.prims) {
            this.sort?.destroy();
            this.sort = new RadixSort(this.work, {
                discriminator: 'ray_scene_sort',
                capacity: next.prims,
                withValues: true,
            });
            this.sortCapacity = next.prims;
        }
        this.rebuildAll = true;
        this.layoutDirty = true;
    }

    /** Kernels genéricos e de cópia que faltam (ou cujos buffers mudaram). */
    private ensureKernels(): void {
        const scratch = this.scratch!;
        // Ordenações por quadro: uma por hierarquia construída mais a de cima.
        this.sort!.prepare(scratch.keys, scratch.values, this.order.length + 1);
        if (this.params.reserve(this.order.length + 1)) this.releaseShared();
        // As inversas de mundo vêm do estágio de transformação (spec 037): pedidas aqui, fora da gravação.
        const inverses = this.resources.ensurePoolAllocated(Transform.worldInverseSchema.name) as
            | StorageBufferSpec
            | undefined;
        if (inverses !== this.inverses) {
            this.inverses = inverses;
            this.releaseShared();
        }
        const build = this.params.source();
        if (this.shared === undefined) {
            // Os pools que a junção das instâncias lê (a C2 os liga pelo fornecedor): existem mesmo vazios.
            for (const schema of [
                Transform.worldSchema,
                renderableRecord.schema,
                StandardMaterial.schema,
            ])
                this.resources.ensurePool(schema);
            // Os atributos por vértice que o material lê no acerto (spec 049): produzidos pela GPU, na arena dela.
            this.resources.ensurePool(VertexAttributesSchema, true);
            const kernel = (
                name: string,
                shader: WgslModule,
                entryPoint: string,
                bindings: [WgslResource, BindingSource][],
            ): string =>
                this.work.work.pipelines.kernel({
                    discriminator: `ray_scene:${name}`,
                    shader,
                    entryPoint,
                    bindings: new Map<WgslResource, BindingSource>([[B.build, build], ...bindings]),
                });
            this.shared = {
                bounds: kernel('bounds', rayBounds, 'ray_bounds_triangles_main', [
                    [B.aabbs, scratch.aabbs],
                    [B.bounds, scratch.bounds],
                ]),
                boundsSpheres: kernel('bounds_spheres', rayBounds, 'ray_bounds_spheres_main', [
                    [B.aabbs, scratch.aabbs],
                    [B.bounds, scratch.bounds],
                ]),
                morton: kernel('morton', rayMorton, 'ray_morton_fit_main', [
                    [B.aabbsRead, scratch.aabbs],
                    [B.boundsRead, scratch.bounds],
                    [B.keys, scratch.keys],
                    [B.values, scratch.values],
                ]),
                lbvh: kernel('lbvh', rayLbvh, 'ray_lbvh_main', [
                    [B.keysRead, scratch.keys],
                    [B.parents, scratch.parents],
                ]),
                leaves: kernel('leaves', rayLbvh, 'ray_lbvh_leaves_main', [
                    [B.valuesRead, scratch.values],
                    [B.parents, scratch.parents],
                ]),
                clear: kernel('counters_clear', rayRefit, 'ray_counters_clear_main', [
                    [B.counters, scratch.counters],
                ]),
                leavesTriangles: kernel(
                    'leaves_triangles',
                    rayRefitPrims,
                    'ray_leaves_triangles_main',
                    [],
                ),
                leavesSpheres: kernel(
                    'leaves_spheres',
                    rayRefitPrims,
                    'ray_leaves_spheres_main',
                    [],
                ),
                leavesAabbs: kernel('leaves_aabbs', rayRefit, 'ray_leaves_aabbs_main', [
                    [B.aabbsRead, scratch.aabbs],
                ]),
                reorderGather: kernel('reorder_gather', rayReorder, 'ray_reorder_gather_main', [
                    [B.valuesRead, scratch.values],
                    [B.tris, scratch.tris],
                ]),
                reorderStore: kernel('reorder_store', rayReorder, 'ray_reorder_store_main', [
                    [B.tris, scratch.tris],
                ]),
                climb: kernel('climb', rayRefit, 'ray_climb_main', [
                    [B.parentsRead, scratch.parents],
                    [B.counters, scratch.counters],
                    [B.boxes, scratch.boxes],
                ]),
                instances: kernel('instances', rayInstances.origin, 'ray_instances_main', [
                    [B.instanceSources, scratch.sources],
                    [B.aabbs, scratch.aabbs],
                    [B.bounds, scratch.bounds],
                ]),
            };
            // Com a câmera ativa, a hierarquia de cima no referencial dela (spec 044): o kernel só nasce com uma câmera
            // na cena (sem ela, o uniform da câmera ativa não existe e o kernel esperaria para sempre).
            this.makeInstancesCamera = () =>
                kernel('instances_camera', rayInstances.camera, 'ray_instances_main', [
                    [B.instanceSources, scratch.sources],
                    [B.aabbs, scratch.aabbs],
                    [B.bounds, scratch.bounds],
                ]);
        }
        if (
            this.hasCamera
            && this.instancesCamera === undefined
            && this.makeInstancesCamera !== undefined
        ) {
            this.instancesCamera = this.makeInstancesCamera();
        }
        for (const b of this.order) {
            if (b.kind === KIND_SPHERES) this.ensureGatherSpheres(b, build);
            else this.ensureGather(b, build);
        }
    }

    /** Cópia das esferas de um corpo (refeita quando o pool dele é realocado: a hierarquia é reconstruída). */
    private ensureGatherSpheres(b: Blas, build: BindingSource): void {
        const source = b.particles!;
        const vertices =
            source.vertices === undefined ? undefined : this.vertexSource(source.vertices);
        const pool =
            source.poolKey !== undefined
                ? this.resources.poolBufferSpec(source.poolKey)
                : undefined;
        const points =
            pool !== undefined ? { key: pool as object, source: pool as BindingSource } : vertices;
        if (points === undefined) return;
        // Os parâmetros da construção realocados (mais uma hierarquia na cena): o programa é refeito com o buffer novo,
        // sem reconstruir a hierarquia — ligado ao antigo, o quadro inteiro era recusado (buffer destruído em uso).
        const current = b.buildGeneration === this.params.generation;
        if (points.key === b.particlePool && current && b.gatherSpheres !== undefined) return;
        if (points.key !== b.particlePool) b.built = false;
        this.releaseGather(b);
        b.buildGeneration = this.params.generation;
        b.particlePool = points.key;
        b.gatherSpheres = this.work.work.pipelines.kernel({
            discriminator: `ray_scene:gather_spheres:${b.key}`,
            shader: rayGatherSpheresOf(source.look),
            entryPoint: 'ray_gather_spheres_main',
            bindings: new Map<WgslResource, BindingSource>([
                [B.build, build],
                [B.srcParticles, points.source],
            ]),
        });
    }

    /** Kernels de cópia da geometria (refeitos quando os buffers dela mudam). */
    private ensureGather(b: Blas, build: BindingSource): void {
        const src = this.sourcesOf(b.geometry!);
        if (src === undefined) return;
        const same =
            b.sources?.vertices.key === src.vertices.key
            && b.sources.indices === src.indices
            && b.sources.indirect === src.indirect;
        // Os parâmetros da construção realocados: os programas são refeitos com o buffer novo (ver `ensureGatherSpheres`).
        const current = b.buildGeneration === this.params.generation;
        if (same && current && b.gatherVertices !== undefined) return;
        if (!same) b.built = false;
        this.releaseGather(b);
        b.buildGeneration = this.params.generation;
        b.sources = src;
        const asSource = (buf: AnyBufferSpec): BindingSource =>
            buf as Exclude<AnyBufferSpec, StagingBufferSpec>;
        b.gatherVertices = this.work.work.pipelines.kernel({
            discriminator: `ray_scene:gather_vertices:${b.key}`,
            shader: rayGather,
            entryPoint: 'ray_gather_vertices_main',
            bindings: new Map<WgslResource, BindingSource>([
                [B.build, build],
                [B.srcVertices, src.vertices.source],
            ]),
        });
        const entry = b.indirect
            ? 'ray_gather_triangles_indirect_main'
            : b.u16
              ? 'ray_gather_triangles_u16_main'
              : 'ray_gather_triangles_u32_main';
        b.gatherTriangles = this.work.work.pipelines.kernel({
            discriminator: `ray_scene:gather_triangles:${b.key}`,
            shader: rayGather,
            entryPoint: entry,
            bindings: new Map<WgslResource, BindingSource>([
                [B.build, build],
                [B.srcIndices, asSource(src.indices)],
                ...(b.indirect && src.indirect !== undefined
                    ? ([[B.srcIndirect, asSource(src.indirect)]] as [WgslResource, BindingSource][])
                    : []),
            ]),
        });
    }

    /** Buffers alocados da geometria (vértices, índices e o registro indireto, quando há). */
    private sourcesOf(geometry: Geometry): SourceBuffers | undefined {
        const vertices = this.vertexSource(geometry);
        const indices = this.resources.bufferOf(geometry, 'indices');
        if (vertices === undefined || indices === undefined) return undefined;
        if (indices.subkind === 'staging') return undefined;
        const indirect = this.resources.bufferOf(geometry, 'indirect');
        return { vertices, indices, indirect };
    }

    /**
     * Os vértices de uma geometria para quem os liga: na de série (spec 043) a chave é a geometria e a fonte, a fatia atual
     * pelo anel (a hierarquia não é reconstruída a cada gravação); na da CPU, o buffer.
     */
    private vertexSource(
        geometry: Geometry,
    ): { readonly key: object; readonly source: BindingSource } | undefined {
        const buffer = this.resources.bufferOf(geometry, 'vertices');
        if (buffer === undefined || buffer.subkind === 'staging') return undefined;
        if (this.resources.channelOf(geometry, 'vertices')?.allocated !== true)
            return { key: buffer, source: buffer };
        const source = sourceOfDescriptor(this.resources, geometry, 'vertices');
        return source === undefined ? undefined : { key: geometry, source };
    }

    /**
     * Uma região por hierarquia de baixo (faixas) e a da hierarquia de cima, escritas quando o leiaute é refeito ou o
     * material dos sprites é enviado.
     */
    private writeParams(scene: RayScene): void {
        if (!this.paramsDirty) return;
        this.paramsDirty = false;
        const info = scene.data;
        this.order.forEach((b, region) => {
            if (b.kind === KIND_SPHERES) {
                const p = b.particles!;
                // O corpo: a faixa dele no pool, pelo registro da partícula. Os vértices de uma geometria: o registro do
                // vértice (a posição na primeira palavra) e o raio de mundo levado ao espaço do objeto.
                const schema = p.body?.particleSchema;
                this.params.write(region, {
                    count: b.count,
                    slot: region,
                    nodeFirst: info.nodeFirst,
                    nodeBase: b.nodeBase,
                    primFirst: info.sphereFirst,
                    primBase: b.primBase,
                    first:
                        p.poolKey === undefined
                            ? 0
                            : (this.resources.poolRangeOf(p.poolKey, p.entity)?.first ?? 0),
                    strideVec4: (schema?.stride ?? MeshVertexSchema.stride) / 16,
                    posOffsetVec4: schema === undefined ? 0 : schema.offsetOf('pos') / 16,
                    blockOffsetVec4: p.blockOffsetVec4,
                    anchor: p.anchor,
                    radius: (p.material.particleOccluder?.radius ?? 0) / p.scale,
                    colorOffsetVec4: p.colorOffsetVec4,
                    emission: p.emission,
                    tint: p.tint,
                    kind: KIND_SPHERES,
                    keyShift: 0,
                    leaves: b.leaves,
                    leafSize: 1,
                });
                return;
            }
            this.params.write(region, {
                count: b.count,
                slot: region,
                nodeFirst: info.nodeFirst,
                nodeBase: b.nodeBase,
                primFirst: info.triangleFirst,
                primBase: b.primBase,
                vertexFirst: info.vertexFirst,
                vertexBase: b.vertexBase,
                vertexCount: b.vertexCount,
                kind: KIND_TRIANGLES,
                keyShift: 0,
                leaves: b.leaves,
                leafSize: LEAF_SIZE,
            });
        });
        this.params.write(this.order.length, {
            count: this.instances.length,
            slot: this.order.length,
            nodeFirst: info.nodeFirst,
            nodeBase: info.tlasRoot,
            primFirst: info.instanceFirst,
            primBase: 0,
            // Instâncias: o início da faixa de hierarquias de baixo (o registro da hierarquia de cada instância).
            first: info.blasFirst,
            keyShift: 30 - TLAS_KEY_BITS,
            kind: KIND_INSTANCES,
            leaves: this.instances.length,
            leafSize: 1,
        });
        this.params.flush(this.order.length + 1);
    }

    private releaseGather(b: Blas): void {
        if (b.gatherVertices !== undefined) this.work.work.pipelines.release(b.gatherVertices);
        if (b.gatherTriangles !== undefined) this.work.work.pipelines.release(b.gatherTriangles);
        if (b.gatherSpheres !== undefined) this.work.work.pipelines.release(b.gatherSpheres);
        b.gatherVertices = undefined;
        b.gatherTriangles = undefined;
        b.gatherSpheres = undefined;
        b.sources = undefined;
        b.particlePool = undefined;
    }

    private releaseShared(): void {
        const s = this.shared;
        if (s === undefined) return;
        for (const k of [
            s.bounds,
            s.boundsSpheres,
            s.morton,
            s.lbvh,
            s.leaves,
            s.clear,
            s.leavesTriangles,
            s.leavesSpheres,
            s.leavesAabbs,
            s.climb,
            s.reorderGather,
            s.reorderStore,
            s.instances,
        ])
            this.work.work.pipelines.release(k);
        if (this.instancesCamera !== undefined)
            this.work.work.pipelines.release(this.instancesCamera);
        this.instancesCamera = undefined;
        this.makeInstancesCamera = undefined;
        this.shared = undefined;
    }

    /** Há câmera ativa na cena (o slot dela, no `framePrepare`). */
    private hasCamera = false;
    /** O kernel das instâncias no referencial da câmera, quando ela existe. */
    private instancesCamera: string | undefined;
    private makeInstancesCamera: (() => string) | undefined;
}
