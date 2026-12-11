import { Entity } from '../../../scene/contracts/Entity';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { Resource } from '../../../scene/contracts/Resource';
import type { ResourceDirectory } from '../../../scene/contracts/ResourceDirectory';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { NONE } from '../../../scene/shaders/engineConstants';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { World } from '../../../scene/world/World';
import { GpuWordSchema } from '../../gpu/compute/schemas';
import { MAX_SURFACE_COLLIDERS as MAX_SURFACE_COLLIDERS_CONSTANT } from '../../gpu/shaders/constants';
import { LCPSchema } from '../bodies/schemas/LCPSchema';
import { RigidReactionSchema } from '../bodies/schemas/RigidReactionSchema';
import { BoxCollider } from '../colliders/BoxCollider';
import { CollisionSceneSchema } from '../colliders/colliderResources';
import { PlaneCollider } from '../colliders/PlaneCollider';
import { SphereCollider } from '../colliders/SphereCollider';
import { SurfaceCollider } from '../colliders/SurfaceCollider';
import { ParticlePhysics } from '../ParticlePhysics';
import {
    collisionIndexLayout,
    type CollisionIndexLayout,
    type CollisionIndexMode,
} from './schemas';
import { SurfacePhysics } from '../wetting/SurfacePhysics';

/** Pools de collider da Camada 3, na ordem em que os estágios os percorrem. */
export const COLLIDER_POOLS = [
    PlaneCollider.schema,
    BoxCollider.schema,
    SphereCollider.schema,
    SurfaceCollider.schema,
] as const;

/** Pools de dado dos colliders (campo das superfícies, spec 010). */
export const COLLIDER_DATA_POOLS = [SurfaceCollider.cellSchema] as const;

/** Chaves de todos os pools de collider (registros e dados), para os slots `slot.pools` dos estágios. */
export const COLLIDER_POOL_KEYS: readonly string[] = [
    ...COLLIDER_POOLS,
    ...COLLIDER_DATA_POOLS,
].map((s) => s.name);

/** Slot de dono para collider sem corpo (estático: o centro é a posição de mundo). */
export const NO_OWNER = NONE.value;

/** Colliders de superfície consultados por estágio (os inícios dos campos vão no uniforme de contagens). */
export const MAX_SURFACE_COLLIDERS = MAX_SURFACE_COLLIDERS_CONSTANT.value;

/** O pool dos corpos donos dos colliders (a pose dos colliders dinâmicos). */
const BODIES_POOL = LCPSchema.name;

/**
 * Pools que os estágios leem junto com a cena de colisão e que podem não existir (cena sem caixa, sem corpo rígido…):
 * para cada um a cena de colisão guarda um buffer mínimo (`empty:<chave>`), ligado no lugar do pool ausente pelo
 * `CollisionPoolResolver`.
 */
export const COLLISION_POOL_SCHEMAS: readonly StructSchema[] = [
    ...COLLIDER_POOLS,
    LCPSchema,
    RigidReactionSchema,
    SurfaceCollider.cellSchema,
];

/**
 * Dados da fase larga do solver rígido (spec 007, R9), derivados do tamanho dos colliders de caixa e de esfera: os
 * proxies são as caixas (`[0, boxCount)`) seguidas das esferas; os grandes (raio acima do limiar) ficam fora da grade e
 * são testados contra todos os corpos, e a célula da grade tem o dobro do maior raio dos pequenos. A lista dos grandes
 * é o descritor `large`.
 */
export interface BroadphaseShape {
    readonly boxCount: number;
    readonly sphereCount: number;
    /** Maior raio envolvente entre os proxies da grade (0 sem proxies). */
    readonly maxSmallRadius: number;
    /** Raio a partir do qual um proxy fica fora da grade. */
    readonly largeRadius: number;
    readonly largeCount: number;
}

/** Fator sobre o raio mediano a partir do qual um collider é grande (fora da grade). */
const LARGE_FACTOR = 4;

/** Menor capacidade (palavras) de um mapa. */
const MIN_WORDS = 4;

type CollisionSceneData = Record<string, ArrayBufferView>;

/**
 * A cena de colisão (spec 046, R1): os dados derivados dos colliders, uma vez por cena — o mapa collider → corpo dono
 * (por pool e o comum de caixas e esferas), a superfície física de cada collider, a lista dos grandes da fase larga e
 * as contagens (com a âncora do domínio das partículas e o início do campo de cada superfície). Singleton lido por
 * slot por todo estágio que colide (`slot.singleton(CollisionScene.schema)`, recursos de `colliderResources`); o
 * `CollisionSceneFlow` o refaz por evento. Sem dado de autoria: os colliders são os Resources da cena.
 *
 * Guarda também um buffer mínimo por pool que pode faltar na cena (`empty:<chave>`), para as ligações dos estágios
 * serem sempre válidas.
 */
export class CollisionScene extends Entity<CollisionSceneData> implements Resource {
    /** O uniforme das contagens (`collider_counts`). */
    static readonly schema = CollisionSceneSchema;

    state: ResourceState = ResourceState.Uninitialized;

    /** Sobe a cada reconstrução (`rebuild`): quem deriva algo dos colliders na CPU compara e refaz. */
    revision = 0;

    /**
     * Como o índice das formas é percorrido: `auto` (o padrão) escolhe pela cena — todas as formas com poucas, a grade
     * com muitas. Fixar é diagnóstico (os smokes comparam os dois); vale a partir da próxima reconstrução.
     */
    indexMode: CollisionIndexMode = 'auto';

    /** Capacidade (palavras) do mapa de dono de cada pool. */
    private readonly ownerWords = new Map<string, number>(
        COLLIDER_POOLS.map((s) => [s.name, MIN_WORDS]),
    );
    private sharedWords = MIN_WORDS;
    private surfaceWords = MIN_WORDS;
    private largeWords = MIN_WORDS;
    private indexWords = collisionIndexLayout(0).words;
    private layout = collisionIndexLayout(0);
    private owned = false;
    private readonly counts = new Map<string, number>();
    /** Raio envolvente de cada collider de caixa e de esfera, por slot (para a fase larga). */
    private readonly radii = new Map<string, Float32Array>();
    /** Donos por slot de cada pool, para o mapa comum. */
    private readonly ownerValues = new Map<string, Uint32Array>();
    private last: readonly GPUDescriptor[];
    private shape: BroadphaseShape = {
        boxCount: 0,
        sphereCount: 0,
        maxSmallRadius: 0,
        largeRadius: Infinity,
        largeCount: 0,
    };
    private warnedSurfaces = false;

    constructor() {
        super();
        this.data = {};
        this.last = this.getDescriptors();
    }

    getDescriptors(): readonly GPUDescriptor[] {
        const words = (id: string, count: number): GPUDescriptor => ({
            id,
            role: 'storage-ro',
            schema: GpuWordSchema,
            count,
        });
        return [
            { id: 'counts', role: 'uniform', schema: CollisionScene.schema },
            ...COLLISION_POOL_SCHEMAS.map(
                (schema): GPUDescriptor => ({
                    id: `empty:${schema.name}`,
                    role: 'storage-rw',
                    schema: GpuWordSchema,
                    upload: 'never',
                    count: Math.max(MIN_WORDS, schema.stride / 4),
                }),
            ),
            ...[...this.ownerWords].map(([key, count]) => words(`owners:${key}`, count)),
            words('owners', this.sharedWords),
            words('surfaces', this.surfaceWords),
            words('large', this.largeWords),
            // O índice das formas (spec 046, R3 e R4): gravado na GPU pelo `CollisionIndexFlow`.
            {
                id: 'index',
                role: 'storage-rw',
                schema: GpuWordSchema,
                upload: 'never',
                count: this.indexWords,
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }

    /** As contagens já foram escritas alguma vez (antes disso os buffers não têm conteúdo). */
    get ready(): boolean {
        return this.revision > 0;
    }

    /** Colliders no pool `poolKey`. */
    count(poolKey: string): number {
        return this.counts.get(poolKey) ?? 0;
    }

    /** Total de colliders em todos os pools. */
    get totalCount(): number {
        let n = 0;
        for (const c of this.counts.values()) n += c;
        return n;
    }

    /** Colliders de superfície (spec 010). */
    get surfaceCount(): number {
        return this.count(SurfaceCollider.schema.name);
    }

    /** O formato do índice das formas (`collision_layout.wgsl`) para as formas da cena. */
    get indexLayout(): CollisionIndexLayout {
        return this.layout;
    }

    /** Algum collider tem corpo dono: as caixas das formas mudam com o movimento dos corpos. */
    get hasOwners(): boolean {
        return this.owned;
    }

    /** Dados da fase larga do solver rígido. */
    get broadphase(): BroadphaseShape {
        return this.shape;
    }

    /**
     * As `SurfacePhysics` da cena na ordem da tabela delas (spec 034): a entrada k + 1 de `collider_surfaces` é a
     * k-ésima (até `SurfacePhysics.MAX`); a entrada 0 é a padrão (`SurfacePhysics.defaults`). Quem monta a tabela dos
     * termos (a película, o ancoramento das gotas) a lê daqui — a mesma ordem do mapa dos colliders.
     */
    static surfacePhysics(world: World): SurfacePhysics[] {
        return world
            .queryBySchemaName(SurfacePhysics.schema.name)
            .slice(0, SurfacePhysics.MAX)
            .map(
                (id) =>
                    world
                        .resourcesOf(id)
                        .find((r): r is SurfacePhysics => r instanceof SurfacePhysics)
                    ?? SurfacePhysics.defaults,
            );
    }

    /**
     * Refaz os mapas e as contagens a partir dos colliders da cena. Chamado pelo `CollisionSceneFlow` numa transição
     * (colliders inseridos ou removidos, pool realocado, âncora ou superfície física mudada), nunca por quadro.
     */
    rebuild(world: World, resources: ResourceDirectory): void {
        // As capacidades primeiro (uma redescrição só), depois os conteúdos.
        const n = (key: string): number => world.queryBySchemaName(key).length;
        for (const schema of COLLIDER_POOLS) {
            const capacity = Math.max(MIN_WORDS, n(schema.name));
            if (this.ownerWords.get(schema.name)! < capacity)
                this.ownerWords.set(schema.name, capacity);
        }
        const boxes = n(BoxCollider.schema.name);
        const spheres = n(SphereCollider.schema.name);
        this.sharedWords = Math.max(this.sharedWords, boxes + spheres);
        this.surfaceWords = Math.max(
            this.surfaceWords,
            COLLIDER_POOLS.reduce((total, s) => total + n(s.name), 0),
        );
        // Os grandes cabem sempre no total de proxies.
        this.largeWords = Math.max(this.largeWords, boxes + spheres);
        // O índice: as formas que os estágios percorrem (as superfícies, até o teto delas).
        this.layout = collisionIndexLayout(
            n(PlaneCollider.schema.name)
                + boxes
                + spheres
                + Math.min(n(SurfaceCollider.schema.name), MAX_SURFACE_COLLIDERS),
            this.indexMode,
        );
        this.indexWords = Math.max(this.indexWords, this.layout.words);
        const next = this.getDescriptors();
        if (!sameShape(this.last, next)) {
            const previous = this.last;
            this.last = next;
            this.redescribe(previous, { ...this.rawData });
        }
        for (const schema of COLLIDER_POOLS) this.rebuildOwners(schema.name, world, resources);
        this.rebuildSharedOwners();
        this.rebuildSurfaces(world, resources);
        this.rebuildBroadphase();
        this.writeCounts(world, resources);
        this.revision++;
    }

    private rebuildOwners(poolKey: string, world: World, resources: ResourceDirectory): void {
        const ids = world.queryBySchemaName(poolKey);
        const capacity = this.ownerWords.get(poolKey)!;
        const owners = new Uint32Array(capacity).fill(NO_OWNER);
        const radii = new Float32Array(capacity);
        for (const id of ids) {
            const slot = resources.poolSlotOf(poolKey, id);
            if (slot === undefined) continue;
            const owner = resources.poolSlotOf(BODIES_POOL, id);
            if (owner !== undefined) owners[slot] = owner;
            radii[slot] = boundingRadius(poolKey, world, id);
        }
        this.radii.set(poolKey, radii);
        this.ownerValues.set(poolKey, owners);
        this.data[`owners:${poolKey}`] = owners;
        this.counts.set(poolKey, ids.length);
    }

    /** Mapa de donos comum: as caixas a partir de 0, as esferas a partir do total de caixas. */
    private rebuildSharedOwners(): void {
        const boxCount = this.count(BoxCollider.schema.name);
        const sphereCount = this.count(SphereCollider.schema.name);
        const all = new Uint32Array(this.sharedWords).fill(NO_OWNER);
        all.set(this.ownerValues.get(BoxCollider.schema.name)?.subarray(0, boxCount) ?? []);
        all.set(
            this.ownerValues.get(SphereCollider.schema.name)?.subarray(0, sphereCount) ?? [],
            boxCount,
        );
        this.data.owners = all;
        this.owned = all.subarray(0, boxCount + sphereCount).some((o) => o !== NO_OWNER);
    }

    /**
     * A superfície física de cada collider (spec 034): a posição da entidade dele entre as que têm `SurfacePhysics` + 1
     * (a ordem da consulta, a mesma de `surfacePhysics()`), 0 sem ela ou além de `SurfacePhysics.MAX`.
     */
    private rebuildSurfaces(world: World, resources: ResourceDirectory): void {
        const surfaces = world.queryBySchemaName(SurfacePhysics.schema.name);
        const all = new Uint32Array(this.surfaceWords);
        let base = 0;
        for (const { name: key } of COLLIDER_POOLS) {
            const count = this.count(key);
            for (const id of world.queryBySchemaName(key)) {
                const slot = resources.poolSlotOf(key, id);
                const k = surfaces.indexOf(id);
                if (slot === undefined || slot >= count || k < 0 || k >= SurfacePhysics.MAX)
                    continue;
                all[base + slot] = k + 1;
            }
            base += count;
        }
        this.data.surfaces = all;
    }

    /**
     * Proxies da fase larga: os colliders de caixa e de esfera em `[0, contagem)` de cada pool, o limiar de "grande"
     * (`LARGE_FACTOR` × raio mediano), o maior raio dos pequenos e a lista dos grandes.
     */
    private rebuildBroadphase(): void {
        const boxCount = this.count(BoxCollider.schema.name);
        const sphereCount = this.count(SphereCollider.schema.name);
        const boxR = this.radii.get(BoxCollider.schema.name) ?? new Float32Array(0);
        const sphR = this.radii.get(SphereCollider.schema.name) ?? new Float32Array(0);
        const all = new Float32Array(boxCount + sphereCount);
        for (let j = 0; j < boxCount; j++) all[j] = boxR[j] ?? 0;
        for (let j = 0; j < sphereCount; j++) all[boxCount + j] = sphR[j] ?? 0;
        const sorted = Float32Array.from(all).sort();
        const median = sorted.length === 0 ? 0 : sorted[sorted.length >> 1]!;
        const largeRadius = median > 0 ? median * LARGE_FACTOR : Infinity;
        const list = new Uint32Array(this.largeWords);
        let largeCount = 0;
        let maxSmall = 0;
        all.forEach((r, i) => {
            if (r > largeRadius) list[largeCount++] = i;
            else maxSmall = Math.max(maxSmall, r);
        });
        this.data.large = list;
        this.shape = { boxCount, sphereCount, maxSmallRadius: maxSmall, largeRadius, largeCount };
    }

    /** Início do campo de cada colisor de superfície, pelo slot do registro (4 por vetor do uniforme). */
    private surfaceFirsts(world: World, resources: ResourceDirectory): number[] {
        const firsts = new Array<number>(MAX_SURFACE_COLLIDERS).fill(0);
        const ids = world.queryBySchemaName(SurfaceCollider.schema.name);
        if (ids.length > MAX_SURFACE_COLLIDERS && !this.warnedSurfaces) {
            this.warnedSurfaces = true;
            console.warn(
                `CollisionScene: ${ids.length} colliders de superfície; só os ${MAX_SURFACE_COLLIDERS} primeiros colidem.`,
            );
        }
        for (const id of ids) {
            const slot = resources.poolSlotOf(SurfaceCollider.schema.name, id);
            const first = resources.poolSlotOf(SurfaceCollider.cellSchema.name, id);
            if (slot === undefined || first === undefined || slot >= MAX_SURFACE_COLLIDERS)
                continue;
            firsts[slot] = first;
        }
        return firsts;
    }

    private writeCounts(world: World, resources: ResourceDirectory): void {
        const firsts = this.surfaceFirsts(world, resources);
        this.data.counts = CollisionScene.schema.pack({
            plane_count: this.count(PlaneCollider.schema.name),
            box_count: this.count(BoxCollider.schema.name),
            sphere_count: this.count(SphereCollider.schema.name),
            _pad_mesh: 0,
            surface_count: Math.min(this.surfaceCount, MAX_SURFACE_COLLIDERS),
            sphere_owner_base: this.count(BoxCollider.schema.name),
            _pad0: 0,
            _pad1: 0,
            surface_first0: firsts.slice(0, 4),
            surface_first1: firsts.slice(4, 8),
            surface_first2: firsts.slice(8, 12),
            surface_first3: firsts.slice(12, 16),
            // A âncora do domínio das partículas (spec 044).
            anchor: [...ParticlePhysics.of(world).anchor, 0],
        });
    }
}

/**
 * Raio da esfera envolvente do collider (caixa: meia-diagonal mais o raio de arredondamento; esfera: o raio); 0 para
 * outras formas.
 */
function boundingRadius(
    poolKey: string,
    world: World,
    id: Parameters<World['resourcesOf']>[0],
): number {
    if (poolKey !== BoxCollider.schema.name && poolKey !== SphereCollider.schema.name) return 0;
    for (const r of world.resourcesOf(id)) {
        if (poolKey === SphereCollider.schema.name && r instanceof SphereCollider)
            return Math.abs(r.data.radius);
        if (poolKey === BoxCollider.schema.name && r instanceof BoxCollider) {
            const h = r.data.halfExtents;
            return Math.hypot(h[0] ?? 0, h[1] ?? 0, h[2] ?? 0) + (h[3] ?? 0);
        }
    }
    return 0;
}

/** Os mesmos descritores com as mesmas capacidades. */
function sameShape(a: readonly GPUDescriptor[], b: readonly GPUDescriptor[]): boolean {
    return a.length === b.length && a.every((x, i) => x.id === b[i]!.id && x.count === b[i]!.count);
}
