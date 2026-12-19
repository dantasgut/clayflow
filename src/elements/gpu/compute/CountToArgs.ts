import type { BindingKey, BindingSource } from '../../../scene/flows/FlowBinding';
import type { ComputePass, Frame, IndirectBufferSpec } from '../../../scene/contracts/gpu';
import type { WorkContext } from '../../../scene/flows/FlowWork';
import { SET_COUNT_DISPATCH_OFFSET, SetCountSchema } from '../../../scene/graph/SetCountSchema';
import { FrameUniforms } from './FrameUniforms';
import { PerStepUniforms } from './PerStepUniforms';
import { CountToArgsParamsSchema } from './schemas';
import { countToArgs, countToArgsResources } from './shaders';

/**
 * Contagem lida na GPU (spec 031): o registro `SetCount` de índice `index` em `counts`, com o despacho para grupos de
 * 256 já derivado no mesmo fluxo (`CountToArgs` com `workgroupSize: 256` gravado antes). Aceito no lugar de um número
 * pelo `record` de `PrefixSum`, `RadixSort`, `Compaction` e `Reduce` preparados com `counts`.
 */
export interface GpuCount {
    /** Registros `SetCount` (descritor `indirect`). */
    readonly counts: IndirectBufferSpec;
    /** Índice do registro. */
    readonly index: number;
}

/** Opções de `CountToArgs`. */
export interface CountToArgsOptions {
    /** Prefixo único dos recursos da instância. */
    readonly discriminator: string;
}

/** Argumentos de `CountToArgs.record`. */
export interface CountToArgsRecordArgs {
    /** Registros `SetCount` (descritor `indirect`), preparados antes (`prepare`). */
    readonly counts: IndirectBufferSpec;
    /** Índice do registro. */
    readonly index: number;
    /** Invocações por grupo do despacho derivado. */
    readonly workgroupSize: number;
    /** Índices (ou vértices) por elemento no desenho; instanciado, índices por instância. Padrão 0 (sem desenho). */
    readonly perElement?: number;
    /** Instanciado: `count` instâncias de `perElement` índices. Padrão: uma instância de `count · perElement`. */
    readonly instanced?: boolean;
}

/**
 * Contagem → argumentos indiretos (spec 031, R10): um kernel de uma invocação lê a contagem de um registro `SetCount`,
 * escrita na GPU por um nó, e escreve no mesmo registro o despacho linear (`workgroupsIndirect` no byte 4, dividido em
 * x/y como `Dispatcher.invocations`) e o desenho (byte 16). A contagem nunca volta à CPU.
 *
 * Duas fases (spec 006): `prepare(counts, gravaçõesPorQuadro)` prepara o kernel pela C2 (um pipeline do Flow dono por
 * registro `counts`, T060g) e reserva as regiões de uniform (no Resource de trabalho, spec 039), fora da gravação;
 * `record` só grava.
 *
 * Quando os argumentos não mudam de um quadro para o outro (o mesmo registro, o mesmo tamanho de grupo), a conversão é
 * preparada com eles uma vez (`prepareFixed`: a região de uniform escrita na preparação) e `recordFixed` só grava o
 * despacho — nada é conferido nem escrito pela CPU a cada quadro (spec 042).
 */
export class CountToArgs {
    private readonly disc: string;
    private readonly params: FrameUniforms;
    /** O pipeline (id) de cada registro `counts` preparado. */
    private readonly kernels = new Map<IndirectBufferSpec, string>();
    /** As conversões de argumentos fixos: as regiões (escritas na preparação), e por registro o kernel e o lugar dele. */
    private readonly fixedParams: PerStepUniforms;
    private readonly fixed: { readonly id: string; offset: number }[] = [];
    private readonly fixedOf = new Map<IndirectBufferSpec, number>();

    /**
     * Confere uma contagem da GPU recebida por `owner`: índice inteiro ≥ 0 com o registro inteiro dentro de `counts`.
     * @throws RangeError caso contrário.
     */
    static check(owner: string, count: GpuCount): void {
        if (!Number.isInteger(count.index) || count.index < 0) {
            throw new RangeError(
                `${owner}: índice do registro SetCount deve ser inteiro ≥ 0 (recebeu ${count.index}).`,
            );
        }
        const end = (count.index + 1) * SetCountSchema.stride;
        if (end > count.counts.byteSize) {
            throw new RangeError(
                `${owner}: registro SetCount ${count.index} (até o byte ${end}) fora do buffer de ${count.counts.byteSize} B.`,
            );
        }
    }

    /** Byte, em `count.counts`, dos argumentos de despacho do registro (para `workgroupsIndirect`). */
    static dispatchOffset(count: GpuCount): number {
        return count.index * SetCountSchema.stride + SET_COUNT_DISPATCH_OFFSET;
    }

    constructor(
        private readonly ctx: WorkContext,
        options: CountToArgsOptions,
    ) {
        this.disc = options.discriminator;
        this.params = new FrameUniforms(ctx, {
            id: `${this.disc}:count_to_args`,
            schema: CountToArgsParamsSchema,
        });
        this.fixedParams = new PerStepUniforms(ctx, {
            id: `${this.disc}:count_to_args_fixed`,
            schema: CountToArgsParamsSchema,
        });
    }

    /** Confere os argumentos de uma conversão. @throws RangeError para argumentos inválidos. */
    private validate(args: CountToArgsRecordArgs): void {
        for (const [name, v, min] of [
            ['index', args.index, 0],
            ['workgroupSize', args.workgroupSize, 1],
            ['perElement', args.perElement ?? 0, 0],
        ] as const) {
            if (!Number.isInteger(v) || v < min)
                throw new RangeError(
                    `CountToArgs(${this.disc}): ${name} deve ser inteiro ≥ ${min} (recebeu ${v}).`,
                );
        }
        CountToArgs.check(`CountToArgs(${this.disc})`, args);
    }

    /** Os valores do uniform de uma conversão. */
    private paramsOf(args: CountToArgsRecordArgs): Record<string, number> {
        return {
            index: args.index,
            group_size: args.workgroupSize,
            per_element: args.perElement ?? 0,
            instances: 1,
            instanced: args.instanced === true ? 1 : 0,
            max_x: this.ctx.core.capabilities().limits.maxComputeWorkgroupsPerDimension ?? 65_535,
        };
    }

    /**
     * Prepara a conversão de argumentos fixos sobre `args.counts` (uma por registro: preparar de novo o mesmo registro
     * reescreve a região dele): confere os argumentos, escreve a região de uniform e prepara o kernel, fora da gravação.
     * Devolve o lugar para `recordFixed`.
     * @throws RangeError para argumentos inválidos.
     */
    prepareFixed(args: CountToArgsRecordArgs): number {
        this.validate(args);
        const pipelines = this.ctx.work.pipelines;
        const r = countToArgsResources;
        const known = this.fixedOf.get(args.counts);
        const place = known ?? this.fixed.length;
        const grown = this.fixedParams.reserve(place + 1);
        if (known === undefined) {
            this.fixed.push({ id: `${this.disc}:count_to_args_fixed:${place}`, offset: 0 });
            this.fixedOf.set(args.counts, place);
        }
        this.fixedParams.write(place, this.paramsOf(args));
        this.fixedParams.flush(this.fixed.length);
        this.fixed.forEach((f, k) => {
            f.offset = this.fixedParams.offset(k);
        });
        const sources = new Map<BindingKey, BindingSource>();
        // As regiões cresceram (outro buffer): os kernels de antes leem o uniform novo.
        if (grown)
            for (const f of this.fixed)
                sources.set({ pipeline: f.id, resource: r.params }, this.fixedParams.source());
        const entry = this.fixed[place]!;
        if (known === undefined) {
            sources.set({ pipeline: entry.id, resource: r.params }, this.fixedParams.source());
            sources.set({ pipeline: entry.id, resource: r.counts }, args.counts);
        }
        if (sources.size > 0) pipelines.bind(sources);
        if (known === undefined)
            pipelines.prepare({
                id: entry.id,
                role: 'compute',
                shader: countToArgs,
                entryPoints: ['count_to_args_main'],
            });
        return place;
    }

    /** Grava a conversão de argumentos fixos do lugar `place` (`prepareFixed`); sem o kernel compilado, nada. */
    recordFixed(frame: Frame, place: number): void {
        const entry = this.fixed[place];
        if (entry === undefined) return;
        const kernel = this.ctx.work.pipelines.compute(entry.id);
        if (kernel === undefined) return;
        frame.compute('CountToArgs', (pass) => {
            pass.bind.setPipeline(kernel.spec);
            kernel.bindTo(pass.bind, { draw: [entry.offset] });
            pass.dispatch.workgroups(1);
        });
    }

    /**
     * Grava a conversão de argumentos fixos do lugar `place` num passe já aberto (quem grava a contagem e os despachos
     * que a usam em passes seus — spec 047, T063: o passo do gás); sem o kernel compilado, nada.
     */
    recordFixedIn(pass: ComputePass, place: number): void {
        const entry = this.fixed[place];
        if (entry === undefined) return;
        const kernel = this.ctx.work.pipelines.compute(entry.id);
        if (kernel === undefined) return;
        pass.bind.setPipeline(kernel.spec);
        kernel.bindTo(pass.bind, { draw: [entry.offset] });
        pass.dispatch.workgroups(1);
    }

    /** Prepara a conversão sobre `counts` para até `recordsPerFrame` gravações por quadro. Idempotente. */
    prepare(counts: IndirectBufferSpec, recordsPerFrame = 1): void {
        const grown = this.params.reserve(recordsPerFrame);
        const pipelines = this.ctx.work.pipelines;
        const r = countToArgsResources;
        if (grown) {
            // As regiões cresceram (outro buffer): os pipelines de antes leem o uniform novo.
            const sources = new Map<BindingKey, BindingSource>();
            for (const id of this.kernels.values())
                sources.set({ pipeline: id, resource: r.params }, this.params.source());
            if (sources.size > 0) pipelines.bind(sources);
        }
        if (this.kernels.has(counts)) return;
        const id = `${this.disc}:count_to_args:${this.kernels.size}`;
        this.kernels.set(counts, id);
        pipelines.bind(
            new Map<BindingKey, BindingSource>([
                [{ pipeline: id, resource: r.params }, this.params.source()],
                [{ pipeline: id, resource: r.counts }, counts],
            ]),
        );
        pipelines.prepare({
            id,
            role: 'compute',
            shader: countToArgs,
            entryPoints: ['count_to_args_main'],
        });
    }

    /**
     * Grava a conversão do registro `index`.
     * @throws Error se `counts` não foi preparado; RangeError para argumentos inválidos.
     */
    record(frame: Frame, args: CountToArgsRecordArgs): void {
        const id = this.kernels.get(args.counts);
        if (id === undefined)
            throw new Error(`CountToArgs(${this.disc}): prepare(counts) antes de gravar.`);
        const kernel = this.ctx.work.pipelines.compute(id);
        if (kernel === undefined) return;
        this.validate(args);
        const offset = this.params.allocate(frame, this.paramsOf(args));
        frame.compute('CountToArgs', (pass) => {
            pass.bind.setPipeline(kernel.spec);
            kernel.bindTo(pass.bind, { draw: [offset] });
            pass.dispatch.workgroups(1);
        });
    }

    /** O kernel do registro `counts` foi preparado e está compilado (sem ele, `record` não grava). */
    ready(counts: IndirectBufferSpec): boolean {
        const id = this.kernels.get(counts);
        return id !== undefined && this.ctx.work.pipelines.compute(id) !== undefined;
    }

    /** O kernel da conversão de argumentos fixos do lugar `place` está compilado (sem ele, `recordFixed` não grava). */
    fixedReady(place: number): boolean {
        const entry = this.fixed[place];
        return entry !== undefined && this.ctx.work.pipelines.compute(entry.id) !== undefined;
    }

    /** Libera os pipelines (as regiões de uniform são do Resource de trabalho). */
    destroy(): void {
        for (const id of this.kernels.values()) this.ctx.work.pipelines.release(id);
        for (const f of this.fixed) this.ctx.work.pipelines.release(f.id);
        this.kernels.clear();
        this.fixed.length = 0;
        this.fixedOf.clear();
        this.params.release();
        this.fixedParams.release();
    }
}
