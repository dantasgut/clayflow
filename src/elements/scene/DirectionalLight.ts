import { NONE } from '../../scene/shaders/engineConstants';
import type { SceneContribution } from '../../scene/shaders/WgslPoint';
import { Light, LIGHT_LOCAL, LIGHT_SHAPE, type LightValues } from './Light';
import { poolLightContribution, poolTransmittedContribution } from './points/lightContributions';
import { shadowCasterContributions } from './points/shadowContribution';
import { ShadowMap, type ShadowMapOptions } from './ShadowMap';

/**
 * Luz direcional (sol): direção, cor e intensidade em lux (irradiância numa superfície voltada para ela). Com `castShadow: true`, anexa o seu `ShadowMap` (matriz da luz,
 * vieses e a textura de profundidade), que o estágio de sombra preenche e o render principal amostra. `angularRadius`
 * (rad, padrão 0: uma direção) é o raio do disco da luz — o sol tem 0,00466: o reflexo dela numa superfície quase lisa
 * (a água, o vidro) é o disco refletido, um brilho; com 0, não há reflexo visível numa superfície lisa.
 */
export class DirectionalLight extends Light {
    /** O mapa de sombra anexado (só com `castShadow: true`). */
    readonly shadowMap: ShadowMap | undefined;

    constructor(
        values: LightValues & {
            readonly shadow?: ShadowMapOptions;
            readonly angularRadius?: number;
            /**
             * A luz nasce dentro da cena (um refletor de estúdio distante, de raios paralelos): não atravessa a
             * atmosfera do `Sky` nem as nuvens e não ilumina o céu — a intensidade é a que chega à cena. Default
             * `false`: a luz vem de fora (o sol, a lua), atenuada pelo ar no caminho dela.
             */
            readonly local?: boolean;
        } = {},
    ) {
        super();
        const castShadow = values.castShadow === true;
        const source = Light.source(values.angularRadius ?? 0, 0, LIGHT_SHAPE.disc, values.visible);
        if (values.local === true) source[3] = (source[3] ?? 0) + LIGHT_LOCAL;
        this.data = {
            kind: 0,
            castShadow: castShadow ? 1 : 0,
            intensity: values.intensity ?? 1.0,
            range: values.range ?? 0,
            position: values.position ?? [0, 10, 0, 1],
            direction: values.direction ?? [0, -1, 0, 0],
            color: values.color ?? [1, 1, 1, 1],
            cones: [0, 0, 0, 0],
            axis: [0, 0, 0, 0],
            source,
        };
        this.shadowMap = castShadow ? new ShadowMap(values.shadow) : undefined;
        if (this.shadowMap !== undefined) this.add(this.shadowMap);
        this.contributions =
            this.shadowMap === undefined
                ? [poolLightContribution]
                : [
                      poolLightContribution,
                      // Só com a sombra ligada e uma vista no atlas único (acima do teto, a sombra é a do `RayShadow`).
                      ...shadowCasterContributions(
                          () =>
                              this.data.castShadow === 1
                              && this.shadowMap?.data.view !== NONE.value,
                      ),
                      poolTransmittedContribution,
                  ];
    }

    private readonly contributions: readonly SceneContribution[];

    /**
     * O laço das luzes do pool no ponto `scene_direct_lighting` e, com o mapa de sombra, a sombra desta luz em
     * `light_visibility` (spec 011), a espessura que ela atravessa em `light_thickness` e a luz que atravessa os
     * materiais com subsuperfície em `scene_transmitted_lighting` (T113).
     */
    getSceneContributions(): readonly SceneContribution[] {
        return this.contributions;
    }
}
