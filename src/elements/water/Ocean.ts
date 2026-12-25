import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import { FieldType } from '../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/** Lado das cascatas do mar (N × N ondas cada). */
export const OCEAN_SIZE = 256;
/** Cascatas no máximo. */
export const OCEAN_MAX_CASCADES = 4;

/** Opções de um `Ocean`. Unidades do SI. */
export interface OceanOptions {
    /** A velocidade do vento a 10 m da água (m/s). Padrão 8. */
    readonly wind?: number;
    /** A direção para onde o vento sopra, no plano (x, z). Padrão (1, 0). */
    readonly direction?: readonly [number, number];
    /** A pista: a distância em que o vento age sobre a água (m). Padrão 200 000. */
    readonly fetch?: number;
    /** A profundidade ao largo (m). Padrão 500. */
    readonly depth?: number;
    /** O nível da água em repouso (m). Padrão 0. */
    readonly level?: number;
    /** O deslocamento horizontal das ondas (0 = só a altura; 1 = o da teoria; cristas agudas). Padrão 1. */
    readonly choppiness?: number;
    /** A semente das fases. Padrão 0. */
    readonly seed?: number;
    /** O período de repetição do mar no tempo (s). Padrão 1 000. */
    readonly repeat?: number;
    /**
     * O lado de repetição de cada cascata (m), do maior ao menor — de 1 a 4. Padrão [4096, 419, 43, 4,4]: ondas de
     * centímetros a centenas de metros, com lados que não são múltiplos uns dos outros (o desenho do conjunto não se
     * repete) e o maior além do que se vê de uma vez de 2 km de altura.
     */
    readonly lengths?: readonly number[];
}

/** Dado de um `Ocean` (layout de `Ocean.schema`). */
export interface OceanData {
    wind: number;
    fetch: number;
    depth: number;
    level: number;
    direction: [number, number];
    choppiness: number;
    repeat: number;
    lengths: [number, number, number, number];
    seed: number;
    cascades: number;
    size: number;
    _pad: number;
}

/** Uma amostra das ondas de uma cascata: dois `vec4f` (o deslocamento e a derivada cruzada; as inclinações e as derivadas). */
const OceanWaveSchema = new StructSchema('OceanWave', { value: FieldType.vec4f });

/**
 * O mar por espectro (spec 050, US3): uma superfície de água ampla descrita pelo vento que sopra sobre ela — a
 * velocidade, a direção, a pista — e pela profundidade. O `OceanFlow` calcula as ondas na GPU a cada quadro (a soma de
 * todas as ondas do espectro de vento, por transformada de Fourier, em cascatas) e as deixa no descritor `waves`: por
 * cascata, N × N amostras de dois `vec4f` — (deslocamento x, altura, deslocamento z, ∂Dx/∂z) e (inclinação x,
 * inclinação z, ∂Dx/∂x, ∂Dz/∂z) — e, depois das cascatas, a pirâmide de médias de cada uma (o nível l com as ondas
 * maiores que 2^l amostras). Quem desenha, colide ou consulta a água lê dali (`oceanSample`). O mar é função do
 * tempo e dos parâmetros: os mesmos valores dão a mesma superfície. Um por cena.
 */
export class Ocean extends Entity<OceanData> implements Resource {
    /** Os parâmetros do mar (uniform). */
    static readonly schema = new StructSchema(
        'Ocean',
        {
            wind: FieldType.f32,
            fetch: FieldType.f32,
            depth: FieldType.f32,
            level: FieldType.f32,
            direction: FieldType.vec2f,
            choppiness: FieldType.f32,
            repeat: FieldType.f32,
            lengths: FieldType.vec4f,
            seed: FieldType.u32,
            cascades: FieldType.u32,
            size: FieldType.u32,
            _pad: FieldType.u32,
        },
        { addressSpace: 'uniform' },
    );

    /** O schema de um `vec4f` das ondas. */
    static readonly waveSchema = OceanWaveSchema;

    state: ResourceState = ResourceState.Uninitialized;

    /**
     * @throws RangeError vento, pista, profundidade ou período não positivos; direção nula; cascatas fora de 1 a 4 ou
     * com lados não decrescentes.
     */
    constructor(options: OceanOptions = {}) {
        super();
        const lengths = [...(options.lengths ?? [4096, 419, 43, 4.4])];
        const positive = (name: string, value: number): number => {
            if (!(value > 0) || !Number.isFinite(value))
                throw new RangeError(`Ocean: ${name} ${value} tem de ser positivo.`);
            return value;
        };
        if (lengths.length < 1 || lengths.length > OCEAN_MAX_CASCADES)
            throw new RangeError(
                `Ocean: ${lengths.length} cascatas (de 1 a ${OCEAN_MAX_CASCADES}).`,
            );
        lengths.forEach((length, k) => {
            positive(`lengths[${k}]`, length);
            if (k > 0 && length >= lengths[k - 1]!)
                throw new RangeError('Ocean: os lados das cascatas têm de diminuir.');
        });
        const direction = options.direction ?? [1, 0];
        const norm = Math.hypot(direction[0], direction[1]);
        if (!(norm > 0)) throw new RangeError('Ocean: a direção do vento é nula.');
        const padded = [...lengths, 1, 1, 1].slice(0, 4) as [number, number, number, number];
        this.data = {
            wind: positive('wind', options.wind ?? 8),
            fetch: positive('fetch', options.fetch ?? 200_000),
            depth: positive('depth', options.depth ?? 500),
            level: options.level ?? 0,
            direction: [direction[0] / norm, direction[1] / norm],
            choppiness: Math.max(0, options.choppiness ?? 1),
            repeat: positive('repeat', options.repeat ?? 1000),
            lengths: padded,
            seed: (options.seed ?? 0) >>> 0,
            cascades: lengths.length,
            size: OCEAN_SIZE,
            _pad: 0,
        };
    }

    /** As cascatas do mar. */
    get cascades(): number {
        return this.rawData.cascades;
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'params', role: 'uniform', schema: Ocean.schema },
            {
                id: 'waves',
                role: 'storage-rw',
                schema: Ocean.waveSchema,
                upload: 'never',
                // As cascatas e, depois delas, a pirâmide de médias de cada uma ((N² − 1) / 3 amostras).
                count:
                    2
                    * OCEAN_MAX_CASCADES
                    * (OCEAN_SIZE * OCEAN_SIZE + (OCEAN_SIZE * OCEAN_SIZE - 1) / 3),
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
