export {
    FluidField,
    fieldAtlasOffset,
    fieldDataLayout,
    type FluidFieldCapacity,
    type FluidFieldData,
} from './FluidField';
export { FluidFieldFlow, type FluidFieldSlots } from './FluidFieldFlow';
export {
    DensitySurface,
    type DensitySurfaceData,
    type DensitySurfaceOptions,
} from './DensitySurface';
export {
    FluidFieldSchema,
    FIELD_BRICK,
    FIELD_APRON,
    FIELD_MESH_TRIANGLES_PER_BRICK,
    FIELD_MESH_VERTEX_WORDS,
} from './schemas';
export { fieldResources, fields as fieldsModule } from './shaders';
