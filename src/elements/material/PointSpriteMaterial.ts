import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { PointSpriteMaterialSchema } from './PointSpriteMaterialSchema';
import { particleSpriteOf, pointSprite, pointSpriteBounds } from './shaders';
import { PARAMS_LOBES } from './pbr/lobes';
import {
    Material,
    type ParticleDraw,
    type ParticleEmitter,
    type ParticleOccluder,
} from './Material';

/** Dado de um `PointSpriteMaterial` (layout de `PointSpriteMaterial.schema`). */
export interface PointSpriteMaterialData {
    /** Cor RGBA linear. */
    color: number[];
    /** Raio. */
    radius: number;
    /** A intensidade da luz que cada partícula emite (0: não emite). */
    emission: number;
    /** De onde vem a cor da emissão: 0 a cor da partícula, 1 o corpo negro à temperatura dela. */
    emissionFrom: number;
    /** Preenchimento do layout. */
    _pad2: number;
}

const SPRITE_DRAW: ParticleDraw = {
    name: 'particle_sprite',
    schema: PointSpriteMaterialSchema,
    shader: particleSpriteOf,
    bounds: pointSpriteBounds,
    materialFunction: false,
    transparent: false,
};

/**
 * Material de sprites — cada partícula de um corpo (`FluidBody`, `SoftBody`) ou cada vértice de uma geometria vira um
 * quad virado para a câmera de raio `radius` (unidades de mundo), desenhado como esfera iluminada (topologia
 * `point-list`). Com `emission`, cada partícula de um corpo de partículas emite luz e ilumina a cena (spec 047, US4).
 */
export class PointSpriteMaterial extends Material<PointSpriteMaterialData> {
    /** StructSchema do PointSpriteMaterial (cor + raio), struct WGSL próprio (spec 008). */
    static readonly schema = PointSpriteMaterialSchema;

    constructor(values: Partial<PointSpriteMaterialData> = {}) {
        super();
        this.data = {
            color: values.color ?? [1, 1, 1, 1],
            radius: values.radius ?? 0.05,
            emission: values.emission ?? 0,
            emissionFrom: values.emissionFrom ?? 0,
            _pad2: 0,
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'material',
                role: 'storage-ro',
                schema: PointSpriteMaterial.schema,
                storage: 'pool',
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [
            {
                id: 'pipeline_pointsprite',
                // Lobos do fechamento deste desenho (spec 011): o avaliador é especializado só com eles.
                constants: { CLOSURE_LOBES: PARAMS_LOBES },
                role: 'render',
                shader: pointSprite,
                entryPoints: ['vs_main', 'fs_main'],
                family: 'points',
                topology: 'point-list',
            },
        ];
    }

    /** Desenha corpos de partículas. */
    override get drawsParticles(): boolean {
        return true;
    }

    /** A esfera do sprite. */
    override get particleOccluder(): ParticleOccluder {
        return { radius: this.data.radius, color: this.data.color };
    }

    /**
     * A luz de cada partícula (spec 047, US4): com `emission` > 0 — a intensidade vezes a cor da partícula
     * (`emissionFrom` 0) ou vezes o corpo negro à temperatura dela (`emissionFrom` 1, o atributo `temperature`).
     */
    override get particleEmitter(): ParticleEmitter | undefined {
        const d = this.rawData;
        if (!(d.emission > 0)) return undefined;
        return { intensity: d.emission, from: d.emissionFrom > 0.5 ? 'temperature' : 'color' };
    }

    /** Num corpo de partículas: uma esfera impostora por partícula. */
    override get particleDraw(): ParticleDraw {
        return SPRITE_DRAW;
    }
}
