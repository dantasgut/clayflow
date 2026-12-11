import type { Frame } from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import type { BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { FlowWork, type WorkContext } from '../../../scene/flows/FlowWork';
import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import {
    slot,
    type EntitiesSlot,
    type PoolSlot,
    type PoolsSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { Time } from '../../../scene/time/Time';
import { Transform } from '../../scene/Transform';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { Collider } from '../colliders/Collider';
import { COLLIDER_POOL_KEYS, ColliderSet } from '../colliders/ColliderSet';
import { SurfaceCollider } from '../colliders/SurfaceCollider';
import { GravityField } from '../forcefields/GravityField';
import { CharacterController } from './CharacterController';
import { RayQuery } from './RayQuery';
import { SpatialQueryParamsSchema, spatialQuery } from './shaders';

/** Slots do estágio das consultas espaciais. */
export interface SpatialQuerySlots extends SlotMap {
    /** As consultas (`RayQuery`) e os acertos delas. */
    readonly queries: PoolSlot<true>;
    readonly hits: PoolSlot<true>;
    /** O que a aplicação manda a cada personagem (`CharacterController`) e o estado dele. */
    readonly inputs: PoolSlot<true>;
    readonly states: PoolSlot<true>;
    /** As entidades dos personagens: a posição no `Transform` delas é escrita aqui. */
    readonly characters: EntitiesSlot;
    /** Pools dos colliders. */
    readonly colliderPools: PoolsSlot;
    /** O pool dos corpos rígidos donos de colliders, como o solver rígido os deixa no quadro. */
    readonly bodyPools: PoolsSlot;
    /** Entidades com collider. */
    readonly colliders: EntitiesSlot;
    /** O tempo da cena (os passos do quadro). */
    readonly time: SingletonSlot<false>;
    /** A gravidade (sem ela, 0, −9,81, 0). */
    readonly gravity: SingletonSlot<true>;
    /** Os colliders e os parâmetros. */
    readonly work: WorkSlot<SpatialQueryWork>;
}

/** O Resource de trabalho das consultas espaciais. */
export class SpatialQueryWork extends FlowWork {
    /** Sem dado próprio: só os descritores das partes. */
    static readonly schema = new StructSchema('SpatialQueryWork', {});
}

type Ctx = TransitionContext<SpatialQuerySlots>;

const RAY: PipelineDescriptor = {
    id: 'spatial_ray',
    role: 'compute',
    shader: spatialQuery,
    entryPoints: ['spatial_ray_main'],
};
const CHARACTER: PipelineDescriptor = {
    id: 'spatial_character',
    role: 'compute',
    shader: spatialQuery,
    entryPoints: ['spatial_character_main'],
};

/**
 * SpatialQueryFlow — as consultas espaciais contra os colliders da cena (P9). Na fase `physics`, depois do solver
 * rígido, resolve na GPU cada `RayQuery` (o raio ou a esfera lançados: o ponto, a distância e a normal do primeiro
 * collider no caminho) e move cada `CharacterController` (a cápsula que anda, cai e escorrega contra os colliders, com
 * a posição publicada no `Transform` da entidade). Os colliders são os do `ColliderSet`: planos, caixas, esferas,
 * superfícies e malhas, com a pose dos corpos rígidos do quadro. Cada pipeline existe enquanto o pool dele existe.
 */
export class SpatialQueryFlow extends Flow<SpatialQuerySlots, 'idle'> {
    readonly type = 'SpatialQueryFlow';
    override readonly uses: readonly FrameAccess[] = [use.pool(SurfaceCollider.cellSchema.name)];
    readonly slots: SpatialQuerySlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly resources: ResourceDirectory;
    private readonly workContext: WorkContext;
    private readonly colliderSet: ColliderSet;
    /** Refazer os mapas dos colliders: só um evento marca. */
    private collidersDirty = true;
    private rayPrepared = false;
    private characterPrepared = false;
    /** Reescrever os parâmetros: só um evento marca (os slots, a gravidade). */
    private paramsDirty = true;
    /** Passos de física no quadro (0: nada se moveu). */
    private steps = 0;
    private readonly stopListening: () => void;

    constructor(ctx: FlowContext) {
        super();
        this.resources = ctx.resources;
        const work = new SpatialQueryWork();
        this.workContext = { core: ctx.core, resources: ctx.resources, work };
        work.use({ descriptors: (): GPUDescriptor[] => [PARAMS] });
        this.colliderSet = new ColliderSet(this.workContext, ctx.world, {
            discriminator: 'query_colliders',
        });
        this.slots = {
            queries: slot.pool(RayQuery.schema.name, { optional: true }),
            hits: slot.pool(RayQuery.hitSchema.name, { optional: true, access: 'write' }),
            inputs: slot.pool(CharacterController.inputSchema.name, { optional: true }),
            states: slot.pool(CharacterController.stateSchema.name, {
                optional: true,
                access: 'readWrite',
            }),
            characters: slot.entities({
                all: [CharacterController, Transform],
                owns: [[Transform, 'transform']],
            }),
            colliderPools: slot.pools([...COLLIDER_POOL_KEYS], { access: 'read' }),
            bodyPools: slot.pools([LCPSchema.name], { access: 'read', after: ['LCPFlow'] }),
            colliders: slot.entities({ all: [Collider] }),
            time: slot.singleton(Time.schema),
            gravity: slot.singleton(GravityField.schema, { optional: true }),
            work: slot.work(() => work),
        };
        this.stopListening = ctx.events.on('resourceReady', (e) => {
            if (e.payload.resource instanceof GravityField) this.paramsDirty = true;
        });
        const changed = {
            to: 'idle' as const,
            run: (_e: unknown, c: Ctx): void => {
                this.colliderSet.markDirty();
                this.syncColliders(c);
                this.preparePipelines(c);
                this.paramsDirty = true;
            },
        };
        this.transitions = {
            '*': {
                slotsResolved: changed,
                slotChanged: changed,
                slotLost: changed,
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type === 'poolReallocated')
                            this.colliderSet.onPoolReallocated(e.poolKey);
                        this.syncColliders(c);
                    },
                },
                // Entidades com collider entram ou saem em massa: só marca; a reconstrução é uma por quadro.
                entitiesChanged: {
                    to: 'idle',
                    run: () => {
                        this.colliderSet.markDirty();
                        this.collidersDirty = true;
                    },
                },
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.steps = (c.bound.slots.time.resource as Time).data.steps;
                        this.syncMarked(c);
                        this.writeParams(c);
                    },
                },
            },
        };
    }

    /** Solta a escuta do barramento. */
    override dispose(): void {
        this.stopListening();
    }

    dispatch(frame: Frame, bound: BoundFlow<SpatialQuerySlots>): void {
        if (this.steps === 0) return;
        const characters = bound.slots.states?.count ?? 0;
        if (this.characterPrepared && characters > 0) {
            const p = bound.compute(CHARACTER.id);
            frame.compute('SpatialQueryFlow.character', (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind);
                pass.dispatch.invocations(characters, WORKGROUP_SIZE.value);
            });
        }
        const queries = bound.slots.queries?.count ?? 0;
        if (this.rayPrepared && queries > 0) {
            const p = bound.compute(RAY.id);
            frame.compute('SpatialQueryFlow.ray', (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind);
                pass.dispatch.invocations(queries, WORKGROUP_SIZE.value);
            });
        }
    }

    private syncColliders(ctx: Ctx): void {
        this.collidersDirty = false;
        if (this.colliderSet.refresh()) ctx.bind(this.colliderSet.sources());
    }

    /** Os colliders marcados por um evento (entraram ou saíram em massa): refeitos uma vez, no quadro seguinte. */
    private syncMarked(ctx: Ctx): void {
        if (!this.collidersDirty) return;
        this.syncColliders(ctx);
    }

    /** O pipeline das consultas e o dos personagens seguem os pools deles. */
    private preparePipelines(ctx: Ctx): void {
        const s = ctx.bound.slots;
        const ray = s.queries !== undefined && s.hits !== undefined;
        const character = s.inputs !== undefined && s.states !== undefined;
        if (ray !== this.rayPrepared) {
            this.rayPrepared = ray;
            if (ray) ctx.prepare(RAY);
            else ctx.release(RAY.id);
        }
        if (character !== this.characterPrepared) {
            this.characterPrepared = character;
            if (character) ctx.prepare(CHARACTER);
            else ctx.release(CHARACTER.id);
        }
    }

    /** Quando um evento marca: a gravidade da cena. */
    private writeParams(ctx: Ctx): void {
        if (!this.paramsDirty) return;
        this.paramsDirty = false;
        const gravity = ctx.bound.slots.gravity?.resource as GravityField | undefined;
        const g = gravity?.uniformAcceleration() ?? [0, -9.81, 0, 0];
        this.resources.writeNow(
            this.workContext.work,
            PARAMS.id,
            SpatialQueryParamsSchema.pack({ gravity: [g[0] ?? 0, g[1] ?? 0, g[2] ?? 0, 0] }),
        );
    }
}

const PARAMS: GPUDescriptor = {
    id: 'query_params',
    role: 'uniform',
    schema: SpatialQueryParamsSchema,
    upload: 'never',
};
