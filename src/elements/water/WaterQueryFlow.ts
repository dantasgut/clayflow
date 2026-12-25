import type { Frame, StorageBufferSpec } from '../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { Flow } from '../../scene/flows/Flow';
import type { BindingSource, BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { FlowContext } from '../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { FlowWork, type WorkContext } from '../../scene/flows/FlowWork';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import { slot, type EntitiesSlot, type SlotMap, type WorkSlot } from '../../scene/flows/slots';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import type { EntityId } from '../../scene/world/EntityId';
import { waterQueryKernels, waterQueryResources as R } from './shaders';
import { WaterQuery } from './WaterQuery';

/** Slots do `WaterQueryFlow`. */
export interface WaterQuerySlots extends SlotMap {
    /** As consultas da cena: o estágio é o dono dos resultados delas. */
    readonly queries: EntitiesSlot;
    readonly work: WorkSlot<WaterQueryWork>;
}

/** Resource de trabalho do `WaterQueryFlow` (sem dado próprio: os programas das consultas). */
class WaterQueryWork extends FlowWork {
    static readonly schema = new StructSchema('WaterQueryWork', {});
}

type Ctx = TransitionContext<WaterQuerySlots>;

/** O programa de uma consulta, ligado aos buffers dela. */
interface Asked {
    readonly query: WaterQuery;
    kernel: string | undefined;
    results: StorageBufferSpec | undefined;
}

/** Grava as consultas prontas: uma invocação por ponto (um grupo só: até 16 pontos). */
function recordQueries(frame: Frame, work: WorkContext, asked: ReadonlyMap<EntityId, Asked>): void {
    for (const a of asked.values()) {
        if (a.kernel === undefined || work.work.pipelines.compute(a.kernel) === undefined) continue;
        const kernel = a.kernel;
        frame.compute('WaterQueryFlow', (pass) => {
            work.work.pipelines.use(pass.bind, kernel);
            pass.dispatch.workgroups(1);
        });
    }
}

/**
 * O estágio das consultas da água (spec 050, US7): a cada quadro, para cada `WaterQuery` da cena, a altura da
 * superfície, a profundidade e a velocidade da água em cada ponto dela — do mar ou das águas rasas —, na GPU, no
 * descritor `results`.
 */
export class WaterQueryFlow extends Flow<WaterQuerySlots, 'idle'> {
    readonly type = 'WaterQueryFlow';
    readonly slots: WaterQuerySlots;
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    override readonly listens = [WaterQuery.schema];
    override readonly uses: readonly FrameAccess[] = [use.descriptor(WaterQuery.schema, 'params')];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly work: WorkContext;
    private readonly resources: ResourceDirectory;
    private readonly asked = new Map<EntityId, Asked>();
    private dirty = true;

    constructor(ctx: FlowContext) {
        super();
        const work = new WaterQueryWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.resources = ctx.resources;
        this.slots = {
            queries: slot.entities({ all: [WaterQuery], owns: [[WaterQuery, 'results']] }),
            work: slot.work(() => work),
        };
        const changed = {
            to: 'idle' as const,
            run: (): void => {
                this.dirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: changed,
                slotLost: changed,
                slotChanged: changed,
                entitiesChanged: changed,
                poolReallocated: changed,
                poolWritten: 'ignore',
                resourceReady: changed,
                bindGroupReplaced: 'ignore',
                pipelinesCompiled: 'ignore',
                pipelineRejected: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        if (this.dirty) this.sync(c);
                    },
                },
            },
        };
    }

    dispatch(frame: Frame, _bound: BoundFlow<WaterQuerySlots>): void {
        recordQueries(frame, this.work, this.asked);
    }

    /** As consultas da cena: liga o programa de cada uma aos buffers dela; solta as que saíram. */
    private sync(ctx: Ctx): void {
        this.dirty = false;
        const present = new Set<EntityId>();
        for (const entry of ctx.bound.slots.queries.entries) {
            const id = entry.entityId;
            present.add(id);
            const query = entry.get(WaterQuery);
            let a = this.asked.get(id);
            if (a === undefined) {
                a = { query, kernel: undefined, results: undefined };
                this.asked.set(id, a);
            }
            const results = this.resources.bufferOf(query, 'results');
            const params = this.resources.bufferOf(query, 'params');
            if (results?.subkind !== 'storage' || params === undefined) {
                this.dirty = true;
                continue;
            }
            if (a.results === results) continue;
            this.release(a);
            a.kernel = this.work.work.pipelines.kernel({
                discriminator: `water_query:${id}:${query.water}`,
                shader: waterQueryKernels[query.water],
                entryPoint: 'water_query_main',
                bindings: new Map<WgslResource, BindingSource>([
                    [R.params, params as BindingSource],
                    [R.results, results],
                ]),
                preferAsync: true,
            });
            a.results = results;
        }
        for (const [id, a] of this.asked) {
            if (present.has(id)) continue;
            this.release(a);
            this.asked.delete(id);
        }
    }

    private release(a: Asked): void {
        if (a.kernel !== undefined) this.work.work.pipelines.release(a.kernel);
        a.kernel = undefined;
        a.results = undefined;
    }
}
