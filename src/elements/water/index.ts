export { Ocean, OCEAN_MAX_CASCADES, OCEAN_SIZE, type OceanData, type OceanOptions } from './Ocean';
export { OceanFlow, type OceanSlots } from './OceanFlow';
export { oceanParamsResource, oceanSample, oceanWavesResource } from './shaders';
export {
    ocean,
    oceanSurfaceGraph,
    oceanSurfaceShape,
    seaWater,
    type OceanSurfaceOptions,
    type OceanSurfaceShape,
    type SeaWaterOptions,
} from './sea';
export {
    WaterNetwork,
    type WaterNetworkData,
    type WaterNetworkOptions,
    type WaterSpring,
} from './WaterNetwork';
export {
    waterNetwork,
    waterNetworkGraph,
    waterNetworkNodes,
    waterNetworkOutput,
    type ReliefRule,
    type WaterNetworkNodes,
} from './network';
export {
    freshWater,
    freshWaterGraph,
    freshWaterShape,
    freshWaters,
    type FreshWaterOptions,
    type FreshWaterSurfaceOptions,
} from './fresh';
export { ShallowWater, type ShallowWaterData, type ShallowWaterOptions } from './ShallowWater';
export { WaterWetness } from './WaterWetness';
export { ShallowWaterFlow, type ShallowWaterSlots } from './ShallowWaterFlow';
export {
    NO_LEVEL,
    shallowWater,
    shallowWaterGraph,
    shallowWaterInput,
    shallowWaterNodes,
    shallowWaterSurface,
    type ShallowWaterNodes,
    type ShallowWaterRules,
} from './shallow';
export { WaterBodies, type WaterBodiesData, type WaterBodiesOptions } from './WaterBodies';
export { particleWater, type ParticleWater, type ParticleWaterOptions } from './coupling';
export {
    WaterCoupling,
    WATER_REGION_STATE,
    type WaterCouplingData,
    type WaterCouplingOptions,
} from './WaterCoupling';
export { WaterCouplingFlow, type WaterCouplingSlots } from './WaterCouplingFlow';
export { WaterBodyFlow, type WaterBodySlots } from './WaterBodyFlow';
export {
    WATER_QUERY_POINTS,
    WaterQuery,
    type WaterQueryData,
    type WaterQueryOptions,
} from './WaterQuery';
export { WaterQueryFlow, type WaterQuerySlots } from './WaterQueryFlow';
export { riverReach, surfZone, type RiverReach, type SurfZoneOptions } from './reach';
