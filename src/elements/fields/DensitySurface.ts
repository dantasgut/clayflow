import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/** Opções de uma `DensitySurface`. */
export interface DensitySurfaceOptions {
    /** A densidade da superfície: ela passa onde |ψ|² do campo vale `level` (> 0). */
    readonly level: number;
    /** As medidas da caixa em que a superfície é procurada (m). */
    readonly size: readonly [number, number, number];
    /** O centro da caixa e a origem do campo (o ponto `x` = 0 da função). Padrão: a origem. */
    readonly center?: readonly [number, number, number];
}

/** Dado de uma `DensitySurface`. */
export interface DensitySurfaceData {
    level: number;
    size: number[];
    center: number[];
}

/**
 * A superfície de nível de um campo de densidade (spec 047, T104): na entidade de uma `DensityFieldFunction`, com a
 * função `material` da aparência, a superfície onde a densidade |ψ|² do campo vale `level` entra no campo dos fluidos
 * (`FluidField`) — a mesma grade de distância, a mesma malha e o mesmo material por raios da superfície da água, com a
 * densidade avaliada em cada voxel no lugar da soma das partículas. Segue o campo que muda no tempo. A resolução é a do
 * campo (meio espaçamento de partícula do `ParticlePhysics` da cena). Não muda depois de criada: para outra caixa ou
 * outro nível, troca-se o recurso na entidade.
 */
export class DensitySurface extends Entity<DensitySurfaceData> implements Resource {
    static readonly schema = new StructSchema('DensitySurface', {});

    state: ResourceState = ResourceState.Uninitialized;

    constructor(options: DensitySurfaceOptions) {
        super();
        if (!(Number.isFinite(options.level) && options.level > 0))
            throw new RangeError(`DensitySurface: level ${options.level} deve ser > 0.`);
        if (options.size.length !== 3 || !options.size.every((s) => Number.isFinite(s) && s > 0))
            throw new RangeError('DensitySurface: as medidas da caixa devem ser > 0.');
        const center = options.center ?? [0, 0, 0];
        if (center.length !== 3 || !center.every((c) => Number.isFinite(c)))
            throw new RangeError('DensitySurface: o centro deve ser finito.');
        this.data = { level: options.level, size: [...options.size], center: [...center] };
    }

    /** A densidade da superfície. */
    get level(): number {
        return this.rawData.level;
    }

    /** As medidas da caixa (m). */
    get size(): readonly number[] {
        return this.rawData.size;
    }

    /** O centro da caixa (m). */
    get center(): readonly number[] {
        return this.rawData.center;
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
