import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import { FieldType } from '../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/** Pontos por `WaterQuery`, no máximo. */
export const WATER_QUERY_POINTS = 16;

/** Opções de `WaterQuery`. */
export interface WaterQueryOptions {
    /** A água consultada: o mar (`Ocean`) ou as águas rasas (`ShallowWater`) da cena. Padrão `'ocean'`. */
    readonly water?: 'ocean' | 'shallow';
    /** Os pontos (x, y, z) no mundo: até 16. */
    readonly points: readonly (readonly [number, number, number])[];
}

/** Dado de `WaterQuery`: quantos pontos e os pontos (`p0` a `p15`, um `vec4f` cada: x, y, z, —). */
export type WaterQueryData = {
    count: number;
    _pad0: number;
    _pad1: number;
    _pad2: number;
} & Record<string, number | number[]>;

const POINT_FIELDS = Object.fromEntries(
    Array.from({ length: WATER_QUERY_POINTS }, (_, k) => [`p${k}`, FieldType.vec4f]),
);

const WordSchema = new StructSchema('WaterQueryWord', { value: FieldType.vec4f });

/**
 * A consulta da água num ponto (spec 050, US7): para cada ponto dado, a altura da superfície da água, a profundidade
 * do ponto abaixo dela (negativa acima da água) e a velocidade da correnteza ali, calculadas na GPU a cada quadro pelo
 * `WaterQueryFlow` e deixadas no descritor `results` (um `vec4f` por ponto: altura da superfície, profundidade do
 * ponto, velocidade em x, em z). Outros estágios leem dali; a aplicação lê de volta (`resources.read`).
 */
export class WaterQuery extends Entity<WaterQueryData> implements Resource {
    static readonly schema = new StructSchema(
        'WaterQuery',
        {
            count: FieldType.u32,
            _pad0: FieldType.u32,
            _pad1: FieldType.u32,
            _pad2: FieldType.u32,
            ...POINT_FIELDS,
        },
        { addressSpace: 'uniform' },
    );

    /** O schema de um resultado. */
    static readonly resultSchema = WordSchema;

    state: ResourceState = ResourceState.Uninitialized;

    /** A água consultada. */
    readonly water: 'ocean' | 'shallow';

    /** @throws RangeError sem pontos ou com mais de 16. */
    constructor(options: WaterQueryOptions) {
        super();
        if (options.points.length < 1 || options.points.length > WATER_QUERY_POINTS)
            throw new RangeError(
                `WaterQuery: ${options.points.length} pontos (de 1 a ${WATER_QUERY_POINTS}).`,
            );
        this.water = options.water ?? 'ocean';
        const points = Object.fromEntries(
            Array.from({ length: WATER_QUERY_POINTS }, (_, k) => {
                const p = options.points[k] ?? [0, 0, 0];
                return [`p${k}`, [p[0], p[1], p[2], 0]];
            }),
        );
        this.data = { count: options.points.length, _pad0: 0, _pad1: 0, _pad2: 0, ...points };
    }

    /** Quantos pontos a consulta tem. */
    get count(): number {
        return this.rawData.count;
    }

    /** Move o ponto `index` para `point`. */
    setPoint(index: number, point: readonly [number, number, number]): void {
        if (!Number.isInteger(index) || index < 0 || index >= this.rawData.count)
            throw new RangeError(
                `WaterQuery: ponto ${index} fora de 0 a ${this.rawData.count - 1}.`,
            );
        this.data[`p${index}`] = [point[0], point[1], point[2], 0];
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'params', role: 'uniform', schema: WaterQuery.schema },
            {
                id: 'results',
                role: 'storage-rw',
                schema: WordSchema,
                upload: 'never',
                count: WATER_QUERY_POINTS,
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
