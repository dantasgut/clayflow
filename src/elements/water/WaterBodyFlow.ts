import type { Frame } from '../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { Flow } from '../../scene/flows/Flow';
import type { BoundFlow, TransitionContext } from '../../scene/flows/FlowBinding';
import type { FlowTransitions } from '../../scene/flows/FlowTransitions';
import { use, type FrameAccess } from '../../scene/flows/frameAccess';
import { slot, type PoolsSlot, type SingletonSlot, type SlotMap } from '../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import { Time } from '../../scene/time/Time';
import { LCPSchema } from '../physics/bodies/schemas/LCPSchema';
import { RigidReactionSchema } from '../physics/bodies/schemas/RigidReactionSchema';
import { COLLIDER_POOL_KEYS, CollisionScene } from '../physics/collision/CollisionScene';
import { SurfaceCollider } from '../physics/colliders/SurfaceCollider';
import { GravityField } from '../physics/forcefields/GravityField';
import { ShallowWater } from './ShallowWater';
import { waterBodyKernels } from './shaders';
import { WaterBodies } from './WaterBodies';

/** Slots do `WaterBodyFlow`. */
export interface WaterBodySlots extends SlotMap {
    /** Os parâmetros (`WaterBodies`): sem ele na cena o estágio não grava nada. */
    readonly settings: SingletonSlot<true>;
    /** Pools dos colliders. */
    readonly colliderPools: PoolsSlot;
    /** Os corpos rígidos donos dos colliders, como o solver rígido os deixa no quadro. */
    readonly bodyPools: PoolsSlot;
    /** A cena de colisão (a tabela de formas). */
    readonly collision: SingletonSlot<false>;
    /** O tempo da cena (os passos do quadro). */
    readonly time: SingletonSlot<false>;
    /** A gravidade (sem ela, 0, −9,81, 0). */
    readonly gravity: SingletonSlot<true>;
}

type Ctx = TransitionContext<WaterBodySlots>;

const OCEAN: PipelineDescriptor = {
    id: 'water_body_ocean',
    role: 'compute',
    shader: waterBodyKernels.ocean,
    entryPoints: ['water_body_main'],
};
const SHALLOW: PipelineDescriptor = {
    id: 'water_body_shallow',
    role: 'compute',
    shader: waterBodyKernels.shallow,
    entryPoints: ['water_body_main'],
};

/**
 * O estágio dos corpos na água (spec 050, US7): na fase `physics`, depois do solver rígido, soma em cada corpo rígido o
 * empuxo e o arrasto da água ampla — o mar ou as águas rasas, conforme o `WaterBodies` da cena — por amostragem das
 * formas dos colliders dele, na reação dos corpos (`RigidReaction`); o `RigidReactionFlow` a aplica. O corpo boia com a
 * fração submersa da razão das densidades e é levado pela correnteza.
 */
export class WaterBodyFlow extends Flow<WaterBodySlots, 'idle'> {
    readonly type = 'WaterBodyFlow';
    override readonly uses: readonly FrameAccess[] = [
        use.pool(SurfaceCollider.cellSchema.name),
        use.pool(RigidReactionSchema.name, { access: 'accumulate' }),
        // A esteira nas águas rasas: o estágio delas aplica e zera a soma, depois.
        use.descriptor(ShallowWater.schema, 'wake', { access: 'accumulate' }),
        // A água que os corpos sentem é a do quadro anterior (a física vem antes das águas rasas no quadro).
        use.descriptor(ShallowWater.schema, 'ground', { previous: true }),
        use.descriptor(ShallowWater.schema, 'state', { previous: true }),
        use.descriptor(ShallowWater.schema, 'held', { previous: true }),
    ];
    readonly slots: WaterBodySlots = {
        settings: slot.singleton(WaterBodies.schema, { optional: true }),
        colliderPools: slot.pools([...COLLIDER_POOL_KEYS], { access: 'read' }),
        bodyPools: slot.pools([LCPSchema.name], { access: 'read', after: ['LCPFlow'] }),
        collision: slot.singleton(CollisionScene.schema),
        time: slot.singleton(Time.schema),
        gravity: slot.singleton(GravityField.schema, { optional: true }),
    };
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    /** O programa preparado (o da água do `WaterBodies`). */
    private prepared: PipelineDescriptor | undefined;
    /** Passos de física no quadro (0: nada se moveu) e as formas da tabela. */
    private steps = 0;
    private shapes = 0;

    constructor() {
        super();
        const changed = {
            to: 'idle' as const,
            run: (_e: unknown, c: Ctx): void => {
                this.prepare(c);
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: changed,
                slotChanged: changed,
                slotLost: changed,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: 'ignore',
                poolWritten: 'ignore',
                resourceReady: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.steps = (c.bound.slots.time.resource as Time).data.steps;
                        this.shapes = (
                            c.bound.slots.collision.resource as CollisionScene
                        ).indexLayout.shapes;
                        this.prepare(c);
                        this.writeGravity(c);
                    },
                },
            },
        };
    }

    dispatch(frame: Frame, bound: BoundFlow<WaterBodySlots>): void {
        if (this.prepared === undefined || this.steps === 0 || this.shapes === 0) return;
        const p = bound.compute(this.prepared.id);
        const shapes = this.shapes;
        frame.compute('WaterBodyFlow', (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(shapes, WORKGROUP_SIZE.value);
        });
    }

    /** O programa segue a água escolhida no `WaterBodies`. */
    private prepare(ctx: Ctx): void {
        const settings = ctx.bound.slots.settings?.resource as WaterBodies | undefined;
        const wanted =
            settings === undefined ? undefined : settings.water === 'shallow' ? SHALLOW : OCEAN;
        if (this.prepared === wanted) return;
        if (this.prepared !== undefined) ctx.release(this.prepared.id);
        if (wanted !== undefined) ctx.prepare(wanted);
        this.prepared = wanted;
    }

    /** A gravidade da cena nos parâmetros (só quando muda). */
    private writeGravity(ctx: Ctx): void {
        const settings = ctx.bound.slots.settings?.resource as WaterBodies | undefined;
        if (settings === undefined) return;
        const field = ctx.bound.slots.gravity?.resource as GravityField | undefined;
        const g = field?.uniformAcceleration() ?? [0, -9.81, 0, 0];
        const now = settings.data.gravity;
        if (now[0] === g[0] && now[1] === g[1] && now[2] === g[2]) return;
        settings.data.gravity = [g[0] ?? 0, g[1] ?? 0, g[2] ?? 0, 0];
    }
}
