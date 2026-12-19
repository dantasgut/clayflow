import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/**
 * Froxels por eixo do padrão (x, y na tela; z em fatias exponenciais da profundidade), R12 — o do perfil alto do
 * `Renderer`; a grade de uma cena é dado dos `Froxels` (`Froxels.grid`, spec 034 T079).
 */
export const FROXEL_GRID = [160, 90, 128] as const;

/** Células da grade da luz ambiente por eixo para uma grade de froxels (a cada 4 por eixo: a luz rebatida varia devagar). */
export function froxelAmbientGrid(
    grid: readonly [number, number, number],
): readonly [number, number, number] {
    return [Math.ceil(grid[0] / 4), Math.ceil(grid[1] / 4), Math.ceil(grid[2] / 4)];
}

/** Células da grade da luz ambiente da grade padrão. */
export const FROXEL_AMBIENT_GRID = froxelAmbientGrid(FROXEL_GRID);
/** Distância mínima da primeira fatia (m): a névoa mais perto que isso é tratada como na primeira fatia. */
export const FROXEL_NEAR = 0.1;
/** Peso do histórico no acúmulo dos froxels (reprojetado; o quadro novo entra com o resto). */
export const FROXEL_HISTORY = 0.9;
/**
 * Unidade da luz integrada dos froxels (`Froxels.scatter` e `Froxels.open`, rgba16float; spec 041, R21 rodada 20, T075):
 * os alvos guardam a luz espalhada até cada fatia ÷ esta unidade. A atmosfera perto do sol baixo, sem sombra, passa do
 * máximo do meio-float (65504) — a luz do Mie a poucos graus do sol chega a ~3,6 × a iluminância dele (a fase de
 * frente com g = 0,8) — e o canal saturado deixava a emenda do fundo (a vista do céu − a luz do trecho perto sem sombra +
 * a com sombra) com cada canal errado de um jeito: a faixa ciano/magenta na borda das nuvens contra o clarão do sol. Com
 * 64, o teto fica em ~4 × 10⁶; a precisão relativa do meio-float não muda (só o expoente), e o menor valor normal passa
 * a ~0,004 (a luz da névoa à noite fica nos subnormais, passo de ~4 × 10⁻⁶).
 */
export const FROXEL_RADIANCE_UNIT = 64;
/** Passos da marcha nos meios de densidade variável (raios e a luz que chega aos froxels). */
export const MEDIA_MARCH_STEPS = 8;

/** Forma de um `FogVolume` (código no registro). */
export const FOG_SHAPE = { box: 0, sphere: 1 } as const;
/**
 * Palavras por célula da grade de um `FogVolume` com temperatura e cor (spec 047, T048): a densidade relativa, a
 * temperatura (K) e a cor (rgb). A grade só de densidade tem uma palavra por célula.
 */
export const FOG_CELL_FULL = 5;

/** Densidade de um `FogVolume` (código no registro). */
export const FOG_DENSITY = { constant: 0, function: 1, grid: 2 } as const;

/**
 * Registro de um `FogVolume` (pool, R12): `shape` = (forma, tipo da densidade, índice da função na composição, 0);
 * `center` (xyz, w = largura da borda suave); `extent` = meias-medidas da caixa (xyz) ou o raio (x); `optics` = (extinção
 * na densidade 1, anisotropia de Henyey-Greenstein, incandescência, 0); `albedo` (rgb, a = 1 vivo — o slot liberado volta a 0);
 * `emission` (rgb: a radiância de uma névoa opticamente espessa); `gridSize` = (nx, ny, nz, palavras por célula); `fnSlot` = o slot do
 * registro da `DensityFunction` (resolvido pela C2); `gridFirst` = o primeiro valor da grade no pool `FogGrid`
 * (resolvido pela C2).
 */
export const FogVolumeSchema = new StructSchema('FogVolume', {
    shape: FieldType.vec4u,
    center: FieldType.vec4f,
    extent: FieldType.vec4f,
    optics: FieldType.vec4f,
    albedo: FieldType.vec4f,
    emission: FieldType.vec4f,
    gridSize: FieldType.vec4u,
    fnSlot: FieldType.u32,
    gridFirst: FieldType.u32,
    _pad0: FieldType.u32,
    _pad1: FieldType.u32,
});

/**
 * Uma palavra da grade de um volume: a densidade relativa de cada célula, ou — na grade com temperatura e cor
 * (`FOG_CELL_FULL` palavras por célula) — densidade, temperatura (K), r, g, b.
 */
export const FogGridSchema = new StructSchema('FogGrid', { value: FieldType.f32 });

/**
 * Parâmetros dos froxels (uniform, R12): `grid` = (x, y, z, slot da câmera); `depth` = (distância da primeira fatia, da
 * última, ln(última/primeira), 1 com névoa no quadro); `frame` = (jitter x, y, z em [0, 1), tempo); `counts` = (slots do
 * pool dos volumes, slots das luzes, quadro, bits de validade: 1 o histórico, 2 o alcance do quadro anterior — spec
 * 041, R21). A câmera (matrizes e posição) vem do pool
 * `CameraMatrices` pelo slot.
 */
export const FroxelsSchema = new StructSchema(
    'Froxels',
    {
        grid: FieldType.vec4u,
        depth: FieldType.vec4f,
        frame: FieldType.vec4f,
        counts: FieldType.vec4u,
    },
    { addressSpace: 'uniform' },
);
