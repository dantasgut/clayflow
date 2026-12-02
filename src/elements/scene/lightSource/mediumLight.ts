import { wgslModule } from '../../../scene/shaders/WgslModule';
import { color, mediumPhase } from '../../gpu/shaders/math';
import mediumLightSource from '../../gpu/wgsl/media/medium_light.wgsl?raw';
import { LIGHT_LIMIT } from '../lightLimit';
import { lightTransmissionReady } from '../points/lighting';
import { lightsResource } from '../resources';
import { lightChoose, lightIncoming } from './shaders';

/**
 * A luz das fontes num ponto de um meio participante (spec 042, R11): `medium_light` — a fase do meio, a fonte de área
 * pelos pontos dela, a escolha entre muitas fontes e o meio até o ponto. Quem o inclui define a sombra
 * (`medium_light_visibility`): por raio, pelo mapa de sombra, ou atravessando a borda de um meio.
 */
export const mediumLight = wgslModule({
    name: 'medium_light',
    source: mediumLightSource,
    requires: [
        lightsResource,
        LIGHT_LIMIT.module,
        lightIncoming,
        mediumPhase,
        lightChoose,
        color,
        lightTransmissionReady,
    ],
});
