import { NodeGraph, graphArgument } from '../../scene/graph/NodeGraph';
import { SetGraph } from '../../scene/graph/SetGraph';
import { MaterialFunction, straightLightExtinction } from '../extension/MaterialFunction';
import { GraphGeometry } from '../geometry/GraphGeometry';
import { cellsMesh, deleteGeometry, nodes, storeAttribute } from '../nodes';
import type { ReliefRule } from './network';
import { Ocean, type OceanOptions } from './Ocean';
import { significantHeight } from './reference/spectrum';
import { SHALLOW_WATER_CHANNELS, shallowWaterNodes } from './shallow';
import type { ShallowWater } from './ShallowWater';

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
    /**
     * Um corpo de águas rasas junto ao mar (a zona de arrebentação de uma praia, `surfZone`; spec 050, T063): a malha
     * do mar acaba na borda do domínio dele — dentro, a superfície é a das águas rasas — e, em `transition` metros
     * antes da borda, a altura do mar passa à da água do corpo, sem degrau.
     */
    readonly shallows?: ShallowWater;
    /** A largura (m) da faixa em que a altura do mar passa à das águas rasas de `shallows`. Padrão 8. */
    readonly transition?: number;
    /**
     * O chão debaixo do mar: a regra de altura do relevo (`terrainRelief(opções)`; spec 050, T048). Onde o fundo é raso
     * a onda não passa da altura que ele comporta (a crista a 0,39 do fundo: H = 0,78 h) e some na linha da água, em
     * vez de atravessar a praia com a altura do largo. Sem ela, o mar tem as ondas do largo em toda parte.
     */
    readonly bed?: ReliefRule;
}

/** A amplitude da onda que um fundo comporta, em frações da profundidade (a altura é o dobro: 0,78, McCowan). */
const BREAKER_AMPLITUDE = 0.39;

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
 * que as células dele representam) e a malha em anéis. Com `bed`, as ondas limitadas pelo fundo raso; com `shallows`,
 * a junção com o corpo de águas rasas: na faixa de `transition` metros em volta do domínio dele a altura do mar passa
 * à da água dele na borda e o deslocamento horizontal some; os vértices de dentro do domínio, a até uma célula da
 * borda, vão para cima dela (a malha do mar acaba na linha em que a das águas rasas começa); os de mais para dentro
 * saem.
 */
export function oceanSurfaceGraph(options: OceanSurfaceOptions = {}): NodeGraph {
    const shape = oceanSurfaceShape(options);
    const all: Record<string, unknown> = {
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
        sea_rest: nodes.math.value.with({ value: options.level ?? 0 }),
    };
    const links: (readonly [string, string])[] = [
        ['sea_eye.value', 'sea_cells.center'],
        ['sea_at.value', 'sea_waves.position'],
        ['sea_size.value', 'sea_waves.footprint'],
    ];
    /** Põe o nó `name` com as entradas ligadas e devolve o nome. */
    const op = (name: string, def: unknown, inputs: Record<string, string> = {}): string => {
        all[name] = def;
        for (const [port, source] of Object.entries(inputs))
            links.push([source, `${name}.${port}`]);
        return name;
    };
    // O deslocamento das ondas (x, altura sobre o nível, z), lido uma vez por célula.
    let waves = 'sea_waves.value';
    const bed = options.bed;
    if (bed !== undefined) {
        // O fundo raso limita a onda (T048): a amplitude que o fundo comporta (0,39 da profundidade) sobre a das
        // ondas mais altas do mar (0,7 da altura significativa), de 0 (na linha da água) a 1 (ao largo).
        const height = significantHeight({
            wind: options.wind ?? 8,
            fetch: options.fetch ?? 200_000,
            depth: options.depth ?? 500,
        });
        Object.assign(all, bed.nodes);
        links.push(...bed.links);
        op('sea_depth', nodes.math.sub, { a: 'sea_rest.value', b: bed.output });
        op('sea_holds', nodes.math.value.with({ value: BREAKER_AMPLITUDE / (0.7 * height) }));
        op('sea_room', nodes.math.mul, { a: 'sea_depth.value', b: 'sea_holds.value' });
        op('sea_fit', nodes.math.clamp, { x: 'sea_room.value' });
        waves = `${op('sea_limited', nodes.math.scale3, { v: waves, s: 'sea_fit.value' })}.value`;
    }
    op('sea_parts', nodes.math.split3, { v: waves });
    op('sea_level', nodes.math.add, { a: 'sea_parts.y', b: 'sea_rest.value' });
    let [height, shift] = ['sea_level.value', waves];
    const shallows = options.shallows;
    if (shallows !== undefined) {
        const near = shallowWaterNodes(shallows);
        // A junção: a distância à borda do domínio das águas rasas, e o quanto a água ali é a delas (0 a 1).
        op('sea_inside', near.inside, { position: 'sea_at.value' });
        op('sea_from', nodes.math.value.with({ value: -(options.transition ?? 8) }));
        op('sea_to', nodes.math.value.with({ value: 0 }));
        op('sea_blend', nodes.math.smoothstep, {
            edge0: 'sea_from.value',
            edge1: 'sea_to.value',
            x: 'sea_inside.value',
        });
        // O vértice de dentro do domínio, a até uma célula da borda, vai para cima dela.
        op('sea_slack', nodes.math.value.with({ value: 1.01 }));
        op('sea_reach', nodes.math.mul, { a: 'sea_size.value', b: 'sea_slack.value' });
        op('sea_edge', near.toEdge, { position: 'sea_at.value', reach: 'sea_reach.value' });
        op('sea_on', nodes.math.add3, { a: 'sea_at.value', b: 'sea_edge.value' });
        op('sea_shore', near.surface, { position: 'sea_on.value' });
        op('sea_joined', nodes.math.mix, { a: height, b: 'sea_shore.value', t: 'sea_blend.value' });
        op('sea_one', nodes.math.value.with({ value: 1 }));
        op('sea_keep', nodes.math.sub, { a: 'sea_one.value', b: 'sea_blend.value' });
        op('sea_calm', nodes.math.scale3, { v: shift, s: 'sea_keep.value' });
        op('sea_moved', nodes.math.add3, { a: 'sea_calm.value', b: 'sea_edge.value' });
        [height, shift] = ['sea_joined.value', 'sea_moved.value'];
    }
    op('sea_shift', storeAttribute('shift', 'vec3f', 'cell', 'cells'), {
        cells: 'sea_cells.cells',
        value: shift,
    });
    op('sea_height', storeAttribute('height', 'f32', 'cell', 'cells'), {
        cells: 'sea_shift.cells',
        value: height,
    });
    op('sea_mesh', cellsMesh('height', 'shift'), { cells: 'sea_height.cells' });
    let mesh = 'sea_mesh.mesh';
    if (shallows !== undefined) {
        // Os vértices que ficaram dentro do domínio (os que não foram para a borda) saem, com as faces deles.
        const near = shallowWaterNodes(shallows);
        op('sea_within', near.inside, { position: 'sea_at.value' });
        op('sea_gain', nodes.math.value.with({ value: 100 }));
        op('sea_deep', nodes.math.mul, { a: 'sea_within.value', b: 'sea_gain.value' });
        mesh = `${op('sea_hole', deleteGeometry('point'), { selection: 'sea_deep.value', mesh })}.mesh`;
    }
    op('sea_out', nodes.set.meshOutput, { mesh });
    return new NodeGraph({
        nodes: all as ConstructorParameters<typeof NodeGraph>[0]['nodes'],
        links,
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
    /**
     * Para a malha das águas rasas junto ao mar (a zona de arrebentação, `surfZone`): a normal é a da malha (as ondas
     * são as das águas rasas), com a rugosidade `roughness`, e a espuma por célula do corpo cobre a água — branca e
     * fosca onde a cobertura é cheia (a frente que quebra, a frente da lâmina), em renda onde é parcial (a espuma que
     * fica atrás da quebra e se desfaz). Padrão `false`: a malha do mar (`ocean`).
     */
    readonly surf?: boolean;
    /** A rugosidade da superfície na zona de arrebentação (`surf`). Padrão 0,08. */
    readonly roughness?: number;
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
    if (options.surf === true)
        return surfWater(ior, color, depth, scatter, options.roughness ?? 0.08);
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

/** O período (s) da troca das duas cópias do desenho da espuma que andam com a água (`surfWater`). */
const FOAM_PERIOD = 2.5;
/** A escala do desenho da espuma (por metro: os cordões a cada ~60 cm). */
const FOAM_SCALE = 0.85;

/**
 * A água do mar na zona de arrebentação: a mesma interface e o mesmo meio de `seaWater`, com a normal da malha, e a
 * espuma. A cobertura por célula das águas rasas (o atributo `foam` da malha) dá onde há espuma e quanta; a forma dela
 * abaixo da célula é calculada por pixel: as bolhas se juntam em cordões ao longo das linhas em que um ruído em
 * oitavas, no plano da água, passa por zero (curvas fechadas e emendadas, a cada ~60 cm) — com pouca cobertura só os
 * cordões finos (a renda), que engrossam com ela até fechar os vãos. O
 * desenho anda com a água: são duas cópias dele, cada uma levada pela velocidade da água no ponto (o atributo `flow`)
 * por um período e trocada pela outra quando recomeça. De longe (o pixel maior que os cordões) vale a fração de área
 * que a renda cobre. A espuma espalha a luz: branca e fosca de cima, e a luz de trás a atravessa (a crista contra o
 * sol não fica preta).
 */
function surfWater(
    ior: number,
    color: [number, number, number],
    depth: number,
    scatter: [number, number, number],
    roughness: number,
): MaterialFunction {
    const all: Record<string, unknown> = {};
    const links: [string, string][] = [];
    /** Põe o nó `name` com as entradas ligadas e devolve o nome. */
    const op = (name: string, def: unknown, inputs: Record<string, string> = {}): string => {
        all[name] = def;
        for (const [port, source] of Object.entries(inputs))
            links.push([source, `${name}.${port}`]);
        return name;
    };
    const value = (name: string, v: number): string =>
        `${op(name, nodes.math.value.with({ value: v }))}.value`;
    const m = nodes.math;
    all.s = nodes.input.surfaceSample();
    op('reflect', nodes.bsdf.dielectric.with({ ior, roughness }));
    op('transmit', nodes.bsdf.transmission.with({ ior, color, depth, roughness }));
    op('surface', nodes.closure.add, { a: 'reflect.value', b: 'transmit.value' });
    op('medium', nodes.closure.mediumScatter.with({ scatter }), { c: 'surface.value' });
    all.cover = SHALLOW_WATER_CHANNELS.input('foam');
    all.stream = SHALLOW_WATER_CHANNELS.input('flow');
    op('at', m.split3, { v: 's.world_position' });
    op('run', m.split3, { v: 'stream.flow' });
    // A largura dos cordões cresce com o cubo da cobertura: a espuma nova (a cobertura perto de 1: a quebra, o
    // primeiro segundo e meio depois dela) fecha os vãos; a que fica, já rala, são os cordões da renda.
    op('spread', m.pow, { x: 'cover.foam', e: value('steep', 3) });
    op('width', m.mul, { a: 'spread.value', b: value('grow', 1.6) });
    // A borda do cordão é macia (a espuma rala nas pontas) e alarga com o pixel — de raspão o pixel é comprido no
    // plano da água, e o cordão mais fino que ele esmaece em vez de virar pontos.
    op('inner', m.sub, { a: 'width.value', b: value('soft', 0.12) });
    op('blur', m.mul, { a: 's.footprint', b: value('cells', 16 * FOAM_SCALE) });
    op('edge', m.add, { a: 'width.value', b: 'blur.value' });
    op('outer', m.add, { a: 'edge.value', b: value('soft_out', 0.12) });
    op('beat', m.mul, { a: 's.time', b: value('rate', 1 / FOAM_PERIOD) });
    /** Uma cópia do desenho, levada pela água desde o começo do período dela (a fase `phase`, de 0 a 1). */
    const copy = (tag: string, phase: string, lift: number): string => {
        // O quanto a cópia andou: de −meio período a +meio período.
        op(`${tag}_back`, m.sub, { a: phase, b: value(`${tag}_half`, 0.5) });
        op(`${tag}_time`, m.mul, {
            a: `${tag}_back.value`,
            b: value(`${tag}_period`, FOAM_PERIOD),
        });
        op(`${tag}_dx`, m.mul, { a: 'run.x', b: `${tag}_time.value` });
        op(`${tag}_dz`, m.mul, { a: 'run.z', b: `${tag}_time.value` });
        op(`${tag}_x`, m.sub, { a: 'at.x', b: `${tag}_dx.value` });
        op(`${tag}_z`, m.sub, { a: 'at.z', b: `${tag}_dz.value` });
        op(`${tag}_p`, m.combine3, {
            x: `${tag}_x.value`,
            y: value(`${tag}_lift`, lift),
            z: `${tag}_z.value`,
        });
        op(
            `${tag}_noise`,
            nodes.noise.fbm3.with({ scale: FOAM_SCALE, seed: 5, octaves: 3, gain: 0.6 }),
            { p: `${tag}_p.value`, width: 's.footprint' },
        );
        // A distância à linha de zero do ruído, na escala em que o vão mais largo vale ~1.
        op(`${tag}_off`, m.abs, { x: `${tag}_noise.value` });
        op(`${tag}_gap`, m.mul, { a: `${tag}_off.value`, b: value(`${tag}_reach`, 3.2) });
        op(`${tag}_open`, m.smoothstep, {
            edge0: 'inner.value',
            edge1: 'outer.value',
            x: `${tag}_gap.value`,
        });
        return `${op(`${tag}_strand`, m.sub, { a: value(`${tag}_one`, 1), b: `${tag}_open.value` })}.value`;
    };
    op('phase_a', m.fract, { x: 'beat.value' });
    op('beat_b', m.add, { a: 'beat.value', b: value('offset', 0.5) });
    op('phase_b', m.fract, { x: 'beat_b.value' });
    const first = copy('a', 'phase_a.value', 0);
    const second = copy('b', 'phase_b.value', 7.3);
    // O peso da primeira cópia: 1 no meio do período dela, 0 quando recomeça.
    op('tent_2', m.mul, { a: 'phase_a.value', b: value('two', 2) });
    op('tent_c', m.sub, { a: 'tent_2.value', b: value('unit', 1) });
    op('tent_abs', m.abs, { x: 'tent_c.value' });
    op('tent', m.sub, { a: value('whole', 1), b: 'tent_abs.value' });
    op('strand', m.mix, { a: second, b: first, t: 'tent.value' });
    // De longe a renda vira a fração de área que ela cobre.
    op('area', m.smoothstep, {
        edge0: value('far0', 0),
        edge1: value('far1', 0.75),
        x: 'width.value',
    });
    op('lod', m.smoothstep, {
        edge0: value('lod0', 0.08),
        edge1: value('lod1', 0.4),
        x: 's.footprint',
    });
    op('lace', m.mix, { a: 'strand.value', b: 'area.value', t: 'lod.value' });
    op('some', m.smoothstep, {
        edge0: value('some0', 0.03),
        edge1: value('some1', 0.15),
        x: 'cover.foam',
    });
    op('froth', m.mul, { a: 'lace.value', b: 'some.value' });
    op('white', nodes.bsdf.diffuse.with({ color: [0.86, 0.88, 0.88], roughness: 1 }));
    op('glow', nodes.bsdf.translucent.with({ color: [0.45, 0.47, 0.47] }));
    op('bubbles', nodes.closure.add, { a: 'white.value', b: 'glow.value' });
    op('foamy', nodes.closure.mix, { a: 'medium.value', b: 'bubbles.value', t: 'froth.value' });
    op('out', nodes.output.closure, { closure: 'foamy.value' });
    return new MaterialFunction({
        straightLight: { ior, extinction: straightLightExtinction(color, depth, scatter) },
        graph: new NodeGraph({
            nodes: all as ConstructorParameters<typeof NodeGraph>[0]['nodes'],
            links,
            output: 'out.value',
        }),
    });
}
