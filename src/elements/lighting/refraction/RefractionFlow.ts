import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import type { BindingSource, BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type {
    ComputePass,
    EngineCore,
    Frame,
    IndirectBufferSpec,
    StorageBufferSpec,
} from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../../scene/flows/Flow';
import { FlowWork, type WorkContext } from '../../../scene/flows/FlowWork';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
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
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { WgslModule } from '../../../scene/shaders/WgslModule';
import { Time } from '../../../scene/time/Time';
import type { World } from '../../../scene/world/World';
import { CountToArgs } from '../../gpu/compute/CountToArgs';
import { wordBuffer } from '../../gpu/compute/schemas';
import { RayScene } from '../../raytrace/RayScene';
import { RAY_WAVE_GRID_GROUPS, RayWave } from '../../raytrace/RayWave';
import { RayWaveEntrySchema } from '../../raytrace/wave/shaders';
import { Camera } from '../../scene/Camera';
import { Light } from '../../scene/Light';
import { Transform } from '../../scene/Transform';
import { Refraction } from './Refraction';
import {
    refractionCamera,
    refractionGradient,
    refractionQueue,
    refractionResources,
    refractionHitSlots,
    refractionFrameSlot,
    refractionSignalSlots,
    refractionTraceSlots,
    refractionChain,
    refractionSheet,
    refractionChainArgs,
    refractionMeasure,
    refractionMeasureResources,
} from './shaders';
import { lightStateSlot } from '../../scene/lightState/shaders';
import {
    REFRACTION_MEASURE_WORDS,
    RefractionBlockSchema,
    RefractionChainSchema,
    RefractionSheetSchema,
    RefractionDecisionSchema,
    RefractionMeasureParamsSchema,
    RefractionSplitSchema,
} from './schemas';

/** Slots do estágio da refração. */
export interface RefractionSlots extends SlotMap {
    /** A refração da cena (parâmetros e alvos). */
    readonly refraction: SingletonSlot<false>;
    /** A estrutura de raios (sem ela, o estágio não traça). */
    readonly rays: SingletonSlot<true>;
    /**
     * A câmera ativa (obrigatória: sem câmera não há o que traçar, e o estágio fica fora da prontidão) e o pool das
     * matrizes (o slot dela).
     */
    readonly camera: SingletonSlot<false>;
    readonly cameras: PoolSlot<true>;
    /** Relógio da cena (as funções `material` nos acertos). */
    readonly time: SingletonSlot<true>;
    /** O espaço de trabalho do traçado: a cadeia, os blocos, os carimbos, a onda e a fila (spec 039). */
    readonly work: WorkSlot<RefractionWork>;
    /** O ponto mostrado, série temporal (spec 037): a fatia de agora, escrita, e a do quadro anterior. */
    readonly refractionHit: ChannelSlot<true>;
    /** O ponto do último traçado de cada pixel, série temporal (spec 037). */
    readonly refractionTrace: ChannelSlot<true>;
    /** O estado das fontes da cena (spec 042): a mudança das luzes que a reconstrução lê. */
    readonly lightState: ChannelSlot<false>;
    /**
     * As medidas do traçado, série temporal (spec 037; spec 042): a janela das últimas contagens da fila e das rodadas,
     * a fatia de agora escrita e a do quadro anterior lida pelo kernel das medidas.
     */
    readonly refractionMeasure: ChannelSlot<true>;
    /**
     * O carimbo de cada pixel, série por páginas do canal 037 (spec 042, T047): uma página por pixel, válida na época
     * corrente da série.
     */
    readonly refractionStamps: ChannelSlot<true>;
    /** O registro de cada bloco 2 × 2, série por páginas do canal 037 (spec 042, T047): uma página por bloco. */
    readonly refractionBlocks: ChannelSlot<true>;
    /** Os fins de caminho guardados, série por páginas do canal 037 (spec 042, T047): uma página por ladrilho 8 × 8. */
    readonly refractionEnds: ChannelSlot<true>;
    /** O sinal de cada pixel, séries temporais (spec 037; spec 042, T047): a radiância, o albedo e a fração com ruído. */
    readonly refractionRadiance: ChannelSlot<true>;
    readonly refractionAlbedo: ChannelSlot<true>;
    readonly refractionNoise: ChannelSlot<true>;
    /** O estado do quadro (a pilha de meios da câmera): a fatia do quadro, que o pedido do volume seguinte lê. */
    readonly refractionFrame: ChannelSlot<true>;
}

/** Resource de trabalho do `RefractionFlow` (spec 039). */
/**
 * Vagas por pixel que os buffers comportam (`REFRACTION_ENDS_SLOTS`): o teto de `transport.pathSlots`, que diz quantas
 * a cadeia usa (`REFRACTION_CHAIN_SLOTS`, constante de preparação dos kernels).
 */
const CHAIN_SLOTS = 8;
/** Os fins de caminho guardados (`refraction_ends.wgsl`): o cabeçalho, o lado do ladrilho e as palavras de uma página. */
const ENDS_HEADER = 4;
const ENDS_TILE = 8;
/**
 * Registros de uma página (os pixels do ladrilho); cada um com 9 palavras por fim, 8 do fecho, a marca do recálculo, o
 * contador dos nós e 12 por nó.
 */
const ENDS_PAGE_RECORDS = ENDS_TILE * ENDS_TILE;
const ENDS_NODES = 8;
const ENDS_PAGE_WORDS = ENDS_PAGE_RECORDS * (10 * CHAIN_SLOTS + 8 + 1 + 12 * ENDS_NODES);
/** As páginas crescem em passos destes. */
const ENDS_PAGE_STEP = 256;

class RefractionWork extends FlowWork {
    static readonly schema = new StructSchema('RefractionWork', {});
}

type Ctx = TransitionContext<RefractionSlots>;

const compute = (id: string, shader: WgslModule, entry: string): PipelineDescriptor => ({
    id,
    role: 'compute',
    shader,
    entryPoints: [entry],
});

const QUEUE = compute('refraction_queue', refractionQueue, 'refraction_queue_main');
const QUEUE_COUNT = compute(
    'refraction_queue_count',
    refractionQueue,
    'refraction_queue_count_main',
);

/** Os acertos da reta da câmera na onda e os meios dela pelos fechamentos avaliados (spec 039). */
const CAMERA_HITS = compute(
    'refraction_camera_hits',
    refractionCamera,
    'refraction_camera_hits_main',
);
const CAMERA = compute('refraction_camera', refractionCamera, 'refraction_camera_main');
/** Entradas da onda da câmera: as instâncias distintas da reta e o volume (`REFRACTION_CAMERA_SEEN` + 1). */
const CAMERA_WAVE = 33;

/** Os argumentos indiretos de cada rodada (os grupos pelas vagas vivas, no máximo os da grade da onda). */
const CHAIN_ARGS: PipelineDescriptor = {
    ...compute('refraction_chain_args', refractionChainArgs, 'refraction_chain_args_main'),
    constants: { REFRACTION_CHAIN_GROUPS: RAY_WAVE_GRID_GROUPS },
};
/** Os kernels dos meios da câmera: todo traçado os usa (a cadeia e a óptica da água ampla). */
const CAMERA_FIXED = [CAMERA_HITS, CAMERA];
/** Os kernels da cadeia (com o tamanho do bloco: `REFRACTION_CHAIN_PIXELS`): só com pixel na fila de caminhos. */
const CHAIN_KERNELS = [
    'reset',
    'chunk',
    'roots',
    'hit',
    'light',
    'follow',
    'swap',
    'resolve',
    'relight_mark',
    'relight_put',
    'relight_gather',
    'relight_next',
] as const;
type ChainKernel = (typeof CHAIN_KERNELS)[number];
/**
 * Os kernels da tela (a mudança de cada bloco traçado e a reconstrução da meia resolução): não dependem do tamanho do
 * bloco da cadeia e servem também aos blocos da óptica da água ampla.
 */
const SCREEN_KERNELS = ['change', 'upsample'] as const;
type ScreenKernel = (typeof SCREEN_KERNELS)[number];
/** Os kernels da óptica da água ampla de orçamento fixo (spec 050; `refraction_sheet.wgsl`). */
const SHEET_KERNELS = [
    'reset',
    'next',
    'roots',
    'light_first',
    'branch',
    'trace',
    'light_ends',
    'resolve',
] as const;
type SheetKernel = (typeof SHEET_KERNELS)[number];
/**
 * Em quantos blocos a tela é traçada pela óptica da água ampla: o registro por bloco 2 × 2 e as duas entradas da onda
 * dele (~1 kB) são alocados para a tela sobre este número — memória fixa pela tela, com ou sem água nela.
 */
const SHEET_SCREEN_CHUNKS = 4;

/** O valor de um campo de um registro lido de volta (o campo vem como lista de um valor, por ter `count`). */
function wordOf(value: unknown): number {
    if (typeof value === 'number') return value;
    return (value as ArrayLike<number> | undefined)?.[0] ?? 0;
}

/** A série das medidas do traçado, as decisões que saem dela e os parâmetros (`refraction_measure.wgsl`). */
const MEASURE_SERIES = 'refraction_measure';
const MEASURE_DECISION = 'refraction_decision';
const MEASURE_PARAMS = 'refraction_measure_params';
/** A série por páginas dos carimbos por pixel (spec 042, T047). */
const STAMPS_SERIES = 'refraction_stamps';
/** A série por páginas do registro dos blocos 2 × 2 (spec 042, T047). */
const BLOCKS_SERIES = 'refraction_blocks';
/** A série por páginas dos fins de caminho guardados (spec 042, T047). */
const ENDS_SERIES = 'refraction_ends';
/** Palavras do carimbo de um pixel (`vec4u`): uma página da série. */
const STAMP_WORDS = 4;

/** Rodadas além da mais funda com caminho vivo nas últimas leituras. */
const ROUND_MARGIN = 2;
/** Palavras do cabeçalho da cadeia (`REFRACTION_CHAIN_HEADER`). */
const CHAIN_HEADER = 8;
/** Pixels do bloco na conta do que uma ligação de storage comporta quando o adaptador não diz o limite dela. */
const CHAIN_PIXELS_FIRST = 1 << 16;
/**
 * O teto de memória do traçado: em quantos blocos de pixels a tela inteira refratando é traçada (um representante por
 * bloco 2 × 2 de pixels). As vagas e a onda de um bloco de pixels custam ~13,6 kB por pixel dele (as duas entradas da
 * onda por vaga, a cadeia, a dispersão adiada e as listas): com a fila inteira num bloco só, a água cobrindo a tela a
 * 1280 × 720 pedia 3,1 GB. Com a tela em `CHAIN_SCREEN_CHUNKS` blocos o bloco não passa de 1/`CHAIN_SCREEN_CHUNKS`
 * disso (0,78 GB a 1280 × 720), e a fila maior que ele é traçada em vários blocos no mesmo quadro. A troca é memória
 * por tempo: cada bloco a mais repete as rodadas (até `maxInterfaces + 1`, ~8 despachos cada) e os blocos do recálculo
 * dos fins guardados encolhem junto.
 */
const CHAIN_SCREEN_CHUNKS = 4;
/** O menor teto do bloco (telas pequenas: o custo fixo das rodadas de um bloco não compensa abaixo disto). */
const CHAIN_PIXELS_FLOOR = 1 << 12;

/** Os pixels de um bloco no teto de memória, para a tela de `blocks` blocos 2 × 2. */
function chainPixelsBudget(blocks: number): number {
    return Math.max(CHAIN_PIXELS_FLOOR, Math.ceil(blocks / CHAIN_SCREEN_CHUNKS));
}

/** As passadas de um bloco da tela pela óptica da água ampla (função de módulo: o estágio só a chama). */
function recordSheets(
    pass: ComputePass,
    bind: (pass: ComputePass, kernel: Kernel) => void,
    wave: RayWave,
    bound: BoundFlow,
    plan: TracePlan,
): void {
    const W = WORKGROUP_SIZE.value;
    const k = plan.sheet;
    const n = plan.sheetBlocks;
    bind(pass, k.reset);
    pass.dispatch.workgroups(1);
    for (let c = 0; c < plan.sheetChunks; c++) {
        bind(pass, k.next);
        pass.dispatch.workgroups(1);
        // O acerto do raio da câmera na folha, o material dele e a luz da parte que não atravessa (a espuma).
        wave.reset(pass, bound);
        bind(pass, k.roots);
        pass.dispatch.invocations(n, W);
        wave.shade(pass, bound);
        bind(pass, k.light_first);
        pass.dispatch.invocations(n, W);
        // A interface: os dois lobos e a luz das fontes nela; depois os dois raios, o material e a luz nos acertos.
        bind(pass, k.branch);
        pass.dispatch.invocations(n, W);
        wave.reset(pass, bound);
        bind(pass, k.trace);
        pass.dispatch.invocations(n, W);
        wave.shade(pass, bound);
        bind(pass, k.light_ends);
        pass.dispatch.invocations(2 * n, W);
        bind(pass, k.resolve);
        pass.dispatch.invocations(n, W);
    }
}

/** Os buffers de um bloco. */
interface ChainBuffers {
    readonly pixels: number;
    readonly paths: StorageBufferSpec;
    /** A dispersão adiada de cada vaga. */
    readonly splits: StorageBufferSpec;
    readonly queue: StorageBufferSpec;
    /** Os argumentos indiretos da rodada (os grupos pelas vagas vivas). */
    readonly args: IndirectBufferSpec;
}

type Compute = ReturnType<BoundFlow['compute']>;

/** Um kernel do plano: o nome e o pipeline pronto no quadro (buscado a cada `dispatch`). */
interface Kernel {
    readonly id: string;
    /** É da cadeia de caminhos (sem ele pronto, a óptica da água ampla ainda traça). */
    readonly chain: boolean;
    pipeline: Compute | undefined;
}

/**
 * O que o `dispatch` grava, montado quando um evento marca o estágio: os nomes dos kernels (os da câmera e os da
 * cadeia no tamanho de bloco atual), os argumentos indiretos das rodadas e as invocações do passo de grade. Os
 * pipelines não ficam guardados: o motor não avisa quando um perde as fontes ou é trocado, então o `dispatch` os busca
 * pelo nome e confere a prontidão a cada quadro.
 */
interface TracePlan {
    /**
     * Os kernels do traçado: os que todo traçado usa (os da câmera, os da tela e os da óptica da água ampla) e, com
     * pixel na fila, os da cadeia de caminhos (`Kernel.chain`).
     */
    readonly all: readonly Kernel[];
    readonly cameraHits: Kernel;
    readonly camera: Kernel;
    readonly chainArgs: Kernel;
    readonly kernels: Readonly<Record<ChainKernel, Kernel>> | undefined;
    readonly screens: Readonly<Record<ScreenKernel, Kernel>>;
    readonly sheet: Readonly<Record<SheetKernel, Kernel>>;
    /** Os blocos 2 × 2 de um bloco da óptica da água ampla e quantos blocos cobrem a tela. */
    readonly sheetBlocks: number;
    readonly sheetChunks: number;
    readonly args: IndirectBufferSpec;
    readonly grid: number;
    /** Os blocos do recálculo dos fins opacos: os registros das páginas, tantos por bloco quantos pixels a cadeia tem. */
    readonly relights: number;
}

/** As medidas do traçado na janela da série e as decisões que saem delas (uma invocação). */
const MEASURE = compute('refraction_measure', refractionMeasure, 'refraction_measure_main');

/**
 * As medidas lidas de volta (`RefractionDecision`): a maior fila e as maiores rodadas com caminho vivo da janela
 * (`NONE`: vivo depois da última dada), com a tela e o teto de rodadas para que foram medidas.
 */
interface Measured {
    readonly queue: number;
    readonly rounds: number;
    readonly blocks: number;
    readonly full: number;
    /** Há representante de folha de água ampla no quadro (traçado fora da fila). */
    readonly sheets: boolean;
}

/** O kernel da mudança da cena por bloco (só lê as marcas de movimento do traçado anterior). */
const GRADIENT = compute('refraction_gradient', refractionGradient, 'refraction_gradient_main');

/**
 * O estado do estágio: sem leitura em voo (`idle`) ou à espera das decisões pedidas de volta (`reading`). Muda só pela
 * tabela de transições (`frameRecorded`, `readDelivered`).
 */
type MeasureState = 'idle' | 'reading';

/**
 * Estágio da refração traçada (Camada 3, spec 034, R1): depois do pedido por pixel (o desenho dos transmissivos no
 * forward), compacta os pixels com pedido numa fila (a contagem também no estado do quadro), acha os meios em que a
 * câmera está e traça cada pixel da fila por despacho indireto — a contagem nunca volta à CPU. Os kernels que sombreiam
 * acertos compõem as funções `material` da cena (como a iluminação global) e são refeitos quando o conjunto muda (os
 * anteriores valem até os novos compilarem). Fase `forward`, depois dos opacos, dos sprites e da superfície da água,
 * antes da composição dos transmissivos e da água. Sem o pedido alocado (nenhum transmissivo desenhado com a refração),
 * sem a estrutura de raios ou desligada, não traça. Declara a cada quadro se produziu a `radiance` (a composição só
 * desenha quando sim). Com o gradiente temporal alocado (por quem filtra o traçado ou recomeça históricos), antes do
 * traçado, mede-o: a mudança da cena em cada bloco de pixels, pelas marcas de movimento que o traçado do quadro anterior
 * deixou (um caminho que tocou uma instância que se moveu), sem raio a mais.
 */
export class RefractionFlow extends Flow<RefractionSlots, MeasureState> {
    readonly type = 'RefractionFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.descriptor(Refraction.schema, 'request'),
        use.pool(Transform.worldInverseSchema.name),
    ];
    readonly slots: RefractionSlots;
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<MeasureState, Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly world: World;
    private readonly countToArgs: CountToArgs;
    /** A onda dos acertos (spec 039): os da reta da câmera e os dos caminhos. */
    private readonly wave: RayWave;
    private readonly work: WorkContext;
    /** Pixels da cadeia alocada (0 = nenhuma). */
    private chainPixels = 0;
    /** Os kernels da cadeia a preparar (o bloco ou os orçamentos mudaram). */
    private chainPending = false;
    /** Algum pixel já entrou na fila de caminhos (as medidas): a cadeia tem tamanho e kernels. Não volta atrás. */
    private chainUsed = false;
    /** Os kernels da cadeia do tamanho atual foram declarados (os a liberar quando o bloco ou os orçamentos mudam). */
    private chainPrepared = false;
    private argsPrepared = false;
    /** Os orçamentos com que os kernels da tela foram declarados ('' = nenhum). */
    private screenKey = '';
    /** Os kernels da cadeia prontos no quadro (sem eles, só a óptica da água ampla traça). */
    private chainReady = false;
    /** Blocos 2 × 2 de um bloco da óptica da água ampla (0 = nada alocado). */
    private sheetBlocks = 0;
    /** Os orçamentos do transporte com que os kernels da cadeia foram nomeados (spec 042, T068). */
    private budgetKey = '';
    private budget: Readonly<Record<string, number>> = {};
    /** Os orçamentos da luz que o módulo da óptica da água ampla declara. */
    private sheetBudget: Readonly<Record<string, number>> = {};
    private prepared = false;
    /** Fontes ligadas (outras = religa). */
    private bound: readonly unknown[] = [];
    /** A contagem da fila, quando ligada, e o lugar da conversão dela em argumentos de despacho. */
    private queueCount: IndirectBufferSpec | undefined;
    private queueArgs = 0;
    /** Pixels do pedido (o despacho da fila). */
    private pixels = 0;
    /** Blocos 2×2 do pedido: o teto da fila (um representante por bloco no quadro). */
    private blocks = 0;
    /** Blocos e pixels com que o registro dos blocos e os carimbos foram alocados (0 = nenhum). */
    private blocksAllocated = 0;
    private pixelsAllocated = 0;
    /** Ladrilhos e páginas com que os fins de caminho foram alocados (0 = nenhum). */
    private endTiles = 0;
    private endPages = 0;
    /** Há o que traçar neste quadro (estrutura de raios, câmera, ligada). */
    private tracing = false;
    /** Revisão das funções `material` dos kernels de material da onda. */
    private materialRevision = -1;
    /** Invocações do gradiente temporal (uma por bloco). */
    private strata = 0;
    /** O kernel do gradiente temporal, depois que um consumidor o alocou. */
    private gradient: string | undefined;
    /**
     * As ligações, os tamanhos, os kernels e o plano do despacho esperam ser refeitos: só os eventos os marcam (a
     * refração ou a estrutura de raios enviadas, os slots, um pipeline pronto, um recurso que entra ou sai) — e o alvo do
     * pedido ou o do gradiente trocados (quem os aloca é o desenho) e a revisão dos materiais, vistos por comparação.
     */
    private setupDirty = true;
    /**
     * O alvo do pedido, o do gradiente, o da fila e a revisão dos materiais da última vez. O gradiente e a fila são
     * temporários (spec 043): a C2 os troca de textura quando a ordem do quadro muda, e as ligações feitas aqui são
     * refeitas.
     */
    private seenRequest: unknown;
    private seenGradient: unknown;
    private seenQueue: unknown;
    private seenRevision: number | undefined;
    /** O quadro gravou as medidas (a série e as decisões tiradas dela): enviado o quadro, o estágio as lê de volta. */
    private measureRecorded = false;
    /** As medidas em vigor (sem leitura ainda: a tela inteira em blocos, o teto de rodadas, o primeiro tamanho). */
    private measured: Measured | undefined;
    /** O teto de rodadas da cena (as interfaces mais uma) e a continuidade da série das medidas escrita. */
    private fullRounds = 1;
    private writtenContinuous = false;
    /** Blocos e rodadas a despachar no quadro. */
    private chunkCount = 0;
    private roundCount = 0;
    /** Os kernels da fila e os do traçado prontos, e se o traçado escreve as radiâncias no quadro. */
    private queuePlan = false;
    private plan: TracePlan | undefined;
    private producing = false;
    /** Os cancelamentos das escutas do barramento. */
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        const work = new RefractionWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            refraction: slot.singleton(Refraction.schema, {
                access: 'write',
                descriptors: ['queue', 'gradient', 'queueCount', 'roundCount'],
            }),
            rays: slot.singleton(RayScene.schema, { optional: true }),
            camera: slot.singleton(Camera.schema),
            cameras: slot.pool(Camera.matricesSchema.name, { optional: true }),
            time: slot.singleton(Time.schema, { optional: true }),
            work: slot.work(() => work),
            ...refractionHitSlots,
            ...refractionTraceSlots,
            ...refractionSignalSlots,
            ...refractionFrameSlot,
            ...lightStateSlot,
            refractionMeasure: slot.channel(RefractionWork.schema, MEASURE_SERIES, {
                optional: true,
            }),
            refractionStamps: slot.channel(RefractionWork.schema, STAMPS_SERIES, {
                optional: true,
            }),
            refractionBlocks: slot.channel(RefractionWork.schema, BLOCKS_SERIES, {
                optional: true,
            }),
            refractionEnds: slot.channel(RefractionWork.schema, ENDS_SERIES, {
                optional: true,
            }),
        };
        this.resources = ctx.resources;
        this.world = ctx.world;
        work.use({ descriptors: () => this.ownDescriptors() });
        this.countToArgs = new CountToArgs(this.work, { discriminator: 'refraction_queue' });
        this.wave = new RayWave(this.work, 'refraction');
        this.offs = [
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (r instanceof Refraction || r instanceof RayScene) this.setupDirty = true;
            }),
            ctx.events.on('resourcesChanged', () => {
                this.setupDirty = true;
            }),
        ];
        const changed = {
            run: (): void => {
                this.setupDirty = true;
            },
        };
        this.transitions = {
            '*': {
                framePrepare: {
                    run: (_e, c) => {
                        // Nada por quadro: só com um evento (uma leitura de volta que chegou também marca), ou com o
                        // alvo do pedido, o do gradiente ou a revisão dos materiais trocados.
                        const s = c.bound.slots;
                        const refraction = s.refraction.resource;
                        if (
                            (s.refractionMeasure?.age(1) === 1) !== this.writtenContinuous
                            || this.resources.textureOf(refraction, 'request') !== this.seenRequest
                            || this.resources.textureOf(refraction, 'gradient')
                                !== this.seenGradient
                            || this.resources.textureOf(refraction, 'queue') !== this.seenQueue
                            || (s.rays?.resource as RayScene | undefined)?.materialRevision
                                !== this.seenRevision
                        )
                            this.setupDirty = true;
                        if (this.setupDirty) this.prepare(c);
                        // Os kernels prontos agora (o motor não avisa quando um perde as fontes): a composição lê as
                        // radiâncias só no quadro em que o traçado as escreve.
                        this.producing = this.resolveKernels(c.bound);
                        c.produced(refraction, 'radiance', this.producing);
                    },
                },
                // Os slots de volta: uma leitura pedida antes se perdeu.
                slotsResolved: { ...changed, to: 'idle' },
                slotChanged: changed,
                slotLost: changed,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                // Pools realocados (a arena da GPU que se move, T060i): a C2 religa.
                poolReallocated: changed,
            },
            // Enviado um quadro que gravou as medidas, as decisões são lidas de volta (uma leitura em voo por vez).
            idle: {
                frameRecorded: {
                    route: (_e, c) => {
                        if (!this.measureRecorded) return 'idle';
                        this.measureRecorded = false;
                        c.read(this.work.work, MEASURE_DECISION);
                        return 'reading';
                    },
                },
                readDelivered: 'ignore',
            },
            // A leitura chegou: as decisões valem a partir do preparo do quadro seguinte.
            reading: {
                frameRecorded: 'ignore',
                readDelivered: {
                    to: 'idle',
                    run: (e) => {
                        if (e.type === 'readDelivered') this.applyMeasures(e.record);
                    },
                },
            },
        };
    }

    /**
     * Zera a contagem, compacta a fila, copia a contagem para o estado do quadro, deriva os argumentos do traçado, acha
     * os meios da câmera e traça.
     */
    dispatch(frame: Frame, bound: BoundFlow<RefractionSlots>): void {
        const count = this.queueCount;
        if (count === undefined || this.pixels === 0 || !this.queuePlan) return;
        const queue = bound.pipelines.get(QUEUE.id);
        const queueCount = bound.pipelines.get(QUEUE_COUNT.id);
        if (
            queue?.role !== 'compute'
            || !queue.ready
            || queueCount?.role !== 'compute'
            || !queueCount.ready
        )
            return;
        frame.clear(count, 0, 4);
        // Os representantes e os outros pixels da fila e os representantes de folha (as palavras 9 a 11 da contagem).
        frame.clear(count, 36, 12);
        frame.compute('RefractionFlow.queue', (pass) => {
            pass.bind.setPipeline(queue.spec);
            queue.bindTo(pass.bind);
            pass.dispatch.invocations(this.pixels, WORKGROUP_SIZE.value);
            pass.bind.setPipeline(queueCount.spec);
            queueCount.bindTo(pass.bind);
            pass.dispatch.workgroups(1);
        });
        this.countToArgs.recordFixed(frame, this.queueArgs);
        const plan = this.plan;
        if (plan !== undefined && this.producing) this.trace(frame, bound, plan);
        // As medidas do quadro (a fila e as rodadas com caminho vivo) na janela da série, e as decisões que saem dela:
        // a CPU só as lê de volta.
        const measure = bound.pipelines.get(MEASURE.id);
        const series = bound.slots.refractionMeasure;
        if (measure?.role !== 'compute' || !measure.ready || series === undefined) return;
        frame.compute('RefractionFlow.measure', (pass) => {
            pass.bind.setPipeline(measure.spec);
            measure.bindTo(pass.bind);
            pass.dispatch.workgroups(1);
        });
        series.written();
        this.measureRecorded = true;
    }

    /** O traçado: a reta da câmera, os blocos de pixels da fila em rodadas e o fechamento. */
    private trace(frame: Frame, bound: BoundFlow<RefractionSlots>, plan: TracePlan): void {
        const W = WORKGROUP_SIZE.value;
        const bind = (pass: ComputePass, kernel: Kernel): void => {
            const p = kernel.pipeline!;
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
        };
        // A cadeia de caminhos só com os kernels dela prontos (com pixel na fila); a óptica da água ampla, sempre.
        const k = this.chainReady ? plan.kernels : undefined;
        // O gradiente temporal, quando um consumidor o alocou e o kernel dele está pronto.
        const measure =
            this.gradient === undefined ? undefined : bound.pipelines.get(this.gradient);
        const gradient = measure?.role === 'compute' && measure.ready ? measure : undefined;
        // Os blocos e as rodadas do quadro (as decisões da GPU lidas de volta, aplicadas quando chegam). Rodadas
        // por bloco: um acerto por vaga em cada uma — a câmera e as interfaces seguintes até o teto da cena
        // (`Refraction.maxInterfaces`); a vaga que ainda segue depois conta como truncada.
        const chunks = this.chunkCount;
        const rounds = this.roundCount;
        const relights = plan.relights;
        frame.compute('RefractionFlow.trace', (pass) => {
            this.wave.reset(pass, bound);
            bind(pass, plan.cameraHits);
            pass.dispatch.workgroups(1);
            this.wave.shade(pass, bound);
            bind(pass, plan.camera);
            pass.dispatch.workgroups(1);
            // A mudança por bloco lê as marcas do traçado anterior, antes que este as reescreva.
            if (gradient !== undefined) {
                pass.bind.setPipeline(gradient.spec);
                gradient.bindTo(pass.bind);
                pass.dispatch.invocations(this.strata, W);
            }
            // Os blocos de pixels da fila: as vagas, as rodadas fixas (um acerto por vaga, o material por classe e a
            // continuação) e o fechamento por pixel. O bloco além da fila do quadro só passa pelos laços vazios.
            if (k !== undefined) {
                bind(pass, k.reset);
                pass.dispatch.workgroups(1);
            }
            for (let c = 0; k !== undefined && c < chunks; c++) {
                bind(pass, k.chunk);
                pass.dispatch.workgroups(1);
                bind(pass, k.roots);
                pass.dispatch.invocations(plan.grid, W);
                bind(pass, plan.chainArgs);
                pass.dispatch.workgroups(1);
                // Cada rodada despacha os grupos das vagas vivas (argumentos gravados na GPU): a rodada vazia não custa a
                // grade.
                for (let r = 0; r < rounds; r++) {
                    this.wave.reset(pass, bound);
                    bind(pass, k.hit);
                    pass.dispatch.workgroupsIndirect(plan.args, 0);
                    this.wave.shade(pass, bound, plan.args);
                    // A luz dos pontos opacos atingidos (spec 034 T078), fora da continuação.
                    bind(pass, k.light);
                    pass.dispatch.workgroupsIndirect(plan.args, 0);
                    bind(pass, k.follow);
                    pass.dispatch.workgroupsIndirect(plan.args, 0);
                    bind(pass, k.swap);
                    pass.dispatch.workgroups(1);
                    bind(pass, plan.chainArgs);
                    pass.dispatch.workgroups(1);
                }
                bind(pass, k.resolve);
                pass.dispatch.invocations(plan.grid, W);
            }
            // A água ampla (spec 050): por bloco da tela, uma interface, um raio refletido e um refratado.
            recordSheets(pass, bind, this.wave, bound, plan);
            // A mudança de cada bloco traçado (o gradiente temporal da reconstrução), com todos os blocos fechados.
            bind(pass, plan.screens.change);
            pass.dispatch.invocations(this.blocks, W);
            // O recálculo dos fins opacos guardados (spec 042, T049), com todos os registros do quadro fechados: em
            // blocos de registros pelas páginas, os acertos na onda, o material, a luz do ponto opaco e a soma no
            // registro. Sem as luzes mudando, os kernels saem sem gravar (a onda fica vazia).
            for (let c = 0; k !== undefined && c < relights; c++) {
                bind(pass, k.relight_mark);
                pass.dispatch.invocations(plan.grid, W);
                this.wave.reset(pass, bound);
                bind(pass, k.relight_put);
                pass.dispatch.invocations(plan.grid, W);
                this.wave.shade(pass, bound);
                bind(pass, k.light);
                pass.dispatch.invocations(plan.grid, W);
                bind(pass, k.relight_gather);
                pass.dispatch.invocations(plan.grid, W);
                bind(pass, k.relight_next);
                pass.dispatch.workgroups(1);
            }
            // A meia resolução: cada pixel pedido pelos representantes do quadro em volta.
            bind(pass, plan.screens.upsample);
            pass.dispatch.invocations(this.pixels, W);
        });
        this.written(bound);
    }

    /**
     * O ponto mostrado e o último traçado de agora estão nas fatias correntes dos canais: o quadro seguinte os lê como
     * os anteriores.
     */
    private written(bound: BoundFlow<RefractionSlots>): void {
        bound.slots.refractionHit?.written();
        bound.slots.refractionTrace?.written();
        bound.slots.refractionStamps?.written();
        bound.slots.refractionBlocks?.written();
        bound.slots.refractionEnds?.written();
        bound.slots.refractionRadiance?.written();
        bound.slots.refractionAlbedo?.written();
        bound.slots.refractionNoise?.written();
        bound.slots.refractionFrame?.written();
    }

    /**
     * As medidas de uma leitura que chegou (`readDelivered`): valem se foram tiradas para a tela e o teto de rodadas de
     * agora; outras que as em vigor marcam o estágio — os blocos e as rodadas do despacho e o tamanho das vagas e das
     * páginas saem delas no preparo (`buildPlans`, `syncPaths`, `syncEnds`).
     */
    private applyMeasures(m: Record<string, unknown> | undefined): void {
        if (m === undefined) return;
        const blocks = wordOf(m.blocks);
        const full = wordOf(m.full);
        if (blocks !== this.blocks || full !== this.fullRounds) return;
        const queue = wordOf(m.queue);
        const rounds = wordOf(m.rounds);
        const sheets = wordOf(m.sheets) > 0;
        if (
            this.measured?.queue === queue
            && this.measured.rounds === rounds
            && this.measured.sheets === sheets
        )
            return;
        this.measured = { queue, rounds, blocks, full, sheets };
        this.setupDirty = true;
    }

    /** Libera os kernels da contagem (os buffers são do `RefractionWork` e saem da cena com ele). */
    override dispose(): void {
        for (const off of this.offs) off();
        this.plan = undefined;
        this.queuePlan = false;
        this.countToArgs.destroy();
        super.dispose();
    }

    private get core(): EngineCore {
        return this.work.core;
    }

    /** A cadeia pelos pixels de um bloco, o registro dos blocos e os carimbos pela tela (spec 039). */
    private ownDescriptors(): readonly GPUDescriptor[] {
        const out: GPUDescriptor[] = [
            // As medidas do traçado: a série da janela, as decisões (lidas de volta) e os parâmetros (por evento).
            {
                ...wordBuffer(MEASURE_SERIES, REFRACTION_MEASURE_WORDS * 4),
                history: { depth: 2 },
            },
            {
                id: MEASURE_DECISION,
                role: 'storage-rw',
                schema: RefractionDecisionSchema,
                upload: 'never',
                count: 1,
            },
            {
                id: MEASURE_PARAMS,
                role: 'uniform',
                schema: RefractionMeasureParamsSchema,
                upload: 'never',
            },
        ];
        const px = this.chainPixels;
        if (px > 0)
            out.push(
                {
                    id: 'refraction_chain',
                    role: 'storage-rw',
                    schema: RefractionChainSchema,
                    upload: 'never',
                    count: px * CHAIN_SLOTS,
                },
                {
                    id: 'refraction_chain_splits',
                    role: 'storage-rw',
                    schema: RefractionSplitSchema,
                    upload: 'never',
                    count: px * CHAIN_SLOTS,
                },
                // O cabeçalho, as duas listas das vagas vivas e o contador de vagas de lobo menor por pixel.
                wordBuffer(
                    'refraction_chain_header',
                    (CHAIN_HEADER + 2 * CHAIN_SLOTS * px + px) * 4,
                ),
                wordBuffer('refraction_chain_args', 16, 'indirect'),
            );
        // A óptica da água ampla: o registro de cada bloco 2 × 2 de um bloco da tela e o cabeçalho (o bloco corrente).
        if (this.sheetBlocks > 0)
            out.push(
                {
                    id: 'refraction_sheets',
                    role: 'storage-rw',
                    schema: RefractionSheetSchema,
                    upload: 'never',
                    count: this.sheetBlocks,
                },
                wordBuffer('refraction_sheet_header', 16),
            );
        if (this.blocksAllocated > 0)
            out.push(
                {
                    id: BLOCKS_SERIES,
                    role: 'storage-rw',
                    schema: RefractionBlockSchema,
                    upload: 'never',
                    count: this.blocksAllocated,
                    // Série por páginas do canal 037, uma página por bloco (spec 042, T047).
                    history: {
                        depth: 1,
                        pages: { record: RefractionBlockSchema.stride, arena: BLOCKS_SERIES },
                    },
                },
                // O carimbo de cada pixel (o quadro, a distância do pedido, a luminância e a energia truncada): série por
                // páginas do canal 037, uma página por pixel (spec 042, T047).
                {
                    ...wordBuffer(
                        STAMPS_SERIES,
                        this.pixelsAllocated * STAMP_WORDS * Uint32Array.BYTES_PER_ELEMENT,
                    ),
                    history: {
                        depth: 1,
                        // Os carimbos das páginas na arena da GPU (spec 042, D8).
                        pages: {
                            record: STAMP_WORDS * Uint32Array.BYTES_PER_ELEMENT,
                            arena: STAMPS_SERIES,
                        },
                    },
                },
            );
        // Os fins de caminho: o cabeçalho, a entrada de cada ladrilho e as páginas.
        // Série por páginas do canal 037 (spec 042, T047): o cabeçalho e a tabela antes da primeira página.
        if (this.endTiles > 0)
            out.push({
                ...wordBuffer(
                    ENDS_SERIES,
                    (ENDS_HEADER + this.endTiles + this.endPages * ENDS_PAGE_WORDS)
                        * Uint32Array.BYTES_PER_ELEMENT,
                ),
                history: {
                    depth: 1,
                    pages: {
                        record: ENDS_PAGE_WORDS * Uint32Array.BYTES_PER_ELEMENT,
                        offset: (ENDS_HEADER + this.endTiles) * Uint32Array.BYTES_PER_ELEMENT,
                        arena: ENDS_SERIES,
                        // O registro dos fins usa atômicos: ele fica no buffer próprio (D8).
                        atomics: true,
                    },
                },
            });
        return out;
    }

    private own<B>(id: string): B {
        return this.resources.bufferOf(this.work.work, id) as B;
    }

    /** A cadeia que a C2 alocou (ou `undefined` antes do primeiro dimensionamento). */
    private get paths(): ChainBuffers | undefined {
        if (this.chainPixels === 0) return undefined;
        return {
            pixels: this.chainPixels,
            paths: this.own('refraction_chain'),
            splits: this.own('refraction_chain_splits'),
            queue: this.own('refraction_chain_header'),
            args: this.own('refraction_chain_args'),
        };
    }

    /** O kernel `k` da cadeia para o tamanho de bloco de `b`. */
    private chainId(b: ChainBuffers, k: ChainKernel): string {
        return `refraction_chain_${k}:${b.pixels}:${this.budgetKey}`;
    }

    /** O kernel `k` da tela para os orçamentos atuais. */
    private screenId(k: ScreenKernel): string {
        return `refraction_chain_${k}:${this.budgetKey}`;
    }

    /** O kernel `k` da óptica da água ampla para os orçamentos atuais. */
    private sheetId(k: SheetKernel): string {
        return `refraction_sheet_${k}:${this.budgetKey}`;
    }

    /**
     * Os orçamentos do transporte (spec 042, T068): constantes de preparação dos kernels da cadeia. Mudaram (o perfil, um
     * ajuste): os kernels de antes saem e os novos são preparados.
     */
    private syncBudget(c: Ctx, refraction: Refraction): void {
        const d = refraction.data;
        const key = `${d.path_slots}.${d.scatter_steps}.${d.exact_lights}.${d.light_candidates}`;
        if (key === this.budgetKey) return;
        const b = this.paths;
        if (b !== undefined && this.chainPrepared)
            for (const k of CHAIN_KERNELS) c.release(this.chainId(b, k));
        this.chainPrepared = false;
        if (this.screenKey !== '') {
            for (const k of SCREEN_KERNELS) c.release(this.screenId(k));
            for (const k of SHEET_KERNELS) c.release(this.sheetId(k));
        }
        this.screenKey = '';
        this.budgetKey = key;
        this.budget = {
            REFRACTION_CHAIN_SLOTS: d.path_slots,
            REFRACTION_SCATTER_STEPS: d.scatter_steps,
            RAY_EXACT_LIGHTS: d.exact_lights,
            RAY_LIGHT_CANDIDATES: d.light_candidates,
        };
        this.sheetBudget = {
            REFRACTION_SCATTER_STEPS: d.scatter_steps,
            RAY_EXACT_LIGHTS: d.exact_lights,
            RAY_LIGHT_CANDIDATES: d.light_candidates,
        };
        this.chainPending = true;
    }

    /**
     * Com o pedido alocado (por quem desenha os transmissivos), aloca a fila, a contagem, o estado do quadro e as
     * radiâncias, liga-os (religa quando mudam: redimensionamento), prepara os kernels e escreve o uniform do quadro.
     */
    private prepare(c: Ctx): void {
        this.setupDirty = false;
        this.plan = undefined;
        this.queuePlan = false;
        this.producing = false;
        const refraction = c.bound.slots.refraction.resource as Refraction;
        const scene = c.bound.slots.rays?.resource as RayScene | undefined;
        this.seenRequest = this.resources.textureOf(refraction, 'request');
        this.seenGradient = this.resources.textureOf(refraction, 'gradient');
        this.seenRevision = scene?.materialRevision;
        if (this.seenRequest === undefined) {
            this.pixels = 0;
            return;
        }
        const R = refractionResources;
        const request = this.resources.textureOf(refraction, 'request')!;
        // As medidas em vigor valem para a tela e o teto de rodadas para que foram tiradas.
        this.fullRounds = refraction.maxInterfaces + 1;
        const blocks = Math.ceil(request.width / 2) * Math.ceil(request.height / 2);
        if (
            this.measured !== undefined
            && (this.measured.blocks !== blocks || this.measured.full !== this.fullRounds)
        )
            this.measured = undefined;
        this.syncEnds(c, request.width, request.height);
        // O gradiente temporal só quando um consumidor o alocou.
        const measures = this.resources.textureOf(refraction, 'gradient') !== undefined;
        // As texturas e onde cada uma é ligada (o gradiente lê as marcas de movimento no alfa do albedo).
        const textures = [
            ['request', [R.request]],
            ['queue', [R.queueOut, R.queueIn]],
            ...(measures ? ([['gradient', [R.gradientOut]]] as const) : []),
        ] as const;
        for (const [id] of textures.slice(1)) this.resources.ensureAllocated(refraction, id);
        // O estado do quadro: ligado pelo canal (a fatia do quadro; a anterior é do pedido do volume).
        this.resources.ensureAllocated(refraction, 'frame');
        this.seenQueue = this.resources.textureOf(refraction, 'queue');
        // O ponto mostrado e o sinal: ligados pelo canal (a fatia de agora e a anterior giram a cada quadro).
        this.resources.ensureAllocated(refraction, 'hit');
        for (const id of ['radiance', 'albedo', 'noise'] as const)
            this.resources.ensureAllocated(refraction, id);
        this.resources.ensureAllocated(refraction, 'trace');
        // As inversas de mundo (spec 037): o histórico leva o ponto atingido ao espaço do objeto por elas.
        this.resources.ensurePoolAllocated(Transform.worldInverseSchema.name);
        const count = this.resources.ensureAllocated(refraction, 'queueCount');
        const depth = this.resources.ensureAllocated(refraction, 'roundCount');
        const views = textures.map(([id]) => this.resources.textureViewOf(refraction, id));
        if (
            count?.subkind !== 'indirect'
            || depth?.subkind !== 'indirect'
            || views.some((v) => v === undefined)
        ) {
            // Os alvos ainda por alocar: tenta de novo no próximo quadro.
            this.pixels = 0;
            this.setupDirty = true;
            return;
        }
        const sources = [...views, count, depth];
        if (sources.some((s, k) => s !== this.bound[k])) {
            const M = refractionMeasureResources;
            const binds = new Map<WgslResource, BindingSource>([
                [R.queueCount, count],
                [R.roundCount, depth],
                [M.queueCount, count],
                [M.roundCount, depth],
                [M.params, this.own<BindingSource>(MEASURE_PARAMS)],
                [M.decision, this.own<BindingSource>(MEASURE_DECISION)],
            ]);
            textures.forEach(([, resources], k) => {
                for (const r of resources) binds.set(r, views[k]!);
            });
            c.bind(binds);
            if (this.bound.length === 0) {
                c.prepare(QUEUE);
                c.prepare(QUEUE_COUNT);
                c.prepare(MEASURE);
            }
            // Os argumentos da fila não mudam de um quadro para o outro: escritos aqui, uma vez.
            this.queueArgs = this.countToArgs.prepareFixed({
                counts: count,
                index: 0,
                workgroupSize: WORKGROUP_SIZE.value,
            });
            this.bound = sources;
        }
        this.queueCount = count;
        const texture = this.resources.textureOf(refraction, 'request')!;
        this.pixels = texture.width * texture.height;
        this.blocks = Math.ceil(texture.width / 2) * Math.ceil(texture.height / 2);
        this.syncBlocks(c);
        const strata = this.resources.textureOf(refraction, 'gradient');
        // Em ladrilhos de 8 × 8 blocos (um grupo de 64 por ladrilho).
        this.strata = strata === undefined ? 0 : strata.width * strata.height;
        const rays = c.bound.slots.rays?.resource as RayScene | undefined;
        // A refração dos transmissivos ou o reflexo dos opacos lisos (a fila só leva os pedidos do caminho ligado). A
        // câmera ativa é do uniform dela (`active_camera`): o estágio não a resolve.
        this.tracing = (refraction.enabled || refraction.reflection) && rays !== undefined;
        if (rays !== undefined) {
            // As luzes nos acertos: o pool existe mesmo sem nenhuma luz na cena (só emissores ou só o céu).
            this.resources.ensurePool(Light.frameSchema, true);
            this.syncBudget(c, refraction);
            this.syncSheets(c);
            // A cadeia só ganha tamanho e kernels com pixel na fila (as medidas lidas de volta): a água ampla
            // cobrindo a tela não a aloca.
            this.syncPaths(c);
            this.syncWave(c, rays);
            this.prepareChain(c);
        }
        if (measures && this.gradient === undefined) {
            this.gradient = GRADIENT.id;
            c.prepare(GRADIENT);
        }
        this.writeParams(c, refraction);
        this.buildPlans();
        this.writeMeasure(c);
    }

    /**
     * Os parâmetros das medidas (`refraction_measure.wgsl`): os blocos da tela, o teto de rodadas e as dadas no quadro,
     * e se a fatia anterior da série vale.
     */
    private writeMeasure(c: Ctx): void {
        const continuous = c.bound.slots.refractionMeasure?.age(1) === 1;
        this.writtenContinuous = continuous;
        this.resources.writeNow(
            this.work.work,
            MEASURE_PARAMS,
            RefractionMeasureParamsSchema.pack({
                sizes: [this.blocks, 0, 0, 0],
                rounds: [this.fullRounds, this.roundCount, 0, continuous ? 1 : 0],
            }),
        );
    }

    /**
     * O plano do despacho: a fila; e, com o que traçar, os nomes dos kernels da câmera e da cadeia no tamanho de bloco
     * atual, os blocos e as rodadas do quadro. A prontidão dos kernels é conferida a cada quadro (`resolveKernels`).
     */
    private buildPlans(): void {
        this.queuePlan = true;
        const b = this.paths;
        if (!this.tracing || b === undefined) return;
        const kernel = (id: string, chain = false): Kernel => ({ id, chain, pipeline: undefined });
        const cameraHits = kernel(CAMERA_HITS.id);
        const camera = kernel(CAMERA.id);
        const chainArgs = kernel(CHAIN_ARGS.id, true);
        const kernels = this.chainPrepared
            ? (Object.fromEntries(
                  CHAIN_KERNELS.map((k) => [k, kernel(this.chainId(b, k), true)]),
              ) as Record<ChainKernel, Kernel>)
            : undefined;
        const screens = Object.fromEntries(
            SCREEN_KERNELS.map((k) => [k, kernel(this.screenId(k))]),
        ) as Record<ScreenKernel, Kernel>;
        const sheet = Object.fromEntries(
            SHEET_KERNELS.map((k) => [k, kernel(this.sheetId(k))]),
        ) as Record<SheetKernel, Kernel>;
        // Os blocos do quadro: os que cobrem a fila medida, com folga de um quarto (a fila cresce entre a leitura e o
        // uso), no máximo os que cobrem a tela — todos os pixels: com as luzes mudando a fila leva os quatro de cada
        // bloco 2×2 (`refraction_queue.wgsl`). As rodadas (spec 011, T114): as que os caminhos usaram mais uma e a
        // folga, até o teto da cena — o teto com caminho vivo depois da última dada. Sem leitura ainda, a tela inteira e
        // o teto.
        const m = this.measured;
        const whole = Math.ceil(this.pixels / b.pixels);
        this.chunkCount =
            m === undefined
                ? whole
                : Math.max(1, Math.min(whole, Math.ceil(Math.ceil(1.25 * m.queue) / b.pixels)));
        this.roundCount =
            m === undefined || m.rounds === NONE.value
                ? this.fullRounds
                : Math.min(this.fullRounds, m.rounds + 1 + ROUND_MARGIN);
        this.plan = {
            all: [
                cameraHits,
                camera,
                ...Object.values(screens),
                ...Object.values(sheet),
                ...(kernels === undefined ? [] : [chainArgs, ...Object.values(kernels)]),
            ],
            cameraHits,
            camera,
            chainArgs,
            kernels,
            screens,
            sheet,
            sheetBlocks: this.sheetBlocks,
            sheetChunks: Math.ceil(this.blocks / Math.max(1, this.sheetBlocks)),
            args: b.args,
            grid: this.wave.gridInvocations(),
            relights: Math.ceil((this.endPages * ENDS_PAGE_RECORDS) / b.pixels),
        };
    }

    /**
     * Os kernels do traçado prontos no quadro, buscados pelo nome (os da fila, os do plano e a onda): com todos, o traçado
     * roda e escreve as radiâncias.
     */
    private resolveKernels(bound: BoundFlow<RefractionSlots>): boolean {
        const plan = this.plan;
        this.chainReady = false;
        if (!this.tracing || this.pixels === 0 || plan === undefined) return false;
        if (bound.pipelines.get(QUEUE.id)?.ready !== true) return false;
        if (bound.pipelines.get(QUEUE_COUNT.id)?.ready !== true) return false;
        let chain = plan.kernels !== undefined;
        for (const kernel of plan.all) {
            const p = bound.pipelines.get(kernel.id);
            if (p?.role === 'compute' && p.ready) kernel.pipeline = p;
            else if (kernel.chain) chain = false;
            else return false;
        }
        if (!this.wave.ready(bound)) return false;
        this.chainReady = chain;
        return chain || this.tracesWithoutChain;
    }

    /**
     * O traçado roda sem os kernels da cadeia: lida a fila, sem pixel nela até agora, ou com água ampla na tela — ela
     * segue traçada enquanto os kernels da cadeia compilam (um vidro que entra na cena não apaga a água). Sem leitura
     * da fila ainda, não (não se sabe se a cadeia vai ser precisa).
     */
    private get tracesWithoutChain(): boolean {
        const m = this.measured;
        return m !== undefined && (!this.chainUsed || m.sheets);
    }

    /**
     * As vagas de um bloco de pixels da fila (`CHAIN_SLOTS` por pixel; refeitas quando o bloco cresce): a fila inteira
     * num bloco só quando cabe — a maior contagem lida com folga de um quarto, na potência de 2 acima (cresce raramente)
     * —, no máximo o teto de memória (`chainPixelsBudget`: a tela em blocos) e o que uma ligação de storage do adaptador
     * comporta das vagas e da onda (duas entradas por vaga). Cada bloco paga as rodadas inteiras (o custo fixo delas e a
     * latência dos últimos caminhos): um bloco por quadro paga uma vez só; a fila acima do teto, um por bloco. Os
     * kernels da cadeia com esse tamanho.
     */
    private syncPaths(c: Ctx): void {
        const limits = this.core.capabilities().limits;
        const binding =
            limits.maxStorageBufferBindingSize
            ?? CHAIN_PIXELS_FIRST * CHAIN_SLOTS * 2 * RayWaveEntrySchema.stride;
        // Os pixels de um bloco: sem pixel na fila até agora, um (as ligações existem; nenhum kernel da cadeia); com
        // algum, a potência de 2 acima da fila medida com folga, no mínimo o menor bloco — a cadeia só passa a ser usada
        // com uma fila já medida, e segue o tamanho dela. Com o primeiro tamanho fixo em 65 536 pixels, uma cena de
        // água ampla com uma dúzia de pixels na fila (uma face de trás na borda de uma malha) guardava 0,6 GB de vagas
        // e de onda para eles (spec 050).
        const m = this.measured;
        this.chainUsed ||= m !== undefined && m.queue > 0;
        const wanted = this.chainUsed
            ? Math.max(
                  CHAIN_PIXELS_FLOOR,
                  2 ** Math.ceil(Math.log2(Math.max(1, Math.ceil(1.25 * (m?.queue ?? 0))))),
              )
            : 1;
        const pixels = Math.max(
            1,
            Math.min(
                this.blocks,
                wanted,
                this.chainUsed ? chainPixelsBudget(this.blocks) : 1,
                Math.floor(binding / (CHAIN_SLOTS * RefractionChainSchema.stride)),
                Math.floor(binding / (CHAIN_SLOTS * 2 * RayWaveEntrySchema.stride)),
            ),
        );
        if (this.paths !== undefined && this.paths.pixels >= pixels) {
            // O primeiro pixel na fila com a cadeia já no tamanho: só faltam os kernels.
            if (this.chainUsed && !this.chainPrepared) this.chainPending = true;
            return;
        }
        const previous = this.chainPrepared ? this.paths : undefined;
        this.chainPrepared = false;
        // A C2 realoca a cadeia no tamanho novo (o Resource de trabalho se redescreve).
        this.chainPixels = pixels;
        this.work.work.refresh();
        const b = this.paths!;
        const R = refractionResources;
        c.bind(
            new Map<WgslResource, BindingSource>([
                [R.paths, b.paths],
                [R.splits, b.splits],
                [R.pathQueue, b.queue],
                [R.pathArgs, b.args],
            ]),
        );
        if (previous !== undefined)
            for (const k of CHAIN_KERNELS) c.release(this.chainId(previous, k));
        this.chainPending = true;
    }

    /**
     * O registro dos blocos 2×2 da tela e o carimbo de cada pixel (o quadro e a distância do último valor exato: dois
     * u32), refeitos quando a tela muda de tamanho.
     */
    private syncBlocks(c: Ctx): void {
        const blocks = Math.max(1, this.blocks);
        const pixels = Math.max(1, this.pixels);
        if (this.blocksAllocated === blocks && this.pixelsAllocated === pixels) return;
        // Pela tela nos dois sentidos: a C2 realoca no tamanho novo (o Resource de trabalho se redescreve).
        this.blocksAllocated = blocks;
        this.pixelsAllocated = pixels;
        this.work.work.refresh();
        c.bind(new Map<WgslResource, BindingSource>([]));
    }

    /**
     * Os fins de caminho guardados (`refraction_ends.wgsl`): a entrada de cada ladrilho de 8 × 8 pixels da tela e as
     * páginas — as dos ladrilhos com pixel traçado, medidas pela fila (um representante por bloco 2 × 2: um ladrilho
     * cheio tem 16; o dobro dos ladrilhos cheios que a maior contagem lida ocupa, com folga de um quarto, em passos de
     * `ENDS_PAGE_STEP`), no máximo uma por ladrilho e o que uma ligação de storage do adaptador comporta. Só cresce; a
     * tela de outro tamanho recomeça. O buffer novo vem zerado: nenhum ladrilho com página.
     */
    private syncEnds(c: Ctx, width: number, height: number): void {
        const tiles = Math.ceil(width / ENDS_TILE) * Math.ceil(height / ENDS_TILE);
        const binding = this.core.capabilities().limits.maxStorageBufferBindingSize;
        const fits =
            binding === undefined
                ? tiles
                : Math.max(
                      0,
                      Math.floor(
                          (binding / Uint32Array.BYTES_PER_ELEMENT - ENDS_HEADER - tiles)
                              / ENDS_PAGE_WORDS,
                      ),
                  );
        // As páginas: o dobro dos ladrilhos cheios que a fila medida ocupa, com folga, em passos; sem leitura ainda, o
        // primeiro passo.
        const m = this.measured;
        const wanted =
            m === undefined
                ? ENDS_PAGE_STEP
                : Math.ceil((2 * 1.25 * m.queue) / 16 / ENDS_PAGE_STEP) * ENDS_PAGE_STEP;
        const pages = Math.min(tiles, fits, Math.max(ENDS_PAGE_STEP, wanted));
        if (this.endTiles === tiles && this.endPages >= pages) return;
        this.endPages = pages;
        this.endTiles = tiles;
        // A C2 realoca no tamanho novo e liga a série pelo slot (o Resource de trabalho se redescreve).
        this.work.work.refresh();
    }

    /**
     * A óptica da água ampla (spec 050): o registro por bloco 2 × 2 de um bloco da tela (a tela em
     * `SHEET_SCREEN_CHUNKS` blocos, no máximo o que uma ligação de storage comporta dos registros e das duas entradas
     * da onda de cada um), refeito quando a tela muda de tamanho.
     */
    private syncSheets(c: Ctx): void {
        const binding = this.core.capabilities().limits.maxStorageBufferBindingSize;
        const fits =
            binding === undefined
                ? this.blocks
                : Math.floor(
                      binding
                          / Math.max(RefractionSheetSchema.stride, 2 * RayWaveEntrySchema.stride),
                  );
        const blocks = Math.max(1, Math.min(fits, Math.ceil(this.blocks / SHEET_SCREEN_CHUNKS)));
        if (blocks !== this.sheetBlocks) {
            this.sheetBlocks = blocks;
            this.work.work.refresh();
            const R = refractionResources;
            c.bind(
                new Map<WgslResource, BindingSource>([
                    [R.sheets, this.own<BindingSource>('refraction_sheets')],
                    [R.sheetHeader, this.own<BindingSource>('refraction_sheet_header')],
                ]),
            );
        }
    }

    /**
     * Os kernels da tela e os da óptica da água ampla (para os orçamentos atuais) e, com pixel na fila, os da cadeia do tamanho de bloco atual —
     * depois que a onda está ligada (eles a leem).
     */
    private prepareChain(c: Ctx): void {
        const b = this.paths;
        if (b === undefined) return;
        if (this.screenKey !== this.budgetKey) {
            this.screenKey = this.budgetKey;
            for (const k of SCREEN_KERNELS)
                c.prepare({
                    ...compute(this.screenId(k), refractionChain, `refraction_chain_${k}_main`),
                    constants: this.budget,
                });
            // Os da óptica da água ampla, com os orçamentos da luz (os que o módulo dela declara).
            for (const k of SHEET_KERNELS)
                c.prepare({
                    ...compute(this.sheetId(k), refractionSheet, `refraction_sheet_${k}_main`),
                    constants: this.sheetBudget,
                });
        }
        if (!this.chainPending || !this.chainUsed) return;
        this.chainPending = false;
        this.chainPrepared = true;
        // Os argumentos indiretos das rodadas (um kernel só, para qualquer tamanho de bloco), na primeira vez.
        if (!this.argsPrepared) c.prepare(CHAIN_ARGS);
        this.argsPrepared = true;
        const constants = { REFRACTION_CHAIN_PIXELS: b.pixels, ...this.budget };
        for (const k of CHAIN_KERNELS) {
            c.prepare({
                ...compute(this.chainId(b, k), refractionChain, `refraction_chain_${k}_main`),
                constants,
            });
        }
    }

    /**
     * A onda (a reta da câmera e as vagas de um bloco, duas entradas cada) e os kernels de material por classe da revisão
     * das funções `material` da estrutura de raios; os kernels da câmera na primeira vez.
     */
    private syncWave(c: Ctx, scene: RayScene): void {
        const capacity = Math.max(
            CAMERA_WAVE,
            2 * CHAIN_SLOTS * (this.paths?.pixels ?? 1),
            2 * this.sheetBlocks,
        );
        if (this.wave.capacity >= capacity && scene.materialRevision === this.materialRevision)
            return;
        this.materialRevision = scene.materialRevision;
        const w = this.wave.ensure(capacity, scene.materialFunctions, scene.materialRevision);
        if (w.bindings !== undefined) c.bind(w.bindings);
        for (const id of w.released) c.release(id);
        for (const p of w.pipelines) c.prepare(p);
        if (!this.prepared) {
            for (const d of CAMERA_FIXED) c.prepare(d);
            this.prepared = true;
        }
    }

    /** O uniform da refração: as luzes, só quando mudam. O quadro, o tempo e a câmera ativa não passam por aqui. */
    private writeParams(_c: Ctx, refraction: Refraction): void {
        const d = refraction.data;
        const lights = this.resources.poolCount(Light.schema.name);
        if (d.light_count !== lights) d.light_count = lights;
    }
}
