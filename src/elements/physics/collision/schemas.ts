import { FieldType } from '../../../scene/descriptors/FieldType';
import { sharedConstant } from '../../../scene/shaders/SharedConstant';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { hashTableSize } from '../../gpu/compute/schemas';

// O índice das formas da cena de colisão (spec 046, R3 e R4): o formato é o de `collision_layout.wgsl` — um buffer de
// palavras com o cabeçalho, a tabela de formas e, na grade, as células e os itens.

/** Palavras do cabeçalho do índice (`COLLISION_INDEX_HEADER`). */
export const COLLISION_INDEX_HEADER = 16;

/** Palavras de uma forma na tabela (`COLLISION_SHAPE_WORDS`). */
export const COLLISION_SHAPE_WORDS = 32;

/**
 * As palavras por forma no mapa dos pools de tipo (`CollisionScene`): o dono, a superfície física, a camada, a máscara
 * e a entidade (C17).
 */
export const COLLISION_META_WORDS = sharedConstant('COLLISION_META_WORDS', 5, 'u32');

/** Como quem colide percorre as formas (`COLLISION_MODE_*`). */
export const COLLISION_MODE = Object.freeze({
    /** Todas, na ordem da numeração comum (poucas formas na cena). */
    direct: 0,
    /** A grade por níveis: as formas de caixa finita pela célula, no nível do tamanho delas. */
    grid: 1,
});

/** O tipo de uma forma na tabela (`COLLISION_SHAPE_*`). */
export const COLLISION_SHAPE = Object.freeze({
    plane: 0,
    box: 1,
    sphere: 2,
    surface: 3,
    capsule: 4,
    cylinder: 5,
    cone: 6,
    convex: 7,
});

/**
 * Formas na cena até as quais quem colide as percorre todas: a procura pela grade (as células de cada nível ocupado)
 * custa mais que o teste de poucas formas. Medido (spec 046, T035; M4, PBF com 8 000 partículas num tanque): percorrer
 * todas custa 1,6 ms com 16 formas, 3,8 ms com 64 e 12,8 ms com 256; pela grade, 4,3 ms, 4,6 ms e 5,7 ms — as curvas se
 * cruzam perto de 80 formas.
 */
export const COLLISION_DIRECT_MAX = 64;

/**
 * Formas abaixo das quais a cena que já usava as estruturas volta a percorrer todas (a histerese da escolha: a cena
 * que oscila em torno de `COLLISION_DIRECT_MAX` não troca de modo a cada collider que entra ou sai).
 */
export const COLLISION_DIRECT_BACK = 48;

/**
 * Uma forma na tabela (spec 046, R3): a caixa envolvente com o movimento do passo, local ao bloco; o tipo; o slot no
 * pool do tipo; o corpo dono; o nível na grade; a camada e a máscara do filtro; a superfície física; e a geometria — o
 * centro e a rotação no corpo dono e as medidas —, que quem colide lê daqui (os pools dos colliders só são ligados por
 * quem grava a tabela). Gravada na GPU (`collision_table.wgsl`); o esquema serve a quem lê a tabela de volta.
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
    /** O centro da forma: no corpo dono, ou no bloco (a forma parada). */
    center: FieldType.vec3f,
    /** A entidade (raiz) do colisor de que a forma vem (`NONE`: nenhuma; C17): quem a consulta acertou. */
    entity: FieldType.u32,
    /** A rotação da forma no corpo dono (quatérnio). */
    rotation: FieldType.vec4f,
    /** As medidas da forma (`collision_shapes.wgsl`); no plano, a normal e o deslocamento. */
    dims: FieldType.vec4f,
    /** Dados do tipo. */
    extra: FieldType.vec4u,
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
 * A estrutura de que saem os pares candidatos entre formas (spec 046, R4): o índice das formas (todas contra todas com
 * poucas; a grade por níveis com muitas), a varredura e poda num eixo, ou a árvore de volumes.
 *
 * A escolha (`auto`) é a medida (T035; M4, tempo por quadro do solver rígido): com poucas formas, o índice sem
 * estrutura; acima de `COLLISION_DIRECT_MAX`, a árvore — ela ganhou ou empatou em todas as cenas medidas (pilha de
 * 10 000 corpos: 3,0 ms contra 4,0 da grade e 8,0 da varredura; 40 000: 8,1 contra 19,9 e 52,7; tamanhos mistos, 8 000:
 * 2,0 contra 41 e 9,9; fila de 8 000: 1,6 contra 1,6 e 5,6). A grade e a varredura ficam conferidas contra ela (os
 * mesmos pares, smoke `broadphase`) e podem ser fixadas.
 */
export type CollisionPairStructure = 'grid' | 'sweep' | 'tree';

/** Como a estrutura dos pares é escolhida: pela cena medida (`auto`) ou fixada (diagnóstico). */
export type CollisionPairMode = 'auto' | CollisionPairStructure;

/**
 * Uma forma sem pool de tipo (spec 046, R2): o casco convexo e as formas filhas de uma composição. O `CollisionScene`
 * as lista por evento (descritor `extra`) e o programa da tabela de formas as põe na tabela depois das dos pools.
 */
export const CollisionExtraShapeSchema = new StructSchema('CollisionExtraShape', {
    /** As medidas (`collision_shapes.wgsl`); no casco, a meia medida da caixa dele e o arredondamento. */
    dims: FieldType.vec4f,
    /** O centro: no corpo dono, ou no bloco `block` (a forma parada). */
    center: FieldType.vec4f,
    /** A rotação no corpo dono (quatérnio). */
    rotation: FieldType.vec4f,
    block: FieldType.vec4i,
    /** O tipo (`COLLISION_SHAPE_*`). */
    kind: FieldType.u32,
    /** O corpo dono (`NONE`: parada). */
    owner: FieldType.u32,
    /** O casco na arena de cascos (0: a forma não é um casco). */
    hull: FieldType.u32,
    /** A entrada na tabela das `SurfacePhysics` (0 a padrão). */
    surface: FieldType.u32,
    /** A camada e a máscara do colisor de que a forma vem (spec 046, R16). */
    layer: FieldType.u32,
    mask: FieldType.u32,
    /** A entidade (raiz) do colisor de que a forma vem (C17). */
    entity: FieldType.u32,
    _pad1: FieldType.u32,
});

/**
 * O registro de contato da fase estreita (spec 046, R7): só geometria. O ponto (na superfície de B, no referencial do
 * bloco do corpo A), a profundidade (positiva com penetração), a normal (de B para A), a feição (estável enquanto o
 * contato existe), as duas formas (índices da tabela de formas; `NONE` em A no contato de um ponto), os dois corpos
 * (`NONE`: parado), quantos contatos o par tem, a chave do par e o começo do bloco do par na lista. O que é do solve (os impulsos, as diagonais, a
 * restituição, o peso) fica numa linha do solver, no mesmo índice.
 */
export const CollisionContactSchema = new StructSchema('CollisionContact', {
    point: FieldType.vec3f,
    depth: FieldType.f32,
    normal: FieldType.vec3f,
    feature: FieldType.u32,
    a: FieldType.u32,
    b: FieldType.u32,
    body_a: FieldType.u32,
    body_b: FieldType.u32,
    count: FieldType.u32,
    key: FieldType.u32,
    /** O primeiro contato do bloco do par (os contatos de um par ficam seguidos na lista). */
    first: FieldType.u32,
    _pad1: FieldType.u32,
});
