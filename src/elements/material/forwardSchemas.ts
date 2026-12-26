import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/**
 * Parâmetros do desenho forward (uniform privado do estágio, escrito por evento): o tamanho do alvo e o slot do
 * registro da função de projeção da câmera. O tempo das funções `material` é o do relógio da cena (`time.simulated`); a
 * luz, a sombra e a água chegam pelos pontos de cena (spec 031).
 */
export const ForwardFrameParamsSchema = new StructSchema(
    'ForwardFrameParams',
    {
        _pad0: FieldType.u32,
        /**
         * Slot do registro de parâmetros da `CameraFunction` da câmera ativa (spec 009) — lido só pela variante do
         * desenho com projeção de ponto (`camera_project`).
         */
        cameraFnSlot: FieldType.u32,
        /** Tamanho do alvo em pixels (espessura de linhas do arame, spec 008). */
        viewport: FieldType.vec2f,
        /** Preenchimento do layout. */
        _pad4: FieldType.u32,
        _pad1: FieldType.u32,
        _pad2: FieldType.u32,
        _pad3: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/**
 * Desenho de um corpo de partículas em sprites (spec 008, uma região por corpo, com offset dinâmico): o primeiro slot da
 * faixa do corpo no pool, o stride do registro e os deslocamentos dos campos `pos` e `vel` em `vec4f` (o pool é lido
 * como `array<vec4f>`, o mesmo shader para todo schema de partícula) e o slot do material no pool `PointSpriteMaterial`.
 */
export const ParticleDrawParamsSchema = new StructSchema(
    'ParticleDrawParams',
    {
        first: FieldType.u32,
        strideVec4: FieldType.u32,
        posOffsetVec4: FieldType.u32,
        materialSlot: FieldType.u32,
        /** Deslocamento do campo `vel` (spec 034: o movimento do sprite); `NONE` sem ele (o sprite fica sem movimento). */
        velOffsetVec4: FieldType.u32,
        /** Deslocamento do campo `block` (spec 044: a posição em duas partes); `NONE` sem ele (o bloco 0). */
        blockOffsetVec4: FieldType.u32,
        /** Deslocamento do campo `color` do registro da partícula (spec 047, T035); `NONE` sem ele (a cor 1). */
        colorOffsetVec4: FieldType.u32,
        /**
         * O slot dos parâmetros da função `material` da entidade no pool da forma dela (spec 047, T037: o cartão com
         * grafo de material); 0 sem função.
         */
        fnSlot: FieldType.u32,
    },
    { addressSpace: 'uniform' },
);

/**
 * Desenho das partículas secundárias de um fluido por acúmulo (spec 050; uma região por entidade, com offset dinâmico):
 * o slot da matriz de mundo e o do material da entidade, e o tamanho do alvo em pixels (o piso do raio da mancha).
 */
export const DiffuseDrawParamsSchema = new StructSchema(
    'DiffuseDrawParams',
    {
        transformSlot: FieldType.u32,
        materialSlot: FieldType.u32,
        viewport: FieldType.vec2f,
    },
    { addressSpace: 'uniform' },
);
