import type { ExtensionParamValue } from '../../../scene/contracts/ExtensionParams';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { defineSetNode, type SetNodeDefinition } from '../../../scene/graph/SetNode';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource, type WgslResource } from '../../../scene/shaders/WgslResource';
import { MeshVertexSchema } from '../../geometry/MeshVertexSchema';
import { setCount } from '../../gpu/compute/shaders';
import boxSource from '../../gpu/wgsl/nodes/set/set_box.wgsl?raw';
import cylinderSource from '../../gpu/wgsl/nodes/set/set_cylinder.wgsl?raw';
import discSource from '../../gpu/wgsl/nodes/set/set_disc.wgsl?raw';
import sphereSource from '../../gpu/wgsl/nodes/set/set_sphere.wgsl?raw';
import transformSource from '../../gpu/wgsl/nodes/set/set_transform.wgsl?raw';
import { MESH, MeshTriangleSchema } from './schemas';
import { setCommon, setResources as R } from './shaders';
import { SetNodeKernels } from './SetNodeKernels';

// As primitivas de malha além da grade e o nó de transformar (spec 049, US4): caixa, esfera, cilindro, cone e disco,
// cada uma por fórmula (o índice dá o vértice e o triângulo), com normais e coordenadas de textura, e triângulos
// anti-horários vistos de fora. Contagem da CPU (= capacidade).

const uniform = { addressSpace: 'uniform' } as const;

const params = (name: string, schema: StructSchema): WgslResource =>
    wgslResource({
        name,
        binding: { uniform: true },
        type: { schema },
        frequency: 'stage',
        provider: 'private',
    });

/** Parâmetros de `set.box`. */
export const BoxParamsSchema = new StructSchema('BoxParams', { size: FieldType.vec4f }, uniform);
/** Parâmetros de `set.sphere`. */
export const SphereParamsSchema = new StructSchema(
    'SphereParams',
    { segments: FieldType.u32, rings: FieldType.u32, radius: FieldType.f32 },
    uniform,
);
/** Parâmetros de `set.cylinder` e de `set.cone`. */
export const CylinderParamsSchema = new StructSchema(
    'CylinderParams',
    {
        segments: FieldType.u32,
        caps: FieldType.u32,
        radius_top: FieldType.f32,
        radius_bottom: FieldType.f32,
        height: FieldType.f32,
    },
    uniform,
);
/** Parâmetros de `set.disc`. */
export const DiscParamsSchema = new StructSchema(
    'DiscParams',
    { segments: FieldType.u32, radius: FieldType.f32 },
    uniform,
);
/** Parâmetros de `set.transform`. */
export const TransformParamsSchema = new StructSchema(
    'SetTransformParams',
    {
        translation: FieldType.vec4f,
        rotation: FieldType.vec4f,
        scale: FieldType.vec4f,
        vertices_slot: FieldType.u32,
    },
    uniform,
);

const boxParams = params('box', BoxParamsSchema);
const sphereParams = params('sphere', SphereParamsSchema);
const cylinderParams = params('cylinder', CylinderParamsSchema);
const discParams = params('disc', DiscParamsSchema);
const transformParams = params('transform_params', TransformParamsSchema);

const primitive = (
    name: string,
    source: string,
    resource: WgslResource,
    schema: StructSchema,
): WgslModule =>
    wgslModule({
        name,
        source,
        requires: [setCommon, resource, R.verticesOut, R.trianglesOut],
        structs: [schema, MeshVertexSchema, MeshTriangleSchema],
    });

const setBox = primitive('set_box', boxSource, boxParams, BoxParamsSchema);
const setSphere = primitive('set_sphere', sphereSource, sphereParams, SphereParamsSchema);
const setCylinder = primitive('set_cylinder', cylinderSource, cylinderParams, CylinderParamsSchema);
const setDisc = primitive('set_disc', discSource, discParams, DiscParamsSchema);
const setTransform = wgslModule({
    name: 'set_transform',
    source: transformSource,
    requires: [setCommon, setCount, transformParams, R.verticesIn, R.verticesOut],
    structs: [TransformParamsSchema, MeshVertexSchema],
});

type Values = Readonly<Record<string, ExtensionParamValue>>;
const int = (v: ExtensionParamValue | undefined, fallback: number, min: number): number =>
    Math.max(min, Math.floor(typeof v === 'number' ? v : fallback));
const num = (v: ExtensionParamValue | undefined, fallback: number): number =>
    typeof v === 'number' ? v : fallback;
const vec = (v: ExtensionParamValue | undefined, fallback: readonly number[]): number[] =>
    fallback.map((d, k) => (v as readonly number[] | undefined)?.[k] ?? d);

/** Uma primitiva: as contagens pelos valores, e o que o uniforme recebe. */
function definePrimitive(options: {
    readonly name: string;
    readonly shader: WgslModule;
    readonly entry: string;
    readonly resource: WgslResource;
    readonly schema: StructSchema;
    readonly params: SetNodeDefinition['params'];
    readonly counts: (values: Values) => { vertices: number; triangles: number };
    readonly write: (values: Values) => Record<string, unknown>;
}): SetNodeDefinition {
    return defineSetNode({
        name: options.name,
        outputs: { mesh: MESH },
        params: options.params,
        capacity: ({ values }) => {
            const n = options.counts(values);
            return { 'mesh.vertices': n.vertices, 'mesh.triangles': n.triangles };
        },
        create: (c) => {
            const k = new SetNodeKernels(c, options.schema);
            const kernel = options.name.slice('set.'.length);
            k.kernel(kernel, options.shader, options.entry, [
                [options.resource, k.params],
                [R.verticesOut, c.output('mesh', 'vertices').buffer],
                [R.trianglesOut, c.output('mesh', 'triangles').buffer],
            ]);
            let invocations = 0;
            return {
                update: () => {
                    const values = c.values();
                    const n = options.counts(values);
                    invocations = Math.max(n.vertices, n.triangles);
                    k.write(options.write(values));
                },
                record: (frame) => {
                    k.direct(frame, options.name, kernel, invocations);
                },
                dispose: () => {
                    k.dispose();
                },
            };
        },
    });
}

/**
 * `set.box`: caixa centrada na origem de lados `size` (padrão 1 × 1 × 1), quatro vértices por face (normais planas, uv
 * de 0 a 1 em cada face). Saída `mesh`: 24 vértices e 12 triângulos.
 */
export const box = definePrimitive({
    name: 'set.box',
    shader: setBox,
    entry: 'box_main',
    resource: boxParams,
    schema: BoxParamsSchema,
    params: { size: { type: 'vec3f', default: [1, 1, 1] } },
    counts: () => ({ vertices: 24, triangles: 12 }),
    write: (values) => ({ size: [...vec(values.size, [1, 1, 1]), 0] }),
});

/** As fatias e os anéis de `set.sphere` (mínimos 3 e 2). */
export function sphereResolution(values: Values): [number, number] {
    return [int(values.segments, 32, 3), int(values.rings, 16, 2)];
}

/**
 * `set.sphere`: esfera de raio `radius` (padrão 1) com `segments` fatias (padrão 32, mínimo 3) e `rings` anéis (padrão
 * 16, mínimo 2), os polos em ±y. Saída `mesh`: (segments + 1)(rings + 1) vértices e 2 · segments · rings triângulos.
 */
export const sphere = definePrimitive({
    name: 'set.sphere',
    shader: setSphere,
    entry: 'sphere_main',
    resource: sphereParams,
    schema: SphereParamsSchema,
    params: {
        radius: { type: 'f32', default: 1 },
        segments: { type: 'u32', default: 32 },
        rings: { type: 'u32', default: 16 },
    },
    counts: (values) => {
        const [s, r] = sphereResolution(values);
        return { vertices: (s + 1) * (r + 1), triangles: 2 * s * r };
    },
    write: (values) => {
        const [segments, rings] = sphereResolution(values);
        return { segments, rings, radius: num(values.radius, 1) };
    },
});

/** As contagens do tronco de cone com `segments` fatias, com ou sem tampas. */
export function cylinderCounts(
    segments: number,
    caps: boolean,
): { vertices: number; triangles: number } {
    return {
        vertices: 2 * (segments + 1) + (caps ? 2 * (segments + 2) : 0),
        triangles: 2 * segments + (caps ? 2 * segments : 0),
    };
}

const cylinderLike = (
    name: 'set.cylinder' | 'set.cone',
    top: (values: Values) => number,
    bottom: string,
) =>
    definePrimitive({
        name,
        shader: setCylinder,
        entry: 'cylinder_main',
        resource: cylinderParams,
        schema: CylinderParamsSchema,
        params: {
            [bottom]: { type: 'f32', default: 1 },
            height: { type: 'f32', default: 2 },
            segments: { type: 'u32', default: 32 },
            caps: { type: 'u32', default: 1 },
        },
        counts: (values) => cylinderCounts(int(values.segments, 32, 3), num(values.caps, 1) !== 0),
        write: (values) => ({
            segments: int(values.segments, 32, 3),
            caps: num(values.caps, 1) !== 0 ? 1 : 0,
            radius_top: top(values),
            radius_bottom: num(values[bottom], 1),
            height: num(values.height, 2),
        }),
    });

/**
 * `set.cylinder`: cilindro de eixo y centrado na origem, de raio `radius` (padrão 1) e altura `height` (padrão 2), com
 * `segments` fatias (padrão 32, mínimo 3) e as duas tampas (`caps`, padrão 1; 0 = sem tampas). Saída `mesh`:
 * 2(segments + 1) vértices e 2 · segments triângulos na lateral, mais 2(segments + 2) e 2 · segments com as tampas.
 */
export const cylinder = cylinderLike('set.cylinder', (values) => num(values.radius, 1), 'radius');

/**
 * `set.cone`: cone de eixo y centrado na origem, com a base de raio `radius` (padrão 1) em y = −height/2 e o vértice em
 * +height/2. As mesmas contagens do cilindro (os triângulos junto ao vértice são degenerados).
 */
export const cone = cylinderLike('set.cone', () => 0, 'radius');

/**
 * `set.disc`: disco de raio `radius` (padrão 1) no plano y = 0, normal +y, com `segments` fatias (padrão 32, mínimo 3).
 * Saída `mesh`: segments + 2 vértices e `segments` triângulos.
 */
export const disc = definePrimitive({
    name: 'set.disc',
    shader: setDisc,
    entry: 'disc_main',
    resource: discParams,
    schema: DiscParamsSchema,
    params: { radius: { type: 'f32', default: 1 }, segments: { type: 'u32', default: 32 } },
    counts: (values) => {
        const s = int(values.segments, 32, 3);
        return { vertices: s + 2, triangles: s };
    },
    write: (values) => ({ segments: int(values.segments, 32, 3), radius: num(values.radius, 1) }),
});

/**
 * `set.transform`: a malha inteira movida — `scale` por eixo (padrão 1; diferente de zero), depois a rotação `rotation`
 * (quatérnio unitário x, y, z, w; padrão a identidade), depois a translação `translation`. As normais seguem pela
 * inversa transposta. Os triângulos são os da entrada, sem cópia.
 */
export const transform = defineSetNode({
    name: 'set.transform',
    inputs: { mesh: MESH },
    outputs: { mesh: MESH },
    params: {
        translation: { type: 'vec3f', default: [0, 0, 0] },
        rotation: { type: 'vec4f', default: [0, 0, 0, 1] },
        scale: { type: 'vec3f', default: [1, 1, 1] },
    },
    capacity: (c) => ({ 'mesh.vertices': c.input('mesh', 'vertices') }),
    counts: { 'mesh.vertices': { same: 'mesh.vertices' } },
    shares: { 'mesh.triangles': 'mesh.triangles' },
    create: (c) => {
        const k = new SetNodeKernels(c, TransformParamsSchema);
        const input = c.input('mesh', 'vertices');
        k.kernel('transform', setTransform, 'transform_main', [
            [transformParams, k.params],
            [R.countsRead, c.counts],
            [R.verticesIn, input.buffer],
            [R.verticesOut, c.output('mesh', 'vertices').buffer],
        ]);
        return {
            update: () => {
                const values = c.values();
                k.write({
                    translation: [...vec(values.translation, [0, 0, 0]), 0],
                    rotation: vec(values.rotation, [0, 0, 0, 1]),
                    scale: [...vec(values.scale, [1, 1, 1]), 0],
                    vertices_slot: input.slot,
                });
            },
            record: (frame) => {
                k.indirect(frame, 'set.transform', 'transform', input.slot);
            },
            dispose: () => {
                k.dispose();
            },
        };
    },
});
