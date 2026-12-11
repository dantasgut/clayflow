import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { hashTableSize } from '../../gpu/compute/SpatialHashGrid';

// O índice das formas da cena de colisão (spec 046, R3 e R4): o formato é o de `collision_layout.wgsl` — um buffer de
// palavras com o cabeçalho, a tabela de formas e, na grade, as células e os itens.

/** Palavras do cabeçalho do índice (`COLLISION_INDEX_HEADER`). */
export const COLLISION_INDEX_HEADER = 16;

/** Palavras de uma forma na tabela (`COLLISION_SHAPE_WORDS`). */
export const COLLISION_SHAPE_WORDS = 16;

/** Como quem colide percorre as formas (`COLLISION_MODE_*`). */
export const COLLISION_MODE = Object.freeze({
    /** Todas, na ordem da numeração comum (poucas formas na cena). */
    direct: 0,
    /** A grade por níveis: as formas de caixa finita pela célula, no nível do tamanho delas. */
    grid: 1,
});

/** O tipo de uma forma na tabela (`COLLISION_SHAPE_*`). */
export const COLLISION_SHAPE = Object.freeze({ plane: 0, box: 1, sphere: 2, surface: 3 });

/**
 * Formas na cena até as quais quem colide as percorre todas: a procura pela grade (as células de cada nível ocupado)
 * custa mais que o teste de poucas formas.
 */
export const COLLISION_DIRECT_MAX = 16;

/**
 * Uma forma na tabela (spec 046, R3): a caixa envolvente com o movimento do passo, local ao bloco; o tipo; o slot no
 * pool do tipo; o corpo dono; o nível na grade; a camada e a máscara do filtro; a superfície física. Gravada na GPU
 * (`collision_table.wgsl`); o esquema serve a quem lê a tabela de volta.
 */
export const CollisionShapeSchema = new StructSchema('CollisionShape', {
    min: FieldType.vec3f,
    type: FieldType.u32,
    max: FieldType.vec3f,
    slot: FieldType.u32,
    block: FieldType.vec3i,
    /** O corpo dono (`NONE`: parada). */
    owner: FieldType.u32,
    /** O nível na grade (`NONE`: sem caixa finita, visitada sempre). */
    level: FieldType.u32,
    layer: FieldType.u32,
    mask: FieldType.u32,
    /** A entrada na tabela das `SurfacePhysics` (0 a padrão). */
    surface: FieldType.u32,
});

/** Os parâmetros da montagem do índice (uniform `collision_build`). */
export const CollisionBuildSchema = new StructSchema(
    'CollisionBuild',
    {
        mode: FieldType.u32,
        /** Células da tabela − 1 (potência de dois); 0 fora da grade. */
        table_mask: FieldType.u32,
        /** Palavra em que começam as células e a em que começam os itens. */
        cells_base: FieldType.u32,
        items_base: FieldType.u32,
        /** ≠ 0: a caixa da forma de um corpo que se move cobre o caminho dele no quadro. */
        sweep: FieldType.u32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
        _pad2: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/** O formato do índice para uma contagem de formas. */
export interface CollisionIndexLayout {
    readonly shapes: number;
    readonly mode: number;
    /** Células da tabela da grade (0 fora dela). */
    readonly table: number;
    readonly cellsBase: number;
    readonly itemsBase: number;
    /** Palavras do buffer. */
    readonly words: number;
}

/** Como o índice é percorrido: escolhido pela cena (`auto`) ou fixado (diagnóstico: os smokes comparam os dois). */
export type CollisionIndexMode = 'auto' | 'direct' | 'grid';

/** O formato do índice de `shapes` formas: a grade acima de `COLLISION_DIRECT_MAX`, ou o modo fixado. */
export function collisionIndexLayout(
    shapes: number,
    mode: CollisionIndexMode = 'auto',
): CollisionIndexLayout {
    const grid = mode === 'grid' || (mode === 'auto' && shapes > COLLISION_DIRECT_MAX);
    const table = grid ? hashTableSize(shapes) : 0;
    const cellsBase = COLLISION_INDEX_HEADER + COLLISION_SHAPE_WORDS * shapes;
    const itemsBase = cellsBase + 2 * table;
    return {
        shapes,
        mode: grid ? COLLISION_MODE.grid : COLLISION_MODE.direct,
        table,
        cellsBase,
        itemsBase,
        words: itemsBase + (grid ? Math.max(shapes, 1) : 0),
    };
}

/**
 * A estrutura de que saem os pares candidatos entre formas (spec 046, R4): o índice das formas (a grade por níveis),
 * a varredura e poda num eixo, ou a árvore de volumes.
 */
export type CollisionPairStructure = 'grid' | 'sweep' | 'tree';

/** Como a estrutura dos pares é escolhida: pela cena medida (`auto`) ou fixada (diagnóstico). */
export type CollisionPairMode = 'auto' | CollisionPairStructure;
