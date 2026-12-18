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
import { GasVolume } from '../../particles/gas/GasVolume';
import { gasResources } from '../../particles/gas/shaders';
import { GasField, GasFieldGridSchema } from './GasField';
import { gasFieldCopy, volumeFieldCopy, volumeFieldCopyResources as R } from './shaders';
import { VolumeField, VolumeFieldGridSchema } from './VolumeField';

/** Slots do estágio dos campos de volume. */
export interface VolumeFieldSlots extends SlotMap {
    /** Os campos de volume da cena. */
    readonly fields: EntitiesSlot;
    /** Os campos de gás da cena (spec 047, T061). */
    readonly gasFields: EntitiesSlot;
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
    /** O volume de gás lido (`undefined` no campo de um volume de névoa). */
    gas: GasVolume | undefined;
    /** As duas fatias da tabela do gás e a cópia ligada a cada uma (a mais recente muda a cada passo dele). */
    tables: readonly [AnyBufferSpec, AnyBufferSpec] | undefined;
    kernels: readonly [string, string] | undefined;
    kernel: string | undefined;
    boundKey: string;
    wordsKey: string;
    nodes: number;
}

/**
 * VolumeFieldFlow — a grade dos campos de volume (spec 047, T050): para cada `VolumeField`, a cada quadro, um despacho
 * por nó copia a grade do `FogVolume` dele (a densidade e a temperatura) para o pool que a função do campo lê em todos
 * os solvers; e, para cada `GasField` (T061), a velocidade do `GasVolume` dele, amostrada do estado do passo anterior. Roda no começo da física, antes de quem reescreve a grade do volume no quadro (o depósito das
 * partículas): o campo vê a grade do quadro anterior, e o ciclo partículas → volume → força não vira ciclo na ordem do
 * quadro. O lugar da grade no pool e a caixa do volume vão aos parâmetros da função quando mudam.
 */
export class VolumeFieldFlow extends Flow<VolumeFieldSlots, 'idle'> {
    readonly type = 'VolumeFieldFlow';
    /** A grade dos volumes, a do quadro anterior (antes de quem a escreve), e o pool dos campos, que o estágio escreve. */
    override readonly uses: readonly FrameAccess[] = [
        use.resource(FogVolume, 'grid', { previous: true }),
        // O estado dos volumes de gás (T061): o do passo anterior, antes de o gás avançar no quadro.
        use.resource(GasVolume, 'table', { previous: true }),
        use.resource(GasVolume, 'state', { previous: true }),
        use.resource(GasVolume, 'params'),
        use.pool(GasFieldGridSchema.name, { access: 'write' }),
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
            gasFields: slot.entities({ all: [GasField] }),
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
                const kernel = s.gas === undefined ? s.kernel : this.gasKernel(s, s.gas);
                if (kernel === undefined || pipelines.compute(kernel) === undefined) continue;
                pipelines.use(pass.bind, kernel);
                pass.dispatch.invocations(s.nodes, WORKGROUP_SIZE.value);
            }
        });
    }

    /** A cópia ligada à fatia mais recente do gás (a que ele gravou no último passo). */
    private gasKernel(s: FieldState, gas: GasVolume): string | undefined {
        if (s.kernels === undefined || s.tables === undefined) return undefined;
        const current = this.resources.channelOf(gas, 'table')?.buffer(0);
        if (current === s.tables[0]) return s.kernels[0];
        if (current === s.tables[1]) return s.kernels[1];
        return undefined;
    }

    override dispose(): void {
        for (const off of this.offs) off();
    }

    private descriptors(): readonly GPUDescriptor[] {
        const out: GPUDescriptor[] = [];
        for (const [entity, s] of this.states)
            out.push(wordBuffer(`${this.prefix(entity, s)}:body`, 32));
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
        const entries = [
            ...ctx.bound.slots.fields.entries.map((e) => ({
                entityId: e.entityId,
                field: e.get(VolumeField) as VolumeField | GasField,
            })),
            ...ctx.bound.slots.gasFields.entries.map((e) => ({
                entityId: e.entityId,
                field: e.get(GasField) as VolumeField | GasField,
            })),
        ];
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
                    gas: entry.field instanceof GasField ? entry.field.gas : undefined,
                    tables: undefined,
                    kernels: undefined,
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
            const bound =
                entry.field instanceof GasField
                    ? this.bindGas(entry.entityId, entry.field, s)
                    : this.bind(entry.entityId, entry.field, s);
            if (bound) plan.push(s);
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

    /**
     * O campo de um volume de gás: as palavras da cópia (o lugar da grade no pool e os nós dela), os parâmetros da
     * função (a caixa do gás) e a cópia ligada a cada uma das duas fatias do gás.
     */
    private bindGas(entity: EntityId, field: GasField, s: FieldState): boolean {
        const gas = field.gas;
        const fog = gas.volume;
        const body = this.buffer(`${this.prefix(entity, s)}:body`);
        const params = this.resources.bufferOf(gas, 'params');
        const tables = this.resources.channelOf(gas, 'table');
        const states = this.resources.channelOf(gas, 'state');
        const t = [tables?.buffer(0), tables?.buffer(1)];
        const q = [states?.buffer(0), states?.buffer(1)];
        const range = this.resources.poolRangeOf(GasFieldGridSchema.name, entity);
        if (
            body === undefined
            || params === undefined
            || t[0]?.subkind !== 'storage'
            || t[1]?.subkind !== 'storage'
            || q[0]?.subkind !== 'storage'
            || q[1]?.subkind !== 'storage'
            || range === undefined
        )
            return false;
        const words = [range.first, field.nodes, ...field.size];
        const local = [0, 0, 0, 0];
        const block = [0, 0, 0, 0];
        splitPosition(fog.data.center, local, block);
        const wordsKey = [...words, ...local, ...block, ...fog.data.extent].join(':');
        if (wordsKey !== s.wordsKey) {
            this.resources.writeNow(
                this.work.work,
                `${this.prefix(entity, s)}:body`,
                new Uint32Array(words),
            );
            const v = field.values;
            v.first = range.first;
            v.size = [...field.size];
            v.block = block.slice(0, 3);
            v.center = local.slice(0, 3);
            v.extent = fog.data.extent.slice(0, 3);
            v.ready = 1;
            s.wordsKey = wordsKey;
        }
        s.nodes = field.nodes;
        const boundKey = [body, params, t[0], t[1], q[0], q[1]].map((o) => this.idOf(o)).join(':');
        if (boundKey === s.boundKey && s.kernels !== undefined) return true;
        this.release(s);
        const tableSlices = [t[0], t[1]] as const;
        const stateSlices = [q[0], q[1]] as const;
        const copy = (k: 0 | 1): string =>
            this.work.work.pipelines.kernel({
                discriminator: `${this.prefix(entity, s)}:gas${k}`,
                shader: gasFieldCopy,
                entryPoint: 'gas_field_copy_main',
                bindings: new Map<BindingKey, BindingSource>([
                    [R.body, body as BindingSource],
                    [gasResources.params, params as BindingSource],
                    [gasResources.table, tableSlices[k]],
                    [gasResources.stateRead, stateSlices[k]],
                ]),
            });
        s.tables = tableSlices;
        s.kernels = [copy(0), copy(1)];
        s.boundKey = boundKey;
        return true;
    }

    private release(s: FieldState): void {
        if (s.kernel !== undefined) this.work.work.pipelines.release(s.kernel);
        s.kernel = undefined;
        for (const k of s.kernels ?? []) this.work.work.pipelines.release(k);
        s.kernels = undefined;
        s.tables = undefined;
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
