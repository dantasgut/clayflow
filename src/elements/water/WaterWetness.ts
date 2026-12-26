import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import type { SceneContribution } from '../../scene/shaders/WgslPoint';
import { sceneWetnessPoint } from '../scene/points/media';
import { shallowWaterWetness } from './shaders';

/**
 * A margem molhada das águas rasas (spec 050): a contribuição delas ao molhado da cena (`scene_wetness`, o mesmo ponto
 * da água de partículas). O que fica debaixo da água e a faixa logo acima da linha dela — até onde a água sobe pela
 * capilaridade e pelo vaivém da correnteza — sai escuro e liso em qualquer material, pelo fechamento molhado do desenho.
 * Vai na entidade do corpo de águas rasas (`shallowWater` a põe).
 */
export class WaterWetness extends Entity<Record<string, never>> implements Resource {
    state: ResourceState = ResourceState.Uninitialized;

    constructor() {
        super();
        this.data = {};
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }

    getSceneContributions(): readonly SceneContribution[] {
        return this.contributions;
    }

    private readonly contributions: readonly SceneContribution[] = [
        { point: sceneWetnessPoint, order: 1, pools: [], build: () => shallowWaterWetness },
    ];
}
