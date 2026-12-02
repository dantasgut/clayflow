import { Entity } from '../../../scene/contracts/Entity';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { Resource } from '../../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import type { SceneContribution } from '../../../scene/shaders/WgslPoint';
import { ENVIRONMENT_BASE_SIZE, ENVIRONMENT_LIGHT_SIZE, environmentContributions } from './shaders';
import { EnvironmentMapSchema } from './schema';

/** Valores de um `EnvironmentMap`. */
export interface EnvironmentMapValues {
    /** Largura da imagem equirretangular (pixels; o dobro da altura numa panorâmica completa). */
    readonly width: number;
    /** Altura da imagem (pixels). */
    readonly height: number;
    /**
     * A radiância linear por pixel, RGBA em ordem de linhas (a primeira linha é o topo, o zênite), `width × height × 4`
     * valores — o que a aplicação decodificou do arquivo (HDR, PNG…): o motor não lê arquivos.
     */
    readonly pixels: Float32Array;
    /** Multiplica a radiância (a escala da imagem na da cena: com o sol a 100 000 lux, um HDR de céu em nits). Default 1. */
    readonly intensity?: number;
    /** Giro da imagem em volta do eixo vertical (rad). Default 0. */
    readonly yaw?: number;
    /** A imagem é também o fundo visível. Default `true`. */
    readonly background?: boolean;
}

/** Dado de um `EnvironmentMap` (layout de `EnvironmentMap.schema`). */
export interface EnvironmentMapData {
    intensity: number;
    yaw: number;
    background: number;
    /** O que devolve aos texels guardados o valor da imagem (1, ou o maior valor dela sobre o da meia precisão). */
    scale: number;
    /** A imagem em meia precisão (RGBA), conteúdo do descritor `image`. */
    image: Uint16Array;
    /**
     * 1 quando a imagem ilumina as superfícies (sem iluminação global na cena, spec 042); fora do uniforme, escrito só
     * quando muda.
     */
    ambient?: number;
    /** 1 quando a luz preparada (`light`) foi escrita pelo `EnvironmentFlow`; fora do uniforme. */
    prepared?: number;
}

/**
 * Imagem do mundo (spec 039 refeita): uma panorâmica equirretangular em volta da cena — o que a água, o vidro e os metais
 * refletem e o que os raios que escapam veem (contribuição a `scene_environment`) e, com `background`, o fundo visível
 * (`scene_background`). A textura (`rgba16float`, amostrada com filtro, repetida na horizontal) recebe os pixels da
 * aplicação uma vez, pela C2 (o conteúdo do descritor `image`, spec 039). Um `Sky` faz o mesmo papel calculado; numa cena, um dos dois.
 *
 * A imagem é também uma fonte de luz (spec 042): sem iluminação global na cena, ilumina as superfícies com a
 * irradiância e a radiância média em cones de várias aberturas, preparadas na GPU quando a imagem muda (`EnvironmentFlow`) —
 * a proporção entre o sol e o céu é a da imagem, sem sombra nítida. Com a iluminação global, a luz dela chega pelos
 * raios que escapam.
 */
export class EnvironmentMap extends Entity<EnvironmentMapData> implements Resource {
    static readonly schema = EnvironmentMapSchema;

    state: ResourceState = ResourceState.Uninitialized;

    /** Largura e altura da imagem. */
    readonly width: number;
    readonly height: number;
    /** Os pixels em meia precisão (RGBA16F), prontos para a textura. */
    readonly halfPixels: Uint16Array;

    constructor(values: EnvironmentMapValues) {
        super();
        const { width, height, pixels } = values;
        if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
            throw new RangeError(`EnvironmentMap: tamanho ${width} × ${height} inválido.`);
        if (pixels.length !== width * height * 4)
            throw new RangeError(
                `EnvironmentMap: ${pixels.length} valores para ${width} × ${height} × 4 (RGBA).`,
            );
        this.width = width;
        this.height = height;
        // A imagem acima da meia precisão (o sol de um HDR) guardada dividida pela escala: a energia fica inteira.
        let peak = 0;
        for (let i = 0; i < pixels.length; i++) {
            const value = pixels[i]!;
            if (i % 4 !== 3 && Number.isFinite(value) && value > peak) peak = value;
        }
        const scale = Math.max(1, peak / HALF_MAX);
        this.halfPixels = toHalf(pixels, 1 / scale);
        this.data = {
            intensity: values.intensity ?? 1,
            yaw: values.yaw ?? 0,
            background: values.background === false ? 0 : 1,
            scale,
            // A imagem em meia precisão: a C2 a envia à textura na alocação (spec 039).
            image: this.halfPixels,
            ambient: 0,
            prepared: 0,
        };
    }

    /**
     * Liga ou desliga a luz da imagem nas superfícies (os estágios padrão: ligada sem iluminação global). Escrito só
     * quando muda.
     */
    setAmbient(on: boolean): void {
        const ambient = on ? 1 : 0;
        if ((this.rawData.ambient ?? 0) !== ambient) this.data.ambient = ambient;
    }

    /** Marca a luz preparada como escrita (o `EnvironmentFlow`). Escrito só quando muda. */
    setPrepared(on: boolean): void {
        const prepared = on ? 1 : 0;
        if ((this.rawData.prepared ?? 0) !== prepared) this.data.prepared = prepared;
    }

    /** Se a imagem ilumina as superfícies. */
    get lightsSurfaces(): boolean {
        return this.rawData.ambient === 1;
    }

    /** O conteúdo da imagem (meia precisão) que está no descritor `image`. */
    get image(): Uint16Array {
        return this.rawData.image;
    }

    /** Se a luz preparada foi escrita. */
    get prepared(): boolean {
        return this.rawData.prepared === 1;
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'params', role: 'uniform', schema: EnvironmentMap.schema },
            {
                id: 'image',
                role: 'storage-texture',
                textureShape: {
                    format: 'rgba16float',
                    width: this.width,
                    height: this.height,
                    access: 'write-only',
                },
            },
            // A luz preparada (spec 042): a imagem reduzida e as faixas da radiância filtrada e da irradiância,
            // alocadas quando a imagem ilumina as superfícies.
            {
                id: 'base',
                role: 'storage-texture',
                allocation: 'onDemand',
                textureShape: {
                    format: 'rgba16float',
                    width: ENVIRONMENT_BASE_SIZE[0],
                    height: ENVIRONMENT_BASE_SIZE[1],
                    access: 'write-only',
                },
            },
            {
                id: 'light',
                role: 'storage-texture',
                allocation: 'onDemand',
                textureShape: {
                    format: 'rgba16float',
                    width: ENVIRONMENT_LIGHT_SIZE[0],
                    height: ENVIRONMENT_LIGHT_SIZE[1],
                    access: 'write-only',
                },
            },
            {
                id: 'sampler',
                role: 'sampler',
                samplerShape: {
                    magFilter: 'linear',
                    minFilter: 'linear',
                    addressModeU: 'repeat',
                    addressModeV: 'clamp-to-edge',
                },
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }

    /** O ambiente dos raios, com `background` o fundo visível e, iluminando as superfícies, a luz da imagem. */
    getSceneContributions(): readonly SceneContribution[] {
        return this.contributions;
    }

    private readonly contributions = environmentContributions(
        () => this.rawData.background === 1,
        () => this.rawData.ambient === 1 && this.rawData.prepared === 1,
    );
}

/** O maior valor finito da meia precisão. */
const HALF_MAX = 65504;

/** Meia precisão IEEE (round-to-nearest) de cada valor vezes `gain`. */
function toHalf(values: Float32Array, gain: number): Uint16Array {
    const out = new Uint16Array(values.length);
    const f = new Float32Array(1);
    const u = new Uint32Array(f.buffer);
    for (let i = 0; i < values.length; i++) {
        f[0] = Number.isFinite(values[i]!)
            ? Math.min(Math.max(values[i]! * gain, -HALF_MAX), HALF_MAX)
            : 0;
        const x = u[0]!;
        const sign = (x >>> 16) & 0x8000;
        const exp = ((x >>> 23) & 0xff) - 127 + 15;
        const mant = x & 0x7fffff;
        if (exp <= 0) {
            // Subnormal (ou zero).
            out[i] = exp < -10 ? sign : sign | ((mant | 0x800000) >> (1 - exp + 13));
        } else {
            const rounded = (exp << 10) + ((mant + 0x1000) >> 13);
            out[i] = sign | Math.min(rounded, 0x7bff);
        }
    }
    return out;
}
