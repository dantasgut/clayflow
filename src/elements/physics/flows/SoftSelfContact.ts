import type {
    ComputePass,
    Frame,
    StorageBufferSpec,
    UniformBufferSpec,
} from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { BindingKey, BindingSource, PreparedCompute } from '../../../scene/flows/FlowBinding';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { SpatialHashGrid, hashTableSize } from '../../gpu/compute/SpatialHashGrid';
import { wordBuffer } from '../../gpu/compute/schemas';
import { SoftBody } from '../bodies/SoftBody';
import {
    SOFT_SELF_APPLY,
    SOFT_SELF_EDGE,
    SOFT_SELF_ITEMS,
    SOFT_SELF_VERTEX,
    SoftSelfParamsSchema,
    softSelfResources as S,
} from '../shaders/positionStep';

/** Os pipelines do autocontato, na ordem da gravação. */
const PIPELINES: readonly PipelineDescriptor[] = [
    SOFT_SELF_ITEMS,
    SOFT_SELF_VERTEX,
    SOFT_SELF_EDGE,
    SOFT_SELF_APPLY,
];

/** O que o estágio dá para preparar (por evento) e para gravar. */
interface SelfContactStage {
    prepare(descriptor: PipelineDescriptor): unknown;
    release(id: string): void;
    bind(sources: Map<BindingKey, BindingSource>): void;
}

/** O pipeline pronto do estágio (`bound.pipelines`). */
type Pipelines = ReadonlyMap<string, { readonly role: string; readonly ready?: boolean }>;

/**
 * O autocontato dos corpos moles de um solver de posição (spec 046, R6; T075) — parte do espaço de trabalho do estágio
 * (XPBD ou FEM): os parâmetros, os centros dos triângulos e as somas das correções, e a grade de pontos do motor sobre
 * os centros. O estágio declara o slot `faces` (o pool dos triângulos dele) e, a cada iteração, depois das restrições,
 * grava `record`: os centros; a grade e, no mesmo passe, vértice contra triângulo, aresta contra aresta e a média das
 * correções (`soft_self_contact.wgsl`). Os pipelines são preparados só com triângulos na cena.
 */
export class SoftSelfContact implements WorkPart {
    /** A grade sobre os centros dos triângulos (o estágio lê o contador de estouro dela). */
    readonly grid: SpatialHashGrid;
    private faceCapacity = 0;
    private particleCapacity = 0;
    private faces = 0;
    private present = false;
    /** O rótulo do passe dos centros (montado uma vez). */
    private readonly itemsLabel: string;

    constructor(
        private readonly ctx: WorkContext,
        private readonly label: string,
    ) {
        this.itemsLabel = `${label}.selfItems`;
        this.grid = new SpatialHashGrid(ctx, {
            discriminator: `${label}:self_grid`,
            label: `${label}.selfGrid`,
            sort: true,
        });
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        if (this.faceCapacity === 0) return [];
        return [
            {
                id: this.id('params'),
                role: 'uniform',
                schema: SoftSelfParamsSchema,
                upload: 'never',
            },
            wordBuffer(this.id('items'), this.faceCapacity * 16),
            // Quatro inteiros por partícula: a soma das correções em ponto fixo e quantos pares.
            wordBuffer(this.id('delta'), this.particleCapacity * 16),
        ];
    }

    /**
     * Prepara o autocontato (por evento): `faces` triângulos no pool do slot `faces`, `particles` no pool dos corpos, a
     * menor e a maior aresta de repouso dos triângulos e as gravações por quadro (as iterações). Sem triângulos, solta
     * os pipelines.
     */
    prepare(
        stage: SelfContactStage,
        faces: number,
        particles: number,
        edges: readonly [number, number],
        rounds: number,
    ): void {
        this.faces = faces;
        if (faces === 0 || particles === 0) {
            if (this.present) for (const p of PIPELINES) stage.release(p.id);
            this.present = false;
            return;
        }
        if (faces > this.faceCapacity || particles > this.particleCapacity) {
            this.faceCapacity = Math.max(this.faceCapacity, 2 ** Math.ceil(Math.log2(faces)));
            this.particleCapacity = Math.max(
                this.particleCapacity,
                2 ** Math.ceil(Math.log2(particles)),
            );
            this.ctx.work.refresh();
        }
        // A espessura: um quarto da menor aresta de repouso e no máximo o dobro do raio de contato — no plano de um pano,
        // duas arestas que não partilham partícula ficam a ~0,7 dela, e na superfície de um sólido que se deforma, perto
        // das quinas, mais perto que isso (com a metade, elas se empurravam); a célula cobre os triângulos vizinhos de um
        // ponto.
        const thickness = softSelfThickness(edges);
        const cell = 1.5 * edges[1] + thickness;
        this.grid.prepare(this.buffer('items'), faces, cell, rounds);
        this.ctx.resources.writeNow(
            this.ctx.work,
            this.id('params'),
            SoftSelfParamsSchema.pack({
                faces,
                table_mask: hashTableSize(faces) - 1,
                cell,
                thickness,
            }),
        );
        stage.bind(
            new Map<BindingKey, BindingSource>([
                [
                    S.params,
                    this.ctx.resources.bufferOf(
                        this.ctx.work,
                        this.id('params'),
                    ) as UniformBufferSpec,
                ],
                [S.items, this.buffer('items')],
                [S.cellStart, this.grid.cellStart],
                [S.cellCount, this.grid.cellCount],
                [S.cellItems, this.grid.cellItems],
                [S.delta, this.buffer('delta')],
            ]),
        );
        if (!this.present) for (const p of PIPELINES) stage.prepare(p);
        this.present = true;
    }

    /**
     * Grava uma iteração do autocontato (com os parâmetros da iteração, `step`): os centros, a grade e os pares, a
     * média. Sem os pipelines prontos, nada.
     */
    record(frame: Frame, pipelines: Pipelines, step: number[], particles: number): void {
        if (!this.present || this.faces === 0) return;
        const items = ready(pipelines, SOFT_SELF_ITEMS.id);
        const vertex = ready(pipelines, SOFT_SELF_VERTEX.id);
        const edge = ready(pipelines, SOFT_SELF_EDGE.id);
        const apply = ready(pipelines, SOFT_SELF_APPLY.id);
        if (
            items === undefined
            || vertex === undefined
            || edge === undefined
            || apply === undefined
        )
            return;
        const faces = this.faces;
        frame.compute(this.itemsLabel, (pass) => run(pass, items, step, faces));
        this.grid.record(frame, undefined, (pass) => {
            run(pass, vertex, step, particles);
            run(pass, edge, step, faces);
            run(pass, apply, step, particles);
        });
    }

    /** Solta a grade e os buffers. */
    destroy(): void {
        this.grid.destroy();
        this.faceCapacity = 0;
        this.particleCapacity = 0;
        this.ctx.work.refresh();
    }

    private id(name: string): string {
        return `${this.label}:self_${name}`;
    }

    private buffer(name: string): StorageBufferSpec {
        return this.ctx.resources.bufferOf(this.ctx.work, this.id(name)) as StorageBufferSpec;
    }
}

/** O pipeline `id` pronto do estágio, ou `undefined`. */
export function ready(pipelines: Pipelines, id: string): PreparedCompute | undefined {
    const p = pipelines.get(id);
    return p?.role === 'compute' && p.ready === true
        ? (p as unknown as PreparedCompute)
        : undefined;
}

/** Um despacho de `count` invocações com os parâmetros da iteração. */
/** Grava o kernel `p` com os parâmetros do passo `step` para `count` invocações. */
export function run(pass: ComputePass, p: PreparedCompute, step: number[], count: number): void {
    pass.bind.setPipeline(p.spec);
    p.bindTo(pass.bind, { draw: step });
    pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
}

/** A espessura do autocontato pela menor aresta de repouso dos triângulos (`edges[0]`). */
export function softSelfThickness(edges: readonly [number, number]): number {
    return Math.min(0.25 * edges[0], 2 * SoftBody.CONTACT_RADIUS);
}
