import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import {
    wgslResource,
    type ResourceProvider,
    type WgslResourceType,
} from '../../../scene/shaders/WgslResource';
import { poolLive } from '../../gpu/compute/shaders';
import { contactReaction, positionBlock } from '../../gpu/shaders/math';
import spatialQuerySource from '../../gpu/wgsl/kernels/spatial_query.wgsl?raw';
import { timeResource } from '../../scene/resources';
import { Transform } from '../../scene/Transform';
import { CharacterController } from './CharacterController';
import { RayQuery } from './RayQuery';

/** Parâmetros das consultas espaciais (P9): a gravidade da cena, que o personagem sente. */
export const SpatialQueryParamsSchema = new StructSchema(
    'SpatialQueryParams',
    { gravity: FieldType.vec4f },
    { addressSpace: 'uniform' },
);

const stage = (
    name: string,
    access: 'read' | 'read_write',
    type: WgslResourceType,
    provider: ResourceProvider,
): ReturnType<typeof wgslResource> =>
    wgslResource({ name, binding: { storage: access }, type, frequency: 'stage', provider });

const words = { wgsl: 'u32', array: true } as const;

/** Recursos das consultas espaciais: os pools das consultas e dos personagens (slots do `SpatialQueryFlow`). */
export const spatialQueryResources = Object.freeze({
    /** As consultas (slot `queries`) e os acertos (slot `hits`), no mesmo slot dos dois pools. */
    queries: stage(
        'ray_queries',
        'read',
        { schema: RayQuery.schema, array: true },
        { slot: 'queries' },
    ),
    queriesLive: stage('ray_live', 'read', words, { slot: 'queries', part: 'live' }),
    hits: stage(
        'ray_hits',
        'read_write',
        { schema: RayQuery.hitSchema, array: true },
        { slot: 'hits' },
    ),
    /** O que a aplicação manda a cada personagem (slot `inputs`) e o estado dele (slot `states`). */
    inputs: stage(
        'character_inputs',
        'read',
        { schema: CharacterController.inputSchema, array: true },
        { slot: 'inputs' },
    ),
    inputsLive: stage('character_live', 'read', words, { slot: 'inputs', part: 'live' }),
    states: stage(
        'character_states',
        'read_write',
        { schema: CharacterController.stateSchema, array: true },
        { slot: 'states' },
    ),
    /** O `Transform` das entidades dos personagens: recebe a posição. */
    transforms: stage(
        'character_transforms',
        'read_write',
        { schema: Transform.schema, array: true },
        { pool: Transform.schema.name },
    ),
    params: wgslResource({
        name: 'query_params',
        binding: { uniform: true },
        type: { schema: SpatialQueryParamsSchema },
        frequency: 'stage',
        provider: { slot: 'work', descriptor: 'query_params' },
    }),
});
const R = spatialQueryResources;

/** As consultas espaciais (P9): o raio e a esfera lançados, e o controlador de personagem. */
export const spatialQuery = wgslModule({
    name: 'spatial_query',
    source: spatialQuerySource,
    requires: [
        positionBlock,
        poolLive,
        contactReaction,
        timeResource,
        NONE.module,
        WORKGROUP_SIZE.module,
        R.queries,
        R.queriesLive,
        R.hits,
        R.inputs,
        R.inputsLive,
        R.states,
        R.transforms,
        R.params,
    ],
    structs: [
        RayQuery.schema,
        RayQuery.hitSchema,
        CharacterController.inputSchema,
        CharacterController.stateSchema,
        Transform.schema,
        SpatialQueryParamsSchema,
    ],
});
