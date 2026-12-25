import type { Resource } from '../contracts/Resource';
import type { Schema } from '../descriptors/Schema';
import type { Flow } from '../flows/Flow';
import type { BoundFlow } from '../flows/FlowBinding';
import type { FrameDatum } from '../flows/frameAccess';
import type { PointImplementation } from '../shaders/WgslPoint';
import type { EntityId } from '../world/EntityId';
import type { BindGroupReplacedEvent } from './BindGroupReplacedEvent';
import type { ChangedEvent } from './ChangedEvent';
import type { FrameCompleteEvent } from './FrameCompleteEvent';
import type { FrameRecordingEvent } from './FrameRecordingEvent';
import type { FrameTickEvent } from './FrameTickEvent';
import type { PoolReallocatedEvent } from './PoolReallocatedEvent';
import type { PoolWrittenEvent } from './PoolWrittenEvent';
import type { ReadyEvent } from './ReadyEvent';
import type { TimeDroppedEvent } from './TimeDroppedEvent';

/**
 * Payload de `flowReady`: a C2 resolveu os slots e compilou os pipelines do Flow, que passa a executar no quadro.
 * O `ExecutionSystem` mantém os Flows ativos por este evento e por `flowSuspended`.
 */
export interface FlowReadyPayload {
    /** Nome do estágio (`Flow.type`). */
    readonly type: string;
    /** Tipo de corpo atendido (chave do pool), nos registros com `bodyType`. */
    readonly bodyType?: string;
    /** A instância pronta. */
    readonly flow: Flow;
    /** Slots e pipelines que o `dispatch` recebe (visão viva, mantida pela C2). */
    readonly bound: BoundFlow;
}

/** Payload de `flowSuspended`: o Flow saiu de `ready` (slot obrigatório perdido ou descarte) e deixa o quadro. */
export interface FlowSuspendedPayload {
    /** `type` do Flow. */
    readonly type: string;
    /** O Flow que saiu do quadro. */
    readonly flow: Flow;
}

/** Payload de `flowAccessesChanged` (spec 043). */
export interface FlowAccessesChangedPayload {
    /** O `type` do Flow cujos acessos mudaram. */
    readonly type: string;
}

/** Um estágio recusado na montagem da ordem do quadro (spec 043). */
export interface FrameGraphRejection {
    /** O estágio que ficou fora do quadro (o `type`, com o `bodyType` entre colchetes quando há). */
    readonly flow: string;
    /** O erro de declaração. */
    readonly code: 'cycle' | 'unordered-writers' | 'undeclared-access';
    /** A mensagem, com os estágios e os dados envolvidos. */
    readonly message: string;
}

/**
 * Payload de `frameGraphChanged` (spec 043): a ordem do quadro foi refeita — um estágio ficou pronto, foi suspenso,
 * saiu ou mudou o que lê e escreve. O grafo inteiro está em `FlowRegistry.frameGraph()`.
 */
export interface FrameGraphChangedPayload {
    /** Sobe a cada vez que a ordem é refeita. */
    readonly epoch: number;
    /** Os estágios do quadro, na ordem em que são gravados. */
    readonly order: readonly string[];
    /** Os estágios recusados por erro de declaração. */
    readonly rejected: readonly FrameGraphRejection[];
}

/**
 * Payload de `frameDatumMissing` (spec 043): um estágio lê neste quadro um dado que só a GPU escreve e que nenhum
 * estágio pronto escreve — o que ele lê não é do quadro. Aviso: a cena pode não ter o escritor.
 */
export interface FrameDatumMissingPayload {
    /** O leitor. */
    readonly reader: string;
    /** O dado. */
    readonly datum: FrameDatum;
}

/** Payload de `viewAdded`, `viewRemoved` e `viewResized` (spec 044, US6): a vista (não a principal) pela chave. */
export interface ViewPayload {
    /** A chave da vista (`ViewDeclaration.key`). */
    readonly view: string;
}

/** Payload de `poolCreated`: a C2 criou o pool `poolKey` (primeiro recurso com o schema/algoritmo). */
export interface PoolCreatedPayload {
    /** Chave do pool criado. */
    readonly poolKey: string;
    /** Schema do elemento do pool. */
    readonly schema: Schema;
}

/**
 * Payload do evento `resourceReady` — emitido pelo ResourceSystem após
 * alocar buffers + bindgroups + upload inicial de um Resource recém-inserido.
 */
export interface ResourceReadyPayload {
    readonly resource: Resource;
}

/**
 * Payload do evento `resourceDirty` — emitido quando o app modifica
 * `resource.data` e sinaliza re-upload via `events.emit('resourceDirty', ...)`.
 * ResourceSystem responde fazendo o GPU write.
 */
export interface ResourceDirtyPayload {
    readonly resource: Resource;
}

/**
 * Payload do evento `resourceAllocated` — emitido pelo ResourceSystem quando um descritor próprio sob demanda
 * (`allocation: 'onDemand'`) é alocado depois da inserção (`ResourceDirectory.ensureAllocated`). Quem guarda os buffers
 * de um recurso num plano montado por evento (os desenhos do quadro) o refaz por este evento, não conferindo a cada
 * quadro. Os alocados na inserção chegam por `resourceReady`; os que mudam de forma, por `entitiesRecomposed`.
 */
export interface ResourceAllocatedPayload {
    readonly resource: Resource;
    /** O descritor alocado. */
    readonly descId: string;
}

/**
 * Payload do evento `producedChanged` — emitido pelo ResourceSystem quando a marca de produção de um descritor muda
 * (spec 031, R5; `TransitionContext.produced`): o produtor passou a escrevê-lo no quadro, ou deixou de escrever. Só na
 * mudança — o descritor escrito todo quadro não repete o evento. Quem lê a marca (`ResourceDirectory.isProduced`) a
 * consulta por este evento, não a cada quadro.
 */
export interface ProducedChangedPayload {
    readonly resource: Resource;
    /** O descritor do recurso. */
    readonly descId: string;
    /** Escrito no quadro corrente? */
    readonly produced: boolean;
}

/**
 * Payload do evento `canvasReconfigured` — emitido por `Application.handleResize()` quando as dimensões do canvas
 * mudam. A C2 recria as texturas `sizeFromCanvas` (religando os bind groups que as usam) e entrega o evento aos Flows
 * com alvo (`canvasReconfigured` na tabela de transições), que recriam os seus recursos privados dependentes do
 * tamanho.
 */
export interface CanvasReconfiguredPayload {
    readonly width: number;
    readonly height: number;
    readonly format: GPUTextureFormat;
}

/**
 * Payload do evento `extensionRejected` (spec 009) — o compilador rejeitou o código de uma função de ponto de extensão.
 * O estágio continua com o código anterior (ou com a implementação pronta, se não havia anterior). Anunciado uma vez
 * por revisão do código de cada função.
 */
export interface ExtensionRejectedPayload {
    /** Nome do ponto (`transform`, `field`, …). */
    readonly point: string;
    /** A função rejeitada (a `ExtensionFunction`). */
    readonly resource: PointImplementation;
    /** Revisão do código rejeitado. */
    readonly revision: number;
    /** Mensagem do compilador. */
    readonly message: string;
    /** Linha no código do usuário (0 quando o erro cai fora dele). */
    readonly line: number;
    /** Pipeline em que o erro apareceu. */
    readonly pipeline: string;
}

/**
 * Payload do evento `adaptiveUnavailable` (spec 010) — o device não tem o desenho indireto com primeira instância
 * (`indirect-first-instance`): a malha adaptativa da superfície é gerada no nível máximo em todos os retalhos e desenhada
 * pela contagem conhecida (a grade de mesma precisão máxima). Anunciado uma vez por superfície.
 */
export interface AdaptiveUnavailablePayload {
    /** A superfície (a `ParametricSurface` com `adaptive`). */
    readonly resource: Resource;
    /** Motivo. */
    readonly reason: string;
}

/**
 * Payload do evento `entitiesInserted` — emitido pelo World depois de `resourcesChanged` quando uma entidade raiz
 * é inserida. A C2 atualiza os slots de entidades dos Flows (`entitiesChanged`).
 */
export interface EntitiesInsertedPayload {
    /** Ids das entidades raiz inseridas. */
    readonly entityIds: readonly EntityId[];
}

/**
 * Payload do evento `entitiesRecomposed` — emitido pelo World depois de `resourcesChanged` quando recursos são anexados
 * ou desanexados de entidades já inseridas (`World.attach`/`detach`), e pela C2 quando um Resource da entidade troca de
 * pools (`Entity.redescribe`: o registro tipado de uma função de ponto que mudou de forma, spec 031). A C2 reavalia os
 * registros e os slots de entidades delas (uma entidade pode entrar, sair ou mudar de entrada num conjunto).
 */
export interface EntitiesRecomposedPayload {
    /** Ids das entidades raiz recompostas. */
    readonly entityIds: readonly EntityId[];
}

/**
 * Payload do evento `entitiesRemoved` — emitido pelo World quando uma ou mais entidades são removidas. A C2 libera os
 * recursos delas e atualiza os slots de entidades dos Flows (`entitiesChanged`).
 */
export interface EntitiesRemovedPayload {
    /** Ids das entidades raiz removidas. */
    readonly entityIds: readonly EntityId[];
}

/** Payload do evento `presentationFallback` (spec 011): a saída pedida e o motivo de ter caído no padrão. */
export interface PresentationFallbackPayload {
    /** Saída pedida. */
    readonly requested: 'hdr';
    /** Motivo (ex.: navegador ou tela sem mapeamento de tons estendido). */
    readonly reason: string;
}

/**
 * Payload do evento `globalIlluminationUnsupported` (spec 033, R10): o dispositivo não comporta a estrutura de raios
 * (ou a iluminação global) da cena; ela se desliga e a cena segue com o hemisfério.
 */
export interface GlobalIlluminationUnsupportedPayload {
    /** Motivo (o limite do dispositivo que faltou). */
    readonly reason: string;
}

/**
 * Payload do evento `raySceneUnsupported` (spec 034, T046): a estrutura de raios da cena não coube no dispositivo; ela
 * para de ser montada, e quem traça raios nela (a iluminação global, a refração) não roda.
 */
export interface RaySceneUnsupportedPayload {
    /** Motivo (o limite do dispositivo que faltou). */
    readonly reason: string;
}

/**
 * Payload do evento `refractionUnsupported` (spec 034, T046): a refração traçada não roda no dispositivo (a estrutura
 * de raios faltou); os transmissivos não mostram o que está atrás deles.
 */
export interface RefractionUnsupportedPayload {
    /** Motivo (o limite do dispositivo que faltou). */
    readonly reason: string;
}

/**
 * Payload do evento `shadowUnavailable` (spec 013, R8): a luz pede sombra e fica sem ela — ilumina sem sombra, nunca com
 * uma sombra errada. Anunciado uma vez por luz enquanto ela espera (de novo se voltar a ficar sem depois de ter tido).
 */
export interface ShadowUnavailablePayload {
    /** A luz que ficou sem sombra. */
    readonly light: Resource;
    /**
     * Motivo: `'limit'` — passou do teto de luzes com sombra do perfil (a ordem de quem fica com sombra é a de entrada na
     * cena); `'kind'` — o motor não faz sombra para esse tipo de luz.
     */
    readonly reason: 'limit' | 'kind';
}

/**
 * Payload do evento `lightUnavailable` (spec 042, G6): a luz fica fora de um teto de um sistema de luz e não é atendida
 * por ele — ilumina no resto do motor. Anunciado uma vez por luz e por sistema enquanto ela fica de fora (de novo se
 * voltar a ficar depois de ter sido atendida).
 */
export interface LightUnavailablePayload {
    /** A luz que ficou de fora. */
    readonly light: Resource;
    /** O teto: quantas luzes o sistema atende. */
    readonly limit: number;
    /**
     * O sistema que não a atende: `'sky'` — a atmosfera do céu físico, que as primeiras direcionais iluminam (o sol do
     * céu e as outras na ordem de entrada); `'medium'` — o mapa da luz através de um meio (a água), para as primeiras
     * direcionais da cena.
     */
    readonly system: 'sky' | 'medium';
}

/**
 * Payload do evento `globalIlluminationReady` (spec 033): os kernels da iluminação global da composição atual das
 * funções `material` da cena compilaram e o estágio passou a acumular luz (emitido a cada composição nova que fica
 * pronta). Antes dele, a cena não tem luz rebatida — quem mede espera por ele.
 */
export interface GlobalIlluminationReadyPayload {
    /** Revisão da composição das funções `material` (a da estrutura de raios). */
    readonly revision: number;
}

/**
 * Payload de `virtualTextureRequest` (spec 034, T060c — texturas virtuais): o `VirtualTextureFlow` pede à fonte da
 * imagem (a aplicação: o arquivo, a rede ou a memória dela — o motor não guarda a original) os texels RGBA8 de um
 * retângulo de um nível, na codificação da imagem e linha a linha. Fora do nível, o endereçamento da imagem
 * (`repeat`: a volta; `clamp`: a borda). A fonte responde com `virtualTextureDelivery` (o mesmo `request`), agora ou
 * depois — só cópia dos bytes.
 */
export interface VirtualTextureRequestPayload {
    /** As `VirtualTextures` da cena. */
    readonly textures: Resource;
    /** Identificador do pedido (a resposta o devolve). */
    readonly request: number;
    /** Índice da imagem nas `VirtualTextures`. */
    readonly image: number;
    /** Nível da pirâmide (0: a original). */
    readonly level: number;
    /** O canto do retângulo no nível, em texels (pode sair do nível: o endereçamento vale). */
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly wrap: 'repeat' | 'clamp';
}

/** Payload de `virtualTextureDelivery`: a resposta da fonte a um `virtualTextureRequest` (spec 034, T060c). */
export interface VirtualTextureDeliveryPayload {
    readonly textures: Resource;
    /** O `request` do pedido. */
    readonly request: number;
    /** `width × height × 4` bytes, linha a linha (a primeira é a de cima do retângulo). */
    readonly texels: Uint8Array;
}

/**
 * Payload de `virtualTextureLevel` (spec 034, T060c): um retângulo de um nível reduzido da pirâmide, calculado na GPU
 * na preparação da imagem (a média 2 × 2 em luz linear), entregue à fonte para guardar — a preparação do arquivo das
 * engines. Os pedidos de páginas desse nível vêm só depois de a imagem inteira estar preparada.
 */
export interface VirtualTextureLevelPayload {
    readonly textures: Resource;
    readonly image: number;
    readonly level: number;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    /** `width × height × 4` bytes RGBA8 na codificação da imagem, linha a linha. */
    readonly texels: Uint8Array;
}

/** Um trabalho que impede o quadro de sair completo (spec 034, prontidão do motor). */
export interface PendingWork {
    /** Tipo do Flow. */
    readonly flow: string;
    /** Pipeline do Flow. */
    readonly pipeline: string;
    /**
     * `waiting`: um binding sem fonte na cena; `verifying`: conferência do compilador em voo; `compiling`: compilação
     * em voo; `swapping`: o pipeline refeito com a composição nova da cena ainda não entrou no lugar do atual;
     * `settling`: entidades entraram ou saíram da cena e as reações delas (envio, Flows novos, composição) ainda não
     * apareceram — vale nos dois quadros seguintes à mudança (`flow` = `World`).
     */
    readonly reason: 'waiting' | 'verifying' | 'compiling' | 'swapping' | 'settling';
    /** Binding sem fonte (`waiting`). */
    readonly name?: string;
}

/**
 * Payload do evento `gpuFrameTimed` (spec 034): o tempo de GPU de um quadro, uma única vez por quadro, agregado pelos
 * grupos de depuração da gravação (fase → Flow → passe). Chega 1–3 quadros depois da gravação.
 */
export interface GpuFrameTimedPayload {
    /** Índice do quadro medido. */
    readonly gpuFrame: number;
    /** Soma dos passes medidos (ms). Onde a GPU sobrepõe passes seguidos (TBDR), conta a sobreposição mais de uma vez. */
    readonly totalMs: number;
    /** Do primeiro início ao último fim dos passes (ms): o tempo do quadro na GPU. */
    readonly spanMs: number;
    /** Por fase (`transform`, `shadow`, `forward`, `post`, `ui`; `outros` fora dos grupos), em ms. */
    readonly phasesMs: Readonly<Record<string, number>>;
    /** Por tipo de Flow, em ms. */
    readonly flowsMs: Readonly<Record<string, number>>;
    /** Por caminho completo do passe (`fase/Flow/rótulo`), em ms. */
    readonly passesMs: Readonly<Record<string, number>>;
}

/** Payload do evento `enginePreparing` (spec 034): o que falta para o quadro sair completo. */
export interface EnginePreparingPayload {
    /** Revisão da prontidão (sobe a cada transição). */
    readonly revision: number;
    /** Trabalho pendente: Flow, pipeline, motivo e, sem fonte, o binding. */
    readonly pending: readonly PendingWork[];
}

/** Payload do evento `engineReady` (spec 034): nenhum trabalho pendente. */
export interface EngineReadyPayload {
    /** Revisão da prontidão (sobe a cada transição). */
    readonly revision: number;
}

/**
 * Payload do evento `graphCapacityExceeded` (spec 049, FR-028): os conjuntos do grafo da entidade que passaram da
 * capacidade na última execução lida — o excesso foi descartado.
 */
export interface GraphCapacityExceededPayload {
    /** A entidade com o grafo. */
    readonly entityId: EntityId;
    /** Por conjunto: a chave (`nó.porta.conjunto`), a capacidade e quantos elementos o grafo pediu. */
    readonly sets: readonly {
        readonly key: string;
        readonly capacity: number;
        readonly requested: number;
    }[];
}

/** Payload de `graphQueryUnavailable` (spec 049). */
export interface GraphQueryUnavailablePayload {
    readonly entityId: EntityId;
    readonly message: string;
}

/** Payload de `graphCycle` (spec 049, FR-023): as entidades do ciclo, na ordem em que uma consulta a seguinte. */
export interface GraphCyclePayload {
    readonly entities: readonly EntityId[];
    readonly message: string;
}

/**
 * Payload do evento `waterUnavailable` (spec 050, FR-041): a cena tem água ampla e falta o que ela precisa para ser
 * desenhada com a óptica do motor — hoje, a estrutura de raios (`reason: 'rayScene'`: a refração, o reflexo e as
 * cáusticas são traçados nela).
 */
export interface WaterUnavailablePayload {
    readonly reason: 'rayScene';
    readonly message: string;
}

/**
 * Payload do evento `waterRegionDenied` (spec 050, FR-034): um toque na água ampla pediu a região de partículas e não
 * a teve — ela já estava em outro lugar, ou o orçamento de partículas não enche a caixa. O toque segue pela água
 * ampla (a onda da esteira). `denied` são os pedidos negados desde o último aviso.
 */
export interface WaterRegionDeniedPayload {
    readonly denied: number;
    readonly message: string;
}

/**
 * Payload do evento `graphTargetMissing` (spec 031, N2): um nó de saída de um grafo de conjunto pediu o alvo da entidade
 * (a geometria que ele escreve) e a entidade não o tem — a saída não grava nada até o alvo entrar (`World.attach`).
 */
export interface GraphTargetMissingPayload {
    /** A entidade com o grafo. */
    readonly entityId: EntityId;
    /** Os nós do grafo que pediram o alvo. */
    readonly nodes: readonly string[];
    /** O nome do tipo do Resource alvo esperado. */
    readonly target: string;
}

/**
 * Payload do evento `consumerMissing` (spec 034, H2): o binding de um pipeline de um Flow ativo continua sem fonte
 * depois de 120 quadros — falta o resolvedor ou o pool que o fornece; o pipeline espera e o Flow não grava.
 */
export interface ConsumerMissingPayload {
    /** Tipo do Flow. */
    readonly flow: string;
    /** Pipeline do Flow. */
    readonly pipeline: string;
    /** Binding sem fonte. */
    readonly name: string;
}

/**
 * Payload do evento `profilerStats` — emitido periodicamente (throttle
 * 250ms) pelo `DebugFlow` quando habilitado. Permite UI overlays exibirem
 * FPS, frame time e tempo gasto por stage GPU (via timestamp-query).
 */
export interface ProfilerStatsPayload {
    /** Frames por segundo calculados sobre janela móvel. */
    readonly fps: number;
    /** Tempo do último frame (ms, wall clock). */
    readonly frameTimeMs: number;
    /** Média móvel do frame time (ms). */
    readonly avgFrameTimeMs: number;
    /**
     * Tempos por stage GPU em nanosegundos (timestamp-query). Vazio se
     * o device não suporta `timestamp-query` feature.
     */
    readonly stagesNs: Readonly<Record<string, number>>;
    /** Tempo de GPU da última leitura por fase, por Flow e por passe (ms; spec 034). Vazio sem leitura. */
    readonly gpu?: Omit<GpuFrameTimedPayload, 'gpuFrame'>;
}

/**
 * Payload do evento `engineError` — emitido quando `Application.captureErrors`
 * está ligado e um WebGPU validation error é capturado durante o frame, e sempre
 * que o device reporta um erro que nenhum escopo capturou (`stage: 'uncaptured'`).
 * O GameLoop continua o próximo frame normalmente; o app decide como reagir
 * (logar, suspender flow, mostrar toast).
 */
export interface EngineErrorPayload {
    /** Stage onde o erro foi capturado (e.g. 'frame', 'create', 'createAsync', 'uncaptured'). */
    readonly stage: string;
    /** Filtro do error scope GPU ('validation' | 'out-of-memory' | 'internal'). */
    readonly filter: GPUErrorFilter;
    /** Mensagem completa do GPUError. */
    readonly message: string;
}

/**
 * Payload do evento `deviceLost` — emitido pelo core quando GPU device é
 * perdido (driver crash, reset, OOM). O store interno já foi limpo; o app
 * decide se quer chamar `requestNewDevice()` para recovery automático.
 */
export interface DeviceLostPayload {
    readonly reason: GPUDeviceLostReason;
    readonly message: string;
}

/**
 * Payload do evento `frameRetired` — emitido quando um quadro submetido termina na GPU (ou a contagem é zerada
 * por device perdido/`shutdown`). Quem espera espaço na GPU (`GameLoop`, laços externos) reage a isto em vez de
 * consultar `framesInFlight` a cada quadro de vídeo.
 */
export interface FrameRetiredPayload {
    /** Quadros ainda em execução na GPU depois desta conclusão. */
    readonly framesInFlight: number;
}

/**
 * Payload do evento `deviceRecovered` — emitido por `Application.requestNewDevice()`
 * após recriar device e reattach canvas. Sistemas reativos (ResourceSystem,
 * Flows) devem reconstruir buffers/pipelines.
 */
export interface DeviceRecoveredPayload {
    readonly reason: GPUDeviceLostReason;
}

/**
 * Payload do evento `memoryWarning` — emitido quando `Application.memoryBudgetMB`
 * é configurado e GPU memory excede o threshold. Inclui `top` (maiores
 * allocations) para diagnóstico. Histerese: dispara apenas na transição
 * abaixo→acima (não a cada frame).
 */
export interface MemoryWarningPayload {
    readonly totalBytes: number;
    readonly budgetBytes: number;
    /** Top-N maiores allocations (default N=5) para diagnóstico de leak. */
    readonly top: readonly {
        readonly kind: 'buffer' | 'texture' | 'other';
        readonly bytes: number;
        readonly label?: string;
    }[];
}

/**
 * Tipo central que mapeia nome do evento → payload. Usado pelo `EventBus`
 * para tipar `on(name, handler)` e `emit(name, payload)` em compile-time.
 *
 * Adicionar evento novo:
 *   1. Defina o payload interface acima.
 *   2. Adicione `name: PayloadType` aqui.
 *   3. Re-export do payload em `events/index.ts`.
 */
export interface EventMap {
    /** World.insert/remove disparam — added/removed Resources. */
    resourcesChanged: ChangedEvent<Resource>;
    /**
     * ResourceSystem alocou ou enviou um Resource com objetos próprios (descritores individuais). Dado em pool é
     * anunciado por `poolWritten`, um por pool.
     */
    resourceReady: ReadyEvent<ResourceReadyPayload>;
    /** ResourceSystem enviou faixas de slots de um pool (um evento por pool por rodada de envio). */
    poolWritten: PoolWrittenEvent;
    /** A marca de produção de um descritor mudou (o produtor passou a escrevê-lo no quadro, ou parou). */
    producedChanged: ProducedChangedPayload;
    /** Um descritor próprio sob demanda de um Resource foi alocado depois da inserção. */
    resourceAllocated: ResourceAllocatedPayload;
    /** App marcou Resource como modificado — re-upload pendente. */
    resourceDirty: ReadyEvent<ResourceDirtyPayload>;
    /** A C2 deixou um Flow pronto (slots resolvidos, pipelines compilados) — entra no quadro. */
    flowReady: ReadyEvent<FlowReadyPayload>;
    /** Um Flow saiu de `ready` — deixa o quadro. */
    flowSuspended: ReadyEvent<FlowSuspendedPayload>;
    /** O que um Flow lê e escreve mudou, ou ele pediu um dado que não declarou (spec 043): a ordem é refeita. */
    flowAccessesChanged: FlowAccessesChangedPayload;
    /** A ordem do quadro foi refeita (spec 043). */
    frameGraphChanged: FrameGraphChangedPayload;
    /** Um estágio lê um dado da GPU que ninguém escreve no quadro (spec 043). */
    frameDatumMissing: FrameDatumMissingPayload;
    /** A C2 criou um pool — registros de Flow com esse `bodyType` são instanciados. */
    poolCreated: PoolCreatedPayload;
    /** Uma vista entrou na cena e as cópias dela estão alocadas — os registros `perView` ganham a instância dela. */
    viewAdded: ViewPayload;
    /** Uma vista saiu da cena — as instâncias dela são descartadas e as cópias, liberadas. */
    viewRemoved: ViewPayload;
    /** O alvo de uma vista mudou de tamanho e as cópias que o seguem foram recriadas. */
    viewResized: ViewPayload;
    /** Pool teve buffer realocado (capacity 2× growth) — flows invalidam bindings. */
    poolReallocated: PoolReallocatedEvent;
    /** A C2 recriou um bind group de um pipeline de Flow porque uma fonte foi recriada. */
    bindGroupReplaced: BindGroupReplacedEvent;
    /** O compilador rejeitou o código de uma função de ponto de extensão (spec 009). */
    extensionRejected: ExtensionRejectedPayload;
    /** A malha adaptativa de uma superfície ficou no nível máximo (sem desenho indireto no device; spec 010). */
    adaptiveUnavailable: AdaptiveUnavailablePayload;
    /** `Application.step()`/`GameLoop` emitem a cada quadro, depois de `time.advance()`. */
    frameTick: FrameTickEvent;
    /** `Time` emite quando o teto de passos por quadro descarta tempo de física. */
    timeDropped: TimeDroppedEvent;
    /** ExecutionSystem emite antes de gravar o quadro — ResourceSystem envia os recursos sujos. */
    frameRecording: FrameRecordingEvent;
    /** ExecutionSystem emite após record+submit — fim do frame. */
    frameComplete: FrameCompleteEvent;
    /** Core emite quando um quadro submetido termina na GPU — há espaço para mais um. */
    frameRetired: FrameRetiredPayload;
    /** Application emite após resize do canvas — flows recriam textures. */
    canvasReconfigured: CanvasReconfiguredPayload;
    /**
     * A C2 trocou a textura de alvos do tamanho da tela sem o canvas mudar (spec 043: os alvos temporários dividem
     * memória pela ordem do quadro e ela mudou). O ligador refaz as ligações e entrega `canvasReconfigured` aos Flows
     * com alvo, como no redimensionamento.
     */
    canvasTexturesChanged: CanvasReconfiguredPayload;
    /** World emite quando entidades são inseridas — flows atualizam seus conjuntos de entidades. */
    entitiesInserted: EntitiesInsertedPayload;
    /** World emite quando entidades removidas — flows limpam slots cacheados. */
    entitiesRemoved: EntitiesRemovedPayload;
    /** World emite quando a composição de entidades inseridas muda (`attach`/`detach`). */
    entitiesRecomposed: EntitiesRecomposedPayload;
    /** DebugFlow emite (throttled 250ms) com FPS + frame time + stages timestamps. */
    profilerStats: ProfilerStatsPayload;
    /** ExecutionSystem emite quando captureErrors=true e há erro WebGPU; a cena, a cada erro do device sem escopo. */
    engineError: EngineErrorPayload;
    /** Core emite quando GPU device é perdido — recovery via Application.requestNewDevice. */
    deviceLost: DeviceLostPayload;
    /** Application emite após recovery bem-sucedido. */
    deviceRecovered: DeviceRecoveredPayload;
    /** Application emite quando memoryBudgetMB threshold é cruzado. */
    memoryWarning: MemoryWarningPayload;
    /** A apresentação emite (uma vez) quando a saída pedida não é suportada e cai no padrão (spec 011). */
    presentationFallback: PresentationFallbackPayload;
    /**
     * As sondas da iluminação global emitem (uma vez) quando o dispositivo não as comporta (spec 033); o estágio padrão,
     * quando a estrutura de raios não coube e há uma `GlobalIllumination` na cena (spec 034, T046).
     */
    globalIlluminationUnsupported: GlobalIlluminationUnsupportedPayload;
    /** A estrutura de raios emite (uma vez) quando não cabe no dispositivo (spec 034, T046). */
    raySceneUnsupported: RaySceneUnsupportedPayload;
    /**
     * O estágio padrão emite (uma vez) quando a estrutura de raios não coube e a cena tem um transmissivo com a refração
     * ligada no renderizador (spec 034, T046).
     */
    refractionUnsupported: RefractionUnsupportedPayload;
    /** Uma luz pede sombra e fica sem ela: acima do teto do perfil, ou de um tipo sem sombra (spec 013). */
    shadowUnavailable: ShadowUnavailablePayload;
    /** Uma luz fica fora do teto de um sistema de luz (o céu, o mapa da luz pelo meio; spec 042). */
    lightUnavailable: LightUnavailablePayload;
    /** As sondas da iluminação global emitem quando os kernels da composição atual ficam prontos (spec 033). */
    globalIlluminationReady: GlobalIlluminationReadyPayload;
    /** A C2 emite quando o motor passa a ter trabalho pendente (compilação, conferência, troca, fonte ausente). */
    enginePreparing: EnginePreparingPayload;
    /** A C2 emite quando não resta trabalho pendente: o quadro sai completo (spec 034). */
    engineReady: EngineReadyPayload;
    /** A C2 emite (uma vez por Flow, pipeline e binding) quando um binding de um Flow ativo segue sem fonte (H2). */
    consumerMissing: ConsumerMissingPayload;
    /** O `GraphFlow` emite quando um nó de saída de um grafo de conjunto fica sem o alvo na entidade (spec 031, N2). */
    graphTargetMissing: GraphTargetMissingPayload;
    /** O `OceanFlow` emite uma vez quando há mar na cena sem estrutura de raios (spec 050). */
    waterUnavailable: WaterUnavailablePayload;
    /** O `WaterCouplingFlow` emite quando um toque pediu a região de partículas e ela foi negada (spec 050). */
    waterRegionDenied: WaterRegionDeniedPayload;
    /**
     * O `GraphFlow` emite quando um conjunto de um grafo de geometria pediu mais elementos do que a capacidade dele
     * (spec 049, FR-028): o excesso foi descartado na GPU. A contagem é lida com atraso, sem parar o quadro.
     */
    graphCapacityExceeded: GraphCapacityExceededPayload;
    /**
     * Grafos de geometria que se consultam em ciclo (spec 049, FR-023): cada um lê a geometria que o outro escreve, e
     * nenhum pode vir primeiro. Os grafos do ciclo não rodam até o ciclo se desfazer.
     */
    graphCycle: GraphCyclePayload;
    /**
     * Um grafo de geometria tem uma regra que consulta outra geometria e a cena não tem a estrutura de raios (`RayScene`)
     * que a consulta lê (spec 049): a regra não acha nada até a estrutura entrar na cena.
     */
    graphQueryUnavailable: GraphQueryUnavailablePayload;
    /**
     * A ordem do quadro não deixou intercalar as rodadas da geometria (spec 049: um estágio de fora do grupo escreve,
     * entre os membros, o que um deles lê): os grafos que consultam a cena rodam em sequência, e o que eles gravam só
     * chega à estrutura de raios no quadro seguinte. Emitido uma vez.
     */
    graphRoundsSequential: { readonly message: string };
    /** A C2 emite uma vez por quadro medido, quando a leitura de tempo de GPU dele chega (spec 034). */
    gpuFrameTimed: GpuFrameTimedPayload;
    /** O `VirtualTextureFlow` pede à fonte de uma imagem virtual os texels de um retângulo (spec 034, T060c). */
    virtualTextureRequest: VirtualTextureRequestPayload;
    /** A fonte de uma imagem virtual responde a um pedido (spec 034, T060c). */
    virtualTextureDelivery: VirtualTextureDeliveryPayload;
    /** O `VirtualTextureFlow` entrega à fonte um nível reduzido calculado na GPU (spec 034, T060c). */
    virtualTextureLevel: VirtualTextureLevelPayload;
    /**
     * Páginas de uma imagem virtual ficaram residentes no atlas (spec 049): quem leu a imagem com as páginas que
     * faltavam — um grafo de geometria que a amostra numa regra — a lê de novo.
     */
    virtualTextureResident: { readonly textures: Resource };
}

/** União dos nomes de evento conhecidos (chaves do EventMap). */
export type EventName = keyof EventMap;
