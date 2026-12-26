import { NodeGraph, graphArgument } from '../../scene/graph/NodeGraph';
import { SetGraph } from '../../scene/graph/SetGraph';
import { MaterialFunction, straightLightExtinction } from '../extension/MaterialFunction';
import { GraphGeometry } from '../geometry/GraphGeometry';
import { cellsMesh, deleteGeometry, nodes, storeAttribute } from '../nodes';
import { SHALLOW_WATER_CHANNELS } from './shallow';
import { waterNetworkNodes } from './network';
import { oceanSurfaceShape, type OceanSurfaceShape } from './sea';
import type { WaterNetwork } from './WaterNetwork';

// A água doce de um relevo (spec 050, US5): a superfície dos rios e dos lagos da rede de água, como malha em anéis em
// volta da vista, e o material dela. É a solução de regime da rede (o nível ao longo do rio, o plano do lago, a
// velocidade média pela vazão e pela seção do leito); perto da vista as águas rasas a refinam.

/** Opções de `freshWaters`. */
export interface FreshWaterSurfaceOptions {
    /** O lado da célula da malha sob a vista (m). Padrão 0,25. */
    readonly nearResolution?: number;
    /** Células por lado de cada nível da malha (múltiplo de 8, ≥ 16). Padrão 128. */
    readonly cells?: number;
    /** Até onde a malha vai em volta da vista (m). Padrão a extensão da rede. */
    readonly extent?: number;
    /**
     * Uma caixa no plano (mínimo e máximo, x e z) em que a água doce não é desenhada: o domínio de um trecho de águas
     * rasas, que tem a própria superfície (`riverReach`).
     */
    readonly skip?: readonly [readonly [number, number], readonly [number, number]];
}

/** As dimensões da malha da água doce das opções. */
export function freshWaterShape(
    network: WaterNetwork,
    options: FreshWaterSurfaceOptions = {},
): OceanSurfaceShape {
    return oceanSurfaceShape({
        ...(options.nearResolution === undefined ? {} : { nearResolution: options.nearResolution }),
        ...(options.cells === undefined ? {} : { cells: options.cells }),
        extent: options.extent ?? network.options.extent,
    });
}

/**
 * O grafo de geometria da superfície da água doce da rede `network`: o campo em grade de vários níveis em volta da
 * vista com a altura da superfície por célula (`surface` da rede: o nível do rio ou do lago) e a malha em anéis, sem os
 * vértices onde não há água. É refeito quando a vista anda e quando a rede termina de ser calculada.
 */
export function freshWaterGraph(
    network: WaterNetwork,
    options: FreshWaterSurfaceOptions = {},
): NodeGraph {
    const shape = freshWaterShape(network, options);
    const net = waterNetworkNodes(network);
    const skip =
        options.skip === undefined
            ? {}
            : { skip_min: [...options.skip[0]], skip_max: [...options.skip[1]] };
    return new NodeGraph({
        nodes: {
            fresh_eye: nodes.view.position,
            fresh_cells: nodes.set.cells.with({
                resolution: [shape.cells + 1, shape.cells + 1],
                cell: shape.cell,
                levels: shape.levels,
            }),
            fresh_at: graphArgument('position'),
            fresh_level: net.surface.with({ slack: 3 / shape.cells, ...skip }),
            fresh_height: storeAttribute('height', 'f32', 'cell', 'cells'),
            fresh_mesh: cellsMesh('height'),
            // A malha só existe onde há água: os vértices sem água saem (com as faces deles). Uma folha contínua que
            // mergulhava debaixo do chão ficava no ar ao lado de uma queda e contava como água no relevo inteiro.
            fresh_dry: net.dry.with({ slack: 3 / shape.cells, ...skip }),
            fresh_wet: deleteGeometry('point'),
            fresh_out: nodes.set.meshOutput,
        },
        links: [
            ['fresh_eye.value', 'fresh_cells.center'],
            ['fresh_at.value', 'fresh_level.position'],
            ['fresh_eye.value', 'fresh_level.eye'],
            ['fresh_at.value', 'fresh_dry.position'],
            ['fresh_eye.value', 'fresh_dry.eye'],
            ['fresh_dry.value', 'fresh_wet.selection'],
            ['fresh_mesh.mesh', 'fresh_wet.mesh'],
            ['fresh_cells.cells', 'fresh_height.cells'],
            ['fresh_level.value', 'fresh_height.value'],
            ['fresh_height.cells', 'fresh_mesh.cells'],
            ['fresh_wet.mesh', 'fresh_out.mesh'],
        ],
    });
}

/**
 * A água doce de um relevo (spec 050, US5): a superfície dos rios e dos lagos da rede `network`, pronta para receber o
 * material e a transformação (a do terreno) —
 * `app.world.insert(freshWaters(network).add(new StandardMaterial()).add(freshWater(network)).add(new Transform()))`.
 */
export function freshWaters(
    network: WaterNetwork,
    options: FreshWaterSurfaceOptions = {},
): SetGraph {
    const shape = freshWaterShape(network, options);
    return new SetGraph({ graph: freshWaterGraph(network, options) }).add(
        new GraphGeometry({ vertexCapacity: shape.vertices, indexCapacity: shape.triangles * 3 }),
    );
}

/** Opções de `freshWater`. */
export interface FreshWaterOptions {
    /** O índice de refração. Padrão 1,333. */
    readonly ior?: number;
    /**
     * A cor que a luz branca tem depois de atravessar `depth` metros de água. Padrão a de um rio de água clara com
     * alguma matéria em suspensão, em 1 m: (0,55, 0,78, 0,62) — mais verde que o mar.
     */
    readonly color?: readonly [number, number, number];
    /** A distância (m) em que a luz fica com a cor `color`. Padrão 1. */
    readonly depth?: number;
    /** A rugosidade da superfície (as ondulações menores que o pixel). Padrão 0,06. */
    readonly roughness?: number;
    /**
     * Com a espuma da malha das águas rasas (`shallowWaterSurface`; spec 050, T077): onde a cobertura é 1 a água é
     * branca e fosca (a luz espalhada pelas bolhas), no meio mistura. Só para a malha de `shallowWaterSurface`.
     */
    readonly foam?: boolean;
}

/**
 * O material da água doce: a interface (reflexo e refração pelo índice) e a absorção pela distância percorrida na
 * água — o fundo do rio e do lago se vê através dela, mais escuro e mais verde com a profundidade. A luz das fontes
 * chega ao fundo em linha reta com a mesma perda (`straightLight`: a malha não projeta sombra). Vai na entidade de
 * `freshWaters` com um `StandardMaterial`.
 */
export function freshWater(options: FreshWaterOptions = {}): MaterialFunction {
    const ior = options.ior ?? 1.333;
    const roughness = options.roughness ?? 0.06;
    const color: [number, number, number] = [...(options.color ?? [0.55, 0.78, 0.62])];
    const depth = options.depth ?? 1;
    return new MaterialFunction({
        // A luz das fontes atravessa a folha em linha reta até o fundo, com o Fresnel e a absorção do meio.
        straightLight: { ior, extinction: straightLightExtinction(color, depth) },
        graph: new NodeGraph({
            nodes: {
                reflect: nodes.bsdf.dielectric.with({ ior, roughness }),
                transmit: nodes.bsdf.transmission.with({
                    ior,
                    color,
                    depth,
                    roughness,
                }),
                surface: nodes.closure.add,
                ...(options.foam === true
                    ? {
                          cover: SHALLOW_WATER_CHANNELS.input('foam'),
                          white: nodes.bsdf.diffuse.with({
                              color: [0.92, 0.94, 0.95],
                              roughness: 1,
                          }),
                          foamy: nodes.closure.mix,
                      }
                    : {}),
                out: nodes.output.closure,
            },
            links: [
                ['reflect.value', 'surface.a'],
                ['transmit.value', 'surface.b'],
                ...(options.foam === true
                    ? ([
                          ['surface.value', 'foamy.a'],
                          ['white.value', 'foamy.b'],
                          ['cover.foam', 'foamy.t'],
                          ['foamy.value', 'out.closure'],
                      ] as [string, string][])
                    : ([['surface.value', 'out.closure']] as [string, string][])),
            ],
            output: 'out.value',
        }),
    });
}
