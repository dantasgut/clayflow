import { NodeGraph, graphArgument } from '../../scene/graph/NodeGraph';
import { SetGraph } from '../../scene/graph/SetGraph';
import { GraphGeometry } from '../geometry/GraphGeometry';
import { nodes, storeAttribute, cellsMesh } from '../nodes';
import { waterNetworkNodes } from '../water/network';
import type { WaterNetwork } from '../water/WaterNetwork';
import { TerrainCollider, terrainColliderOutput } from './collider';

// O terreno procedural (spec 050, US1): um relevo gerado na GPU por regra e semente, como malha em anéis em volta da
// vista — o detalhe perto de quem olha, a extensão até o horizonte. É um grafo de geometria: um campo em grade de vários
// níveis com o centro na câmera, a altura por célula pela regra do relevo e a malha em anéis dele.

/** Uma camada do relevo padrão: ruído em oitavas com a amplitude e o comprimento de onda dados. */
export interface TerrainLayer {
    /** Amplitude (m): a altura vai de −amplitude a +amplitude. */
    readonly amplitude: number;
    /** Comprimento de onda da primeira oitava (m). */
    readonly wavelength: number;
    /** Oitavas (1 a 12). Padrão 6. */
    readonly octaves?: number;
}

/** A regra de altura do autor: nós de ponto que leem `graphArgument('position')` e devolvem a altura (m) em `output`. */
export interface TerrainHeightRule {
    readonly nodes: ConstructorParameters<typeof NodeGraph>[0]['nodes'];
    readonly links: NonNullable<ConstructorParameters<typeof NodeGraph>[0]['links']>;
    /** `nó.porta` com a altura (`f32`, em metros). */
    readonly output: string;
}

/** Opções de `terrain`. */
export interface TerrainOptions {
    /** A semente do relevo padrão. Padrão 0. */
    readonly seed?: number;
    /** A extensão do relevo em volta da vista (m, o lado do quadrado do último nível). Padrão 16 000. */
    readonly extent?: number;
    /** O lado da célula sob a vista (m). Padrão 0,1. */
    readonly nearResolution?: number;
    /** Células por lado de cada nível (múltiplo de 8, ≥ 16). Padrão 256. */
    readonly cells?: number;
    /** As camadas do relevo padrão. Padrão: montanhas de 600 m em 6 km e detalhe de 4 m em 60 m. */
    readonly layers?: readonly TerrainLayer[];
    /** A regra de altura do autor, no lugar das camadas. */
    readonly height?: TerrainHeightRule;
    /** O terreno é colisor (corpos, fluidos e consultas). Padrão `true`. */
    readonly collider?: boolean;
    /**
     * A rede de água do relevo (`waterNetwork(terrainRelief(options), …)`, posta na cena): o relevo sai escavado pela
     * água — os vales até o perfil de equilíbrio dos rios, as encostas no talude — e com o leito e as margens dos rios.
     * Enquanto a rede é calculada (alguns segundos), o relevo aparece como é sem ela.
     */
    readonly water?: WaterNetwork;
}

/** As dimensões de um terreno: células por lado, níveis, a célula de perto e as contagens da malha. */
export interface TerrainShape {
    readonly cells: number;
    readonly levels: number;
    readonly cell: number;
    readonly vertices: number;
    readonly triangles: number;
}

const DEFAULT_LAYERS: readonly TerrainLayer[] = Object.freeze([
    { amplitude: 600, wavelength: 6000, octaves: 6 },
    { amplitude: 4, wavelength: 60, octaves: 6 },
]);

/** Os vértices de um anel da malha em anéis de `n` células por lado (como em `set.cellsMesh`). */
function ringVertices(n: number): number {
    const [q, h] = [n / 4, n / 2];
    return (
        (n + 1) * (q + 1)
        + (n + 1) * q
        + (q + 1) * (h + 2)
        + q * (h + 2)
        + 2 * (h + 2)
        + 2 * (h + 1)
    );
}

/**
 * As dimensões do terreno das opções: os níveis são os que levam do quadrado de perto (células × célula) à extensão
 * pedida, dobrando a cada nível.
 *
 * @throws RangeError se as células por lado não servem à malha em anéis, ou a célula ou a extensão não são positivas.
 */
export function terrainShape(options: TerrainOptions = {}): TerrainShape {
    const cells = options.cells ?? 256;
    const cell = options.nearResolution ?? 0.1;
    const extent = options.extent ?? 16_000;
    if (!Number.isInteger(cells) || cells < 16 || cells % 8 !== 0)
        throw new RangeError(`terrain: cells ${cells} tem de ser múltiplo de 8 e ≥ 16.`);
    if (!(cell > 0) || !(extent > 0))
        throw new RangeError(
            `terrain: nearResolution ${cell} e extent ${extent} têm de ser positivos.`,
        );
    const levels = Math.min(16, Math.max(1, Math.ceil(Math.log2(extent / (cells * cell))) + 1));
    return {
        cells,
        levels,
        cell,
        vertices: (cells + 1) * (cells + 1) + (levels - 1) * ringVertices(cells),
        triangles: 2 * cells * cells + (levels - 1) * ((3 * cells * cells) / 2),
    };
}

/** A regra do relevo padrão: a soma das camadas, cada uma um ruído em oitavas filtrado pela célula do nível. */
function layeredHeight(layers: readonly TerrainLayer[], seed: number): TerrainHeightRule {
    const out: Record<string, unknown> = { at: graphArgument('position'), size: nodes.cell.size };
    const links: [string, string][] = [];
    let sum: string | undefined;
    layers.forEach((layer, k) => {
        out[`noise${k}`] = nodes.noise.fbm3.with({
            scale: 1 / layer.wavelength,
            seed: (seed + 101 * k) >>> 0,
            octaves: layer.octaves ?? 6,
        });
        out[`amplitude${k}`] = nodes.math.value.with({ value: layer.amplitude });
        out[`layer${k}`] = nodes.math.mul;
        links.push(
            ['at.value', `noise${k}.p`],
            // O ruído não põe num nível o detalhe menor que duas células dele.
            ['size.value', `noise${k}.width`],
            [`noise${k}.value`, `layer${k}.a`],
            [`amplitude${k}.value`, `layer${k}.b`],
        );
        if (sum === undefined) sum = `layer${k}.value`;
        else {
            out[`sum${k}`] = nodes.math.add;
            links.push([sum, `sum${k}.a`], [`layer${k}.value`, `sum${k}.b`]);
            sum = `sum${k}.value`;
        }
    });
    return { nodes: out as TerrainHeightRule['nodes'], links, output: sum! };
}

/**
 * A regra de altura do relevo das opções (as camadas do relevo padrão, ou a do autor): a mesma que `terrain` desenha, para
 * a rede de água que o escava (`waterNetwork(terrainRelief(options), …)`).
 */
export function terrainRelief(options: TerrainOptions = {}): TerrainHeightRule {
    return options.height ?? layeredHeight(options.layers ?? DEFAULT_LAYERS, options.seed ?? 0);
}

/**
 * O grafo de geometria de um terreno (spec 050): o campo em grade de vários níveis em volta da vista
 * (`nodes.view.position`), a altura por célula pela regra (as camadas do relevo padrão, ou a do autor) e a malha em
 * anéis. O atributo por célula `height` é a altura em metros.
 */
export function terrainGraph(options: TerrainOptions = {}): NodeGraph {
    const shape = terrainShape(options);
    const rule = terrainRelief(options);
    // Com a rede de água: o relevo menos o que a água escavou (suavizado da grade do domínio), e nele o leito dos rios.
    const net = options.water === undefined ? undefined : waterNetworkNodes(options.water);
    const height = net === undefined ? rule.output : 'terrain_carved.x';
    return new NodeGraph({
        nodes: {
            ...rule.nodes,
            ...(net === undefined
                ? {}
                : {
                      terrain_at: graphArgument('position'),
                      terrain_cut: net.cut,
                      terrain_ground: nodes.math.sub,
                      terrain_channel: net.channel,
                      terrain_carved: nodes.math.split3,
                      // As marcas que o material lê: (leito e margem, o nível da água do rio, —).
                      terrain_none: nodes.math.value.with({ value: 0 }),
                      terrain_mark: nodes.math.combine3,
                      terrain_marks: storeAttribute('marks', 'vec3f', 'cell', 'cells'),
                  }),
            terrain_eye: nodes.view.position,
            terrain_cells: nodes.set.cells.with({
                resolution: [shape.cells + 1, shape.cells + 1],
                cell: shape.cell,
                levels: shape.levels,
            }),
            terrain_height: storeAttribute('height', 'f32', 'cell', 'cells'),
            terrain_mesh:
                net === undefined ? cellsMesh('height') : cellsMesh('height', undefined, 'marks'),
            terrain_out: nodes.set.meshOutput,
            ...(options.collider === false
                ? {}
                : { terrain_collider: terrainColliderOutput('height') }),
        },
        links: [
            ...rule.links,
            ...(net === undefined
                ? []
                : ([
                      ['terrain_at.value', 'terrain_cut.position'],
                      [rule.output, 'terrain_ground.a'],
                      ['terrain_cut.value', 'terrain_ground.b'],
                      ['terrain_at.value', 'terrain_channel.position'],
                      ['terrain_ground.value', 'terrain_channel.ground'],
                      ['terrain_channel.value', 'terrain_carved.v'],
                      ['terrain_carved.y', 'terrain_mark.x'],
                      ['terrain_carved.z', 'terrain_mark.y'],
                      ['terrain_none.value', 'terrain_mark.z'],
                      ['terrain_height.cells', 'terrain_marks.cells'],
                      ['terrain_mark.value', 'terrain_marks.value'],
                  ] as const)),
            ['terrain_eye.value', 'terrain_cells.center'],
            ['terrain_cells.cells', 'terrain_height.cells'],
            [height, 'terrain_height.value'],
            [
                net === undefined ? 'terrain_height.cells' : 'terrain_marks.cells',
                'terrain_mesh.cells',
            ],
            ['terrain_mesh.mesh', 'terrain_out.mesh'],
            ...(options.collider === false
                ? []
                : ([['terrain_height.cells', 'terrain_collider.cells']] as const)),
        ],
    });
}

/**
 * Um terreno procedural (spec 050, US1): o grafo do relevo e a geometria dele, prontos para receber o material e a
 * transformação — `app.world.insert(terrain({ seed: 7 }).add(material).add(new Transform()))`. O relevo vai até
 * `extent` em volta da câmera ativa, com células de `nearResolution` sob ela, e a mesma semente dá o mesmo relevo em
 * qualquer lugar do mundo (a regra vale no espaço local do dono).
 */
export function terrain(options: TerrainOptions = {}): SetGraph {
    const shape = terrainShape(options);
    const head = new SetGraph({ graph: terrainGraph(options) }).add(
        new GraphGeometry({
            vertexCapacity: shape.vertices,
            indexCapacity: shape.triangles * 3,
        }),
    );
    if (options.collider !== false)
        head.add(new TerrainCollider({ samples: shape.cells + 1, levels: shape.levels }));
    return head;
}
