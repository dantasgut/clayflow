import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import type { EntityId } from '../../scene/world/EntityId';
import type { EngineCore, Frame } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { Flow } from '../../scene/flows/Flow';
import { FlowWork, type WorkContext } from '../../scene/flows/FlowWork';
import type {
    BindingKey,
    BindingSource,
    BoundFlow,
    TransitionContext,
} from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { RenderFlow } from '../../scene/flows/RenderFlow';
import {
    slot,
    type EntitiesSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type TargetSlot,
    type TextureSlot,
    type WorkSlot,
} from '../../scene/flows/slots';
import { sourceOfDescriptor } from '../../scene/consumers/strategies/sourceOfDescriptor';
import { BINDING_FREQUENCIES } from '../../scene/shaders/WgslResource';
import { PerStepUniforms } from '../../elements/gpu/compute/PerStepUniforms';
import { Geometry } from '../../elements/geometry/Geometry';
import { DiffuseMaterial } from '../../elements/material/DiffuseMaterial';
import { DiffuseDrawParamsSchema } from '../../elements/material/forwardSchemas';
import { LOBES } from '../../elements/material/pbr/lobes';
import {
    diffuseDrawResource,
    pointVerticesResource,
} from '../../elements/material/renderResources';
import { diffuseSprite } from '../../elements/material/shaders';
import { Camera } from '../../elements/scene/Camera';
import { Transform } from '../../elements/scene/Transform';
import { DIFFUSE_ACCUM_FORMAT, DIFFUSE_MOMENT_FORMAT, FrameTargets } from '../app/FrameTargets';
import { diffuseAccumResources, diffuseComposite } from './shaders';

/** Slots da soma das partículas secundárias. */
export interface DiffuseDrawSlots extends SlotMap {
    readonly camera: SingletonSlot<false>;
    readonly cameras: PoolSlot<false>;
    /** As nuvens de pontos das secundárias (a geometria, o material e a matriz de mundo). */
    readonly clouds: EntitiesSlot;
    /** Os alvos da cena (as amostras; os alvos do acúmulo são pedidos a eles). */
    readonly targets: SingletonSlot<false>;
    /** A profundidade dos opacos e dos sprites, antes de os transmissivos serem compostos por cima. */
    readonly sceneDepth: TextureSlot<false>;
    /** Os alvos do acúmulo (`FrameTargets`, sob demanda) e, com MSAA, os resolvidos deles. */
    readonly accum: TextureSlot<true>;
    readonly moment: TextureSlot<true>;
    readonly accumResolved: TextureSlot<true>;
    readonly momentResolved: TextureSlot<true>;
    readonly work: WorkSlot<DiffuseDrawWork>;
}

/** Slots da composição das partículas secundárias. */
export interface DiffuseCompositeSlots extends SlotMap {
    readonly camera: SingletonSlot<false>;
    readonly cameras: PoolSlot<false>;
    readonly targets: SingletonSlot<false>;
    /** A cor da cena, depois de tudo o que a compõe. */
    readonly target: TargetSlot;
    /** Os alvos do acúmulo de uma amostra (os resolvidos, com MSAA), como a soma os deixou neste quadro. */
    readonly accum: TextureSlot<true>;
    readonly moment: TextureSlot<true>;
    readonly accumResolved: TextureSlot<true>;
    readonly momentResolved: TextureSlot<true>;
}

/** Resource de trabalho do `DiffuseDrawFlow`: as regiões `DiffuseDrawParams`. */
class DiffuseDrawWork extends FlowWork {
    static readonly schema = new StructSchema('DiffuseDrawWork', {});
}

/** Os alvos do acúmulo nos `FrameTargets`. */
const TARGET_IDS = ['diffuseAccum', 'diffuseMoment'] as const;
const RESOLVED_IDS = ['diffuseAccumResolved', 'diffuseMomentResolved'] as const;

/** A soma: a espessura óptica (e a cor e a distância vezes ela) de cada mancha sobre as outras. */
const SUM_BLEND: GPUBlendState = {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};

/** O momento da distância soma; a frente (alfa) fica com a mancha mais próxima (o maior inverso da distância). */
const FRONT_BLEND: GPUBlendState = {
    color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'max' },
};

/** A composição pela cobertura: a cor iluminada sobre a cena. */
const COVER_BLEND: GPUBlendState = {
    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

/** Uma nuvem desenhada: a geometria dela e o pipeline do acúmulo (os vértices são ligação privada dele). */
interface DrawnCloud {
    readonly entity: EntityId;
    readonly geometry: Geometry;
    readonly pipeline: string;
    /** A fonte dos vértices ligada ao pipeline (outra: religa). */
    bound: object | undefined;
    prepared: boolean;
}

/** Os estágios que desenham a profundidade dos opacos, antes de os transmissivos serem compostos por cima. */
const OPAQUE = ['ForwardFlow', 'ParticleFlow'];
/** Os estágios que compõem a cor da cena antes das secundárias. */
const COMPOSED = [...OPAQUE, 'RefractionCompositeFlow', 'SkyCompositeFlow'];

type Ctx = TransitionContext<DiffuseDrawSlots>;
type CompositeCtx = TransitionContext<DiffuseCompositeSlots>;

/** As regiões das nuvens (o slot da matriz de mundo e o do material de cada uma, e o tamanho do alvo). */
function writeRegions(
    draws: PerStepUniforms,
    resources: ResourceDirectory,
    order: readonly DrawnCloud[],
    viewport: readonly [number, number],
): void {
    order.forEach((cloud, region) => {
        draws.write(region, {
            transformSlot: resources.poolSlotOf(Transform.worldSchema.name, cloud.entity) ?? 0,
            materialSlot: resources.poolSlotOf(DiffuseMaterial.schema.name, cloud.entity) ?? 0,
            viewport: [...viewport],
        });
    });
    draws.flush(order.length);
}

/** O slot de um alvo do acúmulo nos `FrameTargets` (sob demanda: ausente até ser pedido). */
function accumSlot(descId: string, access: 'read' | 'readWrite'): TextureSlot<true> {
    return slot.texture(FrameTargets.schema, descId, { optional: true, access });
}

/**
 * DiffuseDrawFlow — a soma das partículas secundárias de um fluido (a espuma, as bolhas, o borrifo: as nuvens de pontos
 * com `DiffuseMaterial`), a primeira metade do desenho delas por acúmulo (spec 050; Ihmsen et al. 2012, a densidade
 * somada ao longo do raio).
 *
 * Um quad por ponto da nuvem (`diffuse_sprite.wgsl`), em mistura aditiva nos dois alvos do acúmulo dos `FrameTargets`
 * (a cor vezes a espessura óptica e a espessura; a distância vezes a espessura e a frente da mancha mais próxima), com o teste de profundidade contra os
 * opacos da cena — antes de os transmissivos serem compostos por cima: as bolhas e a espuma dentro da água contam (a
 * água com ar é branca) — e sem gravar profundidade. Nenhuma partícula é sombreada: a luz é da composição
 * (`DiffuseCompositeFlow`), uma vez por pixel. Com MSAA os alvos têm as amostras da cena e são resolvidos aqui. Os
 * alvos são pedidos aos `FrameTargets` quando a primeira nuvem entra na cena.
 */
export class DiffuseDrawFlow extends Flow<DiffuseDrawSlots, 'idle'> {
    readonly type = 'DiffuseDrawFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        // Os vértices das nuvens, como o estágio das secundárias os deixa.
        use.resource(Geometry, 'vertices'),
    ];
    readonly slots: DiffuseDrawSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly work: WorkContext;
    private readonly draws: PerStepUniforms;
    private readonly targetSize: FlowContext['targetSize'];
    private readonly clouds = new Map<EntityId, DrawnCloud>();
    private order: DrawnCloud[] = [];
    /** Alguma coisa mudou por evento (uma nuvem, um buffer, o canvas): a sincronização roda no quadro seguinte. */
    private dirty = true;
    private written = '';
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        this.targetSize = ctx.targetSize.bind(ctx);
        const work = new DiffuseDrawWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            camera: slot.singleton(Camera.schema),
            cameras: slot.pool(Camera.matricesSchema.name),
            clouds: slot.entities({ all: [Geometry, DiffuseMaterial, Transform] }),
            targets: slot.singleton(FrameTargets.schema),
            sceneDepth: slot.texture(FrameTargets.schema, 'depth', {
                access: 'read',
                after: OPAQUE,
            }),
            accum: accumSlot(TARGET_IDS[0], 'readWrite'),
            moment: accumSlot(TARGET_IDS[1], 'readWrite'),
            accumResolved: accumSlot(RESOLVED_IDS[0], 'readWrite'),
            momentResolved: accumSlot(RESOLVED_IDS[1], 'readWrite'),
            work: slot.work(() => work),
        };
        this.draws = new PerStepUniforms(this.work, {
            id: 'diffuse_draw_params',
            schema: DiffuseDrawParamsSchema,
        });
        this.draws.reserve(1);
        const mark = (): void => {
            this.dirty = true;
        };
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
                        c.bind(
                            new Map<BindingKey, BindingSource>([
                                [diffuseDrawResource, this.draws.source()],
                            ]),
                        );
                        this.track(
                            c,
                            c.bound.slots.clouds.entries.map((e) => e.entityId),
                            [],
                        );
                    },
                },
                slotChanged: { to: 'idle', run: mark },
                poolReallocated: { to: 'idle', run: mark },
                entitiesChanged: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type === 'entitiesChanged' && e.slot === 'clouds')
                            this.track(c, e.added, e.removed);
                    },
                },
                slotLost: 'ignore',
                resourceReady: 'ignore',
                poolWritten: 'ignore',
                pipelineRejected: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                canvasReconfigured: { to: 'idle', run: mark },
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.sync(c);
                        // Sem secundárias na cena, o estágio não tem o que gravar (spec 043).
                        if (this.order.length === 0) c.idle();
                    },
                },
            },
        };
    }

    /** A soma das manchas nos alvos do acúmulo, contra a profundidade dos opacos. */
    dispatch(frame: Frame, bound: BoundFlow<DiffuseDrawSlots>): void {
        if (this.order.length === 0) return;
        const { accum, moment, accumResolved, momentResolved, sceneDepth } = bound.slots;
        if (accum === undefined || moment === undefined) return;
        const resolved = (bound.slots.targets.resource as FrameTargets).samples === 4;
        if (resolved && (accumResolved === undefined || momentResolved === undefined)) return;
        const cleared = (target: typeof accum, resolve: typeof accum | undefined) => ({
            view: target.view,
            ...(resolved && resolve !== undefined ? { resolveTarget: resolve.view } : {}),
            loadOp: 'clear' as const,
            clearValue: [0, 0, 0, 0] as const,
            storeOp: 'store' as const,
        });
        frame.render(
            {
                colorAttachments: [cleared(accum, accumResolved), cleared(moment, momentResolved)],
                // A profundidade da cena só de leitura: as manchas são testadas contra ela e não a gravam.
                depthStencilAttachment: { view: sceneDepth.view, depthReadOnly: true },
            },
            'DiffuseDrawFlow.accumulate',
            (pass) => {
                this.order.forEach((cloud, region) => {
                    const prepared = bound.pipelines.get(cloud.pipeline);
                    if (prepared?.role !== 'render' || !prepared.ready) return;
                    pass.bind.setPipeline(prepared.spec);
                    for (const frequency of BINDING_FREQUENCIES) {
                        for (const g of prepared.groupsOf(frequency)) {
                            if (frequency === 'draw')
                                pass.bind.setBindGroup(g.index, g.spec, [
                                    this.draws.offset(region),
                                ]);
                            else pass.bind.setBindGroup(g.index, g.spec);
                        }
                    }
                    // Um quad (6 vértices) por ponto da nuvem; os mortos ficam fora do recorte.
                    pass.draw.vertices(6 * cloud.geometry.vertexCount);
                });
            },
        );
    }

    /** As regiões são do `DiffuseDrawWork` (a C2 as libera com ele). */
    override dispose(): void {
        for (const off of this.offs) off();
    }

    /** Nuvens que entraram e saíram do conjunto. */
    private track(ctx: Ctx, added: readonly EntityId[], removed: readonly EntityId[]): void {
        for (const id of removed) {
            const cloud = this.clouds.get(id);
            if (cloud?.prepared === true) ctx.release(cloud.pipeline);
            this.clouds.delete(id);
        }
        const entries = ctx.bound.slots.clouds;
        for (const id of added) {
            const entry = entries.entry(id);
            if (entry === undefined || this.clouds.has(id)) continue;
            this.clouds.set(id, {
                entity: id,
                geometry: entry.get(Geometry),
                pipeline: `diffuse_accum:${id}`,
                bound: undefined,
                prepared: false,
            });
        }
        this.order = [...this.clouds.values()];
        this.dirty = true;
    }

    /**
     * Por evento (nunca por quadro com a cena parada): os alvos do acúmulo pedidos aos `FrameTargets`, os vértices de
     * cada nuvem ligados ao pipeline dela e as regiões.
     */
    private sync(ctx: Ctx): void {
        if (!this.dirty) return;
        this.dirty = false;
        if (this.order.length === 0) return;
        const targets = ctx.bound.slots.targets.resource as FrameTargets;
        const samples = targets.samples;
        for (const id of [...TARGET_IDS, ...(samples === 4 ? RESOLVED_IDS : [])])
            this.resources.ensureAllocated(targets, id);
        if (this.draws.reserve(this.order.length))
            ctx.bind(new Map([[diffuseDrawResource, this.draws.source()]]));
        for (const cloud of this.order) this.syncCloud(ctx, cloud, samples);
        const size = this.targetSize() ?? { width: 1, height: 1 };
        const slots = this.order
            .map(
                (cloud) =>
                    `${this.resources.poolSlotOf(Transform.worldSchema.name, cloud.entity)}:`
                    + `${this.resources.poolSlotOf(DiffuseMaterial.schema.name, cloud.entity)}`,
            )
            .join(',');
        const key = `${size.width}x${size.height}|${slots}|${this.draws.generation}`;
        if (key !== this.written) {
            writeRegions(this.draws, this.resources, this.order, [size.width, size.height]);
            this.written = key;
        }
    }

    /** Os vértices da nuvem ligados ao pipeline dela, preparado na primeira vez. */
    private syncCloud(ctx: Ctx, cloud: DrawnCloud, samples: 1 | 4): void {
        const vertices = this.resources.bufferOf(cloud.geometry, 'vertices');
        if (vertices?.subkind !== 'vertex') {
            this.dirty = true;
            return;
        }
        // A série dos vértices que a GPU reescreve: a fatia de agora (o bind group acompanha o giro).
        const source = sourceOfDescriptor(this.resources, cloud.geometry, 'vertices') ?? vertices;
        const key = 'channel' in source ? source.channel : vertices;
        if (cloud.bound !== key) {
            ctx.bind(
                new Map<BindingKey, BindingSource>([
                    [{ pipeline: cloud.pipeline, resource: pointVerticesResource }, source],
                ]),
            );
            cloud.bound = key;
        }
        if (cloud.prepared) return;
        ctx.prepare({
            id: cloud.pipeline,
            role: 'render',
            shader: diffuseSprite,
            entryPoints: ['vs_accum', 'fs_accum'],
            topology: 'triangle-list',
            cullMode: 'none',
            colorTargets: [
                { format: DIFFUSE_ACCUM_FORMAT, blend: SUM_BLEND },
                { format: DIFFUSE_MOMENT_FORMAT, blend: FRONT_BLEND },
            ],
            depth: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater' },
            multisample: { count: samples },
        });
        cloud.prepared = true;
    }
}

/**
 * DiffuseCompositeFlow — a composição das partículas secundárias de um fluido sobre a cor da cena, a segunda metade do
 * desenho delas por acúmulo (spec 050), depois de tudo o que compõe a cor (o desenho principal, as partículas, a
 * refração, o céu).
 *
 * Um triângulo de tela cheia (`diffuse_composite.wgsl`): a cobertura do pixel é 1 − exp(−τ) da espessura somada pelo
 * `DiffuseDrawFlow`, e a cor média é iluminada UMA vez pela luz da cena (`scene_lighting`), misturada sobre a cor
 * resolvida da cena. O custo da luz é fixo por pixel coberto, com qualquer número de partículas. As secundárias não
 * gravam profundidade nem movimento (como o transparente das partículas): a resolução temporal as leva com o movimento
 * do que está atrás.
 */
export class DiffuseCompositeFlow extends RenderFlow<DiffuseCompositeSlots, 'idle'> {
    readonly type = 'DiffuseCompositeFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        // Do alvo, a composição escreve a cor resolvida por cima de tudo o que a compõe (como o céu: a profundidade e
        // as amostras não são tocadas).
        use.descriptor(FrameTargets.schema, 'color', { access: 'readWrite', after: COMPOSED }),
        use.descriptor(FrameTargets.schema, 'depth'),
        use.descriptor(FrameTargets.schema, 'samples'),
    ];
    readonly slots: DiffuseCompositeSlots = {
        camera: slot.singleton(Camera.schema),
        cameras: slot.pool(Camera.matricesSchema.name),
        targets: slot.singleton(FrameTargets.schema),
        target: slot.target({
            color: { schema: FrameTargets.schema, descId: 'color' },
            depth: { schema: FrameTargets.schema, descId: 'depth' },
            samples: { schema: FrameTargets.schema, descId: 'samples' },
        }),
        accum: accumSlot(TARGET_IDS[0], 'read'),
        moment: accumSlot(TARGET_IDS[1], 'read'),
        accumResolved: accumSlot(RESOLVED_IDS[0], 'read'),
        momentResolved: accumSlot(RESOLVED_IDS[1], 'read'),
    };
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', CompositeCtx>;

    private readonly core: EngineCore;
    private composite: string | undefined;
    private views: readonly (object | undefined)[] = [];
    /** Os alvos podem ser outros (alocados, o canvas refeito): a ligação é conferida no quadro seguinte. */
    private dirty = true;
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        this.core = ctx.core;
        const mark = (): void => {
            this.dirty = true;
        };
        this.offs = [ctx.events.on('resourceAllocated', mark)];
        this.transitions = {
            '*': {
                slotsResolved: { to: 'idle', run: mark },
                slotChanged: { to: 'idle', run: mark },
                poolReallocated: 'ignore',
                slotLost: { to: 'idle', run: mark },
                resourceReady: 'ignore',
                poolWritten: 'ignore',
                pipelineRejected: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                canvasReconfigured: { to: 'idle', run: mark },
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        if (this.dirty) this.prepare(c);
                        // Sem a soma deste quadro (nenhuma secundária na cena), nada a compor (spec 043).
                        const slots = c.bound.slots;
                        if (slots.accum?.fresh !== true && slots.accumResolved?.fresh !== true)
                            c.idle();
                    },
                },
            },
        };
    }

    override dispose(): void {
        for (const off of this.offs) off();
    }

    /** A composição sobre a cor resolvida da cena. */
    dispatch(frame: Frame, bound: BoundFlow<DiffuseCompositeSlots>): void {
        if (this.composite === undefined) return;
        const composite = bound.pipelines.get(this.composite);
        if (composite?.role !== 'render' || !composite.ready) return;
        // Na cor resolvida (com MSAA, as amostras da cena ficam como estão: o céu também compõe só a resolvida).
        const color = this.colorView(frame, bound.slots.target);
        if (color === undefined) return;
        const attachment = { view: color, loadOp: 'load' as const, storeOp: 'store' as const };
        frame.render({ colorAttachments: [attachment] }, 'DiffuseDrawFlow.composite', (pass) => {
            pass.bind.setPipeline(composite.spec);
            composite.bindTo(pass.bind);
            pass.draw.vertices(3);
        });
    }

    /**
     * Por evento: os alvos de uma amostra (os resolvidos, com MSAA) ligados ao pipeline da composição — religados só
     * quando são outros.
     */
    private prepare(ctx: CompositeCtx): void {
        this.dirty = false;
        const slots = ctx.bound.slots;
        const resolved = (slots.targets.resource as FrameTargets).samples === 4;
        const accum = resolved ? slots.accumResolved : slots.accum;
        const moment = resolved ? slots.momentResolved : slots.moment;
        if (accum === undefined || moment === undefined) return;
        const format = slots.target.format ?? this.core.canvasFormat;
        const id = `diffuse_composite:${format}`;
        if (id !== this.composite) {
            if (this.composite !== undefined) ctx.release(this.composite);
            this.composite = id;
            this.views = [];
        }
        if (accum.view !== this.views[0] || moment.view !== this.views[1]) {
            this.views = [accum.view, moment.view];
            ctx.bind(
                new Map<BindingKey, BindingSource>([
                    [diffuseAccumResources.accum, accum.view],
                    [diffuseAccumResources.moment, moment.view],
                ]),
            );
            ctx.prepare({
                id,
                role: 'render',
                shader: diffuseComposite,
                entryPoints: ['vs_fullscreen', 'diffuse_composite_fs'],
                // Os lobos do fechamento da composição: o difuso e a luz de trás do aglomerado ralo.
                constants: { CLOSURE_LOBES: LOBES.diffuse | LOBES.translucent },
                topology: 'triangle-list',
                cullMode: 'none',
                colorTargets: [{ format, blend: COVER_BLEND }],
            });
        }
    }
}
