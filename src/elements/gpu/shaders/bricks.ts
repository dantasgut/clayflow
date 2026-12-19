import { NONE } from '../../../scene/shaders/engineConstants';
import { instantiateModule } from '../../../scene/shaders/instantiate';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import brickCommonSource from '../wgsl/bricks/brick_common.wgsl?raw';
import brickInsertSource from '../wgsl/bricks/brick_insert.wgsl?raw';
import brickLayoutSource from '../wgsl/bricks/brick_layout.wgsl?raw';
import brickLookupSource from '../wgsl/bricks/brick_lookup.wgsl?raw';
import { hashAddress } from './math';
import { pageAlloc } from './pageAlloc';

/** Voxels por lado de um bloco (o interior). */
export const BRICK_SIDE = 8;
/** Voxels do interior de um bloco. */
export const BRICK_VOXELS = BRICK_SIDE ** 3;
/** Palavras do cabeçalho do buffer de uma tabela de blocos (os limites e duas do dono). */
export const BRICK_HEADER_WORDS = 8;
/** Palavras de um bloco (coordenadas e a palavra do dono). */
export const BRICK_RECORD_WORDS = 4;
/** Invocações por grupo de quem insere blocos (as do alocador de páginas comum, `page_alloc.wgsl`). */
export const BRICK_INSERT_GROUP = 256;

/** Capacidades de uma tabela de blocos: blocos e baldes (potências de dois). */
export interface BrickCapacity {
    readonly bricks: number;
    readonly table: number;
}

/**
 * Deslocamentos (em palavras) da tabela, dos blocos e do fim deles no buffer de uma tabela de blocos: depois da
 * tabela dos blocos, a dos superblocos (¼ dela, uma palavra por balde).
 */
export function brickDataLayout(c: BrickCapacity): { table: number; bricks: number; end: number } {
    const table = BRICK_HEADER_WORDS;
    const bricks = table + 2 * c.table + c.table / 4;
    return { table, bricks, end: bricks + BRICK_RECORD_WORDS * c.bricks };
}

/** O formato da grade esparsa em blocos: constantes, a chave, o passo da sondagem, os índices do interior. */
export const brickCommon = wgslModule({ name: 'brick_common', source: brickCommonSource });

const layoutCode = wgslModule({
    name: 'brick_layout',
    source: brickLayoutSource,
    requires: [brickCommon, hashAddress],
});
const lookupCode = wgslModule({
    name: 'brick_lookup',
    source: brickLookupSource,
    requires: [NONE.module, brickCommon],
});
const insertCode = wgslModule({
    name: 'brick_insert',
    source: brickInsertSource,
    requires: [NONE.module, pageAlloc, brickCommon],
});

/** O que um dono dá à tabela de blocos dele: os módulos que definem a interface, com o sufixo dele. */
export interface BrickTableOwner {
    /** O sufixo dos símbolos do dono (ex.: `_field`). */
    readonly suffix: string;
    /** Define `brick_layout<sufixo>() -> BrickLayout` (as capacidades). */
    readonly layout: WgslModule;
    /** Define `brick_load<sufixo>(palavra) -> u32` sobre a vista de leitura do buffer. */
    readonly load: WgslModule;
}

/** A tabela de blocos de um dono: os endereços e a leitura, com os símbolos no sufixo dele. */
export interface BrickTable {
    readonly layout: WgslModule;
    readonly lookup: WgslModule;
}

const addresses = (): string[] => layoutCode.symbols.map((s) => s.name);

/** Os endereços da tabela de um dono (uma instância por sufixo). */
const layoutOf = (suffix: string, layout: WgslModule): WgslModule =>
    instantiateModule(layoutCode, suffix, {
        names: ['brick_layout'],
        requires: [brickCommon, hashAddress, layout],
    });

/**
 * A tabela de blocos de um dono (spec 047, T057): o mesmo código para o campo dos fluidos e para o gás, cada um com o
 * seu buffer e as suas capacidades — instâncias dos módulos comuns (`instantiateModule`), sem estrutura paralela.
 */
export function brickTable(owner: BrickTableOwner): BrickTable {
    const layout = layoutOf(owner.suffix, owner.layout);
    const lookup = instantiateModule(lookupCode, owner.suffix, {
        names: ['brick_layout', 'brick_load', ...addresses()],
        requires: [NONE.module, brickCommon, layout, owner.load],
    });
    return { layout, lookup };
}

/**
 * A inserção na tabela de blocos de um dono (o sufixo e o `layout` de `brickTable`): `atomic` define, sobre a vista
 * atômica do buffer, `brick_claim<sufixo>(palavra, chave) -> vec2u`, `brick_store<sufixo>(palavra, valor)` e
 * `brick_take<sufixo>(n) -> u32`.
 */
export function brickInsert(owner: {
    readonly suffix: string;
    readonly layout: WgslModule;
    readonly atomic: WgslModule;
}): WgslModule {
    return instantiateModule(insertCode, owner.suffix, {
        names: ['brick_layout', 'brick_claim', 'brick_store', 'brick_take', ...addresses()],
        requires: [
            NONE.module,
            pageAlloc,
            brickCommon,
            layoutOf(owner.suffix, owner.layout),
            owner.atomic,
        ],
    });
}
