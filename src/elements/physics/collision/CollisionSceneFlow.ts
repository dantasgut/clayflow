import type { Frame } from '../../../scene/contracts/gpu';
import type { Resource } from '../../../scene/contracts/Resource';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import { Flow } from '../../../scene/flows/Flow';
import type { TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import {
    slot,
    type EntitiesSlot,
    type PoolsSlot,
    type SingletonSlot,
    type SlotMap,
} from '../../../scene/flows/slots';
import type { World } from '../../../scene/world/World';
import { RigidBody } from '../bodies/RigidBody';
import { Collider } from '../colliders/Collider';
import { ParticlePhysics } from '../ParticlePhysics';
import { SurfacePhysics } from '../wetting/SurfacePhysics';
import { COLLIDER_POOLS, CollisionScene } from './CollisionScene';

/** Os descritores do `CollisionScene` que o estágio escreve (os buffers mínimos ninguém escreve). */
const WRITTEN = [
    'counts',
    'owners',
    'surfaces',
    'large',
    ...COLLIDER_POOLS.map((s) => `owners:${s.name}`),
] as const;

/** Slots do estágio da cena de colisão. */
export interface CollisionSceneSlots extends SlotMap {
    /** A cena de colisão (sem ela o estágio não faz nada). */
    readonly collision: SingletonSlot<false>;
    /** Os pools dos registros de collider (cada um presente ou não): a realocação refaz os mapas. */
    readonly colliderPools: PoolsSlot;
    /** As entidades com collider: entradas e saídas refazem os mapas. */
    readonly colliders: EntitiesSlot;
}

type Ctx = TransitionContext<CollisionSceneSlots>;

/** O recurso muda o que a cena de colisão deriva (um collider, o corpo dono, a superfície física, a âncora)? */
const concerns = (r: Resource): boolean =>
    r instanceof Collider
    || r instanceof RigidBody
    || r instanceof SurfacePhysics
    || r instanceof ParticlePhysics;

/**
 * CollisionSceneFlow — mantém a cena de colisão (spec 046, R1): os dados derivados dos colliders, uma vez por cena,
 * lidos por todo estágio que colide. Refaz o `CollisionScene` por evento (collider, corpo dono ou superfície física
 * que entra ou sai, pool realocado, âncora das partículas mudada), uma vez por quadro no máximo, antes dos estágios
 * que o leem (a ordem do quadro sai da escrita declarada no slot). Não grava nada na GPU por quadro.
 */
export class CollisionSceneFlow extends Flow<CollisionSceneSlots, 'idle'> {
    readonly type = 'CollisionSceneFlow';
    readonly slots: CollisionSceneSlots = {
        collision: slot.singleton(CollisionScene.schema, {
            access: 'write',
            descriptors: WRITTEN,
        }),
        // Só os registros, escritos pela CPU. O campo das superfícies e os corpos donos não entram: daqui só se leem os
        // slots deles (CPU), não o que os estágios deles gravam no quadro — a ordem do quadro não depende deles.
        colliderPools: slot.pools(
            COLLIDER_POOLS.map((s) => s.name),
            { access: 'read' },
        ),
        colliders: slot.entities({ all: [Collider] }),
    };
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly world: World;
    private readonly resources: ResourceDirectory;
    private readonly offs: readonly (() => void)[];
    /** Os mapas esperam ser refeitos: só um evento marca. */
    private dirty = true;

    constructor(ctx: FlowContext) {
        super();
        this.world = ctx.world;
        this.resources = ctx.resources;
        const mark = (): void => {
            this.dirty = true;
        };
        this.offs = [
            ctx.events.on('resourcesChanged', (e) => {
                if (e.added.some(concerns) || e.removed.some(concerns)) mark();
            }),
            ctx.events.on('resourceReady', (e) => {
                const r = e.payload.resource;
                if (r instanceof ParticlePhysics || r instanceof SurfacePhysics) mark();
            }),
        ];
        const marked = { to: 'idle' as const, run: mark };
        this.transitions = {
            '*': {
                slotsResolved: marked,
                slotChanged: marked,
                entitiesChanged: marked,
                poolReallocated: marked,
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        if (!this.dirty) return;
                        this.dirty = false;
                        (c.bound.slots.collision.resource as CollisionScene).rebuild(
                            this.world,
                            this.resources,
                        );
                    },
                },
            },
        };
    }

    dispatch(_frame: Frame, _bound: unknown): void {
        // Nada na GPU: os dados derivados são enviados pela C2 quando mudam.
    }

    override dispose(): void {
        for (const off of this.offs) off();
    }
}
