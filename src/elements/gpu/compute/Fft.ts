import type { Frame, StorageBufferSpec, UniformBufferSpec } from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { BindingSource } from '../../../scene/flows/FlowBinding';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { SCAN_GROUP } from '../shaders/constants';
import { fftKernel, FftParamsSchema, fftResources } from './shaders';

/** Invocações do grupo de trabalho da transformada: uma linha inteira (até 256 elementos). */
const FFT_GROUP = SCAN_GROUP.value;

/** Opções de `Fft`. */
export interface FftOptions {
    /** Prefixo único dos recursos da instância. */
    readonly discriminator: string;
    /** O lado N dos campos (potência de 2, de 2 a 256). */
    readonly size: number;
    /** Quantos campos complexos de N × N vão em sequência no buffer. */
    readonly fields: number;
}

/**
 * Transformada rápida de Fourier inversa em duas dimensões (spec 050): `fields` campos complexos de N × N num buffer
 * `array<vec2f>` (campo, linha, coluna), transformados no lugar, sem normalização — saída[n] = Σ entrada[k]
 * e^(+2πi k·n / N). Dois passes por gravação (as linhas, as colunas), um grupo de trabalho por linha.
 *
 * Duas fases: `prepare(data)` liga os programas ao buffer, fora da gravação; `record` grava.
 */
export class Fft implements WorkPart {
    readonly size: number;
    readonly fields: number;
    private readonly id: string;
    private readonly declared: GPUDescriptor[];
    private readonly params: UniformBufferSpec;
    private rows: string | undefined;
    private columns: string | undefined;

    constructor(
        private readonly ctx: WorkContext,
        options: FftOptions,
    ) {
        const bits = Math.round(Math.log2(options.size));
        if (1 << bits !== options.size || options.size < 2 || options.size > 256)
            throw new RangeError(
                `Fft(${options.discriminator}): size ${options.size} tem de ser potência de 2, de 2 a 256.`,
            );
        if (!Number.isInteger(options.fields) || options.fields < 1)
            throw new RangeError(
                `Fft(${options.discriminator}): fields ${options.fields} tem de ser inteiro ≥ 1.`,
            );
        this.size = options.size;
        this.fields = options.fields;
        this.id = `${options.discriminator}:fft`;
        this.declared = [
            {
                id: `${this.id}:params`,
                role: 'uniform',
                schema: FftParamsSchema,
                regions: { count: 1 },
            },
        ];
        ctx.work.use(this);
        ctx.work.refresh();
        const buffer = ctx.resources.bufferOf(ctx.work, `${this.id}:params`);
        if (buffer?.subkind !== 'uniform')
            throw new Error(`${this.id}: o trabalho do estágio não está na cena.`);
        this.params = buffer;
        ctx.resources.writeRegions(ctx.work, `${this.id}:params`, [
            { size: this.size, bits, fields: this.fields, _pad: 0 },
        ]);
    }

    descriptors(): readonly GPUDescriptor[] {
        return this.declared;
    }

    /** Liga a transformada ao buffer dos campos (de novo quando ele é realocado). Fora da gravação. */
    prepare(data: StorageBufferSpec): void {
        this.release();
        const bindings = new Map<WgslResource, BindingSource>([
            [fftResources.params, this.params],
            [fftResources.data, data],
        ]);
        const kernel = (name: string, entryPoint: string): string =>
            this.ctx.work.pipelines.kernel({
                discriminator: `${this.id}:${name}`,
                shader: fftKernel,
                entryPoint,
                bindings,
                preferAsync: true,
            });
        this.rows = kernel('rows', 'fft_rows_main');
        this.columns = kernel('columns', 'fft_columns_main');
    }

    /** Os dois programas estão compilados e ligados. */
    ready(): boolean {
        const pipelines = this.ctx.work.pipelines;
        return (
            this.rows !== undefined
            && this.columns !== undefined
            && pipelines.compute(this.rows) !== undefined
            && pipelines.compute(this.columns) !== undefined
        );
    }

    /** Grava a transformada: as linhas e depois as colunas de todos os campos. */
    record(frame: Frame, label: string): void {
        for (const kernel of [this.rows, this.columns]) {
            if (kernel === undefined) throw new Error(`${this.id}: record antes de prepare.`);
            frame.compute(label, (pass) => {
                this.ctx.work.pipelines.use(pass.bind, kernel);
                // Um grupo de 256 por linha de cada campo.
                pass.dispatch.invocations(this.size * this.fields * FFT_GROUP, FFT_GROUP);
            });
        }
    }

    /** Solta os programas e os parâmetros. */
    dispose(): void {
        this.release();
        this.ctx.work.drop(this);
    }

    private release(): void {
        for (const kernel of [this.rows, this.columns])
            if (kernel !== undefined) this.ctx.work.pipelines.release(kernel);
        this.rows = undefined;
        this.columns = undefined;
    }
}
