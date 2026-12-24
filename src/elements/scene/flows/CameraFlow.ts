import { WORKGROUP_SIZE as ENGINE_WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { EngineCore, Frame } from '../../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import { FlowWork } from '../../../scene/flows/FlowWork';
import type { BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import {
    slot,
    type EntitiesSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import { ExtensionPipelines } from '../../../scene/flows/ExtensionPipelines';
import { bindPoints } from '../../../scene/shaders/bindPoints';
import { Time } from '../../../scene/time/Time';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { CameraFunction } from '../../extension/CameraFunction';
import type { World } from '../../../scene/world/World';
import { Camera } from '../Camera';
import { Transform } from '../Transform';
import { TemporalAntialiasing } from '../TemporalAntialiasing';
import {
    CameraComposeParamsSchema,
    CameraFnEntrySchema,
    CameraFnGroupSchema,
    CameraInstanceSchema,
    cameraRecord,
} from './CameraSchemas';
import { cameraCompose, cameraComposeFn, cameraPoint } from './shaders';

const WORKGROUP_SIZE = ENGINE_WORKGROUP_SIZE.value;

/** Slots do estágio de câmera. */
export interface CameraSlots extends SlotMap {
    /** Pool dos parâmetros (`Camera`): o estágio espera a primeira câmera. */
    readonly params: PoolSlot<false>;
    /** Pool das matrizes (`CameraMatrices`, saída). */
    readonly matrices: PoolSlot<false>;
    /** Pool `WorldTransform` (matriz de mundo da câmera). */
    readonly worlds: PoolSlot<false>;
    /** Câmeras com `Transform`: registro `CameraRecord` e a lista das vivas (grupo único). */
    readonly views: EntitiesSlot;
    /** Toda entidade com `Camera` (a falta do `Transform` é erro). */
    readonly cameras: EntitiesSlot;
    /** Câmeras com `CameraFunction` (spec 009; registros nos pools das formas, spec 031). */
    readonly functions: EntitiesSlot;
    /** Relógio da cena (tempo simulado das funções; sem relógio, 0). */
    readonly time: SingletonSlot<true>;
    /** Antisserrilhado da cena (spec 034): sem ele, ou fora do modo temporal/acumulação, nenhum deslocamento. */
    readonly antialiasing: SingletonSlot<true>;
    /** O espaço de trabalho do estágio: parâmetros, a lista das funções e as regiões por grupo (spec 039). */
    readonly work: WorkSlot<CameraWork>;
}

/**
 * Resource de trabalho do `CameraFlow` (spec 039). A lista das câmeras com função é global e compactada por grupo,
 * montada na CPU — um descritor do trabalho pela capacidade (não por câmera).
 */
class CameraWork extends FlowWork {
    static readonly schema = new StructSchema('CameraWork', {});
}

/** Câmeras com função reservadas na lista no primeiro uso (cresce em potências de 2). */
const MIN_FN_CAMERAS = 8;

type Ctx = TransitionContext<CameraSlots>;

/**
 * Estágio de câmera (spec 007, research R10) — produz, na GPU, view, projection, viewProjection e a posição de cada
 * câmera a partir dos seus parâmetros (`Camera`) e da matriz de mundo do seu `Transform` (`WorldTransform`, composta
 * antes na mesma fase), no pool `CameraMatrices`. A razão de aspecto das câmeras `aspectMode: 'canvas'` vem do canvas
 * (uniform do estágio, escrito quando o tamanho muda) — a CPU não calcula matriz de câmera.
 *
 * Fase `transform`, prioridade abaixo do `TransformFlow`. Roda todo quadro com câmeras (poucas threads). Uma `Camera`
 * sem `Transform` na entidade é erro (nomeia a entidade).
 */
export class CameraFlow extends Flow<CameraSlots, 'idle'> {
    readonly type = 'CameraFlow';
    readonly slots: CameraSlots;
    override readonly pipelines: readonly PipelineDescriptor[] = [
        {
            id: 'camera_compose',
            role: 'compute',
            shader: cameraCompose,
            entryPoints: ['camera_compose_main'],
        },
    ];
    /** Os registros de todas as formas das funções `camera` (spec 031, R8). */
    override readonly listens = [cameraPoint];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    /** O core só para consultas (tamanho do canvas). */
    private readonly core: EngineCore;
    private readonly world: World;
    /** A C2: o slot do registro de cada função (no pool da forma dela) e a escrita do trabalho. */
    private readonly pools: ResourceDirectory;
    /**
     * O espaço de trabalho: parâmetros do estágio (`CameraComposeParams`), as entradas `CameraFnEntry` (slot da câmera,
     * slot do Transform, slot do registro no pool da forma) das câmeras com função agrupadas por função, e
     * trecho/tempo/razão do canvas de cada grupo de função (offset dinâmico).
     */
    private readonly work: CameraWork;
    private count = 0;
    /** Os parâmetros do estágio (a lista, a tela, a sequência da amostra) esperam escrita: só os eventos os marcam. */
    private paramsDirty = true;
    /** O trecho e a razão do canvas dos grupos de função esperam escrita (a lista refeita ou a tela mudou). */
    private groupsDirty = true;
    /** O slot de cada câmera no uniform dela (`Camera.view`) espera escrita: as câmeras ou os pools mudaram. */
    private viewsDirty = true;
    /** O cancelamento da escuta do antisserrilhado da cena. */
    private readonly offAntialiasing: () => void;
    /** Pipelines das `CameraFunction` presentes (um por código). */
    private readonly fnPipelines = new ExtensionPipelines<CameraFunction>();
    private fnDirty = false;
    private fnGroups: readonly {
        readonly id: string;
        readonly first: number;
        readonly count: number;
    }[] = [];
    private fnCapacity = MIN_FN_CAMERAS;
    private readonly fnGroupUniforms: PerStepUniforms;

    constructor(ctx: FlowContext) {
        super();
        this.core = ctx.core;
        this.world = ctx.world;
        this.pools = ctx.resources;
        const work = new CameraWork();
        this.work = work;
        // Parâmetros e lista escritos pela CPU quando mudam (`writeNow`, antes da gravação do quadro); a lista pela
        // capacidade (potências de 2).
        work.use({
            descriptors: () => [
                {
                    id: 'camera_compose',
                    role: 'uniform',
                    schema: CameraComposeParamsSchema,
                    upload: 'never',
                },
                {
                    id: 'camera_fn_list',
                    role: 'storage-ro',
                    schema: CameraFnEntrySchema,
                    upload: 'never',
                    count: this.fnCapacity,
                },
            ],
        });
        this.fnGroupUniforms = new PerStepUniforms(
            { core: ctx.core, resources: ctx.resources, work },
            { id: 'camera_fn_group', schema: CameraFnGroupSchema },
        );
        this.fnGroupUniforms.reserve(1);
        this.slots = {
            params: slot.pool(Camera.schema.name),
            matrices: slot.pool(Camera.matricesSchema.name),
            // As matrizes de mundo como a composição do quadro as deixa (a rodada da geometria as refaz depois, spec 049).
            worlds: slot.pool(Transform.worldSchema.name, {
                access: 'read',
                after: ['TransformFlow'],
            }),
            views: slot.entities({
                all: [Camera, Transform],
                record: cameraRecord,
                groups: { schema: CameraInstanceSchema, key: () => 'cameras', instance: 'record' },
            }),
            cameras: slot.entities({ all: [Camera] }),
            functions: slot.entities({ all: [Camera, Transform, CameraFunction] }),
            time: slot.singleton(Time.schema, { optional: true }),
            antialiasing: slot.singleton(TemporalAntialiasing.schema, { optional: true }),
            work: slot.work(() => work),
        };
        // O antisserrilhado da cena foi enviado (o modo ou a sequência mudou): os parâmetros do estágio são reescritos.
        this.offAntialiasing = ctx.events.on('resourceReady', (e) => {
            if (e.payload.resource instanceof TemporalAntialiasing) this.paramsDirty = true;
        });
        const fnChanged = {
            to: 'idle' as const,
            run: (): void => {
                this.fnDirty = true;
                this.paramsDirty = true;
                this.groupsDirty = true;
                this.viewsDirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.requireTransform(c.bound.slots.cameras.entries.map((e) => e.entityId));
                        this.fnDirty = true;
                        this.paramsDirty = true;
                        this.groupsDirty = true;
                        this.viewsDirty = true;
                    },
                },
                slotLost: fnChanged,
                slotChanged: fnChanged,
                pipelinesCompiled: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type !== 'pipelinesCompiled' || e.pipeline === undefined) return;
                        if (this.fnPipelines.compiled(e.pipeline, c).length > 0) {
                            this.fnDirty = true;
                            this.groupsDirty = true;
                        }
                    },
                },
                pipelineRejected: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type === 'pipelineRejected') this.fnPipelines.rejected(e.pipeline, c);
                    },
                },
                // Registro de função escrito: valores (nada a fazer) ou código novo (revisão).
                poolWritten: fnChanged,
                bindGroupReplaced: 'ignore',
                poolReallocated: fnChanged,
                entitiesChanged: {
                    to: 'idle',
                    run: (e) => {
                        if (e.type !== 'entitiesChanged') return;
                        if (e.slot === 'cameras') this.requireTransform(e.added);
                        this.fnDirty = true;
                        this.paramsDirty = true;
                        this.groupsDirty = true;
                        this.viewsDirty = true;
                    },
                },
                // A tela mudou de tamanho: a razão e o tamanho em pixels dos parâmetros.
                canvasReconfigured: fnChanged,
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: a sequência da amostra e os quadros desde o corte são da GPU
                        // (`camera_publish`); aqui só o que um evento marcou.
                        if (this.fnDirty) this.syncFunctions(c);
                        if (this.groupsDirty) this.writeGroups(c);
                        if (this.paramsDirty) this.writeParams(c);
                        if (this.viewsDirty) this.writeViews(c);
                    },
                },
            },
        };
    }

    /** Solta a escuta do antisserrilhado. */
    override dispose(): void {
        this.offAntialiasing();
        super.dispose();
    }

    /** Grava a composição das câmeras vivas. */
    dispatch(frame: Frame, bound: BoundFlow<CameraSlots>): void {
        if (this.count === 0) return;
        const p = bound.compute('camera_compose');
        frame.compute('CameraFlow', (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(this.count, WORKGROUP_SIZE);
        });
        // Câmeras com função: um despacho por função, sobre as matrizes padrão (spec 009).
        this.fnGroups.forEach((group, k) => {
            const fn = bound.compute(group.id);
            if (!fn.ready) return;
            frame.compute('CameraFlow.function', (pass) => {
                pass.bind.setPipeline(fn.spec);
                fn.bindTo(pass.bind, { draw: [this.fnGroupUniforms.offset(k)] });
                pass.dispatch.invocations(group.count, WORKGROUP_SIZE);
            });
        });
    }

    /** Funções presentes: pipelines por código (ativos ao compilar) e a lista por grupo refeita. */
    private syncFunctions(ctx: Ctx): void {
        if (!this.fnDirty) return;
        this.fnDirty = false;
        const { functions, params, worlds } = ctx.bound.slots;
        const present = functions.entries.map((e) => e.get(CameraFunction));
        // Um pipeline por código (`camera_fn:<módulo>`), compartilhado pelas funções com o mesmo código.
        for (const fn of present) {
            const module = fn.module;
            this.fnPipelines.select(
                fn,
                { key: module.name, id: `camera_fn:${module.name}` },
                ({ id }) =>
                    ctx.prepare({
                        id,
                        role: 'compute',
                        shader: bindPoints(cameraComposeFn, new Map([[cameraPoint, module]])),
                        entryPoints: ['camera_compose_fn_main'],
                        verify: true,
                        extensions: [fn],
                    }).ready,
            );
        }
        this.fnPipelines.retain(ctx, present);
        const byId = new Map<string, { camera: number; world: number; record: number }[]>();
        for (const entry of functions.entries) {
            const fn = entry.get(CameraFunction);
            const id = this.fnPipelines.active(fn)?.id;
            if (id === undefined) continue;
            const c = params.slotOf(entry.entityId);
            const t = worlds.slotOf(entry.entityId);
            const r = this.pools.poolSlotOf(fn.record.name, entry.entityId);
            if (c === undefined || t === undefined || r === undefined) continue;
            let list = byId.get(id);
            if (list === undefined) byId.set(id, (list = []));
            list.push({ camera: c, world: t, record: r });
        }
        const groups: { id: string; first: number; count: number }[] = [];
        let total = 0;
        for (const [id, list] of byId) {
            groups.push({ id, first: total, count: list.length });
            total += list.length;
        }
        this.fnGroups = groups;
        if (total === 0) return;
        if (total > this.fnCapacity) {
            let capacity = this.fnCapacity;
            while (capacity < total) capacity *= 2;
            this.fnCapacity = capacity;
            // A C2 realoca a lista e religa o fornecedor do trabalho.
            this.work.refresh();
        }
        const data = new Uint8Array(total * CameraFnEntrySchema.stride);
        let at = 0;
        for (const list of byId.values()) {
            for (const e of list) {
                CameraFnEntrySchema.packInto(data, at * CameraFnEntrySchema.stride, e);
                at++;
            }
        }
        this.pools.writeNow(this.work, 'camera_fn_list', data);
    }

    /** Trecho e razão do canvas de cada grupo de função, quando a lista ou a tela mudam (o tempo é do relógio da cena). */
    private writeGroups(_ctx: Ctx): void {
        this.groupsDirty = false;
        if (this.fnGroups.length === 0) return;
        this.fnGroupUniforms.reserve(this.fnGroups.length);
        const { width, height } = this.core.canvasSize() ?? { width: 1, height: 1 };
        const aspect = height > 0 ? width / height : 1;
        this.fnGroups.forEach((g, k) => {
            this.fnGroupUniforms.write(k, {
                first: g.first,
                count: g.count,
                canvas_aspect: aspect,
                _pad0: 0,
            });
        });
        this.fnGroupUniforms.flush(this.fnGroups.length);
    }

    /**
     * Os parâmetros do estágio, quando um evento os marca: o início e o tamanho da lista, a razão e o tamanho da tela e
     * quantas posições tem a sequência da amostra dentro do pixel (0 sem o antisserrilhado temporal nem a acumulação).
     */
    private writeParams(ctx: Ctx): void {
        this.paramsDirty = false;
        const list = ctx.bound.slots.views.groups[0];
        this.count = list?.count ?? 0;
        const { width, height } = this.core.canvasSize() ?? { width: 1, height: 1 };
        const aa = ctx.bound.slots.antialiasing?.resource as TemporalAntialiasing | undefined;
        this.pools.writeNow(
            this.work,
            'camera_compose',
            CameraComposeParamsSchema.pack({
                first: list?.first ?? 0,
                count: this.count,
                canvas_aspect: height > 0 ? width / height : 1,
                sequence: aa?.jitters === true ? Math.max(1, aa.data.sequence) : 0,
                canvas: [width, height, 0, 0],
            }),
        );
    }

    /**
     * O slot de cada câmera nos pools, no uniform dela (`Camera.view`): os shaders tiram dali a câmera ativa (o resolver
     * liga o da primeira câmera da cena). Só quando as câmeras ou os pools mudam.
     */
    private writeViews(ctx: Ctx): void {
        this.viewsDirty = false;
        const { cameras, matrices } = ctx.bound.slots;
        for (const entry of cameras.entries) {
            const at = matrices.slotOf(entry.entityId);
            if (at === undefined) continue;
            this.pools.writeNow(
                entry.get(Camera),
                'view',
                Camera.viewSchema.pack({ slot: at, _pad0: 0, _pad1: 0, _pad2: 0 }),
            );
        }
    }

    /** Toda `Camera` precisa de um `Transform` na mesma entidade (posição e orientação). */
    private requireTransform(ids: readonly Parameters<World['resourcesOf']>[0][]): void {
        for (const id of ids) {
            if (this.world.resourcesOf(id).some((r) => r instanceof Transform)) continue;
            throw new Error(
                `CameraFlow: a Camera da entidade ${id} não tem Transform — adicione um Transform à câmera `
                    + '(posição e orientação; Transform.lookRotation mira um ponto).',
            );
        }
    }
}
