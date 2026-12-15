import type { Frame, StorageBufferSpec } from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import type { BindingKey, BindingSource } from '../../../scene/flows/FlowBinding';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import { wordBuffer } from '../../gpu/compute/schemas';
import { BodyRecordSchema } from '../bodies/schemas/BodyRecordSchema';
import {
    SOFT_MOMENTUM_CLEAR,
    SOFT_MOMENTUM_SPREAD,
    SOFT_MOMENTUM_SUM,
    softMomentumResources,
} from '../shaders/positionStep';
import { ready, run } from './SoftSelfContact';

/** Os pipelines, na ordem da gravação. */
const PIPELINES: readonly PipelineDescriptor[] = [
    SOFT_MOMENTUM_CLEAR,
    SOFT_MOMENTUM_SUM,
    SOFT_MOMENTUM_SPREAD,
];

/** O que o estágio dá para preparar (por evento). */
interface MomentumStage {
    prepare(descriptor: PipelineDescriptor): unknown;
    release(id: string): void;
    bind(sources: Map<BindingKey, BindingSource>): void;
}

/** O pipeline pronto do estágio (`bound.pipelines`). */
type Pipelines = ReadonlyMap<string, { readonly role: string; readonly ready?: boolean }>;

/**
 * A velocidade do centro de massa de cada corpo mole (C23) — parte do espaço de trabalho do estágio (XPBD ou FEM): as
 * somas do momento e da massa por registro de corpo e os três passes que as fazem e as gravam nas partículas, uma vez
 * por quadro, antes dos subpassos. A colisão decide o quique por ela (o corpo pousado que vibra não quica).
 */
export class SoftBodyMomentum implements WorkPart {
    private capacity = 0;
    private records = 0;
    private present = false;
    /** O rótulo do passe (montado uma vez). */
    private readonly passLabel: string;

    constructor(
        private readonly ctx: WorkContext,
        private readonly label: string,
    ) {
        this.passLabel = `${label}.momentum`;
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        if (this.capacity === 0) return [];
        // Quatro inteiros por registro: o momento em ponto fixo e a massa.
        return [wordBuffer(this.id(), this.capacity * 16)];
    }

    /**
     * Prepara para os registros de corpo da cena (por evento: o estágio prepara quando os corpos dele mudam); sem
     * nenhum, solta os pipelines.
     */
    prepare(stage: MomentumStage): void {
        const records = this.ctx.resources.poolCount(BodyRecordSchema.name);
        this.records = records;
        if (records === 0) {
            if (this.present) for (const p of PIPELINES) stage.release(p.id);
            this.present = false;
            return;
        }
        if (records > this.capacity) {
            this.capacity = Math.max(this.capacity, 2 ** Math.ceil(Math.log2(records)));
            this.ctx.work.refresh();
        }
        stage.bind(
            new Map<BindingKey, BindingSource>([
                [
                    softMomentumResources.momentum,
                    this.ctx.resources.bufferOf(this.ctx.work, this.id()) as StorageBufferSpec,
                ],
            ]),
        );
        if (!this.present) for (const p of PIPELINES) stage.prepare(p);
        this.present = true;
    }

    /** Grava os três passes com os parâmetros do passo `step`, para `particles` partículas. */
    record(frame: Frame, pipelines: Pipelines, step: number[], particles: number): void {
        if (!this.present || particles === 0) return;
        const clear = ready(pipelines, SOFT_MOMENTUM_CLEAR.id);
        const sum = ready(pipelines, SOFT_MOMENTUM_SUM.id);
        const spread = ready(pipelines, SOFT_MOMENTUM_SPREAD.id);
        if (clear === undefined || sum === undefined || spread === undefined) return;
        const records = this.records;
        frame.compute(this.passLabel, (pass) => {
            run(pass, clear, step, records);
            run(pass, sum, step, particles);
            run(pass, spread, step, particles);
        });
    }

    private id(): string {
        return `${this.label}:body_momentum`;
    }
}
