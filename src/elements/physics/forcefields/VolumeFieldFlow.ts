import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { AnyBufferSpec, Frame } from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { splitPosition } from '../../../scene/descriptors/blockPosition';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import type {
    BindingKey,
    BindingSource,
    BoundFlow,
    TransitionContext,
} from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { FlowWork, type WorkContext, type WorkPart } from '../../../scene/flows/FlowWork';
import { slot, type EntitiesSlot, type SlotMap, type WorkSlot } from '../../../scene/flows/slots';
import type { EntityId } from '../../../scene/world/EntityId';
import { wordBuffer } from '../../gpu/compute/schemas';
import { FogVolume } from '../../media/FogVolume';
import { volumeFieldCopy, volumeFieldCopyResources as R } from './shaders';
import { VolumeField, VolumeFieldGridSchema } from './VolumeField';

/** Slots do estágio dos campos de volume. */
export interface VolumeFieldSlots extends SlotMap {
    /** Os campos de volume da cena. */
    readonly fields: EntitiesSlot;
    /** O espaço de trabalho: as palavras de cada cópia. */
    readonly work: WorkSlot<VolumeFieldWork>;
}

/** Resource de trabalho do `VolumeFieldFlow`: as palavras da cópia de cada campo. */
class VolumeFieldWork extends FlowWork {
    static readonly schema = new StructSchema('VolumeFieldWork', {});
}

type Ctx = TransitionContext<VolumeFieldSlots>;

/** O estado de um campo: as palavras da cópia e o kernel ligado. */
interface FieldState {
    serial: number;
    kernel: string | undefined;
    boundKey: string;
    wordsKey: string;
    nodes: number;
}

/**
 * VolumeFieldFlow — a grade dos campos de volume (spec 047, T050): para cada `VolumeField`, a cada quadro, um despacho
 * por nó copia a grade do `FogVolume` dele (a densidade e a temperatura) para o pool que a função do campo lê em todos
 * os solvers. Roda no começo da física, antes de quem reescreve a grade do volume no quadro (o depósito das
 * partículas): o campo vê a grade do quadro anterior, e o ciclo partículas → volume → força não vira ciclo na ordem do
 * quadro. O lugar da grade no pool e a caixa do volume vão aos parâmetros da função quando mudam.
 */
export class VolumeFieldFlow extends Flow<VolumeFieldSlots, 'idle'> {
    readonly type = 'VolumeFieldFlow';
    /** A grade dos volumes, a do quadro anterior (antes de quem a escreve), e o pool dos campos, que o estágio escreve. */
    override readonly uses: readonly FrameAccess[] = [
        use.resource(FogVolume, 'grid', { previous: true }),
        use.pool(VolumeFieldGridSchema.name, { access: 'write' }),
    ];
    readonly slots: VolumeFieldSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly work: WorkContext;
    private readonly states = new Map<EntityId, FieldState>();
    /** Os campos prontos, na ordem dos despachos do quadro. */
    private plan: FieldState[] = [];
    private serial = 0;
    private dirty = true;
    private readonly ids = new WeakMap<object, number>();
    private nextId = 1;
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        const work = new VolumeFieldWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            fields: slot.entities({ all: [VolumeField] }),
            work: slot.work(() => work),
        };
        const part: WorkPart = { descriptors: () => this.descriptors() };
        work.use(part);
        const mark = (): void => {
            this.dirty = true;
        };
        this.offs = [
            ctx.events.on('resourceAllocated', mark),
            ctx.events.on('poolCreated', mark),
            ctx.events.on('resourceReady', mark),
            ctx.events.on('entitiesRecomposed', mark),
        ];
        this.transitions = {
            '*': {
                slotsResolved: { to: 'idle', run: mark },
                slotChanged: { to: 'idle', run: mark },
                slotLost: 'ignore',
                poolReallocated: { to: 'idle', run: mark },
                entitiesChanged: { to: 'idle', run: mark },
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.sync(c);
                    },
                },
            },
        };
    }

    /** As cópias do quadro, num passe só. */
    dispatch(frame: Frame, _bound: BoundFlow<VolumeFieldSlots>): void {
        if (this.plan.length === 0) return;
        const pipelines = this.work.work.pipelines;
        frame.compute('VolumeFieldFlow', (pass) => {
            for (const s of this.plan) {
                if (s.kernel === undefined || pipelines.compute(s.kernel) === undefined) continue;
                pipelines.use(pass.bind, s.kernel);
                pass.dispatch.invocations(s.nodes, WORKGROUP_SIZE.value);
            }
        });
    }

    override dispose(): void {
        for (const off of this.offs) off();
    }

    private descriptors(): readonly GPUDescriptor[] {
        const out: GPUDescriptor[] = [];
        for (const [entity, s] of this.states)
            out.push(wordBuffer(`${this.prefix(entity, s)}:body`, 16));
        return out;
    }

    /**
     * Os campos da cena (por evento): os que saíram soltam o kernel; as palavras da cópia e os parâmetros da função (o
     * lugar da grade no pool, a caixa do volume) são escritos quando mudam; o kernel é refeito quando a grade do volume
     * ou as palavras mudam de buffer.
     */
    private sync(ctx: Ctx): void {
        if (!this.dirty) return;
        this.dirty = false;
        const entries = ctx.bound.slots.fields.entries;
        const keep = new Set(entries.map((e) => e.entityId));
        let reshaped = false;
        for (const [entity, s] of this.states) {
            if (keep.has(entity)) continue;
            this.release(s);
            this.states.delete(entity);
            reshaped = true;
        }
        for (const entry of entries)
            if (!this.states.has(entry.entityId)) {
                this.states.set(entry.entityId, {
                    serial: this.serial++,
                    kernel: undefined,
                    boundKey: '',
                    wordsKey: '',
                    nodes: 0,
                });
                reshaped = true;
            }
        if (reshaped) this.work.work.refresh();
        const plan: FieldState[] = [];
        for (const entry of entries) {
            const s = this.states.get(entry.entityId)!;
            if (this.bind(entry.entityId, entry.get(VolumeField), s)) plan.push(s);
            // O que falta (um buffer que a C2 aloca depois do pedido) é conferido de novo.
            else this.dirty = true;
        }
        this.plan = plan;
    }

    /** Escreve as palavras e os parâmetros do campo e liga a cópia dele; `false` enquanto falta alguma coisa. */
    private bind(entity: EntityId, field: VolumeField, s: FieldState): boolean {
        const fog = field.volume;
        const body = this.buffer(`${this.prefix(entity, s)}:body`);
        const grid = this.resources.bufferOf(fog, 'grid');
        const range = this.resources.poolRangeOf(VolumeFieldGridSchema.name, entity);
        if (body === undefined || grid?.subkind !== 'storage' || range === undefined) return false;
        const nodes = field.nodes;
        const words = [range.first, nodes, fog.data.gridWords, 0];
        const local = [0, 0, 0, 0];
        const block = [0, 0, 0, 0];
        splitPosition(fog.data.center, local, block);
        const wordsKey = [
            ...words,
            ...local,
            ...block,
            ...fog.data.extent,
            ...fog.data.gridSize,
        ].join(':');
        if (wordsKey !== s.wordsKey) {
            this.resources.writeNow(
                this.work.work,
                `${this.prefix(entity, s)}:body`,
                new Uint32Array(words),
            );
            // Os parâmetros da função: o lugar da grade no pool e a caixa do volume (enviados no quadro seguinte).
            const v = field.values;
            v.first = range.first;
            v.size = fog.data.gridSize.slice(0, 3);
            v.block = block.slice(0, 3);
            v.center = local.slice(0, 3);
            v.extent = fog.data.extent.slice(0, 3);
            v.ready = 1;
            s.wordsKey = wordsKey;
        }
        s.nodes = nodes;
        const boundKey = [body, grid].map((o) => this.idOf(o)).join(':');
        if (boundKey === s.boundKey && s.kernel !== undefined) return true;
        this.release(s);
        s.kernel = this.work.work.pipelines.kernel({
            discriminator: `${this.prefix(entity, s)}:copy`,
            shader: volumeFieldCopy,
            entryPoint: 'volume_field_copy_main',
            bindings: new Map<BindingKey, BindingSource>([
                [R.body, body as BindingSource],
                [R.source, grid],
            ]),
        });
        s.boundKey = boundKey;
        return true;
    }

    private release(s: FieldState): void {
        if (s.kernel !== undefined) this.work.work.pipelines.release(s.kernel);
        s.kernel = undefined;
    }

    private prefix(entity: EntityId, s: FieldState): string {
        return `volume_field:${entity}:${s.serial}`;
    }

    private buffer(id: string): AnyBufferSpec | undefined {
        return this.resources.bufferOf(this.work.work, id);
    }

    private idOf(o: object): number {
        let id = this.ids.get(o);
        if (id === undefined) {
            id = this.nextId++;
            this.ids.set(o, id);
        }
        return id;
    }
}
