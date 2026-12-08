import { NONE } from '../../../scene/shaders/engineConstants';
import { Transform } from '../../scene/Transform';
import { splitPosition } from '../../../scene/descriptors/blockPosition';
import { sourceOfDescriptor } from '../../../scene/consumers/strategies/sourceOfDescriptor';
import { Geometry } from '../../geometry/Geometry';
import { MPMSoftSchema } from '../../../elements/physics/bodies/schemas/MPMSoftSchema';
import { FEMSchema } from '../../../elements/physics/bodies/schemas/FEMSchema';
import { XPBDSoftSchema } from '../../../elements/physics/bodies/schemas/XPBDSoftSchema';
import { use, type FrameAccess } from '../../../scene/flows/frameAccess';
import { WORKGROUP_SIZE as ENGINE_WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import type {
    AnyBufferSpec,
    EngineCore,
    Frame,
    StagingBufferSpec,
    StorageBufferSpec,
} from '../../../scene/contracts/gpu';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { FlowWork, type WorkContext } from '../../../scene/flows/FlowWork';
import { Flow } from '../../../scene/flows/Flow';
import type { BindingSource, BoundFlow, TransitionContext } from '../../../scene/flows/FlowBinding';
import type { FlowContext } from '../../../scene/flows/FlowRegistry';
import type { FlowTransitions } from '../../../scene/flows/FlowTransitions';
import { slot, type EntitiesSlot, type SlotMap, type WorkSlot } from '../../../scene/flows/slots';
import type { WgslResource } from '../../../scene/shaders/WgslResource';
import type { EntityId } from '../../../scene/world/EntityId';
import { PerStepUniforms } from '../../gpu/compute/PerStepUniforms';
import { wordBuffer } from '../../gpu/compute/schemas';
import { SurfaceGeometry } from '../../geometry/SurfaceGeometry';
import { SoftBody } from '../bodies/SoftBody';
import { SoftSurfaceParamsSchema } from '../schemas/softSurface';
import { softFaceNormals, softSurfaceResources, softVertexWrite } from '../shaders/softSurface';

const WORKGROUP_SIZE = ENGINE_WORKGROUP_SIZE.value;
const R = softSurfaceResources;

/** Slots do estágio de superfície de corpos moles. */
export interface SoftSurfaceSlots extends SlotMap {
    /** Corpos moles com superfície; o estágio é o escritor dos vértices dela. */
    readonly surfaces: EntitiesSlot;
    /** O espaço de trabalho: as normais de face de cada corpo e as regiões de parâmetros (spec 039). */
    readonly work: WorkSlot<SoftSurfaceWork>;
}

/** Resource de trabalho do `SoftSurfaceFlow` (spec 039). */
class SoftSurfaceWork extends FlowWork {
    static readonly schema = new StructSchema('SoftSurfaceWork', {});
}

/** Id do descritor das normais de face do corpo da entidade `id` no trabalho. */
const facesId = (id: EntityId): string => `soft_surface_faces:${id}`;

type Ctx = TransitionContext<SoftSurfaceSlots>;

/** Superfície de um corpo: as normais de face (descritor do trabalho) e os dois kernels ligados aos buffers dela. */
interface Surface {
    readonly entity: EntityId;
    readonly body: SoftBody;
    readonly geometry: SurfaceGeometry;
    readonly faces: StorageBufferSpec;
    /** Pool de partículas ligado aos kernels (recriados quando o pool cresce). */
    particles: StorageBufferSpec;
    normals: string;
    vertices: string;
}

/**
 * SoftSurfaceFlow — vértices da superfície dos corpos moles na GPU (spec 008, research R5): a cada quadro, por corpo,
 * `soft_face_normals` (normal de cada triângulo a partir das posições da faixa do corpo no pool de partículas) e
 * `soft_vertex_write` (posição e normal média das faces adjacentes no vertex buffer da `SurfaceGeometry`). A geometria
 * é desenhada pelo forward e pela sombra como qualquer outra; a CPU não envia vértices depois da inserção.
 *
 * Fase `transform` (depois da física, antes da sombra e do forward). O estágio declara a posse dos vértices (`owns`). Os
 * kernels são criados quando o corpo entra e recriados quando o pool de partículas cresce (detectado em
 * `framePrepare`); os parâmetros (uma região por corpo, offset dinâmico) são escritos quando os corpos mudam.
 */
export class SoftSurfaceFlow extends Flow<SoftSurfaceSlots, 'idle'> {
    readonly type = 'SoftSurfaceFlow';
    /** O que o estágio alcança sem slot nem recurso de shader que o mostre (spec 043). */
    override readonly uses: readonly FrameAccess[] = [
        use.pool(XPBDSoftSchema.name),
        use.pool(FEMSchema.name),
        use.pool(MPMSoftSchema.name),
        use.resource(Geometry, 'indices', { scope: 'entities' }),
        use.resource(Geometry, 'adjacency', { scope: 'entities' }),
    ];
    readonly slots: SoftSurfaceSlots;
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<'idle', Ctx>;

    private readonly core: EngineCore;
    private readonly resources: ResourceDirectory;
    private readonly work: WorkContext;
    private readonly params: PerStepUniforms;
    private readonly surfaces = new Map<EntityId, Surface>();
    /** Triângulos de cada corpo com normais de face no trabalho (o tamanho do descritor dele). */
    private readonly faceCounts = new Map<EntityId, number>();
    private order: Surface[] = [];
    /** O `Transform` de cada entidade com superfície (spec 044: os vértices relativos a ele). */
    private readonly transforms = new Map<EntityId, Transform>();
    private paramsDirty = false;

    constructor(ctx: FlowContext) {
        super();
        this.core = ctx.core;
        this.resources = ctx.resources;
        const work = new SoftSurfaceWork();
        this.work = { core: ctx.core, resources: ctx.resources, work };
        this.slots = {
            surfaces: slot.entities({
                all: [SoftBody, SurfaceGeometry],
                owns: [[SurfaceGeometry, 'vertices']],
            }),
            work: slot.work(() => work),
        };
        // As normais de face: um descritor por corpo (vec4 por triângulo).
        work.use({
            descriptors: () =>
                [...this.faceCounts].map(([id, triangles]) =>
                    wordBuffer(facesId(id), triangles * 16),
                ),
        });
        this.params = new PerStepUniforms(this.work, {
            id: 'soft_surface_params',
            schema: SoftSurfaceParamsSchema,
        });
        this.params.reserve(1);
        this.transitions = {
            '*': {
                slotsResolved: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.track(
                            c.bound.slots.surfaces.entries.map((e) => e.entityId),
                            [],
                            c,
                        );
                    },
                },
                entitiesChanged: {
                    to: 'idle',
                    run: (e, c) => {
                        if (e.type === 'entitiesChanged') this.track(e.added, e.removed, c);
                    },
                },
                slotLost: 'ignore',
                pipelinesCompiled: 'ignore',
                bindGroupReplaced: 'ignore',
                poolReallocated: 'ignore',
                framePrepare: {
                    to: 'idle',
                    run: (_e, c) => {
                        this.refreshPools();
                        this.writeParams();
                        // Os vértices são escritos a cada quadro (a estrutura de raios os reajusta, spec 033).
                        for (const surface of this.surfaces.values())
                            c.produced(surface.geometry, 'vertices', true);
                    },
                },
            },
        };
    }

    /** Grava, por corpo, as normais de face e depois os vértices. */
    dispatch(frame: Frame, _bound: BoundFlow<SoftSurfaceSlots>): void {
        this.order.forEach((surface, region) => {
            const offset = [this.params.offset(region)];
            frame.compute('SoftSurfaceFlow.face_normals', (pass) => {
                this.work.work.pipelines.use(pass.bind, surface.normals, { draw: offset });
                pass.dispatch.invocations(surface.geometry.triangleCount, WORKGROUP_SIZE);
            });
            frame.compute('SoftSurfaceFlow.vertex_write', (pass) => {
                this.work.work.pipelines.use(pass.bind, surface.vertices, { draw: offset });
                pass.dispatch.invocations(surface.geometry.vertexCount, WORKGROUP_SIZE);
            });
        });
    }

    /** Libera os kernels (as normais de face e os parâmetros são do trabalho e saem da cena com ele). */
    override dispose(): void {
        for (const surface of this.surfaces.values()) this.release(surface);
        this.surfaces.clear();
    }

    /** Corpos que entraram (normais de face e kernels criados) e saíram (liberados). */
    private track(added: readonly EntityId[], removed: readonly EntityId[], ctx: Ctx): void {
        for (const id of removed) {
            const surface = this.surfaces.get(id);
            if (surface === undefined) continue;
            this.release(surface);
            this.surfaces.delete(id);
            this.faceCounts.delete(id);
        }
        const entering: {
            id: EntityId;
            body: SoftBody;
            geometry: SurfaceGeometry;
            particles: StorageBufferSpec;
        }[] = [];
        for (const id of added) {
            const entry = ctx.bound.slots.surfaces.entry(id);
            if (entry === undefined || this.surfaces.has(id)) continue;
            const body = entry.get(SoftBody);
            const geometry = entry.get(SurfaceGeometry);
            const transform = entry.resources.find((r): r is Transform => r instanceof Transform);
            if (transform !== undefined) this.transforms.set(id, transform);
            const particles = this.poolOf(body);
            if (particles === undefined) continue;
            this.faceCounts.set(id, geometry.triangleCount);
            entering.push({ id, body, geometry, particles });
        }
        // Uma redescrição para os que entraram e saíram: a C2 aloca as normais novas e libera as dos que saíram.
        this.work.work.refresh();
        for (const { id, body, geometry, particles } of entering) {
            const faces = this.resources.bufferOf(this.work.work, facesId(id)) as StorageBufferSpec;
            this.surfaces.set(id, {
                entity: id,
                body,
                geometry,
                faces,
                particles,
                ...this.kernels(id, geometry, faces, particles),
            });
        }
        // Os kernels ligam a região de parâmetros: com mais corpos o buffer pode crescer, e todos são religados.
        if (this.params.reserve(Math.max(1, this.surfaces.size))) {
            for (const surface of this.surfaces.values()) this.rebuild(surface);
        }
        this.paramsDirty = true;
    }

    /** Kernels do corpo: normais de face e escrita de vértices, ligados aos buffers dele. */
    private kernels(
        id: EntityId,
        geometry: SurfaceGeometry,
        faces: StorageBufferSpec,
        particles: StorageBufferSpec,
    ): Pick<Surface, 'normals' | 'vertices'> {
        const surface = this.params.source();
        return {
            normals: this.work.work.pipelines.kernel({
                discriminator: `soft_surface_normals:${id}`,
                shader: softFaceNormals,
                entryPoint: 'soft_face_normals_main',
                bindings: new Map<WgslResource, BindingSource>([
                    [R.surface, surface],
                    [R.particles, particles],
                    [R.indices, this.geometryBuffer(geometry, 'indices')],
                    [R.faceNormalsWrite, faces],
                ]),
            }),
            vertices: this.work.work.pipelines.kernel({
                discriminator: `soft_surface_vertices:${id}`,
                shader: softVertexWrite,
                entryPoint: 'soft_vertex_write_main',
                bindings: new Map<WgslResource, BindingSource>([
                    [R.surface, surface],
                    [R.particles, particles],
                    [R.adjacency, this.geometryBuffer(geometry, 'adjacency')],
                    [R.faceNormalsRead, faces],
                    // A fatia atual da série (spec 043): o bind group acompanha o giro.
                    [R.vertices, this.vertexSource(geometry)],
                ]),
            }),
        };
    }

    /** Recria os kernels do corpo (pool de partículas ou parâmetros recriados). */
    private rebuild(surface: Surface): void {
        this.work.work.pipelines.release(surface.normals);
        this.work.work.pipelines.release(surface.vertices);
        Object.assign(
            surface,
            this.kernels(surface.entity, surface.geometry, surface.faces, surface.particles),
        );
    }

    /** Recria os kernels dos corpos cujo pool de partículas cresceu (buffer recriado pela C2). */
    private refreshPools(): void {
        for (const surface of this.surfaces.values()) {
            const particles = this.poolOf(surface.body);
            if (particles === undefined || particles === surface.particles) continue;
            surface.particles = particles;
            this.rebuild(surface);
            this.paramsDirty = true;
        }
    }

    /** Uma região por corpo: início da faixa, layout do registro e tamanho da malha — escritas quando os corpos mudam. */
    private writeParams(): void {
        if (!this.paramsDirty) return;
        this.paramsDirty = false;
        this.order = [...this.surfaces.values()];
        this.order.forEach((surface, region) => {
            const schema = surface.body.particleSchema;
            const poolKey = this.resources.poolKeyForResource(surface.body)!;
            const range = this.resources.poolRangeOf(poolKey, surface.entity);
            this.params.write(region, {
                first: range?.first ?? 0,
                strideVec4: schema.stride / 16,
                posOffsetVec4: schema.offsetOf('pos') / 16,
                vertexCount: surface.geometry.vertexCount,
                triangleCount: surface.geometry.triangleCount,
                blockOffsetVec4: schema.fields.has('block')
                    ? schema.offsetOf('block') / 16
                    : NONE.value,
                // Os vértices relativos ao `Transform` da entidade (spec 044), em duas partes.
                ...this.anchorOf(surface.entity),
            });
        });
        this.params.flush(this.order.length);
    }

    /** A posição do `Transform` da entidade em duas partes (spec 044); sem ele, a origem. */
    private anchorOf(entity: EntityId): { block: number[]; origin: number[] } {
        const transform = this.transforms.get(entity);
        const origin = [0, 0, 0, 0];
        const block = [0, 0, 0, 0];
        if (transform !== undefined) splitPosition(transform.data.position, origin, block);
        return { block, origin };
    }

    /** Buffer alocado pela C2 para o descritor da geometria. */
    private geometryBuffer(
        geometry: SurfaceGeometry,
        descId: string,
    ): Exclude<AnyBufferSpec, StagingBufferSpec> {
        const buffer = this.resources.bufferOf(geometry, descId);
        if (buffer === undefined || buffer.subkind === 'staging') {
            throw new Error(`SoftSurfaceFlow: a superfície não tem o buffer '${descId}' alocado.`);
        }
        return buffer;
    }

    /** Os vértices da superfície pela série (spec 043): a fatia que o anúncio da gravação deixou atual. */
    private vertexSource(geometry: SurfaceGeometry): BindingSource {
        const source = sourceOfDescriptor(this.resources, geometry, 'vertices');
        if (source === undefined)
            throw new Error("SoftSurfaceFlow: a superfície não tem o buffer 'vertices' alocado.");
        return source;
    }

    /** Buffer do pool de partículas do corpo. */
    private poolOf(body: SoftBody): StorageBufferSpec | undefined {
        const poolKey = this.resources.poolKeyForResource(body);
        return poolKey === undefined ? undefined : this.resources.poolBufferSpec(poolKey);
    }

    private release(surface: Surface): void {
        this.work.work.pipelines.release(surface.normals);
        this.work.work.pipelines.release(surface.vertices);
    }
}
