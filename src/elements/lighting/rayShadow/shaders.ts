import { NONE } from '../../../scene/shaders/engineConstants';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import lightRayShadowSource from '../../gpu/wgsl/lighting/light_ray_shadow.wgsl?raw';
import { random } from '../../gpu/shaders/math';
import { rayScene } from '../../raytrace/shaders';
import { lightIncoming } from '../../scene/lightSource/shaders';
import { lightShadowViewReady } from '../../scene/points/lighting';
import {
    activeCameraResource,
    camerasResource,
    lightsResource,
    timeResource,
} from '../../scene/resources';

/**
 * `light_visibility` por um raio por ponto e por quadro, para a luz com sombra pedida que não tem a sombra do método
 * dela (spec 042, T084; `light_ray_shadow.wgsl`).
 */
const lightRayShadowVisibility = wgslModule({
    name: 'light_ray_shadow_visibility',
    source: lightRayShadowSource,
    requires: [
        NONE.module,
        activeCameraResource,
        random,
        timeResource,
        camerasResource,
        lightsResource,
        lightIncoming,
        rayScene,
        lightShadowViewReady,
    ],
});

/** Contribuição ao ponto `light_visibility`: a sombra por raio (`light_ray_shadow_visibility`). */
export const lightRayShadow = wgslModule({
    name: 'light_ray_shadow',
    source: 'fn light_visibility(light: u32, p: vec3f, n: vec3f) -> f32 {\n    return light_ray_shadow_visibility(light, p, n);\n}',
    requires: [lightRayShadowVisibility],
});
