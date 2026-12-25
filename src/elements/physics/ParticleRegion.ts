import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import { FieldType } from '../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { ParticleWallsSchema } from './schemas/particleWalls';

/** Dado de um `ParticleRegion`. */
export interface ParticleRegionData {
    _pad0: number;
    _pad1: number;
    _pad2: number;
    _pad3: number;
}

/**
 * A região das partículas (spec 050, P4): uma caixa com paredes dentro do domínio do `ParticlePhysics`, posta pela GPU
 * onde as partículas são precisas (a água de partículas acionada pelo contato, `WaterCoupling`). Com ela na cena, os
 * solvers de partículas leem as paredes do descritor `walls` (os cantos relativos à âncora do domínio), escrito pelo
 * estágio que põe a região — de um quadro para o outro, sem passar pela CPU. Uma por cena.
 */
export class ParticleRegion extends Entity<ParticleRegionData> implements Resource {
    static readonly schema = new StructSchema(
        'ParticleRegion',
        {
            _pad0: FieldType.u32,
            _pad1: FieldType.u32,
            _pad2: FieldType.u32,
            _pad3: FieldType.u32,
        },
        { addressSpace: 'uniform' },
    );

    state: ResourceState = ResourceState.Uninitialized;

    constructor() {
        super();
        this.data = { _pad0: 0, _pad1: 0, _pad2: 0, _pad3: 0 };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'params', role: 'uniform', schema: ParticleRegion.schema },
            {
                id: 'walls',
                role: 'storage-rw',
                schema: ParticleWallsSchema,
                upload: 'never',
                count: 1,
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
