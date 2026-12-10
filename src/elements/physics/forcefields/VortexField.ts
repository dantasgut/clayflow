import { splitPosition } from '../../../scene/descriptors/blockPosition';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { FieldKind, ForceField, type FieldRecordValues } from './ForceField';

/** Dado de um `VortexField` (layout de `VortexField.schema`). */
export interface VortexFieldData {
    /** Eixo de rotação. */
    axis: readonly number[];
    /** Centro (local ao corpo dono, ou de mundo sem dono). */
    center: readonly number[];
    /** Intensidade. */
    magnitude: number;
    /** Decaimento com a distância. */
    falloff: number;
    /** Preenchimento do layout. */
    _pad0: number;
    /** Preenchimento do layout. */
    _pad1: number;
}

/**
 * Campo de vórtice — torque rotacional ao redor de um eixo (axis) com
 * falloff radial a partir do center. Cria efeitos de tornado, redemoinho.
 */
export class VortexField extends ForceField<VortexFieldData> {
    /** StructSchema do VortexField (axis+center+magnitude+falloff). */
    static readonly schema = new StructSchema('VortexField', {
        axis: FieldType.vec4f,
        center: FieldType.vec4f,
        magnitude: FieldType.f32,
        falloff: FieldType.f32,
        _pad0: FieldType.f32,
        _pad1: FieldType.f32,
    });

    constructor(values: Partial<VortexFieldData> = {}) {
        super();
        this.data = this.withRecord({
            axis: values.axis ?? [0, 1, 0, 0],
            center: values.center ?? [0, 0, 0, 1],
            magnitude: values.magnitude ?? 1.0,
            falloff: values.falloff ?? 1.0,
            _pad0: 0,
            _pad1: 0,
        });
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [ForceField.recordDescriptor];
    }

    /** Vórtice (spec 009): aceleração tangencial em torno do eixo, decaindo com a distância a ele. */
    protected fieldRecord(d: Readonly<VortexFieldData>): FieldRecordValues {
        const [x = 0, y = 1, z = 0] = d.axis;
        const len = Math.hypot(x, y, z) || 1;
        // O centro em duas partes (spec 044): o bloco e a parte local, divididos em 64 bits.
        const local = [0, 0, 0, 0];
        const block = [0, 0, 0, 0];
        splitPosition(d.center, local, block);
        return {
            kind: FieldKind.vortex,
            a: [x / len, y / len, z / len, 0],
            b: local,
            block,
            s: [d.magnitude, d.falloff, 0, 0],
        };
    }
}
