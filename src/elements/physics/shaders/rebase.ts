import { FieldType } from '../../../scene/descriptors/FieldType';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { positionBlock } from '../../gpu/shaders/math';
import particleRebaseSource from '../../gpu/wgsl/kernels/particle_rebase.wgsl?raw';

// A mudança das partículas para a âncora do domínio (spec 044, R6): um programa só para todo solver de partículas (spec
// 045, R4), escrito contra o slot `bodies` (o pool, em palavras) e o slot `work` (os parâmetros, `ParticleRebase`).

/** Campos de posição por registro que a mudança de âncora move, no máximo (`REBASE_FIELDS` no kernel). */
export const REBASE_FIELDS = 4;

/** Os parâmetros da mudança de âncora de um pool de partículas (uniform `rebase_params`). */
export const ParticleRebaseParamsSchema = new StructSchema(
    'ParticleRebaseParams',
    {
        /** A âncora do domínio das partículas (o bloco). */
        anchor: FieldType.vec4i,
        /** Partículas do pool. */
        count: FieldType.u32,
        /** Palavras por registro. */
        stride: FieldType.u32,
        /** A palavra do bloco dentro do registro. */
        block_at: FieldType.u32,
        /** Campos de posição a mover (até `REBASE_FIELDS`). */
        fields: FieldType.u32,
        /** A palavra de cada campo de posição dentro do registro. */
        at: FieldType.vec4u,
    },
    { addressSpace: 'uniform' },
);

/** O id do descritor dos parâmetros no Resource de trabalho do estágio. */
export const PARTICLE_REBASE_PARAMS = 'rebase_params';

/** Os recursos da mudança de âncora: os parâmetros (no trabalho do estágio) e o pool do slot `bodies`, em palavras. */
export const particleRebaseResources = Object.freeze({
    params: wgslResource({
        name: 'rebase_params',
        binding: { uniform: true },
        type: { schema: ParticleRebaseParamsSchema },
        frequency: 'stage',
        provider: { slot: 'work', descriptor: PARTICLE_REBASE_PARAMS },
    }),
    particles: wgslResource({
        name: 'rebase_particles',
        binding: { storage: 'read_write' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'bodies' },
    }),
});

/** A mudança das partículas para a âncora do domínio: o mesmo programa para todo solver de partículas. */
export const particleRebase = wgslModule({
    name: 'particle_rebase',
    source: particleRebaseSource,
    requires: [
        positionBlock,
        WORKGROUP_SIZE.module,
        particleRebaseResources.params,
        particleRebaseResources.particles,
    ],
    structs: [ParticleRebaseParamsSchema],
});

/** O pipeline da mudança de âncora, declarado igual por todo solver de partículas. */
export const PARTICLE_REBASE: PipelineDescriptor = {
    id: 'particle_rebase',
    role: 'compute',
    shader: particleRebase,
    entryPoints: ['particle_rebase_main'],
};
