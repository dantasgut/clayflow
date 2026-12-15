import type { Resource } from '../../contracts/Resource';
import type { Flow } from '../../flows/Flow';
import type { RegisterOptions } from '../../flows/FlowRegistry';
import type { Unsubscribe } from '../../events/EventBus';
import { FlowRuntime, type FlowRuntimeHost } from './FlowRuntime';
import { ScenePoints } from './ScenePoints';
import { EngineReadiness } from '../../readiness/EngineReadiness';
import type { PendingWork } from '../../events/EventMap';
import type { DirectoryAccess } from '../../flows/FlowDirectoryView';
import {
    poolDatum,
    resourceDatum,
    type FrameAccess,
    type FrameDatum,
} from '../../flows/frameAccess';

/** Quadros de acomodação depois de uma mudança de entidades (o da mudança e o seguinte). */
const SETTLING_FRAMES = 2;

/**
 * Os Flows alocados pela C2 e a sua reação a eventos da cena: entidades (slots `entities`, entregues agregadas por
 * quadro), pools recriados, canvas redimensionado, `resourceReady`/`poolWritten` dos schemas escutados e mudanças de
 * recursos (slots e fontes). A
 * reconciliação (slots → pipelines → bind groups → ciclo de vida) roda na alocação, no redimensionamento e antes de
 * cada gravação de quadro, só para os Flows com mudanças.
 */
export class FlowBinder {
    private readonly runtimes = new Map<Flow, FlowRuntime>();
    private readonly subscriptions: Unsubscribe[];
    private readonly host: FlowRuntimeHost;
    /** Prontidão do motor, avaliada a cada quadro depois da reconciliação (spec 034). */
    readonly readiness: EngineReadiness;
    /**
     * Quadros que ainda contam como acomodação depois de uma mudança de entidades na cena: o envio e as reações
     * (Flows novos, composição das funções de cena e a troca dos pipelines) aparecem no quadro da mudança e no seguinte.
     */
    private settling = 0;
    /** O quadro corrente do relógio da cena e os runtimes com espera pendente (`ctx.timer`). */
    private frame = 0;
    private readonly timed = new Set<FlowRuntime>();
    /** Os estágios que pararam neste quadro (`ctx.idle()`) e os dados que eles escreveriam (spec 043). */
    private readonly idle = new Set<Flow>();
    private readonly idleData = new Set<FrameDatum>();
    /** A ordem do quadro da última montagem (spec 043). */
    private order: readonly Flow[] = [];
    /** Os dados que cada estágio pediu ao diretório sem tê-los declarado na hora do pedido. */
    private readonly asked = new Map<Flow, Set<FrameDatum>>();

    constructor(
        host: Omit<
            FlowRuntimeHost,
            'scenePoints' | 'clock' | 'accessesChanged' | 'flowIdle' | 'isFresh'
        >,
    ) {
        const scenePoints = new ScenePoints(host.core, host.world, host.resources);
        this.host = {
            ...host,
            scenePoints,
            clock: {
                frame: () => this.frame,
                arm: (runtime) => {
                    this.timed.add(runtime);
                },
                disarm: (runtime) => {
                    this.timed.delete(runtime);
                },
            },
            flowIdle: (runtime) => {
                this.idle.add(runtime.flow);
                for (const a of runtime.accessesOf())
                    if (a.lag === 0 && a.access !== 'read')
                        this.idleData.add(this.viewDatum(a.datum, runtime.options.view));
            },
            isFresh: (datum) => !this.idleData.has(datum),
            accessesChanged: (type) => {
                for (const rt of this.runtimes.values()) rt.forgetDeclared();
                host.events.emit('flowAccessesChanged', { type });
            },
        };
        this.readiness = new EngineReadiness(host.events);
        const events = host.events;
        this.subscriptions = [
            events.on('resourcesChanged', (e) => {
                this.settling = SETTLING_FRAMES;
                this.markAll();
                if (scenePoints.resourcesChanged(e.added, e.removed)) this.sceneChanged();
            }),
            events.on('entitiesInserted', (e) => {
                for (const rt of this.runtimes.values())
                    if (rt.hasEntities) rt.entitiesInserted(e.entityIds);
            }),
            events.on('entitiesRemoved', (e) => {
                for (const rt of this.runtimes.values())
                    if (rt.hasEntities) rt.entitiesRemoved(e.entityIds);
            }),
            events.on('entitiesRecomposed', (e) => {
                // Uma redescrição troca objetos de singletons e de Resources de trabalho (spec 039): todos reavaliam as
                // fontes na próxima reconciliação (a fonte recriada vira bind group novo e `bindGroupReplaced`).
                for (const rt of this.runtimes.values()) {
                    rt.dirty = true;
                    if (rt.hasEntities) rt.entitiesRecomposed(e.entityIds);
                }
            }),
            events.on('poolReallocated', (e) => {
                for (const rt of this.runtimes.values()) {
                    rt.dirty = true;
                    if (rt.slotPools.has(e.poolKey))
                        rt.deliverDomain({ type: 'poolReallocated', poolKey: e.poolKey });
                }
            }),
            events.on('canvasReconfigured', (e) => {
                this.texturesReplaced(e.width, e.height);
            }),
            // Os alvos temporários trocaram de textura (spec 043): o mesmo que o redimensionamento.
            events.on('canvasTexturesChanged', (e) => {
                this.texturesReplaced(e.width, e.height);
            }),
            // O relógio da cena avançou: as esperas vencidas viram `timerElapsed` (só os runtimes com espera).
            events.on('frameTick', (e) => {
                this.frame = e.frame;
                for (const rt of this.timed) rt.timerTick(e.frame);
            }),
            // Um descritor sob demanda foi alocado (o da cena ou a cópia de uma vista, spec 044): quem esperava a fonte
            // dele a resolve na próxima reconciliação — o estágio de outra vista pode ter preparado o pipeline antes de
            // o dono da cópia a pedir.
            events.on('resourceAllocated', () => {
                this.markAll();
            }),
            events.on('viewResized', (e) => {
                this.viewResized(e.view);
            }),
            events.on('frameComplete', () => {
                for (const rt of this.runtimes.values()) rt.frameRecorded();
            }),
            events.on('resourceReady', (e) => {
                const resource = e.payload.resource;
                if (scenePoints.resourceUploaded(resource)) this.sceneChanged();
                for (const rt of this.runtimes.values()) {
                    rt.resourceUploaded(resource);
                    const schema = rt.listenedSchema(resource);
                    if (schema !== undefined)
                        rt.deliverDomain({ type: 'resourceReady', schema, resource });
                }
            }),
            events.on('poolWritten', (e) => {
                if (scenePoints.poolWritten(e.schema)) this.sceneChanged();
                for (const rt of this.runtimes.values()) {
                    rt.poolWritten(e.poolKey, e.schema.name, e.ranges, e.fields);
                    if (rt.listens(e.schema)) {
                        rt.deliverDomain({
                            type: 'poolWritten',
                            poolKey: e.poolKey,
                            schema: e.schema,
                            ranges: e.ranges,
                        });
                    }
                }
            }),
        ];
    }

    /** Cria o runtime do Flow e o reconcilia (fica pronto agora se os slots existem e a compilação é síncrona). */
    ensure(flow: Flow, options: RegisterOptions): void {
        if (this.runtimes.has(flow)) return;
        // A instância de uma vista (spec 044) resolve tudo pelo diretório no escopo dela.
        const view = options.view;
        const base: FlowRuntimeHost = { ...this.host, readiness: this.readiness };
        const host: FlowRuntimeHost =
            view === undefined
                ? base
                : {
                      ...base,
                      resources: this.host.resources.directoryOf?.(view) ?? this.host.resources,
                      isFresh: (datum) => this.host.isFresh(this.viewDatum(datum, view)),
                  };
        const runtime = new FlowRuntime(host, flow, options);
        this.runtimes.set(flow, runtime);
        this.ordered = undefined;
        runtime.reconcile(true);
    }

    /** Descarta o runtime e o Flow. */
    release(flow: Flow): void {
        const runtime = this.runtimes.get(flow);
        if (runtime === undefined) return;
        this.runtimes.delete(flow);
        this.ordered = undefined;
        this.asked.delete(flow);
        runtime.dispose();
    }

    /** Reconcilia os Flows com mudanças. */
    reconcile(): void {
        for (const rt of [...this.runtimes.values()]) rt.reconcile();
    }

    /**
     * Antes da gravação do quadro: entrega as mudanças de entidades acumuladas (um `entitiesChanged` por slot),
     * reconcilia e entrega `framePrepare` (escritas por quadro). Uma escrita que mude
     * fontes (ex.: `ctx.bind`) entra na reconciliação seguinte, ainda antes da gravação.
     */
    prepareFrame(): void {
        // As paradas valem só para o quadro em que foram declaradas.
        this.idle.clear();
        this.idleData.clear();
        for (const rt of this.inFrameOrder()) rt.deliverEntityChanges();
        this.reconcile();
        for (const rt of this.inFrameOrder()) rt.framePrepare();
        this.reconcile();
        const pending: PendingWork[] = [];
        if (this.settling > 0) {
            this.settling--;
            pending.push({ flow: 'World', pipeline: 'resourcesChanged', reason: 'settling' });
        }
        for (const rt of this.runtimes.values()) pending.push(...rt.pendingWork());
        this.readiness.update(pending);
    }

    /**
     * Um Flow pediu um dado ao diretório de recursos (spec 043): o pedido fora do que ele declarou fica anotado, e a
     * montagem da ordem do quadro o recusa se ele continuar sem declaração (o pedido pode vir um instante antes do
     * pipeline que o declara). Só o Flow pronto é conferido: antes disso os pipelines ainda não disseram o que os
     * shaders dele ligam.
     */
    accessed(flow: Flow, access: DirectoryAccess): void {
        const rt = this.runtimes.get(flow);
        if (rt === undefined || flow.lifecycle !== 'ready') return;
        // Cada dado é conferido no primeiro pedido, e de novo só quando o que o Flow declara muda: nada por quadro.
        if (
            !rt.firstAccess(
                'poolKey' in access ? undefined : access.resource,
                'poolKey' in access ? access.poolKey : access.descId,
            )
        )
            return;
        let datum: FrameDatum;
        if ('poolKey' in access) {
            datum = poolDatum(access.poolKey);
        } else {
            if (rt.ownsWork(access.resource)) return;
            const poolKey = this.host.resources.poolKeyOf(access.resource, access.descId);
            datum =
                poolKey !== undefined
                    ? poolDatum(poolKey)
                    : resourceDatum(access.resource.constructor, access.descId);
        }
        if (rt.declares(datum)) return;
        let asked = this.asked.get(flow);
        if (asked === undefined) this.asked.set(flow, (asked = new Set()));
        if (asked.has(datum)) return;
        asked.add(datum);
        this.host.events.emit('flowAccessesChanged', { type: flow.type });
    }

    /** O que o Flow lê e escreve (spec 043), para o registro ordenar o quadro. */
    accessesOf(flow: Flow): readonly FrameAccess[] {
        return this.runtimes.get(flow)?.accessesOf() ?? [];
    }

    /**
     * A ordem do quadro (spec 043), dada pelo registro quando a refaz: a preparação segue a mesma ordem da gravação — o
     * `framePrepare` de quem lê uma marca de produção vem depois do de quem a faz.
     */
    setFrameOrder(order: readonly Flow[]): void {
        this.order = order;
        this.ordered = undefined;
    }

    /** Os runtimes na ordem do quadro, refeitos só quando a ordem muda ou um runtime entra ou sai. */
    private ordered: FlowRuntime[] | undefined;

    /**
     * Os runtimes na ordem do quadro; os que ainda não estão nela (um estágio que ficou pronto depois da última
     * montagem, ou que espera) vêm depois, na ordem em que foram criados, até a montagem seguinte os pôr no lugar.
     */
    private inFrameOrder(): readonly FlowRuntime[] {
        if (this.ordered !== undefined) return this.ordered;
        const out: FlowRuntime[] = [];
        const placed = new Set<FlowRuntime>();
        for (const flow of this.order) {
            const rt = this.runtimes.get(flow);
            if (rt === undefined) continue;
            out.push(rt);
            placed.add(rt);
        }
        for (const rt of this.runtimes.values()) if (!placed.has(rt)) out.push(rt);
        this.ordered = out;
        return out;
    }

    /**
     * As texturas do tamanho da tela foram recriadas (o redimensionamento, ou os alvos temporários que trocaram de
     * textura): as fontes são resolvidas de novo e os Flows com alvo recebem `canvasReconfigured`.
     */
    private texturesReplaced(width: number, height: number): void {
        this.markAll();
        this.reconcile();
        for (const rt of this.runtimes.values()) {
            // Os estágios de uma vista seguem o alvo dela (`viewResized`), não o canvas.
            if (rt.hasTarget && rt.options.view === undefined)
                rt.deliverDomain({ type: 'canvasReconfigured', width, height });
        }
    }

    /** O alvo da vista `view` mudou de tamanho: os estágios dela religam e recebem `canvasReconfigured` com o dele. */
    private viewResized(view: string): void {
        const size = this.host.resources.viewOf?.(view)?.size();
        if (size === undefined) return;
        for (const rt of this.runtimes.values()) if (rt.options.view === view) rt.dirty = true;
        this.reconcile();
        for (const rt of this.runtimes.values()) {
            if (rt.hasTarget && rt.options.view === view)
                rt.deliverDomain({ type: 'canvasReconfigured', ...size });
        }
    }

    /** O nome do dado no quadro: o de uma vista leva o nome dela quando o dado é de cada vista. */
    private viewDatum(datum: FrameDatum, view: string | undefined): FrameDatum {
        return view !== undefined && this.host.resources.isViewScoped?.(datum) === true
            ? `${datum}@${view}`
            : datum;
    }

    /** O estágio dono do trabalho `work` (`slot.work`), se há. */
    ownerOfWork(work: Resource): Flow | undefined {
        for (const [flow, rt] of this.runtimes) if (rt.ownsWork(work)) return flow;
        return undefined;
    }

    /** O estágio parou neste quadro (`ctx.idle()`): não é gravado. */
    isIdle(flow: Flow): boolean {
        return this.idle.has(flow);
    }

    /** Os dados que o estágio pediu ao diretório e segue sem declarar. */
    undeclaredOf(flow: Flow): readonly FrameDatum[] {
        const rt = this.runtimes.get(flow);
        const asked = this.asked.get(flow);
        if (rt === undefined || asked === undefined) return [];
        return [...asked].filter((d) => !rt.declares(d));
    }

    /** Descarta todos os runtimes e desfaz as inscrições. */
    dispose(): void {
        for (const flow of [...this.runtimes.keys()]) this.release(flow);
        for (const off of this.subscriptions) off();
        this.subscriptions.length = 0;
        this.host.scenePoints.dispose();
    }

    /** As funções de cena mudaram: cada runtime prepara de novo os pipelines com pontos de cena. */
    private sceneChanged(): void {
        for (const rt of this.runtimes.values()) rt.sceneChanged();
    }

    private markAll(): void {
        for (const rt of this.runtimes.values()) rt.dirty = true;
    }
}
