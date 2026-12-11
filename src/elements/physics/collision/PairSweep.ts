import type { ComputePass, Frame, StorageBufferSpec } from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { BindingSource } from '../../../scene/flows/FlowBinding';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { RadixSort } from '../../gpu/compute/RadixSort';
import { wordBuffer } from '../../gpu/compute/schemas';
import { collisionPairResources } from '../shaders/collision';

export { COLLISION_PAIRS_SWEEP, COLLISION_SWEEP_KEYS } from '../shaders/collision';

/** Bits da chave da varredura (`collision_sweep_key`): seis passadas da ordenação, num passe só. */
const KEY_BITS = 24;

/** Menor capacidade (formas) das listas da varredura. */
const MIN_SHAPES = 64;

/**
 * A varredura e poda das formas num eixo (spec 046, R4) — parte do espaço de trabalho do solver que gera pares: a
 * chave de cada forma no eixo (o canto mínimo da caixa) e a forma, ordenadas pela chave (`RadixSort`). O estágio
 * declara os pipelines `COLLISION_SWEEP_KEYS` e `COLLISION_PAIRS_SWEEP` (e a margem do subpasso,
 * `COLLISION_PAIRS_MARGIN`, comum às estruturas), prepara por evento
 * (`prepare`) e, a cada passo, grava as chaves e, no mesmo passe, a ordenação (`sort`).
 */
export class PairSweep implements WorkPart {
    private readonly disc: string;
    private capacity = 0;
    private radix: RadixSort | null = null;
    private records = 0;

    constructor(
        private readonly ctx: WorkContext,
        label: string,
    ) {
        this.disc = `${label}:sweep`;
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        if (this.capacity === 0) return [];
        return [
            wordBuffer(`${this.disc}:keys`, this.capacity * 4),
            wordBuffer(`${this.disc}:values`, this.capacity * 4),
        ];
    }

    /**
     * Prepara as listas e a ordenação para `shapes` formas e até `records` ordenações por quadro (por evento, fora da
     * gravação). Devolve `true` se as listas foram recriadas (o estágio religa `sources`).
     */
    prepare(shapes: number, records: number): boolean {
        let changed = false;
        if (shapes > this.capacity || this.radix === null) {
            let capacity = Math.max(MIN_SHAPES, this.capacity);
            while (capacity < shapes) capacity *= 2;
            this.capacity = capacity;
            this.ctx.work.refresh();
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
            this.radix.prepare(this.keys, this.values, this.records);
        }
        return changed;
    }

    /** As listas para os programas das chaves e dos pares. */
    sources(): Map<WgslResource, BindingSource> {
        return new Map<WgslResource, BindingSource>([
            [collisionPairResources.sweepKeys, this.keys],
            [collisionPairResources.sweepValues, this.values],
        ]);
    }

    /**
     * Grava, no passe aberto `pass` (o das chaves, gravadas antes pelo estágio), a ordenação das `shapes` chaves com as
     * formas.
     */
    sort(frame: Frame, shapes: number, pass: ComputePass): void {
        this.radix?.record(frame, {
            keys: this.keys,
            values: this.values,
            count: shapes,
            bits: KEY_BITS,
            pass,
        });
    }

    /** Libera a ordenação e as listas (a C2 libera os buffers); o próximo `prepare` as declara de novo. */
    destroy(): void {
        this.radix?.destroy();
        this.radix = null;
        this.capacity = 0;
        this.ctx.work.refresh();
    }

    private get keys(): StorageBufferSpec {
        return this.buffer('keys');
    }

    private get values(): StorageBufferSpec {
        return this.buffer('values');
    }

    private buffer(id: string): StorageBufferSpec {
        const spec = this.ctx.resources.bufferOf(this.ctx.work, `${this.disc}:${id}`);
        if (spec === undefined || spec.subkind === 'staging')
            throw new Error(`PairSweep(${this.disc}): prepare() antes do uso.`);
        return spec as StorageBufferSpec;
    }
}
