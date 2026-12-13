import type { Frame, StorageBufferSpec } from '../../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import type { BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { FlowWork, type WorkContext } from '../../../scene/flows/FlowWork';
import {
    slot,
    type PoolsSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { Time } from '../../../scene/time/Time';
import { RigidBody } from '../bodies/RigidBody';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { BoxCollider } from '../colliders/BoxCollider';
import { Collider } from '../colliders/Collider';
import { SphereCollider } from '../colliders/SphereCollider';
import { CollisionScene } from './CollisionScene';
import {
    COLLISION_INDEX_BEGIN,
    COLLISION_INDEX_PACK,
    COLLISION_TABLE,
    ShapeIndex,
} from './ShapeIndex';

/** Slots do estágio do índice das formas. */
export interface CollisionIndexSlots extends SlotMap {
    /** A cena de colisão: o estágio escreve o índice das formas dela. */
    readonly collision: SingletonSlot<false>;
    /** Os registros das formas de caixa finita. */
    readonly colliderPools: PoolsSlot;
    /** Os corpos donos como o solver rígido os deixa no quadro. */
    readonly bodyPools: PoolsSlot;
    /** O relógio da cena (o tempo que o quadro avança: o caminho das formas que se movem). */
    readonly time: SingletonSlot<false>;
    /** O espaço de trabalho: os parâmetros da montagem e a grade das formas (spec 039). */
    readonly work: WorkSlot<CollisionIndexWork>;
}

/** Resource de trabalho do `CollisionIndexFlow` (spec 039). */
class CollisionIndexWork extends FlowWork {
    static readonly schema = new StructSchema('CollisionIndexWork', {});
}

type Ctx = TransitionContext<CollisionIndexSlots>;

/**
 * CollisionIndexFlow — monta na GPU o índice das formas da cena de colisão (spec 046, R3 e R4): a tabela de formas (a
 * caixa de cada uma com o movimento do quadro, o dono, a superfície física) e, com muitas formas, a grade por níveis
 * delas. Uma vez por quadro, depois do solver rígido (a pose dos corpos donos) e antes de todo estágio que colide (a
 * ordem sai da escrita declarada do descritor `index`). É outro estágio que o `CollisionSceneFlow` porque este vem
 * antes do solver rígido, que lê os dados derivados dele.
 *
 * Com as formas todas paradas, o índice só é refeito quando a cena de colisão muda (um collider que entra, sai ou é
 * editado); com corpo dono, a cada quadro em que a física avança.
 */
export class CollisionIndexFlow extends Flow<CollisionIndexSlots, 'idle'> {
    readonly type = 'CollisionIndexFlow';
    readonly slots: CollisionIndexSlots;
    override readonly pipelines: readonly PipelineDescriptor[] = [
        COLLISION_INDEX_BEGIN,
        COLLISION_TABLE,
    ];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly index: ShapeIndex;
    private readonly stopListening: () => void;
    /** A revisão da cena de colisão para a qual a montagem está preparada. */
    private prepared = -1;
    private target: StorageBufferSpec | undefined;
    private packPrepared = false;
    /** O índice espera ser refeito: só um evento marca (a cena de colisão refeita, um collider editado, um buffer). */
    private stale = true;
    /** O índice é gravado neste quadro. */
    private build = false;
    /** Formas do índice gravado por último (0: o buffer nunca foi gravado, ou diz zero formas). */
    private written = 0;
    /** A montagem espera ser preparada: a cena de colisão foi refeita ou o buffer do índice é outro. */
    private dirty = true;
    /** O offset dinâmico dos parâmetros da montagem (uma região). */
    private params: number[] = [0];

    constructor(ctx: FlowContext) {
        super();
        const work = new CollisionIndexWork();
        const wctx: WorkContext = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            // O solver rígido grava o índice a cada passo dele (a pose predita); este estágio, depois, o do quadro.
            collision: slot.singleton(CollisionScene.schema, {
                access: 'write',
                descriptors: ['index'],
                after: ['LCPFlow'],
            }),
            colliderPools: slot.pools([BoxCollider.schema.name, SphereCollider.schema.name], {
                access: 'read',
            }),
            bodyPools: slot.pools([LCPSchema.name], { access: 'read', after: ['LCPFlow'] }),
            time: slot.singleton(Time.schema),
            work: slot.work(() => work),
        };
        this.index = new ShapeIndex(wctx, { label: 'CollisionIndexFlow', sweep: true });
        this.stopListening = ctx.events.on('resourceReady', (e) => {
            const r = e.payload.resource;
            if (r instanceof Collider || r instanceof RigidBody) this.stale = true;
        });
        const mark = (): void => {
            this.stale = true;
            this.dirty = true;
        };
        const marked = { to: 'idle' as const, run: mark };
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        mark();
                        this.index.grid.watchOverflow(c);
                    },
                },
                // O contador de estouro da grade das formas (spec 046, R15).
                timerElapsed: { run: (_e, c) => this.index.grid.readOverflow(c) },
                readDelivered: { run: (e, c) => void this.index.grid.overflowDelivered(e, c) },
                slotChanged: marked,
                poolReallocated: marked,
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: { to: 'idle', run: (_e, c) => this.prepare(c) },
            },
        };
    }

    /** Grava o cabeçalho e a tabela de formas e, na grade, a construção dela e a passagem ao índice. */
    dispatch(frame: Frame, bound: BoundFlow<CollisionIndexSlots>): void {
        if (!this.build) return;
        const shapes = (bound.slots.collision.resource as CollisionScene).indexLayout.shapes;
        const begin = bound.compute(COLLISION_INDEX_BEGIN.id);
        const table = bound.compute(COLLISION_TABLE.id);
        const params = this.params;
        frame.compute('CollisionIndexFlow.table', (pass) => {
            pass.bind.setPipeline(begin.spec);
            begin.bindTo(pass.bind, { draw: params });
            pass.dispatch.workgroups(1);
            if (shapes === 0) return;
            pass.bind.setPipeline(table.spec);
            table.bindTo(pass.bind, { draw: params });
            pass.dispatch.invocations(shapes, WORKGROUP_SIZE.value);
        });
        // Gravado: o índice parado só volta a ser refeito por evento.
        this.stale = false;
        this.written = shapes;
        const pack = bound.pipelines.get(COLLISION_INDEX_PACK.id);
        if (!this.index.gridded || pack?.role !== 'compute' || !pack.ready) return;
        const cells = this.index.table;
        this.index.grid.record(frame, undefined, (pass) => {
            pass.marker('CollisionIndexFlow.pack');
            pass.bind.setPipeline(pack.spec);
            pack.bindTo(pass.bind, { draw: params });
            pass.dispatch.invocations(cells, WORKGROUP_SIZE.value);
        });
    }

    /** Solta a escuta do barramento. */
    override dispose(): void {
        this.stopListening();
    }

    /**
     * Antes da gravação: a montagem preparada para a cena de colisão corrente (o formato, a grade) e a decisão de
     * gravar o índice neste quadro.
     */
    private prepare(ctx: Ctx): void {
        const scene = ctx.bound.slots.collision.resource as CollisionScene;
        const target = ctx.bound.slots.collision.bufferOf('index') as StorageBufferSpec | undefined;
        if (target === undefined || !scene.ready) {
            this.build = false;
            return;
        }
        if (scene.revision !== this.prepared || target !== this.target) this.dirty = true;
        if (this.dirty) this.refresh(ctx, scene, target);
        // Parado, o índice só muda por evento; com corpo dono, a cada quadro em que a física avança. Sem forma nenhuma
        // (e sem ter tido), nada a gravar: o buffer novo já diz zero formas.
        const moved = scene.hasOwners && (ctx.bound.slots.time.resource as Time).steps > 0;
        this.build = (this.stale || moved) && (scene.indexLayout.shapes > 0 || this.written > 0);
    }

    /** A montagem para a cena de colisão corrente: o formato, os parâmetros e, na grade, as fontes dela. */
    private refresh(ctx: Ctx, scene: CollisionScene, target: StorageBufferSpec): void {
        this.dirty = false;
        this.prepared = scene.revision;
        if (target !== this.target) this.written = 0;
        this.target = target;
        this.stale = true;
        const regrid = this.index.prepare(scene.indexLayout, target);
        this.params = [this.index.offset()];
        if (!this.index.gridded || (!regrid && this.packPrepared)) return;
        ctx.bind(this.index.gridSources());
        if (!this.packPrepared) ctx.prepare(COLLISION_INDEX_PACK);
        this.packPrepared = true;
    }
}
