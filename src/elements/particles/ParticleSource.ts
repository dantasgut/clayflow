import { Entity } from '../../scene/contracts/Entity';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { EmitterShape } from './shapes/EmitterShape';
import { ParticleSourceRecordSchema } from './EmitterSchemas';
import type { ParticleSystem } from './ParticleSystem';
import type { FluidBody } from '../physics/bodies/FluidBody';

/** Opções de uma `ParticleSource`. */
export interface ParticleSourceOptions {
    /**
     * O sistema em que as partículas nascem — ou um corpo de fluido com reserva (`FluidBody({ capacity })`: a torneira,
     * spec 047, T027), em que nascem como partículas do solver dele.
     */
    readonly target: ParticleSystem | FluidBody;
    /** Partículas por segundo (padrão 100). */
    readonly rate?: number;
    /** A vida de cada partícula (s; padrão 2). */
    readonly lifetime?: number;
    /** A forma da emissão (ponto, esfera, cone); padrão, um ponto na origem. */
    readonly shape?: EmitterShape;
    /** A semente do sorteio da emissão na GPU (padrão 1). */
    readonly seed?: number;
    /** Uma rajada (spec 047, T026): `count` partículas juntas no instante `at` (s de tempo simulado da cena). */
    readonly burst?: ParticleBurst;
}

/** Uma rajada: quantas partículas e quando (no passo da física em que o tempo simulado chega a `at`). */
export interface ParticleBurst {
    readonly count: number;
    readonly at: number;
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
    /** A rajada, ou `undefined`. */
    burst: ParticleBurst | undefined;
    /** O registro da fonte: o anel do sistema alvo (`ParticleSourceRecord`). */
    record: { ring: { readonly body: ParticleSystem | FluidBody; readonly index: number }[] };
}

function checkedBurst(burst: ParticleBurst | undefined): ParticleBurst | undefined {
    if (burst === undefined) return undefined;
    if (!Number.isInteger(burst.count) || burst.count < 1)
        throw new RangeError(
            `ParticleSource: a rajada precisa de count inteiro ≥ 1 (recebeu ${burst.count}).`,
        );
    if (!(burst.at >= 0) || !Number.isFinite(burst.at))
        throw new RangeError(`ParticleSource: a rajada precisa de at ≥ 0 (recebeu ${burst.at}).`);
    return { count: burst.count, at: burst.at };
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
    /** O sistema (ou o fluido) em que as partículas nascem. */
    readonly target: ParticleSystem | FluidBody;

    constructor(options: ParticleSourceOptions) {
        super();
        if ('reserve' in options.target && options.target.reserve === 0)
            throw new RangeError(
                'ParticleSource: o fluido alvo precisa de reserva (FluidBody({ capacity }) maior que as partículas).',
            );
        this.target = options.target;
        this.data = {
            rate: options.rate ?? 100,
            lifetime: options.lifetime ?? 2.0,
            shape: options.shape,
            seed: options.seed ?? 1,
            burst: checkedBurst(options.burst),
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
