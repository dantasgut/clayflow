import { Entity } from '../../../scene/contracts/Entity';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { Resource } from '../../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import type { SceneContribution } from '../../../scene/shaders/WgslPoint';
import { lightVisibilityPoint } from '../../scene/points/lighting';
import { lightRayShadow } from './shaders';

/**
 * A sombra por raio no desenho da luz com sombra pedida que ficou sem a sombra do método dela (spec 042, T084): a
 * direcional, a pontual e a de foco acima do teto de vistas (ou sem mapa) e a de área acima do teto de canais. Sem dado
 * de GPU: leva a contribuição ao ponto `light_visibility` — um raio por ponto e por quadro a um ponto da fonte, a mesma
 * sombra que os acertos de raio dão a toda luz. Uma por cena; entra com a primeira luz nessa situação e sai sem
 * nenhuma (`rayShadowsByEvent`).
 */
export class RayShadow extends Entity<Record<string, never>> implements Resource {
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

    /** A sombra por raio em `light_visibility` (as luzes com a sombra do método delas ficam com 1 nela). */
    getSceneContributions(): readonly SceneContribution[] {
        return [{ point: lightVisibilityPoint, order: 2, pools: [], build: () => lightRayShadow }];
    }
}
