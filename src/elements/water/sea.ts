import { NodeGraph, graphArgument } from '../../scene/graph/NodeGraph';
import { SetGraph } from '../../scene/graph/SetGraph';
import { MaterialFunction, straightLightExtinction } from '../extension/MaterialFunction';
import { GraphGeometry } from '../geometry/GraphGeometry';
import { cellsMesh, nodes, storeAttribute } from '../nodes';
import { Ocean, type OceanOptions } from './Ocean';

// As peças prontas do mar (spec 050, US3): a superfície do mar como malha em anéis em volta da vista, com as ondas do
// `Ocean`, e o material da água do mar.

/** Opções de `ocean`: as do mar e as da malha que o desenha. */
export interface OceanSurfaceOptions extends OceanOptions {
    /** O lado da célula da malha sob a vista (m). Padrão 0,25 (as ondas menores vão pela normal, por pixel). */
    readonly nearResolution?: number;
    /** Células por lado de cada nível da malha (múltiplo de 8, ≥ 16). Padrão 128. */
    readonly cells?: number;
    /** Até onde a malha vai em volta da vista (m, o lado do quadrado do último nível). Padrão 30 000. */
    readonly extent?: number;
}

/** As dimensões da malha do mar: células por lado, níveis, a célula de perto e as contagens. */
export interface OceanSurfaceShape {
    readonly cells: number;
    readonly levels: number;
    readonly cell: number;
    readonly vertices: number;
    readonly triangles: number;
}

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
 * As dimensões da malha do mar das opções.
 *
 * @throws RangeError se as células por lado não servem à malha em anéis, ou a célula ou a extensão não são positivas.
 */
export function oceanSurfaceShape(options: OceanSurfaceOptions = {}): OceanSurfaceShape {
    const cells = options.cells ?? 128;
    const cell = options.nearResolution ?? 0.25;
    const extent = options.extent ?? 30_000;
    if (!Number.isInteger(cells) || cells < 16 || cells % 8 !== 0)
        throw new RangeError(`ocean: cells ${cells} tem de ser múltiplo de 8 e ≥ 16.`);
    if (!(cell > 0) || !(extent > 0))
        throw new RangeError(
            `ocean: nearResolution ${cell} e extent ${extent} têm de ser positivos.`,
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

/**
 * O grafo de geometria da superfície do mar: o campo em grade de vários níveis em volta da vista, refeito a cada
 * quadro, com a altura e o deslocamento horizontal das ondas do `Ocean` da cena por célula (cada nível só com as ondas
 * que as células dele representam) e a malha em anéis.
 */
export function oceanSurfaceGraph(options: OceanSurfaceOptions = {}): NodeGraph {
    const shape = oceanSurfaceShape(options);
    return new NodeGraph({
        nodes: {
            sea_eye: nodes.view.position,
            sea_cells: nodes.set.cells.with({
                resolution: [shape.cells + 1, shape.cells + 1],
                cell: shape.cell,
                levels: shape.levels,
                animated: 1,
                // De cima se vê mais longe e com menos detalhe: a célula dobra a cada vez que a altura da vista dobra.
                reach: 128 * shape.cell,
                ground: options.level ?? 0,
            }),
            sea_at: graphArgument('position'),
            sea_size: nodes.cell.size,
            sea_waves: nodes.water.oceanDisplacement,
            sea_shift: storeAttribute('shift', 'vec3f', 'cell', 'cells'),
            // A altura do vértice: o nível do mar mais a altura do deslocamento (as ondas são lidas uma vez por célula).
            sea_parts: nodes.math.split3,
            sea_rest: nodes.math.value.with({ value: options.level ?? 0 }),
            sea_level: nodes.math.add,
            sea_height: storeAttribute('height', 'f32', 'cell', 'cells'),
            sea_mesh: cellsMesh('height', 'shift'),
            sea_out: nodes.set.meshOutput,
        },
        links: [
            ['sea_eye.value', 'sea_cells.center'],
            ['sea_at.value', 'sea_waves.position'],
            ['sea_size.value', 'sea_waves.footprint'],
            ['sea_waves.value', 'sea_parts.v'],
            ['sea_parts.y', 'sea_level.a'],
            ['sea_rest.value', 'sea_level.b'],
            ['sea_cells.cells', 'sea_shift.cells'],
            ['sea_waves.value', 'sea_shift.value'],
            ['sea_shift.cells', 'sea_height.cells'],
            ['sea_level.value', 'sea_height.value'],
            ['sea_height.cells', 'sea_mesh.cells'],
            ['sea_mesh.mesh', 'sea_out.mesh'],
        ],
    });
}

/**
 * Um mar (spec 050, US3): o `Ocean` com a superfície dele — a malha em anéis em volta da câmera ativa, até `extent` —,
 * pronto para receber o material e a transformação:
 * `app.world.insert(ocean({ wind: 10 }).add(new StandardMaterial()).add(seaWater()).add(new Transform()))`. As ondas
 * valem no espaço local do dono (o plano y = `level`).
 */
export function ocean(options: OceanSurfaceOptions = {}): Ocean {
    const shape = oceanSurfaceShape(options);
    const sea = new Ocean(options);
    sea.add(new SetGraph({ graph: oceanSurfaceGraph(options) })).add(
        new GraphGeometry({ vertexCapacity: shape.vertices, indexCapacity: shape.triangles * 3 }),
    );
    return sea;
}

/**
 * O espalhamento da água pura por metro (o padrão do nó `closure.mediumScatter`: b(λ) a 650, 550 e 450 nm), o do mar
 * sem `scatter`.
 */
const PURE_WATER_SCATTER: readonly [number, number, number] = [0.000927, 0.001908, 0.004541];

/** Opções de `seaWater`. */
export interface SeaWaterOptions {
    /** O índice de refração. Padrão 1,34 (água do mar). */
    readonly ior?: number;
    /**
     * A cor que a luz branca tem depois de atravessar `depth` metros de água (a absorção). Padrão a da água do mar
     * limpa em 1 m: (0,64, 0,94, 0,98) — o vermelho some em poucos metros, o azul vai longe.
     */
    readonly color?: readonly [number, number, number];
    /** A distância (m) em que a luz fica com a cor `color`. Padrão 1. */
    readonly depth?: number;
    /** O espalhamento da água por metro (o que a deixa azul vista de cima, sem fundo). Padrão o da água pura. */
    readonly scatter?: readonly [number, number, number];
}

/**
 * O material da água do mar: a interface (reflexo e refração pelo índice), a absorção pela distância percorrida na
 * água, o espalhamento do meio, e a normal das ondas do `Ocean` por pixel (todas as ondas que o pixel representa — as
 * menores que ele entram como rugosidade da interface, pela variância das inclinações delas no espectro). A luz das
 * fontes chega ao fundo em linha reta com a perda da travessia (`straightLight`: a malha não projeta sombra). Vai na
 * entidade do mar com um `StandardMaterial`.
 */
export function seaWater(options: SeaWaterOptions = {}): MaterialFunction {
    const ior = options.ior ?? 1.34;
    const color: [number, number, number] = [...(options.color ?? [0.64, 0.94, 0.98])];
    const depth = options.depth ?? 1;
    const scatter: [number, number, number] = [...(options.scatter ?? PURE_WATER_SCATTER)];
    return new MaterialFunction({
        // A luz das fontes atravessa a folha em linha reta até o fundo, com o Fresnel e a extinção do meio.
        straightLight: { ior, extinction: straightLightExtinction(color, depth, scatter) },
        graph: new NodeGraph({
            nodes: {
                s: nodes.input.surfaceSample(),
                reflect: nodes.bsdf.dielectric.with({ ior, roughness: 0 }),
                transmit: nodes.bsdf.transmission.with({
                    ior,
                    color,
                    depth,
                }),
                surface: nodes.closure.add,
                medium: nodes.closure.mediumScatter.with({ scatter }),
                width: nodes.water.planeFootprint,
                waves: nodes.water.oceanNormal,
                rough: nodes.water.oceanRoughness,
                bent: nodes.closure.normal,
                out: nodes.output.closure,
            },
            links: [
                ['reflect.value', 'surface.a'],
                ['transmit.value', 'surface.b'],
                ['surface.value', 'medium.c'],
                // As ondas no ponto do plano de antes do deslocamento (a coordenada de textura da malha do mar).
                ['s.uv', 'waves.at'],
                // A largura da amostra no plano da água (a raiz da área do pixel ali): as ondas menores que ela saem da
                // normal e entram na rugosidade.
                ['s.duvdx', 'width.dx'],
                ['s.duvdy', 'width.dy'],
                ['width.value', 'waves.footprint'],
                ['width.value', 'rough.footprint'],
                ['rough.value', 'reflect.roughness'],
                ['rough.value', 'transmit.roughness'],
                ['medium.value', 'bent.c'],
                ['waves.value', 'bent.normal'],
                ['bent.value', 'out.closure'],
            ],
            output: 'out.value',
        }),
    });
}
