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
/** A palavra das medidas com o modo que a política pede (`DC_STAT_MODE`: 0 as listas da GPU, 1 o desenho direto). */
const STAT_MODE = 4;
/** Despachos indiretos (3 palavras): a hierarquia (2), a fase 2, a soma da lista 2 (até 5) e a lista 2. */
const DISPATCH_RECORDS = 9;
/** Grupos de trabalho por eixo de um despacho (o mínimo garantido do WebGPU). */
const MAX_WORKGROUPS = 65535;
/**
 * O modo do desenho: com o descarte, as listas montadas na GPU; direto, a lista de instâncias da C2 e os argumentos de
 * todas as instâncias. Quem escolhe é a política na GPU (`dc_policy_main`, pelas medidas e pelo relógio dela na série):
 * a CPU só lê de volta o modo pedido e o aplica.
 */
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
    readonly args: number;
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
    /** O registro de cada despacho indireto da fase 2 (a fase 2, a soma da lista 2, a lista 2). */
    private scanRecords: { up: number[]; top: number; down: number[] } = {
        up: [],
        top: 0,
        down: [],
    };
    private scatterRecord = 0;
    /** O device tem `indirect-first-instance`. */
    readonly indirect: boolean;
    /** O modo em vigor: as listas da GPU ou o desenho direto da lista da C2. */
    private mode: 'cull' | 'direct' = 'direct';
    /** A leitura de volta do modo pedido pela política: em curso, a que chegou e a marca da chegada. */
    private reading = false;
    private measured: Record<string, unknown> | undefined;
    private decisionDirty = false;
    /** O modo mudou: o dono refaz a preparação (as ligações e o plano do desenho dependem dele). */
    pending = false;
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
    ): boolean {
        this.groups = groups;
        this.pending = false;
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
        // Sem o descarte, direto; ligado agora, começa descartando (depois a política pede o modo).
        if (!enabled) this.mode = 'direct';
        else if (!this.enabledNow) this.mode = 'cull';
        this.enabledNow = enabled;
        this.instances = instances;
        this.paramsDirty = true;
        if (this.mode === 'direct') this.writeDirectArgs();
        this.plan();
        return true;
    }

    /** A leitura do modo pedido que chegou (antes da preparação do quadro): aplicada só quando é outro. */
    decide(): void {
        if (this.decisionDirty) this.applyDecision();
    }

    /**
     * A cada quadro, sem processar: a continuidade das séries por comparação (o motor só a diz à CPU; mudou, os
     * parâmetros são reescritos) e o pedido da leitura do modo, um por vez.
     */
    sync(hzb: BoundChannel | undefined, stats: BoundChannel | undefined): void {
        if (!this.active) return;
        const kept = this.enabledNow && stats?.age(1) === 1;
        const continuous = kept && hzb?.age(1) === 1;
        if (continuous !== this.writtenContinuous || kept !== this.writtenKept)
            this.paramsDirty = true;
        if (this.paramsDirty) this.writeParams(continuous, kept);
        if (this.enabledNow) this.requestDecision();
    }

    /**
     * Antes da fase 1 do desenho: a política (o estado da oclusão e o modo pedido, pelas medidas do quadro anterior),
     * as contagens produzidas na GPU nos modelos, as caixas, a fase 1, a lista 1 e os argumentos dela. No modo direto,
     * só a política e as contagens nos argumentos de todas as instâncias.
     */
    recordEarly(frame: Frame, stats: BoundChannel | undefined): void {
        const pipelines = this.ctx.work.pipelines;
        const policy = this.policy;
        if (this.mode === 'direct') {
            const args = this.buffer(ARGS);
            if (args !== undefined && this.indirect)
                for (const c of this.copies) frame.copy(c.buffer, args, 4, c.offset, c.args);
            if (
                !this.enabledNow
                || policy === undefined
                || pipelines.compute(policy.kernel) === undefined
            )
                return;
            frame.compute('ForwardFlow.cull', (pass) => {
                this.record(pass, policy);
            });
            stats?.written();
            return;
        }
        if (policy === undefined) return;
        const template = this.buffer(TEMPLATE);
        if (template !== undefined)
            for (const c of this.copies) frame.copy(c.buffer, template, 4, c.offset, c.template);
        frame.compute('ForwardFlow.cull', (pass) => {
            this.record(pass, policy);
            for (const s of this.boundsOnce) this.record(pass, s);
            for (const s of this.boundsAlways) this.record(pass, s);
            for (const s of this.early) this.record(pass, s);
        });
        stats?.written();
        // As caixas estáticas ficam; as deformadas seguem na lista delas.
        this.boundsOnce = NO_STEPS;
    }

    /**
     * Depois da fase 1 do desenho (com as duas fases): a hierarquia deste quadro pela profundidade, a fase 2 contra ela,
     * a lista 2 e os argumentos dela e das duas juntas — pelos despachos que a política escreveu (zero nos quadros sem
     * elas). A fatia da série fica gravada (o quadro seguinte a lê).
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

    /** Pede a leitura de volta das medidas (o modo que a política pede), sem bloquear; uma por vez. */
    private requestDecision(): void {
        if (this.reading) return;
        this.reading = true;
        void this.awaitDecision(this.ctx.resources.read(this.ctx.work, DRAW_CULL_STATS));
    }

    /** A chegada da leitura (device perdido ou cena descartada: a leitura é descartada). */
    private async awaitDecision(read: Promise<Record<string, unknown> | undefined>): Promise<void> {
        try {
            this.measured = await read;
            this.decisionDirty = true;
        } catch {
            this.measured = undefined;
        } finally {
            this.reading = false;
        }
    }

    /** O modo pedido pela política, quando é outro que o em vigor: o dono refaz a preparação. */
    private applyDecision(): void {
        this.decisionDirty = false;
        const w = this.measured?.w as ArrayLike<number> | undefined;
        this.measured = undefined;
        if (w === undefined || !this.enabledNow) return;
        const mode = w[STAT_MODE] === 1 ? 'direct' : 'cull';
        if (mode === this.mode) return;
        this.mode = mode;
        this.directArgsKey = '';
        this.pending = true;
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
        const key = `${this.sourcesBound}|${counts.join(',')}|${this.steps.capacity}`;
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
        template.set([HZB_WIDTH / 16, HZB_HEIGHT / 16, 1], 0);
        put(1, 1);
        put(2, Math.ceil(this.slotCount / WORKGROUP_SIZE));
        const top = counts.length - 1;
        let record = 3;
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
        this.scanRecords = { up, top: topRecord, down };
        this.scatterRecord = record;
        put(record, Math.ceil(this.slotCount / WORKGROUP_SIZE));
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
     * A soma de prefixos inclusiva das marcas da lista `list`, no lugar: subida, topo e descida — com `indirect`, pelos
     * registros dos despachos indiretos (a lista 2: zero nos quadros sem a fase 2); senão diretos.
     */
    private scanSteps(list: number, indirect: boolean): CullStep[] {
        const counts = scanLevelCounts(this.slotCount);
        const top = counts.length - 1;
        const out: CullStep[] = [];
        const groups = (k: number): number => Math.ceil(counts[k]! / SCAN_GROUP) * SCAN_GROUP;
        for (let k = 0; k < top; k++)
            out.push(
                this.step(
                    this.kernels.get('dc_scan_up_main')!,
                    groups(k),
                    SCAN_GROUP,
                    this.scanStep(list, k),
                    indirect ? this.scanRecords.up[k] : undefined,
                ),
            );
        out.push(
            this.step(
                this.kernels.get('dc_scan_top_main')!,
                1,
                SCAN_GROUP,
                this.scanStep(list, top),
                indirect ? this.scanRecords.top : undefined,
            ),
        );
        for (let k = top - 1; k >= 0; k--)
            out.push(
                this.step(
                    this.kernels.get('dc_scan_down_main')!,
                    groups(k),
                    SCAN_GROUP,
                    this.scanStep(list, k),
                    indirect ? this.scanRecords.down[top - 1 - k] : undefined,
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
        const early: CullStep[] = [];
        if (n > 0) early.push(this.step(K('dc_phase1_main'), n, WORKGROUP_SIZE));
        early.push(...this.scanSteps(0, false));
        if (n > 0) early.push(this.step(K('dc_scatter_main'), n, WORKGROUP_SIZE, 0));
        early.push(this.step(K('dc_args_main'), groups, WORKGROUP_SIZE, 0));
        this.early = early;
        const hzb = this.hzbKernel;
        this.late =
            hzb === undefined
                ? NO_STEPS
                : [
                      this.step(hzb, 0, WORKGROUP_SIZE, undefined, 0),
                      this.step(K('dc_hzb_top_main'), 0, WORKGROUP_SIZE, undefined, 1),
                      this.step(K('dc_phase2_main'), 0, WORKGROUP_SIZE, undefined, 2),
                      ...this.scanSteps(1, true),
                      this.step(K('dc_scatter_main'), 0, WORKGROUP_SIZE, 1, this.scatterRecord),
                      this.step(K('dc_args_main'), groups, WORKGROUP_SIZE, 1),
                  ];
        this.copies = this.groups.flatMap((g, index) =>
            g.source === undefined
                ? []
                : [
                      {
                          buffer: g.source.buffer,
                          offset: g.source.offset,
                          template: index * ARGS_WORDS * 4,
                          args: (index * DRAW_CULL_RECORDS + 2) * ARGS_WORDS * 4,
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
            const step = this.step(id, 1, WORKGROUP_SIZE, this.groupStep(index), undefined, index);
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
     * Os parâmetros, escritos quando mudam: o modo em vigor (a política conta o tempo dele), as posições, os grupos, os
     * bits, a hierarquia e as instâncias dos grupos (a base da fração descartada).
     */
    private writeParams(continuous: boolean, kept: boolean): void {
        this.paramsDirty = false;
        this.writtenContinuous = continuous;
        this.writtenKept = kept;
        const flags =
            (this.enabledNow ? ENABLED : 0) | (continuous ? CONTINUOUS : 0) | (kept ? KEPT : 0);
        const values = {
            counts: [this.mode === 'direct' ? 1 : 0, this.slotCount, this.groups.length, flags],
            hzb: [HZB_WIDTH, HZB_HEIGHT, hzbLevels(), this.instances],
        };
        const key = JSON.stringify(values);
        if (key === this.paramsKey) return;
        this.ctx.resources.writeNow(this.ctx.work, PARAMS, DrawCullParamsSchema.pack(values));
        this.paramsKey = key;
    }
}
