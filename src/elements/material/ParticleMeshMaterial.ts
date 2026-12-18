import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import type { Geometry } from '../geometry/Geometry';
import { ParticleMeshMaterialSchema } from './ParticleMeshMaterialSchema';
import { particleMeshBounds, particleMeshOf } from './shaders';
import { Material, type ParticleDraw, type ParticleOccluder } from './Material';

/** Dado de um `ParticleMeshMaterial` (layout de `ParticleMeshMaterial.schema`). */
export interface ParticleMeshMaterialData {
    /** Cor RGBA linear (multiplica a de cada partícula). */
    color: number[];
    /** Escala da malha: unidades de mundo por unidade do objeto (o atributo `size` da partícula, se positivo, vale no lugar). */
    radius: number;
    /** Rugosidade da superfície. */
    roughness: number;
    /** Metalicidade da superfície. */
    metallic: number;
    /** Raio da esfera que envolve a malha, em unidades do objeto (o recorte das partículas). */
    bound: number;
}

/** Opções do `ParticleMeshMaterial`. */
export interface ParticleMeshMaterialOptions extends Partial<
    Omit<ParticleMeshMaterialData, 'bound'>
> {
    /**
     * A malha copiada em cada partícula: uma geometria de triângulos indexada, inserida na cena por conta própria
     * (`world.insert(geometry)`, sem material nem `Transform`: ela só empresta os vértices).
     */
    readonly geometry: Geometry;
    /**
     * Raio da esfera que envolve a malha, em unidades do objeto. Padrão: o maior vértice de `geometry.data.vertices`
     * (ou 1, numa geometria cujos vértices a GPU produz).
     */
    readonly boundingRadius?: number;
}

/** O vértice mais distante da origem (8 floats por vértice: posição, normal, uv). */
function boundOf(geometry: Geometry): number {
    const vertices = geometry.data.vertices;
    if (!(vertices instanceof Float32Array)) return 1;
    let far = 0;
    for (let i = 0; i + 2 < vertices.length; i += 8)
        far = Math.max(far, Math.hypot(vertices[i]!, vertices[i + 1]!, vertices[i + 2]!));
    return far > 0 ? far : 1;
}

/**
 * Material de malhas (spec 047, T040) — cada partícula de um corpo (`ParticleSystem`, `FluidBody`, `SoftBody`) desenha
 * uma cópia de `geometry`, no centro da partícula, na escala `radius` (ou do atributo `size` dela) e girada em torno do
 * eixo y pelo atributo `rotation`: detritos, folhas, pedras. A superfície é a de uma malha comum — cor, rugosidade e
 * metalicidade sob a luz da cena, ou o grafo da `MaterialFunction` da mesma entidade. As cópias são instâncias de um
 * desenho indexado só, pela lista de partículas visíveis que a GPU monta a cada quadro. Só desenha corpos de partículas.
 */
export class ParticleMeshMaterial extends Material<ParticleMeshMaterialData> {
    /** StructSchema do material de malha das partículas. */
    static readonly schema = ParticleMeshMaterialSchema;
    /** A malha copiada em cada partícula. */
    readonly geometry: Geometry;
    private readonly draw: ParticleDraw;

    constructor(options: ParticleMeshMaterialOptions) {
        super();
        this.geometry = options.geometry;
        this.data = {
            color: options.color ?? [1, 1, 1, 1],
            radius: options.radius ?? 1,
            roughness: options.roughness ?? 0.5,
            metallic: options.metallic ?? 0,
            bound: options.boundingRadius ?? boundOf(options.geometry),
        };
        this.draw = {
            name: 'particle_mesh',
            schema: ParticleMeshMaterialSchema,
            shader: particleMeshOf,
            bounds: particleMeshBounds,
            materialFunction: true,
            transparent: false,
            geometry: options.geometry,
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'material',
                role: 'storage-ro',
                schema: ParticleMeshMaterial.schema,
                storage: 'pool',
            },
        ];
    }

    /** Sem desenho de malha de entidade: as cópias são das partículas. */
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

    /** A esfera que envolve a malha na escala do material. */
    override get particleOccluder(): ParticleOccluder {
        return { radius: this.data.radius * this.data.bound, color: this.data.color };
    }

    /** Num corpo de partículas: uma cópia da malha por partícula. */
    override get particleDraw(): ParticleDraw {
        return this.draw;
    }
}
