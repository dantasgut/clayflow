import { frameReferenceResource } from '../scene/resources';
import { wgslModule, type WgslModule } from '../../scene/shaders/WgslModule';
import type { BindablePoint } from '../../scene/shaders/bindPoints';
import {
    wgslResource,
    type WgslResource,
    type WgslResourceType,
} from '../../scene/shaders/WgslResource';
import { NONE, WORKGROUP_SIZE } from '../../scene/shaders/engineConstants';
import rayGatherSource from '../gpu/wgsl/raytrace/ray_gather.wgsl?raw';
import rayGatherSpheresSource from '../gpu/wgsl/raytrace/ray_gather_spheres.wgsl?raw';
import { particleEmissionOf } from '../material/shaders';
import rayBoundsSource from '../gpu/wgsl/raytrace/ray_bounds.wgsl?raw';
import rayPrimBoxSource from '../gpu/wgsl/raytrace/ray_prim_box.wgsl?raw';
import rayRefitPrimsSource from '../gpu/wgsl/raytrace/ray_refit_prims.wgsl?raw';
import rayReorderSource from '../gpu/wgsl/raytrace/ray_reorder.wgsl?raw';
import rayInstancesSource from '../gpu/wgsl/raytrace/ray_instances.wgsl?raw';
import raySceneSource from '../gpu/wgsl/raytrace/ray_scene.wgsl?raw';
import rayGeometryReadSource from '../gpu/wgsl/raytrace/ray_geometry_read.wgsl?raw';
import rayBvhReadSource from '../gpu/wgsl/raytrace/ray_bvh_read.wgsl?raw';
import rayHitSource from '../gpu/wgsl/raytrace/ray_hit.wgsl?raw';
import rayDirectSource from '../gpu/wgsl/raytrace/ray_direct.wgsl?raw';
import { closure, closureEval } from '../material/pbr/shaders';
import { lightTransmissionReady, sceneCausticLightingReady } from '../scene/points/lighting';
import { LIGHT_LIMIT, lightIncoming } from '../scene/points/lightContributions';
import { lightChoose } from '../scene/lightSource/shaders';
import { materialPointTypes } from '../material/point/types/shaders';
import { MeshVertexSchema } from '../geometry/MeshVertexSchema';
import {
    lightsResource,
    worldInversesResource,
    worldsResource,
    camerasResource,
    activeCameraResource,
} from '../scene/resources';
import {
    RayBvhSchema,
    RayGeometrySchema,
    RayInstanceSourceSchema,
    RaySceneSchema,
} from './schemas';
import { renderablesResource } from '../scene/resources';
import { poolArenaReader } from '../../scene/shaders/poolArena';
import { standardMaterialsResource } from '../material/renderResources';
import { RenderableSchema } from '../scene/Renderable';
import { VertexAttributesSchema } from '../geometry/VertexAttributesSchema';
import { StandardMaterialSchema } from '../material/StandardMaterialSchema';
import { color, random, xformAffine, positionBlock } from '../gpu/shaders/math';
import { lbvhModules, lbvhResources, rayCommon, rayMorton, rayReduce } from '../gpu/shaders/lbvh';

export { rayCommon, rayMorton };

// Módulos da estrutura de raios (spec 033, R1): as funções comuns, os kernels da construção (privados do
// `RaySceneFlow`) e a consulta `ray_scene`, que qualquer estágio requer — os pools da `RayScene` e o uniform dela são
// fornecidos pela C2.

const pool = (
    name: string,
    schema: WgslResourceType & { readonly schema: unknown },
    access: 'read' | 'read_write',
    frequency: 'frame' | 'stage',
): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type: schema,
        frequency,
        provider: { pool: (schema.schema as { name: string }).name },
    });

/** O uniform da `RayScene` (resolver `RayScene.info`): as faixas nos pools e a raiz da hierarquia de cima. */
export const raySceneInfoResource = wgslResource({
    name: 'ray_scene_info',
    binding: { uniform: true },
    type: { schema: RaySceneSchema },
    frequency: 'frame',
    provider: { consumer: 'RayScene.info' },
});

/** Recursos da consulta: os dois pools da estrutura, leitura. */
export const raySceneResources = Object.freeze({
    geometry: pool('ray_geometry', { schema: RayGeometrySchema, array: true }, 'read', 'frame'),
    bvh: pool('ray_bvh', { schema: RayBvhSchema, array: true }, 'read', 'frame'),
});

/** Leitura da geometria (vértices, triângulos, esferas). */
const rayGeometryRead = wgslModule({
    name: 'ray_geometry_read',
    source: rayGeometryReadSource,
    requires: [rayCommon, raySceneResources.geometry],
});

/** Leitura da hierarquia (nós, hierarquias de baixo, instâncias). */
const rayBvhRead = wgslModule({
    name: 'ray_bvh_read',
    source: rayBvhReadSource,
    requires: [rayCommon, raySceneResources.bvh],
});

/**
 * Consulta da estrutura de raios: `ray_scene_hit(origin, dir, t_max) -> RayHit` e `ray_scene_occluded(origin, dir,
 * t_max) -> bool` (spec 033, FR-003). O contrato não expõe a origem da geometria; liga dois buffers de storage.
 */
export const rayScene = wgslModule({
    name: 'ray_scene',
    source: raySceneSource,
    requires: [rayCommon, rayGeometryRead, rayBvhRead, raySceneInfoResource, xformAffine],
});

/** Leitura das instâncias (o material copiado nelas), para quem sombreia os acertos. */
export const rayInstanceRead = rayBvhRead;

const priv = (name: string, access: 'read' | 'read_write', type: WgslResourceType): WgslResource =>
    wgslResource({
        name,
        binding: { storage: access },
        type,
        frequency: 'stage',
        provider: 'private',
    });

const poolStage = (
    name: string,
    schema: WgslResourceType & { readonly schema: unknown },
    access: 'read' | 'read_write',
): WgslResource => pool(name, schema, access, 'stage');

/**
 * Recursos da construção (privados do `RaySceneFlow`, ligados por hierarquia): os parâmetros (uma região por
 * hierarquia, offset dinâmico), a geometria de origem, os temporários (caixas, caixa do conjunto, chaves, valores, pais,
 * contadores, origens das instâncias) e os pools da estrutura em escrita.
 */
export const rayBuildResources = Object.freeze({
    ...lbvhResources,
    srcVertices: priv('src_vertices', 'read', { schema: MeshVertexSchema, array: true }),
    srcIndices: priv('src_indices', 'read', { wgsl: 'u32', array: true }),
    srcIndirect: priv('src_indirect', 'read', { wgsl: 'u32', array: true }),
    srcParticles: priv('src_particles', 'read', { wgsl: 'vec4f', array: true }),
    tris: priv('ray_tris', 'read_write', { wgsl: 'vec4u', array: true }),
    instanceSources: priv('ray_instance_sources', 'read', {
        schema: RayInstanceSourceSchema,
        array: true,
    }),
    geometryOut: poolStage(
        'ray_geometry_out',
        { schema: RayGeometrySchema, array: true },
        'read_write',
    ),
    bvhOut: poolStage('ray_bvh_out', { schema: RayBvhSchema, array: true }, 'read_write'),
});

const B = rayBuildResources;

/** Cópia dos vértices, dos triângulos e das partículas para os pools da estrutura. */
export const rayGather = wgslModule({
    name: 'ray_build_gather',
    source: rayGatherSource,
    requires: [
        positionBlock,
        NONE.module,
        WORKGROUP_SIZE.module,
        rayCommon,
        B.build,
        B.srcVertices,
        B.srcIndices,
        B.srcIndirect,
        B.geometryOut,
    ],
});

const sphereGathers = new WeakMap<WgslModule, WgslModule>();

/**
 * Cópia das partículas de um corpo para a estrutura, como esferas com a luz que cada uma emite (spec 047, T068;
 * `ray_gather_spheres.wgsl`). `look`: o módulo do desenho do layout dos atributos do corpo. Memorizado por módulo.
 */
export function rayGatherSpheresOf(look: WgslModule): WgslModule {
    let out = sphereGathers.get(look);
    if (out === undefined) {
        out = wgslModule({
            name: `ray_build_gather_spheres:${look.name}`,
            source: rayGatherSpheresSource,
            requires: [
                positionBlock,
                NONE.module,
                WORKGROUP_SIZE.module,
                rayCommon,
                B.build,
                B.srcParticles,
                B.geometryOut,
                look,
                particleEmissionOf(look),
            ],
        });
        sphereGathers.set(look, out);
    }
    return out;
}

/** Caixa de uma primitiva (triângulo ou esfera). */
const rayPrimBox = wgslModule({
    name: 'ray_build_prim_box',
    source: rayPrimBoxSource,
    requires: [rayCommon, rayGeometryRead, B.build],
});

/** Caixas das primitivas e a caixa do conjunto. */
export const rayBounds = wgslModule({
    name: 'ray_build_bounds',
    source: rayBoundsSource,
    requires: [WORKGROUP_SIZE.module, rayCommon, rayPrimBox, rayReduce, B.build, B.aabbs],
});

/** A hierarquia (nós internos e folhas) e as caixas de baixo para cima, nos nós do pool da estrutura. */
export const { lbvh: rayLbvh, refit: rayRefit } = lbvhModules(B.bvhOut);

/** As caixas das folhas de triângulos e de esferas, da geometria copiada. */
export const rayRefitPrims = wgslModule({
    name: 'ray_build_refit_prims',
    source: rayRefitPrimsSource,
    requires: [rayRefit, rayPrimBox],
});

/** Triângulos na ordem das folhas. */
export const rayReorder = wgslModule({
    name: 'ray_build_reorder',
    source: rayReorderSource,
    requires: [WORKGROUP_SIZE.module, rayCommon, B.build, B.valuesRead, B.geometryOut, B.tris],
});

/** Instâncias da hierarquia de cima. */
const rayInstancesWith = (reference: WgslModule): WgslModule =>
    wgslModule({
        name: 'ray_build_instances',
        source: rayInstancesSource,
        requires: [
            positionBlock,
            reference,
            WORKGROUP_SIZE.module,
            NONE.module,
            rayCommon,
            rayReduce,
            xformAffine,
            B.build,
            worldInversesResource,
            B.instanceSources,
            worldsResource,
            renderablesResource,
            standardMaterialsResource,
            B.bvhOut,
            B.aabbs,
        ],
        structs: [RenderableSchema, StandardMaterialSchema],
    });

const RAY_REFERENCE_STRUCT = `struct RayReference {
    block: vec4i,
    origin: vec3f,
    motion: vec3f,
}`;

/** O referencial do quadro da estrutura de raios (spec 044): a câmera ativa. */
const rayCameraReference = wgslModule({
    name: 'ray_reference',
    requires: [camerasResource, activeCameraResource],
    source: `${RAY_REFERENCE_STRUCT}

fn ray_reference() -> RayReference {
    let c = cameras[active_camera.slot];
    return RayReference(c.block, c.origin.xyz, c.motion.xyz);
}`,
});

/** O referencial numa cena sem câmera: a origem do mundo. */
const rayOriginReference = wgslModule({
    name: 'ray_reference',
    source: `${RAY_REFERENCE_STRUCT}

fn ray_reference() -> RayReference {
    return RayReference(vec4i(0), vec3f(0.0), vec3f(0.0));
}`,
});

/** O referencial da estrutura de raios, para quem a consulta de fora dela (spec 049): com a câmera ativa ou sem câmera. */
export const rayReferences = Object.freeze({
    camera: rayCameraReference,
    origin: rayOriginReference,
});

/**
 * O ponto do referencial da estrutura de raios para quem a consulta de fora do `RaySceneFlow` (spec 049): o pronto é o da
 * câmera ativa; numa cena sem câmera a estrutura é feita no referencial da origem, e quem consulta troca o ponto por
 * `rayReferences.origin`.
 */
export const rayReferencePoint: BindablePoint = Object.freeze({
    name: 'ray_reference',
    ready: rayCameraReference,
});

/** As instâncias da hierarquia de cima, com a câmera ativa (`camera`) ou sem câmera (`origin`). */
export const rayInstances = Object.freeze({
    camera: rayInstancesWith(rayCameraReference),
    origin: rayInstancesWith(rayOriginReference),
});

/** Os atributos por vértice das geometrias de grafo (spec 049), lidos no acerto: o pool, que existe mesmo vazio. */
const rayHitAttributesPool = wgslResource({
    name: 'ray_hit_attributes',
    binding: { storage: 'read' },
    type: { schema: VertexAttributesSchema, array: true },
    frequency: 'stage',
    provider: { pool: VertexAttributesSchema.name },
});

/** Os atributos por vértice no acerto, lidos do pool (a maioria dos traçados). */
const rayHitAttributesReady = wgslModule({
    name: 'ray_hit_attributes_of',
    source: `/** Os atributos por vértice (os oito números) no ponto do acerto: o triângulo e as baricêntricas dão os três vértices. */
fn ray_hit_attributes_of(hit: RayHit, inst: RayInstance) -> array<vec4f, 2> {
    var out = array<vec4f, 2>(vec4f(0.0), vec4f(0.0));
    if (inst.ids.y == NONE) { return out; }
    let record = renderables[inst.ids.y];
    let bw = ray_scene_info.blasFirst + inst.ids.x * RAY_BLAS_WORDS;
    if (record.attributeSlot != NONE && ray_blas_a(bw).w == RAY_KIND_TRIANGLES) {
        let base = ray_blas_b(bw).x;
        let tri = ray_triangle_at(ray_scene_info.triangleFirst + (ray_blas_a(bw).y + hit.primitive) * RAY_TRIANGLE_WORDS);
        let w = vec3f(1.0 - hit.bary.x - hit.bary.y, hit.bary.x, hit.bary.y);
        let va = ray_hit_attributes[record.attributeSlot + tri.x - base];
        let vb = ray_hit_attributes[record.attributeSlot + tri.y - base];
        let vc = ray_hit_attributes[record.attributeSlot + tri.z - base];
        out[0] = va.a * w.x + vb.a * w.y + vc.a * w.z;
        out[1] = va.b * w.x + vb.b * w.y + vc.b * w.z;
    }
    if (record.instanceAttributeSlot != NONE) {
        let a = ray_hit_attributes[record.instanceAttributeSlot];
        out[0] = a.a;
        out[1] = a.b;
    }
    return out;
}
`,
    requires: [rayScene, rayInstanceRead, renderablesResource, rayHitAttributesPool],
    structs: [RenderableSchema, VertexAttributesSchema],
});

/**
 * O acerto sem atributos por vértice (zeros): o traçado cujo kernel já usa todos os buffers de storage que o adaptador
 * dá (o acerto dos fótons das cáusticas) não liga o pool deles.
 */
export const rayHitNoAttributes = wgslModule({
    name: 'ray_hit_attributes_none',
    source: `fn ray_hit_attributes_of(hit: RayHit, inst: RayInstance) -> array<vec4f, 2> {
    return array<vec4f, 2>(vec4f(0.0), vec4f(0.0));
}`,
    requires: [rayScene, rayInstanceRead],
});

/** O ponto dos atributos por vértice no acerto: o pronto lê o pool; `rayHitNoAttributes` o troca por zeros. */
export const rayHitAttributesPoint: BindablePoint = Object.freeze({
    name: 'ray_hit_attributes_of',
    ready: rayHitAttributesReady,
});

const rayHitWith = (name: string, attributes: WgslModule): WgslModule =>
    wgslModule({
        name,
        source: rayHitSource,
        requires: [
            positionBlock,
            frameReferenceResource,
            rayScene,
            rayInstanceRead,
            materialPointTypes,
            closure,
            attributes,
        ],
        structs: [StandardMaterialSchema],
    });

/** `ray_hit_surface(hit, time, width)`: a referência do material no ponto atingido (avaliado fora, na onda). */
export const rayHit = rayHitWith('ray_hit', rayHitAttributesPoint.ready);

/**
 * Luz direta num ponto atingido (spec 033 R2, comum na spec 034): `ray_direct(c, p, n, v, slots, seed, share, reach)` —
 * as luzes do pool com raio de sombra pela estrutura; a iluminação global e a refração passam a contagem de slots
 * usados e a fração do pixel que o ponto carrega (os pontos por fonte de área na proporção dela). `reach`: quando a
 * origem do raio que atingiu o ponto junta os pontos de luz refletida (spec 042), o raio leva só a parte da luz de
 * cada fonte que não cabe a eles (`light_source_ray_part`).
 * `ray_direct_marked` dá também a luz tapada por instâncias que se moveram (a marca da sombra que muda).
 */
export const rayDirect = wgslModule({
    name: 'ray_direct',
    source: rayDirectSource,
    requires: [
        random,
        color,
        NONE.module,
        closure,
        closureEval,
        rayScene,
        rayInstanceRead,
        lightsResource,
        LIGHT_LIMIT.module,
        lightIncoming,
        lightChoose,
        lightTransmissionReady,
        sceneCausticLightingReady,
    ],
});
