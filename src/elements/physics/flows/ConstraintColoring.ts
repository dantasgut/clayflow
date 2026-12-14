import type { BindingKey, BindingSource, PreparedCompute } from '../../../scene/flows/FlowBinding';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import type { Frame, StorageBufferSpec } from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import { wordBuffer } from '../../gpu/compute/schemas';
import { coloringMarks, type ColoringKernel } from '../shaders/coloring';

/** Invocações do grupo de uma faixa (`CC_THREADS`, `constraint_color.wgsl`). */
const COLOR_THREADS = 256;

/** O que o estágio dá para preparar e ligar (por evento). */
interface ColoringStage {
    prepare(descriptor: PipelineDescriptor): unknown;
    release(id: string): void;
    bind(sources: Map<BindingKey, BindingSource>): void;
}

/** Os pipelines do estágio na gravação (`bound.pipelines`). */
type Pipelines = ReadonlyMap<string, { readonly role: string; readonly ready?: boolean }>;

/** Um tipo de restrição colorido pela peça: a instância do kernel e o registro (o tamanho do rascunho). */
export interface ColoredConstraint {
    readonly kernel: ColoringKernel;
    readonly schema: StructSchema;
}

/**
 * A coloração das restrições dos corpos na GPU (spec 045, T074) — parte do espaço de trabalho do estágio (XPBD ou
 * FEM): para cada tipo de restrição, o rascunho do trecho (o mesmo registro), e as marcas dos nós (três palavras por
 * partícula). O estágio a prepara quando a topologia muda (corpo ou restrição entrou ou saiu) e grava `record` no
 * começo do quadro seguinte: um grupo de trabalho por faixa de corpo colore e ordena as restrições dele
 * (`constraint_color.wgsl`). Não roda por quadro.
 */
export class ConstraintColoring implements WorkPart {
    private capacities: number[];
    private counts: number[];
    private particleCapacity = 0;
    /** Há coloração pendente (marcada na mudança de topologia, por evento) e as faixas a colorir. */
    private colorDirty = false;
    private pending = 0;

    constructor(
        private readonly ctx: WorkContext,
        private readonly label: string,
        private readonly types: readonly ColoredConstraint[],
    ) {
        this.capacities = types.map(() => 0);
        this.counts = types.map(() => 0);
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        if (this.particleCapacity === 0) return [];
        return [
            wordBuffer(this.id('marks'), this.particleCapacity * 12),
            ...this.types.map((t, i) =>
                wordBuffer(
                    this.id(`scratch_${i}`),
                    Math.max(1, this.capacities[i]!) * t.schema.stride,
                ),
            ),
        ];
    }

    /**
     * Prepara a coloração (por evento, na mudança de topologia): `counts` os slots de cada tipo de restrição (o tamanho
     * dos pools), `particles` os do pool de partículas e `ranges` as faixas de corpo. O quadro seguinte colore.
     */
    prepare(
        stage: ColoringStage,
        counts: readonly number[],
        particles: number,
        ranges: number,
    ): void {
        this.counts = [...counts];
        if (particles === 0 || ranges === 0 || counts.every((c) => c === 0)) {
            for (const t of this.types) stage.release(t.kernel.pipeline.id);
            this.colorDirty = false;
            return;
        }
        const grow = (n: number, cap: number): number =>
            n > cap ? Math.max(cap, 2 ** Math.ceil(Math.log2(n))) : cap;
        const capacities = counts.map((c, i) => grow(c, this.capacities[i]!));
        const particleCapacity = grow(particles, this.particleCapacity);
        if (
            particleCapacity !== this.particleCapacity
            || capacities.some((c, i) => c !== this.capacities[i])
        ) {
            this.capacities = capacities;
            this.particleCapacity = particleCapacity;
            this.ctx.work.refresh();
            // Os buffers cresceram: o grupo de ligação montado guardaria os de antes — os pipelines são refeitos.
            for (const t of this.types) stage.release(t.kernel.pipeline.id);
        }
        const sources = new Map<BindingKey, BindingSource>([[coloringMarks, this.buffer('marks')]]);
        this.types.forEach((t, i) => sources.set(t.kernel.scratch, this.buffer(`scratch_${i}`)));
        stage.bind(sources);
        this.types.forEach((t, i) => {
            if (counts[i]! > 0) stage.prepare(t.kernel.pipeline);
            else stage.release(t.kernel.pipeline.id);
        });
        this.pending = ranges;
        this.colorDirty = true;
    }

    /**
     * Grava a coloração pendente (antes das restrições do quadro): um grupo por faixa em cada tipo com restrições. Com
     * algum pipeline ainda compilando, espera o quadro seguinte — até lá as faixas têm zero cores, e o solver não
     * resolve as restrições delas.
     */
    record(frame: Frame, pipelines: Pipelines): void {
        if (!this.colorDirty) return;
        const ready = this.types.map((t, i): PreparedCompute | undefined | null => {
            if (this.counts[i] === 0) return undefined;
            const p = pipelines.get(t.kernel.pipeline.id);
            return p?.role === 'compute' && p.ready === true
                ? (p as unknown as PreparedCompute)
                : null;
        });
        if (ready.some((p) => p === null)) return;
        const ranges = this.pending;
        for (const p of ready) {
            if (p === undefined || p === null) continue;
            frame.compute(`${this.label}.color`, (pass) => {
                pass.bind.setPipeline(p.spec);
                p.bindTo(pass.bind);
                pass.dispatch.invocations(ranges * COLOR_THREADS, COLOR_THREADS);
            });
        }
        this.colorDirty = false;
    }

    private id(name: string): string {
        return `${this.label}:color_${name}`;
    }

    private buffer(name: string): StorageBufferSpec {
        return this.ctx.resources.bufferOf(this.ctx.work, this.id(name)) as StorageBufferSpec;
    }
}
