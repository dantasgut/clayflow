import { FieldType } from '../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { Entity } from '../../scene/contracts/Entity';
import type { GraphInstances } from './GraphInstances';

/** O registro da peça instanciada que o vértice lê: o `Renderable` dela e o primeiro slot das matrizes dela. */
export const InstancePieceSchema = new StructSchema(
    'InstancePiece',
    { renderable: FieldType.u32, base: FieldType.u32 },
    { addressSpace: 'uniform' },
);

/**
 * Marca uma entidade (geometria, material e `Transform`) como a peça `piece` das cópias de `instances` (spec 049, US3):
 * ela não desenha a si mesma, e sim uma vez por cópia — as matrizes e a quantidade vêm da GPU (o grafo as escreve), sem
 * leitura de volta. O `Transform` da peça tem de ser o da entidade dona do grafo (as cópias estão no referencial dela).
 * Com a `MaterialFunction`, a peça usa a função pronta do material (a variante por função ainda não vale nas cópias).
 */
export class InstancedPiece extends Entity implements Resource {
    state: ResourceState = ResourceState.Uninitialized;

    constructor(
        readonly instances: GraphInstances,
        readonly piece: number,
    ) {
        super();
        if (!Number.isInteger(piece) || piece < 0 || piece >= instances.options.pieces)
            throw new RangeError(
                `InstancedPiece: a peça ${piece} não existe (o GraphInstances tem ${instances.options.pieces}).`,
            );
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
