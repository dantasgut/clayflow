import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { Transform } from '../scene/Transform';
import type { AttributeChannels } from './AttributeChannels';
import { VertexAttributesSchema } from './VertexAttributesSchema';

/** Opções de `InstanceRange`. */
export interface InstanceRangeOptions {
    /** Instâncias no máximo (a faixa tem esse tamanho; as que o grafo não usa ficam de escala zero). */
    readonly capacity: number;
    /**
     * O `Transform` da entidade dona do grafo: o pai das instâncias. A matriz de mundo de cada instância é a do dono
     * composta com a local dela (a hierarquia de `Transform`, por níveis), então o dono pode se mover, girar e escalar.
     */
    readonly owner: Transform;
    /**
     * Os atributos por instância que chegam ao material (spec 049): os canais de `attributeChannels(...)`, os mesmos dados
     * ao nó de saída (`instancesOutput(peças, canais)`) e ao material (`canais.input(nome)`). Sem eles, a peça não tem
     * atributos por instância.
     */
    readonly attributes?: AttributeChannels;
}

/**
 * As instâncias de uma peça do grafo de geometria (spec 049, US3): a entidade da peça (geometria, material e
 * `Transform`) ganha uma **faixa de `capacity` instâncias** no pool `Transform` e no pool `WorldTransform` — a
 * alocação em lote de sempre (`count: N` em pool, faixa adicional da entidade). O grafo escreve a intenção (posição,
 * rotação e escala locais ao dono) nos slots que cabem às cópias vivas e escala zero nos outros; o estágio de
 * transformação compõe a matriz de mundo de cada instância com a do dono, como a de um filho na hierarquia. Daí em
 * diante cada instância é uma instância comum do desenho, da sombra e dos raios — com o descarte por cópia —, e a
 * instância de escala zero (extensão nula) não aparece em nenhum deles.
 *
 * O `Transform` próprio da peça fica onde está (a peça não se desenha uma vez a mais: ela só tem instâncias).
 */
export class InstanceRange
    extends Entity<Record<string, Record<string, ArrayLike<number>>>>
    implements Resource
{
    state: ResourceState = ResourceState.Uninitialized;

    constructor(readonly options: InstanceRangeOptions) {
        super();
        if (!Number.isInteger(options.capacity) || options.capacity < 1)
            throw new RangeError(
                `InstanceRange: capacity ${options.capacity} inválido (inteiro ≥ 1).`,
            );
        // O dado inicial das instâncias: escala zero (nulas) até o grafo escrever as cópias (por campo, como `count > 1`).
        const n = options.capacity;
        const rotation = new Float32Array(n * 4);
        for (let i = 0; i < n; i++) rotation[i * 4 + 3] = 1;
        this.data = {
            transform: {
                position: new Float32Array(n * 4),
                rotation,
                scale: new Float32Array(n * 4),
                block: new Int32Array(n * 4),
            },
        };
    }

    /** Instâncias no máximo. */
    get capacity(): number {
        return this.options.capacity;
    }

    getDescriptors(): readonly GPUDescriptor[] {
        const count = this.options.capacity;
        const range = { storage: 'pool', count, secondary: true } as const;
        return [
            // A intenção de cada instância (escrita pelo grafo: a posse da GPU, como a pose dos corpos rígidos).
            {
                id: 'transform',
                role: 'storage-ro',
                schema: Transform.schema,
                // A CPU manda só o estado inicial (nulas); depois o grafo é o dono do dado (posse da GPU).
                upload: 'initial',
                ...range,
            },
            // A matriz de mundo de cada instância (composta pelo estágio de transformação) e a inversa, sob demanda.
            {
                id: 'world',
                role: 'storage-rw',
                schema: Transform.worldSchema,
                upload: 'never',
                history: { depth: 2 },
                ...range,
            },
            // Os atributos de cada instância (oito números), escritos pelo grafo, lidos pelo vértice do desenho.
            ...(this.options.attributes === undefined
                ? []
                : [
                      {
                          id: 'attributes',
                          role: 'storage-rw' as const,
                          schema: VertexAttributesSchema,
                          upload: 'never' as const,
                          ...range,
                      },
                  ]),
            {
                id: 'worldInverse',
                role: 'storage-rw',
                schema: Transform.worldInverseSchema,
                upload: 'never',
                allocation: 'onDemand',
                ...range,
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
