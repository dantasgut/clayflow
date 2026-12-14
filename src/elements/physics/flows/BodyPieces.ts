import type {
    BindingKey,
    BindingSource,
    PreparedCompute,
    TransitionContext,
} from '../../../scene/flows/FlowBinding';
import type { FlowEvent } from '../../../scene/flows/FlowTransitions';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import type { Frame, StorageBufferSpec } from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { wordBuffer } from '../../gpu/compute/schemas';
import { piecesResources, PiecesOverflowSchema } from '../shaders/pieces';
import type { BoundPool } from '../../../scene/flows/slots';
import type { World } from '../../../scene/world/World';
import { ParticleBody } from '../bodies/ParticleBody';

/** Invocações do grupo de uma faixa (`PC_THREADS`, `body_pieces.wgsl`). */
const PIECES_THREADS = 256;

/** O que o estágio dá para preparar e ligar (por evento). */
interface PiecesStage {
    prepare(descriptor: PipelineDescriptor): unknown;
    release(id: string): void;
    bind(sources: Map<BindingKey, BindingSource>): void;
}

/** Os pipelines do estágio na gravação (`bound.pipelines`). */
type Pipelines = ReadonlyMap<string, { readonly role: string; readonly ready?: boolean }>;

/**
 * Os pedaços dos corpos que partem (spec 045, T091) — parte do espaço de trabalho do estágio (XPBD ou FEM): o rótulo de
 * cada partícula e a cópia dele, as ligações rompidas que a última numeração viu por faixa e o contador de estouro. Com
 * algum corpo que pode partir no estágio (marcado na mudança de topologia, por evento), grava a cada quadro um grupo por
 * faixa (`body_pieces.wgsl`), que só refaz os pedaços do corpo cujas ligações rompidas mudaram. O contador de estouro é
 * lido na espera do contador da grade do autocontato (o aviso uma vez).
 */
export class BodyPieces implements WorkPart {
    private particleCapacity = 0;
    private rangeCapacity = 0;
    /** Há corpo que pode partir no estágio (por evento) e as faixas a percorrer. */
    private active = false;
    private ranges = 0;
    private warned = false;
    /** O nome do passe (montado uma vez). */
    private readonly passLabel: string;

    constructor(
        private readonly ctx: WorkContext,
        private readonly label: string,
        private readonly pipeline: PipelineDescriptor,
    ) {
        this.passLabel = `${label}.pieces`;
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        if (this.particleCapacity === 0) return [];
        return [
            wordBuffer(this.id('labels'), this.particleCapacity * 4),
            wordBuffer(this.id('before'), this.particleCapacity * 4),
            wordBuffer(this.id('seen'), this.rangeCapacity * 4),
            {
                id: this.id('overflow'),
                role: 'storage-rw',
                schema: PiecesOverflowSchema,
                upload: 'never',
            },
        ];
    }

    /**
     * Prepara os pedaços (por evento, na mudança de topologia): `breakable` se algum corpo do estágio pode partir,
     * `particles` os slots do pool de partículas e `ranges` os das faixas.
     */
    prepare(stage: PiecesStage, breakable: boolean, particles: number, ranges: number): void {
        if (!breakable || particles === 0 || ranges === 0) {
            stage.release(this.pipeline.id);
            this.active = false;
            return;
        }
        const grow = (n: number, cap: number): number =>
            n > cap ? Math.max(cap, 2 ** Math.ceil(Math.log2(n))) : cap;
        const particleCapacity = grow(particles, this.particleCapacity);
        const rangeCapacity = grow(ranges, this.rangeCapacity);
        if (particleCapacity !== this.particleCapacity || rangeCapacity !== this.rangeCapacity) {
            this.particleCapacity = particleCapacity;
            this.rangeCapacity = rangeCapacity;
            this.ctx.work.refresh();
            // Os buffers cresceram: o grupo de ligação montado guardaria os de antes — o pipeline é refeito.
            stage.release(this.pipeline.id);
        }
        stage.bind(
            new Map<BindingKey, BindingSource>([
                [piecesResources.labels, this.buffer('labels')],
                [piecesResources.before, this.buffer('before')],
                [piecesResources.seen, this.buffer('seen')],
                [piecesResources.overflow, this.buffer('overflow')],
            ]),
        );
        stage.prepare(this.pipeline);
        this.ranges = ranges;
        this.active = true;
    }

    /** Grava os pedaços do quadro: um grupo por faixa (o grupo do corpo sem ruptura nova termina na contagem). */
    record(frame: Frame, pipelines: Pipelines): void {
        if (!this.active) return;
        const prepared = pipelines.get(this.pipeline.id);
        if (prepared?.role !== 'compute' || prepared.ready !== true) return;
        const p = prepared as unknown as PreparedCompute;
        const ranges = this.ranges;
        frame.compute(this.passLabel, (pass) => {
            pass.bind.setPipeline(p.spec);
            p.bindTo(pass.bind);
            pass.dispatch.invocations(ranges * PIECES_THREADS, PIECES_THREADS);
        });
    }

    /**
     * Pede a leitura do contador de estouro (com o trabalho alocado), na espera do contador da grade do autocontato do
     * estágio (a mesma espera: os pedaços não armam outra).
     */
    readOverflow(c: Pick<TransitionContext, 'read'>): void {
        if (this.particleCapacity > 0) c.read(this.ctx.work, this.id('overflow'));
    }

    /** A leitura que chegou é a do contador? Avisa (uma vez) e devolve `true`. */
    overflowDelivered(e: FlowEvent): boolean {
        if (e.type !== 'readDelivered' || e.descId !== this.id('overflow')) return false;
        const pieces = Number((e.record as Record<string, unknown> | undefined)?.pieces ?? 0);
        if (pieces > 0 && !this.warned) {
            this.warned = true;
            console.warn(
                `${this.label}: um corpo partiu em ${pieces} pedaços, acima do teto de pedaços dele (maxPieces); o resto ficou no último pedaço.`,
            );
        }
        return true;
    }

    /** Algum corpo das partículas do pool `bodies` pode partir (tem registros reservados para os pedaços)? Por evento. */
    static breakableIn(world: World, bodies: BoundPool): boolean {
        let next = 0;
        while (next < bodies.count) {
            const id = bodies.entityAt(next);
            const range = id === undefined ? undefined : bodies.rangeOf(id);
            if (id === undefined || range === undefined) {
                next++;
                continue;
            }
            next = range.first + range.count;
            for (const r of world.resourcesOf(id))
                if (r instanceof ParticleBody && r.pieceCount > 1) return true;
        }
        return false;
    }

    private id(name: string): string {
        return `${this.label}:pieces_${name}`;
    }

    private buffer(name: string): StorageBufferSpec {
        return this.ctx.resources.bufferOf(this.ctx.work, this.id(name)) as StorageBufferSpec;
    }
}
