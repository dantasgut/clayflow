import { defineSetNode, type SetNodeDefinition } from '../../scene/graph/SetNode';
import { bindPoints } from '../../scene/shaders/bindPoints';
import { attributeBuffer } from '../nodes/set/attributeShaders';
import { cellHeightReader } from '../nodes/set/cells';
import { CELLS } from '../nodes/set/schemas';
import { cellsMeshHeight, setResources as R } from '../nodes/set/shaders';
import { terrainLevels as T } from './shaders';
import { SetNodeKernels } from '../nodes/set/SetNodeKernels';
import { SurfaceCollider } from '../physics/colliders/SurfaceCollider';

// O colisor do terreno (spec 050, FR-005): um colisor de superfície de níveis de altura, com os dados do campo em grade
// do grafo que desenha o relevo — corpos rígidos, fluidos e corpos moles colidem com a mesma forma que se vê, pela
// fronteira comum dos colisores. O nó `terrainColliderOutput` do grafo grava o campo do colisor na GPU.

/** Opções de um `TerrainCollider`. */
export interface TerrainColliderOptions {
    /** Amostras por lado de cada nível (as do campo em grade: células + 1). */
    readonly samples: number;
    /** Níveis do campo. */
    readonly levels: number;
    /** Folga de contato (m). Padrão 0. */
    readonly margin?: number;
}

/**
 * Colisor de um terreno em níveis (spec 050): as alturas do campo em grade de vários níveis que o grafo do terreno
 * calcula, na mesma entidade. Unilateral e parado (o terreno não é empurrado); a forma é a da malha desenhada, com a
 * mesma transição entre níveis.
 */
export class TerrainCollider extends SurfaceCollider {
    constructor(options: TerrainColliderOptions) {
        super({
            mode: 'levels',
            resolution: [options.samples, options.levels],
            ...(options.margin === undefined ? {} : { margin: options.margin }),
        });
    }
}

const outputs = new Map<string, SetNodeDefinition>();

/**
 * `terrainColliderOutput(altura)`: grava nos níveis do `TerrainCollider` da entidade dona do grafo as alturas do campo em
 * grade (o atributo por célula `height`) e a grade de cada nível. O estágio dos colisores os leva ao campo do colisor
 * antes da física do quadro seguinte (o relevo não muda no tempo: só os níveis mudam de lugar com a vista). Sem
 * `TerrainCollider` na entidade, ou enquanto os níveis dele não estão alocados, não grava nada (o grafo é refeito
 * quando ele aparece).
 */
export function terrainColliderOutput(height = 'height'): SetNodeDefinition {
    const known = outputs.get(height);
    if (known !== undefined) return known;
    const node = defineSetNode({
        name: `terrain.collider.${height}`,
        inputs: { cells: CELLS },
        attributes: { reads: [{ name: height, domain: 'cell' }] },
        create: (c) => {
            const k = new SetNodeKernels(c, T.schema);
            const collider = c.resources.find(
                (r): r is TerrainCollider => r instanceof TerrainCollider,
            );
            const target =
                collider === undefined ? undefined : c.work.resources.bufferOf(collider, 'levels');
            const attributes = c.attributes('input', 'cells', 'cell');
            const schema = c.layout.schema('cell');
            const levels = c.input('cells', 'grid').capacity;
            const samples = Math.round(Math.sqrt(c.input('cells', 'cells').capacity / levels));
            const ready =
                collider !== undefined
                && target !== undefined
                && target.subkind !== 'staging'
                && attributes !== undefined
                && schema !== undefined
                && collider.data.nx === samples
                && collider.data.ny === levels;
            if (ready)
                k.kernel(
                    'levels',
                    bindPoints(
                        T.levels,
                        new Map([[cellsMeshHeight, cellHeightReader(c.layout, height)]]),
                    ),
                    'terrain_levels_main',
                    [
                        [T.params, k.params],
                        [T.out, target],
                        [R.cellGridIn, c.input('cells', 'grid').buffer],
                        [attributeBuffer(schema, 'cell', 'in'), attributes.buffer],
                    ],
                );
            return {
                update: () => {
                    k.write({ samples, levels });
                },
                record: (frame) => {
                    if (ready)
                        k.direct(frame, 'terrain.collider', 'levels', levels * samples * samples);
                },
                dispose: () => {
                    k.dispose();
                },
            };
        },
    });
    outputs.set(height, node);
    return node;
}
