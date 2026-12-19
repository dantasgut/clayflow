import type { ComputePass, Frame, StorageBufferSpec } from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { BindingSource } from '../../../scene/flows/FlowBinding';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type { WgslModule } from '../../../scene/shaders/WgslModule';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { RadixSort } from '../../gpu/compute/RadixSort';
import { wordBuffer } from '../../gpu/compute/schemas';
import { lbvhResources as B, rayMorton } from '../../gpu/shaders/lbvh';
import { RayBuildParamsSchema } from '../../raytrace/schemas';
import { collisionTreeBuild, collisionTreeResources } from '../shaders/collision';

export { COLLISION_PAIRS_TREE, COLLISION_TREE_BOXES } from '../shaders/collision';

/** Bits do código de Morton das formas (os 30 do código menos os descartados): seis passadas da ordenação. */
const KEY_BITS = 24;
/** Palavras da caixa do conjunto (`ray_bounds`: um registro). */
const BOUNDS_WORDS = 8;
/** Menor capacidade (formas) da árvore. */
const MIN_SHAPES = 64;

/** Os programas do construtor ligados aos temporários desta árvore. */
interface TreeKernels {
    readonly morton: string;
    readonly lbvh: string;
    readonly leaves: string;
    readonly clear: string;
    readonly leavesAabbs: string;
    readonly climb: string;
}

/**
 * A árvore de volumes das formas (spec 046, R4) — parte do espaço de trabalho do solver que gera pares: os temporários
 * e os nós, e os programas do construtor único do motor (`gpu/shaders/lbvh.ts`) ligados a eles. O estágio declara os
 * pipelines `COLLISION_TREE_BOXES` (as caixas das formas para o construtor) e `COLLISION_PAIRS_TREE` (a descida),
 * prepara por evento (`prepare`) e, a cada passo, zera a caixa do conjunto (`clear`), grava as caixas e, no mesmo
 * passe, a construção (`build`).
 *
 * A hierarquia (os códigos de Morton, a ordenação, os nós) é refeita quando o conjunto de formas muda e quando o estágio
 * pede (`restale`, de tempos em tempos: as formas que andam muito afrouxam as caixas); nos outros passos só as caixas
 * são reajustadas de baixo para cima — a árvore continua certa, e custa uma fração da construção.
 */
export class PairTree implements WorkPart {
    private readonly disc: string;
    private readonly params: PerStepUniforms;
    private capacity = 0;
    private radix: RadixSort | null = null;
    private kernels: TreeKernels | null = null;
    private records = 0;
    private written = -1;
    /** A hierarquia espera ser refeita (senão, só as caixas são reajustadas). */
    private stale = true;
    /** O offset dinâmico dos parâmetros da construção (uma região). */
    private offset: number[] = [0];
    /** Os buffers que a gravação toca, guardados na preparação (nada é procurado por quadro). */
    private bounds: StorageBufferSpec | null = null;
    private keys: StorageBufferSpec | null = null;
    private values: StorageBufferSpec | null = null;

    constructor(
        private readonly ctx: WorkContext,
        label: string,
    ) {
        this.disc = `${label}:tree`;
        this.params = new PerStepUniforms(ctx, {
            id: `${this.disc}:build`,
            schema: RayBuildParamsSchema,
        });
        this.params.reserve(1);
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        const n = this.capacity;
        if (n === 0) return [];
        const id = (name: string): string => `${this.disc}:${name}`;
        return [
            // Duas palavras `vec4f` por caixa; duas `vec4u` por nó, 2n − 1 nós.
            wordBuffer(id('aabbs'), n * 32),
            wordBuffer(id('bounds'), BOUNDS_WORDS * 4),
            wordBuffer(id('keys'), n * 4),
            wordBuffer(id('values'), n * 4),
            wordBuffer(id('parents'), n * 2 * 4),
            wordBuffer(id('counters'), n * 2 * 4),
            wordBuffer(id('boxes'), n * 2 * 6 * 4),
            wordBuffer(id('nodes'), n * 2 * 32),
        ];
    }

    /**
     * Prepara a árvore para `shapes` formas e até `records` construções por quadro (por evento, fora da gravação).
     * Devolve `true` se os buffers foram recriados (o estágio religa `sources`).
     */
    prepare(shapes: number, records: number): boolean {
        let changed = false;
        if (shapes > this.capacity || this.radix === null) {
            let capacity = Math.max(MIN_SHAPES, this.capacity);
            while (capacity < shapes) capacity *= 2;
            this.capacity = capacity;
            this.ctx.work.refresh();
            this.releaseKernels();
            this.radix?.destroy();
            this.radix = new RadixSort(this.ctx, {
                discriminator: `${this.disc}:sort`,
                capacity,
                withValues: true,
            });
            this.records = 0;
            changed = true;
        }
        if (changed || records > this.records) {
            this.records = Math.max(records, this.records);
            this.radix.prepare(this.buffer('keys'), this.buffer('values'), this.records);
            this.stale = true;
        }
        this.kernels ??= this.makeKernels();
        this.bounds = this.buffer('bounds');
        this.keys = this.buffer('keys');
        this.values = this.buffer('values');
        if (shapes !== this.written) {
            this.written = shapes;
            this.stale = true;
            this.params.write(0, {
                count: shapes,
                slot: 0,
                nodeFirst: 0,
                nodeBase: 0,
                // As folhas apontam a forma ordenada (como as esferas e as instâncias da estrutura de raios).
                kind: 1,
                keyShift: 30 - KEY_BITS,
                leaves: shapes,
                leafSize: 1,
            });
            this.params.flush(1);
            this.offset = [this.params.offset(0)];
        }
        return changed;
    }

    /** As fontes dos programas do estágio: os parâmetros, as caixas, a caixa do conjunto e os nós. */
    sources(): Map<WgslResource, BindingSource> {
        return new Map<WgslResource, BindingSource>([
            [B.build, this.params.source()],
            [B.aabbs, this.buffer('aabbs')],
            [B.bounds, this.buffer('bounds')],
            [collisionTreeResources.nodes, this.buffer('nodes')],
        ]);
    }

    /** Os pais dos nós (a subida de quem junta outro dado por nó: os momentos das partículas, spec 047). */
    get parents(): StorageBufferSpec {
        return this.buffer('parents');
    }

    /** O offset dinâmico dos parâmetros, para o programa das caixas. */
    get draw(): number[] {
        return this.offset;
    }

    /** Pede a hierarquia refeita na próxima construção (o conjunto mudou; ou de tempos em tempos, pelo estágio). */
    restale(): void {
        this.stale = true;
    }

    /** Zera a caixa do conjunto, antes do passe da construção. */
    clear(frame: Frame): void {
        if (this.bounds !== null) frame.clear(this.bounds);
    }

    /**
     * Grava, no passe aberto `pass` (o das caixas das `shapes` formas, gravadas antes pelo estágio), a construção: a
     * hierarquia, se espera ser refeita (os códigos de Morton, a ordenação, os nós), e as caixas de baixo para cima.
     */
    build(frame: Frame, pass: ComputePass, shapes: number): void {
        const k = this.kernels;
        const keys = this.keys;
        const values = this.values;
        if (k === null || this.radix === null || keys === null || values === null) return;
        if (shapes === 0) return;
        if (this.stale) {
            this.stale = false;
            this.run(pass, k.morton, shapes);
            this.radix.record(frame, {
                keys,
                values,
                count: shapes,
                bits: KEY_BITS,
                pass,
            });
            this.run(pass, k.lbvh, shapes - 1);
            this.run(pass, k.leaves, shapes);
        }
        this.run(pass, k.clear, shapes - 1);
        this.run(pass, k.leavesAabbs, shapes);
        this.run(pass, k.climb, shapes);
    }

    /** Libera a ordenação, os programas e os buffers (a C2 os libera); o próximo `prepare` os declara de novo. */
    destroy(): void {
        this.releaseKernels();
        this.radix?.destroy();
        this.radix = null;
        this.capacity = 0;
        this.written = -1;
        this.stale = true;
        this.bounds = null;
        this.keys = null;
        this.values = null;
        this.ctx.work.refresh();
    }

    private run(pass: ComputePass, kernel: string, count: number): void {
        if (count <= 0) return;
        this.ctx.work.pipelines.use(pass.bind, kernel, { draw: this.offset });
        pass.dispatch.invocations(count, WORKGROUP_SIZE.value);
    }

    private makeKernels(): TreeKernels {
        const build = this.params.source();
        const kernel = (
            name: string,
            shader: WgslModule,
            entryPoint: string,
            bindings: [WgslResource, BindingSource][],
        ): string =>
            this.ctx.work.pipelines.kernel({
                discriminator: `${this.disc}:${name}`,
                shader,
                entryPoint,
                bindings: new Map<WgslResource, BindingSource>([[B.build, build], ...bindings]),
            });
        const nodes: [WgslResource, BindingSource] = [
            collisionTreeResources.nodesOut,
            this.buffer('nodes'),
        ];
        const { lbvh, refit } = collisionTreeBuild;
        return {
            morton: kernel('morton', rayMorton, 'ray_morton_main', [
                [B.aabbsRead, this.buffer('aabbs')],
                [B.boundsRead, this.buffer('bounds')],
                [B.keys, this.buffer('keys')],
                [B.values, this.buffer('values')],
            ]),
            lbvh: kernel('lbvh', lbvh, 'ray_lbvh_main', [
                [B.keysRead, this.buffer('keys')],
                [B.parents, this.buffer('parents')],
                nodes,
            ]),
            leaves: kernel('leaves', lbvh, 'ray_lbvh_leaves_main', [
                [B.valuesRead, this.buffer('values')],
                [B.parents, this.buffer('parents')],
                nodes,
            ]),
            clear: kernel('counters_clear', refit, 'ray_counters_clear_main', [
                [B.counters, this.buffer('counters')],
            ]),
            leavesAabbs: kernel('leaves_aabbs', refit, 'ray_leaves_aabbs_main', [
                [B.aabbsRead, this.buffer('aabbs')],
                nodes,
            ]),
            climb: kernel('climb', refit, 'ray_climb_main', [
                [B.parentsRead, this.buffer('parents')],
                [B.counters, this.buffer('counters')],
                [B.boxes, this.buffer('boxes')],
                nodes,
            ]),
        };
    }

    private releaseKernels(): void {
        if (this.kernels === null) return;
        for (const id of Object.values(this.kernels)) this.ctx.work.pipelines.release(id);
        this.kernels = null;
    }

    private buffer(id: string): StorageBufferSpec {
        const spec = this.ctx.resources.bufferOf(this.ctx.work, `${this.disc}:${id}`);
        if (spec === undefined || spec.subkind === 'staging')
            throw new Error(`PairTree(${this.disc}): prepare() antes do uso.`);
        return spec as StorageBufferSpec;
    }
}
