import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { wgslModule } from '../../scene/shaders/WgslModule';
import { wgslResource } from '../../scene/shaders/WgslResource';
import { CellGridSchema } from '../nodes/set/schemas';
import { cellsMeshHeight, setCommon, setResources as R } from '../nodes/set/shaders';
import levelsSource from '../gpu/wgsl/terrain/terrain_collider_levels.wgsl?raw';

// Os módulos WGSL do terreno (spec 050).

const ParamsSchema = new StructSchema(
    'TerrainLevelsParams',
    { samples: FieldType.u32, levels: FieldType.u32 },
    { addressSpace: 'uniform' },
);

const params = wgslResource({
    name: 'terrain_levels',
    binding: { uniform: true },
    type: { schema: ParamsSchema },
    frequency: 'stage',
    provider: 'private',
});

const out = wgslResource({
    name: 'terrain_levels_out',
    binding: { storage: 'read_write' },
    type: { wgsl: 'f32', array: true },
    frequency: 'stage',
    provider: 'private',
});

const levels = wgslModule({
    name: 'terrain_collider_levels',
    source: levelsSource,
    requires: [setCommon, params, out, R.cellGridIn, cellsMeshHeight.ready],
    structs: [ParamsSchema, CellGridSchema],
});

/** O nó que grava os níveis do colisor do terreno: os parâmetros, o buffer de saída e o programa. */
export const terrainLevels = Object.freeze({ schema: ParamsSchema, params, out, levels });
