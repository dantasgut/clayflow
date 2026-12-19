import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { ParticleTrailMaterialSchema } from './ParticleTrailMaterialSchema';
import { particleTrailBounds, particleTrailOf } from './shaders';
import { Material, type ParticleDraw, type ParticleOccluder } from './Material';

/** Dado de um `ParticleTrailMaterial` (layout de `ParticleTrailMaterial.schema`). */
export interface ParticleTrailMaterialData {
    /** Cor RGBA linear (multiplica a de cada partícula). */
    color: number[];
    /** Meia-largura da fita na cabeça, em unidades de mundo (o atributo `size` da partícula, se positivo, vale no lugar). */
    radius: number;
    /** Duração do rastro (s de tempo simulado): o ponto mais velho da fita é onde a partícula estava há esse tempo. */
    duration: number;
    /** Emissão: a fita emite a cor vezes este valor (0: só reflete a luz da cena). */
    emission: number;
    /** Alcance do rastro para o recorte (m): o comprimento que a fita pode ter atrás da partícula. */
    reach: number;
}

/** Opções do `ParticleTrailMaterial`. */
export interface ParticleTrailMaterialOptions extends Partial<ParticleTrailMaterialData> {
    /** Pontos do histórico de cada partícula (a fita tem um trecho a menos): inteiro de 2 a 64. Padrão 16. */
    readonly points?: number;
}

/**
 * Material de rastros (spec 047, T041) — cada partícula de um corpo (`ParticleSystem`, `FluidBody`, `SoftBody`) arrasta
 * uma fita voltada à câmera pelos lugares onde esteve nos últimos `duration` segundos: faíscas, projéteis, riscos de
 * chuva. O histórico (`points` posições por partícula) é guardado na GPU de um quadro ao outro e atualizado a cada
 * quadro; a fita afina da largura `2 × radius` na cabeça até zero na ponta, tem a cor do material vezes a da partícula,
 * reflete a luz da cena e emite a cor vezes `emission`. A partícula que nasce começa sem rastro. Só desenha corpos de
 * partículas.
 */
export class ParticleTrailMaterial extends Material<ParticleTrailMaterialData> {
    /** StructSchema do material de rastro das partículas. */
    static readonly schema = ParticleTrailMaterialSchema;
    /** Pontos do histórico de cada partícula. */
    readonly points: number;
    private readonly draw: ParticleDraw;

    constructor(options: ParticleTrailMaterialOptions = {}) {
        super();
        const points = options.points ?? 16;
        if (!Number.isInteger(points) || points < 2 || points > 64)
            throw new RangeError(
                `ParticleTrailMaterial: points deve ser inteiro de 2 a 64 (recebeu ${points}).`,
            );
        this.points = points;
        this.data = {
            color: options.color ?? [1, 1, 1, 1],
            radius: options.radius ?? 0.02,
            duration: options.duration ?? 0.5,
            emission: options.emission ?? 0,
            reach: options.reach ?? 2,
        };
        // O rastro é quase sempre luz (faíscas): não projeta sombra por padrão.
        this.castsShadow = false;
        this.draw = {
            name: 'particle_trail',
            schema: ParticleTrailMaterialSchema,
            shader: particleTrailOf,
            bounds: particleTrailBounds,
            materialFunction: false,
            transparent: false,
            trail: { points, interval: () => this.data.duration / (points - 1) },
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'material',
                role: 'storage-ro',
                schema: ParticleTrailMaterial.schema,
                storage: 'pool',
            },
        ];
    }

    /** Sem desenho de malha: o rastro é das partículas. */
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

    /** A cabeça da fita: uma esfera da meia-largura (o rastro em si não projeta). */
    override get particleOccluder(): ParticleOccluder {
        return { radius: this.data.radius, color: this.data.color };
    }

    /** Num corpo de partículas: uma fita por partícula. */
    override get particleDraw(): ParticleDraw {
        return this.draw;
    }
}
