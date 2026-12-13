import type { StorageBufferSpec } from '../../../scene/contracts/gpu';
import type { BindingSource } from '../../../scene/flows/FlowBinding';
import type { WorkContext } from '../../../scene/flows/FlowWork';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { SpatialHashGrid } from '../../gpu/compute/SpatialHashGrid';
import {
    COLLISION_BUILD_PARAMS,
    collisionBuildResources,
    collisionGrid,
} from '../shaders/collision';
import { COLLISION_MODE, CollisionBuildSchema, type CollisionIndexLayout } from './schemas';

export { COLLISION_INDEX_BEGIN, COLLISION_INDEX_PACK, COLLISION_TABLE } from '../shaders/collision';

/** Opções de `ShapeIndex`. */
export interface ShapeIndexOptions {
    /** Prefixo dos recursos e dos rótulos dos passes da grade. */
    readonly label: string;
    /** A caixa da forma de um corpo que se move cobre o caminho dele no quadro (quem lê roda em substeps). */
    readonly sweep: boolean;
    /**
     * Os itens de cada célula em ordem de índice (padrão): quem percorre as formas perto de um ponto tem resultado
     * determinístico. Quem só gera pares (a ordem deles não importa) dispensa.
     */
    readonly sort?: boolean;
}

/**
 * A montagem do índice das formas (spec 046, R3 e R4) — parte do espaço de trabalho do estágio que o monta: os
 * parâmetros (`collision_build`) e a grade por níveis das formas (`SpatialHashGrid` com a função de célula das
 * formas). O estágio declara os pipelines `COLLISION_INDEX_BEGIN`, `COLLISION_TABLE` e `COLLISION_INDEX_PACK`,
 * prepara por evento (`prepare`) e grava o cabeçalho, a tabela, a grade (`grid.record`) e a passagem dela ao índice.
 */
export class ShapeIndex {
    /** A grade das formas (gravada só no modo de grade). */
    readonly grid: SpatialHashGrid;
    private readonly params: PerStepUniforms;
    private readonly sweep: boolean;
    private layout: CollisionIndexLayout | null = null;
    private withGrid = true;

    constructor(ctx: WorkContext, options: ShapeIndexOptions) {
        this.sweep = options.sweep;
        this.params = new PerStepUniforms(ctx, {
            id: COLLISION_BUILD_PARAMS,
            schema: CollisionBuildSchema,
        });
        this.params.reserve(1);
        this.grid = new SpatialHashGrid(ctx, {
            discriminator: `${options.label}:shapes`,
            label: `${options.label}.grid`,
            sort: options.sort ?? true,
            cells: collisionGrid,
        });
    }

    /**
     * Prepara a montagem para o formato `layout` no buffer `index` (por evento, fora da gravação): os parâmetros e, na
     * grade, a tabela de células, para até `records` montagens por quadro. Devolve `true` se os buffers da grade
     * mudaram (o estágio religa `gridSources`). `grid: false`: só a tabela de formas — quem não lê a grade (os pares
     * por outra estrutura) não a monta.
     */
    prepare(
        layout: CollisionIndexLayout,
        index: StorageBufferSpec,
        records = 1,
        grid = true,
    ): boolean {
        this.layout = layout;
        this.withGrid = grid;
        this.params.write(0, {
            mode: layout.mode,
            table_mask: Math.max(layout.table - 1, 0),
            cells_base: layout.cellsBase,
            items_base: layout.itemsBase,
            sweep: this.sweep ? 1 : 0,
        });
        this.params.flush(1);
        if (layout.mode !== COLLISION_MODE.grid || !grid) return false;
        return this.grid.prepare(index, layout.shapes, 1, records);
    }

    /** O índice preparado é o da grade (a grade e a passagem dela são gravadas). */
    get gridded(): boolean {
        return this.withGrid && this.layout?.mode === COLLISION_MODE.grid;
    }

    /** Células da tabela da grade (as invocações da passagem ao índice). */
    get table(): number {
        return this.layout?.table ?? 0;
    }

    /** As fontes da grade pronta para o programa que a passa ao índice. */
    gridSources(): Map<WgslResource, BindingSource> {
        return new Map<WgslResource, BindingSource>([
            [collisionBuildResources.cellStart, this.grid.cellStart],
            [collisionBuildResources.cellCount, this.grid.cellCount],
            [collisionBuildResources.cellItems, this.grid.cellItems],
        ]);
    }

    /** Libera os programas da grade (os buffers são do trabalho do estágio e saem da cena com ele). */
    destroy(): void {
        this.grid.destroy();
    }

    /** O offset dinâmico da região dos parâmetros. */
    offset(): number {
        return this.params.offset(0);
    }
}
