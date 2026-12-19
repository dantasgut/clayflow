import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { AnyBufferSpec, Frame, IndirectBufferSpec } from '../../../scene/contracts/gpu';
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
import {
    slot,
    type EntitiesSlot,
    type PoolsSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import type { WgslModule } from '../../../scene/shaders/WgslModule';
import { Time } from '../../../scene/time/Time';
import type { EntityId } from '../../../scene/world/EntityId';
import { CountToArgs } from '../../gpu/compute/CountToArgs';
import { wordBuffer } from '../../gpu/compute/schemas';
import { SET_COUNT_DISPATCH_OFFSET, SetCountSchema } from '../../../scene/graph/SetCountSchema';
import { BRICK_INSERT_GROUP, brickDataLayout } from '../../gpu/shaders/bricks';
import { FogVolume } from '../../media/FogVolume';
import { COLLIDER_POOL_KEYS, CollisionScene } from '../../physics/collision/CollisionScene';
import { LCPSchema } from '../../physics/bodies/schemas/LCPSchema';
import { GasVolume } from './GasVolume';
import { GAS_TABLE_PROBES, gasBufferWords } from './schemas';
import {
    gasAdvect,
    gasContent,
    gasFog,
    gasForces,
    gasLinks,
    gasMark,
    gasObstacles,
    gasPressure,
    gasResources as R,
} from './shaders';

/** Slots do estágio do gás. */
export interface GasSlots extends SlotMap {
    /** Os volumes de gás da cena. */
    readonly volumes: EntitiesSlot;
    /** O relógio da cena (os passos da física do quadro). */
    readonly time: SingletonSlot<false>;
    /** Os colisores da cena e os corpos donos deles (T059: os obstáculos do gás). */
    readonly colliderPools: PoolsSlot;
    readonly collision: SingletonSlot<false>;
    /** O espaço de trabalho: por volume, a vizinhança dos blocos e o trabalho do passo. */
    readonly work: WorkSlot<GasWork>;
}

/** Resource de trabalho do `GasFlow`: a vizinhança dos blocos e o trabalho do passo de cada volume. */
class GasWork extends FlowWork {
    static readonly schema = new StructSchema('GasWork', {});
}

type Ctx = TransitionContext<GasSlots>;

/** O byte dos argumentos de despacho no registro `SetCount` de cada contagem (o registro 0). */
const DISPATCH = SET_COUNT_DISPATCH_OFFSET;

/** Os recursos privados que cada módulo dos programas liga (os dois pontos de entrada de um módulo ligam os mesmos). */
const STEP = [R.params, R.table, R.links, R.state, R.work] as const;
const BINDINGS = new Map<WgslModule, readonly BindingKey[]>([
    [gasMark, [R.params, R.tablePrev, R.tableLive, R.stats]],
    [gasLinks, [R.params, R.table, R.tablePrev, R.linksWrite, R.countNow, R.countAll]],
    [
        gasAdvect,
        [R.params, R.table, R.links, R.tablePrev, R.statePrev, R.state, R.sources, R.carry],
    ],
    [gasForces, STEP],
    [gasObstacles, STEP],
    [gasPressure, STEP],
    [gasContent, [R.params, R.tableLive, R.stateRead, R.links, R.work, R.stats]],
    [gasFog, [R.params, R.table, R.stateRead, R.fogGrid]],
]);

/** Os programas de um passo, na ordem (o nome, o módulo e o ponto de entrada). */
const PROGRAMS = [
    ['clear', gasMark, 'gas_clear_main'],
    ['mark', gasMark, 'gas_mark_main'],
    ['links', gasLinks, 'gas_links_main'],
    ['carryClear', gasAdvect, 'gas_carry_clear_main'],
    ['weigh', gasAdvect, 'gas_weigh_main'],
    ['advect', gasAdvect, 'gas_advect_main'],
    ['carry', gasAdvect, 'gas_carry_main'],
    ['curl', gasForces, 'gas_curl_main'],
    ['confine', gasForces, 'gas_confine_main'],
    ['forces', gasForces, 'gas_forces_main'],
    ['solid', gasObstacles, 'gas_solid_main'],
    ['faces', gasObstacles, 'gas_faces_main'],
    ['divergence', gasPressure, 'gas_divergence_main'],
    ['red', gasPressure, 'gas_relax_red_main'],
    ['black', gasPressure, 'gas_relax_black_main'],
    ['project', gasPressure, 'gas_project_main'],
    ['content', gasContent, 'gas_content_main'],
    ['fog', gasFog, 'gas_fog_main'],
] as const satisfies readonly (readonly [string, WgslModule, string])[];

type Program = (typeof PROGRAMS)[number][0];
type Kernels = Readonly<Record<Program, string>>;

/** O estado de um volume: as fatias a que os programas estão ligados e os programas de cada sentido. */
interface GasState {
    readonly gas: GasVolume;
    serial: number;
    bricks: number;
    /** As duas fatias da tabela (a ordem física de quando os programas foram ligados). */
    tables: readonly [AnyBufferSpec, AnyBufferSpec] | undefined;
    /** Os programas que gravam em cada fatia (lendo a outra). */
    kernels: readonly [Kernels, Kernels] | undefined;
    /** Os programas do passo do quadro (os da fatia que ele grava). */
    step: Kernels | undefined;
    boundKey: string;
    paramsKey: string;
    /**
     * Os voxels dos blocos alocados (os do passo e os do maior entre o passo e a fatia anterior): a contagem escrita
     * na GPU e o lugar da conversão dela em despacho (`CountToArgs`).
     */
    counts: readonly [IndirectBufferSpec, IndirectBufferSpec] | undefined;
    places: readonly [number, number];
    /** As invocações dos despachos de tamanho fixo. */
    buckets: number;
    marks: number;
    nodes: number;
    iterations: number;
}

/**
 * GasFlow — o passo dos volumes de gás (spec 047, US3, T058): para cada `GasVolume`, nos quadros em que a física
 * avança, um passo do tempo do quadro inteiro — a tabela de blocos do passo (os blocos com fumaça ou calor da fatia
 * anterior e os vizinhos), a advecção (com as fontes que as partículas depositaram), as forças (o empuxo e o
 * confinamento de vórtices), os obstáculos (os colisores da cena), a projeção (a pressão em iterações de número fixo: o
 * orçamento declarado pelo volume) e a imagem (a grade do `FogVolume` dele). A tabela e o estado ficam em canais
 * temporais de duas fatias que giram na gravação: quem lê o gás fora do passo lê sempre a fatia mais recente. Por
 * quadro só os despachos; o uniform de cada volume é escrito quando ele ou o `FogVolume` mudam.
 */
export class GasFlow extends Flow<GasSlots, 'idle'> {
    readonly type = 'GasFlow';
    /** O estado dos volumes (o passo lê o anterior e grava o do quadro) e a grade da névoa de cada um (a imagem). */
    override readonly uses: readonly FrameAccess[] = [
        // Depois do depósito das partículas: as fontes do quadro entram no passo do mesmo quadro, e a grade de um
        // volume de névoa é de um escritor só (as partículas ou o gás).
        use.resource(GasVolume, 'table', { access: 'write', after: ['ParticleDepositFlow'] }),
        use.resource(GasVolume, 'state', { access: 'write', after: ['ParticleDepositFlow'] }),
        use.resource(GasVolume, 'sources', { access: 'write', after: ['ParticleDepositFlow'] }),
        use.resource(FogVolume, 'grid', { access: 'write', after: ['ParticleDepositFlow'] }),
        use.resource(GasVolume, 'params'),
        use.resource(GasVolume, 'stats', { access: 'write' }),
    ];
    readonly slots: GasSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly work: WorkContext;
    private readonly states = new Map<EntityId, GasState>();
    /** Os volumes prontos, na ordem dos despachos do quadro. */
    private plan: GasState[] = [];
    private serial = 0;
    private dirty = true;
    /** A contagem dos voxels de cada volume → os argumentos dos despachos do passo dele. */
    private readonly toArgs: CountToArgs;
    private readonly ids = new WeakMap<object, number>();
    private nextId = 1;
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        const work = new GasWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            volumes: slot.entities({ all: [GasVolume] }),
            time: slot.singleton(Time.schema),
            colliderPools: slot.pools([...COLLIDER_POOL_KEYS, LCPSchema.name], { access: 'read' }),
            collision: slot.singleton(CollisionScene.schema),
            work: slot.work(() => work),
        };
        this.toArgs = new CountToArgs(this.work, { discriminator: 'gas' });
        const part: WorkPart = { descriptors: () => this.descriptors() };
        work.use(part);
        const mark = (): void => {
            this.dirty = true;
        };
        this.offs = [
            ctx.events.on('resourceAllocated', mark),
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

    /** O passo do quadro de cada volume: um passe por etapa (o tempo de cada uma é medido pelo nome do passe). */
    dispatch(frame: Frame, bound: BoundFlow<GasSlots>): void {
        if (this.plan.length === 0 || (bound.slots.time.resource as Time).steps === 0) return;
        const pipelines = this.work.work.pipelines;
        const W = WORKGROUP_SIZE.value;
        frame.compute('GasFlow.table', (pass) => {
            for (const s of this.plan) {
                s.step = this.begin(s);
                if (s.step === undefined || s.counts === undefined) continue;
                pipelines.use(pass.bind, s.step.clear);
                pass.dispatch.invocations(s.buckets, W);
                pipelines.use(pass.bind, s.step.mark);
                pass.dispatch.invocations(s.marks, BRICK_INSERT_GROUP);
                pipelines.use(pass.bind, s.step.links);
                pass.dispatch.invocations(s.marks, W);
                // Os voxels alocados, escritos pela vizinhança → os despachos dos passes seguintes.
                this.toArgs.recordFixedIn(pass, s.places[0]);
                this.toArgs.recordFixedIn(pass, s.places[1]);
            }
        });
        frame.compute('GasFlow.advect', (pass) => {
            for (const s of this.plan) {
                if (s.step === undefined || s.counts === undefined) continue;
                pipelines.use(pass.bind, s.step.carryClear);
                pass.dispatch.workgroupsIndirect(s.counts[1], DISPATCH);
                pipelines.use(pass.bind, s.step.weigh);
                pass.dispatch.workgroupsIndirect(s.counts[1], DISPATCH);
                pipelines.use(pass.bind, s.step.advect);
                pass.dispatch.workgroupsIndirect(s.counts[1], DISPATCH);
                pipelines.use(pass.bind, s.step.carry);
                pass.dispatch.workgroupsIndirect(s.counts[1], DISPATCH);
            }
        });
        frame.compute('GasFlow.forces', (pass) => {
            for (const s of this.plan) {
                if (s.step === undefined || s.counts === undefined) continue;
                pipelines.use(pass.bind, s.step.curl);
                pass.dispatch.workgroupsIndirect(s.counts[0], DISPATCH);
                pipelines.use(pass.bind, s.step.confine);
                pass.dispatch.workgroupsIndirect(s.counts[0], DISPATCH);
                pipelines.use(pass.bind, s.step.forces);
                pass.dispatch.workgroupsIndirect(s.counts[0], DISPATCH);
            }
        });
        frame.compute('GasFlow.obstacles', (pass) => {
            for (const s of this.plan) {
                if (s.step === undefined || s.counts === undefined) continue;
                pipelines.use(pass.bind, s.step.solid);
                pass.dispatch.workgroupsIndirect(s.counts[0], DISPATCH);
                pipelines.use(pass.bind, s.step.faces);
                pass.dispatch.workgroupsIndirect(s.counts[0], DISPATCH);
            }
        });
        frame.compute('GasFlow.pressure', (pass) => {
            for (const s of this.plan) {
                if (s.step === undefined || s.counts === undefined) continue;
                pipelines.use(pass.bind, s.step.divergence);
                pass.dispatch.workgroupsIndirect(s.counts[0], DISPATCH);
                for (let k = 0; k < s.iterations; k++) {
                    pipelines.use(pass.bind, s.step.red);
                    pass.dispatch.workgroupsIndirect(s.counts[0], DISPATCH);
                    pipelines.use(pass.bind, s.step.black);
                    pass.dispatch.workgroupsIndirect(s.counts[0], DISPATCH);
                }
                pipelines.use(pass.bind, s.step.project);
                pass.dispatch.workgroupsIndirect(s.counts[0], DISPATCH);
            }
        });
        frame.compute('GasFlow.image', (pass) => {
            for (const s of this.plan) {
                if (s.step === undefined || s.counts === undefined) continue;
                pipelines.use(pass.bind, s.step.content);
                pass.dispatch.workgroupsIndirect(s.counts[0], DISPATCH);
                pipelines.use(pass.bind, s.step.fog);
                pass.dispatch.invocations(s.nodes, W);
            }
        });
    }

    override dispose(): void {
        for (const off of this.offs) off();
        this.toArgs.destroy();
    }

    /**
     * Começa o passo de um volume: os canais giram (a fatia mais recente vira a anterior) e os programas são os da
     * fatia que o passo grava; `undefined` se algum ainda compila ou as fatias não são as ligadas (o volume espera).
     */
    private begin(s: GasState): Kernels | undefined {
        if (s.kernels === undefined || s.tables === undefined || s.counts === undefined)
            return undefined;
        if (!this.toArgs.fixedReady(s.places[0]) || !this.toArgs.fixedReady(s.places[1]))
            return undefined;
        const pipelines = this.work.work.pipelines;
        for (const kernels of s.kernels)
            for (const [name] of PROGRAMS)
                if (pipelines.compute(kernels[name]) === undefined) return undefined;
        this.resources.markWritten(s.gas, 'table');
        this.resources.markWritten(s.gas, 'state');
        const current = this.resources.channelOf(s.gas, 'table')?.buffer(0);
        if (current === s.tables[0]) return s.kernels[0];
        if (current === s.tables[1]) return s.kernels[1];
        return undefined;
    }

    private descriptors(): readonly GPUDescriptor[] {
        const out: GPUDescriptor[] = [];
        for (const [entity, s] of this.states) {
            const words = gasBufferWords(s.gas.capacity);
            const p = this.prefix(entity, s);
            out.push(
                wordBuffer(`${p}:links`, words.links * 4),
                wordBuffer(`${p}:work`, words.work * 4),
                {
                    id: `${p}:now`,
                    role: 'indirect',
                    schema: SetCountSchema,
                    count: 1,
                    upload: 'never',
                },
                {
                    id: `${p}:all`,
                    role: 'indirect',
                    schema: SetCountSchema,
                    count: 1,
                    upload: 'never',
                },
            );
        }
        return out;
    }

    /**
     * Os volumes da cena (por evento): os que saíram soltam os programas; o trabalho é refeito quando a capacidade
     * muda; o uniform é escrito quando o volume ou a névoa dele mudam; os programas são religados quando algum buffer
     * muda. O plano do quadro só tem os volumes completos.
     */
    private sync(ctx: Ctx): void {
        if (!this.dirty) return;
        this.dirty = false;
        const entries = ctx.bound.slots.volumes.entries;
        const keep = new Set(entries.map((e) => e.entityId));
        let reshaped = false;
        for (const [entity, s] of this.states) {
            if (keep.has(entity)) continue;
            this.release(s);
            this.states.delete(entity);
            reshaped = true;
        }
        for (const entry of entries) {
            const gas = entry.get(GasVolume);
            let s = this.states.get(entry.entityId);
            if (s === undefined) {
                s = {
                    gas,
                    serial: 0,
                    bricks: 0,
                    tables: undefined,
                    kernels: undefined,
                    step: undefined,
                    boundKey: '',
                    paramsKey: '',
                    counts: undefined,
                    places: [0, 0],
                    buckets: 0,
                    marks: 0,
                    nodes: 0,
                    iterations: 0,
                };
                this.states.set(entry.entityId, s);
            }
            if (gas.capacity.bricks !== s.bricks) {
                this.release(s);
                s.bricks = gas.capacity.bricks;
                s.serial = this.serial++;
                s.boundKey = '';
                reshaped = true;
            }
        }
        if (reshaped) this.work.work.refresh();
        const plan: GasState[] = [];
        for (const entry of entries) {
            const s = this.states.get(entry.entityId)!;
            if (this.bind(entry.entityId, s)) plan.push(s);
            // O que falta (um buffer que a C2 aloca depois do pedido) é conferido de novo.
            else this.dirty = true;
        }
        this.plan = plan;
    }

    /** Escreve o uniform do volume e liga os programas dele; `false` enquanto falta alguma coisa. */
    private bind(entity: EntityId, s: GasState): boolean {
        const gas = s.gas;
        const fog = gas.volume;
        this.writeParams(gas);
        const p = this.prefix(entity, s);
        const params = this.resources.bufferOf(gas, 'params');
        const tables = this.resources.channelOf(gas, 'table');
        const states = this.resources.channelOf(gas, 'state');
        const deposits = this.resources.bufferOf(gas, 'sources');
        const links = this.resources.bufferOf(this.work.work, `${p}:links`);
        const work = this.resources.bufferOf(this.work.work, `${p}:work`);
        const grid = this.resources.bufferOf(fog, 'grid');
        const stats = this.resources.bufferOf(gas, 'stats');
        const now = this.resources.bufferOf(this.work.work, `${p}:now`);
        const all = this.resources.bufferOf(this.work.work, `${p}:all`);
        const t = [tables?.buffer(0), tables?.buffer(1)];
        const q = [states?.buffer(0), states?.buffer(1)];
        if (
            params === undefined
            || t[0]?.subkind !== 'storage'
            || t[1]?.subkind !== 'storage'
            || q[0]?.subkind !== 'storage'
            || q[1]?.subkind !== 'storage'
            || deposits?.subkind !== 'storage'
            || links?.subkind !== 'storage'
            || work?.subkind !== 'storage'
            || grid?.subkind !== 'storage'
            || stats?.subkind !== 'storage'
            || now?.subkind !== 'indirect'
            || all?.subkind !== 'indirect'
        )
            return false;
        const d = gas.data;
        const size = fog.data.gridSize;
        s.buckets = gas.capacity.table + 1;
        s.marks = s.bricks * 27;
        s.nodes = size[0]! * size[1]! * size[2]!;
        s.iterations = d.iterations;
        // As duas fatias de cada canal trocam de lugar a cada quadro: a chave não depende da ordem delas (os programas
        // são feitos para as duas ordens, e o passo escolhe pela fatia corrente).
        const pair = (a: object, b: object): string =>
            [this.idOf(a), this.idOf(b)].sort((x, y) => x - y).join('+');
        const boundKey = [
            this.idOf(params),
            pair(t[0], t[1]),
            pair(q[0], q[1]),
            ...[deposits, links, work, grid, stats, now, all].map((o) => this.idOf(o)),
        ].join(':');
        if (boundKey === s.boundKey && s.kernels !== undefined) return true;
        this.release(s);
        const tableSlices = [t[0], t[1]] as const;
        const stateSlices = [q[0], q[1]] as const;
        const pipelines = this.work.work.pipelines;
        const kernels = (k: 0 | 1): Kernels => {
            const sources = new Map<BindingKey, BindingSource>([
                [R.params, params as BindingSource],
                [R.table, tableSlices[k]],
                [R.tableLive, tableSlices[k]],
                [R.tablePrev, tableSlices[1 - k]!],
                [R.state, stateSlices[k]],
                [R.stateRead, stateSlices[k]],
                [R.statePrev, stateSlices[1 - k]!],
                [R.sources, deposits],
                [R.links, links],
                [R.linksWrite, links],
                [R.work, work],
                [R.carry, work],
                [R.fogGrid, grid],
                [R.stats, stats],
                [R.countNow, now],
                [R.countAll, all],
            ]);
            const out: Partial<Record<Program, string>> = {};
            for (const [name, shader, entryPoint] of PROGRAMS)
                out[name] = pipelines.kernel({
                    discriminator: `${p}:${name}${k}`,
                    shader,
                    entryPoint,
                    bindings: new Map<BindingKey, BindingSource>(
                        BINDINGS.get(shader)!.map((key) => [key, sources.get(key)!]),
                    ),
                });
            return out as Kernels;
        };
        s.tables = tableSlices;
        s.counts = [now, all];
        // Grupos de `WORKGROUP_SIZE` invocações, uma por voxel.
        s.places = [
            this.toArgs.prepareFixed({
                counts: now,
                index: 0,
                workgroupSize: WORKGROUP_SIZE.value,
            }),
            this.toArgs.prepareFixed({
                counts: all,
                index: 0,
                workgroupSize: WORKGROUP_SIZE.value,
            }),
        ];
        s.kernels = [kernels(0), kernels(1)];
        s.boundKey = boundKey;
        return true;
    }

    /** O uniform do volume: a caixa da névoa dele em voxels, as capacidades e a física. Escrito só quando muda. */
    private writeParams(gas: GasVolume): void {
        const d = gas.data;
        const fog = gas.volume.data;
        const local = [0, 0, 0, 0];
        const block = [0, 0, 0, 0];
        splitPosition(
            [
                fog.center[0]! - fog.extent[0]!,
                fog.center[1]! - fog.extent[1]!,
                fog.center[2]! - fog.extent[2]!,
            ],
            local,
            block,
        );
        const params = {
            block: [block[0]!, block[1]!, block[2]!, 0],
            origin: [local[0]!, local[1]!, local[2]!, d.voxel],
            size: [d.size[0]!, d.size[1]!, d.size[2]!, d.bricks],
            table: [d.table - 1, GAS_TABLE_PROBES, brickDataLayout(gas.capacity).bricks, 0],
            lift: [...d.up.map((c) => c * d.buoyancy), d.ambient],
            fall: [...d.up.map((c) => -c * d.weight), d.vorticity],
            rates: [d.dissipation, d.cooling, d.thresholdDensity, d.thresholdTemperature],
            solve: [d.relaxation, 0, 0, 0],
            fog: [fog.gridSize[0]!, fog.gridSize[1]!, fog.gridSize[2]!, fog.gridWords],
        };
        const key = JSON.stringify(params);
        const s = this.keys.get(gas);
        if (s === key) return;
        this.keys.set(gas, key);
        gas.data.params = [params];
    }

    private readonly keys = new WeakMap<GasVolume, string>();

    private release(s: GasState): void {
        for (const kernels of s.kernels ?? [])
            for (const [name] of PROGRAMS) this.work.work.pipelines.release(kernels[name]);
        s.kernels = undefined;
        s.tables = undefined;
        s.counts = undefined;
        s.step = undefined;
    }

    private prefix(entity: EntityId, s: GasState): string {
        return `gas:${entity}:${s.serial}`;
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
