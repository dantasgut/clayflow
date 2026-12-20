import { FieldType } from '../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { SetCountSchema } from '../../scene/graph/SetCountSchema';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { Entity } from '../../scene/contracts/Entity';

// As cópias de um grafo de geometria como instâncias de verdade (spec 049, US3, D5): o alvo da saída `set.instancesOutput`.
// O grafo escreve, para cada peça, a lista das matrizes das cópias dela e o registro de desenho com a quantidade — tudo na
// GPU, sem leitura de volta —, e o desenho de cada peça usa a quantidade como `instanceCount`.

/**
 * A matriz de uma cópia (a mesma forma do `WorldTransform` sem o bloco): `world = T·R·S` e `normal = R·S⁻¹`, no
 * referencial da entidade dona do grafo.
 */
export const InstanceWorldSchema = new StructSchema('InstanceWorld', {
    world: FieldType.mat4x4f,
    normal: FieldType.mat3x3f,
});

/** Opções de `GraphInstances`. */
export interface GraphInstancesOptions {
    /** Cópias no máximo, por peça. */
    readonly capacity: number;
    /** Número de peças (os números de peça das cópias vão de 0 a `pieces − 1`). */
    readonly pieces: number;
}

/**
 * O alvo das cópias de um grafo: por peça, até `capacity` matrizes (`worlds`, a peça `p` em
 * `[p · capacity, (p + 1) · capacity)`) e um registro de contagem (`draw`: `SetCount`, o `instance_count` no byte 16 + 4)
 * que o desenho lê como argumento indireto. Escritos só pela GPU (`upload: 'never'`; o `GraphFlow` declara a posse).
 * A entidade do grafo leva também uma `GraphGeometry` (o alvo de malha do grafo; pode ser a mínima, sem uso).
 */
export class GraphInstances extends Entity implements Resource {
    state: ResourceState = ResourceState.Uninitialized;

    constructor(readonly options: GraphInstancesOptions) {
        super();
        for (const [name, v] of [
            ['capacity', options.capacity],
            ['pieces', options.pieces],
        ] as const)
            if (!Number.isInteger(v) || v < 1)
                throw new RangeError(`GraphInstances: ${name} ${v} inválido (inteiro ≥ 1).`);
    }

    getDescriptors(): readonly GPUDescriptor[] {
        const { capacity, pieces } = this.options;
        return [
            {
                id: 'worlds',
                role: 'storage-rw',
                schema: InstanceWorldSchema,
                count: capacity * pieces,
                upload: 'never',
            },
            {
                id: 'draw',
                role: 'indirect',
                schema: SetCountSchema,
                count: pieces,
                upload: 'never',
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
