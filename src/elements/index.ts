/**
 * Camada 3 — Elements API pública.
 *
 * Resources user-facing: geometrias paramétricas, materiais, lights,
 * physics bodies (RigidBody, SoftBody, FluidBody — data classes que recebem
 * `schema` na instanciação a partir de `bodies/schemas/`), colliders,
 * constraints, force fields, particle emitters, e os Flows que processam
 * cada categoria (LCPFlow, XPBDFlow, FEMFlow, MPMFlow, SPHFlow, PBFFlow).
 *
 * Cada classe expõe `getDescriptors()` (camadas C2 alocam buffers/bindings
 * automaticamente). Pool key = `schema.name` roteia bodies para os flows
 * pelo `Flow.bodyType` registrado.
 *
 * @packageDocumentation
 */
export { Entity } from './Entity';

export * from './scene/index';
export * from './raytrace/index';
export * from './lighting/index';
export * from './fields/index';
export * from './media/index';
export * from './geometry/index';
export * from './terrain/index';
export * from './water/index';
export * from './material/index';
export * from './physics/bodies/index';
export * from './physics/forcefields/index';
export * from './physics/colliders/index';
export * from './physics/constraints/index';
export * from './physics/queries/index';
export * from './physics/wetting/index';
export * from './physics/material/index';
export { ParticlePhysics, TAIT_GAMMA, type ParticlePhysicsData } from './physics/ParticlePhysics';
export { ParticleRegion, type ParticleRegionData } from './physics/ParticleRegion';
export type {
    ParticlePhysicsOptions,
    LameParameters,
    ParticleGrid,
} from './physics/ParticlePhysics';
export { wgslLib } from './gpu/shaders/index';
export { ELEMENT_CONSUMERS } from './consumers';
export * from './physics/flows/index';
export * from './physics/energy/index';
export * from './extension/index';
export {
    nodes,
    defaultNodeRegistry,
    compareOps,
    SetNodeKernels,
    MESH,
    POINTS,
    U32S,
    MeshTriangleSchema,
    SetPointSchema,
    SetU32Schema,
    meshSource,
    storeAttribute,
    convertDomain,
    deleteGeometry,
    meshToPoints,
    instanceOnPoints,
    meshOutputWith,
    instancesOutput,
    INSTANCES,
    SetInstanceSchema,
    type CarriedAttribute,
    attributeInput,
    cellNeighbor,
    cellsMesh,
    CELLS,
    type AttributeCarrier,
    type AveragedAttributeType,
    type MeshSourceData,
    type CameraArgument,
    type ParticleArgument,
} from './nodes/index';
export * from './particles/index';
export * from './gpu/index';
export {
    Renderer,
    RENDER_PROFILES,
    type CausticsSettings,
    type LightPaths,
    type RenderProfile,
    type RendererOptions,
    type SubsurfaceSettings,
    type TracingSettings,
    type TransportSettings,
} from './render/Renderer';
export { TRANSPORT_BUDGET, TRANSPORT_RANGES, type TransportBudget } from './scene/transportBudget';
