import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { wgslResource, type WgslResourceType } from '../../../scene/shaders/WgslResource';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { BoxCollider } from './BoxCollider';
import { CapsuleCollider } from './CapsuleCollider';
import { ConeCollider } from './ConeCollider';
import { CylinderCollider } from './CylinderCollider';
import { PlaneCollider } from './PlaneCollider';
import { SphereCollider } from './SphereCollider';
import { SurfaceCollider } from './SurfaceCollider';
import { CollisionExtraShapeSchema } from '../collision/schemas';
import { RigidReactionSchema } from '../bodies/schemas/RigidReactionSchema';

/** A chave do pool do campo das superfícies. */
const SURFACE_CELL_POOL = SurfaceCollider.cellSchema.name;

/**
 * O uniforme da cena de colisão (`CollisionScene` no WGSL, variável `collider_counts`): as contagens dos pools de
 * collider, o início do campo de cada superfície e a âncora do domínio das partículas. A tabela de formas segue a
 * ordem planos, caixas, esferas, cápsulas, cilindros, cones, superfícies.
 */
export const CollisionSceneSchema = new StructSchema('CollisionScene', {
    plane_count: FieldType.u32,
    box_count: FieldType.u32,
    sphere_count: FieldType.u32,
    /** Colliders de cápsula (spec 046, R2). */
    capsule_count: FieldType.u32,
    surface_count: FieldType.u32,
    /** Formas sem pool de tipo (o casco convexo, as filhas das composições): o descritor `extra`. */
    extra_count: FieldType.u32,
    /** Colliders de cilindro e de cone (spec 046, R2). */
    cylinder_count: FieldType.u32,
    cone_count: FieldType.u32,
    /** Início do campo de cada colisor de superfície no pool (até `MAX_SURFACE_COLLIDERS`, 4 por vetor). */
    surface_first0: FieldType.vec4u,
    surface_first1: FieldType.vec4u,
    surface_first2: FieldType.vec4u,
    surface_first3: FieldType.vec4u,
    /**
     * A âncora do domínio das partículas (spec 044): os colliders entram nas contas delas pela diferença exata até ela
     * (a pose, o plano); a superfície, pela posição absoluta em f32.
     */
    anchor: FieldType.vec4i,
});

/** O nome do resolvedor do pool `poolKey` lido com a cena de colisão (`CollisionPoolResolver`). */
export const collisionPoolConsumer = (poolKey: string): string => `CollisionScene.pool.${poolKey}`;

/** Um dado derivado da cena de colisão: o descritor `descriptor` do singleton no slot `collision` do estágio. */
const derived = (
    name: string,
    descriptor: string,
    type: WgslResourceType,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: 'read' },
        type,
        frequency: 'stage',
        provider: { slot: 'collision', descriptor },
    });

/** Um pool lido com a cena de colisão: o pool, ou o buffer mínimo da cena de colisão se a cena não o tem. */
const pooled = (
    name: string,
    poolKey: string,
    type: WgslResourceType,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: 'read' },
        type,
        frequency: 'stage',
        provider: { consumer: collisionPoolConsumer(poolKey) },
    });

/**
 * Recursos da geometria do contato (spec 046, R1): os dados derivados vêm do singleton `CollisionScene` pelo slot
 * `collision` do estágio (`slot.singleton(CollisionScene.schema)`); os pools tipados, os corpos donos e o campo das
 * superfícies, dos pools da cena. Nenhum estágio os liga à mão.
 */
export const colliderResources = Object.freeze({
    counts: wgslResource({
        name: 'collider_counts',
        binding: { uniform: true },
        type: { schema: CollisionSceneSchema },
        frequency: 'stage',
        provider: { slot: 'collision', descriptor: 'counts' },
    }),
    planes: pooled('collider_planes', PlaneCollider.schema.name, {
        schema: PlaneCollider.schema,
        array: true,
    }),
    boxes: pooled('collider_boxes', BoxCollider.schema.name, {
        schema: BoxCollider.schema,
        array: true,
    }),
    spheres: pooled('collider_spheres', SphereCollider.schema.name, {
        schema: SphereCollider.schema,
        array: true,
    }),
    capsules: pooled('collider_capsules', CapsuleCollider.schema.name, {
        schema: CapsuleCollider.schema,
        array: true,
    }),
    cylinders: pooled('collider_cylinders', CylinderCollider.schema.name, {
        schema: CylinderCollider.schema,
        array: true,
    }),
    cones: pooled('collider_cones', ConeCollider.schema.name, {
        schema: ConeCollider.schema,
        array: true,
    }),
    /**
     * O dono e a superfície física (spec 034) de cada forma dos pools de tipo, na ordem deles (planos, caixas, esferas,
     * cápsulas, cilindros, cones, superfícies): duas palavras por forma — o corpo dono (`NONE`: parada) e a entrada na
     * tabela das `SurfacePhysics` (0 a padrão, k + 1 a k-ésima). Lido por quem grava a tabela de formas.
     */
    meta: derived('collider_meta', 'meta', { wgsl: 'u32', array: true }),
    /** As formas sem pool de tipo (o casco convexo, as filhas das composições), para quem grava a tabela de formas. */
    extra: derived('collider_extra', 'extra', { schema: CollisionExtraShapeSchema, array: true }),
    /** A arena de cascos (`collision_hull.wgsl`): os vértices, as faces e as arestas de cada casco convexo. */
    hulls: derived('collision_hulls', 'hulls', { wgsl: 'u32', array: true }),
    bodies: pooled('collider_bodies', LCPSchema.name, { schema: LCPSchema, array: true }),
    surfaceField: pooled('collider_surface_field', SURFACE_CELL_POOL, { wgsl: 'f32', array: true }),
    /**
     * O índice das formas (spec 046, R3 e R4; `collision_layout.wgsl`): a tabela de formas — a caixa, o dono, a
     * superfície física — e a grade delas, num buffer só, gravado na GPU pelo `CollisionIndexFlow` a cada quadro.
     */
    index: wgslResource({
        name: 'collision_index',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'collision', descriptor: 'index' },
    }),
    /**
     * A reação nos corpos donos (P7): o impulso que cada corpo rígido recebe de quem ele empurra, somado em ponto fixo
     * (8 palavras por corpo, no slot dele — o pool `RigidReaction`).
     */
    reaction: wgslResource({
        name: 'collider_reaction',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<i32>', array: true },
        frequency: 'stage',
        provider: { consumer: collisionPoolConsumer(RigidReactionSchema.name) },
    }),
});
