import type { StorageBufferSpec } from '../../../scene/contracts/gpu';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { WorkContext, WorkPart } from '../../../scene/flows/FlowWork';
import type { BoundPool } from '../../../scene/flows/slots';
import type { World } from '../../../scene/world/World';
import { ParticleBody } from '../bodies/ParticleBody';
import { BodyRecordSchema } from '../bodies/schemas/BodyRecordSchema';
import { MechanicalMaterial } from './MechanicalMaterial';

/** Opções de `MaterialTable`. */
export interface MaterialTableOptions {
    /** Prefixo único do descritor no Resource de trabalho. */
    readonly discriminator: string;
    /** O esquema de uma linha. */
    readonly schema: StructSchema;
}

/** Linhas da menor tabela. */
const MIN_ROWS = 4;

/**
 * A tabela das grandezas do material de cada corpo no domínio de um solver (spec 045, R2) — parte do espaço de trabalho
 * do estágio: uma linha por registro de corpo (`BodyRecord`), calculada na CPU pelo estágio (`rebuild`, com a função
 * que dá a linha de um material) quando um evento marca (um corpo ou um material que entra, sai ou muda; o domínio que
 * muda), nunca por quadro. Os programas a indexam pelo registro do corpo de cada partícula (`block.w`): uma ligação e
 * uma leitura, sem passar pelo pool dos registros nem pelo dos materiais. O corpo sem material leva a linha do material
 * padrão da cena (`MechanicalMaterial.of`).
 */
export class MaterialTable implements WorkPart {
    private readonly id: string;
    private rows = MIN_ROWS;
    private distinct = false;

    constructor(
        private readonly ctx: WorkContext,
        private readonly options: MaterialTableOptions,
    ) {
        this.id = `${options.discriminator}:rows`;
        ctx.work.use(this);
    }

    descriptors(): readonly GPUDescriptor[] {
        return [{ id: this.id, role: 'storage-ro', schema: this.options.schema, count: this.rows }];
    }

    /**
     * Os corpos da última reconstrução têm mais de um material? Com um só, o programa não precisa ler o material do
     * vizinho (todas as linhas têm os mesmos valores): o estágio leva isto aos parâmetros dele.
     */
    get mixed(): boolean {
        return this.distinct;
    }

    /** O buffer da tabela (o que a C2 alocou). */
    get buffer(): StorageBufferSpec {
        const buffer = this.ctx.resources.bufferOf(this.ctx.work, this.id);
        if (buffer === undefined)
            throw new Error(`MaterialTable(${this.id}): o trabalho ainda não está na cena.`);
        return buffer as StorageBufferSpec;
    }

    /**
     * Os materiais dos corpos de partículas dos pools `bodies` (o padrão da cena para quem não declara um), sem
     * repetir — o que o estágio precisa saber antes de montar as linhas (o passo que serve a todos, spec 045).
     */
    materialsOf(world: World, bodies: BoundPool | readonly BoundPool[]): MechanicalMaterial[] {
        const fallback = MechanicalMaterial.of(world);
        const out = new Set<MechanicalMaterial>();
        for (const pool of Array.isArray(bodies)
            ? (bodies as readonly BoundPool[])
            : [bodies as BoundPool]) {
            let next = 0;
            while (next < pool.count) {
                const id = pool.entityAt(next);
                const range = id === undefined ? undefined : pool.rangeOf(id);
                if (id === undefined || range === undefined) {
                    next++;
                    continue;
                }
                next = range.first + range.count;
                for (const r of world.resourcesOf(id))
                    if (r instanceof ParticleBody) out.add(r.material ?? fallback);
            }
        }
        return [...out];
    }

    /**
     * Refaz as linhas: para cada corpo de partículas dos pools `bodies` (o do solver; ou vários, no estágio que
     * junta partículas de solvers diferentes — os registros dos corpos são um pool só), `rowOf` dá a linha do material
     * dele (com o slot do material, 0 no padrão, e o material padrão da cena), gravada no slot do registro do corpo. Devolve `true` quando a tabela cresceu e o buffer
     * foi trocado (quem a liga religa).
     */
    rebuild(
        world: World,
        bodies: BoundPool | readonly BoundPool[],
        rowOf: (
            material: MechanicalMaterial,
            slot: number,
            reference: MechanicalMaterial,
        ) => Record<string, unknown>,
    ): boolean {
        const records = BodyRecordSchema.name;
        const materials = MechanicalMaterial.schema.name;
        const resources = this.ctx.resources;
        const schema = this.options.schema;
        const needed = Math.max(MIN_ROWS, resources.poolCount(records));
        let grown = false;
        if (needed > this.rows) {
            this.rows = needed;
            this.ctx.work.refresh();
            grown = true;
        }
        const fallback = MechanicalMaterial.of(world);
        const bytes = new Uint8Array(this.rows * schema.stride);
        const seen = new Set<number>();
        // Os corpos de cada pool, de faixa em faixa (cada corpo ocupa uma faixa contígua de partículas).
        for (const pool of Array.isArray(bodies)
            ? (bodies as readonly BoundPool[])
            : [bodies as BoundPool]) {
            let next = 0;
            while (next < pool.count) {
                const id = pool.entityAt(next);
                const range = id === undefined ? undefined : pool.rangeOf(id);
                if (id === undefined || range === undefined) {
                    next++;
                    continue;
                }
                next = range.first + range.count;
                const slot = resources.poolSlotOf(records, id);
                if (slot === undefined || slot >= this.rows) continue;
                for (const r of world.resourcesOf(id)) {
                    if (!(r instanceof ParticleBody)) continue;
                    const material = r.material ?? fallback;
                    const owner = world.entityIdOfResource(material);
                    const materialSlot =
                        owner === undefined ? 0 : (resources.poolSlotOf(materials, owner) ?? 0);
                    seen.add(materialSlot);
                    const row = rowOf(material, materialSlot, fallback);
                    // O corpo estático (spec 045, T049) na linha dele: os programas o deixam parado desde o primeiro
                    // quadro, sem ligação a mais.
                    if (schema.fields.has('fixed')) row.fixed = r.isStatic ? 1 : 0;
                    bytes.set(schema.pack(row), slot * schema.stride);
                }
            }
        }
        this.distinct = seen.size > 1;
        this.ctx.work.data[this.id] = bytes;
        return grown;
    }
}
