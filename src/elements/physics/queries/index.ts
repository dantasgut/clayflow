export { RayQuery, type RayQueryData, type RayQueryHit, type RayQueryOptions } from './RayQuery';
export {
    CharacterController,
    type CharacterControllerData,
    type CharacterControllerOptions,
    type CharacterControllerState,
} from './CharacterController';
export { SpatialQueryFlow, type SpatialQuerySlots } from './SpatialQueryFlow';
// Os tipos de forma que o acerto de uma consulta nomeia (`RayQueryHit.shape`, C17).
export { COLLISION_SHAPE } from '../collision/schemas';
