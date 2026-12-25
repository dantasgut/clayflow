import { graphArgument } from '../../scene/graph/NodeGraph';
import type { SetGraph } from '../../scene/graph/SetGraph';
import { nodes } from '../nodes';
import { terrainRelief, type TerrainOptions } from '../terrain/terrain';
import { waterNetworkNodes } from './network';
import { NO_LEVEL, shallowWater, shallowWaterSurface, type ShallowWaterRules } from './shallow';
import type { ShallowWater, ShallowWaterOptions } from './ShallowWater';
import type { WaterNetwork } from './WaterNetwork';

// Um trecho de rio ou de lago do relevo como águas rasas (spec 050, US5): o domínio de um `ShallowWater` posto sobre o
// relevo que a rede de água escavou — o chão é o do terreno (com o leito), a água começa no nível da rede, e na borda
// do domínio o nível é o da rede: a água entra por onde o rio chega e sai por onde ele segue.

/** Um trecho de águas rasas sobre o relevo: o corpo, a malha da superfície e a caixa dele no plano. */
export interface RiverReach {
    /** O corpo de águas rasas (com o grafo que grava o chão e a água inicial): vai para a cena. */
    readonly water: ShallowWater;
    /** A malha da superfície: recebe o material e um `Transform` em `water.center`. */
    readonly surface: SetGraph;
    /** A caixa do domínio no plano (mínimo e máximo, x e z): a água doce da rede não é desenhada nela (`freshWaters({ skip })`). */
    readonly box: readonly [readonly [number, number], readonly [number, number]];
}

/**
 * Um trecho de águas rasas sobre o relevo `relief` escavado pela rede `network`: o chão de cada célula é a altura do
 * terreno ali (a mesma regra de `terrain({ ...relief, water: network })`, com o leito dos rios), a profundidade inicial
 * é a do nível da rede sobre ele (o rio cheio até as margens, o lago no nível dele), e nas células da borda do domínio
 * o nível é imposto: o da rede. A vazão do trecho é a que o leito e a declividade dão com esse nível — a da rede, na
 * medida em que o leito é o que ela escavou. Com a rede ainda em cálculo o trecho nasce seco e é refeito quando ela
 * termina.
 */
export function riverReach(
    network: WaterNetwork,
    relief: TerrainOptions,
    options: ShallowWaterOptions,
): RiverReach {
    const rule = terrainRelief(relief);
    const net = waterNetworkNodes(network);
    const rules: ShallowWaterRules = {
        bed: {
            nodes: {
                ...rule.nodes,
                reach_at: graphArgument('position'),
                reach_cut: net.cut,
                reach_ground: nodes.math.sub,
                reach_channel: net.channel,
                reach_parts: nodes.math.split3,
                // O nível da água da rede no ponto, e o da borda do domínio.
                reach_level: net.level,
                reach_over: nodes.math.sub,
                reach_none: nodes.math.value.with({ value: 0 }),
                reach_depth: nodes.math.max,
                reach_edge: nodes.cell.edge,
                reach_closed: nodes.math.value.with({ value: NO_LEVEL }),
                reach_border: nodes.math.mix,
            },
            links: [
                ...rule.links,
                ['reach_at.value', 'reach_cut.position'],
                [rule.output, 'reach_ground.a'],
                ['reach_cut.value', 'reach_ground.b'],
                ['reach_at.value', 'reach_channel.position'],
                ['reach_ground.value', 'reach_channel.ground'],
                ['reach_channel.value', 'reach_parts.v'],
                ['reach_at.value', 'reach_level.position'],
                ['reach_level.value', 'reach_over.a'],
                ['reach_parts.x', 'reach_over.b'],
                ['reach_over.value', 'reach_depth.a'],
                ['reach_none.value', 'reach_depth.b'],
                ['reach_closed.value', 'reach_border.a'],
                ['reach_level.value', 'reach_border.b'],
                ['reach_edge.value', 'reach_border.t'],
            ],
            output: 'reach_parts.x',
        },
        // As outras regras saem dos mesmos nós (o grafo é um só).
        depth: { nodes: {}, links: [], output: 'reach_depth.value' },
        level: { nodes: {}, links: [], output: 'reach_border.value' },
    };
    const water = shallowWater(options, rules);
    const [nx, nz] = water.resolution;
    const half: [number, number] = [0.5 * (nx - 1) * water.cell, 0.5 * (nz - 1) * water.cell];
    const c = water.center;
    return {
        water,
        surface: shallowWaterSurface(water),
        box: [
            [c[0] - half[0], c[2] - half[1]],
            [c[0] + half[0], c[2] + half[1]],
        ],
    };
}
