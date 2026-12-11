import type { WorkContext } from '../../../scene/flows/FlowWork';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { POSITION_STEP_PARAMS, PositionStepParamsSchema } from '../shaders/positionStep';

export { POSITION_COLLIDE, POSITION_PREDICT, POSITION_VELOCITY } from '../shaders/positionStep';

/** O que as fases comuns de um passo recebem, igual em todas as iterações do quadro. */
export interface PositionStepValues {
    readonly gravity: readonly number[];
    readonly substeps: number;
    readonly anchor: readonly number[];
    readonly count: number;
    readonly radius: number;
    readonly fieldDensity: number;
}

/**
 * Os parâmetros das fases comuns dos corpos resolvidos por posição (XPBD e FEM; spec 045, R4) — parte do espaço de
 * trabalho do estágio: uma região de `position_step` por iteração do quadro, escrita por evento (`write`). O estágio
 * declara os pipelines `POSITION_PREDICT`, `POSITION_COLLIDE` e `POSITION_VELOCITY` e liga a cada despacho a região da iteração (`offset`).
 */
export class PositionStep {
    private readonly params: PerStepUniforms;

    constructor(ctx: WorkContext) {
        this.params = new PerStepUniforms(ctx, {
            id: POSITION_STEP_PARAMS,
            schema: PositionStepParamsSchema,
        });
        this.params.reserve(1);
    }

    /** Escreve as regiões das `iterations` iterações que um quadro pode ter (por evento, pelo estágio). */
    write(iterations: number, values: PositionStepValues): void {
        this.params.reserve(iterations);
        const g = values.gravity;
        const a = values.anchor;
        for (let i = 0; i < iterations; i++)
            this.params.write(i, {
                gravity: [g[0] ?? 0, g[1] ?? -9.81, g[2] ?? 0],
                substeps: values.substeps,
                anchor: [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, 0],
                count: values.count,
                radius: values.radius,
                // A iteração da região: o kernel tira dela o fim do substep (o mesmo tempo em qualquer taxa, spec 009).
                iteration: i,
                field_density: values.fieldDensity,
            });
        this.params.flush(iterations);
    }

    /** O offset dinâmico da região da iteração `i`. */
    offset(i: number): number {
        return this.params.offset(i);
    }
}
