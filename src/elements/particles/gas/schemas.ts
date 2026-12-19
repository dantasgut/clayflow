import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import {
    BRICK_SIDE,
    BRICK_VOXELS,
    brickDataLayout,
    type BrickCapacity,
} from '../../gpu/shaders/bricks';

/** Palavras f32 por voxel do estado do gás: a velocidade nas três faces, a densidade, o calor e a pressão. */
export const GAS_WORDS = 6;
/** Palavras por voxel das fontes (as somas do depósito das partículas: a densidade e o calor, em ponto fixo). */
export const GAS_SOURCE_WORDS = 2;
/** Palavras f32 por voxel do trabalho de um passo (a vorticidade e as forças; a divergência, a pressão e a marca). */
export const GAS_WORK_WORDS = 4;
/** Palavras por bloco da vizinhança: os 27 em volta no passo e os 27 das mesmas coordenadas na fatia anterior. */
export const GAS_LINK_WORDS = 54;
/** Sondagens da tabela de blocos (as do campo dos fluidos). */
export const GAS_TABLE_PROBES = 32;
/**
 * As medidas do último passo (o descritor `stats` do volume): a soma da densidade dos voxels (a parte inteira e, em
 * `massPart`, a fração em `GAS_MASS_ONE` avos), a maior divergência que sobrou depois da projeção e a maior velocidade
 * (os bits dos f32, m/s).
 */
export const GAS_STAT = Object.freeze({ mass: 0, residual: 1, speed: 2, massPart: 3 });
export const GAS_MASS_ONE = 4096;
/** A palavra do cabeçalho com os blocos alocados. */
export const GAS_COUNT_WORD = 6;

/**
 * Parâmetros de um `GasVolume` (uniform, spec 047, T057): `block` e `origin` = o canto mínimo da caixa em duas partes
 * (spec 044), com o lado do voxel (m) em `origin.w`; `size` = os voxels por eixo e a capacidade de blocos; `table` = (a
 * máscara da tabela de blocos, as sondagens, a primeira palavra dos blocos); `lift` = a aceleração para cima por unidade
 * de calor (xyz, m/s² por densidade × kelvin acima da ambiente) e a temperatura ambiente (K); `fall` = a aceleração por unidade de densidade (xyz,
 * m/s²: a fumaça que pesa) e a força do confinamento de vórtices; `rates` = (a dissipação da fumaça, o resfriamento —
 * 1/s —, e os limiares de densidade e de calor acima dos quais um bloco tem conteúdo); `solve.x` = a
 * sobrerrelaxação das iterações da pressão; `fog` = os nós por eixo e as palavras por nó da grade do `FogVolume`.
 */
export const GasVolumeSchema = new StructSchema('GasVolumeParams', {
    block: FieldType.vec4i,
    origin: FieldType.vec4f,
    size: FieldType.vec4u,
    table: FieldType.vec4u,
    lift: FieldType.vec4f,
    fall: FieldType.vec4f,
    rates: FieldType.vec4f,
    solve: FieldType.vec4f,
    fog: FieldType.vec4u,
});

/** Os blocos por eixo que tocam uma caixa de `voxels` por eixo, com o de folga que guarda as faces do lado de lá. */
export function gasBricksPerAxis(voxels: readonly number[]): [number, number, number] {
    return voxels.map((n) => Math.floor(n / BRICK_SIDE) + 1) as [number, number, number];
}

/** As palavras da tabela de blocos, do estado, das fontes, do trabalho e da vizinhança para as capacidades `c`. */
export function gasBufferWords(c: BrickCapacity): {
    table: number;
    state: number;
    sources: number;
    work: number;
    links: number;
} {
    const voxels = c.bricks * BRICK_VOXELS;
    return {
        table: brickDataLayout(c).end,
        state: voxels * GAS_WORDS,
        sources: voxels * GAS_SOURCE_WORDS,
        work: voxels * GAS_WORK_WORDS,
        links: c.bricks * GAS_LINK_WORDS,
    };
}
