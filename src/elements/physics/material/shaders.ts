import { NONE } from '../../../scene/shaders/engineConstants';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import bodyMaterialSource from '../../gpu/wgsl/math/body_material.wgsl?raw';
import bodyRecordSource from '../../gpu/wgsl/math/body_record.wgsl?raw';
import fluidMaterialSource from '../../gpu/wgsl/math/fluid_material.wgsl?raw';
import { BodyRecordSchema } from '../bodies/schemas/BodyRecordSchema';
import { FluidMaterialRowSchema, MechanicalMaterialSchema, MPMMaterialRowSchema } from './schemas';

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

/** O registro do corpo de uma partícula (`body_of`, `body_material_slot`), pelo bloco dela. */
export const bodyRecord = wgslModule({
    name: 'body_record',
    source: bodyRecordSource,
    requires: [NONE.module, bodyMaterialResources.records],
    structs: [BodyRecordSchema],
});

/**
 * O material mecânico de um corpo (`material_of`), pelo registro dele. O kernel que o requer lê o material por corpo;
 * o estágio não liga nada (os pools são da cena).
 */
export const bodyMaterial = wgslModule({
    name: 'body_material',
    source: bodyMaterialSource,
    requires: [bodyRecord, bodyMaterialResources.materials],
    structs: [MechanicalMaterialSchema],
});

/**
 * A tabela das grandezas do material de cada corpo no domínio de um solver de fluido (`FluidMaterialRow`, uma linha
 * por registro de corpo), fornecida pelo estágio (`MaterialTable`).
 */
export const fluidMaterialRows = wgslResource({
    name: 'fluid_materials',
    binding: { storage: 'read' },
    type: { schema: FluidMaterialRowSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});

/** A linha do corpo de uma partícula de fluido (`fluid_material_index`, `fluid_material_differs`). */
export const fluidMaterial = wgslModule({
    name: 'fluid_material',
    source: fluidMaterialSource,
    requires: [fluidMaterialRows],
    structs: [FluidMaterialRowSchema],
});

/**
 * A tabela das grandezas do material de cada corpo no domínio do MPM (`MPMMaterialRow`, uma linha por registro de
 * corpo, indexada por `block.w`), fornecida pelo estágio (`MaterialTable`).
 */
export const mpmMaterialRows = wgslResource({
    name: 'mpm_materials',
    binding: { storage: 'read' },
    type: { schema: MPMMaterialRowSchema, array: true },
    frequency: 'stage',
    provider: 'private',
});
