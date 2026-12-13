import { Entity } from '../../../scene/contracts/Entity';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { Resource } from '../../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';

/** Base dos colliders; `TData` tipa o `data` (ver `Entity`). */
export abstract class Collider<TData extends object = Record<string, unknown>>
    extends Entity<TData>
    implements Resource
{
    state: ResourceState = ResourceState.Uninitialized;
    /**
     * A camada do colisor (spec 046, R16): os bits em que ele está. Dois colisores colidem quando a camada de cada um
     * cruza a máscara do outro. Padrão 1.
     */
    layer = 1;
    /** As camadas com que o colisor colide (bits). Padrão: todas. */
    mask = 0xffffffff;

    /**
     * Define a camada e a máscara do colisor (antes de inserir: a cena de colisão as lê na entrada dele). Inteiros de 32
     * bits sem sinal.
     */
    filter(layer: number, mask = 0xffffffff): this {
        for (const [name, v] of [
            ['layer', layer],
            ['mask', mask],
        ] as const)
            if (!Number.isInteger(v) || v < 0 || v > 0xffffffff)
                throw new RangeError(`Collider: ${name} ${v} fora de [0, 2³² − 1].`);
        this.layer = layer;
        this.mask = mask;
        return this;
    }

    abstract getDescriptors(): readonly GPUDescriptor[];

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
