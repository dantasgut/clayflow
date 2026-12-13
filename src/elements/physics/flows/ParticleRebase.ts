import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import {
    PARTICLE_REBASE_PARAMS as PARAMS,
    ParticleRebaseParamsSchema,
    REBASE_FIELDS,
} from '../shaders/rebase';

export { PARTICLE_REBASE } from '../shaders/rebase';

/**
 * A mudança das partículas para a âncora do domínio (spec 044, R6) como fase comum dos solvers de partículas (spec
 * 045, R4) — parte do espaço de trabalho do estágio: os parâmetros do programa único (`particle_rebase`), tirados do
 * esquema do corpo (onde ficam o bloco e os campos de posição em duas partes). O estágio declara o pipeline
 * `PARTICLE_REBASE` (o programa lê o pool do slot `bodies` e os parâmetros do slot `work`), escreve os parâmetros por
 * evento (`write`: a contagem e a âncora) e grava um despacho antes do passo.
 */
export class ParticleRebase implements WorkPart {
    private readonly resources: ResourceDirectory;
    private readonly layout: {
        readonly stride: number;
        readonly block_at: number;
        readonly fields: number;
        readonly at: number[];
    };
    private written = '';

    /**
     * @param schema - O esquema da partícula do pool do estágio (com as posições em duas partes declaradas em `blocks`).
     * @throws Error se o esquema não tem posição em duas partes, tem mais de `REBASE_FIELDS`, ou elas usam blocos
     * diferentes.
     */
    constructor(
        private readonly ctx: WorkContext,
        schema: StructSchema,
    ) {
        this.resources = ctx.resources;
        const pairs = schema.blockFields;
        if (pairs.length === 0 || pairs.length > REBASE_FIELDS)
            throw new Error(
                `ParticleRebase: o esquema '${schema.name}' tem ${pairs.length} posições em duas partes (de 1 a ${REBASE_FIELDS}).`,
            );
        const block = pairs[0]!.blockOffset;
        if (pairs.some((p) => p.blockOffset !== block))
            throw new Error(
                `ParticleRebase: as posições do esquema '${schema.name}' usam blocos diferentes.`,
            );
        const at = pairs.map((p) => p.positionOffset / 4);
        while (at.length < REBASE_FIELDS) at.push(0);
        this.layout = { stride: schema.stride / 4, block_at: block / 4, fields: pairs.length, at };
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        return [
            { id: PARAMS, role: 'uniform', schema: ParticleRebaseParamsSchema, upload: 'never' },
        ];
    }

    /** Escreve os parâmetros quando a contagem ou a âncora mudam (por evento, pelo estágio). */
    write(count: number, anchor: readonly number[]): void {
        const key = `${count}|${anchor.join(',')}`;
        if (key === this.written) return;
        this.written = key;
        this.resources.writeNow(
            this.ctx.work,
            PARAMS,
            ParticleRebaseParamsSchema.pack({
                anchor: [anchor[0] ?? 0, anchor[1] ?? 0, anchor[2] ?? 0, 0],
                count,
                ...this.layout,
            }),
        );
    }
}
