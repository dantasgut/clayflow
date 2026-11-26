import { NONE, WORKGROUP_SIZE as ENGINE_WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import type {
    AnyBufferSpec,
    Frame,
    IndirectBufferSpec,
    TextureViewSpec,
} from '../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { BindingSource } from '../../scene/flows/FlowBinding';
import type { WorkContext, WorkPart } from '../../scene/flows/FlowWork';
import type { BoundChannel } from '../../scene/flows/slots';
import type { WgslResource } from '../../scene/shaders/WgslResource';
import { PerStepUniforms } from '../../elements/gpu/compute/PerStepUniforms';
import { wordBuffer } from '../../elements/gpu/compute/schemas';
import { vertexBoundsResource } from '../../elements/gpu/shaders/vertexBounds';
import { HZB_HEIGHT, HZB_WIDTH, hzbLevels, hzbWords } from '../../elements/render/cullLayout';
import { RenderInstanceSchema } from '../../elements/scene/Renderable';
import { DrawCullParamsSchema, DrawCullStepSchema } from './renderSchemas';
import { drawCull, drawCullBounds, drawCullHzb, drawCullResources } from './shaders';

const WORKGROUP_SIZE = ENGINE_WORKGROUP_SIZE.value;

/** Ids do trabalho. */
const PARAMS = 'forward_cull_params';
const GROUPS = 'forward_cull_groups';
const TEMPLATE = 'forward_cull_template';
const SLOT_GROUP = 'forward_cull_slot_group';
const BOUNDS = 'forward_cull_bounds';
const FLAGS_A = 'forward_cull_flags_a';
const FLAGS_B = 'forward_cull_flags_b';
const SCAN = 'forward_cull_scan';
const DISPATCH = 'forward_cull_dispatch';
const DISPATCH_TEMPLATE = 'forward_cull_dispatch_template';
const VISIBLE = 'forward_cull_visible';
const ARGS = 'forward_cull_args';
/** A série da hierarquia de profundidade (o slot `hzb` do `ForwardFlow`). */
export const DRAW_CULL_HZB = 'forward_cull_hzb';
/** A série das medidas e do estado da oclusão (o slot `cullStats` do `ForwardFlow`). */
export const DRAW_CULL_STATS = 'forward_cull_stats';

/** Palavras de um grupo na tabela, de um registro de argumentos e registros por grupo (ver `draw_cull.wgsl`). */
const GROUP_WORDS = 4;
const ARGS_WORDS = 5;
export const DRAW_CULL_RECORDS = 3;
/** Posição da lista sem grupo (a lista da C2 tem buracos entre os grupos): o `NONE` do motor. */
const SKIP = NONE.value;
const NO_CULL = 1;
const NON_INDEXED = 4;
/** Bits dos parâmetros: o descarte ligado; as séries (a hierarquia e as medidas) continuam; a das medidas continua. */
const ENABLED = 1;
const CONTINUOUS = 2;
const KEPT = 4;
/**
 * Despachos indiretos (3 palavras), nas classes que a política liga ou zera (`draw_cull.wgsl`): a hierarquia (0 e 1);
 * a fase 2 (2), a soma da lista 2 (até 5) e a lista 2; as listas — a fase 1, a soma da lista 1 (até 5), a lista 1, os
 * argumentos das duas e um grupo (as caixas deformadas); e a lista direta.
 */
const DISPATCH_RECORDS = 20;
const RECORD_PHASE1 = 9;
const RECORD_SCAN1 = 10;
const RECORD_SCATTER1 = 15;
const RECORD_ARGS1 = 16;
const RECORD_ARGS2 = 17;
const RECORD_ONE = 18;
const RECORD_DIRECT = 19;
/** Grupos de trabalho por eixo de um despacho (o mínimo garantido do WebGPU). */
const MAX_WORKGROUPS = 65535;
/** Elementos por grupo e níveis no máximo da soma de prefixos (256³ posições). */
const SCAN_GROUP = 256;
const SCAN_LEVELS = 3;

/** Elementos de cada nível da soma de prefixos de `n` elementos: até um nível com ≤ 256 (o topo). */
function scanLevelCounts(n: number): number[] {
    const counts = [Math.max(1, n)];
    while (counts[counts.length - 1]! > SCAN_GROUP)
        counts.push(Math.ceil(counts[counts.length - 1]! / SCAN_GROUP));
    return counts;
}

/** Os registros de argumentos de um grupo: a lista 1, a lista 2 (depois da 1) e as duas juntas. */
export type CullRecord = 0 | 1 | 2;

/** Um grupo do desenho para o descarte (na ordem dos grupos do slot). */
export interface CullGroup {
    readonly key: string;
    readonly first: number;
    readonly count: number;
    /** Os vértices da geometria (a caixa), ou `undefined` sem buffer ainda. */
    readonly vertices: AnyBufferSpec | undefined;
    /** Descartável: triângulos com caixa (sprites e arame desenham sempre). */
    readonly cull: boolean;
    /** Os vértices são reescritos pela GPU: a caixa é refeita a cada quadro. */
    readonly deforming: boolean;
    /** Desenho indexado (índices) ou por vértices. */
    readonly indexed: boolean;
    /** Índices ou vértices de uma instância. */
    readonly drawCount: number;
    /** Contagem produzida na GPU (malha adaptativa): o registro da geometria e o byte da palavra. */
    readonly source?: { readonly buffer: AnyBufferSpec; readonly offset: number };
}

/** O que o quadro pede ao descarte. */
export interface CullFrame {
    /** O descarte vale (a projeção da câmera é a `viewProjection`: sem função de projeção). */
    readonly enabled: boolean;
    /** A profundidade da cena (o nível 0 da hierarquia) e se tem amostras. */
    readonly depth: TextureViewSpec | undefined;
    readonly multisampled: boolean;
}

/** Os grupos são os mesmos para as tabelas (campo a campo, sem montar chaves por quadro). */
function sameGroups(a: readonly CullGroup[], b: readonly CullGroup[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const x = a[i]!;
        const y = b[i]!;
        if (
            x.key !== y.key
            || x.first !== y.first
            || x.count !== y.count
            || x.cull !== y.cull
            || x.indexed !== y.indexed
            || x.drawCount !== y.drawCount
            || x.vertices !== y.vertices
            || x.deforming !== y.deforming
        )
            return false;
    }
    return true;
}

/** Capacidades do trabalho (crescem por dobra). */
interface Capacity {
    groups: number;
    slots: number;
}

/**
 * Um despacho do descarte, montado quando um evento muda os grupos (nada dele é refeito por quadro): o kernel pelo nome
 * (buscado na gravação), a região do passo, e as invocações com o tamanho do grupo ou o byte do registro do despacho
 * indireto.
 */
interface CullStep {
    readonly kernel: string;
    readonly dynamic: { readonly draw: readonly number[] } | undefined;
    readonly invocations: number;
    readonly size: number;
    readonly record: number | undefined;
    /** O grupo da caixa (nos despachos das caixas). */
    readonly group: number;
}

/** A cópia de uma contagem produzida na GPU (malha adaptativa) para o modelo e para os argumentos de um grupo. */
interface CullCopy {
    readonly buffer: AnyBufferSpec;
    readonly offset: number;
    readonly template: number;
    /** O byte da contagem nos argumentos da lista 1 e das duas juntas. */
    readonly first: number;
    readonly all: number;
}

const NO_STEPS: readonly CullStep[] = Object.freeze([]);

/**
 * O desenho principal conduzido pela GPU (spec 034, T060d) — parte do trabalho do `ForwardFlow`: a caixa de cada geometria
 * (um despacho por geometria; a deformada pela GPU, a cada quadro), o descarte de cada instância pelo tronco da vista e
 * pela oclusão em duas fases (a hierarquia de profundidade do quadro anterior, pela série, e a deste quadro, montada da
 * profundidade da fase 1), as listas densas por grupo na ordem da lista de instâncias (soma de prefixos: a imagem não
 * depende da ordem dos atômicos) e os argumentos dos desenhos indiretos — a lista 1, a lista 2 e as duas juntas (a cor, o
 * movimento e os transmissivos). O desenho lê `draw_visible[instance_index]`.
 *
 * Sem `indirect-first-instance` (o `firstInstance` dos argumentos indiretos), a lista é a cópia da de instâncias nas
 * mesmas posições e o desenho é direto, como antes. A CPU escreve as tabelas só quando os grupos mudam e os parâmetros só
 * quando mudam; não acompanha a visibilidade.
 */
export class DrawCulling implements WorkPart {
    private capacity: Capacity = { groups: 1, slots: 1 };
    private readonly steps: PerStepUniforms;
    /** As posições escritas nas regiões da soma de prefixos. */
    private stepsKey = '';
    /** Pipelines fixos (entrada → id), preparados uma vez; a chave dos buffers ligados a eles. */
    private readonly kernels = new Map<string, string>();
    private sourcesBound = '';
    /** Pipeline do nível 0 da hierarquia (pela profundidade com ou sem amostras) e a vista ligada. */
    private hzbKernel: string | undefined;
    private hzbDepth: TextureViewSpec | undefined;
    /**
     * Pipeline da caixa por buffer de vértices (ligado a ele) e as caixas a refazer: as novas e as mudadas uma vez (a
     * lista esvazia na gravação), as deformadas pela GPU a cada quadro.
     */
    private readonly boundsKernels = new Map<AnyBufferSpec, string>();
    private boundsSerial = 0;
    private boundsOnce: readonly CullStep[] = NO_STEPS;
    private boundsAlways: readonly CullStep[] = NO_STEPS;
    /** Os despachos do quadro (a política; antes da fase 1; depois dela), as cópias e os kernels a conferir. */
    private policy: CullStep | undefined;
    private early: readonly CullStep[] = NO_STEPS;
    private late: readonly CullStep[] = NO_STEPS;
    private copies: readonly CullCopy[] = [];
    private kernelIds: readonly string[] = [];
    private readonly boundsStale = new Set<number>();
    /** A posição de cada grupo pela chave, os grupos escritos e os parâmetros escritos. */
    private readonly groupIndex = new Map<string, number>();
    private groupsKey = '';
    /** Os grupos escritos nas tabelas, com os buffers ligados então, e a versão deles. */
    private written: readonly CullGroup[] = [];
    private groupsBound = '';
    private groupsVersion = 0;
    /** A versão dos grupos das caixas preparadas. */
    private boundsVersion = '';
    private paramsKey = '';
    private groups: readonly CullGroup[] = [];
    private slotCount = 0;
    /** Há o que desenhar; o descarte vale. */
    private active = false;
    private enabledNow = false;
    /** A continuidade das séries escrita nos parâmetros (a hierarquia e as medidas; só as medidas). */
    private writtenContinuous = false;
    private writtenKept = false;
    private paramsDirty = true;
    /** O registro de cada despacho indireto da soma de prefixos de cada lista, e o da lista 2. */
    private scanRecords: { up: number[]; top: number; down: number[] }[] = [];
    private scatterRecord = 0;
    /** O device tem `indirect-first-instance`. */
    readonly indirect: boolean;
    /**
     * Com o descarte ligado (`cull`), a GPU conduz o desenho — a política escolhe a cada quadro entre montar as listas
     * e deixar a lista de todas as instâncias, sem a CPU saber; sem ele (`direct`), a lista de instâncias da C2 e os
     * argumentos escritos pela CPU quando os grupos mudam.
     */
    private mode: 'cull' | 'direct' = 'direct';
    /** A versão das tabelas e da lista de instâncias (nos parâmetros: a política refaz a lista direta quando muda). */
    private version = 0;
    /** Os argumentos de todas as instâncias escritos para o modo direto (a chave dos grupos). */
    private directArgsKey = '';
    /** Instâncias nos grupos (a base da fração descartada). */
    private instances = 0;
    private readonly ids = new WeakMap<object, number>();
    private nextId = 1;

    constructor(private readonly ctx: WorkContext) {
        this.indirect = ctx.core.capabilities().features.includes('indirect-first-instance');
        this.steps = new PerStepUniforms(ctx, {
            id: 'forward_cull_step',
            schema: DrawCullStepSchema,
        });
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        const c = this.capacity;
        return [
            { id: PARAMS, role: 'uniform', schema: DrawCullParamsSchema, upload: 'never' },
            wordBuffer(GROUPS, c.groups * GROUP_WORDS * 4),
            wordBuffer(TEMPLATE, c.groups * ARGS_WORDS * 4),
            wordBuffer(SLOT_GROUP, c.slots * 4),
            wordBuffer(BOUNDS, c.groups * 32),
            wordBuffer(FLAGS_A, c.slots * 4),
            wordBuffer(FLAGS_B, c.slots * 4),
            wordBuffer(
                SCAN,
                scanLevelCounts(c.slots)
                    .slice(1)
                    .reduce((a, n) => a + n, 0)
                    * 4
                    + 4,
            ),
            wordBuffer(VISIBLE, c.slots * 4),
            wordBuffer(ARGS, c.groups * DRAW_CULL_RECORDS * ARGS_WORDS * 4, 'indirect'),
            // A hierarquia de profundidade e as medidas da oclusão (spec 037): as deste quadro e as do anterior.
            { ...wordBuffer(DRAW_CULL_HZB, hzbWords() * 4), history: { depth: 2 } },
            { ...wordBuffer(DRAW_CULL_STATS, 32), history: { depth: 2 } },
            wordBuffer(DISPATCH, DISPATCH_RECORDS * 12, 'indirect'),
            wordBuffer(DISPATCH_TEMPLATE, DISPATCH_RECORDS * 12),
        ];
    }

    /** O descarte vale neste quadro: as duas fases, as listas da GPU (o modo só é esse com o descarte ligado). */
    get twoPhase(): boolean {
        return this.active && this.mode === 'cull';
    }

    /**
     * Pronto para gravar (os kernels compilados e os buffers alocados). O motor não avisa quando um kernel perde as
     * fontes: a conferência é pelo nome, a cada quadro.
     */
    get ready(): boolean {
        if (!this.active) return false;
        if (this.mode === 'direct') return this.directSource() !== undefined;
        for (const id of this.kernelIds)
            if (this.ctx.work.pipelines.compute(id) === undefined) return false;
        return true;
    }

    /**
     * A lista das instâncias desenhadas (o `draw_visible` do desenho): a montada pela GPU ou, no modo direto, a região da
     * lista de instâncias da C2 (o mesmo registro por posição).
     */
    get visible(): BindingSource | undefined {
        const direct = this.mode === 'direct' ? this.directSource() : undefined;
        return direct ?? (this.buffer(VISIBLE) as BindingSource | undefined);
    }

    /** A lista de instâncias da C2 (o pool `RenderInstance`, na região dele da arena). */
    private directSource(): BindingSource | undefined {
        const info = this.ctx.resources.poolInfo(RenderInstanceSchema.name);
        if (info === undefined) return undefined;
        return {
            kind: 'buffer',
            buffer: info.buffer,
            offset: info.offset,
            size: info.size,
        } as BindingSource;
    }

    /** Os argumentos dos desenhos indiretos. */
    get args(): IndirectBufferSpec | undefined {
        const b = this.buffer(ARGS);
        return b?.subkind === 'indirect' ? b : undefined;
    }

    /** O byte do registro `record` do grupo `key` nos argumentos (ou `undefined` para grupo desconhecido). */
    argsOffset(key: string, record: CullRecord): number | undefined {
        const g = this.groupIndex.get(key);
        return g === undefined ? undefined : (g * DRAW_CULL_RECORDS + record) * ARGS_WORDS * 4;
    }

    /** A geometria do grupo mudou (os vértices enviados de novo): a caixa é refeita na próxima preparação. */
    geometryChanged(vertices: AnyBufferSpec | undefined): void {
        if (vertices === undefined) return;
        this.groups.forEach((g, i) => {
            if (g.vertices === vertices) this.boundsStale.add(i);
        });
    }

    /**
     * A preparação, só quando um evento a pede (os grupos, uma geometria, a profundidade, o descarte ligado ou
     * desligado, o modo): as capacidades, as tabelas, os kernels, as caixas a refazer, os parâmetros e os despachos do
     * quadro. Devolve se há o que desenhar.
     */
    prepare(
        groups: readonly CullGroup[],
        frame: CullFrame,
        stats: BoundChannel | undefined,
        regrouped: boolean,
    ): boolean {
        this.groups = groups;
        // A lista de instâncias mudou: a política refaz a lista direta.
        if (regrouped) this.version++;
        this.active = groups.length > 0;
        if (!this.active) return false;
        let slots = 1;
        let instances = 0;
        for (const g of groups) {
            slots = Math.max(slots, g.first + g.count);
            instances += g.count;
        }
        this.ensureCapacity(groups.length, slots);
        if (slots > SCAN_GROUP ** SCAN_LEVELS)
            throw new RangeError(
                `DrawCulling: ${slots} posições na lista de instâncias (o descarte vai até ${SCAN_GROUP ** SCAN_LEVELS}).`,
            );
        this.steps.reserve(this.stepCount(groups.length));
        if (!this.bindSources()) {
            this.active = false;
            return false;
        }
        this.writeGroups(groups, slots);
        this.writeSteps();
        this.ensureHzbKernel(frame);
        this.rebuildBounds();
        const enabled =
            this.indirect && frame.enabled && this.hzbKernel !== undefined && stats !== undefined;
        // Descartando, a GPU reescreveu os argumentos: o modo direto os escreve de novo quando voltar.
        if (this.mode === 'cull') this.directArgsKey = '';
        this.mode = enabled ? 'cull' : 'direct';
        this.enabledNow = enabled;
        this.instances = instances;
        this.paramsDirty = true;
        if (this.mode === 'direct') this.writeDirectArgs();
        this.plan();
        return true;
    }

    /**
     * A cada quadro, sem processar: a continuidade das séries por comparação (o motor só a diz à CPU; mudou, os
     * parâmetros são reescritos).
     */
    sync(hzb: BoundChannel | undefined, stats: BoundChannel | undefined): void {
        if (!this.active) return;
        const kept = this.enabledNow && stats?.age(1) === 1;
        const continuous = kept && hzb?.age(1) === 1;
        if (continuous !== this.writtenContinuous || kept !== this.writtenKept)
            this.paramsDirty = true;
        if (this.paramsDirty) this.writeParams(continuous, kept);
    }

    /**
     * Antes da fase 1 do desenho: as contagens produzidas na GPU (malha adaptativa) nos modelos e nos argumentos; com o
     * descarte, a política (o modo e o estado da oclusão, pelas medidas do quadro anterior), as caixas e — pelos
     * despachos que a política escreveu — a fase 1, a lista 1 e os argumentos dela, ou a lista direta.
     */
    recordEarly(frame: Frame, stats: BoundChannel | undefined): void {
        const args = this.buffer(ARGS);
        if (this.mode === 'direct') {
            if (args !== undefined && this.indirect)
                for (const c of this.copies) frame.copy(c.buffer, args, 4, c.offset, c.all);
            return;
        }
        const policy = this.policy;
        const dispatch = this.buffer(DISPATCH);
        if (policy === undefined || dispatch?.subkind !== 'indirect') return;
        const template = this.buffer(TEMPLATE);
        // Nos argumentos também: no modo direto da política a lista direta não é refeita a cada quadro.
        for (const c of this.copies) {
            if (template !== undefined) frame.copy(c.buffer, template, 4, c.offset, c.template);
            if (args !== undefined) {
                frame.copy(c.buffer, args, 4, c.offset, c.first);
                frame.copy(c.buffer, args, 4, c.offset, c.all);
            }
        }
        frame.compute('ForwardFlow.cull', (pass) => {
            this.record(pass, policy);
            // As caixas novas uma vez (valem quando a política voltar a descartar); as deformadas, só descartando.
            for (const s of this.boundsOnce) this.record(pass, s);
            for (const s of this.boundsAlways) this.record(pass, s, dispatch);
            for (const s of this.early) this.record(pass, s, dispatch);
        });
        stats?.written();
        this.boundsOnce = NO_STEPS;
    }

    /**
     * Depois da fase 1 do desenho (com as duas fases): a hierarquia deste quadro pela profundidade, a fase 2 contra ela,
     * a lista 2 e os argumentos dela e das duas juntas — pelos despachos que a política escreveu (zero nos quadros sem
     * elas). A fatia da série fica gravada (o quadro seguinte a lê; a política sabe se ela foi montada).
     */
    recordLate(frame: Frame, hzb: BoundChannel): void {
        const dispatch = this.buffer(DISPATCH);
        if (dispatch?.subkind !== 'indirect') return;
        frame.compute('ForwardFlow.cull', (pass) => {
            for (const s of this.late) this.record(pass, s, dispatch);
        });
        hzb.written();
    }

    /** Grava um despacho do plano: indireto pelo registro dele, ou direto pelas invocações. */
    private record(
        pass: Parameters<Parameters<Frame['compute']>[1]>[0],
        step: CullStep,
        dispatch?: IndirectBufferSpec,
    ): void {
        this.ctx.work.pipelines.use(pass.bind, step.kernel, step.dynamic);
        if (dispatch !== undefined && step.record !== undefined)
            pass.dispatch.workgroupsIndirect(dispatch, step.record);
        else pass.dispatch.invocations(step.invocations, step.size);
    }

    /** Os argumentos de todas as instâncias (registro 2 de cada grupo) para o modo direto, quando os grupos mudam. */
    private writeDirectArgs(): void {
        if (!this.indirect || this.directArgsKey === this.groupsKey) return;
        const args = new Uint32Array(this.capacity.groups * DRAW_CULL_RECORDS * ARGS_WORDS);
        this.groups.forEach((g, index) => {
            const at = (index * DRAW_CULL_RECORDS + 2) * ARGS_WORDS;
            args.set([g.drawCount, g.count, 0, 0, 0], at);
            args[at + (g.indexed ? 4 : 3)] = g.first;
        });
        this.ctx.resources.writeNow(this.ctx.work, ARGS, args);
        this.directArgsKey = this.groupsKey;
    }

    /** Solta os kernels (a C2 libera os buffers com o trabalho). */
    dispose(): void {
        const pipelines = this.ctx.work.pipelines;
        for (const id of this.kernels.values()) pipelines.release(id);
        for (const id of this.boundsKernels.values()) pipelines.release(id);
        if (this.hzbKernel !== undefined) pipelines.release(this.hzbKernel);
        this.kernels.clear();
        this.boundsKernels.clear();
        this.boundsOnce = NO_STEPS;
        this.boundsAlways = NO_STEPS;
        this.policy = undefined;
        this.early = NO_STEPS;
        this.late = NO_STEPS;
        this.kernelIds = [];
        this.hzbKernel = undefined;
        this.hzbDepth = undefined;
        this.sourcesBound = '';
    }

    // ── preparação ─────────────────────────────────────────────────────────────────────────────────────────────────

    /** Regiões dos passos: as duas listas, os níveis da soma de prefixos de cada lista e a caixa de cada grupo. */
    private stepCount(groups: number): number {
        return this.groupStep(groups);
    }

    private scanStep(list: number, level: number): number {
        return 2 + list * SCAN_LEVELS + level;
    }

    private groupStep(group: number): number {
        return 2 + 2 * SCAN_LEVELS + group;
    }

    /**
     * As regiões dos passos e o modelo dos despachos indiretos da hierarquia e da fase 2 (os valores mudam com as
     * posições da lista; escritos só então).
     */
    private writeSteps(): void {
        const counts = scanLevelCounts(this.slotCount);
        const key = `${this.sourcesBound}|${counts.join(',')}|${this.groups.length}|${this.steps.capacity}`;
        if (key === this.stepsKey) return;
        const offsets = [0];
        for (let k = 1; k <= counts.length; k++)
            offsets.push(k === 1 ? 0 : offsets[k - 1]! + counts[k - 1]!);
        const zero = [0, 0, 0, 0];
        const count = this.steps.capacity;
        for (let i = 0; i < count; i++) this.steps.write(i, { value: zero, scan: zero });
        this.steps.write(0, { value: [0, 0, 0, 0], scan: zero });
        this.steps.write(1, { value: [1, 0, 0, 0], scan: zero });
        for (let list = 0; list < 2; list++)
            counts.forEach((n, k) => {
                if (k >= SCAN_LEVELS) return;
                this.steps.write(this.scanStep(list, k), {
                    value: [list, k, 0, 0],
                    scan: [n, offsets[k]!, offsets[k + 1]!, 0],
                });
            });
        for (let g = 0; this.groupStep(g) < count; g++)
            this.steps.write(this.groupStep(g), { value: [g, 0, 0, 0], scan: zero });
        this.steps.flush(count);
        // Os despachos (x, y, z) que a política copia nos quadros com a hierarquia e com a fase 2.
        const template = new Uint32Array(DISPATCH_RECORDS * 3);
        const put = (record: number, workgroups: number): void => {
            const x = Math.min(Math.max(workgroups, 1), MAX_WORKGROUPS);
            template.set([x, Math.ceil(workgroups / x), 1], record * 3);
        };
        const slotGroups = Math.ceil(this.slotCount / WORKGROUP_SIZE);
        const groupGroups = Math.ceil(this.groups.length / WORKGROUP_SIZE);
        template.set([HZB_WIDTH / 16, HZB_HEIGHT / 16, 1], 0);
        put(1, 1);
        put(2, slotGroups);
        const top = counts.length - 1;
        // A soma de prefixos de uma lista a partir do registro `from`: a subida, o topo e a descida.
        const scan = (from: number): number => {
            let record = from;
            const up: number[] = [];
            const down: number[] = [];
            for (let k = 0; k < top; k++) {
                up.push(record);
                put(record++, Math.ceil(counts[k]! / SCAN_GROUP));
            }
            const topRecord = record;
            put(record++, 1);
            for (let k = top - 1; k >= 0; k--) {
                down.push(record);
                put(record++, Math.ceil(counts[k]! / SCAN_GROUP));
            }
            this.scanRecords.push({ up, top: topRecord, down });
            return record;
        };
        this.scanRecords = [];
        put(RECORD_PHASE1, slotGroups);
        scan(RECORD_SCAN1);
        put(RECORD_SCATTER1, slotGroups);
        put(RECORD_ARGS1, groupGroups);
        put(RECORD_ARGS2, groupGroups);
        put(RECORD_ONE, 1);
        put(RECORD_DIRECT, Math.max(slotGroups, groupGroups));
        this.scatterRecord = scan(3);
        put(this.scatterRecord, slotGroups);
        this.ctx.resources.writeNow(this.ctx.work, DISPATCH_TEMPLATE, template);
        this.stepsKey = key;
    }

    /** Um despacho do plano (a região pelo passo, quando há). */
    private step(
        kernel: string,
        invocations: number,
        size: number,
        region?: number,
        record?: number,
        group = 0,
    ): CullStep {
        return {
            kernel,
            dynamic: region === undefined ? undefined : { draw: [this.steps.offset(region)] },
            invocations,
            size,
            record: record === undefined ? undefined : record * 12,
            group,
        };
    }

    /**
     * A soma de prefixos inclusiva das marcas da lista `list`, no lugar: subida, topo e descida, pelos registros dos
     * despachos indiretos dela (zero nos quadros em que a política não a pede).
     */
    private scanSteps(list: number): CullStep[] {
        const counts = scanLevelCounts(this.slotCount);
        const top = counts.length - 1;
        const out: CullStep[] = [];
        const records = this.scanRecords[list]!;
        const groups = (k: number): number => Math.ceil(counts[k]! / SCAN_GROUP) * SCAN_GROUP;
        for (let k = 0; k < top; k++)
            out.push(
                this.step(
                    this.kernels.get('dc_scan_up_main')!,
                    groups(k),
                    SCAN_GROUP,
                    this.scanStep(list, k),
                    records.up[k],
                ),
            );
        out.push(
            this.step(
                this.kernels.get('dc_scan_top_main')!,
                1,
                SCAN_GROUP,
                this.scanStep(list, top),
                records.top,
            ),
        );
        for (let k = top - 1; k >= 0; k--)
            out.push(
                this.step(
                    this.kernels.get('dc_scan_down_main')!,
                    groups(k),
                    SCAN_GROUP,
                    this.scanStep(list, k),
                    records.down[top - 1 - k],
                ),
            );
        return out;
    }

    /** Os despachos e as cópias do quadro, e os kernels que a gravação confere (montados na preparação). */
    private plan(): void {
        const K = (entry: string): string => this.kernels.get(entry)!;
        this.policy = this.step(K('dc_policy_main'), 1, WORKGROUP_SIZE);
        const n = this.slotCount;
        const groups = this.groups.length;
        const W = WORKGROUP_SIZE;
        this.early = [
            this.step(K('dc_phase1_main'), n, W, undefined, RECORD_PHASE1),
            ...this.scanSteps(0),
            this.step(K('dc_scatter_main'), n, W, 0, RECORD_SCATTER1),
            this.step(K('dc_args_main'), groups, W, 0, RECORD_ARGS1),
            this.step(K('dc_direct_main'), 0, W, undefined, RECORD_DIRECT),
        ];
        const hzb = this.hzbKernel;
        this.late =
            hzb === undefined
                ? NO_STEPS
                : [
                      this.step(hzb, 0, W, undefined, 0),
                      this.step(K('dc_hzb_top_main'), 0, W, undefined, 1),
                      this.step(K('dc_phase2_main'), 0, W, undefined, 2),
                      ...this.scanSteps(1),
                      this.step(K('dc_scatter_main'), 0, W, 1, this.scatterRecord),
                      this.step(K('dc_args_main'), groups, W, 1, RECORD_ARGS2),
                  ];
        this.copies = this.groups.flatMap((g, index) =>
            g.source === undefined
                ? []
                : [
                      {
                          buffer: g.source.buffer,
                          offset: g.source.offset,
                          template: index * ARGS_WORDS * 4,
                          first: index * DRAW_CULL_RECORDS * ARGS_WORDS * 4,
                          all: (index * DRAW_CULL_RECORDS + 2) * ARGS_WORDS * 4,
                      },
                  ],
        );
        this.kernelIds = [
            ...this.kernels.values(),
            ...(hzb === undefined ? [] : [hzb]),
            ...this.boundsOnce.map((b) => b.kernel),
            ...this.boundsAlways.map((b) => b.kernel),
        ];
    }

    private buffer(id: string): AnyBufferSpec | undefined {
        return this.ctx.resources.bufferOf(this.ctx.work, id);
    }

    private idOf(o: object): number {
        let id = this.ids.get(o);
        if (id === undefined) {
            id = this.nextId++;
            this.ids.set(o, id);
        }
        return id;
    }

    /** Capacidades por dobra; mudadas, a C2 realoca o trabalho e as tabelas e os kernels são refeitos. */
    private ensureCapacity(groups: number, slots: number): void {
        const grow = (have: number, need: number): number => {
            let n = Math.max(1, have);
            while (n < need) n *= 2;
            return n;
        };
        const next = {
            groups: grow(this.capacity.groups, groups),
            slots: grow(this.capacity.slots, slots),
        };
        if (next.groups === this.capacity.groups && next.slots === this.capacity.slots) return;
        this.capacity = next;
        this.ctx.work.refresh();
        this.written = [];
        this.paramsKey = '';
    }

    /** As fontes privadas comuns aos kernels. */
    private privateSources(): Map<WgslResource, BindingSource> | undefined {
        const R = drawCullResources;
        const need = [
            PARAMS,
            GROUPS,
            TEMPLATE,
            SLOT_GROUP,
            BOUNDS,
            FLAGS_A,
            FLAGS_B,
            VISIBLE,
            ARGS,
            SCAN,
            DISPATCH,
            DISPATCH_TEMPLATE,
        ];
        const buffers = need.map((id) => this.buffer(id));
        if (buffers.some((b) => b === undefined || b.subkind === 'staging')) return undefined;
        const [
            params,
            groups,
            template,
            slotGroup,
            bounds,
            flagsA,
            flagsB,
            visible,
            args,
            scan,
            dispatch,
            dispatchTemplate,
        ] = buffers as AnyBufferSpec[];
        const src = (b: AnyBufferSpec): BindingSource => b as BindingSource;
        return new Map<WgslResource, BindingSource>([
            [R.params, src(params!)],
            [R.step, this.steps.source()],
            [R.groups, src(groups!)],
            [R.template, src(template!)],
            [R.slotGroup, src(slotGroup!)],
            [R.boundsRead, src(bounds!)],
            [R.bounds, src(bounds!)],
            [R.flagsA, src(flagsA!)],
            [R.flagsB, src(flagsB!)],
            [R.scanLevels, src(scan!)],
            [R.dispatch, src(dispatch!)],
            [R.dispatchTemplate, src(dispatchTemplate!)],
            [R.visible, src(visible!)],
            [R.args, src(args!)],
        ]);
    }

    /** A chave dos buffers ligados (mudou: os kernels são refeitos). */
    private sourcesKey(): string {
        const ids = [
            PARAMS,
            GROUPS,
            TEMPLATE,
            SLOT_GROUP,
            BOUNDS,
            FLAGS_A,
            FLAGS_B,
            VISIBLE,
            ARGS,
            SCAN,
            DISPATCH,
            DISPATCH_TEMPLATE,
        ];
        return [
            ...ids.map((id) => {
                const b = this.buffer(id);
                return b === undefined ? 0 : this.idOf(b);
            }),
            this.steps.generation,
        ].join(':');
    }

    /**
     * Liga os buffers do trabalho aos pipelines (de novo quando a C2 os realoca: só os grupos de ligação mudam, os
     * pipelines ficam) e prepara os pipelines fixos na primeira vez.
     */
    private bindSources(): boolean {
        const key = this.sourcesKey();
        if (key === this.sourcesBound) return true;
        const sources = this.privateSources();
        if (sources === undefined) return false;
        const pipelines = this.ctx.work.pipelines;
        pipelines.bind(sources);
        if (this.kernels.size === 0)
            for (const entry of [
                'dc_policy_main',
                'dc_phase1_main',
                'dc_phase2_main',
                'dc_scatter_main',
                'dc_args_main',
                'dc_hzb_top_main',
                'dc_direct_main',
                'dc_scan_up_main',
                'dc_scan_top_main',
                'dc_scan_down_main',
            ]) {
                const id = `forward_cull:${entry}`;
                pipelines.prepare({ id, role: 'compute', shader: drawCull, entryPoints: [entry] });
                this.kernels.set(entry, id);
            }
        this.sourcesBound = key;
        this.written = [];
        this.stepsKey = '';
        return true;
    }

    /** O pipeline do nível 0 da hierarquia (pela profundidade com ou sem amostras) e a profundidade ligada a ele. */
    private ensureHzbKernel(frame: CullFrame): void {
        if (frame.depth === this.hzbDepth && this.hzbKernel !== undefined) return;
        const pipelines = this.ctx.work.pipelines;
        this.hzbDepth = frame.depth;
        if (frame.depth === undefined) return;
        const R = drawCullResources;
        const id = frame.multisampled ? 'forward_cull:hzb_base_ms' : 'forward_cull:hzb_base';
        pipelines.bind(
            new Map<WgslResource, BindingSource>([
                [frame.multisampled ? R.depthMs : R.depth, frame.depth as BindingSource],
            ]),
        );
        if (this.hzbKernel === id) return;
        if (this.hzbKernel !== undefined) pipelines.release(this.hzbKernel);
        pipelines.prepare({
            id,
            role: 'compute',
            shader: frame.multisampled ? drawCullHzb.multisampled : drawCullHzb.single,
            entryPoints: [frame.multisampled ? 'dc_hzb_base_ms_main' : 'dc_hzb_base_single_main'],
        });
        this.hzbKernel = id;
    }

    /** As tabelas (grupos, modelos dos argumentos, o grupo de cada posição) quando os grupos mudam. */
    private writeGroups(groups: readonly CullGroup[], slots: number): void {
        if (this.groupsBound === this.sourcesBound && sameGroups(groups, this.written)) return;
        const c = this.capacity;
        const table = new Uint32Array(c.groups * GROUP_WORDS);
        const template = new Uint32Array(c.groups * ARGS_WORDS);
        const slotGroup = new Uint32Array(c.slots).fill(SKIP);
        this.groupIndex.clear();
        groups.forEach((g, index) => {
            const flags = (g.cull ? 0 : NO_CULL) | (g.indexed ? 0 : NON_INDEXED);
            table.set([g.first, g.count, flags, 0], index * GROUP_WORDS);
            template.set([g.drawCount, 0, 0, 0, 0], index * ARGS_WORDS);
            slotGroup.fill(index, g.first, g.first + g.count);
            this.groupIndex.set(g.key, index);
            this.boundsStale.add(index);
        });
        const resources = this.ctx.resources;
        resources.writeNow(this.ctx.work, GROUPS, table);
        resources.writeNow(this.ctx.work, TEMPLATE, template);
        resources.writeNow(this.ctx.work, SLOT_GROUP, slotGroup);
        this.written = groups;
        this.groupsBound = this.sourcesBound;
        this.groupsKey = String(++this.groupsVersion);
        this.version++;
        this.slotCount = slots;
        this.paramsKey = '';
    }

    /**
     * O pipeline da caixa por buffer de vértices (ligado a ele; o mesmo buffer o reaproveita, o dos vértices que saíram é
     * liberado) e os grupos a refazer neste quadro: os novos, os mudados e os deformados pela GPU.
     */
    private rebuildBounds(): void {
        // Os mesmos grupos e nenhuma caixa velha: as listas ficam (as de uma vez ainda por gravar e as deformadas).
        if (this.boundsVersion === this.groupsKey && this.boundsStale.size === 0) return;
        this.boundsVersion = this.groupsKey;
        const pipelines = this.ctx.work.pipelines;
        const used = new Set<AnyBufferSpec>();
        // As caixas de uma vez ainda por gravar seguem pedidas.
        for (const b of this.boundsOnce) this.boundsStale.add(b.group);
        const once: CullStep[] = [];
        const always: CullStep[] = [];
        this.groups.forEach((g, index) => {
            if (!g.cull || g.vertices === undefined || g.vertices.subkind === 'staging') return;
            used.add(g.vertices);
            let id = this.boundsKernels.get(g.vertices);
            if (id === undefined) {
                id = `forward_cull:bounds:${this.boundsSerial++}`;
                pipelines.bind(
                    new Map([
                        [
                            { pipeline: id, resource: vertexBoundsResource },
                            g.vertices as BindingSource,
                        ],
                    ]),
                );
                pipelines.prepare({
                    id,
                    role: 'compute',
                    shader: drawCullBounds,
                    entryPoints: ['dc_bounds_main'],
                });
                this.boundsKernels.set(g.vertices, id);
                this.boundsStale.add(index);
            }
            const step = this.step(id, 1, WORKGROUP_SIZE, this.groupStep(index), RECORD_ONE, index);
            if (g.deforming) always.push(step);
            else if (this.boundsStale.has(index)) once.push(step);
        });
        for (const [v, id] of [...this.boundsKernels]) {
            if (used.has(v)) continue;
            pipelines.release(id);
            this.boundsKernels.delete(v);
        }
        this.boundsStale.clear();
        this.boundsOnce = once;
        this.boundsAlways = always;
    }

    /**
     * Os parâmetros, escritos quando mudam: a versão das tabelas, as posições, os grupos, os bits, a hierarquia e as
     * instâncias dos grupos (a base da fração descartada).
     */
    private writeParams(continuous: boolean, kept: boolean): void {
        this.paramsDirty = false;
        this.writtenContinuous = continuous;
        this.writtenKept = kept;
        const flags =
            (this.enabledNow ? ENABLED : 0) | (continuous ? CONTINUOUS : 0) | (kept ? KEPT : 0);
        const values = {
            counts: [this.version, this.slotCount, this.groups.length, flags],
            hzb: [HZB_WIDTH, HZB_HEIGHT, hzbLevels(), this.instances],
        };
        const key = JSON.stringify(values);
        if (key === this.paramsKey) return;
        this.ctx.resources.writeNow(this.ctx.work, PARAMS, DrawCullParamsSchema.pack(values));
        this.paramsKey = key;
    }
}
