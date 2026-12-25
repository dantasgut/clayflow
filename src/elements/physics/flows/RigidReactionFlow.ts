import type { Frame } from '../../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../../scene/flows/Flow';
import type { BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { slot, type PoolSlot, type SingletonSlot, type SlotMap } from '../../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { Time } from '../../../scene/time/Time';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { RigidReactionSchema } from '../bodies/schemas/RigidReactionSchema';
import { rigidReaction } from '../shaders/lcp';

/** Slots do estágio da reação nos corpos rígidos. */
export interface RigidReactionSlots extends SlotMap {
    /** Os corpos do solver rígido: a velocidade recebe a reação, depois do passo dele. */
    readonly bodies: PoolSlot<false>;
    /** As somas dos impulsos por corpo (o pool `RigidReaction`), depois dos solvers de partículas. */
    readonly sums: PoolSlot<false>;
    /** O tempo da cena (os passos do quadro). */
    readonly time: SingletonSlot<false>;
}

type Ctx = TransitionContext<RigidReactionSlots>;

const PIPELINE: PipelineDescriptor = {
    id: 'rigid_reaction',
    role: 'compute',
    shader: rigidReaction,
    entryPoints: ['rb_reaction_main'],
};

/**
 * RigidReactionFlow — o acoplamento de volta dos solvers de partículas com os corpos rígidos (P7). Fluidos (SPH, PBF,
 * MPM) e corpos moles (XPBD, FEM) empurram as suas partículas para fora dos colliders de corpo rígido e somam, por
 * corpo, o impulso oposto (`contact_react`, no pool `RigidReaction`). Este estágio roda na fase `physics` depois deles:
 * aplica a soma à velocidade linear e angular de cada corpo e a zera — o corpo boia, é arrastado pela correnteza, afunda
 * o corpo mole em que pousa. O solver rígido integra essa velocidade no passo seguinte.
 */
export class RigidReactionFlow extends Flow<RigidReactionSlots, 'idle'> {
    readonly type = 'RigidReactionFlow';
    readonly slots: RigidReactionSlots = {
        bodies: slot.pool(LCPSchema.name, { access: 'readWrite', after: ['LCPFlow'] }),
        sums: slot.pool(RigidReactionSchema.name, {
            access: 'readWrite',
            after: [
                'SPHFlow',
                'PBFFlow',
                'MPMFlow',
                'XPBDFlow',
                'FEMFlow',
                'SpatialQueryFlow',
                // O empuxo e o arrasto da água ampla (spec 050).
                'WaterBodyFlow',
            ],
        }),
        time: slot.singleton(Time.schema),
    };
    override readonly pipelines: readonly PipelineDescriptor[] = [PIPELINE];
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx> = {
        '*': {
            slotsResolved: 'ignore',
            framePrepare: {
                to: 'idle',
                run: (_e, c) => {
                    this.steps = (c.bound.slots.time.resource as Time).data.steps;
                },
            },
            slotChanged: 'ignore',
            slotLost: 'ignore',
            pipelinesCompiled: 'ignore',
            bindGroupReplaced: 'ignore',
            poolReallocated: 'ignore',
        },
    };

    /** Passos de física no quadro (0: os solvers não rodaram, nada a aplicar). */
    private steps = 0;

    dispatch(frame: Frame, bound: BoundFlow<RigidReactionSlots>): void {
        const count = bound.slots.bodies.count;
        if (this.steps === 0 || count === 0) return;
        const p = bound.compute(PIPELINE.id);
        frame.compute('RigidReactionFlow', (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
        });
    }
}
