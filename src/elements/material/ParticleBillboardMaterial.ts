import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { ParticleBillboardMaterialSchema } from './ParticleBillboardMaterialSchema';
import { particleBillboardBounds, particleBillboardOf } from './shaders';
import { Material, type ParticleDraw, type ParticleOccluder } from './Material';

/** Dado de um `ParticleBillboardMaterial` (layout de `ParticleBillboardMaterial.schema`). */
export interface ParticleBillboardMaterialData {
    /** Cor RGBA linear (multiplica a de cada partícula). */
    color: number[];
    /** Meia-altura do cartão, em unidades de mundo (o atributo `size` da partícula, se positivo, vale no lugar). */
    radius: number;
    /** Largura sobre altura. */
    aspect: number;
    /** Rugosidade da superfície do cartão. */
    roughness: number;
    /** Opacidade abaixo da qual o pixel não é desenhado (o recorte de uma imagem com transparência). */
    cutoff: number;
}

/** O desenho do cartão num corpo de partículas (o material transparente o reusa com a mistura). */
export const BILLBOARD_DRAW: ParticleDraw = {
    name: 'particle_billboard',
    schema: ParticleBillboardMaterialSchema,
    shader: particleBillboardOf,
    bounds: particleBillboardBounds,
    materialFunction: true,
    transparent: false,
};

/**
 * Material de cartões (spec 047, T037) — cada partícula de um corpo (`ParticleSystem`, `FluidBody`, `SoftBody`) vira um
 * retângulo voltado à câmera, de meia-altura `radius` e largura `aspect` vezes a altura, girado pelo atributo
 * `rotation` da partícula e iluminado pela luz da cena como uma superfície plana de frente para quem vê. Sem mais nada,
 * o cartão tem a cor do material vezes a da partícula; com uma `MaterialFunction` na mesma entidade, a aparência é a do
 * grafo dela, avaliado em cada pixel com o uv do cartão (uma imagem, um padrão, uma emissão) — a opacidade que ele
 * devolve abaixo de `cutoff` recorta o cartão. Só desenha corpos de partículas (numa malha, nada é desenhado).
 */
export class ParticleBillboardMaterial extends Material<ParticleBillboardMaterialData> {
    /** StructSchema do material de cartão. */
    static readonly schema = ParticleBillboardMaterialSchema;

    constructor(values: Partial<ParticleBillboardMaterialData> = {}) {
        super();
        this.data = {
            color: values.color ?? [1, 1, 1, 1],
            radius: values.radius ?? 0.05,
            aspect: values.aspect ?? 1,
            roughness: values.roughness ?? 0.5,
            cutoff: values.cutoff ?? 0.5,
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'material',
                role: 'storage-ro',
                schema: ParticleBillboardMaterial.schema,
                storage: 'pool',
            },
        ];
    }

    /** Sem desenho de malha: o cartão é das partículas. */
    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }

    /** Desenha corpos de partículas. */
    override get drawsParticles(): boolean {
        return true;
    }

    /** A família dos pontos: o estágio dos corpos de partículas o desenha. */
    override get family(): string {
        return 'points';
    }

    /** A esfera de mesma área de frente que o cartão (o raio da meia-altura vezes a raiz da razão). */
    override get particleOccluder(): ParticleOccluder | undefined {
        return {
            radius: this.data.radius * Math.sqrt(Math.max(this.data.aspect, 0)),
            color: this.data.color,
        };
    }

    /** Num corpo de partículas: um cartão por partícula. */
    override get particleDraw(): ParticleDraw {
        return BILLBOARD_DRAW;
    }

    /** O cartão projeta sombra como o sprite (a topologia de pontos não vem de um descritor de pipeline). */
    override get topology(): GPUPrimitiveTopology {
        return 'point-list';
    }
}
