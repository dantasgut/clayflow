import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import type { InstanceRange } from './InstanceRange';

/**
 * As peças das cópias de um grafo de geometria (spec 049, US3), na entidade dona do grafo: a lista, por número de peça,
 * das faixas de instâncias (`InstanceRange`) das entidades das peças. A saída `set.instancesOutput` escreve, na faixa
 * de cada peça, a intenção de `Transform` das cópias dela. Não tem dado de GPU próprio.
 */
export class GraphInstances extends Entity implements Resource {
    state: ResourceState = ResourceState.Uninitialized;

    /** @param pieces As faixas de instâncias, na ordem dos números de peça (a peça `p` é `pieces[p]`). */
    constructor(readonly pieces: readonly InstanceRange[]) {
        super();
        if (pieces.length === 0) throw new RangeError('GraphInstances: nenhuma peça.');
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
