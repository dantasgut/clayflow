import { sourceOfDescriptor } from '../consumers/strategies/sourceOfDescriptor';
import type {
    EngineCore,
    Frame,
    IndirectBufferSpec,
    StorageBufferSpec,
    UniformBufferSpec,
} from '../contracts/gpu';
import type { Resource } from '../contracts/Resource';
import type { ResourceDirectory } from '../contracts/ResourceDirectory';
import type { GPUDescriptor } from '../descriptors/GPUDescriptor';
import type { Schema } from '../descriptors/Schema';
import { StructSchema } from '../descriptors/StructSchema';
import { bindPoints, type BindablePoint } from '../shaders/bindPoints';
import type { WgslModule } from '../shaders/WgslModule';
import { Flow } from '../flows/Flow';
import { FlowWork, type WorkContext, type WorkPart } from '../flows/FlowWork';
import type { BoundFlow, TransitionContext } from '../flows/FlowBinding';
import type { FlowContext } from '../flows/FlowRegistry';
import type { FlowTransitions } from '../flows/FlowTransitions';
import {
    slot,
    type EntitiesSlot,
    type PoolsSlot,
    type ResourceType,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../flows/slots';
import { use, type FrameAccess } from '../flows/frameAccess';
import type { SubstepSolver } from '../flows/Substeps';
import { GEOMETRY_ROUNDS } from './geometryRounds';
import { orderGraphs, type GraphOrder } from './graphOrder';
import {
    consultedChanged,
    VIEW_TAG,
    movedByCpu,
    movedByGpu,
    queriedEntities,
    runtimeValue,
    subjectsOf,
    type QueryEnvironment,
} from './queryRuntime';
import type { EntityId } from '../world/EntityId';
import { compileSetGraph, type PlannedSet, type SetGraphPlan } from './compileSetGraph';
import { SetCountSchema, SET_COUNT_DISPATCH_OFFSET } from './SetCountSchema';
import { SetGraph } from './SetGraph';
import type { SetBuffer, SetNodeContext, SetNodeInstance } from './SetNode';

/** Opções de `GraphFlow`. */
export interface GraphFlowOptions {
    /**
     * Tipo do Resource alvo na entidade (ex.: a `GraphGeometry` que o nó de saída escreve) e os descritores dele que o
     * grafo escreve (posse da GPU).
     */
    readonly target?: ResourceType;
    readonly owns?: readonly string[];
    /**
     * Os descritores do alvo que vivem em pool (spec 049: os atributos por vértice da `GraphGeometry`), pelo id, com a
     * chave do pool: o nó de saída escreve neles a partir do primeiro slot da entidade (`targetPool`).
     */
    readonly pools?: Readonly<Record<string, string>>;
    /**
     * Resources de outras entidades que o grafo escreve por faixa de pool (spec 049: as instâncias das peças,
     * `InstanceRange`): o tipo, o descritor que o grafo possui e a chave do pool dele. Os nós os acham pela entidade
     * dona (`SetNodeContext.resources`) e escrevem na faixa (`SetNodeContext.poolRange`).
     */
    readonly ranges?: readonly {
        readonly type: ResourceType;
        readonly descId: string;
        readonly poolKey: string;
    }[];
    /**
     * Os acessos ao dado do quadro que os nós do grafo fazem fora dos próprios buffers (spec 049: os nós de regra que
     * leem a cena — a imagem virtual escreve os pedidos de página; a consulta lê a estrutura de raios do quadro
     * anterior): declarados à mão, como em qualquer estágio, para a ordem do quadro.
     */
    readonly uses?: readonly FrameAccess[];
    /**
     * Os eventos que fazem reler os grafos cujas regras leem algo fora dele (spec 049): o nome do evento e a marca dos
     * nós de regra que o evento invalida — a imagem virtual ganha páginas e o grafo que a amostra roda de novo.
     */
    /**
     * O estágio escreve depois destes (os `type`): o estágio de consulta escreve os mesmos dados do `GraphFlow`, que é o
     * dono deles (a posse é de um conjunto só), na sequência declarada. Com `writesAfter`, o estágio não declara posse.
     */
    readonly writesAfter?: readonly string[];
    /** A cena que os nós de consulta de outra geometria precisam (spec 049): a matriz de mundo do dono e os registros. */
    readonly query?: {
        readonly owner: { readonly type: ResourceType; readonly descId: string };
        readonly records: string;
        /** O descritor da geometria consultada que o produtor dela anuncia quando a grava (`produced`). */
        readonly produced: string;
        /** O descritor da estrutura que a consulta lê, anunciado quando ela é refeita. */
        readonly structure: string;
        /** A transformação das entidades (o schema do pool da intenção e o Resource): mudou, o grafo que consulta roda. */
        readonly moves: {
            readonly type: ResourceType;
            readonly descId: string;
            readonly schema: Schema;
        };
    };
    /**
     * O referencial da estrutura de raios para os nós que a consultam (spec 049): a marca dos nós, o ponto do referencial
     * (o pronto é o da câmera ativa), o módulo do referencial sem câmera e o schema da câmera. Sem câmera na cena, os
     * grafos com a marca usam o referencial da origem, como a estrutura de raios.
     */
    readonly reference?: {
        readonly tag: string;
        readonly point: BindablePoint;
        readonly origin: WgslModule;
        readonly camera: Schema;
        /** O schema da estrutura de raios que a consulta lê (sem ela na cena, o aviso `graphQueryUnavailable`). */
        readonly scene: Schema;
    };
    readonly refreshOn?: readonly {
        readonly event: 'virtualTextureResident';
        readonly tag: string;
    }[];
}

/** Slots do `GraphFlow`. */
export interface GraphFlowSlots extends SlotMap {
    /** Entidades com grafo de conjunto. */
    readonly graphs: EntitiesSlot;
    /** O espaço de trabalho: conjuntos, registros de contagem e uniforms de cada grafo (spec 039). */
    readonly work: WorkSlot<GraphWork>;
    /** Os pools dos descritores do alvo escritos pelo grafo (os que existirem). */
    readonly pools: PoolsSlot;
    /** A câmera ativa, se há (o referencial da estrutura de raios). */
    readonly camera?: SingletonSlot<true>;
}

/** Resource de trabalho do `GraphFlow` (spec 039). */
class GraphWork extends FlowWork {
    static readonly schema = new StructSchema('GraphWork', {});
}

type Ctx = TransitionContext<GraphFlowSlots>;
type State = 'idle';

/** Um grafo na cena: o plano, os conjuntos, os registros de contagem, as instâncias e a memória do resultado. */
interface Running {
    readonly entity: EntityId;
    readonly graph: SetGraph;
    readonly target: Resource | undefined;
    /** Os Resources da entidade dona do grafo (as peças das cópias, spec 049). */
    readonly resources: readonly Resource[];
    /** Prefixo dos ids dos descritores do grafo no trabalho. */
    readonly disc: string;
    /** Os descritores do grafo no trabalho (conjuntos, contagens, uniforms). */
    readonly part: WorkPart;
    revision: number;
    plan: SetGraphPlan;
    counts: IndirectBufferSpec;
    sets: Map<string, StorageBufferSpec>;
    /** Uniforms dos grafos de ponto fundidos, por `nó.porta`. */
    points: Map<string, UniformBufferSpec>;
    instances: SetNodeInstance[];
    /** Precisa ser refeito. */
    stale: boolean;
    /**
     * Onde a gravação está (spec 050): o passo da ordem de gravação e, numa repetição com teto por quadro, as voltas
     * já gravadas. Volta ao começo quando o grafo termina ou quando um valor muda.
     */
    cursor: { step: number; iteration: number };
    /** Gravado neste quadro (fica limpo quando o quadro é enviado). */
    recorded: boolean;
    /** A leitura das contagens (capacidade excedida) está pedida ou em espera. */
    checking: boolean;
    /** Quem compila em segundo plano nesta execução (os kernels dos nós). */
    tracked: { ready(): boolean }[];
    /** Algum parâmetro de execução ainda não pôde ser resolvido (a geometria consultada não existe ainda). */
    waiting: boolean;
    /** Os objetos da cena que as regras do grafo consultam (os `subject` dos nós de ponto). */
    queries: Resource[];
    /** Alguma regra lê a vista ativa (spec 050): o grafo roda de novo quando a câmera ou o dono se movem. */
    viewer: boolean;
    /** O último excesso avisado (`chave:pedido;…`): o mesmo excesso não avisa de novo. */
    warned: string;
    /**
     * Algum nó do grafo pediu um pool (os atributos do alvo, a faixa de uma peça das cópias): só estes grafos são
     * refeitos quando um pool é recriado ou uma faixa entra ou sai.
     */
    pooled: boolean;
    /** O grafo lê a vista e foi montado sem câmera ativa: a origem no lugar do referencial (`viewsOrigin`). */
    origin: boolean;
    /**
     * Os parâmetros que o motor preencheu na última escrita (os slots do dono e da geometria consultada nos pools):
     * quando um pool muda, o grafo só roda de novo se algum deles mudou.
     */
    runtime: string;
}

/**
 * Quadros entre as leituras das contagens de um grafo refeito a cada quadro (spec 049, FR-028): o aviso de capacidade
 * excedida é diagnóstico, e a leitura de volta custa uma cópia pequena.
 */
export const GRAPH_CAPACITY_CHECK_FRAMES = 300;

/** Quadros entre as tentativas de um grafo que espera a geometria que consulta. */
const RETRY_FRAMES = 10;

/** Todos os programas desta execução do grafo estão compilados (a compilação é em segundo plano). */
function isCompiled(r: Running): boolean {
    return r.tracked.every((t) => t.ready());
}

/** O módulo `root` tem `target` na árvore de dependências. */
function requiresModule(root: WgslModule, target: WgslModule): boolean {
    const seen = new Set<WgslModule>();
    const walk = (m: WgslModule): boolean => {
        if (m === target) return true;
        if (seen.has(m)) return false;
        seen.add(m);
        return m.requires.some(walk);
    };
    return walk(root);
}

/** As voltas e o teto por quadro da repetição que o nó `end` fecha. */
function repeatsOf(r: Running, end: number): { times: number; perFrame: number } {
    const declared = r.instances[end]!.repeats?.() ?? { times: 1, perFrame: 0 };
    return {
        times: Math.max(1, Math.floor(declared.times)),
        perFrame: Math.max(0, Math.floor(declared.perFrame)),
    };
}

/**
 * A gravação de `r` termina neste quadro (spec 050)? Não, se a repetição em que ela está (ou uma adiante) tem mais
 * voltas a fazer que o teto por quadro dela.
 */
function finishes(r: Running): boolean {
    const steps = r.plan.schedule;
    for (let k = r.cursor.step; k < steps.length; k++) {
        const step = steps[k]!;
        if (step.kind !== 'repeat') continue;
        const { times, perFrame } = repeatsOf(r, step.end);
        const done = k === r.cursor.step ? r.cursor.iteration : 0;
        if (perFrame > 0 && times - done > perFrame) return false;
    }
    return true;
}

/** O grafo `r` grava o resultado neste quadro: desatualizado, compilado e com a gravação terminando nele. */
function writes(r: Running): boolean {
    return r.stale && isCompiled(r) && finishes(r);
}

/**
 * Grava os nós de `r` pela ordem de gravação, a partir de onde ela parou (spec 050). Numa repetição: o nó que abre uma
 * vez; em cada volta, os nós do trecho — e, a partir da segunda, antes deles o resultado da anterior levado à entrada
 * do trecho; no fim, o nó que fecha. Com teto por quadro, para ao atingi-lo e devolve `false`: o resto fica para o
 * quadro seguinte e nada do que vem depois da repetição é gravado até lá.
 */
function recordSchedule(frame: Frame, r: Running): boolean {
    const steps = r.plan.schedule;
    while (r.cursor.step < steps.length) {
        const step = steps[r.cursor.step]!;
        if (step.kind === 'node') {
            r.instances[step.node]!.record(frame);
            r.cursor.step++;
            continue;
        }
        const end = r.instances[step.end]!;
        const { times, perFrame } = repeatsOf(r, step.end);
        if (r.cursor.iteration === 0) r.instances[step.begin]!.record(frame);
        const stop = perFrame > 0 ? Math.min(times, r.cursor.iteration + perFrame) : times;
        for (let k = r.cursor.iteration; k < stop; k++) {
            if (k > 0) end.feedback?.(frame);
            for (const b of step.body) r.instances[b]!.record(frame);
        }
        r.cursor.iteration = stop;
        if (stop < times) return false;
        end.record(frame);
        r.cursor = { step: r.cursor.step + 1, iteration: 0 };
    }
    r.cursor = { step: 0, iteration: 0 };
    return true;
}

/** As faixas de instâncias das peças: gravadas neste quadro se algum grafo do estágio roda (spec 049). */
function announceRanges(
    running: ReadonlyMap<EntityId, Running>,
    ranges: NonNullable<GraphFlowOptions['ranges']>,
    c: Ctx,
): void {
    let any = false;
    for (const r of running.values()) any ||= writes(r);
    const slots = c.bound.slots as unknown as Record<
        string,
        { readonly entries: readonly { readonly resources: readonly Resource[] }[] } | undefined
    >;
    ranges.forEach((x, k) => {
        for (const entry of slots[`range${k}`]?.entries ?? []) {
            const resource = entry.resources.find((r) => r instanceof x.type);
            if (resource?.getDescriptors().some((d) => d.id === x.descId) === true)
                c.produced(resource, x.descId, any);
        }
    });
}

/**
 * O que o grafo `r` consulta foi gravado neste quadro: ele roda de novo com os valores dos nós regravados — o campo em
 * grade que só refaz o nível que mudou de lugar refaz todos (spec 050: o relevo que lê a rede de água).
 */
function refreshConsulting(r: Running, env: QueryEnvironment): void {
    if (r.queries.length === 0 || !consultedChanged(r.queries, env)) return;
    for (const instance of r.instances) instance.update();
    r.stale = true;
}

/** Anuncia o que os nós de saída de `r` gravam fora do alvo do grafo, no quadro em que a gravação dele termina. */
function announceOutputs(r: Running, c: Ctx): void {
    const wrote = writes(r);
    for (const instance of r.instances)
        for (const out of instance.produces?.() ?? []) c.produced(out.resource, out.descId, wrote);
}

/** Os grafos cujo dono ou consultado teve a transformação escrita pela CPU rodam de novo (spec 049). */
function markMoved(
    running: ReadonlyMap<EntityId, Running>,
    poolKey: string,
    ranges: readonly (readonly [number, number])[],
    env: QueryEnvironment,
    camera: Resource | undefined,
): void {
    for (const r of running.values()) {
        const watched = watchedBy(r, camera);
        if (watched !== undefined && movedByCpu(watched, r.entity, poolKey, ranges, env))
            r.stale = true;
    }
}

/**
 * Os objetos cuja transformação faz o grafo `r` rodar de novo (com a do dono): os que ele consulta e, se lê a vista, a
 * câmera ativa. `undefined`: o grafo não depende de transformação nenhuma.
 */
function watchedBy(r: Running, camera: Resource | undefined): readonly Resource[] | undefined {
    if (r.viewer) return camera === undefined ? r.queries : [...r.queries, camera];
    return r.queries.length > 0 ? r.queries : undefined;
}

/** O grafo `r` roda de novo neste quadro pelo que lê da cena (spec 049, spec 050)? */
function sceneChanged(r: Running, camera: Resource | undefined, env: QueryEnvironment): boolean {
    const watched = watchedBy(r, camera);
    if (watched === undefined) return false;
    return (
        (r.queries.length > 0 && consultedChanged(r.queries, env))
        || movedByGpu(watched, r.entity, env)
    );
}

/** A ordem de execução dos grafos (o consultado antes) e os grafos de um ciclo (spec 049, FR-023). */
function sequenceOf(
    running: ReadonlyMap<EntityId, Running>,
    world: QueryEnvironment['world'],
): GraphOrder {
    const reads = new Map<EntityId, EntityId[]>();
    for (const [id, r] of running) reads.set(id, queriedEntities(r.queries, world));
    return orderGraphs(reads);
}

/**
 * Grafo de nós de conjunto compilado num Flow (spec 031, R10, FR-017–FR-020): para cada entidade com `SetGraph`, o
 * plano (`compileSetGraph`), os conjuntos intermediários e os registros `SetCount` (descritores do Resource de trabalho,
 * alocados pela C2 — spec 039), as
 * contagens conhecidas na CPU já com os argumentos de despacho e de desenho, os uniforms dos grafos de ponto fundidos e
 * a instância de cada nó. `dispatch` grava os nós em ordem topológica **só quando o grafo está desatualizado** — ao
 * entrar, com valores novos (`poolWritten` do registro do `SetGraph`), com topologia nova (revisão) ou, com nó
 * dependente do tempo, a cada quadro; `frameRecorded` o deixa limpo (FR-020: nada refeito com a cena parada). Nada é
 * lido de volta: contagens decididas na GPU seguem por despacho e desenho indiretos (FR-019).
 */
export class GraphFlow extends Flow<GraphFlowSlots, State> {
    readonly type: string = 'GraphFlow';
    readonly slots: GraphFlowSlots;
    override readonly listens: Flow['listens'];
    override readonly uses: readonly FrameAccess[];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<State, Ctx>;

    private readonly core: EngineCore;
    private readonly resources: ResourceDirectory;
    private readonly work: WorkContext;
    private readonly target: ResourceType | undefined;
    private readonly rangeOptions: NonNullable<GraphFlowOptions['ranges']>;
    private readonly targetPools: Readonly<Record<string, string>>;
    /** Os pools dos descritores do alvo, como estão ligados agora (pela chave). */
    private bound: BoundFlow<GraphFlowSlots>['slots']['pools'] | undefined;
    private readonly events: FlowContext['events'];
    protected readonly running = new Map<EntityId, Running>();
    private readonly stopListening: (() => void)[] = [];
    private readonly environment: QueryEnvironment;
    /** A ordem de execução dos grafos (o consultado antes) e os do ciclo, que não rodam. */
    protected sequence: readonly EntityId[] = [];
    /** O nível de cada grafo na ordem (as rodadas do estágio de consulta). */
    protected levels: ReadonlyMap<EntityId, number> = new Map();
    private blocked = new Set<EntityId>();
    private cycleKey = '';
    private readonly reference: GraphFlowOptions['reference'];
    /** A câmera ativa (o Resource do slot), para os grafos que leem a vista. */
    private camera: Resource | undefined;
    /** O estágio escreve depois do dono dos dados (o de consulta). */
    private readonly late: boolean;
    private hasCamera = true;
    /** Os grafos já avisados de que a cena não tem a estrutura de raios. */
    private readonly warnedScene = new Set<EntityId>();

    constructor(ctx: FlowContext, options: GraphFlowOptions = {}) {
        super();
        this.core = ctx.core;
        this.resources = ctx.resources;
        this.events = ctx.events;
        this.target = options.target;
        this.rangeOptions = options.ranges ?? [];
        // O grafo escreve nos pools só as faixas das entidades dele (os atributos do alvo, a intenção das cópias): a escrita
        // é de alcance `entities` — não se sobrepõe à dos outros estágios que escrevem as deles no mesmo pool (a pose dos
        // corpos, o personagem), e não pede sequência com eles.
        this.uses = [
            ...(options.uses ?? []),
            ...[
                ...new Set([
                    ...Object.values(options.pools ?? {}),
                    ...(options.ranges ?? []).map((x) => x.poolKey),
                ]),
            ].map((key) =>
                use.pool(key, {
                    access: 'write',
                    scope: 'entities',
                    ...(options.writesAfter === undefined ? {} : { after: options.writesAfter }),
                }),
            ),
        ];
        this.reference = options.reference;
        this.late = options.writesAfter !== undefined;
        // O estágio dos grafos que consultam a cena ouve também a transformação das entidades (o consultado que anda).
        this.listens =
            options.query === undefined || options.writesAfter === undefined
                ? [SetGraph.schema]
                : [SetGraph.schema, options.query.moves.schema];
        this.environment = {
            world: ctx.world,
            resources: ctx.resources,
            owner: options.query?.owner,
            records: options.query?.records,
            moves: options.query?.moves,
            changes:
                options.query === undefined || options.reference === undefined
                    ? undefined
                    : {
                          subject: options.query.produced,
                          scene: {
                              schema: options.reference.scene,
                              descId: options.query.structure,
                          },
                      },
            ranges: (options.ranges ?? []).map(({ type, descId }) => ({ type, descId })),
        };
        // O que as regras leem fora do grafo muda por evento: os grafos que o leem são relidos (spec 049).
        for (const { event, tag } of options.refreshOn ?? [])
            this.stopListening.push(
                ctx.events.on(event, () => {
                    for (const r of this.running.values()) if (r.plan.tags.has(tag)) r.stale = true;
                }),
            );
        this.targetPools = options.pools ?? {};
        const work = new GraphWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            graphs: slot.entities({
                all: [SetGraph],
                ...(options.target !== undefined
                && options.owns !== undefined
                && options.writesAfter === undefined
                    ? { owns: options.owns.map((d) => [options.target!, d] as const) }
                    : {}),
            }),
            work: slot.work(() => work),
            ...(options.reference === undefined
                ? {}
                : { camera: slot.singleton(options.reference.camera, { optional: true }) }),
            // As faixas de instâncias das peças (outras entidades): o grafo escreve nelas — a posse da GPU.
            ...Object.fromEntries(
                (options.ranges ?? []).map((x, k) => [
                    `range${k}`,
                    slot.entities({
                        all: [x.type],
                        ...(options.writesAfter === undefined
                            ? { owns: [[x.type, x.descId] as const] }
                            : {}),
                    }),
                ]),
            ),
            pools: slot.pools(
                [
                    ...Object.values(this.targetPools),
                    ...(options.ranges ?? []).map((x) => x.poolKey),
                ],
                // O grafo escreve a intenção das instâncias no pool `Transform` antes da pose dos corpos (o solver declara).
                { access: 'write' },
            ),
        };
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.bound = c.bound.slots.pools;
                        this.hasCamera =
                            c.bound.slots.camera !== undefined || this.reference === undefined;
                        this.camera = c.bound.slots.camera?.resource;
                        this.track(
                            c.bound.slots.graphs.entries.map((e) => e.entityId),
                            [],
                            c,
                        );
                    },
                },
                entitiesChanged: {
                    to: 'idle',
                    run: (e, c) => {
                        this.bound = c.bound.slots.pools;
                        if (e.type !== 'entitiesChanged') return;
                        // Uma peça com faixa de instâncias entrou ou saiu: os grafos escrevem na faixa dela.
                        if (e.slot.startsWith('range')) this.rebindPools(c);
                        else this.track(e.added, e.removed, c);
                    },
                },
                poolWritten: {
                    to: 'idle',
                    run: (e, c) => {
                        // A transformação de um consultado (ou do dono) escrita pela CPU: os grafos que o consultam rodam.
                        if (e.type === 'poolWritten' && e.schema !== SetGraph.schema) {
                            markMoved(
                                this.running,
                                e.poolKey,
                                e.ranges,
                                this.environment,
                                this.camera,
                            );
                            return;
                        }
                        this.refresh();
                        // Os grafos que passaram a ser deste estágio entram (os que já rodam ficam como estão).
                        this.track(
                            c.bound.slots.graphs.entries.map((e) => e.entityId),
                            [],
                            c,
                        );
                    },
                },
                resourceReady: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        for (const r of this.running.values()) {
                            if (r.plan.animated) r.stale = true;
                            // O que o grafo consulta foi gravado neste quadro: ele roda de novo, depois (spec 049).
                            refreshConsulting(r, this.environment);
                            if (sceneChanged(r, this.camera, this.environment)) r.stale = true;
                            // O que os nós de saída gravam fora do alvo (spec 050: a rede de água), no quadro em que
                            // a gravação termina.
                            announceOutputs(r, c);
                            // Quem lê a geometria escrita (a estrutura de raios, spec 033) a refaz nos quadros em que
                            // o grafo a escreve.
                            if (
                                r.target?.getDescriptors().some((d) => d.id === 'vertices') === true
                            )
                                c.produced(r.target, 'vertices', writes(r));
                        }
                        // O estágio de consulta anuncia a intenção das cópias que os grafos dele gravam neste quadro: a rodada
                        // da composição só roda com ela (spec 049).
                        if (this.late) announceRanges(this.running, this.rangeOptions, c);
                    },
                },
                frameRecorded: {
                    to: 'idle',
                    run: (_e, c) => {
                        for (const r of this.running.values()) {
                            if (!r.recorded) continue;
                            r.recorded = false;
                            r.stale = r.plan.animated;
                            // As contagens decididas na GPU, lidas com atraso (spec 049, FR-028): passou da capacidade?
                            const watched =
                                r.plan.sets.some((s) => s.count === 'gpu')
                                || r.instances.some((i) => (i.limits?.().length ?? 0) > 0);
                            if (r.checking || !watched) continue;
                            r.checking = true;
                            c.read(this.work.work, `${r.disc}:counts`, r.entity);
                        }
                    },
                },
                readDelivered: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type !== 'readDelivered') return;
                        const r = this.running.get(e.tag as EntityId);
                        if (r === undefined || e.descId !== `${r.disc}:counts`) return;
                        this.reportCapacity(r, e.record);
                        // O grafo refeito a cada quadro confere de novo depois da espera; o parado, na próxima execução.
                        if (r.plan.animated) c.timer(GRAPH_CAPACITY_CHECK_FRAMES);
                        else r.checking = false;
                    },
                },
                timerElapsed: {
                    to: 'idle',
                    run: (_e, c) => {
                        for (const r of this.running.values()) {
                            r.checking = false;
                            // A geometria consultada ainda não existia: tenta de novo até ela aparecer (spec 049).
                            if (r.waiting) this.retry(r);
                        }
                        this.armRetry(c);
                    },
                },
                // Sem entidades o slot some (o Flow volta a esperar): libera tudo; `slotsResolved` refaz.
                slotLost: {
                    to: 'idle',
                    run: () => {
                        for (const r of this.running.values()) this.release(r);
                        this.running.clear();
                    },
                },
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                // Um pool do alvo apareceu, sumiu ou foi recriado (spec 049): os grafos que escrevem nele são refeitos
                // com o buffer e o slot de agora.
                slotChanged: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.rebindPools(c);
                    },
                },
                poolReallocated: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.rebindPools(c);
                    },
                },
            },
        };
    }

    /** Enquanto algum grafo espera a geometria que consulta, volta a tentar depois de `RETRY_FRAMES` quadros. */
    private armRetry(c: Ctx): void {
        if ([...this.running.values()].some((r) => r.waiting)) c.timer(RETRY_FRAMES);
    }

    /** A consulta lê a estrutura de raios: sem ela na cena, avisa (uma vez por grafo) em vez de não achar nada calada. */
    private warnWithoutScene(id: EntityId): void {
        const scene = this.reference?.scene;
        if (scene === undefined || this.environment.world.queryBySchema(scene).length > 0) return;
        if (this.warnedScene.has(id)) return;
        this.warnedScene.add(id);
        this.events.emit('graphQueryUnavailable', {
            entityId: id,
            message: `O grafo da entidade ${id} consulta outra geometria, e a cena não tem a estrutura de raios (RayScene) que a consulta lê: insira um RayScene.`,
        });
    }

    /** O módulo da regra com o referencial da estrutura de raios certo: sem câmera, o da origem (spec 049). */
    private referenceOf(module: WgslModule, r: Running): WgslModule {
        const reference = this.reference;
        if (reference === undefined || this.hasCamera || !r.plan.tags.has(reference.tag))
            return module;
        // Só a regra que lê o referencial o tem na árvore (as outras regras do mesmo grafo ficam como estão).
        if (!requiresModule(module, reference.point.ready)) return module;
        return bindPoints(module, new Map([[reference.point, reference.origin]]));
    }

    /**
     * O grafo é deste estágio? O `GraphFlow` roda os que não consultam a cena; o `GraphQueryFlow`, os que consultam
     * (depois de a estrutura de raios do quadro ter o que eles leem).
     */
    protected belongs(graph: SetGraph): boolean {
        return !graph.late;
    }

    /** Avisa que as rodadas não foram intercaladas (o estágio de consulta, fora do grupo). */
    protected announce(message: string): void {
        this.events.emit('graphRoundsSequential', { message });
    }

    /** Grava o grafo `r` se ele está desatualizado e com os programas compilados. */
    protected record(frame: Frame, r: Running): void {
        // Editada a estrutura, o resultado anterior segue valendo até compilarem os programas novos (spec 049).
        if (!r.stale || !isCompiled(r)) return;
        // Com uma repetição de teto por quadro ainda em curso, o grafo segue desatualizado e continua no próximo.
        r.recorded = recordSchedule(frame, r);
    }

    /** Os parâmetros de execução de novo (a geometria consultada pode ter entrado) e a ordem dos grafos. */
    private retry(r: Running): void {
        this.writeInputs(r);
        this.reorder();
        r.stale = true;
    }

    /** Grafos desatualizados: grava os nós em ordem topológica. */
    dispatch(frame: Frame, _bound: BoundFlow<GraphFlowSlots>): void {
        for (const id of this.sequence) {
            const r = this.running.get(id);
            if (r !== undefined) this.record(frame, r);
        }
    }

    /**
     * Onde estão as contagens dos conjuntos do grafo da entidade `id` (N3): o Resource e o descritor dos registros
     * `SetCount` e, por conjunto, o registro e a capacidade. As contagens decididas na GPU não voltam à CPU sozinhas; quem
     * quer conferir se um conjunto passou da capacidade lê os registros sob pedido —
     * `resourceSystem.read(resource, descriptor)` devolve `count` e `dropped` (os descartados) por registro.
     */
    countsOf(id: EntityId):
        | {
              readonly resource: Resource;
              readonly descriptor: string;
              readonly sets: readonly { key: string; slot: number; capacity: number }[];
          }
        | undefined {
        const r = this.running.get(id);
        if (r === undefined) return undefined;
        return {
            resource: this.work.work,
            descriptor: `${r.disc}:counts`,
            sets: r.plan.sets.map((s) => ({ key: s.key, slot: s.slot, capacity: s.capacity })),
        };
    }

    /** Grafo da entidade `id` está desatualizado (para testes e depuração). */
    isStale(id: EntityId): boolean | undefined {
        return this.running.get(id)?.stale;
    }

    override dispose(): void {
        for (const stop of this.stopListening) stop();
        for (const r of this.running.values()) this.release(r);
        this.running.clear();
    }

    private track(added: readonly EntityId[], removed: readonly EntityId[], ctx: Ctx): void {
        for (const id of removed) {
            const r = this.running.get(id);
            if (r === undefined) continue;
            this.release(r);
            this.running.delete(id);
        }
        for (const id of added) {
            const entry = ctx.bound.slots.graphs.entry(id);
            if (entry === undefined || this.running.has(id)) continue;
            const graph = entry.get(SetGraph);
            if (!this.belongs(graph)) continue;
            const target =
                this.target === undefined
                    ? undefined
                    : entry.resources.find((r) => r instanceof this.target!);
            this.running.set(id, this.build(id, graph, target, entry.resources));
        }
        this.reorder();
        this.armRetry(ctx);
    }

    /**
     * A ordem dos grafos (spec 049, FR-023): quem consulta a geometria de outro grafo vem depois dele; um ciclo é
     * recusado — avisa uma vez e os grafos dele não rodam.
     */
    private reorder(): void {
        const { order, cycle, levels } = sequenceOf(this.running, this.environment.world);
        this.sequence = order;
        this.levels = levels;
        this.blocked = new Set(cycle);
        const key = cycle.join();
        if (key === this.cycleKey) return;
        this.cycleKey = key;
        if (cycle.length > 0)
            this.events.emit('graphCycle', {
                entities: cycle,
                message: `Grafos de geometria que se consultam em ciclo: ${[...cycle, cycle[0]!].join(' → ')}. Nenhum pode vir primeiro; eles não rodam.`,
            });
    }

    /** Avisa (uma vez por excesso) os conjuntos que pediram mais do que a capacidade, pelas contagens lidas. */
    private reportCapacity(r: Running, record: Record<string, unknown> | undefined): void {
        const dropped = record?.dropped as ArrayLike<number> | undefined;
        const counts = record?.count as ArrayLike<number> | undefined;
        if (dropped === undefined || counts === undefined) return;
        const seen = new Set<number>();
        const sets: { key: string; capacity: number; requested: number }[] = [];
        for (const s of r.plan.sets) {
            // Um registro por contagem: os conjuntos que partilham a contagem de outro não repetem o aviso.
            if (s.count !== 'gpu' || seen.has(s.slot)) continue;
            seen.add(s.slot);
            const lost = dropped[s.slot] ?? 0;
            if (lost > 0)
                sets.push({
                    key: s.key,
                    capacity: s.capacity,
                    requested: (counts[s.slot] ?? 0) + lost,
                });
        }
        // Os tetos dos nós (a saída no alvo): a contagem que chegou ao nó contra a capacidade que ele grava.
        r.instances.forEach((instance, k) => {
            for (const limit of instance.limits?.() ?? []) {
                const requested = (counts[limit.slot] ?? 0) + (dropped[limit.slot] ?? 0);
                if (requested > limit.capacity)
                    sets.push({
                        key: `${r.plan.nodes[k]!.id}.${limit.name}`,
                        capacity: limit.capacity,
                        requested,
                    });
            }
        });
        const signature = sets.map((s) => `${s.key}:${s.requested}`).join(';');
        if (signature === r.warned) return;
        r.warned = signature;
        if (sets.length > 0)
            this.events.emit('graphCapacityExceeded', { entityId: r.entity, sets });
    }

    /**
     * Um pool mudou (recriado, um slot ou uma faixa que entrou ou saiu) ou a câmera ativa entrou ou saiu. São refeitos,
     * com o que está ligado agora, só os grafos que dependem disso na construção: os que escrevem num pool (os atributos
     * do alvo, as faixas das peças das cópias: o buffer e o slot ficam nos nós) e os que leem a vista e foram montados
     * com o outro referencial (sem câmera, a regra da vista é montada com a origem no lugar dela). Os outros ficam com
     * os buffers e os nós: os parâmetros que o motor preenche (os slots do dono e da geometria consultada nos pools)
     * são escritos de novo, e o grafo roda outra vez só se algum mudou. Refazer todos recriava os buffers de cada grafo
     * na capacidade inteira e recalculava tudo a cada pool recriado da cena — numa cena com capim realizado por grafo,
     * 0,65 GB criados e destruídos a cada vez que a arena dos pools crescia.
     */
    private rebindPools(ctx: Ctx): void {
        this.bound = ctx.bound.slots.pools;
        this.hasCamera = ctx.bound.slots.camera !== undefined || this.reference === undefined;
        this.camera = ctx.bound.slots.camera?.resource;
        let waiting = false;
        for (const [id, r] of this.running) {
            if (r.pooled || r.origin !== this.viewsOrigin(r.plan)) {
                this.release(r);
                this.running.set(id, this.build(id, r.graph, r.target, r.resources));
                continue;
            }
            const before = r.runtime;
            this.writeInputs(r);
            waiting ||= r.waiting;
            if (r.runtime === before) continue;
            r.stale = true;
            r.cursor = { step: 0, iteration: 0 };
        }
        if (waiting) this.armRetry(ctx);
    }

    /**
     * O grafo de plano `plan` lê a vista sem câmera ativa: a regra dele é montada com a origem no lugar do referencial
     * (`referenceOf`), e o grafo é refeito quando a câmera entra.
     */
    private viewsOrigin(plan: Running['plan']): boolean {
        return this.reference !== undefined && !this.hasCamera && plan.tags.has(this.reference.tag);
    }

    /** Valores ou topologia mudaram: recria o que mudou e marca para refazer. */
    private refresh(): void {
        for (const [id, r] of this.running) {
            // O grafo passou a consultar a cena (ou deixou de): ele é do outro estágio.
            if (!this.belongs(r.graph)) {
                this.release(r);
                this.running.delete(id);
                continue;
            }
            if (r.graph.revision !== r.revision) {
                this.release(r);
                this.running.set(id, this.build(id, r.graph, r.target, r.resources));
                continue;
            }
            const plan = compileSetGraph(r.graph.graph, (n) => r.graph.valuesOf(n));
            if (!samePlan(plan, r.plan)) {
                this.release(r);
                this.running.set(id, this.build(id, r.graph, r.target, r.resources));
                continue;
            }
            this.writeInputs(r);
            for (const instance of r.instances) instance.update();
            r.stale = true;
            // Um valor novo no meio de uma repetição em curso: ela recomeça.
            r.cursor = { step: 0, iteration: 0 };
        }
    }

    private build(
        id: EntityId,
        graph: SetGraph,
        target: Resource | undefined,
        resources: readonly Resource[],
    ): Running {
        const plan = compileSetGraph(graph.graph, (n) => graph.valuesOf(n));
        const disc = `graph:${id}:${graph.revision}`;
        // Os conjuntos, os registros de contagem e os uniforms dos grafos de ponto: descritores do trabalho.
        const descriptors: GPUDescriptor[] = [
            {
                id: `${disc}:counts`,
                role: 'indirect',
                schema: SetCountSchema,
                upload: 'never',
                count: Math.max(1, plan.slots),
            },
            ...plan.sets.map(
                (s): GPUDescriptor => ({
                    id: `${disc}:${s.key}`,
                    role: 'storage-rw',
                    schema: s.schema,
                    upload: 'never',
                    count: Math.max(1, s.capacity),
                }),
            ),
            ...plan.nodes.flatMap((node) =>
                [...node.points].map(
                    ([port, p]): GPUDescriptor => ({
                        id: `${disc}:${node.id}.${port}:params`,
                        role: 'uniform',
                        schema: p.schema,
                        upload: 'never',
                    }),
                ),
            ),
        ];
        const part: WorkPart = { descriptors: () => descriptors };
        this.work.work.use(part);
        const own = <B>(descId: string): B => this.resources.bufferOf(this.work.work, descId) as B;
        const counts = own<IndirectBufferSpec>(`${disc}:counts`);
        const sets = new Map<string, StorageBufferSpec>(
            plan.sets.map((s) => [s.key, own<StorageBufferSpec>(`${disc}:${s.key}`)]),
        );
        const points = new Map<string, UniformBufferSpec>();
        for (const node of plan.nodes)
            for (const port of node.points.keys())
                points.set(
                    `${node.id}.${port}`,
                    own<UniformBufferSpec>(`${disc}:${node.id}.${port}:params`),
                );
        const r: Running = {
            entity: id,
            graph,
            target,
            resources,
            disc,
            part,
            revision: graph.revision,
            plan,
            counts,
            sets,
            points,
            instances: [],
            stale: true,
            cursor: { step: 0, iteration: 0 },
            recorded: false,
            checking: false,
            tracked: [],
            waiting: false,
            queries: subjectsOf(
                plan.nodes.flatMap((n) => [...n.points.values()].map((p) => p.graph)),
            ),
            viewer: plan.tags.has(VIEW_TAG),
            warned: '',
            pooled: false,
            origin: this.viewsOrigin(plan),
            runtime: '',
        };
        this.writeInputs(r);
        // Os nós que pediram o alvo sem a entidade o ter (N2): a saída não grava nada — avisa; quando o alvo entra
        // (`World.attach`), a entidade troca de entrada no slot e o grafo é refeito com ele.
        const missing: string[] = [];
        r.instances = plan.nodes.map((node) =>
            node.definition.create(this.nodeContext(r, node.id, disc, missing)),
        );
        for (const instance of r.instances) instance.update();
        if (r.queries.length > 0) this.warnWithoutScene(id);
        if (missing.length > 0 && this.target !== undefined)
            this.events.emit('graphTargetMissing', {
                entityId: id,
                nodes: [...new Set(missing)],
                target: this.target.name,
            });
        return r;
    }

    /** Contexto de um nó: conjuntos, contagens, grafos de ponto fundidos, valores e o alvo. */
    private nodeContext(
        r: Running,
        nodeId: string,
        disc: string,
        missing: string[],
    ): SetNodeContext {
        const node = r.plan.nodes.find((n) => n.id === nodeId)!;
        const setBuffer = (s: PlannedSet | undefined, what: string): SetBuffer => {
            if (s === undefined)
                throw new Error(`GraphFlow: '${nodeId}' não tem o conjunto ${what}.`);
            return { buffer: r.sets.get(s.key)!, capacity: s.capacity, slot: s.slot };
        };
        return {
            core: this.core,
            work: this.work,
            id: `${disc}:${nodeId}`,
            counts: r.counts,
            track: (part) => {
                r.tracked.push(part);
            },
            input: (port, set) =>
                setBuffer(node.inputs.get(`${port}.${set}`), `de entrada '${port}.${set}'`),
            output: (port, set) =>
                setBuffer(node.outputs.get(`${port}.${set}`), `de saída '${port}.${set}'`),
            point: (port) => {
                const p = node.points.get(port);
                if (p === undefined) return undefined;
                return {
                    module: this.referenceOf(p.module, r),
                    resource: p.resource,
                    params: r.points.get(`${nodeId}.${port}`)!,
                };
            },
            layout: r.plan.attributes,
            attributes: (side, port, domain) => {
                const s = (side === 'input' ? node.attributeInputs : node.attributeOutputs).get(
                    `${port}.${domain}`,
                );
                return s === undefined
                    ? undefined
                    : { buffer: r.sets.get(s.key)!, capacity: s.capacity, slot: s.slot };
            },
            values: () => r.graph.valuesOf(nodeId),
            target: (descId) => {
                if (r.target === undefined) {
                    missing.push(nodeId);
                    return undefined;
                }
                const b = this.resources.bufferOf(r.target, descId);
                return b === undefined || b.subkind === 'staging' ? undefined : b;
            },
            resources: r.resources,
            poolRange: (resource, descId) => {
                r.pooled = true;
                const option = this.rangeOptions.find((x) => x.descId === descId);
                const pool = option === undefined ? undefined : this.bound?.get(option.poolKey);
                const range = this.resources.poolRangeOfResource(resource, descId);
                return pool === undefined || range === undefined
                    ? undefined
                    : { buffer: pool.buffer, first: range.first, count: range.count };
            },
            targetPool: (descId) => {
                r.pooled = true;
                const key = this.targetPools[descId];
                if (key === undefined || r.target === undefined) return undefined;
                if (!r.target.getDescriptors().some((d) => d.id === descId)) return undefined;
                const pool = this.bound?.get(key);
                const first = pool?.slotOf(r.entity);
                return pool === undefined || first === undefined
                    ? undefined
                    : { buffer: pool.buffer, first };
            },
            targetSource: (descId) =>
                r.target === undefined
                    ? undefined
                    : sourceOfDescriptor(this.resources, r.target, descId),
        };
    }

    /** Contagens da CPU (com despacho e desenho) e uniforms dos grafos de ponto fundidos. */
    private writeInputs(r: Running): void {
        r.waiting = false;
        const limit = this.core.capabilities().limits.maxComputeWorkgroupsPerDimension ?? 65_535;
        for (const [slotIndex, count] of r.plan.cpuCounts) {
            const groups = Math.ceil(count / SET_GROUP);
            const x = Math.min(groups, limit);
            const record = SetCountSchema.pack({
                count,
                dispatch_x: x,
                dispatch_y: x === 0 ? 1 : Math.ceil(groups / x),
                dispatch_z: 1,
                index_count: count,
                instance_count: 1,
            });
            this.resources.writeNow(
                this.work.work,
                `${r.disc}:counts`,
                record,
                slotIndex * SetCountSchema.stride,
            );
        }
        const runtime: number[] = [];
        for (const node of r.plan.nodes) {
            const values = r.graph.values;
            for (const [port, p] of node.points) {
                const data: Record<string, unknown> = {};
                for (const name of p.params) data[name] = values[name];
                // Os parâmetros que o motor preenche (onde está a geometria consultada, o dono do grafo): spec 049.
                for (const id of p.graph.order()) {
                    const def = p.graph.node(id).definition;
                    for (const [param, kind] of Object.entries(def?.runtime ?? {})) {
                        const value = runtimeValue(kind, def?.subject, r.entity, this.environment);
                        if (value === undefined) r.waiting = true;
                        runtime.push(value ?? -1);
                        data[`${id}_${param}`] = value ?? 0;
                    }
                }
                this.resources.writeNow(
                    this.work.work,
                    `${r.disc}:${node.id}.${port}:params`,
                    p.schema.pack(data),
                );
            }
        }
        r.runtime = runtime.join();
    }

    private release(r: Running): void {
        for (const instance of r.instances) instance.dispose();
        // Os descritores do grafo saem do trabalho: a C2 libera os buffers.
        this.work.work.drop(r.part);
    }
}

/** Invocações por grupo dos despachos de conjunto (os argumentos indiretos de `SetCount`). */
export const SET_GROUP = 256;

/** Byte dos argumentos de despacho do registro `slot`. */
export function setDispatchOffset(slot: number): number {
    return slot * SetCountSchema.stride + SET_COUNT_DISPATCH_OFFSET;
}

/** Mesmos conjuntos com as mesmas capacidades e registros (os buffers e as instâncias servem). */
function samePlan(a: SetGraphPlan, b: SetGraphPlan): boolean {
    if (a.sets.length !== b.sets.length || a.slots !== b.slots) return false;
    return a.sets.every((s, k) => {
        const o = b.sets[k]!;
        return (
            s.key === o.key && s.capacity === o.capacity && s.slot === o.slot && s.count === o.count
        );
    });
}

/**
 * O estágio dos grafos de geometria que **consultam a cena** (spec 049, US6, FR-023): roda depois de a estrutura de raios
 * do quadro estar feita, e em rodadas — os grafos de um nível (os que só consultam o que não é de outro grafo de
 * consulta), a cena refeita com o que eles gravaram (os acopladores do grupo `GEOMETRY_ROUNDS`: a estrutura de raios),
 * os do nível seguinte, e assim até o último. Nenhuma leitura do quadro anterior: quem consulta lê o que foi gravado
 * neste quadro. É um solver de subpassos (spec 045): cada rodada é um subpasso, e a última rodada é só dos acopladores
 * (a cena fica com o que o último nível gravou).
 */
export class GraphQueryFlow extends GraphFlow implements SubstepSolver {
    override readonly type: string = 'GraphQueryFlow';
    readonly substepGroup = GEOMETRY_ROUNDS;

    protected override belongs(graph: SetGraph): boolean {
        return graph.late;
    }

    private warnedSequential = false;

    /**
     * Fora do grupo (a ordem do quadro não deixou intercalar as rodadas): os grafos em sequência, com o aviso — o que
     * eles gravam não chega à estrutura de raios neste quadro.
     */
    override dispatch(frame: Frame, bound: BoundFlow<GraphFlowSlots>): void {
        if (!this.warnedSequential && this.running.size > 0) {
            this.warnedSequential = true;
            this.announce(
                'As rodadas da geometria não puderam ser intercaladas na ordem do quadro: os grafos que consultam a cena '
                    + 'rodam em sequência, e o que eles gravam chega à estrutura de raios no quadro seguinte.',
            );
        }
        super.dispatch(frame, bound);
    }

    /**
     * As rodadas do quadro: com `L` níveis de grafos a gravar, `2L + 1`. As pares `2i` gravam o nível `i`; depois de cada
     * uma, a rodada ímpar é dos acopladores (a intenção das cópias composta, as hierarquias das geometrias gravadas) e a
     * par seguinte começa com a hierarquia de cima refeita. Sem nada a gravar, uma rodada: a dos acopladores.
     */
    substepCount(): number {
        return 2 * roundsOf(this.running, this.levels) + 1;
    }

    recordBegin(): void {
        // Nada antes das rodadas.
    }

    /** A rodada `i`: par, os grafos do nível `i / 2`; ímpar, nenhum (só os acopladores). */
    recordSubstep(frame: Frame, _bound: BoundFlow, i: number): void {
        if (i % 2 === 1) return;
        for (const id of this.sequence) {
            if (this.levels.get(id) !== i / 2) continue;
            const r = this.running.get(id);
            if (r !== undefined) this.record(frame, r);
        }
    }
}

/** Os níveis que têm grafo a gravar neste quadro: o maior nível de um grafo desatualizado, mais um (0 sem nenhum). */
function roundsOf(
    running: ReadonlyMap<EntityId, Running>,
    levels: ReadonlyMap<EntityId, number>,
): number {
    let rounds = 0;
    for (const [id, r] of running)
        if (writes(r)) rounds = Math.max(rounds, (levels.get(id) ?? 0) + 1);
    return rounds;
}
