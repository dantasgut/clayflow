import type { Flow } from '../../flows/Flow';
import type { RegisterOptions } from '../../flows/FlowRegistry';
import type { Unsubscribe } from '../../events/EventBus';
import { FlowRuntime, type FlowRuntimeHost } from './FlowRuntime';
import { ScenePoints } from './ScenePoints';
import { EngineReadiness } from '../../readiness/EngineReadiness';
import type { PendingWork } from '../../events/EventMap';
import { buildFrameGraph, FrameGraphError, type FrameNode } from '../../flows/FrameGraph';
import type { DirectoryAccess } from '../../flows/FlowDirectoryView';
import { descriptorDatum, poolDatum, type FrameDatum } from '../../flows/frameAccess';
import type { Schema } from '../../descriptors/Schema';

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
    /**
     * O grafo do quadro (spec 043) espera ser refeito: um Flow ficou pronto, foi suspenso ou saiu, ou mudou o que lê e
     * escreve. Refeito antes da gravação, só então — nunca por quadro.
     */
    private graphDirty = false;
    private graphEpoch = 0;
    /** Os pedidos ao diretório de um dado que o estágio não declarou (`estágio → dado`), desde o começo da cena. */
    private readonly undeclared = new Set<string>();

    constructor(host: Omit<FlowRuntimeHost, 'scenePoints' | 'clock' | 'accessesChanged'>) {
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
            accessesChanged: () => {
                this.graphDirty = true;
                for (const rt of this.runtimes.values()) rt.forgetDeclared();
            },
        };
        this.readiness = new EngineReadiness(host.events);
        const events = host.events;
        this.subscriptions = [
            events.on('flowReady', () => {
                this.graphDirty = true;
            }),
            events.on('flowSuspended', () => {
                this.graphDirty = true;
            }),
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
                this.markAll();
                this.reconcile();
                for (const rt of this.runtimes.values()) {
                    if (rt.hasTarget) {
                        rt.deliverDomain({
                            type: 'canvasReconfigured',
                            width: e.width,
                            height: e.height,
                        });
                    }
                }
            }),
            // O relógio da cena avançou: as esperas vencidas viram `timerElapsed` (só os runtimes com espera).
            events.on('frameTick', (e) => {
                this.frame = e.frame;
                for (const rt of this.timed) rt.timerTick(e.frame);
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
        const runtime = new FlowRuntime(this.host, flow, options);
        this.runtimes.set(flow, runtime);
        runtime.reconcile(true);
    }

    /** Descarta o runtime e o Flow. */
    release(flow: Flow): void {
        const runtime = this.runtimes.get(flow);
        if (runtime === undefined) return;
        this.runtimes.delete(flow);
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
        for (const rt of [...this.runtimes.values()]) rt.deliverEntityChanges();
        this.reconcile();
        for (const rt of [...this.runtimes.values()]) rt.framePrepare();
        this.reconcile();
        const pending: PendingWork[] = [];
        if (this.settling > 0) {
            this.settling--;
            pending.push({ flow: 'World', pipeline: 'resourcesChanged', reason: 'settling' });
        }
        for (const rt of this.runtimes.values()) pending.push(...rt.pendingWork());
        this.readiness.update(pending);
        if (this.graphDirty) this.rebuildGraph();
    }

    /**
     * Um Flow pediu um dado ao diretório de recursos (spec 043): confere contra o que ele declarou. Em diagnóstico (até
     * a gravação trocar para o grafo), o pedido não declarado entra na lista que o `frameGraphRebuilt` leva. Só o Flow
     * pronto é conferido: antes disso os pipelines ainda não disseram o que os shaders dele ligam.
     */
    accessed(flow: Flow, access: DirectoryAccess): void {
        const rt = this.runtimes.get(flow);
        if (rt === undefined || flow.lifecycle !== 'ready') return;
        let datum: FrameDatum;
        if ('poolKey' in access) {
            datum = poolDatum(access.poolKey);
        } else {
            if (rt.ownsWork(access.resource)) return;
            const poolKey = this.host.resources.poolKeyOf(access.resource, access.descId);
            const schema = (access.resource.constructor as { schema?: Schema }).schema;
            datum =
                poolKey !== undefined
                    ? poolDatum(poolKey)
                    : descriptorDatum(
                          schema?.name ?? access.resource.constructor.name,
                          access.descId,
                      );
        }
        if (rt.declares(datum)) return;
        const entry = `${flow.type} → ${datum}`;
        if (this.undeclared.has(entry)) return;
        this.undeclared.add(entry);
        this.graphDirty = true;
    }

    /**
     * Refaz o grafo do quadro (spec 043) com os Flows prontos — o que cada um lê e escreve vem de
     * `FlowRuntime.accessesOf` — e o anuncia (`frameGraphRebuilt`): com a ordem, ou com o erro das declarações.
     */
    private rebuildGraph(): void {
        this.graphDirty = false;
        const flows = new Map<FrameNode, Flow>();
        for (const [flow, rt] of this.runtimes) {
            if (flow.lifecycle !== 'ready') continue;
            flows.set(
                {
                    type: flow.type,
                    ...(rt.options.bodyType !== undefined ? { bodyType: rt.options.bodyType } : {}),
                    phase: rt.options.phase,
                    accesses: rt.accessesOf(),
                },
                flow,
            );
        }
        const epoch = ++this.graphEpoch;
        try {
            // Em diagnóstico até a gravação trocar para o grafo: junta todos os escritores sem sequência.
            const graph = buildFrameGraph([...flows.keys()], { collectConflicts: true });
            this.host.events.emit('frameGraphRebuilt', {
                epoch,
                flows,
                graph,
                undeclared: [...this.undeclared],
            });
        } catch (e) {
            if (!(e instanceof FrameGraphError)) throw e;
            this.host.events.emit('frameGraphRebuilt', {
                epoch,
                flows,
                error: e,
                undeclared: [...this.undeclared],
            });
        }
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
