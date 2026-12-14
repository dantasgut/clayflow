import { Entity } from '../../scene/contracts/Entity';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { EmitterShape } from './shapes/EmitterShape';
import { ParticleSourceRecordSchema } from './EmitterSchemas';
import type { ParticleSystem } from './ParticleSystem';

/** Opções de uma `ParticleSource`. */
export interface ParticleSourceOptions {
    /** O sistema em que as partículas nascem. */
    readonly target: ParticleSystem;
    /** Partículas por segundo (padrão 100). */
    readonly rate?: number;
    /** A vida de cada partícula (s; padrão 2). */
    readonly lifetime?: number;
    /** A forma da emissão (ponto, esfera, cone); padrão, um ponto na origem. */
    readonly shape?: EmitterShape;
    /** A semente do sorteio da emissão na GPU (padrão 1). */
    readonly seed?: number;
}

/** Dado de uma `ParticleSource`. */
export interface ParticleSourceData {
    /** Partículas por segundo. */
    rate: number;
    /** Vida de cada partícula (s). */
    lifetime: number;
    /** Forma de emissão. */
    shape: EmitterShape | undefined;
    /** Semente do sorteio da emissão na GPU. */
    seed: number;
    /** O registro da fonte: o anel do sistema alvo (`ParticleSourceRecord`). */
    record: { ring: { readonly body: ParticleSystem; readonly index: number }[] };
}

/**
 * Uma fonte de partículas (spec 047, T006): faz nascer `rate` partículas por segundo no sistema `target`
 * (`ParticleSystem`), contadas a cada passo da física pelo relógio da cena (a mesma sequência em qualquer taxa de
 * quadros). A partícula nasce pela forma (`shape`) ou por uma `EmitFunction` anexada à entidade da fonte, no espaço do
 * objeto da entidade (o `Transform`), e daí segue no mundo. Mudar a taxa, a vida, a forma ou a semente vale no passo
 * seguinte. Várias fontes podem apontar o mesmo sistema.
 */
export class ParticleSource<TData extends ParticleSourceData = ParticleSourceData>
    extends Entity<TData>
    implements Resource
{
    state: ResourceState = ResourceState.Uninitialized;
    /** O sistema em que as partículas nascem. */
    readonly target: ParticleSystem;

    constructor(options: ParticleSourceOptions) {
        super();
        this.target = options.target;
        this.data = {
            rate: options.rate ?? 100,
            lifetime: options.lifetime ?? 2.0,
            shape: options.shape,
            seed: options.seed ?? 1,
            record: { ring: [{ body: options.target, index: 0 }] },
        } as TData;
    }

    /** O registro da fonte: o slot do anel do sistema alvo, resolvido pela C2. */
    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'record',
                role: 'storage-ro',
                schema: ParticleSourceRecordSchema,
                storage: 'pool',
                upload: 'initial',
                count: 1,
                slotRefs: { ring: 'ref:ring' },
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
