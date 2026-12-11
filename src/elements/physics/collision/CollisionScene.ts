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
import { CapsuleCollider } from '../colliders/CapsuleCollider';
import { ConeCollider } from '../colliders/ConeCollider';
import { CylinderCollider } from '../colliders/CylinderCollider';
import { CollisionSceneSchema } from '../colliders/colliderResources';
import { PlaneCollider } from '../colliders/PlaneCollider';
import { SphereCollider } from '../colliders/SphereCollider';
import { SurfaceCollider } from '../colliders/SurfaceCollider';
import { ParticlePhysics } from '../ParticlePhysics';
import {
    COLLISION_DIRECT_BACK,
    COLLISION_DIRECT_MAX,
    collisionIndexLayout,
    type CollisionIndexLayout,
    type CollisionIndexMode,
    type CollisionPairMode,
    type CollisionPairStructure,
} from './schemas';
import { SurfacePhysics } from '../wetting/SurfacePhysics';

/** Pools de collider da Camada 3, na ordem em que os estágios os percorrem. */
export const COLLIDER_POOLS = [
    PlaneCollider.schema,
    BoxCollider.schema,
    SphereCollider.schema,
    CapsuleCollider.schema,
    CylinderCollider.schema,
    ConeCollider.schema,
    SurfaceCollider.schema,
] as const;

/**
 * Os pools das formas de caixa finita com corpo dono possível, na ordem da tabela de formas: o mapa de donos comum
 * (`owners`) os segue.
 */
const OWNED_POOLS = [
    BoxCollider.schema,
    SphereCollider.schema,
    CapsuleCollider.schema,
    CylinderCollider.schema,
    ConeCollider.schema,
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

/** Menor capacidade (palavras) de um mapa. */
const MIN_WORDS = 4;

type CollisionSceneData = Record<string, ArrayBufferView>;

/**
 * A cena de colisão (spec 046, R1): os dados derivados dos colliders, uma vez por cena — o mapa collider → corpo dono
 * (por pool e o comum de caixas e esferas), a superfície física de cada collider, o índice das formas (gravado na GPU) e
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

    /**
     * De que estrutura saem os pares candidatos entre formas: `auto` (o padrão) escolhe pela cena medida. Fixar é
     * diagnóstico (os smokes comparam os pares das três); vale a partir da próxima reconstrução.
     */
    pairMode: CollisionPairMode = 'auto';

    /** O eixo da varredura e poda (0 x, 1 y, 2 z), para quem fixa `pairMode` nela: o eixo em que a cena se estende. */
    sweepAxis = 0;

    /** Capacidade (palavras) do mapa de dono de cada pool. */
    private readonly ownerWords = new Map<string, number>(
        COLLIDER_POOLS.map((s) => [s.name, MIN_WORDS]),
    );
    private sharedWords = MIN_WORDS;
    private surfaceWords = MIN_WORDS;
    private indexWords = collisionIndexLayout(0).words;
    private layout = collisionIndexLayout(0);
    private owned = false;
    /** A cena tem formas bastantes para as estruturas (a grade para os pontos, a árvore para os pares), com histerese. */
    private structured = false;
    /** A estrutura dos pares em vigor (a escolhida pela contagem, ou a fixada). */
    private structure: CollisionPairStructure = 'grid';
    private readonly counts = new Map<string, number>();
    /** Donos por slot de cada pool, para o mapa comum. */
    private readonly ownerValues = new Map<string, Uint32Array>();
    private last: readonly GPUDescriptor[];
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

    /** A estrutura de que o solver de corpos com formas tira os pares candidatos (em vigor desde a última reconstrução). */
    get pairStructure(): CollisionPairStructure {
        return this.structure;
    }

    /** Algum collider tem corpo dono: as caixas das formas mudam com o movimento dos corpos. */
    get hasOwners(): boolean {
        return this.owned;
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
        const owned = OWNED_POOLS.reduce((total, schema) => total + n(schema.name), 0);
        this.sharedWords = Math.max(this.sharedWords, owned);
        this.surfaceWords = Math.max(
            this.surfaceWords,
            COLLIDER_POOLS.reduce((total, s) => total + n(s.name), 0),
        );
        // O índice: as formas que os estágios percorrem (as superfícies, até o teto delas).
        const shapes =
            n(PlaneCollider.schema.name)
            + owned
            + Math.min(n(SurfaceCollider.schema.name), MAX_SURFACE_COLLIDERS);
        // Poucas formas: quem colide as percorre todas e os pares saem de todas contra todas. Muitas: a grade para os
        // pontos e a árvore para os pares (a escolha medida, T035). A volta tem folga (histerese).
        if (shapes > COLLISION_DIRECT_MAX) this.structured = true;
        else if (shapes < COLLISION_DIRECT_BACK) this.structured = false;
        const automatic = this.structured ? 'grid' : 'direct';
        this.layout = collisionIndexLayout(
            shapes,
            this.indexMode === 'auto' ? automatic : this.indexMode,
        );
        this.indexWords = Math.max(this.indexWords, this.layout.words);
        this.structure =
            this.pairMode === 'auto' ? (this.structured ? 'tree' : 'grid') : this.pairMode;
        const next = this.getDescriptors();
        if (!sameShape(this.last, next)) {
            const previous = this.last;
            this.last = next;
            this.redescribe(previous, { ...this.rawData });
        }
        for (const schema of COLLIDER_POOLS) this.rebuildOwners(schema.name, world, resources);
        this.rebuildSharedOwners();
        this.rebuildSurfaces(world, resources);
        this.writeCounts(world, resources);
        this.revision++;
    }

    private rebuildOwners(poolKey: string, world: World, resources: ResourceDirectory): void {
        const ids = world.queryBySchemaName(poolKey);
        const capacity = this.ownerWords.get(poolKey)!;
        const owners = new Uint32Array(capacity).fill(NO_OWNER);
        for (const id of ids) {
            const slot = resources.poolSlotOf(poolKey, id);
            if (slot === undefined) continue;
            const owner = resources.poolSlotOf(BODIES_POOL, id);
            if (owner !== undefined) owners[slot] = owner;
        }
        this.ownerValues.set(poolKey, owners);
        this.data[`owners:${poolKey}`] = owners;
        this.counts.set(poolKey, ids.length);
    }

    /** Mapa de donos comum: as formas de caixa finita na ordem da tabela (caixas, esferas, cápsulas, cilindros, cones). */
    private rebuildSharedOwners(): void {
        const all = new Uint32Array(this.sharedWords).fill(NO_OWNER);
        let base = 0;
        for (const { name } of OWNED_POOLS) {
            const count = this.count(name);
            all.set(this.ownerValues.get(name)?.subarray(0, count) ?? [], base);
            base += count;
        }
        this.data.owners = all;
        this.owned = all.subarray(0, base).some((o) => o !== NO_OWNER);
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
            capsule_count: this.count(CapsuleCollider.schema.name),
            surface_count: Math.min(this.surfaceCount, MAX_SURFACE_COLLIDERS),
            sphere_owner_base: this.count(BoxCollider.schema.name),
            cylinder_count: this.count(CylinderCollider.schema.name),
            cone_count: this.count(ConeCollider.schema.name),
            surface_first0: firsts.slice(0, 4),
            surface_first1: firsts.slice(4, 8),
            surface_first2: firsts.slice(8, 12),
            surface_first3: firsts.slice(12, 16),
            // A âncora do domínio das partículas (spec 044).
            anchor: [...ParticlePhysics.of(world).anchor, 0],
        });
    }
}

/** Os mesmos descritores com as mesmas capacidades. */
function sameShape(a: readonly GPUDescriptor[], b: readonly GPUDescriptor[]): boolean {
    return a.length === b.length && a.every((x, i) => x.id === b[i]!.id && x.count === b[i]!.count);
}
