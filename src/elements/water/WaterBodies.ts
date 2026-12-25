import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import { FieldType } from '../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/** Opções de `WaterBodies`. */
export interface WaterBodiesOptions {
    /** A densidade da água (kg/m³). Padrão 1000 (doce); a do mar é 1025. */
    readonly density?: number;
    /** O coeficiente de arrasto de forma (½ ρ Cd A v²). Padrão 1. */
    readonly drag?: number;
    /** A água em que os corpos boiam: o mar (`Ocean`) ou as águas rasas (`ShallowWater`) da cena. Padrão `'ocean'`. */
    readonly water?: 'ocean' | 'shallow';
}

/** Dado de `WaterBodies` (layout de `WaterBodies.schema`). */
export interface WaterBodiesData {
    gravity: [number, number, number, number];
    density: number;
    drag: number;
    _pad0: number;
    _pad1: number;
}

/**
 * Os corpos rígidos na água ampla (spec 050, US7): com este Resource na cena, cada corpo rígido com collider recebe da
 * água — o mar ou as águas rasas — o empuxo (o peso da água que desloca) e o arrasto (a correnteza o leva, a água o
 * freia), calculados na GPU pelo `WaterBodyFlow` e somados na reação dos corpos. Um por cena.
 */
export class WaterBodies extends Entity<WaterBodiesData> implements Resource {
    static readonly schema = new StructSchema(
        'WaterBodies',
        {
            gravity: FieldType.vec4f,
            density: FieldType.f32,
            drag: FieldType.f32,
            _pad0: FieldType.f32,
            _pad1: FieldType.f32,
        },
        { addressSpace: 'uniform' },
    );

    state: ResourceState = ResourceState.Uninitialized;

    /** A água em que os corpos boiam. */
    readonly water: 'ocean' | 'shallow';

    /** @throws RangeError densidade não positiva ou arrasto negativo. */
    constructor(options: WaterBodiesOptions = {}) {
        super();
        const density = options.density ?? 1000;
        const drag = options.drag ?? 1;
        if (!(density > 0))
            throw new RangeError(`WaterBodies: density ${density} tem de ser positiva.`);
        if (!(drag >= 0)) throw new RangeError(`WaterBodies: drag ${drag} não pode ser negativo.`);
        this.water = options.water ?? 'ocean';
        // A gravidade é escrita pelo estágio (a da cena).
        this.data = { gravity: [0, -9.81, 0, 0], density, drag, _pad0: 0, _pad1: 0 };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [{ id: 'params', role: 'uniform', schema: WaterBodies.schema }];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
