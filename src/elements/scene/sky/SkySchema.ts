import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

/**
 * Parâmetros do céu físico (uniform, spec 033, R4): os coeficientes da atmosfera em km — Rayleigh (espalhamento, altura de escala), Mie (espalhamento, extinção, altura de
 * escala, assimetria), ozônio (absorção, centro) —, os raios (chão, topo, meia largura do ozônio, altitude do
 * observador), o albedo do chão, o piso noturno, a névoa seca perto do chão (`haze`: espalhamento e extinção ao nível do
 * chão em 1/km, altura de escala em km — uma camada de aerossol com a fase de Mie; spec 041, R21), o slot da luz do sol no pool `Light`, se há algo cobrindo o céu (`cover`: uma `CloudLayer`, spec 041) e
 * o slot da câmera ativa (a tabela da perspectiva aérea, spec 041).
 */
export const SkySchema = new StructSchema(
    'Sky',
    {
        rayleigh: FieldType.vec4f,
        mie: FieldType.vec4f,
        ozone: FieldType.vec4f,
        radii: FieldType.vec4f,
        ground: FieldType.vec4f,
        night: FieldType.vec4f,
        haze: FieldType.vec4f,
        sunSlot: FieldType.u32,
        sunDisk: FieldType.u32,
        cover: FieldType.u32,
        _pad0: FieldType.u32,
        /**
         * Os slots no pool `Light` das luzes direcionais que iluminam a atmosfera (spec 042): o sol do céu no x e as
         * outras direcionais da cena, na ordem de entrada (`NONE` sem luz no lugar).
         */
        lights: FieldType.vec4u,
    },
    { addressSpace: 'uniform' },
);

/** Alcance da tabela da perspectiva aérea (km, spec 041): além dele, a razão das transmitâncias. */
export const SKY_AERIAL_RANGE_KM = 32;
