import { BuoyancyField } from '../forcefields/BuoyancyField';
import { DragField } from '../forcefields/DragField';
import { GravityField } from '../forcefields/GravityField';
import { VortexField } from '../forcefields/VortexField';
import { WindField } from '../forcefields/WindField';
import { ParticleBody } from '../bodies/ParticleBody';
import { ForceField } from '../forcefields/ForceField';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
import type { Frame } from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import { FlowWork, type WorkPart } from '../../../scene/flows/FlowWork';
import type { BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import {
    slot,
    type ChannelSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { Time } from '../../../scene/time/Time';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { wordBuffer } from '../../gpu/compute/schemas';
import { BodyRecordSchema } from '../bodies/schemas/BodyRecordSchema';
import { FEMSchema } from '../bodies/schemas/FEMSchema';
import { MPMSoftSchema } from '../bodies/schemas/MPMSoftSchema';
import { XPBDSoftSchema } from '../bodies/schemas/XPBDSoftSchema';
import { SPHSchema } from '../bodies/schemas/SPHSchema';
import { PBFSchema } from '../bodies/schemas/PBFSchema';
import { MPMFluidSchema } from '../bodies/schemas/MPMFluidSchema';
import { ParticlePhysics } from '../ParticlePhysics';
import type { World } from '../../../scene/world/World';
import { BodySleepParamsSchema, bodySleep, bodySleepSlots, sleepMark } from './shaders';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { RigidBody } from '../bodies/RigidBody';

/**
 * Os pools que o sono olha, pelo slot de cada um: os dos corpos moles, os dos fluidos (C29) e o dos corpos rígidos (o
 * mesmo limiar e a mesma marca; a ilha do solver junta o sono dos corpos que se tocam).
 */
const POOLS = Object.freeze({
    xpbd: XPBDSoftSchema,
    fem: FEMSchema,
    mpm: MPMSoftSchema,
    sph: SPHSchema,
    pbf: PBFSchema,
    mpmFluid: MPMFluidSchema,
    rigid: LCPSchema,
} as const);
/** Os pools da grade do MPM: a partícula parada carrega a gravidade de um subpasso (a folga da marca, C29). */
const GRID_POOLS: ReadonlySet<string> = new Set(['mpm', 'mpmFluid']);
type PoolName = keyof typeof POOLS;
const POOL_NAMES = Object.keys(POOLS) as PoolName[];

interface BodySleepSlots extends SlotMap {
    /** Os registros dos corpos de partículas (o estágio fica pendente sem nenhum). */
    readonly records: PoolSlot<false>;
    readonly time: SingletonSlot<false>;
    /** As partículas de cada pool (cada marca existe com o pool dela). */
    readonly xpbd: PoolSlot<true>;
    readonly fem: PoolSlot<true>;
    readonly mpm: PoolSlot<true>;
    readonly sph: PoolSlot<true>;
    readonly pbf: PoolSlot<true>;
    readonly mpmFluid: PoolSlot<true>;
    readonly rigid: PoolSlot<true>;
    /** A gravidade da cena (a folga da marca do MPM, C29). */
    readonly gravity: SingletonSlot<true>;
    /** O estado do sono (o canal do pool `BodySleep`). */
    readonly sleep: ChannelSlot<false>;
    readonly work: WorkSlot;
}

type Ctx = TransitionContext<BodySleepSlots>;

/** Resource de trabalho do `BodySleepFlow`: a marca de movimento por registro e os parâmetros. */
class BodySleepWork extends FlowWork {
    static readonly schema = new StructSchema('BodySleepWork', {});
}

const compute = (
    id: string,
    shader: PipelineDescriptor['shader'],
    entry: string,
): PipelineDescriptor => ({
    id,
    role: 'compute',
    shader,
    entryPoints: [entry],
});
const CLEAR = compute('body_sleep_clear', bodySleep, 'body_sleep_clear_main');
const DECIDE = compute('body_sleep_decide', bodySleep, 'body_sleep_decide_main');
const MARK: Readonly<Record<PoolName, PipelineDescriptor>> = Object.freeze(
    Object.fromEntries(
        POOL_NAMES.map((name) => [
            name,
            compute(
                `body_sleep_mark_${name}`,
                sleepMark(
                    POOLS[name],
                    name,
                    name === 'rigid',
                    // O MPM sólido: a marca do escoamento plástico do G2P (spec 045, T085).
                    name === 'mpm' ? 'p.C_col0.w != 0.0' : 'false',
                ),
                name === 'rigid' ? 'body_sleep_mark_rigid_main' : 'body_sleep_mark_main',
            ),
        ]),
    ) as Record<PoolName, PipelineDescriptor>,
);
/** A região dos parâmetros das passadas por registro; as dos pools vêm depois, na ordem de `POOL_NAMES`. */
const RECORDS_REGION = 0;

/** Os campos de força: um deles enviado acorda todos os corpos (T048). */
const FORCE_FIELDS = [GravityField, WindField, VortexField, DragField, BuoyancyField] as const;

/**
 * BodySleepFlow — o sono dos corpos de partículas e dos rígidos (spec 045, T047; R6). Na fase `physics`, depois dos solvers: limpa a
 * marca de movimento de cada registro de corpo, marca os corpos com alguma partícula acima da velocidade de sono (uma
 * passada por pool presente) e decide por registro, na fatia atual do canal `BodySleep` a partir da anterior: o tempo
 * parado cresce, passado o tempo de sono o corpo dorme; o pedido novo do autor (`BodyRecord.sleep_request`) acorda ou
 * adormece já. Os solvers leem a fatia mais recente e não avançam o corpo que dorme. Nada lido na CPU por quadro.
 */
export class BodySleepFlow extends Flow<BodySleepSlots, 'idle'> implements WorkPart {
    readonly type = 'BodySleepFlow';
    private readonly work = new BodySleepWork();
    readonly slots: BodySleepSlots = {
        records: slot.pool(BodyRecordSchema.name),
        time: slot.singleton(Time.schema),
        xpbd: slot.pool(XPBDSoftSchema.name, { optional: true }),
        fem: slot.pool(FEMSchema.name, { optional: true }),
        mpm: slot.pool(MPMSoftSchema.name, { optional: true }),
        sph: slot.pool(SPHSchema.name, { optional: true }),
        pbf: slot.pool(PBFSchema.name, { optional: true }),
        mpmFluid: slot.pool(MPMFluidSchema.name, { optional: true }),
        rigid: slot.pool(LCPSchema.name, { optional: true }),
        gravity: slot.singleton(GravityField.schema, { optional: true }),
        ...bodySleepSlots,
        work: slot.work(() => this.work),
    };
    override readonly pipelines: readonly PipelineDescriptor[] = [CLEAR, DECIDE];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly params: PerStepUniforms;
    /** As marcas de pool preparadas (pelo pool presente na cena). */
    private readonly marks = new Set<PoolName>();
    /** Registros que a marca de movimento comporta (potência de dois). */
    private capacity = 0;
    private steps = 0;
    /** Os corpos da cena que dormem, pelos eventos de entrada e saída (o acordar por força e por edição). */
    private readonly bodies = new Set<ParticleBody | RigidBody>();
    /** As marcas de pool na ordem da gravação, com a região de cada uma (montadas no evento). */
    private markList: { name: PoolName; id: string; region: number }[] = [];
    /** As contagens dos últimos parâmetros escritos. */
    private counts: Readonly<Record<'records' | PoolName, number | undefined>> = {
        records: -1,
        xpbd: undefined,
        fem: undefined,
        mpm: undefined,
        sph: undefined,
        pbf: undefined,
        mpmFluid: undefined,
        rigid: undefined,
    };
    private paramsDirty = true;
    /** O offset da região das passadas por registro. */
    private recordsRegion: number[] = [0];

    /** O mundo da cena (o domínio das partículas, para a folga da marca do MPM). */
    private readonly world: World;

    constructor(ctx: FlowContext) {
        super();
        // Acordar por força e por edição (spec 045, T048): um campo de força enviado (entrou ou mudou) acorda todos os
        // corpos; um material enviado, os corpos dele. Trabalho do evento (o pedido de cada corpo, na CPU).
        const world = ctx.world;
        this.world = world;
        const resources = ctx.resources;
        const fields = new Set(FORCE_FIELDS.map((f) => f.schema.name));
        const bodies = this.bodies;
        const wake = (touched: (b: ParticleBody | RigidBody) => boolean): void => {
            for (const b of bodies) if (touched(b)) b.wake();
        };
        const inRanges = (
            slot: number | undefined,
            ranges: readonly (readonly [number, number])[],
        ): boolean =>
            slot !== undefined && ranges.some(([first, n]) => slot >= first && slot < first + n);
        const offs = [
            // O domínio das partículas editado (a coesão, a viscosidade do domínio; um uniforme, enviado de novo): os
            // corpos de partículas acordam, como na edição do material (C29).
            ctx.events.on('resourceReady', (e) => {
                if (!(e.payload.resource instanceof ParticlePhysics)) return;
                wake((b) => b instanceof ParticleBody);
                this.paramsDirty = true;
            }),
            ctx.events.on('poolWritten', (e) => {
                if (fields.has(e.poolKey)) {
                    wake(() => true);
                    // A gravidade entra na folga da marca do MPM (C29).
                    this.paramsDirty = true;
                } else if (e.poolKey === MechanicalMaterial.schema.name)
                    wake((b) => {
                        const m =
                            b.material === undefined
                                ? undefined
                                : world.entityIdOfResource(b.material);
                        return inRanges(
                            m === undefined ? undefined : resources.poolSlotOf(e.poolKey, m),
                            e.ranges,
                        );
                    });
            }),
            // O campo de força com objetos próprios (o uniforme da gravidade) chega como recurso pronto.
            ctx.events.on('resourceReady', (e) => {
                if (e.payload.resource instanceof ForceField) wake(() => true);
            }),
            ctx.events.on('resourcesChanged', (e) => {
                // Os corpos da cena (quem o acordar alcança).
                for (const r of e.added)
                    if (r instanceof ParticleBody || r instanceof RigidBody) bodies.add(r);
                for (const r of e.removed)
                    if (r instanceof ParticleBody || r instanceof RigidBody) bodies.delete(r);
                if ([...e.added, ...e.removed].some((r) => r instanceof ForceField))
                    wake(() => true);
            }),
        ];
        this.stopListening = () => {
            for (const off of offs) off();
        };
        const wctx = { core: ctx.core, resources: ctx.resources, work: this.work };
        wctx.work.use(this);
        this.params = new PerStepUniforms(wctx, {
            id: 'body_sleep_params',
            schema: BodySleepParamsSchema,
        });
        this.params.reserve(POOL_NAMES.length + 1);
        const reconcile = { to: 'idle' as const, run: (_e: unknown, c: Ctx) => this.reconcile(c) };
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.reconcile(c);
                    },
                },
                slotChanged: reconcile,
                slotLost: reconcile,
                poolReallocated: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: { to: 'idle', run: (_e, c) => this.prepare(c) },
            },
        };
    }

    /** Solta a escuta do barramento. */
    override dispose(): void {
        this.stopListening();
    }

    private readonly stopListening: () => void;

    /** A marca de movimento comporta `records` registros (crescida em potência de dois; por evento). */
    private ensureCapacity(records: number): void {
        if (records <= this.capacity) return;
        this.capacity = Math.max(64, 2 ** Math.ceil(Math.log2(records)));
        this.work.refresh();
    }

    /** A marca de movimento, um u32 por registro de corpo. */
    descriptors(): readonly GPUDescriptor[] {
        return this.capacity === 0 ? [] : [wordBuffer('body_sleep_moving', this.capacity * 4)];
    }

    dispatch(frame: Frame, bound: BoundFlow<BodySleepSlots>): void {
        const records = bound.slots.records.count;
        if (this.steps === 0 || records === 0) return;
        const clear = bound.compute(CLEAR.id);
        const decide = bound.compute(DECIDE.id);
        if (!clear.ready || !decide.ready) return;
        const marks = this.markList;
        const slots = bound.slots;
        const pipelines = bound.pipelines;
        const region = this.recordsRegion;
        frame.compute('BodySleepFlow', (pass) => {
            const wg = WORKGROUP_SIZE.value;
            // Só com todas as marcas prontas: o canal não gira com um corpo sem a marca do pool dele.
            for (const m of marks) {
                const p = pipelines.get(m.id);
                if (p?.role !== 'compute' || !p.ready) return;
            }
            pass.bind.setPipeline(clear.spec);
            clear.bindTo(pass.bind, { draw: region });
            pass.dispatch.invocations(records, wg);
            for (const m of marks) {
                const p = pipelines.get(m.id) as unknown as typeof clear;
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind, { draw: [this.params.offset(m.region)] });
                pass.dispatch.invocations(slots[m.name]?.count ?? 0, wg);
            }
            pass.bind.setPipeline(decide.spec);
            decide.bindTo(pass.bind, { draw: region });
            pass.dispatch.invocations(records, wg);
            slots.sleep.written();
        });
    }

    /** Uma marca por pool de partículas presente na cena. */
    private reconcile(c: Ctx): void {
        const s = c.bound.slots;
        for (const name of POOL_NAMES) {
            const present = s[name] !== undefined;
            if (present && !this.marks.has(name)) {
                c.prepare(MARK[name]);
                this.marks.add(name);
            } else if (!present && this.marks.has(name)) {
                c.release(MARK[name].id);
                this.marks.delete(name);
            }
        }
        this.ensureCapacity(s.records.count);
        this.markList = [...this.marks].map((name) => ({
            name,
            id: MARK[name].id,
            region: 1 + POOL_NAMES.indexOf(name),
        }));
        this.paramsDirty = true;
    }

    /**
     * Por quadro: os passos a gravar; a marca e os parâmetros só com outra contagem (os registros, as partículas de cada
     * pool) ou um evento.
     */
    private prepare(c: Ctx): void {
        const s = c.bound.slots;
        this.steps = (s.time.resource as Time).data.steps;
        const counts = this.counts;
        if (
            s.records.count !== counts.records
            || s.xpbd?.count !== counts.xpbd
            || s.fem?.count !== counts.fem
            || s.mpm?.count !== counts.mpm
            || s.sph?.count !== counts.sph
            || s.pbf?.count !== counts.pbf
            || s.mpmFluid?.count !== counts.mpmFluid
            || s.rigid?.count !== counts.rigid
        )
            this.paramsDirty = true;
        if (this.paramsDirty) this.writeParams(c);
    }

    /** A marca por registro (crescida em potência de dois) e uma região de parâmetros por pool e a dos registros. */
    private writeParams(c: Ctx): void {
        this.paramsDirty = false;
        const s = c.bound.slots;
        const records = s.records.count;
        this.counts = {
            records,
            xpbd: s.xpbd?.count,
            fem: s.fem?.count,
            mpm: s.mpm?.count,
            sph: s.sph?.count,
            pbf: s.pbf?.count,
            mpmFluid: s.mpmFluid?.count,
            rigid: s.rigid?.count,
        };
        this.ensureCapacity(records);
        // A folga do MPM: a gravidade vezes o subpasso dele, no máximo o passo estável do domínio (o subpasso real nunca
        // passa disso).
        const time = s.time.resource as Time;
        const g = (s.gravity?.resource as GravityField | undefined)?.uniformAcceleration() ?? [
            0, -9.81, 0,
        ];
        const gridDt = Math.min(time.data.stepDt, ParticlePhysics.of(this.world).mpmStableDt);
        const gridAllowance = Math.hypot(g[0]!, g[1]!, g[2]!) * gridDt;
        const region = (particles: number, allowance = 0) => ({
            records,
            particles,
            allowance,
            _pad0: 0,
        });
        this.params.write(RECORDS_REGION, region(0));
        POOL_NAMES.forEach((name, k) =>
            this.params.write(
                1 + k,
                region(s[name]?.count ?? 0, GRID_POOLS.has(name) ? gridAllowance : 0),
            ),
        );
        this.params.flush(POOL_NAMES.length + 1);
        this.recordsRegion = [this.params.offset(RECORDS_REGION)];
    }
}
