import type { BindingSource, BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type {
    ComputePass,
    EngineCore,
    Frame,
    IndirectBufferSpec,
    StorageBufferSpec,
} from '../../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import { Flow } from '../../../scene/flows/Flow';
import { FlowWork, type WorkContext } from '../../../scene/flows/FlowWork';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { slot, type SingletonSlot, type SlotMap, type WorkSlot } from '../../../scene/flows/slots';
import { wordBuffer } from '../../gpu/compute/schemas';
import type { WgslModule } from '../../../scene/shaders/WgslModule';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { Time } from '../../../scene/time/Time';
import { RayScene } from '../../raytrace/RayScene';
import { RayWave } from '../../raytrace/RayWave';
import { RayWaveEntrySchema } from '../../raytrace/wave/shaders';
import { Light } from '../../scene/Light';
import { Caustics } from './Caustics';
import {
    CAUSTICS_BOUNCES,
    CAUSTICS_GATE,
    CAUSTICS_GATE_RECORDS,
    CAUSTICS_PHOTON_SLOTS,
    CAUSTICS_QUEUE_HEADER,
    CAUSTICS_SLOTS,
    CAUSTICS_TARGET_WORDS,
    CAUSTICS_WAVE_CHUNK,
    CausticsGateParamsSchema,
    CausticsPhotonSchema,
} from './schemas';
import {
    causticsGate,
    causticsInstances,
    causticsResolve,
    causticsResources as R,
    causticsTrace,
} from './shaders';

/** Slots do estágio das cáusticas. */
export interface CausticsSlots extends SlotMap {
    /** O transporte (o hash e os parâmetros). */
    readonly caustics: SingletonSlot<false>;
    /** A estrutura de raios: os fótons seguem por ela (e pela superfície dos volumes). */
    readonly rays: SingletonSlot<false>;
    /** O tempo simulado (as funções `material` nos acertos). */
    readonly time: SingletonSlot<true>;
    /** O espaço de trabalho do transporte: alvos, instâncias capazes, fótons, fila, a onda (spec 039). */
    readonly work: WorkSlot<CausticsWork>;
}

/** Resource de trabalho do `CausticsFlow` (spec 039). */
class CausticsWork extends FlowWork {
    static readonly schema = new StructSchema('CausticsWork', {});
}

/** Tamanho dos fótons: os da fila e o bloco da onda. */
interface PhotonSize {
    readonly slots: number;
    readonly chunk: number;
}

type Ctx = TransitionContext<CausticsSlots>;
type Compute = ReturnType<BoundFlow['compute']>;

const compute = (
    id: string,
    shader: WgslModule,
    entry: string,
    constants?: Readonly<Record<string, number>>,
): PipelineDescriptor => ({
    id,
    role: 'compute',
    shader,
    entryPoints: [entry],
    ...(constants === undefined ? {} : { constants }),
});

const RESOLVE = compute('caustics_resolve', causticsResolve, 'caustics_resolve_main');
/** O acerto sintético do centro de cada instância na onda (spec 039). */
const INSTANCES = compute('caustics_instances', causticsInstances, 'caustics_instances_main');
/** A marca de cada instância pelo fechamento avaliado na onda. */
const FLAG = compute('caustics_instances_flag', causticsInstances, 'caustics_instances_flag_main');
/** Os alvos dos fótons (um grupo). */
const TARGETS = compute('caustics_targets', causticsTrace, 'caustics_targets_main');
/** O portão das emissões: os argumentos de despacho do quadro (uma invocação). */
const GATE = compute('caustics_gate', causticsGate, 'caustics_gate_main');
const GATE_PARAMS = 'caustics_gate_params';
const GATE_ARGS = 'caustics_gate';
/** A emissão: a fonte, a correção da linha reta e o fóton na fila. */
const EMIT = compute('caustics_trace', causticsTrace, 'caustics_trace_main');
const QUEUE_RESET = compute('caustics_queue_reset', causticsTrace, 'caustics_queue_reset_main');
const SWAP = compute('caustics_swap', causticsTrace, 'caustics_swap_main');
/** Um rebote: o acerto dos fótons do bloco na onda e, depois do material, a continuação. */
const PHOTON_HIT = compute('caustics_photon_hit', causticsTrace, 'caustics_photon_hit_main');
const PHOTON_FOLLOW = compute(
    'caustics_photon_follow',
    causticsTrace,
    'caustics_photon_follow_main',
);
/** O depósito de cada fóton que pousou, na pegada medida pelos vizinhos da grade. */
const SPLAT = compute('caustics_splat', causticsTrace, 'caustics_splat_main');
const FIXED = [
    SPLAT,
    RESOLVE,
    INSTANCES,
    FLAG,
    TARGETS,
    EMIT,
    QUEUE_RESET,
    SWAP,
    PHOTON_HIT,
    PHOTON_FOLLOW,
    GATE,
];

/** Um kernel do plano: o nome e o pipeline pronto no quadro (buscado a cada `dispatch`). */
interface Kernel {
    readonly id: string;
    pipeline: Compute | undefined;
}

/**
 * O que o `dispatch` grava, montado quando um evento marca o estágio: os nomes dos kernels, os blocos de fótons por
 * rebote e as invocações de cada passe. Os pipelines não ficam guardados: o motor não avisa quando um perde as fontes
 * ou é trocado, então o `dispatch` os busca pelo nome e confere a prontidão a cada quadro.
 */
interface CausticsPlan {
    readonly all: readonly Kernel[];
    readonly gate: Kernel;
    /** Os argumentos de despacho de todos os passes, gravados pelo portão, e o registro do zeramento da onda. */
    readonly args: IndirectBufferSpec;
    readonly waveReset: { readonly args: IndirectBufferSpec; readonly at: number };
    readonly instances: Kernel;
    readonly flag: Kernel;
    readonly targets: Kernel;
    readonly queueReset: Kernel;
    readonly emit: Kernel;
    readonly photonHit: Kernel;
    readonly photonFollow: Kernel;
    readonly swap: Kernel;
    readonly splat: Kernel;
    readonly resolve: Kernel;
    readonly round: Kernel;
    readonly chunk: Kernel;
    /** Os blocos de fótons de cada rebote depois do primeiro (o bloco seguinte). */
    readonly moreChunks: number;
}

/** Os buffers dos fótons. */
interface PhotonBuffers {
    /** Fótons na fila (os principais e os extras da dispersão). */
    readonly slots: number;
    /** Fótons por bloco (a capacidade da onda para eles). */
    readonly chunk: number;
    readonly photons: StorageBufferSpec;
    readonly queue: StorageBufferSpec;
    readonly args: IndirectBufferSpec;
}

/**
 * CausticsFlow — o transporte da luz pelos caminhos especulares (spec 034, T067c; antes dentro da GI, spec 033 US5), por
 * quadro: os alvos dos fótons (as instâncias de vidro e metal liso, pelo material no centro de cada uma, e a caixa dos
 * volumes), os fótons das luzes pelo mesmo acerto da refração até a primeira superfície difusa (o depósito no hash do
 * `Caustics`) e o acúmulo do hash. O material nos acertos é avaliado fora do traçado, na onda dos acertos (spec 039): os
 * fótons seguem em rodadas (uma por rebote) — em cada uma, por bloco de fótons vivos, o acerto na onda, o material por
 * classe e a continuação. Nenhum kernel do Flow leva funções `material`.
 */
export class CausticsFlow extends Flow<CausticsSlots, 'idle'> {
    readonly type = 'CausticsFlow';
    readonly slots: CausticsSlots;
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly work: WorkContext;
    private readonly resources: ResourceDirectory;
    private targetsBound = false;
    /** Instâncias da capacidade da estrutura de raios (uma palavra cada: faz cáustica?). */
    private capableCount = 0;
    /** A onda dos acertos: das instâncias, depois dos fótons (bloco a bloco). */
    private readonly wave: RayWave;
    private waveRevision = -1;
    private photonSize: PhotonSize | undefined;
    private prepared = false;
    private photons = 0;
    /**
     * As ligações, os tamanhos, os parâmetros e o plano do despacho esperam ser refeitos: só os eventos os marcam (as
     * cáusticas ou a estrutura de raios enviadas, os slots, um pipeline pronto, um recurso que entra ou sai) — e a
     * revisão dos materiais ou a capacidade de instâncias da estrutura de raios, vistas por comparação.
     */
    private setupDirty = true;
    private seenInstances = -1;
    /** O texto dos parâmetros escritos e o dos parâmetros do portão. */
    private written = '';
    private gateWritten = '';
    /** O que o `dispatch` grava. */
    private plan: CausticsPlan | undefined;
    /** Os cancelamentos das escutas do barramento. */
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        const work = new CausticsWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            caustics: slot.singleton(Caustics.schema),
            rays: slot.singleton(RayScene.schema),
            time: slot.singleton(Time.schema, { optional: true }),
            work: slot.work(() => work),
        };
        this.resources = ctx.resources;
        work.use({ descriptors: () => this.ownDescriptors() });
        this.wave = new RayWave(this.work, 'caustics');
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (r instanceof Caustics || r instanceof RayScene) this.setupDirty = true;
            }),
            ctx.events.on('resourcesChanged', () => {
                this.setupDirty = true;
            }),
        ];
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.setupDirty = true;
            },
        };
        this.transitions = {
            '*': {
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        // Nada por quadro: só com um evento, ou com outra revisão dos materiais ou outra capacidade de
                        // instâncias da estrutura de raios.
                        const scene = c.bound.slots.rays.resource as RayScene;
                        if (
                            scene.materialRevision !== this.waveRevision
                            || scene.data.instances !== this.seenInstances
                        )
                            this.setupDirty = true;
                        if (this.setupDirty) this.prepare(c);
                    },
                },
                slotsResolved: changed,
                slotChanged: changed,
                slotLost: changed,
                pipelinesCompiled: 'ignore',
                pipelineRejected: 'ignore',
                bindGroupReplaced: 'ignore',
            },
        };
    }

    /**
     * As instâncias que fazem cáustica (o acerto do centro de cada uma na onda, o material por classe e a marca), os
     * alvos (um grupo), a emissão, os rebotes em rodadas e o acúmulo no hash, num passe.
     */
    dispatch(frame: Frame, bound: BoundFlow<CausticsSlots>): void {
        const plan = this.plan;
        if (this.photons === 0 || plan === undefined) return;
        if (!this.wave.ready(bound)) return;
        for (const k of plan.all) {
            const p = bound.pipelines.get(k.id);
            if (p?.role !== 'compute' || !p.ready) return;
            k.pipeline = p;
        }
        const args = plan.args;
        // Cada passe pelos argumentos que o portão gravou: fora do quadro da emissão, nenhum grupo.
        const run = (pass: ComputePass, k: Kernel, at: number): void => {
            const p = k.pipeline!;
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.workgroupsIndirect(args, at);
        };
        const gate = plan.gate.pipeline!;
        frame.compute('CausticsFlow', (pass) => {
            // Uma emissão a cada `interval` quadros (Opção B3): a decisão é do portão, pelo relógio da cena — nos outros
            // quadros o hash guarda a média móvel e os passes abaixo não despacham grupo nenhum.
            pass.bind.setPipeline(gate.spec);
            gate.bindTo(pass.bind);
            pass.dispatch.workgroups(1);
            this.wave.reset(pass, bound, plan.waveReset);
            run(pass, plan.instances, CAUSTICS_GATE.instances);
            this.wave.shade(pass, bound, args, CAUSTICS_GATE.one);
            run(pass, plan.flag, CAUSTICS_GATE.instances);
            run(pass, plan.targets, CAUSTICS_GATE.one);
            run(pass, plan.queueReset, CAUSTICS_GATE.one);
            run(pass, plan.emit, CAUSTICS_GATE.photons);
            for (let bounce = 0; bounce < CAUSTICS_BOUNCES; bounce++) {
                run(pass, plan.round, CAUSTICS_GATE.one);
                // O primeiro bloco de fótons vivos da rodada e, com mais de um, o bloco seguinte antes de cada um.
                this.traceChunk(pass, bound, plan);
                for (let k = 0; k < plan.moreChunks; k++) {
                    run(pass, plan.chunk, CAUSTICS_GATE.one);
                    this.traceChunk(pass, bound, plan);
                }
                run(pass, plan.swap, CAUSTICS_GATE.one);
            }
            // Os pousos: cada fóton deposita na pegada medida pelos vizinhos da grade.
            run(pass, plan.splat, CAUSTICS_GATE.slots);
            run(pass, plan.resolve, CAUSTICS_GATE.hash);
        });
    }

    /** Um bloco de fótons vivos: o acerto na onda, o material por classe e a continuação. */
    private traceChunk(
        pass: ComputePass,
        bound: BoundFlow<CausticsSlots>,
        plan: CausticsPlan,
    ): void {
        const hit = plan.photonHit.pipeline!;
        const follow = plan.photonFollow.pipeline!;
        this.wave.reset(pass, bound, plan.waveReset);
        pass.bind.setPipeline(hit.spec);
        hit.bindTo(pass.bind);
        pass.dispatch.workgroupsIndirect(plan.args, CAUSTICS_GATE.grid);
        this.wave.shade(pass, bound, plan.args, CAUSTICS_GATE.one);
        pass.bind.setPipeline(follow.spec);
        follow.bindTo(pass.bind);
        pass.dispatch.workgroupsIndirect(plan.args, CAUSTICS_GATE.grid);
    }

    /** Solta as escutas. */
    override dispose(): void {
        for (const off of this.offs) off();
        this.plan = undefined;
        super.dispose();
    }

    /** O plano do despacho: os nomes dos kernels e as contagens (`undefined` sem os fótons alocados). */
    private buildPlan(): CausticsPlan | undefined {
        const b = this.buffers;
        const args = this.resources.bufferOf(this.work.work, GATE_ARGS);
        if (b === undefined || args?.subkind !== 'indirect') return undefined;
        const kernel = (id: string): Kernel => ({ id, pipeline: undefined });
        const plan = {
            gate: kernel(GATE.id),
            instances: kernel(INSTANCES.id),
            flag: kernel(FLAG.id),
            targets: kernel(TARGETS.id),
            queueReset: kernel(QUEUE_RESET.id),
            emit: kernel(EMIT.id),
            photonHit: kernel(PHOTON_HIT.id),
            photonFollow: kernel(PHOTON_FOLLOW.id),
            swap: kernel(SWAP.id),
            splat: kernel(SPLAT.id),
            resolve: kernel(RESOLVE.id),
            round: kernel(this.roundId(b)),
            chunk: kernel(this.chunkId(b)),
        };
        return {
            ...plan,
            all: Object.values(plan),
            args,
            waveReset: { args, at: CAUSTICS_GATE.waveReset },
            moreChunks: Math.max(0, Math.ceil(b.slots / b.chunk) - 1),
        };
    }

    private get core(): EngineCore {
        return this.work.core;
    }

    /** Os alvos, as instâncias capazes e os fótons no Resource de trabalho, pelos tamanhos atuais (spec 039). */
    private ownDescriptors(): readonly GPUDescriptor[] {
        const out: GPUDescriptor[] = [
            wordBuffer('caustics_targets', CAUSTICS_TARGET_WORDS * 4),
            // O portão das emissões: os parâmetros (por evento) e os argumentos de despacho do quadro (da GPU).
            { id: GATE_PARAMS, role: 'uniform', schema: CausticsGateParamsSchema, upload: 'never' },
            wordBuffer(GATE_ARGS, CAUSTICS_GATE_RECORDS * 4 * 4, 'indirect'),
        ];
        if (this.capableCount > 0)
            out.push(wordBuffer('caustics_instance_capable', this.capableCount * 4));
        const n = this.photonSize;
        if (n !== undefined)
            out.push(
                {
                    id: 'caustics_photons',
                    role: 'storage-rw',
                    schema: CausticsPhotonSchema,
                    upload: 'never',
                    count: n.slots,
                },
                wordBuffer('caustics_queue', (CAUSTICS_QUEUE_HEADER + 2 * n.slots) * 4),
                wordBuffer('caustics_args', 16, 'indirect'),
            );
        return out;
    }

    private own<B>(id: string): B {
        return this.resources.bufferOf(this.work.work, id) as B;
    }

    /** Os fótons que a C2 alocou (ou `undefined` antes do primeiro dimensionamento). */
    private get buffers(): PhotonBuffers | undefined {
        const n = this.photonSize;
        if (n === undefined) return undefined;
        return {
            ...n,
            photons: this.own('caustics_photons'),
            queue: this.own('caustics_queue'),
            args: this.own('caustics_args'),
        };
    }

    /** O começo de uma rodada para a capacidade de bloco de `b`. */
    private roundId(b: PhotonBuffers): string {
        return `caustics_round:${b.chunk}`;
    }

    /** O bloco seguinte para a capacidade de bloco de `b`. */
    private chunkId(b: PhotonBuffers): string {
        return `caustics_chunk:${b.chunk}`;
    }

    /** As ligações, os tamanhos, os parâmetros e o plano do despacho, quando um evento marca o estágio. */
    private prepare(c: Ctx): void {
        this.setupDirty = false;
        this.plan = undefined;
        const caustics = c.bound.slots.caustics.resource as Caustics;
        // As luzes nos acertos: o pool existe mesmo sem nenhuma luz na cena.
        this.resources.ensurePool(Light.schema);
        if (!this.targetsBound) {
            this.targetsBound = true;
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [R.targets, this.own<StorageBufferSpec>('caustics_targets')],
                    [R.gateParams, this.own<BindingSource>(GATE_PARAMS)],
                    [R.gate, this.own<BindingSource>(GATE_ARGS)],
                ]),
            );
        }
        this.photons = caustics.enabled ? caustics.photons : 0;
        const scene = c.bound.slots.rays.resource as RayScene;
        this.syncCapable(c, scene);
        this.syncPhotons(c);
        this.syncWave(c, scene);
        // Os kernels fixos depois de ligados os buffers privados.
        if (!this.prepared) {
            for (const d of FIXED) c.prepare(d);
            this.prepared = true;
        }
        this.seenInstances = scene.data.instances;
        // O que vem da cena: as luzes, os baldes do hash, os fótons e o lado da célula. A semente das emissões e o tempo
        // são do relógio da cena, lidos pelos kernels (`time.frame`, `time.simulated`). Escrito só quando muda — a
        // escrita envia o recurso, e o envio marca o estágio (e o das sondas) de novo.
        const record: Record<string, number[]> = {
            counts: [this.resources.poolCount(Light.schema.name), CAUSTICS_SLOTS, this.photons, 0],
            extra: [caustics.cellSize, 0, 0, 0],
        };
        const text = JSON.stringify(record);
        if (text !== this.written) {
            this.written = text;
            caustics.data.params = [record];
        }
        // O portão das emissões: o intervalo, o teto de grupos por eixo e as invocações de cada passe (a decisão do
        // quadro é da GPU, pelo relógio da cena).
        const slots = this.buffers?.slots ?? 0;
        const gate: Record<string, number[]> = {
            head: [
                caustics.interval,
                this.core.capabilities().limits.maxComputeWorkgroupsPerDimension ?? 65_535,
                CAUSTICS_SLOTS,
                this.wave.resetInvocations(),
            ],
            counts: [this.wave.gridInvocations(), this.capableCount, this.photons, slots],
        };
        const gateText = JSON.stringify(gate);
        if (gateText !== this.gateWritten) {
            this.gateWritten = gateText;
            this.resources.writeNow(
                this.work.work,
                GATE_PARAMS,
                CausticsGateParamsSchema.pack(gate),
            );
        }
        // O que o `dispatch` grava (os nomes e as contagens; a prontidão dos kernels é conferida a cada quadro).
        this.plan = this.buildPlan();
    }

    /** Uma palavra por instância na capacidade da estrutura de raios (refeita quando ela cresce). */
    private syncCapable(c: Ctx, scene: RayScene): void {
        const count = Math.max(1, scene.data.instances);
        if (count <= this.capableCount) return;
        this.capableCount = count;
        this.work.work.refresh();
        c.bind(
            new Map<WgslResource, BindingSource>([
                [R.instanceCapable, this.own<StorageBufferSpec>('caustics_instance_capable')],
            ]),
        );
    }

    /**
     * Os fótons, a fila e o despacho do bloco para os fótons do quadro — refeitos quando mudam, nos dois sentidos (spec
     * 039: o custo segue os fótons pedidos, sem estado preso a um valor anterior): o bloco é a capacidade
     * da onda para os fótons — o menor entre os da fila, `CAUSTICS_WAVE_CHUNK` e o que uma ligação de storage do
     * dispositivo comporta —, e os kernels do começo da rodada e do bloco seguinte levam o tamanho dele.
     */
    private syncPhotons(c: Ctx): void {
        const slotCount = Math.max(1, this.photons) * CAUSTICS_PHOTON_SLOTS;
        if (this.photonSize?.slots === slotCount) return;
        const previous = this.photonSize;
        const limits = this.core.capabilities().limits;
        const binding =
            limits.maxStorageBufferBindingSize ?? CAUSTICS_WAVE_CHUNK * RayWaveEntrySchema.stride;
        const chunk = Math.max(
            1,
            Math.min(
                slotCount,
                CAUSTICS_WAVE_CHUNK,
                Math.floor(binding / RayWaveEntrySchema.stride),
            ),
        );
        // A C2 realoca os fótons no tamanho novo (o Resource de trabalho se redescreve).
        this.photonSize = { slots: slotCount, chunk };
        this.work.work.refresh();
        const b = this.buffers!;
        c.bind(
            new Map<WgslResource, BindingSource>([
                [R.photons, b.photons],
                [R.queue, b.queue],
                [R.argsOut, b.args],
                [R.args, b.args],
            ]),
        );
        if (previous?.chunk !== chunk) {
            if (previous !== undefined) {
                c.release(`caustics_round:${previous.chunk}`);
                c.release(`caustics_chunk:${previous.chunk}`);
            }
            const constants = {
                CAUSTICS_WAVE: chunk,
                CAUSTICS_MAX_X: limits.maxComputeWorkgroupsPerDimension ?? 65_535,
            };
            c.prepare(compute(this.roundId(b), causticsTrace, 'caustics_round_main', constants));
            c.prepare(compute(this.chunkId(b), causticsTrace, 'caustics_chunk_main', constants));
        }
    }

    /**
     * A onda (as instâncias e um bloco de fótons) e os kernels de material por classe da revisão das funções `material`
     * da estrutura de raios.
     */
    private syncWave(c: Ctx, scene: RayScene): void {
        const capacity = Math.max(this.capableCount, this.buffers?.chunk ?? 1);
        if (this.wave.capacity >= capacity && this.waveRevision === scene.materialRevision) return;
        this.waveRevision = scene.materialRevision;
        const w = this.wave.ensure(capacity, scene.materialFunctions, scene.materialRevision);
        if (w.bindings !== undefined) c.bind(w.bindings);
        for (const id of w.released) c.release(id);
        for (const p of w.pipelines) c.prepare(p);
    }
}
