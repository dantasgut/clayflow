import { SPHSchema } from '../bodies/schemas/SPHSchema';
import { PBFSchema } from '../bodies/schemas/PBFSchema';
import { MPMFluidSchema } from '../bodies/schemas/MPMFluidSchema';
import { PairParticleSchema } from '../../particles/pairs/schemas';
import { FluidMaterialRowSchema } from '../material/schemas';
import { fluidMaterialRows } from '../material/shaders';
import { TAIT_GAMMA } from '../ParticlePhysics';
import type { Frame } from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { FEMElementSchema } from '../bodies/schemas/FEMElementSchema';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import { FlowWork } from '../../../scene/flows/FlowWork';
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
    type BoundPool,
} from '../../../scene/flows/slots';
import { bindPoints } from '../../../scene/shaders/bindPoints';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { WgslModule } from '../../../scene/shaders/WgslModule';
import { Time } from '../../../scene/time/Time';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { XPBDSoftSchema } from '../bodies/schemas/XPBDSoftSchema';
import { FEMSchema } from '../bodies/schemas/FEMSchema';
import { MPMSoftSchema } from '../bodies/schemas/MPMSoftSchema';
import { DistanceConstraint } from '../constraints/DistanceConstraint';
import { BendingConstraintSchema } from '../constraints/BendingConstraint';
import { VolumeConstraintSchema } from '../constraints/VolumeConstraint';
import { RodSegmentSchema } from '../constraints/TorsionConstraint';
import { GravityField } from '../forcefields/GravityField';
import { ParticlePhysics } from '../ParticlePhysics';
import type { World } from '../../../scene/world/World';
import { ParticleBody } from '../bodies/ParticleBody';
import { MaterialTable } from '../material/MaterialTable';
import { MechanicalMaterial } from '../material/MechanicalMaterial';
import { MPMMaterialRowSchema } from '../material/schemas';
import { mpmMaterialRows } from '../material/shaders';
import { EnergyMeter } from './EnergyMeter';
import {
    BODY_ENERGY_HISTORY,
    SOFT_ENERGY_ALGORITHM,
    SoftBodyChunkSchema,
    SoftBodyEnergySchema,
    SoftBodyPartialSchema,
    SoftBodyRangeSchema,
    SoftEnergyParamsSchema,
} from './schemas';
import {
    softEnergyPartialKernel,
    softEnergySeriesKernel,
    softEnergySlots,
    softEnergySourcePoint,
    softEnergySources,
} from './shaders';

/** Slots do estágio da energia dos corpos moles. */
export interface SoftEnergySlots extends SlotMap {
    /** O medidor (sem ele, o estágio fica pendente: nada calculado nem alocado). */
    readonly meter: SingletonSlot<false>;
    /** As faixas dos corpos moles (um registro por corpo) e os blocos (um registro por bloco). */
    readonly ranges: PoolSlot<false>;
    readonly chunks: PoolSlot<false>;
    /** O tempo da cena (os passos do quadro). */
    readonly time: SingletonSlot<false>;
    /** A gravidade uniforme (sem ela, a padrão dos solvers: 0, −9,81, 0). */
    readonly gravity: SingletonSlot<true>;
    /** A física das partículas (a massa, o volume e a rigidez do MPM; sem ele, o padrão). */
    readonly physics: SingletonSlot<true>;
    /** As partículas de cada algoritmo e as arestas do XPBD (cada pipeline existe com o pool dele). */
    readonly xpbd: PoolSlot<true>;
    readonly fem: PoolSlot<true>;
    readonly mpm: PoolSlot<true>;
    readonly edges: PoolSlot<true>;
    /** As dobradiças, os volumes e os segmentos das hastes do XPBD (spec 045, T075). */
    readonly bends: PoolSlot<true>;
    readonly volumes: PoolSlot<true>;
    readonly segments: PoolSlot<true>;
    /** Os tetraedros dos corpos FEM (a energia elástica deles). */
    readonly elements: PoolSlot<true>;
    /** A série da energia (o canal do pool `SoftBodyEnergy`). */
    readonly softEnergy: ChannelSlot<false>;
    /** O espaço de trabalho: as regiões de parâmetros por algoritmo e a da soma (spec 039). */
    readonly work: WorkSlot<SoftEnergyWork>;
}

type Ctx = TransitionContext<SoftEnergySlots>;

/** Resource de trabalho do `SoftEnergyFlow` (spec 039). */
class SoftEnergyWork extends FlowWork {
    static readonly schema = new StructSchema('SoftEnergyWork', {});
}

type Algorithm = keyof typeof SOFT_ENERGY_ALGORITHM;

/** A região de parâmetros de cada algoritmo na passada 1 (offset dinâmico) e a da passada 2. */
const REGION: Readonly<Record<Algorithm, number>> = {
    XPBD: 0,
    FEM: 1,
    MPM: 2,
    SPH: 3,
    PBF: 4,
    MPM_FLUID: 5,
    PAIR: 6,
};
const ALGORITHMS = Object.keys(REGION) as Algorithm[];
const SERIES_REGION = ALGORITHMS.length;

/** A passada 1 com a fonte de um algoritmo no ponto `soft_energy_source`. */
const pipeline = (id: string, source: WgslModule): PipelineDescriptor => ({
    id,
    role: 'compute',
    shader: bindPoints(softEnergyPartialKernel, new Map([[softEnergySourcePoint, source]])),
    entryPoints: ['soft_energy_partial_main'],
});

/** A passada 2: a soma dos blocos de cada corpo e a fatia da série. */
const SERIES: PipelineDescriptor = {
    id: 'soft_energy_series',
    role: 'compute',
    shader: softEnergySeriesKernel,
    entryPoints: ['soft_energy_main'],
};

const PIPELINES = Object.freeze({
    xpbdEdges: pipeline('soft_energy_xpbd_edges', softEnergySources.xpbdEdges),
    xpbdNodes: pipeline('soft_energy_xpbd_nodes', softEnergySources.xpbdNodes),
    fem: pipeline('soft_energy_fem', softEnergySources.femNodes),
    femElements: pipeline('soft_energy_fem_elements', softEnergySources.femElements),
    mpm: pipeline('soft_energy_mpm', softEnergySources.mpm),
    sph: pipeline('soft_energy_sph', softEnergySources.sph),
    pbf: pipeline('soft_energy_pbf', softEnergySources.pbf),
    mpmFluid: pipeline('soft_energy_mpm_fluid', softEnergySources.mpmFluid),
    pair: pipeline('soft_energy_pair', softEnergySources.pair),
});

/**
 * SoftEnergyFlow — a série temporal da energia dos corpos moles (spec 037, o canal temporal da C2). Na fase `physics`,
 * depois dos solvers, só com um `EnergyMeter` na cena: pede o pool `SoftBodyEnergy` (8 fatias, um registro por corpo, no
 * slot da faixa dele) e as somas dos blocos, escreve uma região de parâmetros por algoritmo e uma da soma (a gravidade,
 * o tempo simulado do quadro, os passos já gravados e, no MPM, a física) e despacha em duas passadas: a dos blocos
 * (um grupo por bloco de 1024 elementos, uma vez por algoritmo presente, com a fonte dele no ponto
 * `soft_energy_source` — XPBD com as arestas, ou sem se não há restrições na cena, FEM, MPM), em paralelo mesmo num
 * corpo grande, e a dos corpos (um grupo por corpo: a soma dos blocos e a fatia da série). O anel gira só nos quadros
 * com passo de física e com todos os pipelines prontos: um registro sem a fatia gravada não entra na série.
 */
export class SoftEnergyFlow extends Flow<SoftEnergySlots, 'idle'> {
    readonly type = 'SoftEnergyFlow';
    private readonly work = new SoftEnergyWork();
    readonly slots: SoftEnergySlots = {
        meter: slot.singleton(EnergyMeter.schema),
        ranges: slot.pool(SoftBodyRangeSchema.name),
        chunks: slot.pool(SoftBodyChunkSchema.name),
        time: slot.singleton(Time.schema),
        gravity: slot.singleton(GravityField.schema, { optional: true }),
        physics: slot.singleton(ParticlePhysics.schema, { optional: true }),
        xpbd: slot.pool(XPBDSoftSchema.name, { optional: true }),
        fem: slot.pool(FEMSchema.name, { optional: true }),
        mpm: slot.pool(MPMSoftSchema.name, { optional: true }),
        // Os fluidos (spec 045, T044).
        sph: slot.pool(SPHSchema.name, { optional: true }),
        pbf: slot.pool(PBFSchema.name, { optional: true }),
        mpmFluid: slot.pool(MPMFluidSchema.name, { optional: true }),
        // As partículas que interagem aos pares (spec 047, T081).
        pair: slot.pool(PairParticleSchema.name, { optional: true }),
        edges: slot.pool(DistanceConstraint.schema.name, { optional: true }),
        // As restrições novas do XPBD (spec 045, T075): as dobradiças, os volumes e as hastes.
        bends: slot.pool(BendingConstraintSchema.name, { optional: true }),
        volumes: slot.pool(VolumeConstraintSchema.name, { optional: true }),
        segments: slot.pool(RodSegmentSchema.name, { optional: true }),
        elements: slot.pool(FEMElementSchema.name, { optional: true }),
        ...softEnergySlots,
        work: slot.work(() => this.work),
    };
    override readonly pipelines: readonly PipelineDescriptor[] = [SERIES];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly params: PerStepUniforms;
    /** O pipeline de cada algoritmo presente (pelo pool das partículas dele). */
    private readonly active = new Map<Algorithm, PipelineDescriptor>();
    /** Passos de física no quadro (0: nada a gravar). */
    private steps = 0;
    /**
     * Os parâmetros esperam ser escritos: só um evento os marca (os slots, a gravidade ou a física enviadas) — e o que o
     * motor não avisa, visto por comparação (os blocos e as faixas dos pools, e se a série já tem a fatia anterior e a
     * mais antiga).
     */
    private paramsDirty = true;
    private seenChunks = -1;
    private seenRanges = -1;
    private seenFrames = -1;
    private readonly stopListening: () => void;
    private readonly world: World;
    /** A massa e μ, λ do material de cada corpo do MPM neste domínio (spec 045). */
    private readonly materials: MaterialTable;
    /** A tabela por corpo dos fluidos de partículas (spec 045, T044). */
    private readonly fluids: MaterialTable;

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        this.world = ctx.world;
        const offs = [
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (
                    r instanceof GravityField
                    || r instanceof ParticlePhysics
                    || r instanceof MechanicalMaterial
                )
                    this.paramsDirty = true;
            }),
            // Um corpo ou um material que entra ou sai: a tabela por corpo é refeita (spec 045).
            ctx.events.on('resourcesChanged', (e) => {
                const concerns = (r: unknown): boolean =>
                    r instanceof ParticleBody || r instanceof MechanicalMaterial;
                if (e.added.some(concerns) || e.removed.some(concerns)) this.paramsDirty = true;
            }),
        ];
        this.stopListening = () => {
            for (const off of offs) off();
        };
        this.params = new PerStepUniforms(
            { core: ctx.core, resources: ctx.resources, work: this.work },
            { id: 'soft_energy_params', schema: SoftEnergyParamsSchema },
        );
        this.params.reserve(ALGORITHMS.length + 1);
        this.materials = new MaterialTable(
            { core: ctx.core, resources: ctx.resources, work: this.work },
            { discriminator: 'soft_energy_materials', schema: MPMMaterialRowSchema },
        );
        this.fluids = new MaterialTable(
            { core: ctx.core, resources: ctx.resources, work: this.work },
            { discriminator: 'soft_energy_fluids', schema: FluidMaterialRowSchema },
        );
        const reconcile = {
            to: 'idle' as const,
            run: (_e: unknown, c: Ctx) => {
                this.reconcile(c);
                this.paramsDirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.resources.ensurePoolAllocated(SoftBodyEnergySchema.name);
                        this.resources.ensurePoolAllocated(SoftBodyPartialSchema.name);
                        // As tabelas por corpo do MPM e dos fluidos (fontes privadas) ligam ao que a C2 alocou.
                        c.bind(
                            new Map([
                                [mpmMaterialRows, this.materials.buffer],
                                [fluidMaterialRows, this.fluids.buffer],
                            ]),
                        );
                        this.reconcile(c);
                        this.paramsDirty = true;
                    },
                },
                slotChanged: reconcile,
                slotLost: reconcile,
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.prepare(c);
                    },
                },
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: 'ignore',
            },
        };
    }

    dispatch(frame: Frame, bound: BoundFlow<SoftEnergySlots>): void {
        const bodies = bound.slots.ranges.count;
        const chunks = bound.slots.chunks.count;
        if (this.steps === 0 || bodies === 0 || this.active.size === 0) return;
        const prepared = [...this.active].flatMap(([algorithm, desc]) => {
            const p = bound.pipelines.get(desc.id);
            return p?.role === 'compute' && p.ready ? [{ algorithm, p }] : [];
        });
        const series = bound.compute(SERIES.id);
        // Todos os algoritmos presentes e a soma, ou nada: o anel não gira com registros sem a fatia do passo.
        if (prepared.length < this.active.size || !series.ready) return;
        const wg = WORKGROUP_SIZE.value;
        for (const { algorithm, p } of prepared) {
            frame.compute(`SoftEnergyFlow.${algorithm}`, (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind, { draw: [this.params.offset(REGION[algorithm])] });
                pass.dispatch.invocations(chunks * wg, wg);
            });
        }
        frame.compute('SoftEnergyFlow.series', (pass) => {
            pass.bind.setPipeline(series.spec);
            series.bindTo(pass.bind, { draw: [this.params.offset(SERIES_REGION)] });
            pass.dispatch.invocations(bodies * wg, wg);
        });
        bound.slots.softEnergy.written();
    }

    /** Um pipeline por algoritmo com o pool das partículas na cena; o do XPBD com as arestas se o pool delas existe. */
    private reconcile(c: Ctx): void {
        const s = c.bound.slots;
        const want = new Map<Algorithm, PipelineDescriptor>();
        if (s.xpbd !== undefined)
            want.set(
                'XPBD',
                s.edges !== undefined
                    && s.bends !== undefined
                    && s.volumes !== undefined
                    && s.segments !== undefined
                    ? PIPELINES.xpbdEdges
                    : PIPELINES.xpbdNodes,
            );
        if (s.fem !== undefined)
            want.set('FEM', s.elements !== undefined ? PIPELINES.femElements : PIPELINES.fem);
        if (s.mpm !== undefined) want.set('MPM', PIPELINES.mpm);
        if (s.sph !== undefined) want.set('SPH', PIPELINES.sph);
        if (s.pbf !== undefined) want.set('PBF', PIPELINES.pbf);
        if (s.mpmFluid !== undefined) want.set('MPM_FLUID', PIPELINES.mpmFluid);
        if (s.pair !== undefined) want.set('PAIR', PIPELINES.pair);
        for (const [algorithm, desc] of this.active) {
            if (want.get(algorithm) !== desc) c.release(desc.id);
        }
        this.active.clear();
        for (const [algorithm, desc] of want) {
            c.prepare(desc);
            this.active.set(algorithm, desc);
        }
    }

    /** Solta a escuta do barramento. */
    override dispose(): void {
        this.stopListening();
    }

    /**
     * Por quadro: os passos a gravar. Os parâmetros só são escritos quando um evento marca, ou com outras contagens dos
     * pools ou outra contagem da série — que para na profundidade: o kernel só pergunta se a série já tem a fatia
     * anterior e a mais antiga. O tempo que o quadro avança sai do relógio da cena no kernel.
     */
    private prepare(c: Ctx): void {
        const s = c.bound.slots;
        this.steps = (s.time.resource as Time).data.steps;
        const frames = Math.min(s.softEnergy.frames, BODY_ENERGY_HISTORY);
        if (
            s.chunks.count !== this.seenChunks
            || s.ranges.count !== this.seenRanges
            || frames !== this.seenFrames
        )
            this.paramsDirty = true;
        this.seenChunks = s.chunks.count;
        this.seenRanges = s.ranges.count;
        this.seenFrames = frames;
        this.writeParams(c);
    }

    /** Uma região de parâmetros por algoritmo e a da soma (uma escrita). */
    private writeParams(c: Ctx): void {
        if (!this.paramsDirty) return;
        this.paramsDirty = false;
        const s = c.bound.slots;
        const g = (s.gravity?.resource as GravityField | undefined)?.uniformAcceleration() ?? [
            0, -9.81, 0, 0,
        ];
        const physics =
            (s.physics?.resource as ParticlePhysics | undefined) ?? ParticlePhysics.defaults;
        // A massa e μ, λ (e o módulo volumétrico do fluido) do material de cada corpo do MPM (spec 045), pela tabela por
        // corpo; a dos fluidos de partículas (a massa, a densidade de repouso, a rigidez de Tait).
        const mpmPools = [s.mpm, s.mpmFluid].filter((p): p is BoundPool => p !== undefined);
        if (
            mpmPools.length > 0
            && this.materials.rebuild(this.world, mpmPools, (m, slot) => physics.mpmRow(m, slot))
        )
            c.bind(new Map([[mpmMaterialRows, this.materials.buffer]]));
        const fluidPools = [s.sph, s.pbf].filter((p): p is BoundPool => p !== undefined);
        if (
            fluidPools.length > 0
            && this.fluids.rebuild(this.world, fluidPools, (m, slot, reference) =>
                physics.fluidRow(m, slot, reference),
            )
        )
            c.bind(new Map([[fluidMaterialRows, this.fluids.buffer]]));
        const region = (records: number, algorithm: number) => ({
            gravity: [g[0] ?? 0, g[1] ?? 0, g[2] ?? 0, 0],
            counts: [records, this.seenFrames, BODY_ENERGY_HISTORY, algorithm],
            // O volume de repouso da partícula do MPM (s³), o mesmo em todo material.
            // E o expoente de Tait do SPH (a energia de pressão).
            material: [0, physics.particleVolume, TAIT_GAMMA, 0],
        });
        // Passada 1: os blocos, filtrados pelo algoritmo; passada 2: as faixas.
        for (const algorithm of ALGORITHMS)
            this.params.write(
                REGION[algorithm],
                region(s.chunks.count, SOFT_ENERGY_ALGORITHM[algorithm]),
            );
        this.params.write(SERIES_REGION, region(s.ranges.count, 0));
        this.params.flush(ALGORITHMS.length + 1);
    }
}
