import { Entity } from '../../../scene/contracts/Entity';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { Resource } from '../../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { BodySleepRequestSchema } from './schemas/BodyRecordSchema';

/** Dado de um `BodySleepControl` (o layout de `BodySleepRequestSchema`). */
export interface BodySleepControlData {
    request: number;
    _pad0: number;
    _pad1: number;
    _pad2: number;
}

/**
 * O pedido do autor ao sono de um corpo de partículas (spec 045, T048), um recurso à parte, da CPU (o corpo é da GPU
 * depois da inserção): um contador que muda a cada `wake()`/`sleep()` do corpo, com o pedido no bit de baixo (1:
 * dormir, 0: acordar), enviado quando muda. O registro do corpo guarda o slot dele; o estágio do sono o compara com o
 * último que atendeu. Parte do corpo, criada por ele.
 */
export class BodySleepControl extends Entity<BodySleepControlData> implements Resource {
    static readonly schema = BodySleepRequestSchema;
    state: ResourceState = ResourceState.Uninitialized;

    constructor() {
        super();
        this.data = { request: 0, _pad0: 0, _pad1: 0, _pad2: 0 };
    }

    /** Um pedido novo: o contador sobe e o bit de baixo diz dormir (1) ou acordar (0). */
    request(asleep: boolean): void {
        const serial = this.data.request >>> 1;
        this.data.request = (((serial + 1) << 1) | (asleep ? 1 : 0)) >>> 0;
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'request', role: 'storage-ro', schema: BodySleepRequestSchema, storage: 'pool' },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
