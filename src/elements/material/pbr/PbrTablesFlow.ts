import type { WgslResource } from '../../../scene/shaders/WgslResource';
import type { BindingSource, BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { Frame } from '../../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../../scene/flows/Flow';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { slot, type SingletonSlot, type SlotMap } from '../../../scene/flows/slots';
import { PBR_DFG_SIZE, PbrTables } from './PbrTables';
import { pbrDfgBuild, pbrDfgOutResource } from './shaders';

/** Slots do estágio das tabelas. */
export interface PbrTablesSlots extends SlotMap {
    /** As tabelas da cena. */
    readonly tables: SingletonSlot<false>;
}

const slots: PbrTablesSlots = {
    tables: slot.singleton(PbrTables.schema, { access: 'write', descriptors: ['dfg'] }),
};

type Ctx = TransitionContext<PbrTablesSlots>;

/** Kernel da integração. */
const BUILD: PipelineDescriptor = {
    id: 'pbr_dfg_build',
    role: 'compute',
    shader: pbrDfgBuild,
    entryPoints: ['pbr_dfg_build'],
};

/**
 * O estado do estágio: a tabela da textura ligada ainda por integrar (`pending`) ou já integrada (`built`). Muda só
 * pela tabela de transições: outra textura ligada volta a `pending`; enviado o quadro que gravou a integração, `built`.
 */
type TablesState = 'pending' | 'built';

/**
 * Estágio das tabelas do sombreamento físico (spec 011): integra a tabela DFG do `PbrTables` na GPU no primeiro quadro
 * em que o estágio grava com as tabelas presentes, e nunca mais — um `PbrTables` novo volta a pedir a integração. Fase
 * `transform`, antes de qualquer desenho.
 */
export class PbrTablesFlow extends Flow<PbrTablesSlots, TablesState> {
    readonly type = 'PbrTablesFlow';
    readonly slots = slots;
    override readonly bindings: ReadonlyMap<WgslResource, BindingSource> = new Map();
    protected readonly initialState = 'pending' as const;
    protected readonly transitions: FlowTransitions<TablesState, Ctx>;

    /** Textura da tabela ligada à saída do kernel (outra textura: integra de novo). */
    private bound: unknown;
    /** O quadro gravou a integração (visto em `frameRecorded`). */
    private recorded = false;

    constructor() {
        super();
        this.transitions = {
            '*': {
                // A textura das tabelas é alocada pela C2 sem evento para o estágio: vista por comparação.
                framePrepare: {
                    route: (_e, c) => {
                        const view = c.bound.slots.tables.textureViewOf('dfg');
                        if (view === undefined || view === this.bound) return this.state;
                        c.bind(new Map([[pbrDfgOutResource, view]]));
                        // Preparado depois da primeira ligação (a saída é privada e só existe com as tabelas).
                        if (this.bound === undefined) c.prepare(BUILD);
                        this.bound = view;
                        return 'pending';
                    },
                },
                slotsResolved: 'ignore',
                slotChanged: 'ignore',
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
            },
            pending: {
                frameRecorded: {
                    route: () => {
                        const built = this.recorded;
                        this.recorded = false;
                        return built ? 'built' : 'pending';
                    },
                },
            },
            built: { frameRecorded: 'ignore' },
        };
    }

    /** Grava a integração da tabela (uma vez por `PbrTables`: enviado o quadro, o estágio fica `built`). */
    dispatch(frame: Frame, bound: BoundFlow<PbrTablesSlots>): void {
        const p = bound.pipelines.get(BUILD.id);
        if (this.state !== 'pending' || this.bound === undefined) return;
        if (p?.role !== 'compute' || !p.ready) return;
        frame.compute('PbrTablesFlow', (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(PBR_DFG_SIZE * PBR_DFG_SIZE, WORKGROUP_SIZE.value);
        });
        this.recorded = true;
    }
}
