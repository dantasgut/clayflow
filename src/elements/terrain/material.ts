import { NodeGraph } from '../../scene/graph/NodeGraph';
import { MaterialFunction } from '../extension/MaterialFunction';
import { nodes } from '../nodes';

// O material do terreno (spec 050, FR-006): a cor sai do relevo — areia junto ao nível do mar, vegetação, terra alta e
// neve pela altura, e rocha onde a encosta é íngreme —, calculada por pixel da posição de mundo e da normal.

/** Opções de `terrainMaterial`. Alturas em metros, no espaço do mundo. */
export interface TerrainMaterialOptions {
    /** O nível do mar (m): a areia fica até ~2 m acima dele. Padrão 0. */
    readonly seaLevel?: number;
    /** A altura em que a vegetação dá lugar à terra alta (m). Padrão 250. */
    readonly treeLine?: number;
    /** A altura da neve (m). Padrão 420. */
    readonly snowLine?: number;
    /** A componente vertical da normal abaixo da qual a encosta é rocha (0 a 1). Padrão 0,72 (~44°). */
    readonly rockSlope?: number;
    readonly sand?: readonly [number, number, number];
    readonly grass?: readonly [number, number, number];
    readonly highland?: readonly [number, number, number];
    readonly snow?: readonly [number, number, number];
    readonly rock?: readonly [number, number, number];
    /** Rugosidade. Padrão 0,92. */
    readonly roughness?: number;
    /**
     * O relevo tem rede de água (`terrain({ water })`): a malha leva a marca de leito e margem, e o material pinta o
     * leito de cascalho e escurece a margem molhada. Padrão `false`.
     */
    readonly water?: boolean;
    /** A cor do leito dos rios. Padrão cascalho (0,36, 0,33, 0,28). */
    readonly bed?: readonly [number, number, number];
}

/**
 * O material de um terreno procedural: a `MaterialFunction` que pinta o relevo pela altura e pela inclinação. Vai na
 * entidade do terreno com um `StandardMaterial` — `terrain(o).add(new StandardMaterial()).add(terrainMaterial())`.
 */
export function terrainMaterial(options: TerrainMaterialOptions = {}): MaterialFunction {
    const sea = options.seaLevel ?? 0;
    const tree = options.treeLine ?? 250;
    const snow = options.snowLine ?? 420;
    const slope = options.rockSlope ?? 0.72;
    const graph = new NodeGraph({
        nodes: {
            s: nodes.input.surfaceSample(),
            at: nodes.math.split3,
            up: nodes.math.split3,
            // A cor pela altura: areia, vegetação, terra alta, neve. Cada troca numa faixa própria: a areia vira
            // vegetação nos 2,5 m acima da praia, a vegetação segue até perto da linha das árvores e só na faixa final
            // (um quinto da subida, até 60 m) dá lugar à terra alta, que clareia até a neve. Com uma rampa só, linear
            // entre as paradas, um vale longe do nível do mar saía inteiro da cor da terra alta.
            sandColor: nodes.math.value3.with({ value: [...(options.sand ?? [0.62, 0.56, 0.4])] }),
            grassColor: nodes.math.value3.with({
                value: [...(options.grass ?? [0.13, 0.24, 0.07])],
            }),
            highColor: nodes.math.value3.with({
                value: [...(options.highland ?? [0.27, 0.24, 0.16])],
            }),
            snowColor: nodes.math.value3.with({ value: [...(options.snow ?? [0.9, 0.92, 0.95])] }),
            beach0: nodes.math.value.with({ value: sea + 0.5 }),
            beach1: nodes.math.value.with({ value: sea + 3 }),
            tree0: nodes.math.value.with({
                value: tree - Math.min(60, 0.2 * Math.max(tree - sea - 3, 0)),
            }),
            tree1: nodes.math.value.with({ value: tree }),
            snow1: nodes.math.value.with({ value: snow }),
            toGrass: nodes.math.smoothstep,
            toHigh: nodes.math.smoothstep,
            toSnow: nodes.math.smoothstep,
            low: nodes.math.mix3,
            mid: nodes.math.mix3,
            ground: nodes.math.mix3,
            // A rocha onde a encosta é íngreme (a normal longe da vertical).
            rock: nodes.math.value3.with({ value: [...(options.rock ?? [0.3, 0.28, 0.26])] }),
            steep: nodes.math.value.with({ value: slope - 0.1 }),
            gentle: nodes.math.value.with({ value: slope + 0.1 }),
            flat: nodes.math.smoothstep,
            color: nodes.math.mix3,
            rough: nodes.math.value.with({ value: options.roughness ?? 0.92 }),
            ...(options.water === true
                ? {
                      mark: nodes.math.split2,
                      bank: nodes.math.value.with({ value: 0.85 }),
                      inBed: nodes.math.smoothstep,
                      bed: nodes.math.value3.with({
                          value: [...(options.bed ?? [0.36, 0.33, 0.28])],
                      }),
                      withBed: nodes.math.mix3,
                      one: nodes.math.value.with({ value: 1 }),
                      dark: nodes.math.value.with({ value: 0.6 }),
                      dim: nodes.math.mix,
                      wet: nodes.math.scale3,
                      slick: nodes.math.value.with({ value: 0.45 }),
                      smooth: nodes.math.mix,
                  }
                : {}),
            out: nodes.output.surfaceParams,
        },
        links: [
            ['s.world_position', 'at.v'],
            ['s.normal', 'up.v'],
            ['beach0.value', 'toGrass.edge0'],
            ['beach1.value', 'toGrass.edge1'],
            ['at.y', 'toGrass.x'],
            ['tree0.value', 'toHigh.edge0'],
            ['tree1.value', 'toHigh.edge1'],
            ['at.y', 'toHigh.x'],
            ['tree1.value', 'toSnow.edge0'],
            ['snow1.value', 'toSnow.edge1'],
            ['at.y', 'toSnow.x'],
            ['sandColor.value', 'low.a'],
            ['grassColor.value', 'low.b'],
            ['toGrass.value', 'low.t'],
            ['low.value', 'mid.a'],
            ['highColor.value', 'mid.b'],
            ['toHigh.value', 'mid.t'],
            ['mid.value', 'ground.a'],
            ['snowColor.value', 'ground.b'],
            ['toSnow.value', 'ground.t'],
            ['steep.value', 'flat.edge0'],
            ['gentle.value', 'flat.edge1'],
            ['up.y', 'flat.x'],
            ['rock.value', 'color.a'],
            ['ground.value', 'color.b'],
            ['flat.value', 'color.t'],
            ...(options.water === true
                ? ([
                      // A marca do relevo (a coordenada de textura da malha): 1 no leito, de 1 a 0 pela margem.
                      ['s.uv', 'mark.v'],
                      ['bank.value', 'inBed.edge0'],
                      ['mark.x', 'inBed.x'],
                      ['color.value', 'withBed.a'],
                      ['bed.value', 'withBed.b'],
                      ['inBed.value', 'withBed.t'],
                      // Molhado: mais escuro e mais liso.
                      ['one.value', 'dim.a'],
                      ['dark.value', 'dim.b'],
                      ['mark.x', 'dim.t'],
                      ['withBed.value', 'wet.v'],
                      ['dim.value', 'wet.s'],
                      ['rough.value', 'smooth.a'],
                      ['slick.value', 'smooth.b'],
                      ['mark.x', 'smooth.t'],
                      ['wet.value', 'out.base_color'],
                      ['smooth.value', 'out.roughness'],
                  ] as const)
                : ([
                      ['color.value', 'out.base_color'],
                      ['rough.value', 'out.roughness'],
                  ] as const)),
        ],
        output: 'out.value',
    });
    return new MaterialFunction({ graph });
}
