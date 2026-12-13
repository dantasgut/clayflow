import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';

/**
 * Um triângulo da superfície de um corpo mole (spec 046, T075): as três partículas (slots resolvidos pela C2 na faixa do
 * corpo), no sentido anti-horário visto de fora. O autocontato (vértice contra triângulo, aresta contra aresta) roda
 * sobre eles. Um pool por solver — as partículas de cada um ficam no pool dele.
 */
const faceFields = {
    a: FieldType.u32,
    b: FieldType.u32,
    c: FieldType.u32,
    _pad0: FieldType.u32,
};

/** Os triângulos dos corpos XPBD (o tecido). */
export const XPBDFaceSchema = new StructSchema('XPBDFace', faceFields);

/** Os triângulos dos corpos FEM (a superfície do sólido: a dada, ou a casca dos tetraedros). */
export const FEMFaceSchema = new StructSchema('FEMFace', faceFields);
