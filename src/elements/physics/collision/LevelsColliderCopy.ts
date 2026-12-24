import type { Frame, StorageBufferSpec, UniformBufferSpec } from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { BindingSource } from '../../../scene/flows/FlowBinding';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import {
    surfaceBakeResources,
    surfaceColliderLevels,
    surfaceLevelsResources,
    SurfaceLevelsCopyParamsSchema,
} from '../shaders/surfaceCollider';

/** O que a cópia dos níveis de um colisor precisa saber dele. */
export interface LevelsCopyData {
    /** O início do campo do colisor no pool dos campos. */
    readonly first: number;
    /** Amostras por lado de um nível. */
    readonly samples: number;
    /** Níveis. */
    readonly levels: number;
    /** O slot da matriz de mundo do dono, ou `0xffffffff` (a identidade). */
    readonly worldSlot: number;
    /** A folga de contato (m). */
    readonly margin: number;
}

/**
 * A parte de trabalho que leva os níveis de altura de um colisor de superfície ao campo dele (spec 050): o que o grafo
 * de geometria do terreno gravou (as grades e as alturas) vai para o pool dos campos, com o cabeçalho, antes de a
 * física do quadro o ler. Uma por colisor de níveis, do estágio dos colisores de superfície.
 */
export class LevelsColliderCopy implements WorkPart {
    private readonly id: string;
    private readonly declared: GPUDescriptor[];
    private readonly params: UniformBufferSpec;
    private kernel: string | undefined;
    private count = 0;

    constructor(
        private readonly ctx: WorkContext,
        name: string,
    ) {
        this.id = `scl:${name}`;
        this.declared = [
            {
                id: `${this.id}:params`,
                role: 'uniform',
                schema: SurfaceLevelsCopyParamsSchema,
                regions: { count: 1 },
            },
        ];
        ctx.work.use(this);
        ctx.work.refresh();
        const buffer = ctx.resources.bufferOf(ctx.work, `${this.id}:params`);
        if (buffer === undefined || buffer.subkind !== 'uniform')
            throw new Error(`${this.id}: o trabalho do estágio não está na cena.`);
        this.params = buffer;
    }

    descriptors(): readonly GPUDescriptor[] {
        return this.declared;
    }

    /** Liga a cópia aos níveis do colisor e ao pool dos campos (de novo quando um dos dois é realocado). */
    prepare(levels: StorageBufferSpec, field: StorageBufferSpec, data: LevelsCopyData): void {
        if (this.kernel !== undefined) this.ctx.work.pipelines.release(this.kernel);
        this.kernel = this.ctx.work.pipelines.kernel({
            discriminator: this.id,
            shader: surfaceColliderLevels,
            entryPoint: 'scl_copy_main',
            bindings: new Map<WgslResource, BindingSource>([
                [surfaceLevelsResources.params, this.params],
                [surfaceLevelsResources.levels, levels],
                [surfaceBakeResources.field, field],
            ]),
            preferAsync: true,
        });
        this.count = 4 * data.levels + data.levels * data.samples * data.samples;
        this.ctx.resources.writeRegions(this.ctx.work, `${this.id}:params`, [
            {
                first: data.first,
                samples: data.samples,
                levels: data.levels,
                world_slot: data.worldSlot,
                margin: data.margin,
                _pad0: 0,
                _pad1: 0,
                _pad2: 0,
            },
        ]);
    }

    /** O programa está compilado e ligado. */
    ready(): boolean {
        return (
            this.kernel !== undefined && this.ctx.work.pipelines.compute(this.kernel) !== undefined
        );
    }

    /** Grava a cópia dos níveis e o cabeçalho. */
    record(frame: Frame): void {
        const kernel = this.kernel;
        if (kernel === undefined) return;
        frame.compute('SurfaceColliderFlow', (pass) => {
            this.ctx.work.pipelines.use(pass.bind, kernel);
            pass.dispatch.invocations(Math.max(1, this.count), WORKGROUP_SIZE.value);
        });
    }

    /** Solta o programa e os parâmetros. */
    dispose(): void {
        if (this.kernel !== undefined) this.ctx.work.pipelines.release(this.kernel);
        this.kernel = undefined;
        this.ctx.work.drop(this);
    }
}
