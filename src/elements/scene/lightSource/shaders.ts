import { wgslModule } from '../../../scene/shaders/WgslModule';
import { basis, constants, random, sampling } from '../../gpu/shaders/math';
import lightSourceSource from '../../gpu/wgsl/lighting/light_source.wgsl?raw';
import lightChooseSource from '../../gpu/wgsl/lighting/light_choose.wgsl?raw';
import { NONE } from '../../../scene/shaders/engineConstants';
import { lightsResource } from '../resources';

/**
 * A escolha entre muitas fontes (spec 042, R8): os tetos (`RAY_EXACT_LIGHTS`, `RAY_LIGHT_CANDIDATES`) e a reamostragem
 * pela importância, comum aos acertos de raio e aos meios.
 */
export const lightChoose = wgslModule({
    name: 'light_choose',
    requires: [NONE.module, random],
    source: lightChooseSource,
});

/**
 * A luz que chega de uma fonte do pool a um ponto (spec 011; extraída na 033 para os acertos da iluminação global): a
 * direção para a luz, a radiância e a distância (`1e30` na direcional). A direcional sem queda (lux); a pontual e a spot
 * (candela) pelo inverso do quadrado com a janela suave até o alcance `(1 − (d/r)⁴)²`; a spot com a transição em
 * cosseno entre os cones. A de área retangular (cd/m²) vale aqui pelo centro dela: a intensidade luminosa do painel
 * visto do ponto (a luminância pela área e pelo cosseno com a normal dele; zero atrás do painel), pelo inverso do
 * quadrado — o que leem a luz rebatida, os acertos dos raios e a névoa; o desenho integra os lobos sobre o retângulo
 * (`scene_lighting_rect`). Radiância 0 fora do alcance. Com ela, tudo o que depende da forma da fonte (spec 042,
 * `light_source.wgsl`): a amostra de um ponto dela, o ângulo sólido e a interseção com um raio.
 */
export const lightIncoming = wgslModule({
    name: 'light_incoming',
    requires: [constants, basis, sampling, lightsResource],
    source: lightSourceSource,
});
