import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { AnyBufferSpec, Frame } from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { splitPosition } from '../../../scene/descriptors/blockPosition';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Flow } from '../../../scene/flows/Flow';
import type {
    BindingKey,
    BindingSource,
    BoundFlow,
    TransitionContext,
} from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { FlowWork, type WorkContext, type WorkPart } from '../../../scene/flows/FlowWork';
import { slot, type EntitiesSlot, type SlotMap, type WorkSlot } from '../../../scene/flows/slots';
import type { EntityId } from '../../../scene/world/EntityId';
import type { World } from '../../../scene/world/World';
import { wordBuffer } from '../../gpu/compute/schemas';
import { particlePoolResource } from '../../material/renderResources';
import { FogVolume } from '../../media/FogVolume';
import { EffectParticleSchema } from '../EmitterSchemas';
import { particleLifeSchema } from '../ParticleLife';
import { ParticleDeposit } from './ParticleDeposit';
import {
    particleDepositOf,
    particleDepositResolve,
    particleDepositResources as R,
} from './shaders';

/** Slots do estágio do depósito. */
export interface ParticleDepositSlots extends SlotMap {
    /** Os depósitos da cena. */
    readonly deposits: EntitiesSlot;
    /** O espaço de trabalho: por depósito, as palavras dele e as somas. */
    readonly work: WorkSlot<ParticleDepositWork>;
}

/** Resource de trabalho do `ParticleDepositFlow`: as palavras e as somas de cada depósito. */
class ParticleDepositWork extends FlowWork {
    static readonly schema = new StructSchema('ParticleDepositWork', {});
}

type Ctx = TransitionContext<ParticleDepositSlots>;

/** Palavras do depósito (`pd_body`, ver `particle_deposit.wgsl`). */
const BODY_WORDS = 24;
/** Somas por nó da grade (o peso, a temperatura e a cor). */
const SUMS = 5;

/** O estado de um depósito: os buffers dele no trabalho e os dois kernels ligados. */
interface DepositState {
    nodes: number;
    serial: number;
    /** O depósito e a resolução, ou `undefined` enquanto falta algum buffer. */
    kernels: { readonly deposit: string; readonly resolve: string } | undefined;
    boundKey: string;
    wordsKey: string;
    /** Partículas do sistema (as invocações do depósito). */
    count: number;
}

/**
 * ParticleDepositFlow — o depósito das partículas nos volumes de névoa (spec 047, T049): para cada `ParticleDeposit`, a
 * cada quadro, um despacho por partícula soma os pesos nos nós da grade do volume (ponto fixo, soma atômica) e um por
 * nó converte as somas na grade (`FogVolume.grid`) e as zera. Roda depois do passo das partículas e antes de a névoa
 * ler a grade (a ordem sai dos acessos declarados). As palavras de cada depósito são escritas quando ele, o sistema ou
 * o volume mudam; por quadro, só os despachos.
 */
export class ParticleDepositFlow extends Flow<ParticleDepositSlots, 'idle'> {
    readonly type = 'ParticleDepositFlow';
    /** As partículas e a vida dos sistemas (depois do passo delas) e a grade dos volumes, que o estágio escreve. */
    override readonly uses: readonly FrameAccess[] = [
        use.pool(EffectParticleSchema.name, { access: 'read', after: ['EmitterFlow'] }),
        use.pool(particleLifeSchema(EffectParticleSchema).name, { access: 'read' }),
        use.resource(FogVolume, 'grid', { access: 'write' }),
    ];
    readonly slots: ParticleDepositSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly world: World;
    private readonly resources: ResourceDirectory;
    private readonly work: WorkContext;
    private readonly states = new Map<EntityId, DepositState>();
    /** Os depósitos prontos, na ordem dos despachos do quadro. */
    private plan: DepositState[] = [];
    private serial = 0;
    private dirty = true;
    private readonly ids = new WeakMap<object, number>();
    private nextId = 1;
    private readonly offs: readonly (() => void)[];

    constructor(ctx: FlowContext) {
        super();
        this.world = ctx.world;
        this.resources = ctx.resources;
        const work = new ParticleDepositWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            deposits: slot.entities({ all: [ParticleDeposit] }),
            work: slot.work(() => work),
        };
        const part: WorkPart = { descriptors: () => this.descriptors() };
        work.use(part);
        const mark = (): void => {
            this.dirty = true;
        };
        // Um buffer do trabalho, um pool ou a grade de um volume alocados ou realocados; um recurso enviado (o volume
        // mudou de lugar, o depósito de quantidade).
        this.offs = [
            ctx.events.on('resourceAllocated', mark),
            ctx.events.on('poolCreated', mark),
            ctx.events.on('resourceReady', mark),
            ctx.events.on('entitiesRecomposed', mark),
        ];
        this.transitions = {
            '*': {
                slotsResolved: { to: 'idle', run: mark },
                slotChanged: { to: 'idle', run: mark },
                slotLost: 'ignore',
                poolReallocated: { to: 'idle', run: mark },
                entitiesChanged: { to: 'idle', run: mark },
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.sync(c);
                    },
                },
            },
        };
    }

    /** Os despachos do quadro: por depósito, a soma das partículas e a grade pelas somas, num passe só. */
    dispatch(frame: Frame, _bound: BoundFlow<ParticleDepositSlots>): void {
        if (this.plan.length === 0) return;
        const pipelines = this.work.work.pipelines;
        frame.compute('ParticleDepositFlow', (pass) => {
            for (const s of this.plan) {
                // O depósito cujos kernels ainda compilam espera (a grade fica como está).
                if (
                    s.kernels === undefined
                    || pipelines.compute(s.kernels.deposit) === undefined
                    || pipelines.compute(s.kernels.resolve) === undefined
                )
                    continue;
                pipelines.use(pass.bind, s.kernels.deposit);
                pass.dispatch.invocations(s.count, WORKGROUP_SIZE.value);
                pipelines.use(pass.bind, s.kernels.resolve);
                pass.dispatch.invocations(s.nodes, WORKGROUP_SIZE.value);
            }
        });
    }

    override dispose(): void {
        for (const off of this.offs) off();
    }

    private descriptors(): readonly GPUDescriptor[] {
        const out: GPUDescriptor[] = [];
        for (const [entity, s] of this.states) {
            const p = this.prefix(entity, s);
            out.push(
                wordBuffer(`${p}:body`, BODY_WORDS * 4),
                wordBuffer(`${p}:sums`, s.nodes * SUMS * 4),
            );
        }
        return out;
    }

    /**
     * Os depósitos da cena (por evento): os que saíram soltam os kernels; as somas são refeitas quando a grade muda de
     * tamanho; os kernels, quando o pool do sistema, a vida, a grade ou os buffers do trabalho mudam; as palavras são
     * escritas quando mudam. O plano do quadro só tem os depósitos completos.
     */
    private sync(ctx: Ctx): void {
        if (!this.dirty) return;
        this.dirty = false;
        const entries = ctx.bound.slots.deposits.entries;
        const keep = new Set(entries.map((e) => e.entityId));
        let reshaped = false;
        for (const [entity, s] of this.states) {
            if (keep.has(entity)) continue;
            this.release(s);
            this.states.delete(entity);
            reshaped = true;
        }
        for (const entry of entries) {
            const deposit = entry.get(ParticleDeposit);
            const size = deposit.to.data.gridSize;
            const nodes = size[0]! * size[1]! * size[2]!;
            let s = this.states.get(entry.entityId);
            if (s === undefined) {
                s = {
                    nodes: 0,
                    serial: 0,
                    kernels: undefined,
                    boundKey: '',
                    wordsKey: '',
                    count: 0,
                };
                this.states.set(entry.entityId, s);
            }
            if (nodes !== s.nodes) {
                this.release(s);
                s.nodes = nodes;
                s.serial = this.serial++;
                s.boundKey = '';
                s.wordsKey = '';
                reshaped = true;
            }
        }
        if (reshaped) this.work.work.refresh();
        const plan: DepositState[] = [];
        for (const entry of entries) {
            const s = this.states.get(entry.entityId)!;
            if (this.bind(entry.entityId, entry.get(ParticleDeposit), s)) plan.push(s);
            // O que falta (um buffer que a C2 aloca depois do pedido, um sistema fora da cena) é conferido de novo.
            else this.dirty = true;
        }
        this.plan = plan;
    }

    /** Escreve as palavras do depósito e liga os kernels dele; `false` enquanto falta alguma coisa. */
    private bind(entity: EntityId, deposit: ParticleDeposit, s: DepositState): boolean {
        const system = deposit.from;
        const fog = deposit.to;
        const p = this.prefix(entity, s);
        const body = this.buffer(`${p}:body`);
        const sums = this.buffer(`${p}:sums`);
        const grid = this.resources.bufferOf(fog, 'grid');
        const poolKey = this.resources.poolKeyForResource(system);
        const owner = this.world.entityIdOfResource(system);
        const pool = poolKey === undefined ? undefined : this.resources.poolBufferSpec(poolKey);
        const range =
            poolKey === undefined || owner === undefined
                ? undefined
                : this.resources.poolRangeOf(poolKey, owner);
        if (
            body === undefined
            || sums?.subkind !== 'storage'
            || grid?.subkind !== 'storage'
            || pool === undefined
            || range === undefined
            || owner === undefined
        )
            return false;
        const schema = system.particleSchema;
        const lifeKey = particleLifeSchema(schema).name;
        const life = this.resources.poolBufferSpec(lifeKey);
        const lifeRange = this.resources.poolRangeOf(lifeKey, owner);
        const local = [0, 0, 0, 0];
        const block = [0, 0, 0, 0];
        splitPosition(fog.data.center, local, block);
        const words = new Uint32Array(BODY_WORDS);
        const floats = new Float32Array(words.buffer);
        const ints = new Int32Array(words.buffer);
        words.set([
            range.first,
            schema.stride / 16,
            schema.offsetOf('pos') / 16,
            schema.fields.has('block') ? schema.offsetOf('block') / 16 : NONE.value,
            life === undefined || lifeRange === undefined ? NONE.value : lifeRange.first,
            schema === EffectParticleSchema ? schema.offsetOf('color') / 16 : NONE.value,
            (deposit.temperature ? 1 : 0) | (deposit.color ? 2 : 0),
            fog.data.gridWords,
            fog.data.gridSize[0]!,
            fog.data.gridSize[1]!,
            fog.data.gridSize[2]!,
            system.count,
        ]);
        ints.set([block[0]!, block[1]!, block[2]!], 12);
        floats.set([local[0]!, local[1]!, local[2]!, deposit.data.amount], 16);
        floats.set([...fog.data.extent.slice(0, 3), deposit.data.temperature], 20);
        const wordsKey = words.join(':');
        if (wordsKey !== s.wordsKey) {
            this.resources.writeNow(this.work.work, `${p}:body`, words);
            s.wordsKey = wordsKey;
        }
        s.count = system.count;
        const look = system.attributes.look;
        const boundKey = [pool, life ?? pool, body, sums, grid, look]
            .map((o) => this.idOf(o))
            .join(':');
        if (boundKey === s.boundKey && s.kernels !== undefined) return true;
        this.release(s);
        const pipelines = this.work.work.pipelines;
        s.kernels = {
            deposit: pipelines.kernel({
                discriminator: `${p}:deposit`,
                shader: particleDepositOf(look),
                entryPoint: 'particle_deposit_main',
                bindings: new Map<BindingKey, BindingSource>([
                    [particlePoolResource, pool],
                    [R.body, body as BindingSource],
                    [R.life, life ?? pool],
                    [R.sums, sums],
                ]),
            }),
            resolve: pipelines.kernel({
                discriminator: `${p}:resolve`,
                shader: particleDepositResolve,
                entryPoint: 'particle_deposit_resolve_main',
                bindings: new Map<BindingKey, BindingSource>([
                    [R.body, body as BindingSource],
                    [R.sums, sums],
                    [R.grid, grid],
                ]),
            }),
        };
        s.boundKey = boundKey;
        return true;
    }

    private release(s: DepositState): void {
        if (s.kernels === undefined) return;
        this.work.work.pipelines.release(s.kernels.deposit);
        this.work.work.pipelines.release(s.kernels.resolve);
        s.kernels = undefined;
    }

    private prefix(entity: EntityId, s: DepositState): string {
        return `particle_deposit:${entity}:${s.serial}`;
    }

    private buffer(id: string): AnyBufferSpec | undefined {
        return this.resources.bufferOf(this.work.work, id);
    }

    private idOf(o: object): number {
        let id = this.ids.get(o);
        if (id === undefined) {
            id = this.nextId++;
            this.ids.set(o, id);
        }
        return id;
    }
}
