import {
    NONE,
    WORKGROUP_SIZE as ENGINE_WORKGROUP_SIZE,
} from '../../../scene/shaders/engineConstants';
import type { Frame } from '../../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import { FlowWork } from '../../../scene/flows/FlowWork';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import {
    slot,
    type ChannelSlot,
    type EntitiesSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import type { World } from '../../../scene/world/World';
import { Camera } from '../Camera';
import { Light } from '../Light';
import { LightViewAtlas } from '../LightViewAtlas';
import { ShadowMap } from '../ShadowMap';
import { TemporalAntialiasing } from '../TemporalAntialiasing';
import { targetViews } from '../View';
import {
    ShadowMatrixInstanceSchema,
    ShadowMatrixParamsSchema,
    shadowRecord,
} from './ShadowMatrixSchemas';
import { shadowMatrix } from './shaders';

const WORKGROUP_SIZE = ENGINE_WORKGROUP_SIZE.value;

/** Slots do estágio da matriz de sombra. */
export interface ShadowMatrixSlots extends SlotMap {
    /** Pool `Light` (direção da luz). */
    readonly lights: PoolSlot<false>;
    /** Série `ShadowMatrix` (saída; o quadro anterior pelo atraso 1). */
    readonly matrices: ChannelSlot<false>;
    /** Pool `ShadowMap` (o tamanho do mapa: o deslocamento da grade em texels). */
    readonly maps: PoolSlot<false>;
    /** Luzes direcionais com mapa de sombra: registro `ShadowRecord` e a lista delas (grupo único). */
    readonly casters: EntitiesSlot;
    /** O atlas único da cena (spec 013): as faixas das vistas, de onde sai a base de cada uma. */
    readonly atlas: SingletonSlot<false>;
    /** O antisserrilhado da cena (spec 034): com o deslocamento da amostra, as amostras andam e a penumbra gira. */
    readonly antialiasing: SingletonSlot<true>;
    /** A câmera ativa (os níveis em volta dela; sem câmera, em volta da origem). */
    readonly camera: SingletonSlot<true>;
    /** Pool das matrizes das câmeras (a posição da ativa). */
    readonly cameras: PoolSlot<true>;
    /** O espaço de trabalho do estágio: os parâmetros (`ShadowMatrixParams`, spec 039). */
    readonly work: WorkSlot<ShadowMatrixWork>;
}

/** Resource de trabalho do `ShadowMatrixFlow` (spec 039): os parâmetros do estágio, escritos pela CPU. */
class ShadowMatrixWork extends FlowWork {
    static readonly schema = new StructSchema('ShadowMatrixWork', {});
}

type Ctx = TransitionContext<ShadowMatrixSlots>;

/**
 * Estágio do referencial do mapa de sombra virtual (spec 007, research R11; spec 034, T060) — produz, na GPU, para cada
 * `DirectionalLight` que projeta sombra, a base do espaço da luz a partir da direção dela (pool `Light`), a câmera nesse
 * espaço e os níveis ativos, na série `ShadowMatrix` (segundo descritor do `ShadowMap`, mesmo slot), que o estágio de
 * sombra e o render principal leem — com a vista do mapa no atlas único (spec 013): a base da tabela e dos pedidos da
 * faixa dele e a das páginas físicas. A luz com `castShadow` desligado e o mapa sem vista ficam com o referencial vazio. O referencial do quadro anterior (atraso 1) diz se o cache das páginas vale. A CPU
 * não acompanha a luz: a direção chega ao pool pelo envio da C2 e o kernel a lê.
 *
 * Com o deslocamento da amostra dentro do pixel (`TemporalAntialiasing` temporal ou acumulação; spec 034, R3/R6), a
 * sombra entra na mesma sequência (o mesmo comprimento; as dimensões 5, 7 e 11 do Halton, que não se alinham ao
 * deslocamento da câmera, de bases 2 e 3): as amostras da penumbra andam dentro do texel e o padrão gira a cada quadro —
 * o acúmulo faz a média. Sem ele, o padrão parado.
 *
 * Fase `transform`, depois do `CameraFlow`. Roda todo quadro com luzes que projetam (poucas threads).
 */
export class ShadowMatrixFlow extends Flow<ShadowMatrixSlots, 'idle'> {
    readonly type = 'ShadowMatrixFlow';
    readonly slots: ShadowMatrixSlots;
    override readonly pipelines: readonly PipelineDescriptor[] = [
        // Sem câmera: os níveis em volta da origem. Com a câmera, o pipeline `shadow_matrix:camera` (preparado quando
        // ela existe; até ficar pronto, este).
        {
            id: 'shadow_matrix',
            role: 'compute',
            shader: shadowMatrix.origin,
            entryPoints: ['shadow_matrix_origin_main'],
        },
    ];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly work: ShadowMatrixWork;
    private readonly resources: ResourceDirectory;
    private readonly world: World;
    /** O core só para consultas (o tamanho do canvas). */
    private readonly core: FlowContext['core'];
    private count = 0;
    /** As vistas do quadro (um referencial por luz e por vista). */
    private views = 1;
    /** Os parâmetros esperam escrita: só os eventos os marcam (a lista, a câmera, a tela, o antisserrilhado). */
    private paramsDirty = true;
    /** A continuidade da série escrita nos parâmetros (a fatia anterior gravada no quadro imediatamente anterior). */
    private writtenContinuous = false;
    /** Há câmera ativa (o pipeline com a câmera, quando pronto) e ele já foi pedido. */
    private hasCamera = false;
    private cameraPrepared = false;
    /** O cancelamento das escutas (o antisserrilhado da cena, a entrada e a saída das vistas). */
    private readonly offs: (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        const work = new ShadowMatrixWork();
        this.work = work;
        this.resources = ctx.resources;
        this.world = ctx.world;
        this.core = ctx.core;
        // Os parâmetros: escritos pela CPU quando mudam (`writeNow`, antes da gravação do quadro).
        work.use({
            descriptors: () => [
                {
                    id: 'shadow_matrix_params',
                    role: 'uniform',
                    schema: ShadowMatrixParamsSchema,
                    upload: 'never',
                },
            ],
        });
        this.slots = {
            lights: slot.pool(Light.schema.name),
            matrices: slot.poolChannel(ShadowMap.matrixSchema.name),
            maps: slot.pool(ShadowMap.schema.name),
            casters: slot.entities({
                all: [Light, ShadowMap],
                record: shadowRecord,
                groups: {
                    schema: ShadowMatrixInstanceSchema,
                    key: () => 'casters',
                    instance: 'record',
                },
            }),
            atlas: slot.singleton(LightViewAtlas.schema),
            antialiasing: slot.singleton(TemporalAntialiasing.schema, { optional: true }),
            camera: slot.singleton(Camera.schema, { optional: true }),
            cameras: slot.pool(Camera.matricesSchema.name, { optional: true }),
            work: slot.work(() => work),
        };
        // O antisserrilhado da cena foi enviado (o modo ou a sequência mudou): os parâmetros são reescritos.
        const dirty = (): void => {
            this.paramsDirty = true;
        };
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                if (e.payload.resource instanceof TemporalAntialiasing) this.paramsDirty = true;
            }),
            // As vistas do quadro mudaram: as câmeras delas nos parâmetros.
            ctx.events.on('viewAdded', dirty),
            ctx.events.on('viewRemoved', dirty),
        ];
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.paramsDirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: changed,
                slotChanged: changed,
                slotLost: changed,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: changed,
                entitiesChanged: changed,
                // A tela mudou de tamanho: a altura do alvo dos parâmetros.
                canvasReconfigured: changed,
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: a posição da sequência e a lente da câmera são da GPU
                        // (`shadow_matrix.wgsl`); aqui só o que um evento marcou e a continuidade da série, que a
                        // própria série temporal guarda (a idade da fatia anterior), reescrita quando muda.
                        if ((c.bound.slots.matrices.age(1) === 1) !== this.writtenContinuous)
                            this.paramsDirty = true;
                        if (this.paramsDirty) this.writeParams(c);
                    },
                },
            },
        };
    }

    /** Solta as escutas. */
    override dispose(): void {
        for (const off of this.offs) off();
        super.dispose();
    }

    /** Grava o cálculo das matrizes das luzes vivas. */
    dispatch(frame: Frame, bound: BoundFlow<ShadowMatrixSlots>): void {
        if (this.count === 0) return;
        const camera = this.hasCamera ? bound.pipelines.get('shadow_matrix:camera') : undefined;
        const p =
            camera?.role === 'compute' && camera.ready ? camera : bound.compute('shadow_matrix');
        frame.compute('ShadowMatrixFlow', (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(this.count * this.views, WORKGROUP_SIZE);
        });
        bound.slots.matrices.written();
    }

    /**
     * Os parâmetros, quando um evento os marca: o início e o tamanho da lista, as posições da sequência da amostra e a
     * altura do alvo; e o pipeline com a câmera, pedido quando há uma.
     */
    private writeParams(ctx: Ctx): void {
        this.paramsDirty = false;
        const list = ctx.bound.slots.casters.groups[0];
        this.count = list?.count ?? 0;
        // A câmera ativa é do uniform dela (`active_camera`): o estágio só vê se há uma.
        this.hasCamera = ctx.bound.slots.camera !== undefined;
        if (this.hasCamera && !this.cameraPrepared) {
            ctx.prepare({
                id: 'shadow_matrix:camera',
                role: 'compute',
                shader: shadowMatrix.camera,
                entryPoints: ['shadow_matrix_main'],
            });
            this.cameraPrepared = true;
        }
        const aa = ctx.bound.slots.antialiasing?.resource as TemporalAntialiasing | undefined;
        this.writtenContinuous = ctx.bound.slots.matrices.age(1) === 1;
        // A câmera de cada vista com alvo, pelo índice da vista (o 0 é a ativa); sem a câmera no pool, a vista fica sem
        // referencial e o estágio volta aqui quando o pool mudar.
        const cameras = new Array<number>(16).fill(NONE.value);
        const targets = targetViews(this.world);
        this.views = Math.min(1 + targets.length, 16);
        targets.slice(0, 15).forEach((view, k) => {
            const id = this.world.entityIdOfResource(view.camera!);
            const at = id === undefined ? undefined : ctx.bound.slots.cameras?.slotOf(id);
            if (at !== undefined) cameras[k + 1] = at;
        });
        this.resources.writeNow(
            this.work,
            'shadow_matrix_params',
            ShadowMatrixParamsSchema.pack({
                first: list?.first ?? 0,
                count: this.count,
                sequence: aa?.jitters === true ? Math.max(1, aa.data.sequence) : 0,
                canvas_height: this.core.canvasSize()?.height ?? 1,
                continuous: this.writtenContinuous ? 1 : 0,
                views: this.views,
                cameras0: cameras.slice(0, 4),
                cameras1: cameras.slice(4, 8),
                cameras2: cameras.slice(8, 12),
                cameras3: cameras.slice(12, 16),
            }),
        );
    }
}
