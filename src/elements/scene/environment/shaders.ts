import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import type { SceneContribution } from '../../../scene/shaders/WgslPoint';
import { constants } from '../../gpu/shaders/math';
import environmentMapSource from '../../gpu/wgsl/environment/environment_map.wgsl?raw';
import environmentLightSource from '../../gpu/wgsl/environment/environment_light.wgsl?raw';
import environmentPrefilterSource from '../../gpu/wgsl/environment/environment_prefilter.wgsl?raw';
import environmentPrefilterCommonSource from '../../gpu/wgsl/environment/environment_prefilter_common.wgsl?raw';
import environmentBaseSource from '../../gpu/wgsl/environment/environment_base.wgsl?raw';
import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { closure, closureEval } from '../../material/pbr/shaders';
import {
    lightTransmissionReady,
    sceneAmbientLightingPoint,
    sceneBackgroundPoint,
    sceneDirectLightingPoint,
    sceneEnvironmentPoint,
} from '../points/lighting';
import { sceneAmbientPoint } from '../points/media';
import { EnvironmentMapSchema } from './schema';

// A imagem do mundo (spec 039 refeita): os recursos (resolvers `EnvironmentMap.*`), a amostragem e as contribuições ao
// ambiente dos raios e ao fundo.

/** Parâmetros (resolver `EnvironmentMap.params`). */
export const environmentParamsResource = wgslResource({
    name: 'environment',
    binding: { uniform: true },
    type: { schema: EnvironmentMapSchema },
    frequency: 'frame',
    provider: { consumer: 'EnvironmentMap.params' },
});

/** A imagem (resolver `EnvironmentMap.image`). */
export const environmentImageResource = wgslResource({
    name: 'environment_image',
    binding: { texture: { sample: 'f32' } },
    frequency: 'frame',
    provider: { consumer: 'EnvironmentMap.image' },
});

/** O amostrador com filtro, repetido na horizontal (resolver `EnvironmentMap.sampler`). */
export const environmentSamplerResource = wgslResource({
    name: 'environment_sampler',
    binding: { sampler: 'filtering' },
    frequency: 'frame',
    provider: { consumer: 'EnvironmentMap.sampler' },
});

/** A radiância da imagem numa direção. */
export const environmentMap = wgslModule({
    name: 'environment_map',
    source: environmentMapSource,
    requires: [
        constants,
        environmentParamsResource,
        environmentImageResource,
        environmentSamplerResource,
    ],
});

/** A imagem como ambiente dos raios que escapam. */
const environmentScene = wgslModule({
    name: 'environment_scene_environment',
    requires: [environmentMap],
    source: `fn scene_environment(dir: vec3f) -> vec3f {
    return environment_radiance(dir);
}`,
});

/** A imagem como fundo visível. */
const environmentBackground = wgslModule({
    name: 'environment_scene_background',
    requires: [environmentMap],
    source: `fn scene_background(dir: vec3f) -> vec3f {
    return environment_radiance(dir);
}`,
});

/** A base da luz preparada: a imagem reduzida, em texels (a panorâmica 2 × 1). */
export const ENVIRONMENT_BASE_SIZE = [128, 64] as const;
/** Faixas da radiância média num cone (a abertura da faixa k: a máxima vezes ((k + 1)/níveis)²). */
export const ENVIRONMENT_SPECULAR_LEVELS = 5;
/** Tamanho da textura da luz preparada: as faixas especulares e a da irradiância, empilhadas na vertical. */
export const ENVIRONMENT_LIGHT_SIZE = [
    ENVIRONMENT_BASE_SIZE[0],
    ENVIRONMENT_BASE_SIZE[1] * (ENVIRONMENT_SPECULAR_LEVELS + 1),
] as const;

/** O arranjo da luz preparada, comum à preparação e à leitura. */
const environmentLightLayout = wgslModule({
    name: 'environment_light_layout',
    source: `const ENVIRONMENT_BASE: vec2u = vec2u(${ENVIRONMENT_BASE_SIZE[0]}u, ${ENVIRONMENT_BASE_SIZE[1]}u);
const ENVIRONMENT_BASE_TAPS: u32 = 16u;
const ENVIRONMENT_SPECULAR_LEVELS: u32 = ${ENVIRONMENT_SPECULAR_LEVELS}u;
/** A maior abertura de cone guardada (rad). */
const ENVIRONMENT_CONE_MAX: f32 = 1.4142135;`,
});

/** A luz preparada da imagem (resolver `EnvironmentMap.light`): as faixas especulares e a irradiância. */
export const environmentLightResource = wgslResource({
    name: 'environment_light_tex',
    binding: { texture: { sample: 'f32' } },
    frequency: 'frame',
    provider: { consumer: 'EnvironmentMap.light' },
});

/** As saídas e a leitura privadas da preparação (`EnvironmentFlow`). */
export const environmentPrefilterResources = Object.freeze({
    baseOut: wgslResource({
        name: 'environment_base_out',
        binding: { storageTexture: { format: 'rgba16float', access: 'write' } },
        frequency: 'stage',
        provider: 'private',
    }),
    base: wgslResource({
        name: 'environment_base_tex',
        binding: { texture: { sample: 'f32' } },
        frequency: 'stage',
        provider: 'private',
    }),
    lightOut: wgslResource({
        name: 'environment_light_out',
        binding: { storageTexture: { format: 'rgba16float', access: 'write' } },
        frequency: 'stage',
        provider: 'private',
    }),
});

/** A direção de cada ponto da panorâmica (a preparação). */
const environmentPrefilterCommon = wgslModule({
    name: 'environment_prefilter_common',
    source: environmentPrefilterCommonSource,
    requires: [constants],
});

/** A base da luz: a imagem reduzida pela média de cada texel (`environment_base_main`). */
export const environmentBaseKernel = wgslModule({
    name: 'environment_base',
    source: environmentBaseSource,
    requires: [
        WORKGROUP_SIZE.module,
        constants,
        environmentLightLayout,
        environmentImageResource,
        environmentSamplerResource,
        environmentPrefilterResources.baseOut,
    ],
});

/** As faixas da luz: a radiância média em cones de várias aberturas e a irradiância (`environment_light_main`). */
export const environmentLightKernel = wgslModule({
    name: 'environment_light_prefilter',
    source: environmentPrefilterSource,
    requires: [
        WORKGROUP_SIZE.module,
        constants,
        environmentLightLayout,
        environmentPrefilterCommon,
        environmentPrefilterResources.base,
        environmentPrefilterResources.lightOut,
    ],
});

/** A irradiância e a radiância filtrada da imagem, lidas da luz preparada. */
const environmentLight = wgslModule({
    name: 'environment_light',
    source: environmentLightSource,
    requires: [
        constants,
        environmentLightLayout,
        environmentMap,
        environmentParamsResource,
        environmentLightResource,
        environmentSamplerResource,
    ],
});

/**
 * A luz da imagem numa superfície (spec 042, T055): a irradiância nas direções dos lobos difusos e a radiância
 * média no cone de cada lobo especular (a abertura pelo `closure_lobe_angle` do material), pelo `closure_indirect`,
 * atenuadas pelo meio da luz ambiente.
 */
const environmentSurfaceLighting = wgslModule({
    name: 'environment_surface_lighting',
    requires: [closure, closureEval, NONE.module, environmentLight, lightTransmissionReady],
    source: `fn environment_surface_lighting(c: Closure, p: vec3f, n: vec3f, v: vec3f) -> vec3f {
    let nb = closure_lobe_normal(c.normal, n, v);
    let nc = closure_lobe_normal(c.coat_normal, n, v);
    let light = IndirectLight(
        environment_irradiance(nb),
        environment_irradiance(-nb),
        environment_cone(closure_specular_dir(c, n, v), closure_lobe_angle(c.specular_roughness)),
        environment_cone(closure_coat_dir(c, n, v), closure_lobe_angle(c.coat_roughness)),
        environment_irradiance(nc),
    );
    return closure_indirect(c, n, v, light) * light_transmission(NONE, p);
}`,
});

/** A luz da imagem no desenho (`scene_direct_lighting`). */
const environmentLighting = wgslModule({
    name: 'scene_lighting_environment',
    requires: [closure, environmentSurfaceLighting],
    source: `fn scene_direct_lighting(c: Closure, p: vec3f, n: vec3f, v: vec3f) -> vec3f {
    return environment_surface_lighting(c, p, n, v);
}`,
});

/** A luz da imagem nos acertos dos raios (`scene_ambient_lighting`): a mesma do desenho. */
const environmentRayLighting = wgslModule({
    name: 'scene_ambient_lighting_environment',
    requires: [closure, environmentSurfaceLighting],
    source: `fn scene_ambient_lighting(c: Closure, p: vec3f, n: vec3f, v: vec3f) -> vec3f {
    return environment_surface_lighting(c, p, n, v);
}`,
});

/** A luz da imagem como radiância média de todas as direções (o que os meios espalham): a de cima e a de baixo. */
const environmentAmbient = wgslModule({
    name: 'scene_ambient_environment',
    requires: [NONE.module, environmentLight, lightTransmissionReady],
    source: `fn scene_ambient(p: vec3f) -> vec3f {
    let up = environment_irradiance(vec3f(0.0, 1.0, 0.0));
    let down = environment_irradiance(vec3f(0.0, -1.0, 0.0));
    return 0.5 * (up + down) * light_transmission(NONE, p);
}`,
});

/**
 * Contribuições de um `EnvironmentMap`: o ambiente dos raios sempre; o fundo quando `background()`; com `lights()` (sem
 * iluminação global e com a luz preparada, spec 042), a luz da imagem nas superfícies — no desenho e nos acertos dos
 * raios — e nos meios.
 */
export function environmentContributions(
    background: () => boolean,
    lights: () => boolean,
): readonly SceneContribution[] {
    return [
        {
            point: sceneDirectLightingPoint,
            order: 10,
            pools: [],
            build: () => (lights() ? environmentLighting : undefined),
        },
        {
            point: sceneAmbientLightingPoint,
            order: 10,
            pools: [],
            build: () => (lights() ? environmentRayLighting : undefined),
        },
        {
            point: sceneAmbientPoint,
            order: 10,
            pools: [],
            build: () => (lights() ? environmentAmbient : undefined),
        },
        { point: sceneEnvironmentPoint, order: 10, pools: [], build: () => environmentScene },
        {
            point: sceneBackgroundPoint,
            order: 10,
            pools: [],
            build: () => (background() ? environmentBackground : undefined),
        },
    ];
}
