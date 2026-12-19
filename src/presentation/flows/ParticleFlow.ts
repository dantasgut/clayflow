import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import { MPMSoftSchema } from '../../elements/physics/bodies/schemas/MPMSoftSchema';
import { FEMSchema } from '../../elements/physics/bodies/schemas/FEMSchema';
import { XPBDSoftSchema } from '../../elements/physics/bodies/schemas/XPBDSoftSchema';
import { MPMFluidSchema } from '../../elements/physics/bodies/schemas/MPMFluidSchema';
import { PBFSchema } from '../../elements/physics/bodies/schemas/PBFSchema';
import { SPHSchema } from '../../elements/physics/bodies/schemas/SPHSchema';
import type { EntityId } from '../../scene/world/EntityId';
import type {
    EngineCore,
    Frame,
    IndexBufferSpec,
    IndirectBufferSpec,
    RenderPass,
    VertexBufferSpec,
    RenderTarget,
} from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { FlowWork, type WorkContext } from '../../scene/flows/FlowWork';
import type {
    BindingKey,
    BindingSource,
    BoundFlow,
    TransitionContext,
} from '../../scene/flows/FlowBinding';
import { sameBindGroup } from '../../scene/flows/FlowBinding';
import type { BindGroupSpec, StorageBufferSpec } from '../../scene/contracts/gpu';
import { BINDING_FREQUENCIES } from '../../scene/shaders/WgslResource';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { PARAMS_LOBES } from '../../elements/material/pbr/lobes';
import { RenderFlow } from '../../scene/flows/RenderFlow';
import {
    slot,
    type ChannelSlot,
    type EntitiesSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type TargetSlot,
    type TextureSlot,
    type WorkSlot,
} from '../../scene/flows/slots';
import type { World } from '../../scene/world/World';
import { PerStepUniforms } from '../../elements/gpu/compute/PerStepUniforms';
import { Material, type ParticleDraw } from '../../elements/material/Material';
import { MaterialFunction } from '../../elements/extension/MaterialFunction';
import {
    forwardMaterial,
    forwardMaterialAdapter,
    materialPoint,
} from '../../elements/material/point/shaders';
import { bindPoints } from '../../scene/shaders/bindPoints';
import { Geometry } from '../../elements/geometry/Geometry';
import {
    particleDrawResource,
    particleListResource,
    particlePoolResource,
    particleTrailResource,
} from '../../elements/material/renderResources';
import { ParticleDrawParamsSchema } from '../../elements/material/forwardSchemas';
import { ParticleBody } from '../../elements/physics/bodies/ParticleBody';
import { Camera } from '../../elements/scene/Camera';
import { TemporalAntialiasing } from '../../elements/scene/TemporalAntialiasing';
import { NONE } from '../../scene/shaders/engineConstants';
import { particleLifeSchema } from '../../elements/particles/ParticleLife';
import { EffectParticleSchema } from '../../elements/particles/EmitterSchemas';
import { ParticleSystem } from '../../elements/particles/ParticleSystem';
import { particleAttributes } from '../../elements/particles/ParticleAttributes';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import { Time } from '../../scene/time/Time';
import { FrameTargets } from '../app/FrameTargets';
import { DRAW_CULL_HZB, DRAW_CULL_STATS } from './DrawCulling';
import { ForwardWorkSchema } from './renderSchemas';
import { ParticleCulling } from './ParticleCulling';
import { ParticleTrails } from './ParticleTrails';
import { particleWeightedComposite, particleWeightedResources } from './shaders';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { WorkPart } from '../../scene/flows/FlowWork';

/** Slots do desenho de corpos de partículas. */
export interface ParticleSlots extends SlotMap {
    /** Câmera ativa. */
    readonly camera: SingletonSlot<false>;
    /** Pool `CameraMatrices` (produzido na GPU pelo estágio de câmera). */
    readonly cameras: PoolSlot<false>;
    /** Corpos de partículas com material (os que têm desenho de partículas: `Material.particleDraw`). */
    readonly bodies: EntitiesSlot;
    /** Cor e profundidade da cena (`FrameTargets`), carregadas: o desenho vem depois do forward. */
    readonly target: TargetSlot;
    /** Vetores de movimento (`FrameTargets.motion`, spec 034; sem MSAA): os sprites escrevem o deles. */
    readonly motion: TextureSlot<true>;
    /** Antisserrilhado da cena: o passe de movimento vale com o modo temporal. */
    readonly antialiasing: SingletonSlot<true>;
    /** Relógio da cena: o tempo simulado no quadro (o quanto a partícula andou). */
    readonly time: SingletonSlot<true>;
    /** O espaço de trabalho do desenho: parâmetros do quadro e uma região por corpo (spec 039). */
    readonly work: WorkSlot<ParticleWork>;
    /** O descarte ligado (`FrameTargets.culling`, spec 034 T060d). */
    readonly targets: SingletonSlot<true>;
    /**
     * A hierarquia de profundidade e as medidas do descarte do desenho principal (as séries do `ForwardFlow`, spec 034
     * T060d): as partículas escondidas atrás do que ele desenhou neste quadro saem da lista.
     */
    readonly hzb: ChannelSlot<true>;
    readonly cullStats: ChannelSlot<true>;
}

/** Id dos parâmetros do quadro no trabalho. */

/** Resource de trabalho do `ParticleFlow` (spec 039): as regiões `ParticleDrawParams` e o descarte. */
class ParticleWork extends FlowWork {
    static readonly schema = new StructSchema('ParticleWork', {});
}

/** Os alvos da mistura ponderada (spec 047, T038): o acúmulo e a transmitância, e os resolvidos deles com MSAA. */
const ACCUM = 'particle_weighted_accum';
const REVEAL = 'particle_weighted_reveal';
const ACCUM_RESOLVED = 'particle_weighted_accum_resolved';
const REVEAL_RESOLVED = 'particle_weighted_reveal_resolved';
const ACCUM_FORMAT: GPUTextureFormat = 'rgba16float';
const REVEAL_FORMAT: GPUTextureFormat = 'r8unorm';

/**
 * Os alvos da mistura ponderada no trabalho do estágio, do tamanho do canvas e com as amostras da cena (o teste de
 * profundidade é contra a dela): só existem enquanto há corpo transparente além do orçamento da ordenação.
 */
class WeightedTargets implements WorkPart {
    /** As amostras dos alvos; 0: nenhum corpo os usa (nenhuma textura). */
    samples: 0 | 1 | 4 = 0;

    descriptors(): readonly GPUDescriptor[] {
        if (this.samples === 0) return [];
        const target = (
            id: string,
            format: GPUTextureFormat,
            sampleCount: 1 | 4,
        ): GPUDescriptor => ({
            id,
            role: 'texture',
            textureShape: { format, sizeFromCanvas: true, sampleCount },
        });
        return [
            target(ACCUM, ACCUM_FORMAT, this.samples),
            target(REVEAL, REVEAL_FORMAT, this.samples),
            ...(this.samples === 4
                ? [
                      target(ACCUM_RESOLVED, ACCUM_FORMAT, 1),
                      target(REVEAL_RESOLVED, REVEAL_FORMAT, 1),
                  ]
                : []),
        ];
    }
}

const baseSlots = {
    camera: slot.singleton(Camera.schema),
    cameras: slot.pool(Camera.matricesSchema.name),
    bodies: slot.entities({ all: [ParticleBody, Material] }),
    target: slot.target({
        color: { schema: FrameTargets.schema, descId: 'color' },
        depth: { schema: FrameTargets.schema, descId: 'depth' },
        samples: { schema: FrameTargets.schema, descId: 'samples' },
        after: ['ForwardFlow'],
    }),
    motion: slot.texture(FrameTargets.schema, 'motion', {
        optional: true,
        access: 'readWrite',
        after: ['ForwardFlow'],
    }),
    antialiasing: slot.singleton(TemporalAntialiasing.schema, { optional: true }),
    time: slot.singleton(Time.schema, { optional: true }),
    targets: slot.singleton(FrameTargets.schema, { optional: true }),
    // O descarte das partículas só lê a pirâmide (o recurso do desenho a liga para escrita).
    hzb: slot.channel(ForwardWorkSchema, DRAW_CULL_HZB, { optional: true, access: 'read' }),
    cullStats: slot.channel(ForwardWorkSchema, DRAW_CULL_STATS, { optional: true }),
};

type Ctx = TransitionContext<ParticleSlots>;

/** O buffer de vértices de uma malha (`MeshVertexSchema`: posição, normal, uv em 32 bytes). */
const MESH_VERTEX_LAYOUT = [
    {
        arrayStride: 32,
        stepMode: 'vertex' as const,
        attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' as const },
            { shaderLocation: 1, offset: 12, format: 'float32x3' as const },
            { shaderLocation: 2, offset: 24, format: 'float32x2' as const },
        ],
    },
];

/** A mistura pela opacidade (spec 047, T038): a cor da partícula sobre o que está atrás; a cobertura acumula. */
const ALPHA_BLEND: GPUBlendState = {
    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

/** A mistura ponderada (spec 047, T038): o acúmulo soma; a transmitância multiplica por 1 − opacidade. */
const SUM_BLEND: GPUBlendState = {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};
const REVEAL_BLEND: GPUBlendState = {
    color: { srcFactor: 'zero', dstFactor: 'one-minus-src', operation: 'add' },
    alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
};

/** Corpo desenhado: a região de parâmetros dele e os pipelines do pool do schema (cor e movimento). */
interface DrawnBody {
    readonly entity: EntityId;
    readonly body: ParticleBody;
    readonly poolKey: string;
    readonly pipeline: string;
    /** Pipeline do passe de movimento (spec 034; sem MSAA), ou `undefined`. */
    readonly motion: string | undefined;
    /** Pipeline da mistura ponderada (spec 047, T038: o transparente além do orçamento da ordenação), ou `undefined`. */
    readonly weighted: string | undefined;
    /**
     * Os pipelines da outra fatia do histórico do rastro (spec 047, T041: a série tem duas fatias que se alternam a
     * cada quadro; `pipeline` e `motion` leem a primeira, estes a segunda), ou `undefined` sem rastro.
     */
    readonly other: { readonly pipeline: string; readonly motion: string | undefined } | undefined;
    /** O módulo do desenho do layout dos atributos do corpo (a cor e o raio de cada partícula; spec 047, T035). */
    readonly look: WgslModule;
    /** O desenho do material do corpo (o sprite, o cartão; spec 047, T037). */
    readonly draw: ParticleDraw;
    /** A função `material` da entidade que entrou no shader (o grafo do cartão), se o desenho a aceita. */
    readonly fn: MaterialFunction | undefined;
    /** O código da função quando os pipelines foram pedidos (outro código, outros pipelines). */
    readonly fnModule: WgslModule | undefined;
}

/**
 * ParticleFlow — desenha os corpos de partículas (`FluidBody`, `SoftBody`) com `PointSpriteMaterial` como sprites (spec
 * 008, research R4): **um desenho por corpo** (`draw.vertices(6, N)`), com o vertex shader lendo a posição de cada
 * partícula direto do pool do corpo pelo índice da instância — sem cópia para vertex buffer nem leitura de volta.
 *
 *   - grupo 0: o pool `CameraMatrices` e os parâmetros do quadro (slot da câmera); a luz vem do ponto de cena
 *     `scene_lighting` (spec 011);
 *   - grupo 1: o pool do corpo (`array<vec4f>`, ligado por pipeline — um pipeline por pool de partícula) e o pool
 *     `PointSpriteMaterial`;
 *   - grupo 2: a região `ParticleDrawParams` do corpo (início da faixa, stride e deslocamento do campo `pos` em
 *     `vec4f`, slot do material), por offset dinâmico.
 *
 * O material diz como o corpo é desenhado (`Material.particleDraw`, spec 047, T037): a esfera impostora do
 * `PointSpriteMaterial` ou o cartão do `ParticleBillboardMaterial` — o shader, o pool do material e o tamanho para o
 * recorte são dele, e o estágio não conhece os tipos. No cartão, a `MaterialFunction` da entidade entra no shader pelo
 * adaptador do forward (o fechamento do grafo em cada pixel), com o slot dos parâmetros dela na região do corpo.
 * O material de malha (`ParticleDraw.geometry`, T040) desenha uma cópia da malha dele por partícula: o mesmo desenho
 * indireto, indexado, com os buffers de vértice e de índice da geometria e uma instância por partícula da lista.
 * O material de rastro (`ParticleDraw.trail`, T041) desenha uma fita por partícula pelo histórico de posições dela, que
 * `ParticleTrails` guarda numa série de duas fatias e atualiza a cada quadro; cada fatia tem o seu par de pipelines.
 * O material transparente (`ParticleDraw.transparent`, T038) é desenhado depois dos opacos, misturado pela opacidade,
 * sem escrever profundidade nem movimento, com a lista do corpo ordenada de trás para a frente pelo descarte. A
 * ordenação tem orçamento por quadro (`FrameTargets.particleSortBudget`): os corpos transparentes que não cabem nele
 * são misturados pela média ponderada independente de ordem, em dois alvos do trabalho, e compostos sobre a cena.
 *
 * Desenha depois do forward, na cor e na profundidade da cena (`loadOp: 'load'`), com teste e escrita de profundidade:
 * partículas e geometrias se ocultam. Os parâmetros são escritos quando um corpo entra ou sai; os pools são religados
 * quando crescem (detectado em `framePrepare`). Corpos de fluido sem material de desenho (a aparência pela função
 * `material`, spec 034) são da superfície do campo dos fluidos e não entram aqui; com um material sem desenho de
 * partículas ficam fora, com aviso único.
 *
 * A cor e o raio são de cada partícula (spec 047, T035): o módulo do desenho do layout dos atributos do corpo
 * (`ParticleAttributeLayout.look`) entra no sprite e no predicado do descarte — um sistema com `color` ou `size` nos
 * atributos desenha e recorta com eles; a cor do registro da partícula (a que a fonte deu) vale sem o atributo.
 */
export class ParticleFlow extends RenderFlow<ParticleSlots, 'idle'> {
    readonly type = 'ParticleFlow';
    /** O registro de uma função `material` enviado: valores (nada a fazer) ou código novo (outros pipelines). */
    override readonly listens = [materialPoint];
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        // As partículas dos corpos, como os solvers e o campo de fluido as deixam.,
        use.pool(SPHSchema.name),
        use.pool(PBFSchema.name),
        use.pool(MPMFluidSchema.name),
        use.pool(XPBDSoftSchema.name),
        use.pool(FEMSchema.name),
        use.pool(MPMSoftSchema.name),
        use.pool(EffectParticleSchema.name),
        // Os vértices e os índices da malha do material de malha (spec 047, T040).
        use.resource(Geometry, 'vertices'),
        use.resource(Geometry, 'indices'),
    ];
    readonly slots: ParticleSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly core: EngineCore;
    private readonly world: World;
    private readonly resources: ResourceDirectory;
    private readonly work: WorkContext;
    private readonly draws: PerStepUniforms;
    private readonly bodies = new Map<EntityId, DrawnBody>();
    /** O pool e a lista ligados aos pipelines de cada corpo (religados quando o pool cresce ou a lista é realocada). */
    private readonly boundSources = new Map<EntityId, string>();
    /** O descarte das partículas pela GPU (spec 034, T060d): a lista e os argumentos do desenho de cada corpo. */
    private readonly culling: ParticleCulling;
    private readonly ids = new WeakMap<object, number>();
    private nextId = 1;
    /** Os pipelines do corpo que esperam o pool e a lista ligados. */
    private readonly pending = new Map<EntityId, PipelineDescriptor[]>();
    private readonly warned = new Set<EntityId>();
    private drawsDirty = false;
    /**
     * O descarte espera ser sincronizado: só um evento o marca (os corpos e os slots, um pool ou um recurso realocado) —
     * e o descarte ligado ou desligado nos alvos, visto por comparação. Uma sincronização que mudou alguma coisa roda de
     * novo no quadro seguinte.
     */
    private cullDirty = true;
    private seenCulling: number | undefined;
    private seenBudget: number | undefined;
    /** Os corpos transparentes além do orçamento da ordenação deste quadro: misturados pela média ponderada. */
    private readonly beyond = new Set<EntityId>();
    /** Os alvos da mistura ponderada, o pipeline da composição e as vistas ligadas a ele. */
    private readonly weightedTargets = new WeightedTargets();
    private composite: string | undefined;
    /** O histórico de posições dos corpos de material de rastro (spec 047, T041). */
    private readonly trails: ParticleTrails;
    /** A fatia do histórico gravada neste quadro em cada corpo de rastro (qual dos dois pipelines desenha). */
    private readonly trailSlice = new Map<EntityId, 0 | 1>();
    /** Os buffers de vértice e de índice da malha de cada corpo de material de malha (spec 047, T040). */
    private readonly meshes = new Map<
        EntityId,
        { vertices: VertexBufferSpec; indices: IndexBufferSpec }
    >();
    private compositeViews: readonly (object | undefined)[] = [];
    private readonly offs: readonly (() => void)[];
    /** Ordem de desenho (a região de cada corpo é o índice dele aqui). */
    private order: DrawnBody[] = [];

    constructor(ctx: FlowContext) {
        super();
        this.core = ctx.core;
        this.world = ctx.world;
        this.resources = ctx.resources;
        const work = new ParticleWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = { ...baseSlots, work: slot.work(() => work) };
        this.draws = new PerStepUniforms(this.work, {
            id: 'particle_draw_params',
            schema: ParticleDrawParamsSchema,
        });
        this.draws.reserve(1);
        this.culling = new ParticleCulling(this.work);
        this.trails = new ParticleTrails(this.work);
        work.use(this.weightedTargets);
        const mark = (): void => {
            this.cullDirty = true;
        };
        // Um buffer do descarte ou um pool realocado pela C2 (depois da preparação que o pediu).
        this.offs = [
            ctx.events.on('entitiesRecomposed', mark),
            ctx.events.on('resourceAllocated', mark),
            ctx.events.on('poolCreated', mark),
        ];
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        // O trabalho já está na cena: as fontes privadas ligam ao que a C2 alocou.
                        c.bind(
                            new Map<BindingKey, BindingSource>([
                                [particleDrawResource, this.draws.source()],
                            ]),
                        );
                        this.cullDirty = true;
                        this.track(
                            c,
                            c.bound.slots.bodies.entries.map((e) => e.entityId),
                            [],
                        );
                    },
                },
                slotChanged: {
                    to: 'idle',
                    run: () => {
                        this.cullDirty = true;
                    },
                },
                poolReallocated: {
                    to: 'idle',
                    run: () => {
                        this.cullDirty = true;
                        this.drawsDirty = true;
                    },
                },
                entitiesChanged: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type === 'entitiesChanged' && e.slot === 'bodies')
                            this.track(c, e.added, e.removed);
                    },
                },
                slotLost: 'ignore',
                resourceReady: 'ignore',
                // O registro de uma função `material` foi enviado: com código novo, os pipelines do corpo são outros.
                poolWritten: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.syncFunctions(c);
                    },
                },
                pipelineRejected: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                // As texturas do tamanho do canvas foram recriadas: as vistas da composição são ligadas de novo.
                canvasReconfigured: {
                    to: 'idle',
                    run: () => {
                        this.cullDirty = true;
                    },
                },
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.writeDraws(c);
                        // Nada por quadro: o descarte só com um evento, ou ligado ou desligado nos alvos.
                        const targets = c.bound.slots.targets?.resource as FrameTargets | undefined;
                        if (targets?.data.culling !== this.seenCulling) this.cullDirty = true;
                        if (targets?.data.particleSortBudget !== this.seenBudget)
                            this.cullDirty = true;
                        this.syncCulling(c);
                    },
                },
            },
        };
    }

    /**
     * Grava as listas do descarte (compute) e um desenho indireto por corpo, sobre a cor e a profundidade da cena. A
     * hierarquia de profundidade vale se é deste quadro (`fresh`: o desenho principal gravou as duas séries agora).
     */
    dispatch(frame: Frame, bound: BoundFlow<ParticleSlots>): void {
        if (this.order.length === 0) return;
        const hzb = bound.slots.hzb?.fresh === true && bound.slots.cullStats?.fresh === true;
        const args = new Map<EntityId, IndirectBufferSpec>();
        this.trailSlice.clear();
        for (const drawn of this.order) {
            // O rastro (spec 047, T041): a fatia deste quadro do histórico; sem ela, o corpo não desenha.
            if (drawn.other !== undefined) {
                const slice = this.trails.record(frame, drawn.entity, drawn.body.count);
                if (slice === undefined) continue;
                this.trailSlice.set(drawn.entity, slice);
            }
            const a = this.culling.record(frame, drawn.entity, drawn.body.count, hzb);
            if (a !== undefined) args.set(drawn.entity, a);
        }
        if (args.size === 0) return;
        const target = bound.slots.target;
        // Com MSAA, carrega as amostras do forward e resolve de novo na cor da cena.
        const color = this.colorAttachment(frame, target, { loadOp: 'load' });
        if (color === undefined || target.depth === undefined) return;
        const renderTarget: RenderTarget = {
            colorAttachments: [color],
            depthStencilAttachment: {
                view: target.depth,
                depthLoadOp: 'load',
                depthStoreOp: 'store',
            },
        };
        frame.render(renderTarget, 'ParticleFlow', (pass) => {
            this.recordBodies(pass, bound, args, (drawn) =>
                this.beyond.has(drawn.entity)
                    ? undefined
                    : this.trailSlice.get(drawn.entity) === 1
                      ? drawn.other?.pipeline
                      : drawn.pipeline,
            );
        });
        this.dispatchWeighted(frame, bound, args);
        // Passe de movimento (spec 034): com o temporal, os mesmos quadrados com a profundidade de agora (teste igual)
        // escrevem o deslocamento de cada sprite sobre o do forward.
        const motion = bound.slots.motion;
        const aa = bound.slots.antialiasing?.resource as TemporalAntialiasing | undefined;
        if (motion === undefined || aa?.mode !== 'temporal') return;
        frame.render(
            {
                colorAttachments: [{ view: motion.view, loadOp: 'load', storeOp: 'store' }],
                depthStencilAttachment: {
                    view: target.depth,
                    depthLoadOp: 'load',
                    depthStoreOp: 'store',
                },
            },
            'ParticleFlow.motion',
            (pass) => {
                this.recordBodies(pass, bound, args, (drawn) =>
                    this.trailSlice.get(drawn.entity) === 1 ? drawn.other?.motion : drawn.motion,
                );
            },
        );
    }

    /**
     * A mistura ponderada dos corpos transparentes além do orçamento da ordenação (spec 047, T038): eles são desenhados
     * nos alvos de acúmulo e de transmitância, contra a profundidade da cena, e a composição mistura o resultado sobre a
     * cor dela.
     */
    private dispatchWeighted(
        frame: Frame,
        bound: BoundFlow<ParticleSlots>,
        args: ReadonlyMap<EntityId, IndirectBufferSpec>,
    ): void {
        if (this.beyond.size === 0 || this.composite === undefined) return;
        const composite = bound.pipelines.get(this.composite);
        if (composite?.role !== 'render' || !composite.ready) return;
        const target = bound.slots.target;
        const accum = this.resources.textureViewOf(this.work.work, ACCUM);
        const reveal = this.resources.textureViewOf(this.work.work, REVEAL);
        if (accum === undefined || reveal === undefined || target.depth === undefined) return;
        const resolved = this.weightedTargets.samples === 4;
        const accumResolved = resolved
            ? this.resources.textureViewOf(this.work.work, ACCUM_RESOLVED)
            : undefined;
        const revealResolved = resolved
            ? this.resources.textureViewOf(this.work.work, REVEAL_RESOLVED)
            : undefined;
        if (resolved && (accumResolved === undefined || revealResolved === undefined)) return;
        frame.render(
            {
                colorAttachments: [
                    {
                        view: accum,
                        ...(accumResolved === undefined ? {} : { resolveTarget: accumResolved }),
                        loadOp: 'clear',
                        clearValue: [0, 0, 0, 0],
                        storeOp: 'store',
                    },
                    {
                        view: reveal,
                        ...(revealResolved === undefined ? {} : { resolveTarget: revealResolved }),
                        loadOp: 'clear',
                        clearValue: [1, 1, 1, 1],
                        storeOp: 'store',
                    },
                ],
                depthStencilAttachment: {
                    view: target.depth,
                    depthLoadOp: 'load',
                    depthStoreOp: 'store',
                },
            },
            'ParticleFlow.weighted',
            (pass) => {
                this.recordBodies(pass, bound, args, (drawn) =>
                    this.beyond.has(drawn.entity) ? drawn.weighted : undefined,
                );
            },
        );
        const color = this.colorAttachment(frame, target, { loadOp: 'load' });
        if (color === undefined) return;
        frame.render({ colorAttachments: [color] }, 'ParticleFlow.weightedComposite', (pass) => {
            pass.bind.setPipeline(composite.spec);
            composite.bindTo(pass.bind);
            pass.draw.vertices(3);
        });
    }

    /**
     * Um desenho indireto por corpo (os argumentos da lista dele) com o pipeline escolhido (os grupos compartilhados uma
     * vez; a região por offset).
     */
    private recordBodies(
        pass: RenderPass,
        bound: BoundFlow<ParticleSlots>,
        args: ReadonlyMap<EntityId, IndirectBufferSpec>,
        pipelineOf: (drawn: DrawnBody) => string | undefined,
    ): void {
        let current: string | undefined;
        const boundGroups: (BindGroupSpec | undefined)[] = [];
        this.order.forEach((drawn, region) => {
            const indirect = args.get(drawn.entity);
            if (indirect === undefined) return;
            const id = pipelineOf(drawn);
            const prepared = id === undefined ? undefined : bound.pipelines.get(id);
            if (prepared?.role !== 'render' || !prepared.ready) return;
            if (id !== current) {
                pass.bind.setPipeline(prepared.spec);
                for (const frequency of BINDING_FREQUENCIES) {
                    if (frequency === 'draw') continue;
                    for (const g of prepared.groupsOf(frequency)) {
                        if (sameBindGroup(boundGroups[g.index], g.spec)) continue;
                        pass.bind.setBindGroup(g.index, g.spec);
                        boundGroups[g.index] = g.spec;
                    }
                }
                current = id;
            }
            // Região do corpo (offset dinâmico) a cada desenho.
            for (const g of prepared.groupsOf('draw')) {
                pass.bind.setBindGroup(g.index, g.spec, [this.draws.offset(region)]);
                boundGroups[g.index] = undefined;
            }
            // A malha por partícula (spec 047, T040): o desenho indexado dela, uma instância por partícula da lista.
            const mesh = this.meshes.get(drawn.entity);
            if (mesh === undefined) pass.draw.indirect(indirect, ParticleCulling.drawOffset);
            else {
                pass.geometry.vertex(0, mesh.vertices);
                pass.geometry.index(mesh.indices);
                pass.draw.indexedIndirect(indirect, ParticleCulling.drawOffset);
            }
        });
    }

    /** Os parâmetros são do `ParticleWork` (a C2 os libera com ele). */
    override dispose(): void {
        for (const off of this.offs) off();
    }

    /** Corpos que entraram (pipeline do pool preparado) e saíram do conjunto. */
    private track(ctx: Ctx, added: readonly EntityId[], removed: readonly EntityId[]): void {
        for (const id of removed) {
            const drawn = this.bodies.get(id);
            if (drawn !== undefined && !this.pending.has(id)) {
                ctx.release(drawn.pipeline);
                if (drawn.motion !== undefined) ctx.release(drawn.motion);
                if (drawn.weighted !== undefined) ctx.release(drawn.weighted);
                if (drawn.other !== undefined) {
                    ctx.release(drawn.other.pipeline);
                    if (drawn.other.motion !== undefined) ctx.release(drawn.other.motion);
                }
            }
            this.beyond.delete(id);
            this.meshes.delete(id);
            this.bodies.delete(id);
            this.boundSources.delete(id);
            this.pending.delete(id);
            this.warned.delete(id);
        }
        const entries = ctx.bound.slots.bodies;
        for (const id of added) {
            const entry = entries.entry(id);
            if (entry === undefined) continue;
            const body = entry.get(ParticleBody);
            // Entidade com geometria (ex.: superfície de um corpo mole): desenhada pelo forward como malha.
            if (entry.resources.some((r) => r instanceof Geometry)) continue;
            const material = entry.get(Material);
            // Material que desenha corpos numa família de outro estágio (ex.: a superfície de água): desenhado por ele.
            if (material.drawsParticles && material.family !== 'points') continue;
            const draw = material.particleDraw;
            if (!material.drawsParticles || draw === undefined) {
                if (!this.warned.has(id)) {
                    this.warned.add(id);
                    console.warn(
                        `[ParticleFlow] Corpo de partículas da entidade ${id} com material `
                            + `'${material.constructor.name}': o material não desenha partículas.`,
                    );
                }
                continue;
            }
            const poolKey = this.resources.poolKeyForResource(body);
            if (poolKey === undefined) continue;
            // Os atributos do autor são do sistema de partículas; os outros corpos desenham com os valores do material.
            const look = (body instanceof ParticleSystem ? body.attributes : particleAttributes())
                .look;
            const fn = draw.materialFunction
                ? entry.resources.find((r): r is MaterialFunction => r instanceof MaterialFunction)
                : undefined;
            const pipelines = this.preparePipelines(ctx, poolKey, id, look, draw, fn);
            this.bodies.set(id, {
                entity: id,
                body,
                poolKey,
                look,
                draw,
                fn,
                fnModule: fn?.module,
                ...pipelines,
            });
        }
        // A ordem do desenho (num evento, não por quadro): os opacos primeiro; os transparentes depois, sobre a
        // profundidade deles, na ordem de entrada.
        const all = [...this.bodies.values()];
        this.order = [
            ...all.filter((drawn) => !drawn.draw.transparent),
            ...all.filter((drawn) => drawn.draw.transparent),
        ];
        this.drawsDirty = true;
        this.cullDirty = true;
    }

    /**
     * O código de uma função `material` mudou (o grafo foi editado): os pipelines do corpo são pedidos de novo com o
     * código novo, e os antigos liberados.
     */
    private syncFunctions(ctx: Ctx): void {
        const changed = [...this.bodies.values()]
            .filter((drawn) => drawn.fn !== undefined && drawn.fn.module !== drawn.fnModule)
            .map((drawn) => drawn.entity);
        if (changed.length > 0) this.track(ctx, changed, changed);
    }

    /**
     * Pipelines do corpo (um por corpo: o pool e a lista do descarte são bindings privados dele): a cor e, sem MSAA, o
     * movimento (o mesmo vértice, `fs_motion`, teste de profundidade igual sem escrita; spec 034). Preparados em
     * `syncCulling`, depois de ligados o pool e a lista (alocada pelo descarte).
     */
    private preparePipelines(
        ctx: Ctx,
        poolKey: string,
        entity: EntityId,
        look: WgslModule,
        draw: ParticleDraw,
        fn: MaterialFunction | undefined,
    ): {
        pipeline: string;
        motion: string | undefined;
        weighted: string | undefined;
        other: { pipeline: string; motion: string | undefined } | undefined;
    } {
        const id = `${draw.name}:${poolKey}:${entity}${fn === undefined ? '' : `|material:${fn.module.name}`}`;
        const base = draw.shader(look);
        const samples = ctx.bound.slots.target.sampleCount;
        // O transparente não escreve movimento (o que está atrás dele continua valendo na resolução temporal).
        const motionId = samples === 1 && !draw.transparent ? `${id}:motion` : undefined;
        const format = ctx.bound.slots.target.format ?? this.core.canvasFormat;
        const descriptor: PipelineDescriptor = {
            id,
            role: 'render',
            // Com a função `material` da entidade, o adaptador do forward toma o lugar do fechamento pronto, e o
            // compilador confere o código de fora antes (rejeitado, o corpo não é desenhado e a cena anuncia).
            shader:
                fn === undefined
                    ? base
                    : bindPoints(
                          base,
                          new Map([[forwardMaterial, forwardMaterialAdapter(fn.module)]]),
                      ),
            ...(fn === undefined ? {} : { verify: true, extensions: [fn] }),
            entryPoints: ['vs_main', 'fs_main'],
            // Lobos do fechamento (spec 011): os da função, ou difuso, especular e emissão.
            constants: {
                CLOSURE_LOBES: fn?.lobeMask ?? PARAMS_LOBES,
                ...(draw.trail === undefined ? {} : { TRAIL_POINTS: draw.trail.points }),
            },
            topology: 'triangle-list',
            // A malha por partícula lê o buffer de vértices dela (posição, normal, uv) e esconde as faces de trás.
            cullMode: draw.geometry === undefined ? 'none' : 'back',
            ...(draw.geometry === undefined ? {} : { vertexBuffers: MESH_VERTEX_LAYOUT }),
            // O transparente mistura pela opacidade sobre o que já foi desenhado e não escreve profundidade.
            colorTargets: [draw.transparent ? { format, blend: ALPHA_BLEND } : { format }],
            depth: {
                format: 'depth32float',
                depthWriteEnabled: !draw.transparent,
                depthCompare: 'greater',
            },
            multisample: { count: samples },
        };
        const descriptors = [descriptor];
        if (motionId !== undefined)
            descriptors.push({
                ...descriptor,
                id: motionId,
                entryPoints: ['vs_main', 'fs_motion'],
                colorTargets: [{ format: 'rgba16float' }],
                depth: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' },
            });
        // O transparente além do orçamento da ordenação: a mistura ponderada, nos dois alvos dela.
        const weightedId = draw.transparent ? `${id}:weighted` : undefined;
        if (weightedId !== undefined)
            descriptors.push({
                ...descriptor,
                id: weightedId,
                entryPoints: ['vs_main', 'fs_weighted'],
                colorTargets: [
                    { format: ACCUM_FORMAT, blend: SUM_BLEND },
                    { format: REVEAL_FORMAT, blend: REVEAL_BLEND },
                ],
            });
        // O rastro: os mesmos pipelines ligados à outra fatia do histórico.
        const other =
            draw.trail === undefined
                ? undefined
                : {
                      pipeline: `${id}:b`,
                      motion: motionId === undefined ? undefined : `${motionId}:b`,
                  };
        if (other !== undefined)
            for (const d of [...descriptors]) {
                const twin =
                    d.id === id ? other.pipeline : d.id === motionId ? other.motion : undefined;
                if (twin !== undefined) descriptors.push({ ...d, id: twin });
            }
        this.pending.set(entity, descriptors);
        return { pipeline: id, motion: motionId, weighted: weightedId, other };
    }

    /**
     * O descarte do quadro: as palavras de cada corpo (faixa, layout, material, câmera, descarte ligado), as listas e os
     * argumentos (`ParticleCulling.sync`); o pool e a lista religados aos pipelines do corpo quando mudam.
     */
    private syncCulling(ctx: Ctx): void {
        if (!this.cullDirty) return;
        this.cullDirty = false;
        const targets = ctx.bound.slots.targets?.resource as FrameTargets | undefined;
        this.seenCulling = targets?.data.culling;
        const enabled = targets?.data.culling !== 0;
        this.syncWeighted(ctx, targets);
        const inputs = [];
        for (const drawn of this.order) {
            const pool = this.resources.poolBufferSpec(drawn.poolKey);
            if (pool === undefined) continue;
            const schema = drawn.body.particleSchema;
            const range = this.resources.poolRangeOf(drawn.poolKey, drawn.entity);
            const geometry = drawn.draw.geometry;
            if (geometry !== undefined) {
                // Os buffers da malha (a C2 os aloca quando a geometria entra na cena): sem eles, o corpo espera.
                const vertices = this.resources.bufferOf(geometry, 'vertices');
                const indices = this.resources.bufferOf(geometry, 'indices');
                if (vertices?.subkind !== 'vertex' || indices?.subkind !== 'index') {
                    this.meshes.delete(drawn.entity);
                    continue;
                }
                this.meshes.set(drawn.entity, { vertices, indices });
            }
            inputs.push({
                entity: drawn.entity,
                count: drawn.body.count,
                pool,
                first: range?.first ?? 0,
                strideVec4: schema.stride / 16,
                posOffsetVec4: schema.offsetOf('pos') / 16,
                blockOffsetVec4: schema.fields.has('block')
                    ? schema.offsetOf('block') / 16
                    : NONE.value,
                materialSlot: this.resources.poolSlotOf(drawn.draw.schema.name, drawn.entity) ?? 0,
                // A vida (spec 047, T012): o pool paralelo do schema, se o corpo a tem.
                ...this.lifeOf(schema, drawn.entity, pool),
                enabled,
                look: drawn.look,
                bounds: drawn.draw.bounds,
                sorted: drawn.draw.transparent && !this.beyond.has(drawn.entity),
                // A malha: os índices dela; o rastro: dois triângulos por trecho; senão, o quadrado.
                perInstance:
                    geometry?.indexCount
                    ?? (drawn.draw.trail === undefined ? 6 : (drawn.draw.trail.points - 1) * 6),
            });
        }
        // O que mudou ou ainda falta (uma lista realocada pela C2 depois desta chamada) é conferido no quadro seguinte.
        if (this.culling.sync(inputs) || inputs.length !== this.order.length) this.cullDirty = true;
        // O histórico de posições dos corpos de rastro (spec 047, T041), com as mesmas palavras do corpo.
        const trailed = [];
        for (const input of inputs) {
            const trail = this.bodies.get(input.entity)?.draw.trail;
            if (trail !== undefined)
                trailed.push({ ...input, points: trail.points, interval: trail.interval() });
        }
        if (this.trails.sync(trailed)) this.cullDirty = true;
        for (const input of inputs) {
            const drawn = this.bodies.get(input.entity)!;
            const list = this.culling.list(input.entity);
            if (list === undefined) {
                this.cullDirty = true;
                continue;
            }
            // As duas fatias do histórico do rastro: cada par de pipelines lê uma.
            const slices = drawn.other === undefined ? undefined : this.trails.slices(input.entity);
            if (drawn.other !== undefined && slices === undefined) {
                this.cullDirty = true;
                continue;
            }
            const key = [input.pool, list, ...(slices ?? [])].map((o) => this.idOf(o)).join(':');
            if (this.boundSources.get(input.entity) === key) continue;
            const sources = new Map<BindingKey, BindingSource>();
            for (const id of [
                drawn.pipeline,
                drawn.motion,
                drawn.weighted,
                drawn.other?.pipeline,
                drawn.other?.motion,
            ]) {
                if (id === undefined) continue;
                sources.set({ pipeline: id, resource: particlePoolResource }, input.pool);
                sources.set({ pipeline: id, resource: particleListResource }, list);
            }
            if (slices !== undefined && drawn.other !== undefined) {
                for (const id of [drawn.pipeline, drawn.motion])
                    if (id !== undefined)
                        sources.set({ pipeline: id, resource: particleTrailResource }, slices[0]);
                for (const id of [drawn.other.pipeline, drawn.other.motion])
                    if (id !== undefined)
                        sources.set({ pipeline: id, resource: particleTrailResource }, slices[1]);
            }
            ctx.bind(sources);
            this.boundSources.set(input.entity, key);
            const pending = this.pending.get(input.entity);
            if (pending !== undefined) {
                for (const d of pending) ctx.prepare(d);
                this.pending.delete(input.entity);
            }
        }
    }

    /**
     * O orçamento da ordenação (spec 047, T038): os corpos transparentes entram nela na ordem do desenho enquanto as
     * partículas deles cabem no orçamento do quadro (`FrameTargets.particleSortBudget`, pela capacidade do corpo: a
     * conta é da CPU, sem leitura de volta); os que passam vão à mistura ponderada, com os alvos dela no trabalho (com
     * as amostras da cena) e o pipeline da composição ligado a eles.
     */
    private syncWeighted(ctx: Ctx, targets: FrameTargets | undefined): void {
        this.seenBudget = targets?.data.particleSortBudget;
        let left = this.seenBudget ?? Infinity;
        this.beyond.clear();
        for (const drawn of this.order) {
            if (!drawn.draw.transparent) continue;
            if (drawn.body.count <= left) left -= drawn.body.count;
            else this.beyond.add(drawn.entity);
        }
        const target = ctx.bound.slots.target;
        const samples = this.beyond.size === 0 ? 0 : target.sampleCount;
        if (samples !== this.weightedTargets.samples) {
            this.weightedTargets.samples = samples as 0 | 1 | 4;
            this.work.work.refresh();
            this.compositeViews = [];
        }
        const format = target.format ?? this.core.canvasFormat;
        const id = samples === 0 ? undefined : `particle_weighted_composite:${format}:${samples}`;
        if (id !== this.composite) {
            if (this.composite !== undefined) ctx.release(this.composite);
            this.composite = id;
            this.compositeViews = [];
        }
        if (id === undefined) return;
        // A composição lê os alvos de uma amostra (os resolvidos, com MSAA).
        const views = [
            this.resources.textureViewOf(this.work.work, samples === 4 ? ACCUM_RESOLVED : ACCUM),
            this.resources.textureViewOf(this.work.work, samples === 4 ? REVEAL_RESOLVED : REVEAL),
        ];
        const [accum, reveal] = views;
        if (accum === undefined || reveal === undefined) {
            // A C2 aloca as texturas depois do pedido: de novo no quadro seguinte.
            this.cullDirty = true;
            return;
        }
        if (views.every((v, k) => v === this.compositeViews[k])) return;
        this.compositeViews = views;
        ctx.bind(
            new Map<BindingKey, BindingSource>([
                [particleWeightedResources.accum, accum],
                [particleWeightedResources.reveal, reveal],
            ]),
        );
        ctx.prepare({
            id,
            role: 'render',
            shader: particleWeightedComposite,
            entryPoints: ['vs_fullscreen', 'particle_weighted_fs'],
            topology: 'triangle-list',
            cullMode: 'none',
            colorTargets: [{ format, blend: ALPHA_BLEND }],
            multisample: { count: samples as 1 | 4 },
        });
    }

    /** O pool da vida do corpo e o primeiro slot dele lá (spec 047, T012); sem ela, o pool do corpo e `NONE`. */
    private lifeOf(
        schema: StructSchema,
        entity: EntityId,
        pool: StorageBufferSpec,
    ): { life: StorageBufferSpec; lifeFirst: number } {
        const key = particleLifeSchema(schema).name;
        const life = this.resources.poolBufferSpec(key);
        const range = this.resources.poolRangeOf(key, entity);
        if (life === undefined || range === undefined) return { life: pool, lifeFirst: NONE.value };
        return { life, lifeFirst: range.first };
    }

    private idOf(o: object): number {
        let id = this.ids.get(o);
        if (id === undefined) {
            id = this.nextId++;
            this.ids.set(o, id);
        }
        return id;
    }

    /** Uma região por corpo: início da faixa, layout do registro e slot do material — escritas quando mudam. */
    private writeDraws(ctx: Ctx): void {
        if (!this.drawsDirty) return;
        this.drawsDirty = false;
        if (this.order.length === 0) return;
        if (this.draws.reserve(this.order.length))
            ctx.bind(new Map([[particleDrawResource, this.draws.source()]]));
        this.order.forEach((drawn, region) => {
            const schema = drawn.body.particleSchema;
            const poolKey = this.resources.poolKeyForResource(drawn.body)!;
            const range = this.resources.poolRangeOf(poolKey, drawn.entity);
            const material = this.resources.poolSlotOf(drawn.draw.schema.name, drawn.entity);
            const fnParams = drawn.fn?.getDescriptors()[0]?.schema?.name;
            this.draws.write(region, {
                first: range?.first ?? 0,
                strideVec4: schema.stride / 16,
                posOffsetVec4: schema.offsetOf('pos') / 16,
                materialSlot: material ?? 0,
                velOffsetVec4: schema.fields.has('vel') ? schema.offsetOf('vel') / 16 : NONE.value,
                blockOffsetVec4: schema.fields.has('block')
                    ? schema.offsetOf('block') / 16
                    : NONE.value,
                // A cor do registro da partícula, nos corpos que a declaram (`ParticleBody.colorField`: a da partícula de
                // efeito, que a fonte deu, e a da espécie nos pares); o `color` de outros schemas é campo do solver.
                colorOffsetVec4:
                    drawn.body.colorField === undefined
                        ? NONE.value
                        : schema.offsetOf(drawn.body.colorField) / 16,
                fnSlot:
                    fnParams === undefined
                        ? 0
                        : (this.resources.poolSlotOf(fnParams, drawn.entity) ?? 0),
            });
        });
        this.draws.flush(this.order.length);
    }
}
