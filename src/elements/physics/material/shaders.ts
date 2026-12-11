import { NONE } from '../../../scene/shaders/engineConstants';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import bodyMaterialSource from '../../gpu/wgsl/math/body_material.wgsl?raw';
import { BodyRecordSchema } from '../bodies/schemas/BodyRecordSchema';
import { MechanicalMaterialSchema } from './schemas';

/** Os recursos do material por corpo (spec 045): os registros dos corpos e os materiais, pelos pools da cena. */
export const bodyMaterialResources = Object.freeze({
    /** Os registros dos corpos de partículas (`BodyRecord`). */
    records: wgslResource({
        name: 'body_records',
        binding: { storage: 'read' },
        type: { schema: BodyRecordSchema, array: true },
        frequency: 'stage',
        provider: { pool: BodyRecordSchema.name },
    }),
    /** Os materiais mecânicos (`MechanicalMaterial`; o padrão da cena no slot 0). */
    materials: wgslResource({
        name: 'materials',
        binding: { storage: 'read' },
        type: { schema: MechanicalMaterialSchema, array: true },
        frequency: 'stage',
        provider: { pool: MechanicalMaterialSchema.name },
    }),
});

/**
 * O material mecânico de uma partícula (`body_of`, `material_of`): pelo registro do corpo dela. O kernel que o requer
 * lê o material por corpo; o estágio não liga nada (os pools são da cena).
 */
export const bodyMaterial = wgslModule({
    name: 'body_material',
    source: bodyMaterialSource,
    requires: [NONE.module, bodyMaterialResources.records, bodyMaterialResources.materials],
    structs: [BodyRecordSchema, MechanicalMaterialSchema],
});
