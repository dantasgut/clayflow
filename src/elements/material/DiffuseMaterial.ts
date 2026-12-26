import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { DiffuseMaterialSchema } from './DiffuseMaterialSchema';
import { Material, type ParticleOccluder } from './Material';

/** Dado de um `DiffuseMaterial` (layout de `DiffuseMaterial.schema`). */
export interface DiffuseMaterialData {
    /** Cor das gotículas de spray (RGBA linear). */
    spray_color: number[];
    /** Cor da espuma. */
    foam_color: number[];
    /** Cor das bolhas. */
    bubble_color: number[];
    /** Raios da mancha (m): spray, espuma, bolha; e o menor raio desenhado, em pixels. */
    radii: number[];
    /** A espessura óptica no centro da mancha de uma partícula: spray, espuma, bolha, —. */
    thickness: number[];
}

/** Opções do `DiffuseMaterial`. */
export interface DiffuseMaterialOptions {
    /** Cor das gotículas de spray (RGBA linear). Default [0,95, 0,97, 1, 1]. */
    readonly sprayColor?: readonly number[];
    /** Cor da espuma (RGBA linear). Default [0,95, 0,97, 1, 1]. */
    readonly foamColor?: readonly number[];
    /** Cor das bolhas (RGBA linear). Default [0,95, 0,97, 1, 1]. */
    readonly bubbleColor?: readonly number[];
    /**
     * Raio da mancha de uma partícula de spray (m): o punhado de gotas que ela vale. Da ordem de meio espaçamento das
     * partículas do fluido de origem. Default 0,015.
     */
    readonly sprayRadius?: number;
    /**
     * Raio da mancha de uma partícula de espuma (m): o punhado de bolhas que ela vale. Da ordem do espaçamento das
     * partículas do fluido de origem (ou de meia célula da água ampla). Default 0,03.
     */
    readonly foamRadius?: number;
    /** Raio da mancha de uma partícula de bolhas (m). Default 0,02. */
    readonly bubbleRadius?: number;
    /**
     * O menor raio desenhado, em pixels: longe, a mancha menor que isso é desenhada com este tamanho e com a espessura
     * menor na mesma proporção da área (a mesma quantidade de bolhas). Default 1.
     */
    readonly minPixels?: number;
    /**
     * A espessura óptica no centro da mancha de uma partícula de spray: a cobertura dela sozinha é 1 − exp(−espessura),
     * e as espessuras das manchas sobrepostas se somam. Default 0,05.
     */
    readonly sprayThickness?: number;
    /** A espessura óptica no centro da mancha de uma partícula de espuma nova (cai com a vida). Default 0,12. */
    readonly foamThickness?: number;
    /** A espessura óptica no centro da mancha de uma partícula de bolhas. Default 0,08. */
    readonly bubbleThickness?: number;
}

const positive = (v: number): number => (Number.isFinite(v) ? Math.max(0, v) : 0);

/** A cobertura média do disco de uma mancha de espessura central `tau`: a média de 1 − exp(−τ (1 − r²)²) no disco. */
function meanCoverage(tau: number): number {
    const steps = 32;
    let sum = 0;
    for (let i = 0; i < steps; i++) {
        // Anéis de área igual: r² uniforme.
        const r2 = (i + 0.5) / steps;
        sum += 1 - Math.exp(-tau * (1 - r2) * (1 - r2));
    }
    return sum / steps;
}

/**
 * Material das partículas secundárias de um fluido (spec 010): o borrifo, a espuma que se dissolve com a vida e as
 * bolhas — sobre a nuvem de pontos que o `DiffuseFlow` escreve (tipo e fração de vida por vértice). Cada partícula vale
 * por um punhado de bolhas ou de gotas e é desenhada por acúmulo (Ihmsen et al. 2012): uma mancha suave que soma
 * espessura óptica (`…Thickness` no centro, zero na borda de `…Radius`); a cobertura do pixel é 1 − exp(−soma) e a cor
 * é iluminada uma vez por pixel, como um meio branco difuso. Uma partícula sozinha quase não se vê; onde dezenas se
 * sobrepõem a espuma fecha o branco. O estágio `DiffuseDrawFlow` as desenha (não o desenho principal).
 */
export class DiffuseMaterial extends Material<DiffuseMaterialData> {
    /** StructSchema do material. */
    static readonly schema = DiffuseMaterialSchema;

    constructor(options: DiffuseMaterialOptions = {}) {
        super();
        this.data = {
            spray_color: [...(options.sprayColor ?? [0.95, 0.97, 1, 1])],
            foam_color: [...(options.foamColor ?? [0.95, 0.97, 1, 1])],
            bubble_color: [...(options.bubbleColor ?? [0.95, 0.97, 1, 1])],
            radii: [
                positive(options.sprayRadius ?? 0.015),
                positive(options.foamRadius ?? 0.03),
                positive(options.bubbleRadius ?? 0.02),
                positive(options.minPixels ?? 1),
            ],
            thickness: [
                positive(options.sprayThickness ?? 0.05),
                positive(options.foamThickness ?? 0.12),
                positive(options.bubbleThickness ?? 0.08),
                0,
            ],
        };
    }

    /** A nuvem de pontos: um ponto por partícula (as páginas de sombra a desenham como esferas, nunca como faces). */
    override get topology(): GPUPrimitiveTopology {
        return 'point-list';
    }

    /** Desenhado por acúmulo, pelo estágio das secundárias. */
    override get family(): string {
        return 'accumulated';
    }

    /**
     * A esfera de cada ponto para a sombra, por tipo, como o desenho (`diffuse_sprite.wgsl`): o disco da mancha com a
     * cobertura média dela (a de uma mancha sozinha; as sobrepostas se compõem na página); a espuma some com a vida.
     */
    override get particleOccluder(): ParticleOccluder {
        const [spray, foam, bubble] = this.data.radii as [number, number, number];
        const [sprayTau, foamTau, bubbleTau] = this.data.thickness as [number, number, number];
        return {
            radius: Math.max(spray, foam, bubble),
            color: this.data.foam_color,
            kinds: [
                { radius: spray, coverage: meanCoverage(sprayTau), fades: false },
                { radius: foam, coverage: meanCoverage(foamTau), fades: true },
                { radius: bubble, coverage: meanCoverage(bubbleTau), fades: false },
            ],
        };
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'material', role: 'storage-ro', schema: DiffuseMaterial.schema, storage: 'pool' },
        ];
    }

    /** Sem pipeline do desenho principal: o estágio das secundárias tem os dele (o acúmulo e a composição). */
    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
