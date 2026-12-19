import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { poolArenaWriter } from '../../../scene/shaders/poolArena';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import copySource from '../../gpu/wgsl/kernels/volume_field_copy.wgsl?raw';
import { VolumeFieldGridSchema } from './VolumeField';

const privateWords = (name: string, wgsl: 'u32' | 'f32') =>
    wgslResource({
        name,
        binding: { storage: 'read' },
        type: { wgsl, array: true },
        frequency: 'stage',
        provider: 'private',
    });

/**
 * Recursos da cópia da grade de um campo de volume (spec 047, T050), privados do estágio: as palavras (o primeiro nó
 * no pool, os nós, as palavras por nó da origem) e a grade do volume.
 */
export const volumeFieldCopyResources = {
    body: privateWords('vf_body', 'u32'),
    source: privateWords('vf_source', 'f32'),
} as const;

/** A cópia da grade do volume para o pool dos campos (`volume_field_copy.wgsl`). */
export const volumeFieldCopy = wgslModule({
    name: 'volume_field_copy',
    source: copySource,
    requires: [
        WORKGROUP_SIZE.module,
        volumeFieldCopyResources.body,
        volumeFieldCopyResources.source,
        poolArenaWriter({
            name: 'volume_field_cells',
            pool: VolumeFieldGridSchema.name,
            schema: VolumeFieldGridSchema,
        }),
    ],
    structs: [VolumeFieldGridSchema],
});
