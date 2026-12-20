import type {
    AnyBufferSpec,
    EngineCore,
    IndexBufferSpec,
    IndirectBufferSpec,
    SamplerSpec,
    StagingBufferSpec,
    StorageBufferSpec,
    TextureSpec,
    TextureViewSpec,
    UniformBufferSpec,
    VertexBufferSpec,
} from '../../core/contracts/index';
import { DATA_HOOK, Entity, type DataHook } from '../contracts/Entity';
import {
    poolArenaKindOf,
    poolArenaSlot,
    poolArenaSlotOf,
    type PoolArenaKind,
    type PoolArenaRegion,
} from '../shaders/poolArena';
import { PoolArena } from './PoolArena';
import type { ResolvedSource } from '../consumers/ResolvedSource';
import { ResourceState } from '../contracts/ResourceState';
import type { Resource } from '../contracts/Resource';
import type { ViewDeclaration } from '../contracts/ViewDeclaration';
import type { ResourceDirectory } from '../contracts/ResourceDirectory';
import { fullPrecisionOf } from '../descriptors/HistoryShape';
import type { PoolBufferSpec, PoolInfo } from '../contracts/PoolDirectory';
import type { GPUDescriptor, SlotRef } from '../descriptors/GPUDescriptor';
import type { Schema } from '../descriptors/Schema';
import { StructSchema } from '../descriptors/StructSchema';
import { FieldType } from '../descriptors/FieldType';
import type { EventBus, Unsubscribe } from '../events/EventBus';
import { ResourceStateHandlerRegistry } from '../lifecycle/ResourceStateHandlerRegistry';
import type { World } from '../world/World';
import { asEntityId, type EntityId } from '../world/EntityId';
import { ReactiveRoot } from './reactiveData';
import { ConsumerResolverRegistry } from '../consumers/ConsumerResolverRegistry';
import { PoolResolver } from '../consumers/strategies/PoolResolver';
import { PoolLiveResolver } from '../consumers/strategies/PoolLiveResolver';
import type { Flow } from '../flows/Flow';
import { RECORD_NONE, type EntityRecordDeclaration, type ResourceType } from '../flows/slots';
import type { FlowAllocator, RegisterOptions } from '../flows/FlowRegistry';
import type { DirectoryAccess } from '../flows/FlowDirectoryView';
import {
    declaredViewScope,
    resourceDatum,
    type FrameAccess,
    type FrameDatum,
} from '../flows/frameAccess';
import { FlowWork } from '../flows/FlowWork';
import { FlowBinder } from './flowBinding/FlowBinder';
import type { FlowResourceHost } from './flowBinding/FlowRuntime';
import type { EngineReadiness } from '../readiness/EngineReadiness';
import { LayoutInferencer } from './LayoutInferencer';
import { FreeRanges } from './FreeRanges';
import { TemporalChannel, type ChannelSlice } from './TemporalChannel';

type UploadPolicy = NonNullable<GPUDescriptor['upload']>;

interface PoolEntry {
    readonly poolKey: string;
    readonly stride: number;
    readonly schema: Schema;
    readonly upload: UploadPolicy;
    bufferSpec: PoolBufferSpec;
    capacity: number;
    count: number;
    readonly slotByEntity: Map<EntityId, number>;
    /** Slot → entidade (`-1` = livre); cresce com o pool. */
    entityBySlot: Int32Array;
    /** Slot → quem o ocupa (dado empacotado no envio); array denso, `undefined` = livre. */
    readonly occupants: (Occupant | undefined)[];
    /**
     * Dado de `upload: 'initial'` empacotado na alocação, à espera do envio: o que vale é o dado do momento da inserção
     * (mutações depois dela são ignoradas, a GPU é dona).
     */
    readonly initial: Map<number, Uint8Array>;
    /** Campo `u32` das listas de instâncias (o ocupante é o valor); `undefined` nos demais pools. */
    listField: string | undefined;
    /** Valores dos registros de entidade (pools de `slot.entities({ record })`); `undefined` nos demais pools. */
    records: RecordStore | undefined;
    /** Slots livres em intervalos (alocação de faixas contíguas, spec 008). */
    readonly free: FreeRanges;
    /** Bit por slot ocupado (espelho do bitset de vivos na GPU, spec 008). */
    liveBits: Uint32Array;
    /** Bitset de vivos na GPU, criado no primeiro pedido (`poolLiveBuffer`); na arena, o buffer dela. */
    liveSpec: StorageBufferSpec | undefined;
    /** O pool mora na arena de pools (T060i): `bufferSpec` é o buffer dela e `base`, a posição da região. */
    inArena: boolean;
    /** Posição (bytes) dos registros em `bufferSpec`: 0 fora da arena. */
    base: number;
    /** Os vivos moram na arena (região `live:`) e a posição deles. */
    liveInArena: boolean;
    liveBase: number;
    /** Palavras do bitset de vivos a enviar: `[liveLo, liveHi]` (`liveLo > liveHi` = nada). */
    liveLo: number;
    liveHi: number;
    generation: number;
    /**
     * Pool `allocation: 'onDemand'` (spec 037): até alguém pedir (`ensurePoolAllocated`), o buffer tem um elemento só
     * — os slots são contados normalmente e crescem sem realocar. `true` nos demais pools.
     */
    demanded: boolean;
    /** Canal temporal do pool (descritor com `history`, spec 037): as fatias; `bufferSpec` é a fatia física 0. */
    readonly channel: TemporalChannel | undefined;
    /** Slots com dado da CPU a enviar no próximo envio (bitset de `capacity` bits). */
    dirtyBits: Uint32Array;
    /** Campos de topo mudados nos slots marcados desde o último envio (`undefined` = todos ou desconhecidos). */
    changedFields: Set<string> | undefined;
    /** O pool está na fila de envio (`dirtyPools`). */
    queued: boolean;
    /** Slots já escritos desde que foram ocupados (o primeiro envio de um slot de posse da GPU ainda sai). */
    writtenBits: Uint32Array;
    /** Slots de posse da GPU (`slot.entities({ owns })`): a CPU não os escreve depois do primeiro envio. */
    ownedBits: Uint32Array;
    /** Dono (conjunto que declarou `owns`) de cada slot de posse da GPU. */
    readonly owners: Map<number, object>;
}

/**
 * Estado da C2 por Resource na cena, num único campo privado do Resource (um símbolo; um Resource está em uma cena por
 * vez): o dado cru (o empacotamento lê dele), o proxy reativo de `data`, o plano de envio calculado na alocação (os
 * slots dos descritores `'always'` em pool e se há descritores próprios — o envio por quadro não relê descritores nem
 * recalcula chaves de pool) e se está alocado. É também a raiz (e o handler) do proxy reativo: nenhuma closure nem
 * tabela por Resource (spec 007, US7 — um milhão de entidades).
 */
class Tracked extends ReactiveRoot implements DataHook {
    allocated = false;
    /**
     * Primeiro slot do Resource nos seus pools (o mesmo em todos os de mesma contagem); `-1` sem pool. Com descritores
     * de contagem `count > 1` o Resource ocupa uma faixa `[slot, slot + span)` (spec 008).
     */
    slot = -1;
    /** Slots da faixa (contagem dos descritores em pool); 1 no caso comum. */
    span = 1;
    /** Faixas por pool quando os descritores têm contagens diferentes (ex.: partículas e arestas de um corpo). */
    ranges: Map<PoolEntry, PoolRange> | undefined = undefined;
    /** Pools dos descritores `'always'` em pool (lista compartilhada pelos Resources com os mesmos pools). */
    pools: readonly PoolRef[] = NO_POOLS;
    /** Tem descritores próprios (enviados inteiros). */
    own = false;
    /**
     * Campos de topo mudados desde o último envio dos próprios (spec 039): só os descritores com conteúdo em
     * `data[id]` cujo `id` mudou são reenviados; `'all'` (mutação sem campo conhecido) reenvia todos.
     */
    ownChanged: Set<string> | 'all' | undefined = undefined;

    constructor(
        readonly owner: DataChangeSink,
        readonly resource: Resource,
        data: Record<string, unknown>,
    ) {
        super(data);
    }

    dataChanged(field: string | undefined): void {
        this.owner.dataChanged(this.resource, field);
    }

    redescribe(previous: readonly GPUDescriptor[], next: Record<string, unknown>): void {
        this.owner.redescribe(this.resource, previous, next);
    }
}

/** Faixa de um Resource num pool. */
interface PoolRange {
    readonly first: number;
    readonly span: number;
}

/** Primeiro slot do Resource rastreado no pool `entry`. */
function firstIn(tracked: Tracked, entry: PoolEntry): number {
    return tracked.ranges?.get(entry)?.first ?? tracked.slot;
}

/** Slots do Resource rastreado no pool `entry`. */
function spanIn(tracked: Tracked, entry: PoolEntry): number {
    return tracked.ranges?.get(entry)?.span ?? tracked.span;
}

/** Quem recebe as mutações de `data` dos Resources de uma cena (o `ResourceSystem`). */
interface DataChangeSink {
    dataChanged(resource: Resource, field: string | undefined): void;
    redescribe(
        resource: Resource,
        previous: readonly GPUDescriptor[],
        next: Record<string, unknown>,
    ): void;
}

/** O `Tracked` fica no gancho de `data` (campo de `Entity`; propriedade acrescentada nos demais Resources). */
type TrackedResource = Resource & { [DATA_HOOK]?: DataHook };

function trackedOf(resource: Resource): Tracked | undefined {
    return (resource as TrackedResource)[DATA_HOOK] as Tracked | undefined;
}

/** Pool de um descritor `'always'` de um Resource: o envio por quadro marca o slot do Resource nele. */
interface PoolRef {
    readonly entry: PoolEntry;
    readonly descId: string;
    /** O descritor (para `slotRefs`). */
    readonly desc: GPUDescriptor;
    /** O descritor declara `count`: o dado é por campo, empacotado por índice local da faixa (spec 008). */
    readonly counted: boolean;
}

const NO_POOLS: readonly PoolRef[] = [];

/**
 * Acessor de `data` dos Resources que não herdam de `Entity` (ou que declaram o próprio campo `data`), posto na
 * instância — as mesmas duas funções para todos (o estado fica no `Tracked`). Funciona igual ao acessor de `Entity`,
 * mas a redefinição põe o objeto em modo dicionário no V8 (mais memória por Resource).
 */
const REACTIVE_DATA: PropertyDescriptor = {
    configurable: true,
    enumerable: true,
    get(this: TrackedResource): Record<string, unknown> {
        return this[DATA_HOOK]!.proxied;
    },
    set(this: TrackedResource, next: Record<string, unknown>): void {
        const hook = this[DATA_HOOK]!;
        hook.replace(next);
        hook.dataChanged(undefined);
    },
};

/** Pedido de leitura de um Resource (`ResourceSystem.read`). */
interface PendingRead {
    readonly resource: Resource;
    readonly descId: string | undefined;
    readonly resolve: (data: Record<string, unknown> | undefined) => void;
}

/** Leitura localizada: fonte, slot, stride e schema, com o pedido. */
interface ReadItem {
    readonly source: AnyBufferSpec;
    /** Posição (bytes) dos registros no buffer: na arena de pools (T060i), a região do pool. */
    readonly base?: number;
    readonly stride: number;
    readonly slot: number;
    /** Slots lidos a partir de `slot` (faixa do Resource; 1 no caso comum). */
    readonly span: number;
    /** O descritor declara `count`: a resposta é por campo (`unpackRange`), mesmo com um slot. */
    readonly counted: boolean;
    readonly schema: StructSchema;
    readonly request: PendingRead;
}

/**
 * Registros de entidade de um pool (`slot.entities({ record })`): os campos `u32` de cada slot num array tipado (sem
 * objeto por entidade), e o objeto reutilizado no empacotamento.
 */
interface RecordStore {
    readonly fields: readonly string[];
    data: Uint32Array;
    readonly scratch: Record<string, number>;
}

/** Marca de slot ocupado por um registro de entidade (os valores estão no `RecordStore` do pool). */
const RECORD_OCCUPANT = Symbol('clayflow.record');

/**
 * Ocupante de um slot de pool: o Resource (dado em `resource.data`), um registro de entidade da C2 ou, nas listas de
 * instâncias, o próprio valor.
 */
type Occupant = Resource | typeof RECORD_OCCUPANT | number;

/** O que a C2 alocou para um descritor individual (não-pool) de um recurso. */
/** Conjunto de registros de entidade (`slot.entities({ record })`), compartilhado pelos Flows que o declaram. */
interface RecordSet {
    readonly declaration: EntityRecordDeclaration;
    readonly all: readonly ResourceType[];
    readonly entry: PoolEntry;
    users: number;
    /** Os registros de cada entidade com faixa de instâncias (spec 049); as outras têm um. */
    readonly spans: Map<EntityId, number>;
}

/** Uma vista além da principal (spec 044): a declaração, as cópias dos Resources e o diretório no escopo dela. */
interface ViewScope {
    readonly declaration: ViewDeclaration;
    /** Por Resource da cena: a cópia e os descritores que ela tem. */
    readonly twins: Map<Resource, { readonly twin: Resource; readonly ids: ReadonlySet<string> }>;
    directory: FlowResourceHost;
    /** O mundo como a vista o consulta (só leitura): os Resources únicos dela primeiro. */
    world: World;
}

interface Allocation {
    readonly desc: GPUDescriptor;
    buffer?: AnyBufferSpec;
    /** Chave do buffer de geometria compartilhado por conteúdo (spec 007, R1), quando a alocação é compartilhada. */
    sharedKey?: string;
    texture?: TextureSpec;
    view?: TextureViewSpec;
    sampler?: SamplerSpec;
    /** Canal temporal (descritor com `history`, spec 037): as fatias; `texture`/`view` são a fatia física 0. */
    channel?: TemporalChannel;
}

/** Forma de um buffer de geometria derivada do conteúdo. */
interface GeometryShape {
    readonly byteSize: number;
    readonly count: number;
    /** Vértice: bytes por vértice (layout compacto). */
    readonly stride?: number;
    /** Índice: formato pelo tipo do array. */
    readonly format?: GPUIndexFormat;
}

const INITIAL_POOL_CAPACITY = 16;
/** Rodadas máximas de envio por quadro (reações encadeadas a `resourceReady`). */
const MAX_FLUSH_ROUNDS = 16;
/** Bytes por registro de draw indireto indexado (5 × u32) — também cobre os 3 × u32 de dispatch. */
const INDIRECT_RECORD_BYTES = 20;

/**
 * ResourceSystem é a Camada 2 que gerencia o ciclo de vida dos Resources GPU —
 * alocação, envio, crescimento de pools e descarte. Reage a:
 *   - `resourcesChanged` (insert/remove do World) → aloca/descarta;
 *   - `resourceDirty` (automático via dado reativo, ou manual) → enfileira;
 *   - `frameRecording` (antes da gravação do quadro) → envia a fila de sujos: objetos próprios inteiros (com
 *     `resourceReady`) e dados em pool por faixas contíguas de slots (com um `poolWritten` por pool);
 *   - `canvasReconfigured` → recria texturas declaradas com `sizeFromCanvas`.
 *
 * **Bag inteira** (research R9): todo descritor de um recurso inserido é alocado, um registro por descritor —
 * uniform/storage (`schema.pack`, todos os `count`), vértice (stride do layout compacto do schema), índice
 * (`uint16`/`uint32` pelo tipo do array), indireto, staging, textura/textura de storage (+ view) e sampler. O
 * que foi alocado é localizado por `ResourceDirectory` (`bufferOf`/`textureOf`/`textureViewOf`/`samplerOf`).
 *
 * **Conteúdo de um descritor de buffer**: `data[desc.id]` se for um typed array (bytes crus — vértices,
 * índices, argumentos indiretos); `data[desc.id]` como array de registros (um por elemento, `count`
 * elementos); senão `schema.pack(data)` para descritores de um elemento. Sem conteúdo, o buffer nasce zerado
 * (produzido pela GPU).
 *
 * **Ciclo de vida** (research R10): toda mudança de estado passa por `transition()`, que lança em transição
 * inválida; as regras vêm do handler do estado (`suppressCpuUpload`, `ignoreDirtyMark`,
 * `reportsIgnoredMutation`). Remover e reinserir a mesma instância é válido (`Destroyed → Uninitialized`).
 *
 * **Dado reativo**: ao alocar, `resource.data` passa a ser um proxy — qualquer mutação
 * (campo, componente de vetor, substituição de `data`) marca o recurso como sujo, sem
 * chamada manual.
 *
 * **Política de envio por descritor** (`GPUDescriptor.upload`):
 *   - `'always'` (default): envia na alocação e a cada sujo;
 *   - `'initial'`: envia só na alocação; recurso cujos descritores são todos
 *     `'initial'`/`'never'` entra em `GpuManaged` (mutações ignoradas, aviso único);
 *   - `'never'`: buffer produzido pela GPU; nunca escrito pela CPU.
 *
 * **Storage**:
 *   - `individual`: objetos próprios por descritor (Camera, ShadowParams, geometrias).
 *   - `pool`: 1 GPUBuffer de storage compartilhado por N members do mesmo schema, lido como `array<T>` (stride do
 *     struct). Cresce 2× quando a capacidade estoura — o conteúdo vai para o buffer novo por cópia na GPU, sem
 *     reempacotar na CPU — e emite `poolReallocated`. **Envio por delta** (spec 007, R5): alocação e mutação só
 *     marcam o slot (bitset do pool, slot achado em O(1)); no envio, cada faixa contígua de slots marcados é
 *     empacotada numa área reutilizável e escrita com um `core.write`.
 *     Um recurso com vários descritores em pool ocupa o **mesmo slot** em todos eles. `role: 'uniform'` em pool
 *     não é aceito (um registro por desenho viria de offset dinâmico e rebind por draw — ver `slot.entities`
 *     com `record`).
 */
export class ResourceSystem implements ResourceDirectory, FlowAllocator {
    /** As vistas que este sistema destruiu (ver `isRetired`). */
    private readonly retiredViews = new WeakSet<TextureViewSpec>();
    private readonly stateRegistry = new ResourceStateHandlerRegistry();
    /**
     * As arenas de pools da C2 (T060i): a da CPU (os pools que a CPU envia e que algum shader lê pela arena) e a da GPU
     * (os que os estágios produzem e que algum shader acessa pela arena).
     */
    private readonly arenas: Readonly<Record<PoolArenaKind, PoolArena>>;
    private readonly pools = new Map<string, PoolEntry>();
    private readonly allocations = new Map<Resource, Map<string, Allocation>>();
    /** A vaga de cada alvo temporário entre os de mesma forma (spec 043); sem vaga, textura própria. */
    private readonly transientSlots = new WeakMap<Allocation, number>();
    /**
     * As vagas divididas (`<vaga>:<forma>`, dois ocupantes ou mais): só os ocupantes delas têm a textura da vaga; o
     * ocupante sozinho fica com a própria (não há o que dividir, nada a recriar).
     */
    private sharedVagas = new Set<string>();
    /** O nome com que cada alvo temporário foi criado (o da vaga dividida ou o próprio). */
    private readonly transientDiscs = new WeakMap<Allocation, string>();
    /** A última ordem do quadro e se um alvo temporário nasceu depois dela (refeito no início do quadro seguinte). */
    private transientOrder: readonly Flow[] = [];
    private transientsDirty = false;
    /** Ouvinte das mutações de `data` dos Resources desta cena (um para todos). */
    private readonly dataSink: DataChangeSink = {
        dataChanged: (resource, field) => {
            this.markDirty(resource, field);
        },
        redescribe: (resource, previous, next) => {
            this.redescribe(resource, previous, next);
        },
    };
    private dirty = new Set<Resource>();
    /** Pools com slots marcados para o próximo envio. */
    private readonly dirtyPools = new Set<PoolEntry>();
    /** Listas de instâncias (`slot.entities({ groups })`) por chave: campo `u32` e usuários. */
    private readonly instanceLists = new Map<string, { readonly field: string; users: number }>();
    /** Leituras pedidas desde o último lote (agrupadas e copiadas numa microtarefa). */
    private readonly pendingReads: PendingRead[] = [];
    private readsScheduled = false;
    private readBatch = 0;
    /** Resources cuja mutação foi ignorada por posse da GPU (aviso uma vez por Resource). */
    private readonly warnedOwned = new WeakSet<Resource>();
    /** Escritor na GPU de cada descritor individual (`owns`, spec 008). */
    private readonly writers = new WeakMap<Resource, Map<string, object>>();
    /** Produtor e estado "produzido no quadro" por descritor (spec 031, R5). */
    private readonly producedBy = new WeakMap<
        Resource,
        Map<string, { owner: object; produced: boolean }>
    >();
    /** Quem guarda slots de cada Resource (`slotRefs` com `ref:`), para avisar quando o alvo sai antes. */
    private readonly referrers = new WeakMap<Resource, Set<Resource>>();
    /** Buffers de vértice/índice compartilhados por chave de conteúdo: o spec e quantas alocações o usam. */
    private readonly sharedGeometry = new Map<
        string,
        { readonly key: string; spec: AnyBufferSpec; users: number }
    >();
    /**
     * Alocações próprias idênticas (todas de geometria compartilhada por conteúdo) usadas por vários Resources: um mapa
     * por combinação de chaves, compartilhado (cópia na escrita quando o conteúdo de um Resource muda).
     */
    private readonly sharedOwn = new Map<string, Map<string, Allocation>>();
    private readonly sharedOwnMaps = new WeakSet<Map<string, Allocation>>();
    /** Listas de pools por combinação (Resources com os mesmos pools compartilham a lista). */
    private readonly poolRefLists = new Map<string, readonly PoolRef[]>();
    /** Objeto reutilizado para empacotar o valor de uma lista de instâncias. */
    private readonly listValue: Record<string, number> = {};
    /** Área de empacotamento reutilizada pelas faixas do envio. */
    private scratch = new ArrayBuffer(0);
    private readonly warnedGpuManaged = new Set<string>();
    private readonly subscriptions: Unsubscribe[];
    private readonly binder: FlowBinder;
    /** Pools criados na alocação em curso; `poolCreated` sai depois que o recurso ocupa o seu slot. */
    private readonly createdPools: PoolEntry[] = [];
    /** Conjuntos de registros de entidade, pela chave do pool (`schema.name` do registro). */
    private readonly recordSets = new Map<string, RecordSet>();
    private anonCounter = 0;
    /** Canais temporais (spec 037): girados no início de cada quadro. */
    private readonly channels = new Set<TemporalChannel>();
    /** Canais de descritores sob demanda ainda sem fatias (até o `ensureAllocated`). */
    private readonly pendingChannels = new Map<Resource, Map<string, TemporalChannel>>();
    /** Quadros gravados (o `frame` dos carimbos dos canais) e o tempo da cena no quadro corrente. */
    private recordings = 0;
    private recordingElapsed = 0;
    /** Descritores cujo recuo de precisão já foi avisado (`Schema.descId`). */
    private readonly warnedPrecision = new Set<string>();

    /**
     * @param consumers Registro dos fornecedores da cena: cada pool criado registra o seu `PoolResolver` (sem substituir
     *   um resolver já registrado com o nome do pool).
     * @param inferencer Inferência de layout usada na preparação dos pipelines dos Flows.
     */
    constructor(
        private readonly core: EngineCore,
        private readonly events: EventBus,
        private readonly world: World,
        readonly consumers: ConsumerResolverRegistry = new ConsumerResolverRegistry(),
        inferencer: LayoutInferencer = new LayoutInferencer(),
    ) {
        this.arenas = { cpu: new PoolArena(core, 'cpu'), gpu: new PoolArena(core, 'gpu') };
        consumers.registerDefault({
            name: 'PoolArena',
            typeName: 'u32',
            resolve: () => ({ kind: 'buffer', buffer: this.arenas.cpu.buffer }),
        });
        consumers.registerDefault({
            name: 'PoolArenaGpu',
            typeName: 'u32',
            resolve: () => ({ kind: 'buffer', buffer: this.arenas.gpu.buffer }),
        });
        this.subscriptions = [
            this.events.on('resourcesChanged', (e) => {
                this.onResourcesChanged(e.added, e.removed);
            }),
            this.events.on('resourceDirty', (e) => {
                this.markDirty(e.payload.resource);
            }),
            this.events.on('entitiesInserted', (e) => {
                for (const set of this.recordSets.values())
                    for (const id of e.entityIds) this.addRecord(set, id);
            }),
            this.events.on('entitiesRemoved', (e) => {
                for (const set of this.recordSets.values())
                    for (const id of e.entityIds) this.removeRecord(set, id);
            }),
            // Composição trocada (`World.attach`/`detach`): o registro é refeito com os recursos de agora.
            this.events.on('entitiesRecomposed', (e) => {
                for (const set of this.recordSets.values())
                    for (const id of e.entityIds) {
                        this.removeRecord(set, id);
                        this.addRecord(set, id);
                    }
            }),
            this.events.on('frameRecording', (e) => {
                // Os canais gravados no quadro anterior giram antes de qualquer Flow ver o quadro (spec 037).
                this.recordings++;
                this.recordingElapsed = e.elapsed;
                for (const channel of this.channels) channel.advance(this.recordings);
                for (const entry of this.pools.values())
                    if (entry.inArena && entry.channel !== undefined) this.arenaSeriesFrame(entry);
                this.flushDirty();
                // Um alvo temporário nasceu depois da última ordem: ele entra na divisão (spec 043).
                if (this.transientsDirty) this.placeTransients(this.transientOrder);
                this.binder.prepareFrame();
                // Escritas de `framePrepare` em recursos da cena (ex.: matriz da luz no ShadowMap) entram no quadro.
                this.flushDirty();
            }),
            this.events.on('canvasReconfigured', (e) => {
                this.resizeCanvasTextures(e.width, e.height);
            }),
        ];
        // Depois das inscrições acima: no redimensionamento, as texturas já estão recriadas quando os Flows reagem.
        this.binder = new FlowBinder({
            core,
            world,
            resources: this,
            consumers,
            events,
            inferencer,
        });
    }

    /** Prontidão do motor (spec 034): `ready` quando nenhum Flow ativo tem trabalho pendente no último quadro. */
    get readiness(): EngineReadiness {
        return this.binder.readiness;
    }

    // ── Flows (FlowAllocator) ────────────────────────────────────────────────

    /**
     * Aloca um Flow: resolve os slots, prepara os pipelines declarados (layout inferido do WGSL, fontes privadas ou
     * dos recursos declarados), cria layouts e bind groups e emite `flowReady` quando o Flow fica pronto. A partir daí a C2 o
     * mantém: recria bind groups de fontes recriadas (`bindGroupReplaced`) e entrega os eventos às transições dele.
     */
    ensureFlowAllocated(flow: Flow, options: RegisterOptions): void {
        this.binder.ensure(flow, options);
    }

    /** Libera os pipelines e bind groups do Flow, emite `flowSuspended` se estava pronto e o descarta. */
    releaseFlow(flow: Flow): void {
        this.binder.release(flow);
    }

    /** O Flow pediu um dado ao diretório de recursos (spec 043): a ligação confere contra o que ele declarou. */
    flowAccessed(flow: Flow, access: DirectoryAccess): void {
        this.binder.accessed(flow, access);
    }

    /** O que o Flow lê e escreve (spec 043), para o registro ordenar o quadro. */
    flowAccesses(flow: Flow): readonly FrameAccess[] {
        return this.binder.accessesOf(flow);
    }

    /** O estágio parou neste quadro (`ctx.idle()`, spec 043): não é gravado. */
    isIdle(flow: Flow): boolean {
        return this.binder.isIdle(flow);
    }

    /**
     * A ordem do quadro foi refeita (spec 043): a preparação dos estágios passa a segui-la. Ela é refeita depois da
     * preparação do quadro (preparar pode mudar o que os estágios declaram), e quem liga à mão um alvo temporário o faz na
     * preparação: se a divisão atual dos temporários segue segura na ordem nova, a troca de vagas fica para o início do
     * quadro seguinte, antes da preparação; senão, é feita já.
     */
    frameOrderChanged(order: readonly Flow[]): void {
        this.binder.setFrameOrder(order);
        this.transientOrder = order;
        if (this.transientsHold(order)) this.transientsDirty = true;
        else this.placeTransients(order);
    }

    /**
     * A divisão atual dos alvos temporários segue segura na ordem `order`: nenhuma vaga tem dois ocupantes com intervalos
     * de uso que se cruzam. Quem ainda não tem vaga tem textura própria.
     */
    private transientsHold(order: readonly Flow[]): boolean {
        const bySlot = new Map<string, { lo: number; hi: number }[]>();
        for (const [allocation, c] of this.transientIntervals(order)) {
            const slot = this.transientSlots.get(allocation);
            if (slot === undefined) continue;
            const key = `${slot}:${c.key}`;
            const list = bySlot.get(key) ?? [];
            if (list.some((o) => o.lo <= c.hi && c.lo <= o.hi)) return false;
            list.push(c);
            bySlot.set(key, list);
        }
        return true;
    }

    /**
     * O intervalo de uso de cada alvo temporário (spec 043, `TextureShape.transient`) na ordem do quadro — do primeiro
     * estágio que o acessa ao último; o trabalho de um estágio, o dele — e a forma dele. Os sem textura ficam de fora,
     * salvo `born`, o que nasce agora (com o formato resolvido). Sem uso declarado, fora.
     */
    private transientIntervals(
        order: readonly Flow[],
        born?: {
            readonly resource: Resource;
            readonly allocation: Allocation;
            readonly format: GPUTextureFormat;
        },
    ): Map<Allocation, { readonly key: string; readonly lo: number; readonly hi: number }> {
        const at = new Map<string, number[]>();
        order.forEach((flow, i) => {
            for (const a of this.binder.accessesOf(flow)) {
                if (a.lag !== 0) continue;
                const list = at.get(a.datum) ?? [];
                list.push(i);
                at.set(a.datum, list);
            }
        });
        const out = new Map<Allocation, { key: string; lo: number; hi: number }>();
        const place = (resource: Resource, allocation: Allocation, format: GPUTextureFormat) => {
            const desc = allocation.desc;
            if (desc.textureShape?.transient !== true || desc.history !== undefined) return;
            let uses: readonly number[] =
                at.get(resourceDatum(resource.constructor, desc.id)) ?? [];
            if (resource instanceof FlowWork) {
                const owner = this.binder.ownerOfWork(resource);
                const i = owner === undefined ? -1 : order.indexOf(owner);
                uses = i < 0 ? [] : [i];
            }
            if (uses.length === 0) return;
            out.set(allocation, {
                key: this.transientKey(allocation, format),
                lo: Math.min(...uses),
                hi: Math.max(...uses),
            });
        };
        for (const [resource, own] of this.allocations) {
            // As cópias das vistas (spec 044) têm textura própria: fora da divisão dos temporários.
            if (this.twinScope.has(resource)) continue;
            for (const allocation of own.values()) {
                if (allocation === born?.allocation) continue;
                const format = allocation.texture?.format;
                if (format !== undefined) place(resource, allocation, format);
            }
        }
        if (born !== undefined) place(born.resource, born.allocation, born.format);
        return out;
    }

    /**
     * Os alvos temporários pela ordem do quadro: entre os de mesma forma, a mesma vaga — a mesma textura — para os de
     * intervalos de uso que não se cruzam (pelo primeiro uso, a vaga que vagou primeiro). Só a vaga com dois ocupantes ou
     * mais tem textura dividida; sozinho na vaga, ou sem intervalo (ninguém o usa ainda), textura própria. O que muda de
     * textura é recriado e o ligador avisado (`canvasTexturesChanged`).
     */
    private placeTransients(order: readonly Flow[]): void {
        this.transientsDirty = false;
        const candidates = [...this.transientIntervals(order)].map(([allocation, c]) => ({
            allocation,
            ...c,
        }));
        const next = new Map<Allocation, { slot: number; key: string }>();
        const free = new Map<string, number[]>();
        const occupants = new Map<string, number>();
        for (const c of candidates.sort((a, b) => a.lo - b.lo || a.hi - b.hi)) {
            const ends = free.get(c.key) ?? [];
            let slot = ends.findIndex((hi) => hi < c.lo);
            if (slot < 0) slot = ends.length;
            ends[slot] = c.hi;
            free.set(c.key, ends);
            next.set(c.allocation, { slot, key: c.key });
            const vaga = `${slot}:${c.key}`;
            occupants.set(vaga, (occupants.get(vaga) ?? 0) + 1);
        }
        this.sharedVagas = new Set([...occupants].filter(([, n]) => n >= 2).map(([v]) => v));
        const moved: Allocation[] = [];
        for (const [resource, own] of this.allocations) {
            if (this.twinScope.has(resource)) continue;
            for (const allocation of own.values()) {
                if (allocation.desc.textureShape?.transient !== true) continue;
                if (allocation.texture === undefined) continue;
                const place = next.get(allocation);
                if (place === undefined) this.transientSlots.delete(allocation);
                else this.transientSlots.set(allocation, place.slot);
                const base = `${allocation.desc.id}:${this.identityOf(resource)}`;
                const target =
                    place !== undefined && this.sharedVagas.has(`${place.slot}:${place.key}`)
                        ? `transient:${place.slot}:${place.key}`
                        : base;
                if (this.transientDiscs.get(allocation) === target) continue;
                this.releaseTexture(allocation);
                this.createTexture(allocation, base, this.core.canvasSize());
                moved.push(allocation);
            }
        }
        if (moved.length === 0) return;
        const size = this.core.canvasSize();
        if (size === undefined) return;
        this.events.emit('canvasTexturesChanged', {
            width: size.width,
            height: size.height,
            format: this.core.canvasFormat,
        });
    }

    /**
     * A vaga de um alvo temporário que nasce com a ordem do quadro já conhecida. Nascer não recria nem avisa ninguém: ele
     * entra numa vaga já dividida da forma dele em que nenhum ocupante tem intervalo de uso que cruze o dele, ou fica
     * sozinho numa vaga vazia. Se uma vaga de um ocupante só caberia, a divisão é refeita no início do quadro seguinte,
     * antes da preparação. Sem uso declarado, sem vaga.
     */
    private bornSlot(
        resource: Resource,
        allocation: Allocation,
        format: GPUTextureFormat,
    ): number | undefined {
        const all = this.transientIntervals(this.transientOrder, { resource, allocation, format });
        const own = all.get(allocation);
        if (own === undefined) return undefined;
        const busy = new Set<number>();
        const taken = new Set<number>();
        for (const [other, c] of all) {
            if (other === allocation || c.key !== own.key) continue;
            const slot = this.transientSlots.get(other);
            if (slot === undefined) continue;
            taken.add(slot);
            if (c.lo <= own.hi && own.lo <= c.hi) busy.add(slot);
        }
        const fits = [...taken].filter((v) => !busy.has(v)).sort((a, b) => a - b);
        let slot = fits.find((v) => this.sharedVagas.has(`${v}:${own.key}`));
        if (slot === undefined) {
            // Caberia junto de um ocupante sozinho: a divisão é refeita antes da preparação do quadro seguinte.
            if (fits.length > 0) this.transientsDirty = true;
            slot = 0;
            while (taken.has(slot)) slot++;
        }
        this.transientSlots.set(allocation, slot);
        return slot;
    }

    /** A forma de um alvo temporário: quem tem a mesma pode dividir a textura. */
    private transientKey(allocation: Allocation, format: GPUTextureFormat): string {
        const d = allocation.desc;
        const shape = d.textureShape!;
        return [
            format,
            shape.canvasDivisor ?? 1,
            shape.sampleCount ?? 1,
            shape.mipLevelCount ?? 1,
            shape.dimension ?? '2d',
            shape.depthOrArrayLayers ?? 1,
            shape.viewDimension ?? '',
            shape.storage ?? '',
        ].join('|');
    }

    /** Os dados que o estágio pediu ao diretório e segue sem declarar (spec 043). */
    undeclaredOf(flow: Flow): readonly FrameDatum[] {
        return this.binder.undeclaredOf(flow);
    }

    /** O dado só é escrito na GPU: um pool que a CPU não envia (`upload: 'never'`). */
    isGpuOnly(datum: FrameDatum): boolean {
        if (!datum.startsWith('pool:')) return false;
        return this.pools.get(datum.slice('pool:'.length))?.upload === 'never';
    }

    /**
     * Passa a manter os registros de `declaration` para as entidades com um Resource de cada tipo de `all` (o
     * `record` de um slot `entities`): pool com chave `declaration.schema.name`, um registro por entidade cujos campos
     * são os slots de pool dos descritores nomeados, escrito em lote no `frameRecording`. Conjuntos com a mesma
     * declaração compartilham o pool (contagem de usuários).
     * @throws Error se a chave já é usada por outra declaração, se um campo não está no schema ou se o tipo de um
     *   campo não está em `all`.
     */
    acquireEntityRecords(all: readonly ResourceType[], declaration: EntityRecordDeclaration): void {
        const key = declaration.schema.name;
        const existing = this.recordSets.get(key);
        if (existing !== undefined) {
            if (!sameRecordDeclaration(existing, all, declaration)) {
                throw new Error(
                    `ResourceSystem: registro '${key}' já declarado com outros campos ou outro conjunto de tipos.`,
                );
            }
            existing.users++;
            return;
        }
        for (const [field, [type, , opts]] of Object.entries(declaration.fields)) {
            if (!declaration.schema.fields.has(field)) {
                throw new Error(
                    `ResourceSystem: registro '${key}': campo '${field}' fora do schema.`,
                );
            }
            if (opts?.optional !== true && !all.includes(type)) {
                throw new Error(
                    `ResourceSystem: registro '${key}': o tipo do campo '${field}' não está no conjunto (all).`,
                );
            }
        }
        const entry =
            this.pools.get(key)
            ?? this.createPool(
                key,
                { id: key, role: 'storage-ro', storage: 'pool', schema: declaration.schema },
                declaration.schema,
            );
        // Os campos extras por instância da faixa (spec 049) também são do registro.
        const fields = [
            ...Object.keys(declaration.fields),
            ...Object.keys(declaration.range?.extra ?? {}),
        ];
        entry.records ??= {
            fields,
            data: new Uint32Array(entry.capacity * fields.length),
            scratch: {},
        };
        const set: RecordSet = { declaration, all, entry, users: 1, spans: new Map() };
        this.recordSets.set(key, set);
        for (const record of this.world.allRecords()) this.addRecord(set, record.id);
        for (const created of this.createdPools.splice(0)) {
            this.events.emit('poolCreated', { poolKey: created.poolKey, schema: created.schema });
        }
    }

    ensurePoolAllocated(poolKey: string): PoolBufferSpec | undefined {
        const entry = this.pools.get(poolKey);
        if (entry === undefined) return undefined;
        if (entry.demanded) return entry.bufferSpec;
        entry.demanded = true;
        const oldSpec = entry.bufferSpec;
        if (poolArenaKindOf(`pool:${poolKey}`) === 'gpu') {
            // Na arena da GPU (T060i): a região nasce no pedido (todos os pools dela anunciam, se ela se moveu).
            this.core.destroy(oldSpec);
            this.placeInArena(entry, 'gpu');
            return entry.bufferSpec;
        }
        ++entry.generation;
        this.allocatePoolStorage(entry);
        this.events.emit('poolReallocated', {
            poolKey,
            oldByteSize: oldSpec.byteSize,
            newByteSize: entry.bufferSpec.byteSize,
        });
        return entry.bufferSpec;
    }

    /**
     * Põe o pool `poolKey` na arena `kind` (T060i), para o pipeline que o acessa pela arena com `pools` no descritor: a
     * região fica reservada (o pool que nascer depois nasce nela) e o pool que já existe vai para ela — o conteúdo
     * copiado na GPU, o buffer próprio destruído e a realocação anunciada.
     * @throws Error pool que não cabe na arena (`placeInArena`).
     */
    poolIntoArena(poolKey: string, kind: PoolArenaKind = 'cpu'): void {
        poolArenaSlot(`pool:${poolKey}`, kind);
        const entry = this.pools.get(poolKey);
        if (entry === undefined || entry.inArena || !entry.demanded) return;
        const old = entry.bufferSpec;
        const bytes = Math.min(old.byteSize, entry.stride * entry.capacity);
        this.placeInArena(entry, kind, () => {
            // O que já foi escrito vai para a região por cópia na GPU (num comando próprio, como o crescimento).
            const target = entry.bufferSpec;
            const to = entry.base;
            this.core.record(`pool_into_arena:${poolKey}`, (frame) => {
                frame.copy(old, target, bytes, 0, to);
            });
            this.core.submit();
            this.core.destroy(old);
        });
    }

    /**
     * O pool passa a morar numa região da arena `kind` (T060i): a da CPU guarda os pools que a CPU envia, a da GPU os
     * que os estágios produzem (`upload: 'never'`); nenhuma guarda pool com série (as fatias são buffers próprios).
     * `moveContent` roda depois da região existir e antes do anúncio. Anuncia a realocação deste pool (`announce`; não
     * no que ainda nasce) e a de todos os da arena, se ela se moveu.
     * @throws Error pool que não cabe na arena (`checkArena`).
     */
    private placeInArena(
        entry: PoolEntry,
        kind: PoolArenaKind,
        moveContent?: () => void,
        announce = true,
    ): void {
        const poolKey = entry.poolKey;
        this.checkArena(entry, kind);
        const arena = this.arenas[kind];
        const oldByteSize = entry.bufferSpec.byteSize;
        let moved = false;
        for (const region of this.arenaRegions(entry))
            moved = arena.ensure(region, entry.stride * entry.capacity, entry.capacity) || moved;
        entry.inArena = true;
        entry.bufferSpec = arena.buffer;
        entry.base = arena.offsetOf(arena.pointsTo(`pool:${poolKey}`));
        this.arenaSeriesSlices(entry);
        moveContent?.();
        if (moved) {
            this.arenaMoved(kind, announce ? undefined : entry);
            return;
        }
        if (!announce) return;
        ++entry.generation;
        this.events.emit('poolReallocated', {
            poolKey,
            oldByteSize,
            newByteSize: entry.bufferSpec.byteSize,
        });
    }

    /**
     * O pool cabe na arena `kind`? A da CPU guarda os pools que a CPU envia, a da GPU os que os estágios produzem
     * (`upload: 'never'`); nenhuma, pool com série (as fatias são buffers próprios).
     * @throws Error não cabe.
     */
    private checkArena(entry: PoolEntry, kind: PoolArenaKind): void {
        const produced = entry.upload === 'never';
        const series = entry.channel === undefined || (kind === 'gpu' && entry.channel.depth === 2);
        if (series && produced === (kind === 'gpu')) return;
        const what = !series
            ? 'com série de mais de duas fatias ou na arena da CPU'
            : produced
              ? 'produzido pela GPU'
              : 'enviado pela CPU';
        throw new Error(
            `ResourceSystem: pool '${entry.poolKey}' na arena '${kind}', mas ${what} — a arena 'cpu' guarda pools `
                + "que a CPU envia, a 'gpu' os que a GPU produz (com série de duas fatias, spec 043).",
        );
    }

    /**
     * As regiões de um pool na arena: a do pool e, na série (spec 043), a do quadro anterior (`pool:<chave>@1`). As duas
     * têm memória própria; a região do pool mostra sempre a fatia atual e a do anterior, a do fim do quadro passado.
     */
    private arenaRegions(entry: PoolEntry): PoolArenaRegion[] {
        const own: PoolArenaRegion = `pool:${entry.poolKey}`;
        return entry.channel === undefined ? [own] : [own, `pool:${entry.poolKey}@1`];
    }

    /**
     * O início do quadro numa série de pool na arena (spec 043): o quadro anterior é a fatia atual — se ninguém gravar
     * neste quadro, o anterior e o atual são o mesmo (nada mudou).
     */
    private arenaSeriesFrame(entry: PoolEntry): void {
        const arena = this.arenaOf(entry);
        arena.point(`pool:${entry.poolKey}@1`, arena.pointsTo(`pool:${entry.poolKey}`));
    }

    /**
     * O produtor grava a série de um pool na arena neste quadro (spec 043): a fatia atual passa à outra memória e a do
     * anterior fica com a que era atual. Só a primeira gravação do quadro gira; o cabeçalho troca duas palavras, e a
     * troca vale para o quadro inteiro na GPU (a escrita na fila vem antes do quadro gravado).
     */
    private arenaSeriesWrite(entry: PoolEntry): void {
        const arena = this.arenaOf(entry);
        const own: PoolArenaRegion = `pool:${entry.poolKey}`;
        const other: PoolArenaRegion = `pool:${entry.poolKey}@1`;
        const current = arena.pointsTo(own);
        const next = current === own ? other : own;
        arena.point(own, next);
        arena.point(other, current);
        entry.base = arena.offsetOf(next);
    }

    /**
     * As fatias do canal de uma série de pool na arena: o buffer da arena (as duas memórias moram nele; quem lê pela
     * arena acha cada uma pelo cabeçalho). A série recomeça.
     */
    private arenaSeriesSlices(entry: PoolEntry): void {
        const channel = entry.channel;
        if (channel === undefined) return;
        channel.replaceSlices(
            Array.from({ length: channel.depth }, () => ({ buffer: entry.bufferSpec })),
        );
    }

    /** A arena em que o pool mora. */
    private arenaOf(entry: PoolEntry): PoolArena {
        return this.arenas[poolArenaKindOf(`pool:${entry.poolKey}`) ?? 'cpu'];
    }

    ensurePool(schema: Schema, produced = false): void {
        if (this.pools.has(schema.name)) return;
        this.createPool(
            schema.name,
            produced
                ? { id: schema.name, role: 'storage-rw', storage: 'pool', schema, upload: 'never' }
                : { id: schema.name, role: 'storage-ro', storage: 'pool', schema },
            schema,
        );
        for (const created of this.createdPools.splice(0)) {
            this.events.emit('poolCreated', { poolKey: created.poolKey, schema: created.schema });
        }
    }

    /** Desfaz um `acquireEntityRecords`; sem usuários, os registros são liberados (o pool fica). */
    releaseEntityRecords(declaration: EntityRecordDeclaration): void {
        const key = declaration.schema.name;
        const set = this.recordSets.get(key);
        if (set === undefined || --set.users > 0) return;
        for (const id of [...set.entry.slotByEntity.keys()]) this.removeRecord(set, id);
        this.recordSets.delete(key);
    }

    /**
     * Passa a manter a lista de instâncias com o schema dado (`slot.entities({ groups })`): pool com chave
     * `schema.name`, um `u32` por posição. Conjuntos com o mesmo schema compartilham a lista (contagem de usuários).
     * @throws Error se o schema não tem exatamente um campo `u32`.
     */
    acquireInstanceList(schema: StructSchema): void {
        const key = schema.name;
        const existing = this.instanceLists.get(key);
        if (existing !== undefined) {
            existing.users++;
            return;
        }
        const fields = [...schema.fields.entries()];
        if (fields.length !== 1 || fields[0]![1] !== FieldType.u32) {
            throw new Error(
                `ResourceSystem: lista de instâncias '${key}' exige um schema com um único campo u32.`,
            );
        }
        this.instanceLists.set(key, { field: fields[0]![0], users: 1 });
        if (!this.pools.has(key)) {
            this.createPool(key, { id: key, role: 'storage-ro', storage: 'pool', schema }, schema);
            this.pools.get(key)!.listField = fields[0]![0];
            for (const created of this.createdPools.splice(0)) {
                this.events.emit('poolCreated', {
                    poolKey: created.poolKey,
                    schema: created.schema,
                });
            }
        }
    }

    /** Desfaz um `acquireInstanceList`; sem usuários, as posições são liberadas (o pool fica). */
    releaseInstanceList(schema: StructSchema): void {
        const list = this.instanceLists.get(schema.name);
        if (list === undefined || --list.users > 0) return;
        this.instanceLists.delete(schema.name);
        const entry = this.pools.get(schema.name);
        if (entry === undefined) return;
        entry.occupants.forEach((occupant, slot) => {
            if (occupant !== undefined) this.clearInstance(schema.name, slot);
        });
    }

    /** Escreve `value` na posição `index` da lista de instâncias (enviado em faixas no próximo envio). */
    setInstance(poolKey: string, index: number, value: number): void {
        const list = this.instanceLists.get(poolKey);
        const entry = this.pools.get(poolKey);
        if (list === undefined || entry === undefined) {
            throw new Error(`ResourceSystem: lista de instâncias '${poolKey}' não adquirida.`);
        }
        while (index >= entry.capacity) this.growPool(entry);
        entry.count = Math.max(entry.count, index + 1);
        occupy(entry, index, value);
        this.markSlot(entry, index);
    }

    /** Libera a posição `index` da lista de instâncias. */
    clearInstance(poolKey: string, index: number): void {
        const entry = this.pools.get(poolKey);
        if (entry === undefined) return;
        entry.occupants[index] = undefined;
        this.clearSlot(entry, index);
        clearBit(entry.writtenBits, index);
    }

    /**
     * Passa à GPU a posse do descritor `descId` (em pool) de `resource`, em nome de `owner` (`slot.entities({ owns })`):
     * depois do primeiro envio a CPU não escreve mais o slot e mutação é ignorada com aviso único por Resource; o
     * crescimento do pool preserva o dado por cópia na GPU.
     * @throws Error se outro dono já tem a posse do mesmo slot.
     */
    acquireOwnership(owner: object, resource: Resource, descId: string): void {
        if (this.isIndividual(resource, descId)) {
            this.acquireWriter(owner, resource, descId);
            return;
        }
        const located = this.poolSlotOfDescriptor(resource, descId);
        if (located === undefined) return;
        const { entry, slot, span } = located;
        const current = entry.owners.get(slot);
        if (current !== undefined && current !== owner) {
            throw new Error(
                `ResourceSystem: o descritor '${descId}' de '${this.schemaNameOf(resource)}' já tem dono na GPU `
                    + '(dois conjuntos declaram owns sobre o mesmo dado).',
            );
        }
        for (let k = slot; k < slot + span; k++) {
            entry.owners.set(k, owner);
            setBit(entry.ownedBits, k);
        }
    }

    /** Devolve à CPU a posse tomada por `owner`; o dado de intenção é reenviado no próximo envio. */
    releaseOwnership(owner: object, resource: Resource, descId: string): void {
        const writers = this.writers.get(resource);
        if (writers?.get(descId) === owner) {
            writers.delete(descId);
            return;
        }
        const located = this.poolSlotOfDescriptor(resource, descId);
        if (located === undefined) return;
        const { entry, slot, span } = located;
        if (entry.owners.get(slot) !== owner) return;
        for (let k = slot; k < slot + span; k++) {
            entry.owners.delete(k);
            clearBit(entry.ownedBits, k);
            this.markSlot(entry, k);
        }
    }

    hasGpuWriter(resource: Resource, descId: string): boolean {
        return this.writers.get(resource)?.has(descId) === true;
    }

    isProduced(resource: Resource, descId: string): boolean {
        return this.producedBy.get(resource)?.get(descId)?.produced === true;
    }

    /**
     * O produtor `owner` declara se escreveu o descritor `descId` de `resource` neste quadro (spec 031, R5). O primeiro
     * Flow a marcar é o produtor; `produced: false` de quem não é produtor é ignorado, e um segundo produtor é erro.
     *
     * @throws Error se outro produtor já marca o descritor.
     */
    markProduced(owner: object, resource: Resource, descId: string, produced: boolean): void {
        if (!resource.getDescriptors().some((d) => d.id === descId))
            throw new Error(`markProduced: '${descId}' não é descritor do Resource.`);
        let byDesc = this.producedBy.get(resource);
        if (byDesc === undefined) this.producedBy.set(resource, (byDesc = new Map()));
        const current = byDesc.get(descId);
        if (current !== undefined && current.owner !== owner) {
            if (!produced) return;
            if (current.produced)
                throw new Error(`markProduced: '${descId}' já tem outro produtor neste quadro.`);
        }
        byDesc.set(descId, { owner, produced });
        // A série que gira na gravação (spec 043): a marca de produção é o anúncio — gira antes de o quadro ser gravado.
        if (produced) {
            const channel = this.channelOf(resource, descId);
            if (channel?.rotation === 'write') channel.markWritten(this.stamp());
        }
        // Só a mudança é anunciada (o descritor escrito todo quadro não repete o evento).
        if ((current?.produced === true) !== produced)
            this.events.emit('producedChanged', { resource, descId, produced });
    }

    /** O descritor `descId` de `resource` é individual (não em pool)? */
    private isIndividual(resource: Resource, descId: string): boolean {
        const desc = resource.getDescriptors().find((d) => d.id === descId);
        return desc !== undefined && desc.storage !== 'pool';
    }

    /**
     * Registra o escritor na GPU de um descritor individual (`owns` sobre geometria escrita por um estágio, spec 008).
     * @throws Error se outro conjunto já escreve o descritor.
     */
    private acquireWriter(owner: object, resource: Resource, descId: string): void {
        let writers = this.writers.get(resource);
        if (writers === undefined) this.writers.set(resource, (writers = new Map()));
        const current = writers.get(descId);
        if (current !== undefined && current !== owner) {
            throw new Error(
                `ResourceSystem: o descritor '${descId}' de '${this.schemaNameOf(resource)}' já tem escritor na GPU `
                    + '(dois conjuntos declaram owns sobre o mesmo dado).',
            );
        }
        writers.set(descId, owner);
    }

    /** Chave do pool do descritor `descId` de `resource` (com algoritmo, quando declarado), ou `undefined`. */
    poolKeyOf(resource: Resource, descId: string): string | undefined {
        const desc = resource
            .getDescriptors()
            .find((d) => d.id === descId && d.storage === 'pool' && d.schema !== undefined);
        return desc?.schema === undefined ? undefined : this.computePoolKey(desc.schema, resource);
    }

    private poolSlotOfDescriptor(
        resource: Resource,
        descId: string,
    ): { entry: PoolEntry; slot: number; span: number } | undefined {
        const poolKey = this.poolKeyOf(resource, descId);
        const entry = poolKey === undefined ? undefined : this.pools.get(poolKey);
        const tracked = trackedOf(resource);
        if (entry === undefined || tracked === undefined) return undefined;
        const slot = firstIn(tracked, entry);
        return entry.occupants[slot] !== resource
            ? undefined
            : { entry, slot, span: spanIn(tracked, entry) };
    }

    /**
     * Lê da GPU o dado de `resource` (o descritor `descId`, ou o primeiro com schema) e o devolve desempacotado pelo
     * schema — o caminho para a CPU ver um dado de posse da GPU (ex.: a pose de um corpo). Os pedidos da mesma
     * tarefa são agrupados: uma cópia por faixa contígua de slots de cada pool, um envio e uma leitura de volta; a
     * cópia entra depois do trabalho já enviado, então o valor é o do último quadro enviado. Resource fora da cena (ou
     * removido antes da resposta) resolve `undefined`. Nenhuma leitura acontece sem pedido.
     */
    read(resource: Resource, descId?: string): Promise<Record<string, unknown> | undefined> {
        return new Promise((resolve) => {
            this.pendingReads.push({ resource, descId, resolve });
            if (this.readsScheduled) return;
            this.readsScheduled = true;
            queueMicrotask(() => {
                this.flushReads();
            });
        });
    }

    /** `read` de vários Resources, num lote só. */
    readAll(
        resources: readonly Resource[],
        descId?: string,
    ): Promise<(Record<string, unknown> | undefined)[]> {
        return Promise.all(resources.map((r) => this.read(r, descId)));
    }

    /** Copia os pedidos pendentes para um staging (faixas contíguas por fonte), lê de volta e desempacota. */
    private flushReads(): void {
        this.readsScheduled = false;
        const requests = this.pendingReads.splice(0);
        const bySource = new Map<
            AnyBufferSpec,
            Map<number, { stride: number; items: ReadItem[] }>
        >();
        for (const request of requests) {
            const target = this.readTarget(request.resource, request.descId);
            if (target === undefined) {
                request.resolve(undefined);
                continue;
            }
            // Pelo buffer e a posição dos registros nele (na arena de pools, T060i, vários pools dividem o buffer).
            const base = target.base ?? 0;
            let byBase = bySource.get(target.source);
            if (byBase === undefined) bySource.set(target.source, (byBase = new Map()));
            let group = byBase.get(base);
            if (group === undefined) {
                group = { stride: target.stride, items: [] };
                byBase.set(base, group);
            }
            group.items.push({ ...target, request });
        }
        if (bySource.size === 0) return;
        const copies: {
            source: AnyBufferSpec;
            srcOffset: number;
            dstOffset: number;
            size: number;
        }[] = [];
        const placed: { item: ReadItem; dstOffset: number }[] = [];
        let total = 0;
        for (const [source, base, { stride, items }] of [...bySource].flatMap(([src, byBase]) =>
            [...byBase].map(([b, g]) => [src, b, g] as const),
        )) {
            const wanted = new Set<number>();
            for (const item of items) for (let k = 0; k < item.span; k++) wanted.add(item.slot + k);
            const slots = [...wanted].sort((a, b) => a - b);
            const dstOfSlot = new Map<number, number>();
            let k = 0;
            while (k < slots.length) {
                let end = k;
                while (end + 1 < slots.length && slots[end + 1] === slots[end]! + 1) end++;
                const size = (end - k + 1) * stride;
                copies.push({
                    source,
                    srcOffset: base + slots[k]! * stride,
                    dstOffset: total,
                    size,
                });
                for (let j = k; j <= end; j++) dstOfSlot.set(slots[j]!, total + (j - k) * stride);
                total += size;
                k = end + 1;
            }
            for (const item of items) placed.push({ item, dstOffset: dstOfSlot.get(item.slot)! });
        }
        const staging = this.core.create<StagingBufferSpec>({
            kind: 'buffer',
            subkind: 'staging',
            discriminator: `read:${this.readBatch++}`,
            byteSize: alignUp(total, 4),
        });
        this.core.record('resource_read', (frame) => {
            for (const c of copies) frame.copy(c.source, staging, c.size, c.srcOffset, c.dstOffset);
        });
        this.core.submit();
        void this.core.readback(staging).then(
            (bytes) => {
                this.core.destroy(staging);
                for (const { item, dstOffset } of placed) {
                    const alive = trackedOf(item.request.resource)?.allocated === true;
                    // A leitura mais curta que a faixa pedida (o buffer trocado entre o pedido e a cópia): sem valor.
                    const whole = dstOffset + item.span * item.stride <= bytes.byteLength;
                    if (!alive || !whole) item.request.resolve(undefined);
                    else if (item.span > 1 || item.counted)
                        item.request.resolve(item.schema.unpackRange(bytes, item.span, dstOffset));
                    else item.request.resolve(item.schema.unpack(bytes, dstOffset));
                }
            },
            () => {
                this.core.destroy(staging);
                for (const { item } of placed) item.request.resolve(undefined);
            },
        );
    }

    /** Fonte, slot e schema da leitura: slot do pool, ou o buffer individual inteiro (slot 0). */
    private readTarget(
        resource: Resource,
        descId: string | undefined,
    ): Omit<ReadItem, 'request'> | undefined {
        if (trackedOf(resource)?.allocated !== true) return undefined;
        const desc = resource.getDescriptors().find(
            (d) =>
                (descId === undefined || d.id === descId)
                && d.schema instanceof StructSchema
                // Pedido pelo id, também o contador `indirect` que a GPU escreve (a contagem de uma fila: o buffer é
                // copiável); sem o id, o primeiro uniform ou storage, como sempre.
                && (isTypedBufferRole(d) || (descId !== undefined && d.role === 'indirect')),
        );
        const schema = desc?.schema;
        if (desc === undefined || !(schema instanceof StructSchema)) return undefined;
        if (desc.storage === 'pool') {
            const entry = this.pools.get(this.computePoolKey(schema, resource));
            const tracked = trackedOf(resource)!;
            if (entry === undefined) return undefined;
            const slot = firstIn(tracked, entry);
            if (entry.occupants[slot] !== resource) return undefined;
            return {
                source: entry.channel !== undefined ? latestSlice(entry.channel) : entry.bufferSpec,
                base: entry.base,
                stride: entry.stride,
                slot,
                span: spanIn(tracked, entry),
                counted: desc.count !== undefined,
                schema,
            };
        }
        const buffer = this.allocations.get(resource)?.get(desc.id)?.buffer;
        if (buffer === undefined) return undefined;
        // Descritor próprio com `count` (spec 039: ex.: os intervalos de cor do `GraphColorer`): a faixa inteira, por campo.
        return {
            source: buffer,
            stride: alignUp(schema.stride, 4),
            slot: 0,
            span: desc.count ?? 1,
            counted: desc.count !== undefined,
            schema,
        };
    }

    hasPool(poolKey: string): boolean {
        return this.pools.has(poolKey);
    }

    /** Desfaz as inscrições no EventBus e descarta os Flows alocados (descarte da cena). */
    dispose(): void {
        this.binder.dispose();
        this.arenas.cpu.destroy();
        this.arenas.gpu.destroy();
        for (const off of this.subscriptions) off();
        this.subscriptions.length = 0;
    }

    // ── ResourceDirectory ────────────────────────────────────────────────────

    bufferOf(resource: Resource, descId: string): AnyBufferSpec | undefined {
        const allocation = this.allocations.get(resource)?.get(descId);
        // A série de vértices (spec 043): a fatia atual — quem busca o buffer a cada quadro recebe a do quadro.
        if (allocation?.channel?.allocated === true && allocation.desc.role === 'vertex')
            return allocation.channel.buffer(0);
        return allocation?.buffer;
    }

    /**
     * Aloca agora o descritor individual `descId` de `resource` se ainda não estiver alocado (descritores
     * `allocation: 'onDemand'`; spec 008) e devolve o buffer — ou `undefined` para textura (spec 017; lida por
     * `textureOf`/`textureViewOf`; as `sizeFromCanvas` acompanham o canvas como as demais). Chamado fora da gravação
     * (numa transição). Resource fora da cena ou sem o descritor: `undefined`.
     */
    ensureAllocated(resource: Resource, descId: string): AnyBufferSpec | undefined {
        if (trackedOf(resource)?.allocated !== true) return undefined;
        const existing = this.allocations.get(resource)?.get(descId);
        if (existing !== undefined) return existing.buffer;
        const desc = resource.getDescriptors().find((d) => d.id === descId && d.storage !== 'pool');
        if (desc === undefined) return undefined;
        const allocation = this.allocateDescriptor(
            resource,
            desc,
            this.takePending(resource, descId),
        );
        const own = this.ownForWrite(resource);
        if (own === undefined) this.allocations.set(resource, new Map([[desc.id, allocation]]));
        else own.set(desc.id, allocation);
        // Um objeto próprio alocado agora: quem monta o quadro por evento (os planos de desenho) o vê chegar.
        // A cópia de uma vista (spec 044) é anunciada pelo Resource da cena: quem escuta o conhece por ele e busca o
        // objeto pelo diretório da própria vista.
        this.events.emit('resourceAllocated', {
            resource: this.twinScope.has(resource)
                ? (Object.getPrototypeOf(resource) as Resource)
                : resource,
            descId,
        });
        return allocation.buffer;
    }

    textureOf(resource: Resource, descId: string): TextureSpec | undefined {
        return this.allocations.get(resource)?.get(descId)?.texture;
    }

    /**
     * A vista foi destruída por este sistema (a textura dela saiu: redescrição, troca de tamanho, remoção) e não foi
     * recriada. Quem guardou a vista para ligar (uma fonte privada de Flow) espera em vez de montar o grupo com ela —
     * o Flow religa a nova no `framePrepare`.
     */
    isRetired(view: TextureViewSpec): boolean {
        return this.retiredViews.has(view);
    }

    private retire(view: TextureViewSpec): void {
        this.retiredViews.add(view);
        this.core.destroy(view);
    }

    textureViewOf(resource: Resource, descId: string): TextureViewSpec | undefined {
        return this.allocations.get(resource)?.get(descId)?.view;
    }

    samplerOf(resource: Resource, descId: string): SamplerSpec | undefined {
        return this.allocations.get(resource)?.get(descId)?.sampler;
    }

    channelOf(resource: Resource, descId: string): TemporalChannel | undefined {
        return (
            this.allocations.get(resource)?.get(descId)?.channel
            ?? this.pendingChannels.get(resource)?.get(descId)
        );
    }

    channelOfPool(poolKey: string): TemporalChannel | undefined {
        return this.pools.get(poolKey)?.channel;
    }

    markWritten(resource: Resource, descId: string): void {
        this.channelOf(resource, descId)?.markWritten(this.stamp());
    }

    markPoolWritten(poolKey: string): void {
        const entry = this.pools.get(poolKey);
        const channel = entry?.channel;
        if (entry === undefined || channel === undefined) return;
        if (entry.inArena && !channel.writtenThisFrame) this.arenaSeriesWrite(entry);
        channel.markWritten(this.stamp());
    }

    invalidateChannel(resource: Resource, descId: string): void {
        const channel = this.channelOf(resource, descId);
        channel?.invalidate();
        if (channel !== undefined) this.writeClock(channel);
    }

    invalidatePoolChannel(poolKey: string): void {
        this.channelOfPool(poolKey)?.invalidate();
    }

    private stamp(): { readonly frame: number; readonly elapsed: number } {
        return { frame: this.recordings, elapsed: this.recordingElapsed };
    }

    /** Canal novo registrado para girar a cada quadro (`tiles`: a série por páginas, spec 034 T060a). */
    private openChannel(
        name: string,
        depth: number,
        tiles?: readonly [number, number, number],
        rotation: 'frame' | 'write' = 'frame',
    ): TemporalChannel {
        const channel = new TemporalChannel(name, depth, undefined, tiles, rotation);
        this.channels.add(channel);
        return channel;
    }

    /**
     * As páginas por eixo de uma série por páginas de `width` × `height` × `depth` texels (`depth` só nas texturas 3D;
     * sem o terceiro lado da página, ela tem a profundidade inteira).
     */
    private static tilesOf(
        desc: GPUDescriptor,
        width: number,
        height: number,
        depth: number,
    ): readonly [number, number, number] | undefined {
        const tile = desc.history?.pages?.tile;
        if (tile === undefined) return undefined;
        const d = tile[2] ?? depth;
        if (width % tile[0] !== 0 || height % tile[1] !== 0 || depth % d !== 0) {
            throw new RangeError(
                `ResourceSystem: série por páginas '${desc.id}' — ${width}×${height}×${depth} não se divide em páginas de ${tile.join('×')}.`,
            );
        }
        return [width / tile[0], height / tile[1], depth / d];
    }

    /**
     * Os carimbos (zerados: nenhuma página escrita) e o relógio de uma série por páginas, recriados com o alvo. Com
     * `arena` (spec 042, D8), os carimbos moram na região `stamps:<arena>` da arena da GPU, zerada na GPU; se a arena
     * se moveu, os estágios religam.
     */
    private pagedBuffers(
        channel: TemporalChannel,
        disc: string,
        tiles: readonly [number, number, number],
        arena?: string,
    ): void {
        const paged = channel.paged;
        if (paged === undefined) return;
        paged.tiles = tiles;
        if (paged.stamps !== undefined) this.core.destroy(paged.stamps);
        if (paged.clock !== undefined) this.core.destroy(paged.clock);
        const pages = tiles[0] * tiles[1] * tiles[2];
        if (arena !== undefined) {
            paged.stamps = undefined;
            const key = `stamps:${arena}` as const;
            poolArenaSlot(key, 'gpu');
            const gpu = this.arenas.gpu;
            const oldByteSize = gpu.buffer.byteSize;
            const moved = gpu.ensure(key, Math.max(4, pages * 4), pages);
            const target = gpu.buffer;
            const offset = gpu.offsetOf(key);
            this.core.record(`paged_stamps_clear:${disc}`, (frame) => {
                frame.clear(target, offset, Math.max(4, pages * 4));
            });
            this.core.submit();
            if (moved) this.gpuArenaMoved(oldByteSize);
        } else {
            paged.stamps = this.core.create<StorageBufferSpec>({
                kind: 'buffer',
                subkind: 'storage',
                discriminator: `${disc}:stamps:${tiles.join('x')}`,
                byteSize: Math.max(16, pages * 4),
            });
        }
        paged.clock = this.core.create<UniformBufferSpec>({
            kind: 'buffer',
            subkind: 'uniform',
            discriminator: `${disc}:clock`,
            byteSize: 16,
        });
    }

    /**
     * O conteúdo da série por páginas `arena` na região `series:<arena>` da arena da GPU (spec 042, D8), com `bytes`
     * bytes e `elements` elementos; devolve o buffer da arena. Se ela se moveu, os estágios religam.
     */
    private seriesInArena(arena: string, bytes: number, elements: number): StorageBufferSpec {
        const key = `series:${arena}` as const;
        poolArenaSlot(key, 'gpu');
        const gpu = this.arenas.gpu;
        const oldByteSize = gpu.buffer.byteSize;
        if (gpu.ensure(key, bytes, elements)) this.gpuArenaMoved(oldByteSize);
        return gpu.buffer;
    }

    /** A arena da GPU se moveu: os pools dela e todos os estágios religam (nenhum pool precisa morar nela). */
    private gpuArenaMoved(oldByteSize: number): void {
        this.arenaMoved('gpu');
        this.events.emit('poolReallocated', {
            poolKey: 'pool_arena_gpu',
            oldByteSize,
            newByteSize: this.arenas.gpu.buffer.byteSize,
        });
    }

    /** O relógio da série por páginas (a época) na GPU: na alocação e na invalidação. */
    private writeClock(channel: TemporalChannel): void {
        const clock = channel.paged?.clock;
        if (clock === undefined) return;
        this.core.write(clock, new Uint32Array([channel.paged!.epoch, 0, 0, 0]));
    }

    /** O canal de um descritor sob demanda, sem fatias até o pedido. */
    private pendChannel(resource: Resource, desc: GPUDescriptor): void {
        let pending = this.pendingChannels.get(resource);
        if (pending === undefined) this.pendingChannels.set(resource, (pending = new Map()));
        if (!pending.has(desc.id))
            pending.set(
                desc.id,
                this.openChannel(
                    `${desc.id}:${this.identityOf(resource)}`,
                    desc.history!.depth,
                    desc.history!.pages === undefined ? undefined : [1, 1, 1],
                ),
            );
    }

    /** Tira o canal pendente do descritor (as fatias vão nascer). */
    private takePending(resource: Resource, descId: string): TemporalChannel | undefined {
        const pending = this.pendingChannels.get(resource);
        const channel = pending?.get(descId);
        pending?.delete(descId);
        return channel;
    }

    /** O Resource saiu: os canais pendentes dele param de girar. */
    private closePending(resource: Resource): void {
        const pending = this.pendingChannels.get(resource);
        if (pending === undefined) return;
        for (const channel of pending.values()) this.channels.delete(channel);
        this.pendingChannels.delete(resource);
    }

    /** Número de slots ocupáveis no pool (maior slot já usado + 1). 0 se o pool não existe. */
    poolCount(poolKey: string): number {
        return this.pools.get(poolKey)?.count ?? 0;
    }

    /** Slot de um entityId dentro do pool (offset = slot × stride). */
    poolSlotOf(poolKey: string, entityId: EntityId): number | undefined {
        return this.pools.get(poolKey)?.slotByEntity.get(entityId);
    }

    /** Faixa de um entityId no pool (`count` slots a partir de `first`; spec 008). */
    poolRangeOf(
        poolKey: string,
        entityId: EntityId,
    ):
        | {
              /** Primeiro slot da faixa. */
              readonly first: number;
              /** Slots da faixa. */
              readonly count: number;
          }
        | undefined {
        const entry = this.pools.get(poolKey);
        const first = entry?.slotByEntity.get(entityId);
        if (entry === undefined || first === undefined) return undefined;
        const occupant = entry.occupants[first];
        if (occupant === RECORD_OCCUPANT) {
            // O registro de entidade: um slot, ou a faixa de instâncias (spec 049).
            const span = [...this.recordSets.values()]
                .find((s) => s.entry === entry)
                ?.spans.get(entityId);
            return { first, count: span ?? 1 };
        }
        const tracked =
            occupant === undefined || typeof occupant === 'number'
                ? undefined
                : trackedOf(occupant);
        return { first, count: tracked === undefined ? 1 : spanIn(tracked, entry) };
    }

    /**
     * A faixa que o descritor `descId` do `resource` ocupa no pool dele (`count` slots a partir de `first`), inclusive a
     * faixa adicional (`secondary`, spec 049) que `poolRangeOf` não enxerga; `undefined` fora da cena ou sem o descritor.
     */
    poolRangeOfResource(
        resource: Resource,
        descId: string,
    ): { readonly first: number; readonly count: number } | undefined {
        const located = this.poolSlotOfDescriptor(resource, descId);
        return located === undefined ? undefined : { first: located.slot, count: located.span };
    }

    /** O slot do pool é de posse da GPU (`acquireOwnership`)? */
    poolSlotOwnedByGpu(poolKey: string, slot: number): boolean {
        const entry = this.pools.get(poolKey);
        return entry !== undefined && hasBit(entry.ownedBits, slot);
    }

    /** EntityId que ocupa o slot dado dentro do pool. Inverso de `poolSlotOf`. */
    poolEntityBySlot(poolKey: string, slot: number): EntityId | undefined {
        const id = this.pools.get(poolKey)?.entityBySlot[slot];
        return id === undefined || id < 0 ? undefined : asEntityId(id);
    }

    /**
     * Bitset de slots ocupados do pool na GPU (`array<u32>`, um bit por slot; spec 008): criado no primeiro pedido com
     * o estado atual e mantido por envio das palavras mudadas no mesmo quadro da alocação ou liberação; recriado no
     * crescimento do pool (com `poolReallocated`).
     */
    poolLiveBuffer(poolKey: string): StorageBufferSpec | undefined {
        const entry = this.pools.get(poolKey);
        if (entry === undefined) return undefined;
        entry.liveSpec ??= this.createLiveBuffer(entry);
        return entry.liveSpec;
    }

    poolLiveSource(poolKey: string): ResolvedSource | undefined {
        const buffer = this.poolLiveBuffer(poolKey);
        const entry = this.pools.get(poolKey);
        if (buffer === undefined || entry === undefined) return undefined;
        return entry.liveInArena
            ? {
                  kind: 'buffer',
                  buffer,
                  offset: entry.liveBase,
                  size: this.arenas.cpu.sizeOf(`live:${poolKey}`),
              }
            : { kind: 'buffer', buffer };
    }

    /**
     * Cria o bitset de vivos com o tamanho da capacidade e escreve o estado atual — na região dos vivos da arena, se um
     * leitor pela arena os declarou (T060i).
     */
    private createLiveBuffer(entry: PoolEntry): StorageBufferSpec {
        if (poolArenaSlotOf(`live:${entry.poolKey}`) !== undefined) {
            entry.liveInArena = true;
            const key = `live:${entry.poolKey}` as const;
            const arena = this.arenas.cpu;
            if (arena.ensure(key, Math.max(4, entry.liveBits.byteLength), entry.liveBits.length))
                this.arenaMoved('cpu');
            entry.liveBase = arena.offsetOf(key);
            this.core.write(arena.buffer, entry.liveBits, entry.liveBase);
            entry.liveLo = 1;
            entry.liveHi = 0;
            return arena.buffer;
        }
        const spec = this.core.create<StorageBufferSpec>({
            kind: 'buffer',
            subkind: 'storage',
            discriminator: `pool:${entry.poolKey}:live:gen${entry.generation}`,
            byteSize: Math.max(4, entry.liveBits.byteLength),
        });
        this.core.write(spec, entry.liveBits);
        entry.liveLo = 1;
        entry.liveHi = 0;
        return spec;
    }

    /** Buffer do pool (storage, ou uniform para pools de uniforms). */
    poolBufferSpec(poolKey: string): PoolBufferSpec | undefined {
        return this.pools.get(poolKey)?.bufferSpec;
    }

    poolInfo(poolKey: string): PoolInfo | undefined {
        const entry = this.pools.get(poolKey);
        if (entry === undefined) return undefined;
        return {
            poolKey,
            schema: entry.schema,
            buffer: entry.bufferSpec,
            offset: entry.base,
            size: entry.inArena
                ? this.arenaOf(entry).sizeOf(`pool:${entry.poolKey}`)
                : entry.bufferSpec.byteSize,
            totalSize: entry.inArena
                ? this.arenaRegions(entry).reduce((n, r) => n + this.arenaOf(entry).sizeOf(r), 0)
                : entry.bufferSpec.byteSize,
            stride: entry.stride,
            count: entry.count,
            capacity: entry.capacity,
            generation: entry.generation,
            gpuOwned: entry.owners.size,
            allocated: entry.demanded,
        };
    }

    /**
     * Resolve o poolKey do primeiro descritor em pool do Resource (schema.name +
     * algoritmo, quando declarado), ou undefined se não usa pool.
     */
    poolKeyForResource(resource: Resource): string | undefined {
        for (const desc of resource.getDescriptors()) {
            if (desc.storage === 'pool' && desc.schema !== undefined) {
                return this.computePoolKey(desc.schema, resource);
            }
        }
        return undefined;
    }

    // ── Ciclo de vida ────────────────────────────────────────────────────────

    /**
     * Muda o estado de `resource` para `to`, validando contra as transições do handler do estado atual.
     * @throws Error com estado atual, destino e schema quando a transição não é válida.
     */
    transition(resource: Resource, to: ResourceState): void {
        const from = resource.state;
        if (!this.stateRegistry.canTransition(from, to)) {
            throw new Error(
                `ResourceSystem: transição inválida ${from} → ${to} em '${this.schemaNameOf(resource)}'.`,
            );
        }
        resource.state = to;
    }

    private onResourcesChanged(added: readonly Resource[], removed: readonly Resource[]): void {
        // Quem referencia slots de outro Resource (`slotRefs` com `ref:`) é alocado depois dos referidos da mesma
        // inserção (spec 008).
        const referring: Resource[] = [];
        for (const r of added) this.allocate(r, referring);
        for (const r of referring) this.allocate(r);
        // Pools novos são anunciados depois de a inserção inteira estar alocada: um Flow instanciado pelo
        // `poolCreated` (ex.: o solver do corpo) já encontra os pools dos outros Resources da mesma entidade.
        for (const entry of this.createdPools.splice(0)) {
            this.events.emit('poolCreated', { poolKey: entry.poolKey, schema: entry.schema });
        }
        // As vistas (spec 044): o Resource novo ganha a cópia em cada vista da cena; a vista nova, as cópias de todos.
        for (const r of added)
            for (const scope of this.viewScopes.values()) this.allocateTwin(scope, r);
        for (const r of added) {
            const view = r.getView?.();
            if (view !== undefined) this.addView(view);
        }
        for (const r of removed) {
            const view = r.getView?.();
            if (view !== undefined) this.removeView(view.key);
            for (const scope of this.viewScopes.values()) this.releaseTwin(scope, r);
            this.release(r);
        }
    }

    // ── Dado reativo e fila de sujos ────────────────────────────────────────

    /**
     * Mutação em `resource.data` (campo de topo `field`, ou todos): os slots dos seus pools são marcados na hora, com o
     * campo (o envio é por faixas, no `frameRecording`); objetos próprios entram na fila de envio inteiro.
     */
    private markDirty(resource: Resource, field?: string): void {
        // O estado da C2 fica no próprio Resource (sem consulta a mapa por mutação).
        const tracked = trackedOf(resource);
        if (tracked?.allocated !== true) return;
        const state = resource.state;
        if (state !== ResourceState.Ready && state !== ResourceState.Dirty) {
            const handler = this.stateRegistry.get(state);
            if (handler.ignoreDirtyMark()) {
                if (handler.reportsIgnoredMutation()) this.warnIgnoredMutation(resource);
                return;
            }
        }
        // Só objetos próprios passam pela fila (e pelo estado Dirty); dado em pool vai pelo slot marcado abaixo.
        if (tracked.own) {
            if (field === undefined) tracked.ownChanged = 'all';
            else if (tracked.ownChanged !== 'all') {
                tracked.ownChanged ??= new Set<string>();
                tracked.ownChanged.add(field);
            }
            if (state !== ResourceState.Dirty) {
                this.transition(resource, ResourceState.Dirty);
                this.dirty.add(resource);
            }
        }
        for (const { entry, descId } of tracked.pools) {
            const first = firstIn(tracked, entry);
            if (hasBit(entry.ownedBits, first) && hasBit(entry.writtenBits, first)) {
                this.warnOwnedMutation(resource, descId);
                continue;
            }
            const end = first + spanIn(tracked, entry);
            for (let slot = first; slot < end; slot++) this.markSlot(entry, slot, field);
        }
    }

    /**
     * Envia os recursos sujos **até a fila esvaziar**: objetos próprios inteiros (com `resourceReady`) e os slots
     * marcados dos pools por faixas contíguas (com um `poolWritten` por pool). Uma reação a um desses eventos que suje
     * outro recurso (ex.: a matriz da luz gravada no `ShadowMap`) entra no mesmo quadro.
     */
    private flushDirty(): void {
        let rounds = 0;
        while (this.dirty.size > 0 || this.dirtyPools.size > 0) {
            if (++rounds > MAX_FLUSH_ROUNDS) {
                throw new Error(
                    `ResourceSystem: a fila de sujos não esvaziou em ${MAX_FLUSH_ROUNDS} rodadas (ciclo de reações a resourceReady/poolWritten).`,
                );
            }
            if (this.dirty.size === 0) {
                // Recursos drenados: os pools vão de uma vez, com o que as reações sujaram na mesma faixa.
                this.flushPools();
                continue;
            }
            // Troca de filas (sem cópia): reações durante o envio entram nas novas.
            const batch = this.dirty;
            this.dirty = new Set();
            for (const resource of batch) {
                if (trackedOf(resource)?.allocated !== true) continue;
                // Os slots de pool já foram marcados na mutação; aqui só os objetos próprios.
                if (!this.stateRegistry.get(resource.state).suppressCpuUpload()) {
                    this.uploadOwn(resource);
                    if (this.viewScopes.size > 0) this.uploadTwins(resource);
                }
                this.transition(resource, ResourceState.Ready);
                if (this.allocations.has(resource))
                    this.events.emit('resourceReady', { payload: { resource } });
            }
        }
    }

    /** Dado do ocupante para empacotar: o dado cru do Resource (sem o proxy reativo) ou o registro da C2. */
    private occupantData(
        entry: PoolEntry,
        slot: number,
        occupant: Occupant,
    ): Record<string, unknown> {
        if (typeof occupant === 'number') {
            this.listValue[entry.listField!] = occupant;
            return this.listValue;
        }
        if (occupant === RECORD_OCCUPANT) {
            const store = entry.records!;
            const base = slot * store.fields.length;
            store.fields.forEach((field, i) => {
                store.scratch[field] = store.data[base + i]!;
            });
            return store.scratch;
        }
        return trackedOf(occupant)?.raw ?? (occupant.data as Record<string, unknown>);
    }

    /** Marca as palavras do bitset de vivos de `[first, end)` para o próximo envio (só se o bitset existe na GPU). */
    private markLive(entry: PoolEntry, first: number, end: number): void {
        if (entry.liveSpec === undefined || end <= first) return;
        entry.liveLo = Math.min(entry.liveLo > entry.liveHi ? Infinity : entry.liveLo, first >>> 5);
        entry.liveHi = Math.max(entry.liveHi, (end - 1) >>> 5);
        if (!entry.queued) {
            entry.queued = true;
            this.dirtyPools.add(entry);
        }
    }

    /** Envia as palavras marcadas do bitset de vivos numa escrita. */
    private flushLive(entry: PoolEntry): void {
        if (entry.liveSpec === undefined || entry.liveLo > entry.liveHi) return;
        const lo = entry.liveLo;
        const hi = entry.liveHi;
        entry.liveLo = 1;
        entry.liveHi = 0;
        this.core.write(
            entry.liveSpec,
            entry.liveBits.subarray(lo, hi + 1),
            entry.liveBase + lo * 4,
        );
    }

    /**
     * Pool `'always'` do ocupante cujo empacotamento não é o do dado inteiro (spec 008): dado por campo (`count`) ou com
     * referências de slot; `undefined` nos demais.
     */
    private packedRef(entry: PoolEntry, occupant: Occupant): PoolRef | undefined {
        if (typeof occupant === 'number' || occupant === RECORD_OCCUPANT) return undefined;
        const pools = trackedOf(occupant)?.pools;
        if (pools === undefined || pools === NO_POOLS) return undefined;
        for (const ref of pools)
            if (ref.entry === entry && (ref.counted || ref.desc.slotRefs !== undefined)) return ref;
        return undefined;
    }

    /** Faixa do descritor `descId` (em pool) de `resource` na cena, ou `undefined`. */
    private rangeOfDescriptor(resource: Resource, descId: string): PoolRange | undefined {
        const tracked = trackedOf(resource);
        if (tracked === undefined) return undefined;
        const desc = resource
            .getDescriptors()
            .find((d) => d.id === descId && d.storage === 'pool' && d.schema !== undefined);
        if (desc?.schema === undefined) return undefined;
        const entry = this.pools.get(this.computePoolKey(desc.schema, resource));
        if (entry === undefined) return undefined;
        const first = firstIn(tracked, entry);
        if (first < 0 || entry.occupants[first] !== resource) return undefined;
        return { first, span: spanIn(tracked, entry) };
    }

    /** Slot absoluto de uma referência (`slotRefs`), com o erro que nomeia o descritor, o campo e o alvo. */
    private refSlot(
        resource: Resource,
        desc: GPUDescriptor,
        field: string,
        target: Resource,
        targetDesc: string,
        index: unknown,
    ): number {
        const where = `ResourceSystem: '${this.schemaNameOf(resource)}', descritor '${desc.id}', campo '${field}'`;
        const range = this.rangeOfDescriptor(target, targetDesc);
        if (range === undefined) {
            throw new Error(
                `${where}: o Resource referido ('${this.schemaNameOf(target)}') não está na cena com o descritor `
                    + `'${targetDesc}' — insira-o antes de quem o referencia.`,
            );
        }
        if (
            typeof index !== 'number'
            || !Number.isInteger(index)
            || index < 0
            || index >= range.span
        ) {
            throw new RangeError(
                `${where}: índice ${String(index)} fora da faixa de '${this.schemaNameOf(target)}' `
                    + `(${range.span} slots no descritor '${targetDesc}').`,
            );
        }
        if (target !== resource) this.noteReferrer(target, resource);
        return range.first + index;
    }

    /** Cópia rasa do registro com os campos de `slotRefs` trocados pelo slot absoluto (dado de um registro). */
    private resolveSlotRefs(
        resource: Resource,
        desc: GPUDescriptor,
        value: Record<string, unknown>,
    ): Record<string, unknown> {
        const refs = desc.slotRefs;
        if (refs === undefined) return value;
        const out = { ...value };
        for (const [field, target] of Object.entries(refs)) {
            const v = value[field];
            if (v === undefined) continue;
            const [kind, descId] = splitTarget(target);
            if (kind === 'self') {
                out[field] = this.refSlot(resource, desc, field, resource, descId, v);
                continue;
            }
            const ref = v as { body?: unknown; index?: unknown };
            out[field] = this.refSlot(
                resource,
                desc,
                field,
                ref.body as Resource,
                descId,
                ref.index,
            );
        }
        return out;
    }

    /**
     * Reescreve, nos bytes já empacotados de `n` registros a partir de `byteOffset`, os campos de `slotRefs` com o slot
     * absoluto — dado por campo (`count`): índices locais em arrays (`self:`) ou `{ body, index }` por registro (`ref:`).
     */
    private patchSlotRefs(
        target: ArrayBuffer | Uint8Array,
        byteOffset: number,
        schema: StructSchema,
        resource: Resource,
        desc: GPUDescriptor,
        start: number,
        n: number,
    ): void {
        const refs = desc.slotRefs;
        if (refs === undefined) return;
        const soa = (trackedOf(resource)?.raw ?? (resource.data as Record<string, unknown>))[
            desc.id
        ] as Record<string, unknown>;
        const buffer = target instanceof ArrayBuffer ? target : (target.buffer as ArrayBuffer);
        const base = (target instanceof ArrayBuffer ? 0 : target.byteOffset) + byteOffset;
        const view = new DataView(buffer);
        for (const [field, ref] of Object.entries(refs)) {
            const [kind, descId] = splitTarget(ref);
            const values = soa[field] as ArrayLike<number> | number | undefined;
            if (values === undefined) continue;
            // O campo, ou um componente de um campo vetorial (`block.w`).
            const dot = field.indexOf('.');
            const component = dot < 0 ? 0 : 'xyzw'.indexOf(field.slice(dot + 1));
            if (component < 0) {
                throw new TypeError(
                    `ResourceSystem: '${this.schemaNameOf(resource)}', descritor '${desc.id}': componente desconhecido `
                        + `em '${field}' (x, y, z ou w).`,
                );
            }
            const offset = schema.offsetOf(dot < 0 ? field : field.slice(0, dot)) + 4 * component;
            for (let k = 0; k < n; k++) {
                // Um número só: o mesmo índice local para todos os registros da faixa.
                const value: unknown = typeof values === 'number' ? values : values[start + k];
                // `ref:`: `{ body, index }` por registro — o slot na faixa de outro Resource.
                const other = kind === 'ref' ? (value as Partial<SlotRef> | undefined) : undefined;
                const slot = this.refSlot(
                    resource,
                    desc,
                    field,
                    other === undefined ? resource : (other.body as Resource),
                    descId,
                    other === undefined ? value : other.index,
                );
                view.setUint32(base + k * schema.stride + offset, slot, true);
            }
        }
    }

    /** Registra que `referrer` guarda slots de `target` (aviso se `target` sair antes). */
    private noteReferrer(target: Resource, referrer: Resource): void {
        let set = this.referrers.get(target);
        if (set === undefined) this.referrers.set(target, (set = new Set()));
        set.add(referrer);
    }

    /**
     * Marca o slot para o próximo envio, com os campos de topo mudados (`undefined` = todos), que o `poolWritten`
     * do pool agrega.
     */
    private markSlot(entry: PoolEntry, slot: number, field?: string): void {
        if (!entry.queued) {
            entry.queued = true;
            this.dirtyPools.add(entry);
            entry.changedFields = field === undefined ? undefined : new Set([field]);
        } else if (field === undefined) entry.changedFields = undefined;
        else entry.changedFields?.add(field);
        const word = slot >>> 5;
        entry.dirtyBits[word] = (entry.dirtyBits[word] ?? 0) | (1 << (slot & 31));
    }

    private clearSlot(entry: PoolEntry, slot: number): void {
        const word = slot >>> 5;
        entry.dirtyBits[word] = (entry.dirtyBits[word] ?? 0) & ~(1 << (slot & 31));
    }

    /**
     * Envia os slots marcados de cada pool: percorre o bitset em ordem, junta faixas contíguas, empacota os ocupantes
     * de cada faixa na área reutilizável e faz uma escrita por faixa; depois emite `poolWritten` com as faixas.
     */
    private flushPools(): void {
        const pools = [...this.dirtyPools];
        this.dirtyPools.clear();
        for (const entry of pools) {
            entry.queued = false;
            this.flushLive(entry);
            const ranges: [number, number][] = [];
            const bits = entry.dirtyBits;
            let runStart = -1;
            let runEnd = -1;
            for (let word = 0; word < bits.length; word++) {
                let w = bits[word]!;
                if (w === 0) continue;
                bits[word] = 0;
                while (w !== 0) {
                    const bit = 31 - Math.clz32(w & -w);
                    w &= w - 1;
                    const slot = (word << 5) | bit;
                    if (entry.occupants[slot] === undefined) continue;
                    // Posse da GPU: só o primeiro envio do slot sai da CPU.
                    if (hasBit(entry.ownedBits, slot) && hasBit(entry.writtenBits, slot)) continue;
                    if (runStart >= 0 && slot === runEnd + 1) {
                        runEnd = slot;
                        continue;
                    }
                    if (runStart >= 0) this.writeRun(entry, runStart, runEnd, ranges);
                    runStart = runEnd = slot;
                }
            }
            if (runStart >= 0) this.writeRun(entry, runStart, runEnd, ranges);
            const fields = entry.changedFields;
            entry.changedFields = undefined;
            if (ranges.length > 0) {
                this.events.emit('poolWritten', {
                    poolKey: entry.poolKey,
                    schema: entry.schema,
                    ranges,
                    ...(fields !== undefined ? { fields: [...fields] } : {}),
                });
            }
        }
    }

    /** Empacota os ocupantes de `first..last` e os escreve com um `core.write`. */
    private writeRun(
        entry: PoolEntry,
        first: number,
        last: number,
        ranges: [number, number][],
    ): void {
        const count = last - first + 1;
        const bytes = count * entry.stride;
        if (this.scratch.byteLength < bytes)
            this.scratch = new ArrayBuffer(Math.max(bytes, this.scratch.byteLength * 2));
        for (let slot = first; slot <= last; slot++) {
            const occupant = entry.occupants[slot]!;
            const offset = (slot - first) * entry.stride;
            const schema = entry.schema;
            const initial = entry.initial.size > 0 ? entry.initial.get(slot) : undefined;
            if (initial !== undefined) {
                new Uint8Array(this.scratch, offset, entry.stride).set(initial);
                entry.initial.delete(slot);
            } else if (schema instanceof StructSchema && this.packedRef(entry, occupant)) {
                const resource = occupant as Resource;
                const tracked = trackedOf(resource)!;
                const ref = this.packedRef(entry, occupant)!;
                const raw = tracked.raw;
                if (ref.counted) {
                    const local = slot - firstIn(tracked, entry);
                    const soa = raw[ref.descId] as Record<string, unknown>;
                    schema.packRangeInto(this.scratch, offset, soa, local, 1);
                    this.patchSlotRefs(this.scratch, offset, schema, resource, ref.desc, local, 1);
                } else {
                    schema.packInto(
                        this.scratch,
                        offset,
                        this.resolveSlotRefs(resource, ref.desc, raw),
                    );
                }
            } else if (schema instanceof StructSchema) {
                schema.packInto(this.scratch, offset, this.occupantData(entry, slot, occupant));
            } else {
                const packed = schema.pack(this.occupantData(entry, slot, occupant));
                new Uint8Array(this.scratch, offset, entry.stride).set(
                    new Uint8Array(packed.buffer, packed.byteOffset, packed.byteLength),
                );
            }
        }
        this.core.write(
            entry.bufferSpec,
            new Uint8Array(this.scratch, 0, bytes),
            entry.base + first * entry.stride,
        );
        for (let slot = first; slot <= last; slot++) setBit(entry.writtenBits, slot);
        ranges.push([first, count]);
    }

    private installReactiveData(resource: Resource): void {
        const previous = trackedOf(resource);
        if (previous?.owner === this.dataSink) return;
        // Vindo de outra cena: o dado cru continua o mesmo; o proxy passa a notificar esta.
        const data = previous?.raw ?? (resource.data as Record<string, unknown>);
        (resource as TrackedResource)[DATA_HOOK] = new Tracked(this.dataSink, resource, data);
        // `Entity` já tem o acessor no protótipo; os demais recebem um na instância.
        if (!(resource instanceof Entity) || Object.prototype.hasOwnProperty.call(resource, 'data'))
            Object.defineProperty(resource, 'data', REACTIVE_DATA);
    }

    private warnOwnedMutation(resource: Resource, descId: string): void {
        if (this.warnedOwned.has(resource)) return;
        this.warnedOwned.add(resource);
        const id = this.world.entityIdOfResource(resource);
        console.warn(
            `[ResourceSystem] Mutação ignorada em '${this.schemaNameOf(resource)}' (descritor '${descId}', entidade `
                + `${id ?? '?'}): a GPU é dona deste dado (owns). Leia-o com world.read.`,
        );
    }

    private warnIgnoredMutation(resource: Resource): void {
        const name = this.schemaNameOf(resource);
        if (this.warnedGpuManaged.has(name)) return;
        this.warnedGpuManaged.add(name);
        console.warn(
            `[ResourceSystem] Mutação ignorada em '${name}': após a inserção a GPU é dona deste dado `
                + "(descritor com upload 'initial'). Altere-o antes de inserir na cena.",
        );
    }

    // ── Alocação ─────────────────────────────────────────────────────────────

    /**
     * Aloca o Resource. Com `deferred`, quem referencia slots de outros (`slotRefs` com `ref:`) vai para a lista e é
     * alocado depois dos demais da mesma inserção.
     */
    private allocate(resource: Resource, deferred?: Resource[]): void {
        const descs = resource.getDescriptors();
        if (deferred !== undefined && descs.some(refersOthers)) {
            deferred.push(resource);
            return;
        }
        // Reinserção após remoção: a instância volta ao início do ciclo.
        if (resource.state === ResourceState.Destroyed) {
            this.transition(resource, ResourceState.Uninitialized);
        }
        this.transition(resource, ResourceState.Loading);
        this.installReactiveData(resource);

        const pooled = descs.filter((d) => d.storage === 'pool' && d.schema !== undefined);
        if (pooled.length > 0) this.allocatePooled(resource, pooled);
        const own = new Map<string, Allocation>();
        for (const desc of descs) {
            if (desc.storage === 'pool') continue;
            if (desc.allocation === 'onDemand') {
                // A série existe desde já; as fatias, no pedido (spec 037).
                if (desc.history !== undefined) this.pendChannel(resource, desc);
                continue;
            }
            own.set(desc.id, this.allocateDescriptor(resource, desc));
        }
        if (own.size > 0) this.allocations.set(resource, this.shareOwn(own));
        const tracked = trackedOf(resource)!;
        tracked.own = own.size > 0;
        tracked.allocated = true;
        this.transition(resource, ResourceState.Ready);
        if (this.isGpuOwned(descs)) this.transition(resource, ResourceState.GpuManaged);
        // Dado em pool é anunciado no envio (`poolWritten`); `resourceReady` é dos objetos próprios.
        if (own.size > 0) this.events.emit('resourceReady', { payload: { resource } });
    }

    /**
     * Alocações só de geometria compartilhada: devolve o mapa já usado por outro Resource com as mesmas chaves (a
     * contagem de usuários de cada chave já inclui este Resource) — nenhum objeto de alocação por entidade.
     */
    private shareOwn(own: Map<string, Allocation>): Map<string, Allocation> {
        let signature = '';
        for (const [id, allocation] of own) {
            if (allocation.sharedKey === undefined) return own;
            signature += `${id}=${allocation.sharedKey}|`;
        }
        const existing = this.sharedOwn.get(signature);
        if (existing !== undefined) return existing;
        this.sharedOwn.set(signature, own);
        this.sharedOwnMaps.add(own);
        return own;
    }

    /** Alocações próprias do Resource para mudar: um mapa compartilhado vira cópia própria antes. */
    private ownForWrite(resource: Resource): Map<string, Allocation> | undefined {
        const own = this.allocations.get(resource);
        if (own === undefined || !this.sharedOwnMaps.has(own)) return own;
        const copy = new Map([...own].map(([id, allocation]) => [id, { ...allocation }]));
        this.allocations.set(resource, copy);
        return copy;
    }

    /** Recurso cujos descritores materializados são todos 'initial'/'never'. */
    private isGpuOwned(descs: readonly GPUDescriptor[]): boolean {
        const materialized = descs.filter((d) => d.schema !== undefined && isTypedBufferRole(d));
        return materialized.length > 0 && materialized.every((d) => policyOf(d) !== 'always');
    }

    /** Stride das regiões de um uniforme por região: o do schema alinhado ao offset dinâmico do adaptador. */
    private regionStride(schema: Schema): number {
        const alignment = this.core.capabilities().limits.minUniformBufferOffsetAlignment ?? 256;
        return alignUp(schema.stride, alignment);
    }

    /**
     * Número de regiões de um uniforme por região, validado.
     * @throws Error fora de `role: 'uniform'` individual, com `count` ou `history`, ou com `count` de regiões inválido.
     */
    private checkedRegions(resource: Resource, desc: GPUDescriptor): number {
        const count = desc.regions!.count;
        if (
            desc.role !== 'uniform'
            || desc.storage === 'pool'
            || desc.count !== undefined
            || desc.history !== undefined
        )
            throw new Error(
                `ResourceSystem: '${desc.id}' de '${this.schemaNameOf(resource)}' com regions — só em 'uniform' individual, `
                    + 'sem count nem history.',
            );
        if (!Number.isInteger(count) || count < 1)
            throw new RangeError(
                `ResourceSystem: '${desc.id}' de '${this.schemaNameOf(resource)}' com ${count} regiões (inteiro ≥ 1).`,
            );
        return count;
    }

    writeNow(resource: Resource, descId: string, bytes: ArrayBufferView, offset = 0): void {
        const located = this.poolSlotOfDescriptor(resource, descId);
        if (located !== undefined) {
            // Em pool: relativo à faixa do Resource, sem passar dela.
            const { entry, slot, span } = located;
            if (offset < 0 || offset + bytes.byteLength > span * entry.stride) {
                throw new RangeError(
                    `ResourceSystem: writeNow em '${descId}' de '${this.schemaNameOf(resource)}' — [${offset}, `
                        + `${offset + bytes.byteLength}) fora da faixa de ${span * entry.stride} bytes.`,
                );
            }
            this.core.write(
                entry.bufferSpec,
                padTo4(bytes),
                entry.base + slot * entry.stride + offset,
            );
            return;
        }
        const allocation = this.allocations.get(resource)?.get(descId);
        const buffer = allocation?.buffer;
        if (buffer === undefined || buffer.subkind === 'staging') {
            throw new Error(
                `ResourceSystem: writeNow em '${descId}' de '${this.schemaNameOf(resource)}' — buffer próprio não alocado.`,
            );
        }
        this.core.write(buffer, padTo4(bytes), offset);
        // O descritor de cada vista (spec 044): o que o estágio da vista escreveu na cópia dela fica guardado e volta a
        // valer depois de qualquer envio do `data` do Resource — que é um só, e o estágio de outra vista pode tê-lo
        // deixado com o valor dela.
        if (allocation?.desc.scope === 'view' && offset === 0 && this.viewScopes.size > 0) {
            const scope = this.twinScope.get(resource);
            const base =
                scope === undefined ? resource : (Object.getPrototypeOf(resource) as Resource);
            const key = scope?.declaration.key ?? '';
            let byView = this.viewWrites.get(base);
            if (byView === undefined) this.viewWrites.set(base, (byView = new Map()));
            byView.set(
                `${key}:${descId}`,
                new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice(),
            );
        }
    }

    /** A última escrita direta (`writeNow`) em cada descritor de cada vista, por Resource: `vista:descritor` → bytes. */
    private readonly viewWrites = new WeakMap<Resource, Map<string, Uint8Array>>();

    /** Depois de um envio do `data`: a escrita direta da vista na cópia dela volta a valer. */
    private restoreViewWrite(resource: Resource, allocation: Allocation): void {
        if (allocation.desc.scope !== 'view' || allocation.buffer === undefined) return;
        const scope = this.twinScope.get(resource);
        const base = scope === undefined ? resource : (Object.getPrototypeOf(resource) as Resource);
        const bytes = this.viewWrites
            .get(base)
            ?.get(`${scope?.declaration.key ?? ''}:${allocation.desc.id}`);
        if (bytes === undefined || bytes.byteLength > allocation.buffer.byteSize) return;
        this.core.write(allocation.buffer, padTo4(bytes), 0);
    }

    writeRegions(
        resource: Resource,
        descId: string,
        records: readonly Record<string, unknown>[],
        first = 0,
    ): void {
        if (records.length === 0) return;
        const allocation = this.allocations.get(resource)?.get(descId);
        const desc = allocation?.desc;
        if (
            allocation?.buffer === undefined
            || desc?.regions === undefined
            || desc.schema === undefined
        ) {
            throw new Error(
                `ResourceSystem: writeRegions em '${descId}' de '${this.schemaNameOf(resource)}' — descritor com regions não alocado.`,
            );
        }
        if (!Number.isInteger(first) || first < 0 || first + records.length > desc.regions.count) {
            throw new RangeError(
                `ResourceSystem: writeRegions [${first}, ${first + records.length}) fora das ${desc.regions.count} regiões de '${descId}'.`,
            );
        }
        const schema = desc.schema as StructSchema;
        const stride = this.regionStride(schema);
        const bytes = new ArrayBuffer(stride * (records.length - 1) + alignUp(schema.stride, 4));
        records.forEach((record, i) => {
            schema.packInto(bytes, i * stride, record);
        });
        this.core.write(allocation.buffer, new Uint8Array(bytes), first * stride);
    }

    regionStrideOf(resource: Resource, descId: string): number | undefined {
        const desc = resource.getDescriptors().find((d) => d.id === descId);
        if (desc?.regions === undefined || desc.schema === undefined) return undefined;
        return this.regionStride(desc.schema);
    }

    /** Aloca os objetos de GPU de um descritor individual conforme o papel (research R9). */
    private allocateDescriptor(
        resource: Resource,
        desc: GPUDescriptor,
        channel?: TemporalChannel,
    ): Allocation {
        const allocation: Allocation = { desc, ...(channel !== undefined ? { channel } : {}) };
        if (
            desc.history !== undefined
            && desc.role !== 'texture'
            && desc.role !== 'storage-texture'
            && desc.role !== 'storage-rw'
            && desc.role !== 'storage-ro'
            && desc.role !== 'vertex'
        ) {
            throw new Error(
                `ResourceSystem: '${desc.id}' com history em '${desc.role}' — a série temporal é de texturas `
                    + "('texture', 'storage-texture'), de buffers de storage, de vértices ou de pools ('storage: pool').",
            );
        }
        const disc = `${desc.id}:${this.identityOf(resource)}`;
        switch (desc.role) {
            case 'uniform':
            case 'storage-ro':
            case 'storage-rw': {
                if (desc.schema === undefined) break;
                const byteSize =
                    desc.regions !== undefined
                        ? this.regionStride(desc.schema) * this.checkedRegions(resource, desc)
                        : alignUp(desc.schema.stride * (desc.count ?? 1), 16);
                const record = desc.history?.pages?.record;
                if (desc.history !== undefined && record !== undefined) {
                    // Série por páginas de buffer (T060b): um buffer só, um registro por página (depois de `offset`).
                    const offset = desc.history.pages?.offset ?? 0;
                    const paged = desc.schema.stride * (desc.count ?? 1) - offset;
                    if (offset < 0 || paged < 0 || paged % record !== 0) {
                        throw new RangeError(
                            `ResourceSystem: série por páginas '${desc.id}' — ${paged} bytes depois de ${offset} não se dividem em registros de ${record}.`,
                        );
                    }
                    const pages: readonly [number, number, number] = [paged / record, 1, 1];
                    const arena = desc.history.pages?.arena;
                    // Na arena da GPU (spec 042, D8): o conteúdo numa região dela (sem atômicos), sem buffer próprio.
                    const inArena = arena !== undefined && desc.history.pages?.atomics !== true;
                    const buffer = inArena
                        ? this.seriesInArena(arena, byteSize, desc.count ?? 1)
                        : this.core.create<StorageBufferSpec>({
                              kind: 'buffer',
                              subkind: 'storage',
                              discriminator: `${disc}:h0`,
                              byteSize,
                          });
                    allocation.channel ??= this.openChannel(disc, 1, pages);
                    this.pagedBuffers(allocation.channel, disc, pages, arena);
                    allocation.channel.replaceSlices([{ buffer }]);
                    this.writeClock(allocation.channel);
                    allocation.buffer = buffer;
                    break;
                }
                if (desc.history !== undefined) {
                    // Série de buffer (spec 037): as fatias, produzidas pela GPU (sem conteúdo da CPU).
                    const slices = Array.from({ length: desc.history.depth }, (_, k) => ({
                        buffer: this.core.create<StorageBufferSpec>({
                            kind: 'buffer',
                            subkind: 'storage',
                            discriminator: `${disc}:h${k}`,
                            byteSize,
                        }),
                    }));
                    allocation.channel ??= this.openChannel(
                        disc,
                        desc.history.depth,
                        undefined,
                        desc.history.rotate,
                    );
                    allocation.channel.replaceSlices(slices);
                    allocation.buffer = slices[0]!.buffer;
                    break;
                }
                allocation.buffer =
                    desc.role === 'uniform'
                        ? this.core.create<UniformBufferSpec>({
                              kind: 'buffer',
                              subkind: 'uniform',
                              discriminator: disc,
                              byteSize,
                          })
                        : this.core.create<StorageBufferSpec>({
                              kind: 'buffer',
                              subkind: 'storage',
                              discriminator: disc,
                              byteSize,
                          });
                if (policyOf(desc) !== 'never') this.writeBufferContent(resource, allocation);
                break;
            }
            case 'vertex':
            case 'index':
            case 'indirect': {
                if (desc.history !== undefined) {
                    // Série de vértices (spec 043): as fatias, cada uma com o envio inicial da CPU (o que o produtor
                    // não regrava — as coordenadas de textura de um corpo mole — fica igual nas duas).
                    const shape = this.geometryShape(resource, desc);
                    const slices = Array.from({ length: desc.history.depth }, (_, k) => ({
                        buffer: this.createGeometryBuffer(resource, desc, shape, `${disc}:h${k}`),
                    }));
                    allocation.channel ??= this.openChannel(
                        disc,
                        desc.history.depth,
                        undefined,
                        desc.history.rotate,
                    );
                    allocation.channel.replaceSlices(slices);
                    allocation.buffer = slices[0]!.buffer;
                    if (policyOf(desc) !== 'never') {
                        for (const slice of slices)
                            this.writeBufferContent(resource, {
                                ...allocation,
                                buffer: slice.buffer,
                            });
                    }
                    break;
                }
                const key = this.sharedGeometryKey(resource, desc);
                if (key !== undefined) {
                    this.acquireSharedGeometry(resource, allocation, key);
                    break;
                }
                allocation.buffer = this.createGeometryBuffer(resource, desc);
                if (policyOf(desc) !== 'never') this.writeBufferContent(resource, allocation);
                break;
            }
            case 'staging': {
                const stride = desc.schema?.stride ?? 4;
                allocation.buffer = this.core.create<StagingBufferSpec>({
                    kind: 'buffer',
                    subkind: 'staging',
                    discriminator: disc,
                    byteSize: alignUp(stride * (desc.count ?? 1), 4),
                });
                break;
            }
            case 'texture':
            case 'storage-texture':
                this.createTexture(allocation, disc, this.canvasFor(resource), resource);
                if (policyOf(desc) !== 'never') this.writeTextureContent(resource, allocation);
                break;
            case 'sampler':
                allocation.sampler = this.core.create<SamplerSpec>({
                    kind: 'sampler',
                    discriminator: disc,
                    ...(desc.samplerShape !== undefined ? { desc: { ...desc.samplerShape } } : {}),
                });
                break;
        }
        return allocation;
    }

    /** Forma (tamanho, contagem, formato) do buffer de vértice/índice/indireto para o conteúdo atual. */
    private geometryShape(resource: Resource, desc: GPUDescriptor): GeometryShape {
        const content = rawContent(resource, desc);
        if (desc.role === 'vertex') {
            if (!(desc.schema instanceof StructSchema)) {
                throw new Error(
                    `ResourceSystem: descritor de vértice '${desc.id}' exige StructSchema (layout de vértice).`,
                );
            }
            const stride = desc.schema.vertexLayout.stride;
            const bytes = content?.byteLength ?? stride * (desc.count ?? 0);
            return {
                byteSize: alignUp(Math.max(bytes, 4), 4),
                count: Math.floor(bytes / stride),
                stride,
            };
        }
        if (desc.role === 'index') {
            if (
                content === undefined
                && policyOf(desc) === 'never'
                && desc.indexFormat === undefined
            ) {
                throw new Error(
                    `ResourceSystem: descritor de índice '${desc.id}' de '${this.schemaNameOf(resource)}' com upload `
                        + "'never' precisa de indexFormat ('uint16' ou 'uint32').",
                );
            }
            const format: GPUIndexFormat =
                desc.indexFormat ?? (content instanceof Uint32Array ? 'uint32' : 'uint16');
            const bytesPerIndex = format === 'uint32' ? 4 : 2;
            const count =
                content !== undefined ? content.byteLength / bytesPerIndex : (desc.count ?? 0);
            return { byteSize: alignUp(Math.max(count * bytesPerIndex, 4), 4), count, format };
        }
        return {
            // Registro do schema quando declarado (ex.: `SetCount`, contagem e argumentos juntos); senão, o do desenho.
            byteSize: alignUp(
                content?.byteLength
                    ?? (desc.count ?? 1) * (desc.schema?.stride ?? INDIRECT_RECORD_BYTES),
                4,
            ),
            count: desc.count ?? 1,
        };
    }

    /**
     * Chave do buffer compartilhado de um descritor de vértice/índice com conteúdo da CPU: `${id}:${schema}:${contentKey}`;
     * `undefined` sem `contentKey`, para outros papéis ou para dado produzido na GPU (`'never'`).
     */
    private sharedGeometryKey(resource: Resource, desc: GPUDescriptor): string | undefined {
        if (desc.role !== 'vertex' && desc.role !== 'index') return undefined;
        if (policyOf(desc) === 'never') return undefined;
        const contentKey = resource.contentKey;
        if (contentKey === undefined) return undefined;
        return `${desc.id}:${desc.schema?.name ?? desc.role}:${contentKey}`;
    }

    /** Usa o buffer da chave (criado e escrito só pelo primeiro usuário). */
    private acquireSharedGeometry(resource: Resource, allocation: Allocation, key: string): void {
        let shared = this.sharedGeometry.get(key);
        if (shared === undefined) {
            const spec = this.createGeometryBuffer(
                resource,
                allocation.desc,
                undefined,
                `shared:${key}`,
            );
            shared = { key, spec, users: 0 };
            this.sharedGeometry.set(key, shared);
            allocation.buffer = spec;
            this.writeBufferContent(resource, allocation);
        }
        shared.users++;
        allocation.buffer = shared.spec;
        // A chave da entrada (uma string por conteúdo, não uma por Resource).
        allocation.sharedKey = shared.key;
    }

    /**
     * Solta um uso do buffer compartilhado da chave; o último usuário o destrói (e os mapas de alocação compartilhados
     * que o citam saem do cache).
     */
    private releaseSharedGeometry(key: string): void {
        const shared = this.sharedGeometry.get(key);
        if (shared === undefined) return;
        if (--shared.users > 0) return;
        this.sharedGeometry.delete(key);
        this.core.destroy(shared.spec);
        for (const [signature, own] of this.sharedOwn) {
            if (![...own.values()].some((a) => a.sharedKey === key)) continue;
            this.sharedOwn.delete(signature);
        }
    }

    /** Buffer de vértice, índice ou indireto com a forma do conteúdo atual de `data[desc.id]`. */
    private createGeometryBuffer(
        resource: Resource,
        desc: GPUDescriptor,
        shape: GeometryShape = this.geometryShape(resource, desc),
        discriminator?: string,
    ): AnyBufferSpec {
        const disc = discriminator ?? `${desc.id}:${this.identityOf(resource)}`;
        if (desc.role === 'vertex') {
            return this.core.create<VertexBufferSpec>({
                kind: 'buffer',
                subkind: 'vertex',
                discriminator: disc,
                byteSize: shape.byteSize,
                stride: shape.stride ?? 0,
                count: shape.count,
            });
        }
        if (desc.role === 'index') {
            return this.core.create<IndexBufferSpec>({
                kind: 'buffer',
                subkind: 'index',
                discriminator: disc,
                byteSize: shape.byteSize,
                count: shape.count,
                format: shape.format ?? 'uint16',
            });
        }
        return this.core.create<IndirectBufferSpec>({
            kind: 'buffer',
            subkind: 'indirect',
            discriminator: disc,
            byteSize: shape.byteSize,
        });
    }

    /**
     * Textura (+ view) do descritor; tamanho do `textureShape` ou do canvas (`sizeFromCanvas`). Com `history` (spec
     * 037), as `depth` fatias do canal (`:h<k>` no discriminador), com o formato da precisão resolvida; `texture`/`view`
     * da alocação ficam com a fatia física 0 e a série recomeça.
     */
    private createTexture(
        allocation: Allocation,
        disc: string,
        canvas: { readonly width: number; readonly height: number } | undefined,
        resource?: Resource,
    ): void {
        const desc = allocation.desc;
        const shape = desc.textureShape;
        if (shape === undefined) {
            throw new Error(`ResourceSystem: descritor de textura '${desc.id}' sem textureShape.`);
        }
        const size =
            shape.sizeFromCanvas === true
                ? canvas === undefined
                    ? undefined
                    : {
                          width: Math.max(1, Math.ceil(canvas.width / (shape.canvasDivisor ?? 1))),
                          height: Math.max(
                              1,
                              Math.ceil(canvas.height / (shape.canvasDivisor ?? 1)),
                          ),
                      }
                : shape.width !== undefined && shape.height !== undefined
                  ? { width: shape.width, height: shape.height }
                  : undefined;
        if (size === undefined) {
            throw new Error(
                `ResourceSystem: textura '${desc.id}' sem tamanho (width/height ou sizeFromCanvas com canvas).`,
            );
        }
        const format = this.textureFormatOf(desc, disc);
        // O alvo temporário (spec 043): a textura da vaga dele entre os de mesma forma — o núcleo reaproveita o objeto de
        // mesma especificação, contando os usuários.
        const transient =
            shape.transient === true
            && desc.history === undefined
            && (resource === undefined || !this.twinScope.has(resource));
        let slot = transient ? this.transientSlots.get(allocation) : undefined;
        if (
            transient
            && slot === undefined
            && resource !== undefined
            && this.transientOrder.length > 0
        )
            slot = this.bornSlot(resource, allocation, format);
        // Nasceu sem vaga (antes da ordem, ou sem uso declarado): a divisão é refeita no início do quadro seguinte.
        if (transient && slot === undefined) this.transientsDirty = true;
        const vaga =
            slot === undefined ? undefined : `${slot}:${this.transientKey(allocation, format)}`;
        if (vaga !== undefined && this.sharedVagas.has(vaga)) disc = `transient:${vaga}`;
        if (transient) this.transientDiscs.set(allocation, disc);
        const make = (
            d: string,
        ): ChannelSlice & { texture: TextureSpec; view: TextureViewSpec } => {
            const texture = this.core.create<TextureSpec>({
                kind: 'texture',
                discriminator: `${d}:${size.width}x${size.height}`,
                width: size.width,
                height: size.height,
                format,
                usage:
                    // O alvo temporário (spec 043) tem os usos de todos os papéis: a mesma textura serve a quem desenha nela
                    // e a quem grava por storage.
                    (transient
                        ? textureUsage('texture', format, shape.sampleCount ?? 1)
                          | textureUsage('storage-texture', format, shape.sampleCount ?? 1)
                        : textureUsage(desc.role, format, shape.sampleCount ?? 1))
                    | (shape.storage === 'read-write'
                    && (shape.sampleCount ?? 1) === 1
                    && readWriteStorageFormat(this.core.capabilities().features, format)
                        ? GPUTextureUsage.STORAGE_BINDING
                        : 0),
                ...(shape.dimension !== undefined ? { dimension: shape.dimension } : {}),
                ...(shape.depthOrArrayLayers !== undefined
                    ? { depthOrArrayLayers: shape.depthOrArrayLayers }
                    : {}),
                ...(shape.mipLevelCount === 'full'
                    ? { mipLevelCount: fullMipCount(size.width, size.height) }
                    : shape.mipLevelCount !== undefined
                      ? { mipLevelCount: shape.mipLevelCount }
                      : {}),
                ...(shape.sampleCount !== undefined ? { sampleCount: shape.sampleCount } : {}),
            });
            const view = this.core.create<TextureViewSpec>({
                kind: 'textureview',
                discriminator: `${d}:view:${size.width}x${size.height}`,
                source: texture,
                format,
                ...(shape.viewDimension !== undefined ? { dimension: shape.viewDimension } : {}),
            });
            this.retiredViews.delete(view);
            return { texture, view };
        };
        const history = desc.history;
        if (history === undefined) {
            const { texture, view } = make(disc);
            allocation.texture = texture;
            allocation.view = view;
            return;
        }
        const slices = Array.from({ length: history.depth }, (_, k) => make(`${disc}:h${k}`));
        const tiles = ResourceSystem.tilesOf(
            desc,
            size.width,
            size.height,
            shape.dimension === '3d' ? (shape.depthOrArrayLayers ?? 1) : 1,
        );
        allocation.channel ??= this.openChannel(disc, history.depth, tiles);
        allocation.channel.format = format;
        if (tiles !== undefined) this.pagedBuffers(allocation.channel, disc, tiles);
        allocation.channel.replaceSlices(slices);
        this.writeClock(allocation.channel);
        allocation.texture = slices[0]!.texture;
        allocation.view = slices[0]!.view;
    }

    /**
     * Formato da textura do descritor: o do canvas (`'canvas'`), o declarado, ou — com `history.precision: 'full'` — o
     * de 32 bits do mesmo float de 16 (spec 037), que recua para 16 bits com um aviso quando a série é lida filtrada e o
     * device não tem `float32-filterable`.
     */
    private textureFormatOf(desc: GPUDescriptor, name: string): GPUTextureFormat {
        const declared = desc.textureShape!.format;
        const base = declared === 'canvas' ? this.core.canvasFormat : declared;
        const history = desc.history;
        if (history?.precision !== 'full') return base;
        const full = fullPrecisionOf(base);
        if (full === undefined) {
            throw new Error(
                `ResourceSystem: '${desc.id}' com history.precision 'full' declarado em ${base} — a precisão troca um `
                    + 'float de 16 bits (r16float, rg16float, rgba16float) pelo de 32.',
            );
        }
        if (
            history.filtered === true
            && !this.core.capabilities().features.includes('float32-filterable')
        ) {
            if (!this.warnedPrecision.has(name)) {
                this.warnedPrecision.add(name);
                console.warn(
                    `[ResourceSystem] '${name}': history.precision 'full' lido filtrado exige a feature `
                        + `'float32-filterable', que o device não tem — a série fica em ${base}.`,
                );
            }
            return base;
        }
        return full;
    }

    /** Recria as texturas `sizeFromCanvas` com o tamanho novo, destruindo as anteriores. */
    private resizeCanvasTextures(width: number, height: number): void {
        for (const [resource, own] of this.allocations) {
            // As cópias das vistas seguem o alvo da vista (`resizeView`), não o canvas.
            if (this.twinScope.has(resource)) continue;
            for (const allocation of own.values()) {
                if (allocation.desc.textureShape?.sizeFromCanvas !== true) continue;
                this.releaseTexture(allocation);
                this.createTexture(
                    allocation,
                    `${allocation.desc.id}:${this.identityOf(resource)}`,
                    { width, height },
                );
            }
        }
    }

    // ── Vistas (spec 044, US6) ───────────────────────────────────────────────

    /** As vistas da cena além da principal, pela chave. */
    private readonly viewScopes = new Map<string, ViewScope>();
    /** A vista de cada cópia (a cópia de um Resource numa vista é um objeto que herda dele, com as alocações dela). */
    private readonly twinScope = new WeakMap<Resource, ViewScope>();
    /** O nome de cada cópia nos discriminadores (`schema#entidade@vista`). */
    private readonly twinIdentity = new WeakMap<Resource, string>();
    /** Os dados que são de cada vista (os descritores `scope: 'view'` vistos até aqui). */
    private readonly viewScopedData = new Set<FrameDatum>();

    views(): readonly string[] {
        return [...this.viewScopes.keys()];
    }

    isViewScoped(datum: FrameDatum): boolean {
        // O dado que já nomeia uma vista (o que outra vista apresenta, lido pelo nó `image.view`) fica como está.
        if (datum.includes('@')) return false;
        // O canvas de uma vista é o alvo dela; o trabalho de um estágio (`slot.work`) é de cada instância.
        if (datum.startsWith('desc:canvas.') || datum.startsWith('work:')) return true;
        if (this.viewScopedData.has(datum) || declaredViewScope(datum)) return true;
        const dot = datum.indexOf('.');
        return (
            dot > 0 && datum.startsWith('desc:') && this.viewWorkSchemas.has(datum.slice(5, dot))
        );
    }

    /** O Resource de trabalho de um estágio de uma vista: os dados dele levam o nome da vista no grafo. */
    noteViewWork(work: Resource): void {
        // O nome da classe (o da família e o próprio schema dela): os dois aparecem nos dados do trabalho.
        this.viewWorkSchemas.add(resourceDatum(work.constructor, '').slice(5, -1));
        const own = (work.constructor as { readonly schema?: Schema }).schema?.name;
        if (own !== undefined) this.viewWorkSchemas.add(own);
    }

    /** Os schemas cujos dados são todos de cada vista: os Resources de trabalho dos estágios por vista e os alvos. */
    private readonly viewWorkSchemas = new Set<string>();

    viewSize(view: string): { readonly width: number; readonly height: number } | undefined {
        return this.viewScopes.get(view)?.declaration.size();
    }

    /** A declaração da vista `view` (o tamanho do alvo), ou `undefined` se ela não está na cena. */
    viewOf(view: string): ViewDeclaration | undefined {
        return this.viewScopes.get(view)?.declaration;
    }

    /**
     * O diretório no escopo da vista `view`: tudo como o da cena, menos os descritores `scope: 'view'`, que são os da
     * cópia da vista. Sem a vista na cena, o da cena.
     */
    directoryOf(view: string): FlowResourceHost {
        return this.viewScopes.get(view)?.directory ?? this;
    }

    /** O mundo como a vista `view` o consulta; sem a vista na cena, o da cena. */
    worldOf(view: string): World {
        return this.viewScopes.get(view)?.world ?? this.world;
    }

    /**
     * O mundo de uma vista, para consulta: a busca por schema devolve só a entidade do Resource que a vista declara como
     * seu (`ViewDeclaration.singletons`), e as demais como o mundo da cena. Não é para inserir nem remover.
     */
    private scopedWorld(declaration: ViewDeclaration): World {
        const base = this.world;
        const own = (name: string): readonly EntityId[] | undefined => {
            const resource = declaration.singletons?.get(name);
            if (resource === undefined) return undefined;
            const id = base.entityIdOfResource(resource);
            return id === undefined ? undefined : [id];
        };
        const world = Object.create(base) as World;
        world.queryBySchemaName = (name) => own(name) ?? base.queryBySchemaName(name);
        world.queryBySchema = (schema) => world.queryBySchemaName(schema.name);
        return world;
    }

    /** O tamanho que vale onde o descritor pede o do canvas: o do alvo da vista, numa cópia. */
    private canvasFor(
        resource: Resource | undefined,
    ): { readonly width: number; readonly height: number } | undefined {
        const scope = resource === undefined ? undefined : this.twinScope.get(resource);
        return scope === undefined ? this.core.canvasSize() : scope.declaration.size();
    }

    /** Uma vista entrou na cena: as cópias dos descritores por vista de todos os Resources alocados. */
    private addView(declaration: ViewDeclaration): void {
        if (declaration.main || this.viewScopes.has(declaration.key)) return;
        const scope: ViewScope = {
            declaration,
            twins: new Map(),
            directory: this,
            world: this.world,
        };
        scope.directory = this.scopedDirectory(scope);
        scope.world = this.scopedWorld(declaration);
        this.viewScopes.set(declaration.key, scope);
        // O que a vista apresenta, para quem o lê na cena (o nó `image.view`): o fornecedor `view:<chave>` — a textura
        // de cor do alvo dela; o dado é o "canvas" da vista, que o estágio de apresentação dela escreve (quem lê vem
        // depois, pela ordem do quadro). Sem a vista na cena, nenhuma fonte (quem liga espera).
        const key = declaration.key;
        this.consumers.registerDefault({
            name: `view:${key}`,
            typeName: 'texture_2d<f32>',
            datum: `desc:canvas.color@${key}`,
            resolve: () => {
                const target = this.viewScopes.get(key)?.declaration.target;
                const view =
                    target === undefined
                        ? undefined
                        : this.textureViewOf(target.resource, target.descId);
                return view === undefined ? undefined : { kind: 'textureView', view };
            },
        });
        for (const record of this.world.allRecords())
            for (const resource of this.world.resourcesOf(record.id))
                if (trackedOf(resource)?.allocated === true) this.allocateTwin(scope, resource);
        this.events.emit('viewAdded', { view: declaration.key });
    }

    /** Uma vista saiu da cena: as instâncias dela são descartadas (`viewRemoved`) e as cópias, liberadas. */
    private removeView(key: string): void {
        const scope = this.viewScopes.get(key);
        if (scope === undefined) return;
        this.events.emit('viewRemoved', { view: key });
        for (const resource of [...scope.twins.keys()]) this.releaseTwin(scope, resource);
        this.viewScopes.delete(key);
    }

    /**
     * O alvo da vista `view` mudou de tamanho: as texturas das cópias que seguem o tamanho do alvo são recriadas, e os
     * estágios da vista avisados (`viewResized`).
     */
    resizeView(view: string): void {
        const scope = this.viewScopes.get(view);
        if (scope === undefined) return;
        const size = scope.declaration.size();
        for (const { twin } of scope.twins.values()) {
            for (const allocation of this.allocations.get(twin)?.values() ?? []) {
                if (allocation.desc.textureShape?.sizeFromCanvas !== true) continue;
                this.releaseTexture(allocation);
                this.createTexture(
                    allocation,
                    `${allocation.desc.id}:${this.identityOf(twin)}`,
                    size,
                );
            }
        }
        this.events.emit('viewResized', { view });
    }

    /** A cópia de `resource` na vista: os descritores individuais `scope: 'view'`, alocados pelo caminho de sempre. */
    private allocateTwin(scope: ViewScope, resource: Resource): void {
        if (scope.twins.has(resource) || this.twinScope.has(resource)) return;
        const descs = resource
            .getDescriptors()
            .filter((d) => d.scope === 'view' && d.storage !== 'pool');
        if (descs.length === 0) return;
        for (const desc of descs)
            this.viewScopedData.add(resourceDatum(resource.constructor, desc.id));
        // O Resource só com descritores de cada vista (os alvos do quadro): a classe inteira é da vista — também o
        // descritor que um estágio declara e ela não tem agora (as amostras sem MSAA).
        if (resource.getDescriptors().every((d) => d.scope === 'view'))
            this.viewWorkSchemas.add(resourceDatum(resource.constructor, '').slice(5, -1));
        const twin = Object.create(resource) as Resource;
        this.twinScope.set(twin, scope);
        this.twinIdentity.set(twin, `${this.identityOf(resource)}@${scope.declaration.key}`);
        scope.twins.set(resource, { twin, ids: new Set(descs.map((d) => d.id)) });
        const own = new Map<string, Allocation>();
        for (const desc of descs) {
            if (desc.allocation === 'onDemand') {
                if (desc.history !== undefined) this.pendChannel(twin, desc);
                continue;
            }
            own.set(desc.id, this.allocateDescriptor(twin, desc));
        }
        this.allocations.set(twin, own);
    }

    private releaseTwin(scope: ViewScope, resource: Resource): void {
        const entry = scope.twins.get(resource);
        if (entry === undefined) return;
        scope.twins.delete(resource);
        const twin = entry.twin;
        this.closePending(twin);
        for (const allocation of this.allocations.get(twin)?.values() ?? []) {
            this.releaseBuffer(allocation);
            this.releaseTexture(allocation);
            this.closeChannel(allocation);
            if (allocation.sampler !== undefined) this.core.destroy(allocation.sampler);
        }
        this.allocations.delete(twin);
    }

    /** O `data` do Resource foi enviado: as cópias das vistas recebem o mesmo (os descritores com envio da CPU). */
    private uploadTwins(resource: Resource): void {
        for (const scope of this.viewScopes.values()) {
            const twin = scope.twins.get(resource)?.twin;
            if (twin === undefined) continue;
            for (const allocation of this.allocations.get(twin)?.values() ?? []) {
                if (policyOf(allocation.desc) !== 'always') continue;
                if (allocation.texture !== undefined) this.writeTextureContent(twin, allocation);
                else this.writeBufferContent(twin, allocation);
            }
        }
    }

    /** O diretório de uma vista: as chamadas por (Resource, descritor) caem na cópia quando o descritor é da vista. */
    private scopedDirectory(scope: ViewScope): FlowResourceHost {
        const at = (resource: Resource, descId: string | undefined): Resource => {
            const entry = scope.twins.get(resource);
            return entry !== undefined && descId !== undefined && entry.ids.has(descId)
                ? entry.twin
                : resource;
        };
        const directory = Object.create(this) as ResourceSystem;
        const scoped: Partial<FlowResourceHost> = {
            bufferOf: (r, id) => this.bufferOf(at(r, id), id),
            ensureAllocated: (r, id) => this.ensureAllocated(at(r, id), id),
            textureOf: (r, id) => this.textureOf(at(r, id), id),
            textureViewOf: (r, id) => this.textureViewOf(at(r, id), id),
            samplerOf: (r, id) => this.samplerOf(at(r, id), id),
            channelOf: (r, id) => this.channelOf(at(r, id), id),
            markWritten: (r, id) => {
                this.markWritten(at(r, id), id);
            },
            invalidateChannel: (r, id) => {
                this.invalidateChannel(at(r, id), id);
            },
            writeNow: (r, id, bytes, offset) => {
                this.writeNow(at(r, id), id, bytes, offset);
            },
            writeRegions: (r, id, records, first) => {
                this.writeRegions(at(r, id), id, records, first);
            },
            regionStrideOf: (r, id) => this.regionStrideOf(at(r, id), id),
            read: (r, id) => this.read(at(r, id), id),
            hasGpuWriter: (r, id) => this.hasGpuWriter(at(r, id), id),
            isProduced: (r, id) => this.isProduced(at(r, id), id),
            markProduced: (owner, r, id, produced) => {
                this.markProduced(owner, at(r, id), id, produced);
            },
            acquireOwnership: (owner, r, id) => {
                this.acquireOwnership(owner, at(r, id), id);
            },
            releaseOwnership: (owner, r, id) => {
                this.releaseOwnership(owner, at(r, id), id);
            },
        };
        return Object.assign(directory, scoped);
    }

    /**
     * Conteúdo da CPU de uma textura (spec 039): `data[desc.id]` em bytes (linhas justas, `width × texel`), escrito na
     * alocação e, com `upload: 'always'`, a cada mutação — como os buffers. Sem conteúdo em `data`, nada.
     */
    private writeTextureContent(resource: Resource, allocation: Allocation): void {
        const texture = allocation.texture;
        if (texture === undefined) return;
        const content = rawContent(resource, allocation.desc);
        if (content === undefined) return;
        const texel = bytesPerTexel(texture.format);
        this.core.writeTexture(
            texture,
            content,
            { bytesPerRow: texture.width * texel, rowsPerImage: texture.height },
            { width: texture.width, height: texture.height },
        );
    }

    /** Escreve o conteúdo de um descritor de buffer (ver documentação da classe). */
    private writeBufferContent(resource: Resource, allocation: Allocation): void {
        const buffer = allocation.buffer;
        if (buffer === undefined) return;
        const desc = allocation.desc;
        if (desc.regions !== undefined && desc.schema !== undefined) {
            const content = regionsContent(
                resource,
                desc,
                desc.schema,
                this.regionStride(desc.schema),
            );
            if (content !== undefined) this.core.write(buffer, content);
            return;
        }
        const content = bufferContent(resource, allocation.desc);
        if (content === undefined) return;
        this.core.write(buffer, padTo4(content));
        this.restoreViewWrite(resource, allocation);
    }

    /**
     * Aloca a faixa do recurso nos seus pools: um slot (ou `count` slots contíguos, spec 008) comum aos pools de mesma
     * contagem; contagens diferentes ganham faixas próprias.
     */
    private allocatePooled(resource: Resource, descs: readonly GPUDescriptor[]): void {
        const byCount = new Map<
            number,
            { desc: GPUDescriptor; schema: Schema; entry: PoolEntry }[]
        >();
        const all: { desc: GPUDescriptor; entry: PoolEntry }[] = [];
        for (const desc of descs) {
            const schema = desc.schema;
            if (schema === undefined) continue;
            const span = desc.count ?? 1;
            if (!Number.isInteger(span) || span < 1) {
                throw new RangeError(
                    `ResourceSystem: descritor '${desc.id}' de '${this.schemaNameOf(resource)}' com count ${span} `
                        + '(em pool, count é um inteiro ≥ 1).',
                );
            }
            const poolKey = this.computePoolKey(schema, resource);
            const entry = this.pools.get(poolKey) ?? this.createPool(poolKey, desc, schema);
            let group = byCount.get(span);
            if (group === undefined) byCount.set(span, (group = []));
            group.push({ desc, schema, entry });
            all.push({ desc, entry });
        }
        const tracked = trackedOf(resource)!;
        tracked.pools = this.poolRefsOf(all);
        tracked.ranges = undefined;
        const entityId = this.world.entityIdOfResource(resource);
        let primary = true;
        for (const [span, group] of byCount) {
            const first = this.chooseRange(
                group.map((g) => g.entry),
                span,
            );
            if (primary) {
                tracked.slot = first;
                tracked.span = span;
                primary = false;
            } else {
                tracked.ranges ??= new Map();
            }
            // Faixa adicional (`secondary`): ocupa o pool sem tomar o slot da entidade nele.
            const register = !group.every((g) => g.desc.secondary === true);
            for (const { entry } of group) {
                if (tracked.ranges !== undefined) tracked.ranges.set(entry, { first, span });
                this.occupyRange(entry, first, span, resource, entityId, register);
            }
        }
        // Com contagens diferentes, o primário também entra no mapa (cada pool consulta a sua faixa).
        if (tracked.ranges !== undefined) {
            for (const { entry } of byCount.values().next().value ?? []) {
                tracked.ranges.set(entry, { first: tracked.slot, span: tracked.span });
            }
        }
        // Empacotado depois de todas as faixas ocupadas: referências `self:` a outro descritor já resolvem.
        for (const group of byCount.values()) {
            for (const { desc, schema, entry } of group) {
                const first = firstIn(tracked, entry);
                const span = spanIn(tracked, entry);
                const policy = policyOf(desc);
                if (policy === 'initial')
                    this.packInitial(entry, schema, resource, desc, first, span);
                // Referências validadas na inserção (o erro nomeia o alvo antes do primeiro envio).
                else if (desc.slotRefs !== undefined && desc.count === undefined)
                    this.resolveSlotRefs(resource, desc, resource.data as Record<string, unknown>);
                // O dado inicial vai no próximo envio, junto com os vizinhos (faixas contíguas).
                if (policy !== 'never')
                    for (let k = 0; k < span; k++) this.markSlot(entry, first + k);
            }
        }
    }

    /** Ocupa `[first, first + span)` de `entry` com o ocupante, crescendo o pool se preciso. */
    private occupyRange(
        entry: PoolEntry,
        first: number,
        span: number,
        occupant: Occupant,
        entityId: EntityId | undefined,
        register = true,
    ): void {
        const end = first + span;
        while (end > entry.capacity) this.growPool(entry);
        // O pool produzido pela GPU (`upload: 'never'`) não recebe o dado do ocupante: o slot reaproveitado guardaria o
        // estado do anterior (o sono, a série de energia; spec 045, T050). Zerado em todas as fatias, na inserção.
        if (entry.upload === 'never' && entry.demanded && first < entry.count)
            this.zeroProduced(entry, first, Math.min(end, entry.count));
        // Slots pulados (ocupados em outro pool do grupo) ficam livres neste pool.
        if (first > entry.count) entry.free.release(entry.count, first - entry.count);
        entry.free.take(first, span);
        entry.count = Math.max(entry.count, end);
        for (let slot = first; slot < end; slot++) {
            occupy(entry, slot, occupant);
            setBit(entry.liveBits, slot);
            if (entityId !== undefined) entry.entityBySlot[slot] = entityId;
        }
        this.markLive(entry, first, end);
        if (entityId !== undefined && register) entry.slotByEntity.set(entityId, first);
        // Entidade nova no pool de uma série: o slot pode ter sido de outra (spec 037).
        entry.channel?.invalidate();
    }

    /** Zera os slots `[first, end)` do pool produzido pela GPU, em cada fatia da série (ou no buffer, sem série). */
    private zeroProduced(entry: PoolEntry, first: number, end: number): void {
        const zeros = new Uint8Array((end - first) * entry.stride);
        const offset = entry.base + first * entry.stride;
        const slices = entry.channel?.allSlices();
        if (slices === undefined) {
            this.core.write(entry.bufferSpec, zeros, offset);
            return;
        }
        for (const slice of slices)
            if (slice.buffer !== undefined) this.core.write(slice.buffer, zeros, offset);
    }

    /** Empacota o dado de `upload: 'initial'` da faixa (o do momento da inserção), por slot. */
    private packInitial(
        entry: PoolEntry,
        schema: Schema,
        resource: Resource,
        desc: GPUDescriptor,
        first: number,
        span: number,
    ): void {
        const data = resource.data as Record<string, unknown>;
        if (span === 1 && desc.count === undefined) {
            entry.initial.set(
                first,
                bytesOf(schema.pack(this.resolveSlotRefs(resource, desc, data))),
            );
            return;
        }
        const bytes = this.packRangeOf(schema, resource, desc, 0, span);
        this.patchSlotRefs(bytes, 0, schema as StructSchema, resource, desc, 0, span);
        for (let k = 0; k < span; k++) {
            entry.initial.set(first + k, bytes.subarray(k * entry.stride, (k + 1) * entry.stride));
        }
    }

    /** Bytes dos registros `start..start+n` do dado por campo `data[desc.id]` de um descritor com `count`. */
    private packRangeOf(
        schema: Schema,
        resource: Resource,
        desc: GPUDescriptor,
        start: number,
        n: number,
    ): Uint8Array {
        const soa = (resource.data as Record<string, unknown>)[desc.id];
        if (!(schema instanceof StructSchema) || typeof soa !== 'object' || soa === null) {
            throw new TypeError(
                `ResourceSystem: descritor '${desc.id}' de '${this.schemaNameOf(resource)}' com count `
                    + `${desc.count ?? 1} precisa de StructSchema e de data.${desc.id} por campo (um array por campo).`,
            );
        }
        return schema.packRange(soa as Record<string, unknown>, start, n);
    }

    /** Lista de pools `'always'` dos descritores, compartilhada pelos Resources com a mesma combinação. */
    private poolRefsOf(
        entries: readonly { desc: GPUDescriptor; entry: PoolEntry }[],
    ): readonly PoolRef[] {
        const always = entries.filter(({ desc }) => policyOf(desc) === 'always');
        if (always.length === 0) return NO_POOLS;
        const key = always
            .map(
                ({ desc, entry }) =>
                    `${entry.poolKey}/${desc.id}${desc.count === undefined ? '' : '#'}`
                    + (desc.slotRefs === undefined
                        ? ''
                        : `@${Object.entries(desc.slotRefs).join(',')}`),
            )
            .join('|');
        let refs = this.poolRefLists.get(key);
        if (refs === undefined) {
            refs = always.map(({ desc, entry }) => ({
                entry,
                descId: desc.id,
                desc,
                counted: desc.count !== undefined,
            }));
            this.poolRefLists.set(key, refs);
        }
        return refs;
    }

    /** Menor início de `span` slots livres em todos os pools do grupo (intervalos livres do primeiro, depois o fim). */
    private chooseRange(entries: readonly PoolEntry[], span: number): number {
        const [first, ...rest] = entries;
        const freeEverywhere = (start: number): boolean =>
            rest.every((e) => {
                for (let k = 0; k < span; k++)
                    if (e.occupants[start + k] !== undefined) return false;
                return true;
            });
        for (const candidate of first?.free.candidates(span) ?? []) {
            if (freeEverywhere(candidate)) return candidate;
        }
        let start = Math.max(...entries.map((e) => e.count));
        while (
            !entries.every((e) => {
                for (let k = 0; k < span; k++)
                    if (e.occupants[start + k] !== undefined) return false;
                return true;
            })
        )
            start++;
        return start;
    }

    private createPool(poolKey: string, desc: GPUDescriptor, schema: Schema): PoolEntry {
        if (desc.role === 'uniform') {
            throw new Error(
                `ResourceSystem: descritor '${desc.id}' (${schema.name}) é 'uniform' em pool — pools são de storage, `
                    + "lidos como array<T>: use role 'storage-ro'.",
            );
        }
        // O stride do `array<T>` do WGSL, que é o do struct gerado do schema.
        const stride = schema.stride;
        const capacity = INITIAL_POOL_CAPACITY;
        const demanded = desc.allocation !== 'onDemand';
        if (desc.history !== undefined && policyOf(desc) !== 'never') {
            throw new Error(
                `ResourceSystem: pool '${poolKey}' com history e envio da CPU — a série de um pool é produzida pela GPU `
                    + "(upload: 'never').",
            );
        }
        if (!demanded && policyOf(desc) !== 'never') {
            throw new Error(
                `ResourceSystem: pool '${poolKey}' sob demanda com envio da CPU — só pools 'upload: never' (produzidos `
                    + 'pela GPU) são alocados sob demanda.',
            );
        }
        const entry: PoolEntry = {
            poolKey,
            stride,
            schema,
            upload: policyOf(desc),
            // Série de pool: um elemento até as fatias (logo abaixo, ou no pedido).
            bufferSpec: this.createPoolBuffer(
                poolKey,
                stride * (demanded && desc.history === undefined ? capacity : 1),
                0,
            ),
            capacity,
            count: 0,
            slotByEntity: new Map(),
            entityBySlot: new Int32Array(capacity).fill(-1),
            occupants: [],
            initial: new Map(),
            listField: undefined,
            records: undefined,
            free: new FreeRanges(),
            liveBits: new Uint32Array(Math.ceil(capacity / 32)),
            liveSpec: undefined,
            inArena: false,
            base: 0,
            liveInArena: false,
            liveBase: 0,
            liveLo: 1,
            liveHi: 0,
            generation: 0,
            demanded,
            dirtyBits: new Uint32Array(Math.ceil(capacity / 32)),
            changedFields: undefined,
            queued: false,
            writtenBits: new Uint32Array(Math.ceil(capacity / 32)),
            ownedBits: new Uint32Array(Math.ceil(capacity / 32)),
            owners: new Map(),
            channel:
                desc.history !== undefined
                    ? this.openChannel(poolKey, desc.history.depth)
                    : undefined,
        };
        // As arenas de pools (T060i): um acessor pela arena declarou este pool — os registros moram numa região dela
        // (o pool sob demanda, só no pedido). O pool ainda nasce: nenhum anúncio de realocação dele (só dos outros).
        const kind = poolArenaKindOf(`pool:${poolKey}`);
        if (demanded && entry.channel !== undefined && kind === undefined)
            this.allocatePoolStorage(entry);
        if (kind !== undefined && demanded) {
            this.core.destroy(entry.bufferSpec);
            // No mapa antes: uma arena que se move leva junto o pool que nasce.
            this.pools.set(poolKey, entry);
            this.placeInArena(entry, kind, undefined, false);
            // Os vivos lidos pela arena: a região deles nasce com o pool (o leitor não os pede por resolver).
            if (poolArenaSlotOf(`live:${poolKey}`) !== undefined)
                entry.liveSpec = this.createLiveBuffer(entry);
        } else if (kind !== undefined) {
            // Sob demanda: a regra da arena já vale (a região só nasce no pedido).
            this.checkArena(entry, kind);
        }
        this.pools.set(poolKey, entry);
        this.consumers.registerDefault(new PoolResolver(poolKey, schema));
        this.consumers.registerDefault(new PoolLiveResolver(poolKey));
        this.createdPools.push(entry);
        return entry;
    }

    /**
     * O buffer do pool com a capacidade inteira — ou, num pool com canal temporal (spec 037), as `depth` fatias (o
     * `bufferSpec` fica com a física 0 e a série recomeça). O anterior é destruído.
     */
    private allocatePoolStorage(entry: PoolEntry): void {
        const byteSize = entry.stride * entry.capacity;
        const channel = entry.channel;
        if (channel === undefined) {
            const old = entry.bufferSpec;
            entry.bufferSpec = this.createPoolBuffer(entry.poolKey, byteSize, entry.generation);
            if (old !== entry.bufferSpec) this.core.destroy(old);
            return;
        }
        const previous = channel.allSlices();
        const placeholder = entry.bufferSpec;
        const slices = Array.from({ length: channel.depth }, (_, k) => ({
            buffer: this.createPoolBuffer(entry.poolKey, byteSize, entry.generation, `:h${k}`),
        }));
        channel.replaceSlices(slices);
        entry.bufferSpec = slices[0]!.buffer;
        for (const slice of previous)
            if (slice.buffer !== undefined) this.core.destroy(slice.buffer);
        if (!previous.some((slice) => slice.buffer === placeholder)) this.core.destroy(placeholder);
    }

    private createPoolBuffer(
        poolKey: string,
        byteSize: number,
        generation: number,
        slice = '',
    ): PoolBufferSpec {
        const discriminator =
            (generation === 0 ? `pool:${poolKey}` : `pool:${poolKey}:gen${generation}`) + slice;
        return this.core.create<StorageBufferSpec>({
            kind: 'buffer',
            subkind: 'storage',
            discriminator,
            byteSize,
        });
    }

    private growPool(entry: PoolEntry): void {
        if (entry.inArena) {
            // Na arena (T060i): a região cresce e a arena inteira é realocada (o conteúdo de todas copiado na GPU).
            entry.capacity *= 2;
            const kind = poolArenaKindOf(`pool:${entry.poolKey}`) ?? 'cpu';
            for (const region of this.arenaRegions(entry))
                this.arenas[kind].ensure(region, entry.stride * entry.capacity, entry.capacity);
            this.growBookkeeping(entry);
            this.arenaMoved(kind);
            return;
        }
        if (!entry.demanded) {
            // Sob demanda e ainda não pedido: só a contagem cresce (o buffer é alocado no pedido, já do tamanho certo).
            entry.capacity *= 2;
            this.growBookkeeping(entry);
            return;
        }
        const oldByteSize = entry.bufferSpec.byteSize;
        const oldSpec = entry.bufferSpec;
        entry.capacity *= 2;
        if (entry.channel !== undefined) {
            // Série de pool ('never'): as fatias são recriadas com a capacidade nova e a série recomeça.
            ++entry.generation;
            this.allocatePoolStorage(entry);
            this.growBookkeeping(entry);
            this.events.emit('poolReallocated', {
                poolKey: entry.poolKey,
                oldByteSize,
                newByteSize: entry.bufferSpec.byteSize,
            });
            return;
        }
        entry.bufferSpec = this.createPoolBuffer(
            entry.poolKey,
            entry.stride * entry.capacity,
            ++entry.generation,
        );
        // O conteúdo vai para o buffer novo por cópia na GPU — o que a GPU produziu (simulação, posse da GPU) e o que a
        // CPU já enviou; slots ainda marcados são escritos no buffer novo no próximo envio. Pools 'never' só
        // realocam: o produtor recalcula ao receber `poolReallocated`. A cópia grava um comando próprio: crescer
        // durante a gravação de um quadro não é suportado (alocações ocorrem fora da gravação).
        if (entry.upload !== 'never') {
            const target = entry.bufferSpec;
            this.core.record(`pool_grow:${entry.poolKey}`, (frame) => {
                frame.copy(oldSpec, target, oldByteSize);
            });
            this.core.submit();
        }
        this.growBookkeeping(entry);
        this.core.destroy(oldSpec);
        this.events.emit('poolReallocated', {
            poolKey: entry.poolKey,
            oldByteSize,
            newByteSize: entry.bufferSpec.byteSize,
        });
    }

    /**
     * A arena `kind` foi realocada (T060i): os pools e os vivos que moram nela apontam o buffer novo e as posições
     * novas, e cada pool anuncia a realocação (quem o liga religa). `skip`: o pool que ainda está nascendo.
     */
    private arenaMoved(kind: PoolArenaKind, skip?: PoolEntry): void {
        const arena = this.arenas[kind];
        for (const entry of this.pools.values()) {
            const own =
                entry.inArena && (poolArenaKindOf(`pool:${entry.poolKey}`) ?? 'cpu') === kind;
            const live = entry.liveInArena && kind === 'cpu';
            if (!own && !live) continue;
            const oldByteSize = entry.bufferSpec.byteSize;
            if (own) {
                entry.bufferSpec = arena.buffer;
                entry.base = arena.offsetOf(arena.pointsTo(`pool:${entry.poolKey}`));
                this.arenaSeriesSlices(entry);
            }
            if (live) {
                entry.liveSpec = arena.buffer;
                entry.liveBase = arena.offsetOf(`live:${entry.poolKey}`);
            }
            ++entry.generation;
            if (entry === skip) continue;
            this.events.emit('poolReallocated', {
                poolKey: entry.poolKey,
                oldByteSize,
                newByteSize: entry.bufferSpec.byteSize,
            });
        }
    }

    /** Os espelhos da CPU (bitsets, slot → entidade, registros) acompanham a capacidade nova. */
    private growBookkeeping(entry: PoolEntry): void {
        entry.dirtyBits = grownBits(entry.dirtyBits, entry.capacity);
        entry.writtenBits = grownBits(entry.writtenBits, entry.capacity);
        entry.ownedBits = grownBits(entry.ownedBits, entry.capacity);
        entry.liveBits = grownBits(entry.liveBits, entry.capacity);
        if (entry.liveSpec !== undefined) {
            if (!entry.liveInArena) this.core.destroy(entry.liveSpec);
            entry.liveSpec = this.createLiveBuffer(entry);
        }
        const entities = new Int32Array(entry.capacity).fill(-1);
        entities.set(entry.entityBySlot);
        entry.entityBySlot = entities;
        if (entry.records !== undefined) {
            const data = new Uint32Array(entry.capacity * entry.records.fields.length);
            data.set(entry.records.data);
            entry.records.data = data;
        }
    }

    // ── Registros de entidade ────────────────────────────────────────────────

    /** Dá um registro à entidade se ela tem os tipos do conjunto e todos os slots referidos existem. */
    private addRecord(set: RecordSet, id: EntityId): void {
        const entry = set.entry;
        if (entry.slotByEntity.has(id)) return;
        const values = this.recordValues(set, id);
        if (values === undefined) return;
        // A faixa de instâncias (spec 049): C registros, o campo da faixa valendo o slot dela + k.
        const range = this.recordRange(set, id);
        if (range === 'pending') return;
        const span = range?.count ?? 1;
        const slot = this.chooseRange([entry], span);
        this.occupyRange(entry, slot, span, RECORD_OCCUPANT, id);
        if (span > 1) set.spans.set(id, span);
        const store = entry.records!;
        const extras = this.recordExtras(set, id);
        for (let k = 0; k < span; k++) {
            store.fields.forEach((field, i) => {
                let own = values[field] ?? RECORD_NONE;
                if (range !== undefined && field === set.declaration.range!.field)
                    own = range.first + k;
                else if (extras.has(field)) {
                    const first = extras.get(field);
                    own = first === undefined ? RECORD_NONE : first + k;
                }
                store.data[(slot + k) * store.fields.length + i] = own;
            });
            this.markSlot(entry, slot + k);
        }
    }

    /**
     * A faixa de instâncias da entidade para o registro (spec 049): `undefined` sem a declaração ou sem o Resource;
     * `'pending'` com o Resource ainda sem a faixa alocada (o registro entra quando ela existir).
     */
    private recordRange(
        set: RecordSet,
        id: EntityId,
    ): { readonly first: number; readonly count: number } | 'pending' | undefined {
        const declared = set.declaration.range;
        if (declared === undefined) return undefined;
        const resource = this.world.resourcesOf(id).find((r) => r instanceof declared.type);
        if (resource === undefined) return undefined;
        return this.poolRangeOfResource(resource, declared.descId) ?? 'pending';
    }

    /**
     * Os campos extras da faixa de instâncias (spec 049): o primeiro slot da faixa de cada descritor extra, ou
     * `undefined` quando o Resource da entidade não tem o descritor.
     */
    private recordExtras(set: RecordSet, id: EntityId): Map<string, number | undefined> {
        const out = new Map<string, number | undefined>();
        const declared = set.declaration.range;
        if (declared?.extra === undefined) return out;
        const resource = this.world.resourcesOf(id).find((r) => r instanceof declared.type);
        for (const [field, descId] of Object.entries(declared.extra))
            out.set(
                field,
                resource === undefined
                    ? undefined
                    : this.poolRangeOfResource(resource, descId)?.first,
            );
        return out;
    }

    private removeRecord(set: RecordSet, id: EntityId): void {
        const entry = set.entry;
        const slot = entry.slotByEntity.get(id);
        if (slot === undefined) return;
        const span = set.spans.get(id) ?? 1;
        set.spans.delete(id);
        entry.slotByEntity.delete(id);
        for (let s = slot; s < slot + span; s++) {
            entry.entityBySlot[s] = -1;
            entry.occupants[s] = undefined;
            clearBit(entry.liveBits, s);
            this.clearSlot(entry, s);
            clearBit(entry.writtenBits, s);
        }
        entry.free.release(slot, span);
        this.markLive(entry, slot, slot + span);
    }

    /**
     * Campos do registro: o slot de pool do descritor nomeado do Resource de cada tipo; `undefined` se faltar algum. Campo
     * opcional sem o Resource, ou com o Resource sem o descritor, vale `RECORD_NONE`.
     */
    private recordValues(set: RecordSet, id: EntityId): Record<string, number> | undefined {
        const resources = this.world.resourcesOf(id);
        if (!set.all.every((type) => resources.some((r) => r instanceof type))) return undefined;
        const values: Record<string, number> = {};
        for (const [field, [type, descId, opts]] of Object.entries(set.declaration.fields)) {
            const resource = resources.find((r) => r instanceof type);
            if (resource === undefined && opts?.optional === true) {
                values[field] = RECORD_NONE;
                continue;
            }
            const desc = resource
                ?.getDescriptors()
                .find((d) => d.id === descId && d.storage === 'pool' && d.schema !== undefined);
            // Opcional também quando o Resource existe sem o descritor (spec 010: superfície sem geometria diferencial).
            if (resource !== undefined && desc === undefined && opts?.optional === true) {
                values[field] = RECORD_NONE;
                continue;
            }
            if (resource === undefined || desc?.schema === undefined) return undefined;
            const slot = this.pools
                .get(this.computePoolKey(desc.schema, resource))
                ?.slotByEntity.get(id);
            if (slot === undefined) return undefined;
            values[field] = slot;
        }
        return values;
    }

    // ── Descarte ─────────────────────────────────────────────────────────────

    private release(resource: Resource): void {
        this.transition(resource, ResourceState.Disposed);
        const referrers = this.referrers.get(resource);
        if (referrers !== undefined) {
            this.referrers.delete(resource);
            const alive = [...referrers].filter((r) => trackedOf(r)?.allocated === true);
            if (alive.length > 0) {
                console.warn(
                    `[ResourceSystem] '${this.schemaNameOf(resource)}' saiu da cena com ${alive.length} Resource(s) `
                        + `que guardam slots dele ('${this.schemaNameOf(alive[0]!)}', slotRefs): os slots ficam livres `
                        + '(bit de vivo zerado); remova as referências junto com o alvo.',
                );
            }
        }
        const tracked = trackedOf(resource);
        if (tracked !== undefined) tracked.allocated = false;
        this.dirty.delete(resource);
        this.closePending(resource);
        const own = this.allocations.get(resource);
        if (own !== undefined) {
            for (const allocation of own.values()) {
                if (allocation.sharedKey !== undefined) {
                    this.releaseSharedGeometry(allocation.sharedKey);
                    continue;
                }
                this.releaseBuffer(allocation);
                this.releaseTexture(allocation);
                this.closeChannel(allocation);
                if (allocation.sampler !== undefined) this.core.destroy(allocation.sampler);
            }
            this.allocations.delete(resource);
        }
        if (tracked !== undefined) {
            this.releasePooled(resource, tracked, resource.getDescriptors());
            tracked.own = false;
        }
        this.transition(resource, ResourceState.Destroyed);
    }

    /** Libera os slots do Resource nos pools dos descritores `descs` (o bit de vivo zerado). */
    private releasePooled(
        resource: Resource,
        tracked: Tracked,
        descs: readonly GPUDescriptor[],
    ): void {
        for (const desc of descs) {
            if (desc.storage !== 'pool' || desc.schema === undefined) continue;
            const entry = this.pools.get(this.computePoolKey(desc.schema, resource));
            if (entry === undefined) continue;
            const first = firstIn(tracked, entry);
            if (entry.occupants[first] !== resource) continue;
            const span = spanIn(tracked, entry);
            const eid = entry.entityBySlot[first]!;
            if (eid >= 0 && desc.secondary !== true) entry.slotByEntity.delete(asEntityId(eid));
            for (let slot = first; slot < first + span; slot++) {
                entry.occupants[slot] = undefined;
                entry.initial.delete(slot);
                entry.entityBySlot[slot] = -1;
                this.clearSlot(entry, slot);
                clearBit(entry.writtenBits, slot);
                clearBit(entry.ownedBits, slot);
                entry.owners.delete(slot);
                clearBit(entry.liveBits, slot);
            }
            entry.free.release(first, span);
            this.markLive(entry, first, first + span);
            entry.channel?.invalidate();
            if (desc.clearOnRelease === true && entry.demanded) {
                const buffers = entry.channel?.allSlices().map((slice) => slice.buffer!) ?? [
                    entry.bufferSpec,
                ];
                for (const buffer of buffers)
                    this.core.write(
                        buffer,
                        new Uint8Array(span * entry.stride),
                        entry.base + first * entry.stride,
                    );
            }
        }
        tracked.slot = -1;
        tracked.span = 1;
        tracked.ranges = undefined;
        tracked.pools = NO_POOLS;
    }

    /**
     * Descritores em pool trocados junto com o dado (`Entity.redescribe`; spec 031, R8 — ex.: o registro tipado de uma
     * função de ponto que mudou de forma): libera os slots nos pools de `previous`, troca o dado e ocupa os pools dos
     * descritores atuais (criando os que faltam), realoca os próprios que mudaram de forma (`reallocateOwn`: a
     * capacidade que cresceu), marca o dado novo para o envio (os próprios que ficaram no lugar o recebem) e recompõe a
     * entidade (`entitiesRecomposed`) — os registros de entidade e os conjuntos dos
     * estágios passam a ver os slots e buffers novos. Fora da cena (não alocado), só troca o dado.
     */
    private redescribe(
        resource: Resource,
        previous: readonly GPUDescriptor[],
        next: Record<string, unknown>,
    ): void {
        const tracked = trackedOf(resource)!;
        if (!tracked.allocated) {
            tracked.replace(next);
            return;
        }
        this.releasePooled(resource, tracked, previous);
        tracked.replace(next);
        const current = resource.getDescriptors();
        const pooled = current.filter((d) => d.storage === 'pool' && d.schema !== undefined);
        if (pooled.length > 0) this.allocatePooled(resource, pooled);
        this.reallocateOwn(resource, previous, current);
        // Os descritores mudaram: a posse da GPU do Resource inteiro é reavaliada (ex.: um Resource de trabalho que
        // entrou só com dado da GPU e ganhou dado da CPU volta a aceitar mutações; spec 039).
        const managed = this.isGpuOwned(current);
        if (resource.state === ResourceState.GpuManaged && !managed)
            this.transition(resource, ResourceState.Ready);
        else if (resource.state === ResourceState.Ready && managed)
            this.transition(resource, ResourceState.GpuManaged);
        // O dado é outro: os descritores próprios que não mudaram de forma (não foram realocados) o recebem no próximo
        // envio — sem isso ficavam com o dado de antes (o uniforme das faixas do `LightViewAtlas` que se redescreve já
        // alocado: spec 042, T090).
        const before = new Map(previous.map((d) => [d.id, d]));
        const stayed = current.some((d) => {
            const old = before.get(d.id);
            return (
                d.storage !== 'pool'
                && d.upload !== 'never'
                && d.schema !== undefined
                && old !== undefined
                && sameShape(old, d)
            );
        });
        if (stayed && resource.state !== ResourceState.GpuManaged)
            this.markDirty(resource, undefined);
        for (const entry of this.createdPools.splice(0)) {
            this.events.emit('poolCreated', { poolKey: entry.poolKey, schema: entry.schema });
        }
        // As cópias das vistas (spec 044) seguem os descritores novos.
        for (const scope of this.viewScopes.values()) {
            this.releaseTwin(scope, resource);
            this.allocateTwin(scope, resource);
        }
        const id = this.world.entityIdOfResource(resource);
        if (id !== undefined) this.events.emit('entitiesRecomposed', { entityIds: [id] });
    }

    /**
     * Descritores próprios (fora de pool) que mudaram de forma no `redescribe` (contagem, schema, papel, textura — ex.:
     * a capacidade de uma estrutura que cresceu): o objeto de GPU antigo é destruído e um novo alocado com o dado atual;
     * os que saíram são liberados e os novos, alocados. Quem consulta vê o buffer novo por `bufferOf` (e religa pela
     * identidade dele) depois do `entitiesRecomposed`.
     */
    private reallocateOwn(
        resource: Resource,
        previous: readonly GPUDescriptor[],
        current: readonly GPUDescriptor[],
    ): void {
        if (this.allocations.get(resource) === undefined) {
            // Entrou na cena sem objetos próprios e ganhou descritores (ex.: um Resource de trabalho cujas partes se
            // registram depois da inserção, spec 039): passa a ter o mapa e o envio dos próprios.
            if (!current.some((d) => d.storage !== 'pool')) return;
            this.allocations.set(resource, new Map());
            trackedOf(resource)!.own = true;
        }
        const before = new Map(previous.filter((d) => d.storage !== 'pool').map((d) => [d.id, d]));
        const after = current.filter((d) => d.storage !== 'pool');
        const changed = after.filter((d) => {
            const old = before.get(d.id);
            return old === undefined || !sameShape(old, d);
        });
        const removed = [...before.keys()].filter((id) => !after.some((d) => d.id === id));
        if (changed.length === 0 && removed.length === 0) return;
        const own = this.ownForWrite(resource)!;
        // O canal de um descritor que mudou de forma continua o mesmo objeto (as fatias trocam, a série recomeça):
        // quem o liga vê o `epoch` novo e refaz os bind groups (spec 037).
        const kept = new Map<string, TemporalChannel>();
        for (const id of [...removed, ...changed.map((d) => d.id)]) {
            const allocation = own.get(id);
            if (allocation === undefined) continue;
            if (allocation.sharedKey !== undefined)
                this.releaseSharedGeometry(allocation.sharedKey);
            else this.releaseBuffer(allocation);
            this.releaseTexture(allocation);
            if (allocation.channel !== undefined && !removed.includes(id))
                kept.set(id, allocation.channel);
            else this.closeChannel(allocation);
            if (allocation.sampler !== undefined) this.core.destroy(allocation.sampler);
            own.delete(id);
        }
        for (const desc of changed) {
            const channel = kept.get(desc.id);
            if (channel !== undefined && desc.history?.depth !== channel.depth) {
                this.channels.delete(channel);
                kept.delete(desc.id);
            }
            own.set(
                desc.id,
                this.allocateDescriptor(
                    resource,
                    desc,
                    kept.get(desc.id) ?? this.takePending(resource, desc.id),
                ),
            );
        }
    }

    /** O buffer da alocação — ou, numa série de buffer (spec 037), as fatias. */
    private releaseBuffer(allocation: Allocation): void {
        if (allocation.buffer === undefined) return;
        this.releasePaged(allocation.channel);
        const slices = allocation.channel?.allSlices() ?? [];
        if (slices.some((slice) => slice.buffer !== undefined)) {
            for (const slice of slices)
                if (slice.buffer !== undefined) this.core.destroy(slice.buffer);
        } else this.core.destroy(allocation.buffer);
        delete allocation.buffer;
    }

    /** Os carimbos e o relógio de uma série por páginas saem com o alvo. */
    private releasePaged(channel: TemporalChannel | undefined): void {
        if (channel?.paged === undefined) return;
        if (channel.paged.stamps !== undefined) this.core.destroy(channel.paged.stamps);
        if (channel.paged.clock !== undefined) this.core.destroy(channel.paged.clock);
        channel.paged.stamps = undefined;
        channel.paged.clock = undefined;
    }

    private releaseTexture(allocation: Allocation): void {
        const channel = allocation.channel;
        this.releasePaged(channel);
        if (channel !== undefined) {
            for (const slice of channel.allSlices()) {
                if (slice.view !== undefined) this.retire(slice.view);
                if (slice.texture !== undefined) this.core.destroy(slice.texture);
            }
        } else {
            if (allocation.view !== undefined) this.retire(allocation.view);
            if (allocation.texture !== undefined) this.core.destroy(allocation.texture);
        }
        delete allocation.view;
        delete allocation.texture;
    }

    /** A alocação saiu (o Resource ou o descritor): o canal dela para de girar. */
    private closeChannel(allocation: Allocation): void {
        if (allocation.channel !== undefined) this.channels.delete(allocation.channel);
    }

    // ── Envio ────────────────────────────────────────────────────────────────

    /** Envia inteiros os descritores próprios `'always'` do recurso (os de pool são marcados na mutação). */
    private uploadOwn(resource: Resource): void {
        const tracked = trackedOf(resource);
        if (tracked?.own !== true) return;
        const changed = tracked.ownChanged;
        tracked.ownChanged = undefined;
        const raw = tracked.raw;
        const own = this.ownForWrite(resource);
        for (const desc of resource.getDescriptors()) {
            if (policyOf(desc) !== 'always' || desc.storage === 'pool') continue;
            // Conteúdo próprio em `data[id]` que não mudou: não reenvia (o dos outros descritores do Resource mudou).
            if (changed instanceof Set && desc.id in raw && !changed.has(desc.id)) continue;
            const allocation = own?.get(desc.id);
            if (
                allocation?.texture !== undefined
                && (desc.role === 'texture' || desc.role === 'storage-texture')
            ) {
                this.writeTextureContent(resource, allocation);
                continue;
            }
            if (allocation?.buffer === undefined) continue;
            if (desc.role === 'vertex' || desc.role === 'index' || desc.role === 'indirect') {
                this.refreshGeometryBuffer(resource, allocation);
            } else {
                this.writeBufferContent(resource, allocation);
            }
        }
    }

    /**
     * Reenvia vértices/índices/argumentos; conteúdo de outra forma (tamanho, formato) recria o buffer. Geometria
     * compartilhada: mesma chave = mesmo conteúdo (nada a enviar); chave nova solta o buffer antigo e passa ao da chave
     * nova (cópia na escrita).
     */
    private refreshGeometryBuffer(resource: Resource, allocation: Allocation): void {
        const key = this.sharedGeometryKey(resource, allocation.desc);
        if (allocation.sharedKey !== undefined || key !== undefined) {
            if (key === allocation.sharedKey) return;
            if (allocation.sharedKey !== undefined) {
                this.releaseSharedGeometry(allocation.sharedKey);
                delete allocation.sharedKey;
            } else if (allocation.buffer !== undefined) this.core.destroy(allocation.buffer);
            if (key !== undefined) {
                this.acquireSharedGeometry(resource, allocation, key);
                return;
            }
            allocation.buffer = this.createGeometryBuffer(resource, allocation.desc);
            this.writeBufferContent(resource, allocation);
            return;
        }
        const current = allocation.buffer;
        if (current === undefined) return;
        const shape = this.geometryShape(resource, allocation.desc);
        const sameShape =
            shape.byteSize === current.byteSize
            && (current.subkind !== 'index' || current.format === shape.format)
            && (current.subkind !== 'vertex' || current.count === shape.count);
        if (!sameShape) {
            allocation.buffer = this.createGeometryBuffer(resource, allocation.desc, shape);
            this.core.destroy(current);
        }
        this.writeBufferContent(resource, allocation);
    }

    private computePoolKey(schema: Schema, resource: Resource): string {
        const algorithm = resource.getFlowDescriptors?.()[0]?.algorithm;
        if (algorithm !== undefined) return `${schema.name}:${algorithm}`;
        return schema.name;
    }

    private schemaNameOf(resource: Resource): string {
        for (const desc of resource.getDescriptors()) {
            if (desc.schema !== undefined) return desc.schema.name;
        }
        return 'Resource';
    }

    private identityOf(resource: Resource): string {
        const twin = this.twinIdentity.get(resource);
        if (twin !== undefined) return twin;
        const schemaName = this.schemaNameOf(resource);
        const id = this.world.entityIdOfResource(resource);
        return id !== undefined ? `${schemaName}#${id}` : `${schemaName}@anon${this.anonCounter++}`;
    }
}

/** O descritor guarda slots de outro Resource (`slotRefs` com `ref:`)? */
function refersOthers(desc: GPUDescriptor): boolean {
    return (
        desc.slotRefs !== undefined
        && Object.values(desc.slotRefs).some((t) => t.startsWith('ref:'))
    );
}

/** `'self:body'` → `['self', 'body']`. */
function splitTarget(target: string): ['self' | 'ref', string] {
    const at = target.indexOf(':');
    return [target.slice(0, at) as 'self' | 'ref', target.slice(at + 1)];
}

function policyOf(desc: GPUDescriptor): UploadPolicy {
    return desc.upload ?? 'always';
}

/** Papéis de buffer tipado por schema (uniform/storage) — os que entram na regra de `GpuManaged`. */
function isTypedBufferRole(desc: GPUDescriptor): boolean {
    return desc.role === 'uniform' || desc.role === 'storage-ro' || desc.role === 'storage-rw';
}

/**
 * Uso de uma textura alocada, derivado do papel e do formato: storage-texture é ligável como storage e amostrável;
 * textura de profundidade/stencil é anexo de render e amostrável (sem cópia — formatos de profundidade não são
 * copiáveis em todos os aspectos); textura de cor é anexo, amostrável e copiável nos dois sentidos.
 */
function textureUsage(
    role: GPUDescriptor['role'],
    format: GPUTextureFormat,
    samples: number,
): number {
    const U = GPUTextureUsage;
    // Multiamostrada (MSAA): só alvo de render e leitura (sem cópia nem storage).
    if (samples > 1) return U.RENDER_ATTACHMENT | U.TEXTURE_BINDING;
    if (role === 'storage-texture')
        return U.STORAGE_BINDING | U.TEXTURE_BINDING | U.COPY_SRC | U.COPY_DST;
    if (isDepthOrStencil(format)) return U.RENDER_ATTACHMENT | U.TEXTURE_BINDING;
    return U.TEXTURE_BINDING | U.COPY_DST | U.COPY_SRC | U.RENDER_ATTACHMENT;
}

/** Formatos com storage de leitura e escrita pela feature `texture-formats-tier2` (o `r32*` é do núcleo). */
const READ_WRITE_TIER2: ReadonlySet<GPUTextureFormat> = new Set<GPUTextureFormat>([
    'r8unorm',
    'r8uint',
    'r8sint',
    'rgba8unorm',
    'rgba8uint',
    'rgba8sint',
    'r16uint',
    'r16sint',
    'r16float',
    'rgba16uint',
    'rgba16sint',
    'rgba16float',
    'rgba32uint',
    'rgba32sint',
    'rgba32float',
]);

/** O device liga o formato como storage de leitura e escrita (`texture_storage_2d<f, read_write>`). */
function readWriteStorageFormat(
    features: readonly GPUFeatureName[],
    format: GPUTextureFormat,
): boolean {
    if (format === 'r32float' || format === 'r32uint' || format === 'r32sint') return true;
    return features.includes('texture-formats-tier2') && READ_WRITE_TIER2.has(format);
}

/** Níveis de mip da cadeia completa de uma textura `width`×`height` (até 1×1). */
function fullMipCount(width: number, height: number): number {
    return Math.floor(Math.log2(Math.max(width, height, 1))) + 1;
}

function isDepthOrStencil(format: GPUTextureFormat): boolean {
    return format.startsWith('depth') || format === 'stencil8';
}

function alignUp(value: number, alignment: number): number {
    return Math.ceil(value / alignment) * alignment;
}

/** `data[desc.id]` quando é um bloco de bytes (typed array/DataView). */
function rawContent(resource: Resource, desc: GPUDescriptor): ArrayBufferView | undefined {
    const value = (resource.data as Record<string, unknown>)[desc.id];
    return ArrayBuffer.isView(value) ? value : undefined;
}

/**
 * Conteúdo de um descritor de buffer: bytes crus em `data[desc.id]`; registros por elemento em
 * `data[desc.id]` (array de objetos, `count` elementos); ou `schema.pack(data)` para um elemento.
 */
function bufferContent(resource: Resource, desc: GPUDescriptor): ArrayBufferView | undefined {
    const raw = rawContent(resource, desc);
    if (raw !== undefined) return raw;
    const schema = desc.schema;
    if (schema === undefined) return undefined;
    const value = (resource.data as Record<string, unknown>)[desc.id];
    if (Array.isArray(value) && value.every((v) => typeof v === 'object' && v !== null)) {
        const records = value as Record<string, unknown>[];
        const count = desc.count ?? records.length;
        const out = new Uint8Array(schema.stride * count);
        records.slice(0, count).forEach((record, i) => {
            const packed = schema.pack(record);
            out.set(
                new Uint8Array(packed.buffer, packed.byteOffset, packed.byteLength),
                i * schema.stride,
            );
        });
        return out;
    }
    if ((desc.count ?? 1) === 1) return schema.pack(resource.data as Record<string, unknown>);
    return undefined;
}

/** Dois descritores do mesmo id com a mesma forma de GPU (o objeto alocado serve aos dois). */
function sameShape(a: GPUDescriptor, b: GPUDescriptor): boolean {
    return (
        a.role === b.role
        && a.count === b.count
        && a.schema === b.schema
        && a.indexFormat === b.indexFormat
        && JSON.stringify(a.textureShape) === JSON.stringify(b.textureShape)
        && JSON.stringify(a.samplerShape) === JSON.stringify(b.samplerShape)
        && JSON.stringify(a.history) === JSON.stringify(b.history)
        && a.regions?.count === b.regions?.count
    );
}

/**
 * Conteúdo de um uniforme por região: o registro `i` de `data[desc.id]` em `i × stride` (as regiões sem registro ficam
 * zeradas); `undefined` sem registros.
 */
function regionsContent(
    resource: Resource,
    desc: GPUDescriptor,
    schema: Schema,
    stride: number,
): Uint8Array | undefined {
    const value = (resource.data as Record<string, unknown>)[desc.id];
    if (!Array.isArray(value)) return undefined;
    const count = Math.min(value.length, desc.regions!.count);
    const out = new Uint8Array(stride * count);
    for (let i = 0; i < count; i++) {
        const record = value[i] as Record<string, unknown> | undefined;
        if (record === undefined || record === null) continue;
        const packed = schema.pack(record);
        out.set(new Uint8Array(packed.buffer, packed.byteOffset, packed.byteLength), i * stride);
    }
    return out;
}

/**
 * Bytes por texel dos formatos com conteúdo da CPU (`writeTextureContent`).
 * @throws Error para um formato sem tamanho conhecido (comprimido, profundidade).
 */
function bytesPerTexel(format: GPUTextureFormat): number {
    switch (format) {
        case 'r8unorm':
        case 'r8uint':
            return 1;
        case 'rg8unorm':
        case 'r16float':
        case 'r16uint':
            return 2;
        case 'rgba8unorm':
        case 'rgba8unorm-srgb':
        case 'bgra8unorm':
        case 'bgra8unorm-srgb':
        case 'rg16float':
        case 'r32float':
        case 'r32uint':
            return 4;
        case 'rgba16float':
        case 'rgba16uint':
        case 'rg32float':
            return 8;
        case 'rgba32float':
        case 'rgba32uint':
            return 16;
        default:
            throw new Error(
                `ResourceSystem: conteúdo da CPU numa textura '${format}' (sem tamanho de texel conhecido).`,
            );
    }
}

/** `writeBuffer` exige tamanho múltiplo de 4: completa com zeros quando necessário. */
function padTo4(view: ArrayBufferView): ArrayBufferView {
    if (view.byteLength % 4 === 0) return view;
    const out = new Uint8Array(alignUp(view.byteLength, 4));
    out.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    return out;
}

/** Põe o ocupante no slot mantendo o array denso (lacunas viram `undefined` explícito, sem elementos esparsos). */
function occupy(entry: PoolEntry, slot: number, occupant: Occupant): void {
    const list = entry.occupants;
    while (list.length < slot) list.push(undefined);
    list[slot] = occupant;
}

function setBit(bits: Uint32Array, index: number): void {
    const word = index >>> 5;
    bits[word] = (bits[word] ?? 0) | (1 << (index & 31));
}

function clearBit(bits: Uint32Array, index: number): void {
    const word = index >>> 5;
    if (word < bits.length) bits[word] = bits[word]! & ~(1 << (index & 31));
}

function hasBit(bits: Uint32Array, index: number): boolean {
    return ((bits[index >>> 5] ?? 0) & (1 << (index & 31))) !== 0;
}

/** Bitset com espaço para `capacity` bits, preservando os bits atuais. */
function grownBits(bits: Uint32Array, capacity: number): Uint32Array {
    const grown = new Uint32Array(Math.ceil(capacity / 32));
    grown.set(bits);
    return grown;
}

/** Vista de bytes de um `ArrayBufferView`. */
function bytesOf(view: ArrayBufferView): Uint8Array {
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

function sameRecordDeclaration(
    set: RecordSet,
    all: readonly ResourceType[],
    declaration: EntityRecordDeclaration,
): boolean {
    if (set.declaration === declaration) return true;
    const a = Object.entries(set.declaration.fields);
    const b = declaration.fields;
    return (
        set.declaration.schema === declaration.schema
        && set.all.length === all.length
        && set.all.every((t) => all.includes(t))
        && a.length === Object.keys(b).length
        && a.every(
            ([k, [t, d, o]]) =>
                b[k]?.[0] === t && b[k][1] === d && b[k][2]?.optional === o?.optional,
        )
    );
}

/** A fatia mais recente de um canal de pool: a atual se gravada no quadro, senão a anterior (se vale). */
function latestSlice(channel: TemporalChannel): AnyBufferSpec {
    const lag = channel.writtenThisFrame || channel.frames === 0 ? 0 : 1;
    return channel.buffer(lag)!;
}
