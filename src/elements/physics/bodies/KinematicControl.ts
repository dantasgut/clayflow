import { Entity } from '../../../scene/contracts/Entity';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { Resource } from '../../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';

/**
 * O alvo de um corpo cinemático (spec 045, T049): a pose em que ele chega no fim do quadro — a posição do centro de
 * massa (em duas partes: a local e o bloco, spec 044) e a rotação. O solver tira dela a velocidade do passo.
 */
export const KinematicTargetSchema = new StructSchema(
    'KinematicTarget',
    {
        position: FieldType.vec4f,
        rotation: FieldType.vec4f,
        block: FieldType.vec4i,
    },
    { blocks: { position: 'block' } },
);

/**
 * A posição de uma partícula de um corpo cinemático no referencial do corpo (spec 045, T049): em relação ao centro das
 * partículas na criação. Um slot por partícula, só nos corpos cinemáticos; o registro do corpo guarda o primeiro.
 */
export const KinematicLocalSchema = new StructSchema('KinematicLocal', { local: FieldType.vec4f });

/** Dado de um `KinematicControl` (o layout de `KinematicTargetSchema`). */
export interface KinematicControlData {
    position: number[];
    rotation: number[];
}

/**
 * O alvo do autor para um corpo cinemático (spec 045, T049), um recurso à parte, da CPU (o corpo é da GPU depois da
 * inserção), enviado quando muda: o corpo o referencia, e o solver o move até ele no quadro (massa infinita: empurra os
 * outros, não é empurrado). Parte do corpo, criada por ele.
 */
export class KinematicControl extends Entity<KinematicControlData> implements Resource {
    static readonly schema = KinematicTargetSchema;
    state: ResourceState = ResourceState.Uninitialized;

    constructor(position: readonly number[], rotation: readonly number[]) {
        super();
        this.data = {
            position: [position[0]!, position[1]!, position[2]!, 0],
            rotation: [...rotation],
        };
    }

    /** A pose do centro de massa em que o corpo chega no fim do quadro. */
    set(position: readonly number[], rotation: readonly number[]): void {
        this.data = {
            position: [position[0]!, position[1]!, position[2]!, 0],
            rotation: [...rotation],
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'target', role: 'storage-ro', schema: KinematicTargetSchema, storage: 'pool' },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
