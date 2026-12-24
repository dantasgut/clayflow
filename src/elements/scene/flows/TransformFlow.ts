import { WORKGROUP_SIZE as ENGINE_WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { Frame } from '../../../scene/contracts/gpu';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { SubstepCoupler } from '../../../scene/flows/Substeps';
import { GEOMETRY_ROUNDS } from '../../../scene/graph/geometryRounds';
import { Flow } from '../../../scene/flows/Flow';
import { FlowWork } from '../../../scene/flows/FlowWork';
import type { BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import {
    slot,
    type BoundEntities,
    type BoundPool,
    type EntitiesSlot,
    type ChannelSlot,
    type PoolSlot,
    type SingletonSlot,
    type SlotMap,
    type WorkSlot,
} from '../../../scene/flows/slots';
import type { EntityId } from '../../../scene/world/EntityId';
import type { World } from '../../../scene/world/World';
import { ExtensionPipelines } from '../../../scene/flows/ExtensionPipelines';
import { Time } from '../../../scene/time/Time';
import { TransformFunction } from '../../extension/TransformFunction';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { InstanceRange } from '../../geometry/InstanceRange';
import { Parent } from '../Parent';
import { Transform } from '../Transform';
import {
    transformCompose,
    transformComposeFn,
    transformInverse,
    transformLink,
    transformPoint,
} from './shaders';
import { bindPoints } from '../../../scene/shaders/bindPoints';
import {
    TransformFnGroupSchema,
    TransformFnPairSchema,
    TransformLevelSchema,
    TransformLinkSchema,
    TransformParamsSchema,
} from './TransformParams';

const WORKGROUP_SIZE = ENGINE_WORKGROUP_SIZE.value;

/** Slots do estágio de transformação. */
export interface TransformSlots extends SlotMap {
    /** Pool das intenções `Transform` (entrada da composição). */
    readonly transforms: PoolSlot<false>;
    /** Pool das matrizes de mundo `WorldTransform` (saída). */
    readonly worlds: PoolSlot<false>;
    /** A série das matrizes de mundo (spec 043): a composição anuncia que grava. */
    readonly worldsSeries: ChannelSlot<false>;
    /** Pool das inversas `WorldInverse` (saída sob demanda, spec 037: escrito só depois que um leitor o pede). */
    readonly inverses: PoolSlot<false>;
    /** Entidades com `Transform` (remoções recompõem). */
    readonly entities: EntitiesSlot;
    /** Entidades com `Transform` e `Parent` (a hierarquia opcional). */
    readonly children: EntitiesSlot;
    /** Entidades com faixa de instâncias (spec 049): as instâncias são filhas do dono do grafo. */
    readonly ranges: EntitiesSlot;
    /** Entidades com `Transform` e `TransformFunction` (spec 009; registros nos pools das formas, spec 031). */
    readonly functions: EntitiesSlot;
    /** Relógio da cena (tempo simulado das funções; sem relógio, 0). */
    readonly time: SingletonSlot<true>;
    /** O espaço de trabalho do estágio: parâmetros, elos, pares das funções e regiões por nível e grupo (spec 039). */
    readonly work: WorkSlot<TransformWork>;
}

/**
 * Resource de trabalho do `TransformFlow` (spec 039). Os elos e os pares das funções são listas globais compactadas,
 * montadas na CPU por nível e por grupo — descritores do trabalho pela capacidade (não por `Transform`).
 */
class TransformWork extends FlowWork {
    static readonly schema = new StructSchema('TransformWork', {});
}

/** Elos reservados na lista no primeiro uso (cresce em potências de 2). */
const MIN_LINKS = 64;
/** Pares (Transform, registro) reservados na lista das funções no primeiro uso (cresce em potências de 2). */
const MIN_PAIRS = 64;
/** Bit de `TransformLink.child` que marca filho com função (a local já está em `worlds`). */
const LINK_LOCAL_IN_WORLD = 0x80000000;

/** Um grupo de função: o pipeline e o trecho na lista de pares. */
interface FnGroup {
    readonly id: string;
    readonly first: number;
    readonly count: number;
}

/** `stale`: há intenção de `Transform` ainda não composta; `clean`: as matrizes de mundo estão em dia. */
export type TransformState = 'stale' | 'clean';

type Ctx = TransitionContext<TransformSlots>;

/**
 * Estágio de transformação — produz, na GPU, a matriz de mundo e a matriz de normais de cada `Transform` a partir da
 * sua intenção (posição, rotação, escala), com a convenção `M = T · R · S`. O resultado fica no pool
 * `WorldTransform` (mesmo slot do `Transform`), que os estágios de sombra e desenho leem por índice de instância.
 *
 * Slots: os pools `Transform` e `WorldTransform` (fornecedores `{ pool }` dos recursos) e as entidades com `Transform`. Reativo
 * pela tabela de transições: fica `stale` com `poolWritten` do pool `Transform`, entidades inseridas ou removidas,
 * pool realocado ou bind group substituído; em `stale`, `framePrepare` escreve a contagem (uma vez por quadro) e o
 * quadro grava a composição; `frameRecorded` volta a `clean` — numa cena parada não faz nada. Se o pool tem slots de
 * posse da GPU (a física publica a pose direto no `Transform`, spec 007), a composição roda todo quadro.
 *
 * Hierarquia opcional (`Parent`, spec 007, research R12): a lista de elos (filho, pai) ordenada por nível é mantida
 * por eventos — refeita só quando o conjunto de filhos, os pais ou a posse da GPU mudam — e enviada numa escrita. O
 * quadro compõe todos os slots (nível 0) e depois cada nível ≥ 1 sobre o seu trecho da lista, com
 * `world = world[pai] · T · R · S`; cada nível lê o anterior já composto (passes em ordem). Sem nenhum `Parent`, um
 * único despacho, como antes. Ciclo, pai sem `Transform` e `Parent` em `Transform` de posse da GPU são erro; pai
 * removido torna o filho raiz com aviso.
 *
 * Substituível: é o estágio padrão da fase `transform`. Registrar outro Flow nessa fase permite outras regras de
 * transformação — a base para a hierarquia opcional, para a função `transform` do usuário e para cadeias não
 * euclidianas do roadmap.
 */
/**
 * Os estágios que escrevem a intenção no pool `Transform` antes da composição (os `type`): os grafos de geometria (as
 * cópias), o solver rígido e o personagem. O estágio de consulta dos grafos (spec 049) escreve depois deles e da
 * composição; a rodada a refaz.
 */
const TRANSFORM_WRITERS = ['GraphFlow', 'LCPFlow', 'SpatialQueryFlow'] as const;

export class TransformFlow extends Flow<TransformSlots, TransformState> {
    readonly type: string = 'TransformFlow';
    readonly slots: TransformSlots;
    /** O pool `Transform` e os registros de todas as formas das funções `transform` (spec 031, R8). */
    override readonly listens = [Transform.schema, transformPoint];
    override readonly pipelines: readonly PipelineDescriptor[] = [
        {
            id: 'transform_compose',
            role: 'compute',
            shader: transformCompose,
            entryPoints: ['transform_compose_main'],
        },
        {
            id: 'transform_link',
            role: 'compute',
            shader: transformLink,
            entryPoints: ['transform_link_main'],
        },
        {
            id: 'transform_inverse',
            role: 'compute',
            shader: transformInverse,
            entryPoints: ['transform_inverse_main'],
        },
    ];
    protected readonly initialState = 'stale' as const;
    protected readonly transitions: FlowTransitions<
        TransformState,
        TransitionContext<TransformSlots>
    >;

    /**
     * O espaço de trabalho: parâmetros da composição (`TransformParams`), elos da hierarquia (`TransformLink`, por
     * nível), trecho de cada nível (região por nível, offset dinâmico), pares (slot do Transform, slot do registro)
     * das entidades com função e trecho/tempo de cada grupo de função (região por grupo, offset dinâmico).
     */
    private readonly work: TransformWork;
    /** A C2: o slot do registro de cada função (no pool da forma dela) e a escrita do trabalho. */
    private readonly pools: ResourceDirectory;
    private readonly world: World;
    /** Contagem escrita em `TransformParams` (-1 = ainda não escrita). */
    private writtenCount = -1;
    private linkCapacity = MIN_LINKS;
    private readonly levels: PerStepUniforms;
    /** Elos por nível ≥ 1 (`levelCounts[k]` = nível k + 1), da última reconstrução. */
    private levelCounts: readonly number[] = [];
    /** A hierarquia precisa ser refeita (filhos, pais ou posse mudaram). */
    private hierarchyDirty = false;
    /** Pai de cada filho com `Parent`, da última reconstrução (pais removidos são procurados aqui). */
    private parents = new Map<EntityId, EntityId>();
    /** Filhos cujo pai saiu da cena: raízes, já avisados. */
    private readonly orphans = new Set<EntityId>();
    /** `gpuOwned` do pool na última reconstrução (posse nova pode atingir um filho). */
    private ownedAtBuild = 0;
    /** Pipelines das `TransformFunction` presentes (um por código). */
    private readonly fnPipelines = new ExtensionPipelines<TransformFunction>();
    /** As funções (conjunto, códigos ou slots) mudaram desde a última sincronização. */
    private fnDirty = false;
    /** Grupos ativos (função compilada), na ordem da lista de pares. */
    private fnGroups: readonly FnGroup[] = [];
    /** Entidades cuja matriz local vem de uma função ativa (filhos marcados nos elos). */
    private fnEntities: ReadonlySet<EntityId> = new Set();
    private fnPairCapacity = MIN_PAIRS;
    private readonly fnGroupUniforms: PerStepUniforms;

    /**
     * @param round A instância das rodadas da geometria (spec 049; ver `TransformRoundFlow`): compõe de novo, depois
     *   de o estágio de consulta dos grafos gravar a intenção das cópias dele.
     */
    constructor(ctx: FlowContext, round = false) {
        super();
        const work = new TransformWork();
        this.work = work;
        this.pools = ctx.resources;
        this.world = ctx.world;
        // Parâmetros e listas escritos pela CPU quando mudam (`writeNow`, antes da gravação do quadro); as listas pela
        // capacidade (potências de 2).
        work.use({
            descriptors: () => [
                {
                    id: 'transform_params',
                    role: 'uniform',
                    schema: TransformParamsSchema,
                    upload: 'never',
                },
                {
                    id: 'transform_links',
                    role: 'storage-ro',
                    schema: TransformLinkSchema,
                    upload: 'never',
                    count: this.linkCapacity,
                },
                {
                    id: 'transform_fn_pairs',
                    role: 'storage-ro',
                    schema: TransformFnPairSchema,
                    upload: 'never',
                    count: this.fnPairCapacity,
                },
            ],
        });
        const workCtx = { core: ctx.core, resources: ctx.resources, work };
        this.levels = new PerStepUniforms(workCtx, {
            id: 'transform_level',
            schema: TransformLevelSchema,
        });
        this.levels.reserve(1);
        this.fnGroupUniforms = new PerStepUniforms(workCtx, {
            id: 'transform_fn_group',
            schema: TransformFnGroupSchema,
        });
        this.fnGroupUniforms.reserve(1);
        this.slots = {
            // O estágio compõe a intenção como os estágios de antes dele a deixam; os grafos que consultam a cena (spec 049)
            // escrevem a das cópias deles depois, e a rodada (`TransformRoundFlow`) a compõe.
            transforms: slot.pool(
                Transform.schema.name,
                round ? { access: 'read' } : { access: 'read', after: TRANSFORM_WRITERS },
            ),
            worlds: slot.pool(
                Transform.worldSchema.name,
                round ? { access: 'readWrite', after: ['TransformFlow'] } : undefined,
            ),
            // A série das matrizes de mundo (spec 043): gravar gira para a outra fatia.
            worldsSeries: slot.poolChannel(Transform.worldSchema.name),
            inverses: slot.pool(Transform.worldInverseSchema.name, {
                access: 'write',
                ...(round ? { after: ['TransformFlow'] } : {}),
            }),
            entities: slot.entities({ all: [Transform] }),
            children: slot.entities({ all: [Transform, Parent] }),
            // As instâncias de peças de grafos (spec 049): cada slot da faixa é filho do dono do grafo.
            ranges: slot.entities({ all: [Transform, InstanceRange] }),
            functions: slot.entities({ all: [Transform, TransformFunction] }),
            time: slot.singleton(Time.schema, { optional: true }),
            work: slot.work(() => work),
        };
        const stale = { to: 'stale' as const };
        const fnChanged = {
            to: 'stale' as const,
            run: (): void => {
                this.fnDirty = true;
            },
        };
        this.transitions = {
            '*': {
                // Conjuntos (re)resolvidos: a hierarquia e as funções são refeitas a partir das entradas atuais.
                slotsResolved: {
                    to: 'stale',
                    run: () => {
                        this.hierarchyDirty = true;
                        this.fnDirty = true;
                    },
                },
                slotLost: fnChanged,
                slotChanged: fnChanged,
                // Uma função compilada passa a valer; a rejeitada sai (a anterior continua).
                pipelinesCompiled: {
                    to: 'stale',
                    run: (e, c) => {
                        if (e.type !== 'pipelinesCompiled' || e.pipeline === undefined) return;
                        if (this.fnPipelines.compiled(e.pipeline, c).length > 0)
                            this.fnDirty = true;
                    },
                },
                pipelineRejected: {
                    to: 'stale',
                    run: (e, c) => {
                        if (e.type === 'pipelineRejected') this.fnPipelines.rejected(e.pipeline, c);
                    },
                },
                resourceReady: stale,
                // Registro de função escrito: valores (nada a fazer) ou código novo (revisão).
                poolWritten: {
                    to: 'stale',
                    run: (e) => {
                        if (e.type === 'poolWritten' && transformPoint.isRecord(e.schema))
                            this.fnDirty = true;
                    },
                },
                entitiesChanged: {
                    to: 'stale',
                    run: (e) => {
                        if (e.type !== 'entitiesChanged') return;
                        this.hierarchyChanged(e.slot, e.removed);
                        if (e.slot === 'functions' || e.slot === 'entities') this.fnDirty = true;
                    },
                },
                poolReallocated: fnChanged,
                bindGroupReplaced: stale,
            },
            stale: {
                framePrepare: {
                    to: 'stale',
                    run: (_e, c) => {
                        this.syncFunctions(c);
                        this.prepareHierarchy(c);
                        this.writeCount(c);
                    },
                },
                frameRecorded: { to: 'clean' },
            },
            // Com slots de posse da GPU (pose escrita pela física) ou funções (dependem do tempo), a composição roda todo
            // quadro.
            clean: {
                framePrepare: {
                    to: 'clean',
                    run: (_e, c) => {
                        if (c.bound.slots.transforms.gpuOwned === 0 && this.fnGroups.length === 0)
                            return;
                        this.prepareHierarchy(c);
                        this.writeCount(c);
                    },
                },
                frameRecorded: 'ignore',
            },
        };
    }

    /** Grava a composição quando há intenção pendente (`stale`). */
    dispatch(frame: Frame, bound: BoundFlow<TransformSlots>): void {
        const transforms = bound.slots.transforms;
        if (this.state !== 'stale' && transforms.gpuOwned === 0 && this.fnGroups.length === 0)
            return;
        const count = transforms.count;
        if (count === 0) return;
        const p = bound.compute('transform_compose');
        // A composição grava todas as matrizes: a fatia nova da série fica inteira (spec 043).
        bound.slots.worldsSeries.written();
        frame.compute('TransformFlow', (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(count, WORKGROUP_SIZE);
        });
        // Funções do usuário: um despacho por grupo, sobre a matriz do TRS já composta (spec 009).
        this.fnGroups.forEach((group, k) => {
            const fn = bound.compute(group.id);
            if (!fn.ready) return;
            frame.compute('TransformFlow.function', (pass) => {
                pass.bind.setPipeline(fn.spec);
                fn.bindTo(pass.bind, { draw: [this.fnGroupUniforms.offset(k)] });
                pass.dispatch.invocations(group.count, WORKGROUP_SIZE);
            });
        });
        if (this.levelCounts.length > 0) {
            // Um passe por nível, em ordem: cada nível lê as matrizes do anterior já compostas.
            const link = bound.compute('transform_link');
            this.levelCounts.forEach((links, k) => {
                frame.compute('TransformFlow.level', (pass) => {
                    pass.bind.setPipeline(link.spec);
                    link.bindTo(pass.bind, { draw: [this.levels.offset(k)] });
                    pass.dispatch.invocations(links, WORKGROUP_SIZE);
                });
            });
        }
        // As inversas, depois de todas as matrizes de mundo — só com o pool pedido por algum leitor (spec 037).
        if (this.pools.poolInfo(Transform.worldInverseSchema.name)?.allocated !== true) return;
        const inverse = bound.compute('transform_inverse');
        frame.compute('TransformFlow.inverse', (pass) => {
            pass.bind.setPipeline(inverse.spec);
            inverse.bindTo(pass.bind);
            pass.dispatch.invocations(count, WORKGROUP_SIZE);
        });
    }

    /** Funções presentes: pipelines por código (ativos ao compilar) e os grupos refeitos. */
    private syncFunctions(ctx: Ctx): void {
        if (!this.fnDirty) return;
        this.fnDirty = false;
        const present = ctx.bound.slots.functions.entries.map((e) => e.get(TransformFunction));
        // Um pipeline por código (`transform_fn:<módulo>`), compartilhado pelas funções com o mesmo código.
        for (const fn of present) {
            const module = fn.module;
            this.fnPipelines.select(
                fn,
                { key: module.name, id: `transform_fn:${module.name}` },
                ({ id }) =>
                    ctx.prepare({
                        id,
                        role: 'compute',
                        shader: bindPoints(transformComposeFn, new Map([[transformPoint, module]])),
                        entryPoints: ['transform_compose_fn_main'],
                        verify: true,
                        extensions: [fn],
                    }).ready,
            );
        }
        this.fnPipelines.retain(ctx, present);
        this.rebuildPairs(ctx);
    }

    /**
     * Pares `TransformFnPair` (slot do Transform, slot do registro no pool da forma da função) por função ativa,
     * agrupados; entidades com função ativa.
     */
    private rebuildPairs(ctx: Ctx): void {
        const { functions, transforms } = ctx.bound.slots;
        const byId = new Map<string, { transform: number; record: number }[]>();
        const withFn = new Set<EntityId>();
        for (const entry of functions.entries) {
            const fn = entry.get(TransformFunction);
            const id = this.fnPipelines.active(fn)?.id;
            if (id === undefined) continue;
            const t = transforms.slotOf(entry.entityId);
            const r = this.pools.poolSlotOf(fn.record.name, entry.entityId);
            if (t === undefined || r === undefined) continue;
            let list = byId.get(id);
            if (list === undefined) byId.set(id, (list = []));
            list.push({ transform: t, record: r });
            withFn.add(entry.entityId);
        }
        const changedSet =
            withFn.size !== this.fnEntities.size
            || [...withFn].some((id) => !this.fnEntities.has(id));
        if (changedSet) this.hierarchyDirty = true;
        this.fnEntities = withFn;
        const groups: FnGroup[] = [];
        let total = 0;
        for (const [id, pairs] of byId) {
            groups.push({ id, first: total, count: pairs.length });
            total += pairs.length;
        }
        this.fnGroups = groups;
        this.writeGroups();
        if (total === 0) return;
        if (total > this.fnPairCapacity) {
            let capacity = this.fnPairCapacity;
            while (capacity < total) capacity *= 2;
            this.fnPairCapacity = capacity;
            // A C2 realoca a lista e religa o fornecedor do trabalho.
            this.work.refresh();
        }
        const data = new Uint8Array(total * TransformFnPairSchema.stride);
        let at = 0;
        for (const pairs of byId.values()) {
            for (const pair of pairs) {
                TransformFnPairSchema.packInto(data, at * TransformFnPairSchema.stride, pair);
                at++;
            }
        }
        this.pools.writeNow(this.work, 'transform_fn_pairs', data);
    }

    /** O trecho de cada grupo de função, escrito quando os grupos mudam (o tempo é o do relógio da cena no kernel). */
    private writeGroups(): void {
        if (this.fnGroups.length === 0) return;
        this.fnGroupUniforms.reserve(this.fnGroups.length);
        this.fnGroups.forEach((g, k) => {
            this.fnGroupUniforms.write(k, { first: g.first, count: g.count });
        });
        this.fnGroupUniforms.flush(this.fnGroups.length);
    }

    /**
     * Mudança num conjunto: filhos entrando ou saindo, ou a saída de um pai, pedem a reconstrução da hierarquia. Pai
     * removido: os filhos dele viram raízes, com aviso.
     */
    private hierarchyChanged(slotName: string, removed: readonly EntityId[]): void {
        if (slotName === 'children' || slotName === 'ranges') {
            this.hierarchyDirty = true;
            for (const id of removed) this.orphans.delete(id);
            return;
        }
        if (slotName !== 'entities' || this.parents.size === 0 || removed.length === 0) return;
        const gone = new Set(removed);
        for (const [child, parent] of this.parents) {
            if (!gone.has(parent) || gone.has(child)) continue;
            this.orphans.add(child);
            this.hierarchyDirty = true;
            console.warn(
                `TransformFlow: o pai (entidade ${parent}) da entidade ${child} saiu da cena — a entidade ${child} `
                    + 'passa a ser raiz (matriz de mundo = local).',
            );
        }
    }

    /** Refaz a hierarquia quando algo mudou (ou a posse da GPU no pool mudou) e envia elos e níveis. */
    private prepareHierarchy(ctx: Ctx): void {
        const transforms = ctx.bound.slots.transforms;
        if (transforms.gpuOwned !== this.ownedAtBuild && this.parents.size > 0)
            this.hierarchyDirty = true;
        if (!this.hierarchyDirty) return;
        this.hierarchyDirty = false;
        this.ownedAtBuild = transforms.gpuOwned;
        const byLevel = buildLevels(
            ctx.bound.slots.children,
            transforms,
            this.orphans,
            this.fnEntities,
            ctx.bound.slots.ranges,
            (range) => this.world.entityIdOfResource(range.options.owner),
            (range) => this.pools.poolRangeOfResource(range, 'transform'),
        );
        this.parents = byLevel.parents;
        this.levelCounts = byLevel.levels.map((l) => l.length / 2);
        const total = byLevel.levels.reduce((n, l) => n + l.length / 2, 0);
        if (total > this.linkCapacity) {
            let capacity = this.linkCapacity;
            while (capacity < total) capacity *= 2;
            this.linkCapacity = capacity;
            // A C2 realoca a lista e religa o fornecedor do trabalho.
            this.work.refresh();
        }
        this.levels.reserve(Math.max(1, this.levelCounts.length));
        if (total === 0) return;
        const data = new Uint32Array(total * 2);
        let first = 0;
        byLevel.levels.forEach((pairs, k) => {
            data.set(pairs, first * 2);
            this.levels.write(k, { first, count: pairs.length / 2 });
            first += pairs.length / 2;
        });
        this.pools.writeNow(this.work, 'transform_links', data);
        this.levels.flush(this.levelCounts.length);
    }

    /** `TransformParams.count` acompanha o pool (escrita só quando muda). */
    private writeCount(ctx: Ctx): void {
        const count = ctx.bound.slots.transforms.count;
        if (count === this.writtenCount) return;
        this.pools.writeNow(this.work, 'transform_params', TransformParamsSchema.pack({ count }));
        this.writtenCount = count;
    }
}

/**
 * Elos (slot do filho, slot do pai) agrupados por nível (índice 0 = nível 1) e o pai de cada filho. Valida: pai com
 * `Transform` (filho órfão conhecido vira raiz), sem ciclos e sem `Transform` de posse da GPU no filho.
 */
function buildLevels(
    children: BoundEntities,
    transforms: BoundPool,
    orphans: ReadonlySet<EntityId>,
    withFunction: ReadonlySet<EntityId>,
    ranges: BoundEntities,
    ownerOf: (range: InstanceRange) => EntityId | undefined,
    rangeOf: (
        range: InstanceRange,
    ) => { readonly first: number; readonly count: number } | undefined,
): { levels: number[][]; parents: Map<EntityId, EntityId> } {
    const parents = new Map<EntityId, EntityId>();
    for (const entry of children.entries) {
        const child = entry.entityId;
        const parent = entry.get(Parent).entity;
        const childSlot = transforms.slotOf(child);
        if (childSlot !== undefined && transforms.ownedByGpu(childSlot)) {
            throw new Error(
                `TransformFlow: a entidade ${child} tem Parent mas o Transform dela é escrito pela GPU (corpo rígido `
                    + 'dinâmico: a pose é de mundo) — tire o Parent ou o corpo.',
            );
        }
        if (transforms.slotOf(parent) === undefined) {
            if (orphans.has(child)) continue;
            throw new Error(
                `TransformFlow: o Parent da entidade ${child} aponta para a entidade ${parent}, que não tem Transform.`,
            );
        }
        parents.set(child, parent);
    }
    const level = new Map<EntityId, number>();
    const levelOf = (id: EntityId): number => {
        const known = level.get(id);
        if (known !== undefined) return known;
        // Sobe até uma raiz (ou um nível conhecido), detectando ciclo pelo caminho.
        const path: EntityId[] = [];
        const onPath = new Set<EntityId>();
        let at: EntityId | undefined = id;
        let base = 0;
        while (at !== undefined) {
            const k = level.get(at);
            if (k !== undefined) {
                base = k;
                break;
            }
            if (onPath.has(at)) {
                const cycle = path.slice(path.indexOf(at));
                throw new Error(
                    `TransformFlow: ciclo de Parent entre as entidades ${cycle.join(' → ')} → ${at}.`,
                );
            }
            onPath.add(at);
            path.push(at);
            at = parents.get(at);
            if (at === undefined) base = -1;
        }
        // `base` é o nível do primeiro ancestral conhecido; sem ele, o último do caminho é raiz (nível 0).
        for (let i = path.length - 1; i >= 0; i--) level.set(path[i]!, ++base);
        return level.get(id)!;
    };
    const levels: number[][] = [];
    for (const [child, parent] of parents) {
        const k = levelOf(child);
        // Filho com função: a local já está em `worlds` (bit 31; spec 009).
        const flag = withFunction.has(child) ? LINK_LOCAL_IN_WORLD : 0;
        (levels[k - 1] ??= []).push(
            (transforms.slotOf(child)! | flag) >>> 0,
            transforms.slotOf(parent)!,
        );
    }
    // As instâncias das peças de grafos (spec 049): cada slot da faixa é filho do dono, um nível abaixo dele.
    for (const entry of ranges.entries) {
        const range = entry.get(InstanceRange);
        const owner = ownerOf(range);
        const ownerSlot = owner === undefined ? undefined : transforms.slotOf(owner);
        const own = rangeOf(range);
        if (owner === undefined || ownerSlot === undefined || own === undefined) {
            throw new Error(
                `TransformFlow: as instâncias da entidade ${entry.entityId} precisam do Transform do dono do grafo na cena.`,
            );
        }
        const k = levelOf(owner) + 1;
        const list = (levels[k - 1] ??= []);
        for (let i = 0; i < own.count; i++) list.push(own.first + i, ownerSlot);
    }
    return { levels, parents };
}

/** Alguma faixa de instâncias teve a intenção anunciada como gravada neste quadro? */
function rangesProduced(bound: BoundFlow<TransformSlots>, resources: ResourceDirectory): boolean {
    for (const entry of bound.slots.ranges.entries)
        for (const r of entry.resources)
            if (r instanceof InstanceRange && resources.isProduced(r, 'transform')) return true;
    return false;
}

/**
 * A composição das matrizes de mundo entre as rodadas da geometria (spec 049, FR-023): os grafos que consultam a cena
 * gravam a intenção das cópias deles depois da composição do quadro; esta instância a compõe de novo — a mesma
 * hierarquia, os mesmos programas — na rodada seguinte à de cada nível de grafos (as rodadas ímpares do grupo), para a
 * estrutura de raios e o desenho terem as cópias deste quadro. Fora do grupo (a ordem não deixou intercalar), compõe uma
 * vez, depois do estágio de consulta. Sem grafo de consulta a gravar no quadro, não faz nada.
 */
export class TransformRoundFlow extends TransformFlow implements SubstepCoupler {
    override readonly type: string = 'TransformRoundFlow';
    readonly substepGroup = GEOMETRY_ROUNDS;
    /** A rodada do quadro (zerada quando o quadro é gravado). */
    private round = 0;
    private frameOf: Frame | undefined;

    private readonly directory: ResourceDirectory;

    constructor(ctx: FlowContext) {
        super(ctx, true);
        this.directory = ctx.resources;
    }

    recordCoupling(frame: Frame, bound: BoundFlow, slots: number): void {
        if (this.frameOf !== frame) {
            this.frameOf = frame;
            this.round = 0;
        }
        const round = this.round++;
        // As rodadas ímpares vêm depois de um nível de grafos de consulta: a intenção das cópias deles acabou de ser gravada.
        if (slots > 1 && round % 2 === 1) this.dispatch(frame, bound as BoundFlow<TransformSlots>);
    }

    /** Compõe só quando o estágio de consulta gravou a intenção de alguma cópia neste quadro. */
    override dispatch(frame: Frame, bound: BoundFlow<TransformSlots>): void {
        if (rangesProduced(bound, this.directory)) super.dispatch(frame, bound);
    }
}
