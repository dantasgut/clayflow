import { Entity } from '../../scene/contracts/Entity';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/**
 * Opções de configuração de um render target. `sizeFromCanvas` aplica
 * apenas a `CanvasRenderTarget` (faz a textura espelhar canvas dimensions).
 */
export interface RenderTargetOptions {
    /** Largura em pixels (ignorado se sizeFromCanvas=true). Default: 0 ou 1024. */
    width?: number;
    /** Altura em pixels. Default: 0 ou 1024. */
    height?: number;
    /** Formato do color attachment. Default: 'bgra8unorm' (canvas) ou 'rgba16float' (offscreen). */
    colorFormat?: GPUTextureFormat;
    /** Formato do depth-stencil attachment. Default: 'depth32float'. */
    depthFormat?: GPUTextureFormat;
    /** MSAA: 1 (sem antialiasing) ou 4. Default: 1. */
    sampleCount?: 1 | 4;
    /**
     * Quando true (default em CanvasRenderTarget), as dimensões espelham
     * `canvas.width × canvas.height × DPR`. Listener de resize ajusta automaticamente.
     */
    sizeFromCanvas?: boolean;
}

/** Dado de um `OffscreenRenderTarget` (as opções com os defaults aplicados). */
export interface OffscreenRenderTargetData {
    /** Largura em texels. */
    width: number;
    /** Altura em texels. */
    height: number;
    /** Formato da cor. */
    colorFormat: GPUTextureFormat;
    /** Formato da profundidade. */
    depthFormat: GPUTextureFormat;
    /** Amostras por pixel. */
    sampleCount: 1 | 4;
}

/** Dado de um `CanvasRenderTarget` (as opções com os defaults aplicados). */
export interface CanvasRenderTargetData extends OffscreenRenderTargetData {
    /** Tamanho segue o canvas. */
    sizeFromCanvas: boolean;
}

/**
 * Render target que renderiza diretamente no canvas swapchain. Usado
 * pelo PostFlow no fim do chain (último effect escreve em canvasView).
 * `sizeFromCanvas: true` por default — atualiza automaticamente em resize.
 */
export class CanvasRenderTarget extends Entity<CanvasRenderTargetData> implements Resource {
    state: ResourceState = ResourceState.Uninitialized;

    constructor(options: RenderTargetOptions = {}) {
        super();
        this.data = {
            width: options.width ?? 0,
            height: options.height ?? 0,
            colorFormat: options.colorFormat ?? 'bgra8unorm',
            depthFormat: options.depthFormat ?? 'depth32float',
            sampleCount: options.sampleCount ?? 1,
            sizeFromCanvas: options.sizeFromCanvas ?? true,
        };
    }

    /** Render target não declara descriptors GPU — gerenciado pelo flow consumidor. */
    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    /** Sem pipelines próprios. */
    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}

/**
 * Render target offscreen — texture independente do canvas swapchain.
 * Usado para passes intermediários (shadow maps, refraction texture,
 * mirror reflection) que serão sampled em passes posteriores.
 */
export class OffscreenRenderTarget extends Entity<OffscreenRenderTargetData> implements Resource {
    /** Identidade do alvo na cena (o World indexa pelo schema da classe). */
    static readonly schema = new StructSchema('OffscreenRenderTarget', { _unused: FieldType.u32 });

    state: ResourceState = ResourceState.Uninitialized;

    constructor(options: RenderTargetOptions) {
        super();
        this.data = {
            width: options.width ?? 1024,
            height: options.height ?? 1024,
            colorFormat: options.colorFormat ?? 'rgba16float',
            depthFormat: options.depthFormat ?? 'depth32float',
            sampleCount: options.sampleCount ?? 1,
        };
    }

    /**
     * A cor do alvo (`color`, spec 044): a textura em que uma vista (`View`) é apresentada, do tamanho e do formato
     * dados, lida depois como textura por quem a usa.
     */
    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'color',
                role: 'texture',
                textureShape: {
                    format: this.rawData.colorFormat,
                    width: this.rawData.width,
                    height: this.rawData.height,
                },
            },
        ];
    }

    /** Sem pipelines próprios. */
    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
