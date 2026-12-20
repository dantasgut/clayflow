import type { AttributeType } from '../../scene/graph/AttributeLayout';
import { graphArgument, type GraphArgument } from '../../scene/graph/NodeGraph';
import { VERTEX_ATTRIBUTE_FLOATS } from './VertexAttributesSchema';

// Os atributos por vértice que a geometria de um grafo leva até o material (spec 049, D6): oito números por vértice,
// num pool lido pelo desenho (o molde da geometria diferencial das superfícies), interpolados até o fragmento.

/** Um atributo por ponto levado ao material. */
export interface ChannelAttribute {
    readonly name: string;
    readonly type: AttributeType;
}

/** Onde um atributo fica nos oito números: o `vec4f` (0 ou 1), o primeiro componente e quantos ocupa. */
export interface AttributeChannel extends ChannelAttribute {
    readonly half: 0 | 1;
    readonly first: number;
    readonly size: 1 | 3;
}

/**
 * Os canais dos atributos de uma geometria de grafo: a mesma declaração vai para a geometria
 * (`GraphGeometry({ attributes })`), para a saída do grafo (`meshOutput(canais)`) e dá o nó que lê cada atributo no
 * material (`input`).
 */
export interface AttributeChannels {
    readonly list: readonly AttributeChannel[];
    /**
     * O nó de entrada do grafo de material que lê o atributo `name` interpolado no ponto, na saída de nome `name` (um
     * número; um vetor para `vec3f` e `color`; verdadeiro ou falso e inteiros chegam como número). Zero nos acertos dos
     * raios.
     * @throws RangeError se o atributo não está nos canais.
     */
    input(name: string): GraphArgument;
}

const COMPONENTS = 'xyzw';

/**
 * Declara os atributos por ponto que uma geometria de grafo leva até o material, na ordem dada. Um número, um inteiro
 * ou um verdadeiro ou falso ocupa um dos oito números; um vetor ou uma cor, três seguidos no mesmo `vec4f`.
 *
 * @throws RangeError com nome repetido, ou se os atributos não cabem nos oito números.
 */
export function attributeChannels(attributes: readonly ChannelAttribute[]): AttributeChannels {
    const used = [0, 0];
    const list: AttributeChannel[] = [];
    for (const a of attributes) {
        if (list.some((x) => x.name === a.name))
            throw new RangeError(`attributeChannels: o atributo '${a.name}' aparece duas vezes.`);
        const size = a.type === 'vec3f' || a.type === 'color' ? 3 : 1;
        const half = used.findIndex((n) => n + size <= 4);
        if (half < 0)
            throw new RangeError(
                `attributeChannels: '${a.name}' não cabe — só ${VERTEX_ATTRIBUTE_FLOATS} números por vértice chegam ao material (um vetor ocupa três seguidos).`,
            );
        list.push({ ...a, half: half as 0 | 1, first: used[half]!, size });
        used[half]! += size;
    }
    const frozen = Object.freeze(list.map((c) => Object.freeze(c)));
    return Object.freeze({
        list: frozen,
        input: (name: string): GraphArgument => {
            const c = frozen.find((x) => x.name === name);
            if (c === undefined)
                throw new RangeError(
                    `attributeChannels: o atributo '${name}' não está nos canais (${frozen.map((x) => x.name).join(', ')}).`,
                );
            return graphArgument(
                's',
                { [c.name]: c.size === 3 ? 'vec3f' : 'f32' },
                { [c.name]: `attributes${c.half}.${COMPONENTS.slice(c.first, c.first + c.size)}` },
            );
        },
    });
}
