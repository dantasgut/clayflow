import { Entity } from '../../scene/contracts/Entity';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import type { StructSchema } from '../../scene/descriptors/StructSchema';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import type { SceneContribution } from '../../scene/shaders/WgslPoint';
import { lightTransmissionPoint } from '../scene/points/lighting';
import { RAY_WORDS, RayBvhSchema, RayGeometrySchema, RaySceneSchema } from './schemas';
import { rayLightTransmission } from './shaders';

/** Capacidades da estrutura (elementos de cada pool). */
export interface RaySceneCapacity {
    /** Vértices copiados das geometrias. */
    vertices: number;
    /** Triângulos. */
    triangles: number;
    /** Esferas (partículas de sprite). */
    spheres: number;
    /** Nós das hierarquias de baixo e da de cima. */
    nodes: number;
    /** Hierarquias de baixo. */
    blas: number;
    /** Instâncias. */
    instances: number;
}

/** Dado de uma `RayScene`: as faixas nos pools e a raiz da hierarquia de cima (o uniform) mais as capacidades. */
export interface RaySceneData extends RaySceneCapacity {
    vertexFirst: number;
    triangleFirst: number;
    sphereFirst: number;
    nodeFirst: number;
    blasFirst: number;
    instanceFirst: number;
    instanceCount: number;
    tlasRoot: number;
    /** As primeiras instâncias, as de material que pode emitir (spec 042, R9). */
    emitterCount: number;
    /**
     * 1 com alguma instância que a luz das fontes atravessa em linha reta (a folha de água ampla,
     * `MaterialFunction.straightLight`): a estrutura contribui para `light_transmission`; 0 sem. Escrito só quando muda.
     */
    lightThrough: number;
}

/** Função `material` reunida nos acertos dos raios (a versão renomeada, spec 033 R3). */
export interface RayMaterialFunction {
    /** Módulo com a função e o carregador renomeados. */
    readonly module: WgslModule;
    /** Nome da função no módulo. */
    readonly functionName: string;
    /** Nome do carregador de parâmetros no módulo. */
    readonly loaderName: string;
    /** A função devolve um fechamento (senão, `SurfaceParams`). */
    readonly returnsClosure: boolean;
}

/** Capacidade inicial (cresce em potências de dois conforme a cena). */
const INITIAL: RaySceneCapacity = {
    vertices: 1024,
    triangles: 1024,
    spheres: 64,
    nodes: 4096,
    blas: 16,
    instances: 64,
};

/** Arredonda para a próxima potência de dois. */
function grow(current: number, needed: number): number {
    let c = Math.max(1, current);
    while (c < needed) c *= 2;
    return c;
}

/**
 * Estrutura de raios da cena (Camada 3, spec 033, R1): a geometria de todos os objetos desenhados em hierarquias de
 * caixas na GPU — uma de baixo (BLAS) por conteúdo de geometria ou corpo de partículas e uma de cima (TLAS) sobre as
 * instâncias —, consultada por qualquer estágio pelo módulo `ray_scene` sem conhecer a origem da geometria. Gerada da
 * cena pelo `RaySceneFlow`; sem dado de autoria.
 *
 * Os dados vivem em dois pools da C2 de palavras `vec4u` — `RayGeometry` (vértices, triângulos, esferas) e `RayBvh` (nós,
 * hierarquias, instâncias) —, escritos só pela GPU, numa faixa por pool com as capacidades como contagem; quando a cena
 * passa da capacidade, o estágio a aumenta (`reserve`): as faixas são realocadas e os estágios que leem os pools são
 * religados pela C2. O uniform `info` diz onde começa cada região, quantas instâncias há e qual nó é a raiz.
 */
export class RayScene extends Entity<RaySceneData> implements Resource {
    /** O uniform da estrutura (as faixas e a raiz). */
    static readonly schema = RaySceneSchema;

    state: ResourceState = ResourceState.Uninitialized;

    /**
     * Funções `material` das instâncias, na ordem dos índices gravados nelas (índice k + 1 → `materialFunctions[k]`),
     * mantidas pelo `RaySceneFlow`; quem sombreia os acertos as reúne num kernel. Sobe `materialRevision` a cada mudança.
     */
    materialFunctions: readonly RayMaterialFunction[] = [];
    /** Revisão de `materialFunctions`. */
    materialRevision = 0;

    constructor() {
        super();
        this.data = {
            ...INITIAL,
            vertexFirst: 0,
            triangleFirst: 0,
            sphereFirst: 0,
            nodeFirst: 0,
            blasFirst: 0,
            instanceFirst: 0,
            instanceCount: 0,
            tlasRoot: 0,
            emitterCount: 0,
            lightThrough: 0,
        };
    }

    /**
     * Liga ou desliga a contribuição a `light_transmission` (há instâncias que a luz das fontes atravessa em linha
     * reta); escrito só quando muda.
     */
    setLightThrough(on: boolean): void {
        const lightThrough = on ? 1 : 0;
        if (this.rawData.lightThrough !== lightThrough) this.data.lightThrough = lightThrough;
    }

    /**
     * A luz das fontes pelas folhas que ela atravessa em linha reta (a água ampla: o mar, o rio, o lago): a perda da
     * travessia — o Fresnel na interface e Beer–Lambert pelo caminho no meio — em `light_transmission`, para o desenho
     * e para os acertos dos raios; só com alguma folha dessas na cena.
     */
    getSceneContributions(): readonly SceneContribution[] {
        return this.contributions;
    }

    private readonly contributions: readonly SceneContribution[] = [
        {
            point: lightTransmissionPoint,
            order: 0,
            pools: [],
            build: () => (this.rawData.lightThrough === 1 ? rayLightTransmission : undefined),
        },
    ];

    getDescriptors(): readonly GPUDescriptor[] {
        const d = this.data;
        const pooled = (id: string, schema: StructSchema, count: number): GPUDescriptor => ({
            id,
            role: 'storage-rw',
            schema,
            storage: 'pool',
            count,
            upload: 'never',
        });
        const w = RAY_WORDS;
        return [
            { id: 'info', role: 'uniform', schema: RayScene.schema },
            pooled(
                'geometry',
                RayGeometrySchema,
                w.vertex * d.vertices + w.triangle * d.triangles + w.sphere * d.spheres,
            ),
            pooled(
                'bvh',
                RayBvhSchema,
                w.node * d.nodes + w.blas * d.blas + w.instance * d.instances,
            ),
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }

    /**
     * Garante as capacidades pedidas (potências de dois). Devolve `true` quando alguma cresceu: as faixas dos pools são
     * realocadas pela C2 (o conteúdo de GPU se perde) e o estágio reconstrói a estrutura.
     */
    reserve(needed: RaySceneCapacity): boolean {
        const current = this.rawData;
        const next: RaySceneCapacity = {
            vertices: grow(current.vertices, needed.vertices),
            triangles: grow(current.triangles, needed.triangles),
            spheres: grow(current.spheres, needed.spheres),
            nodes: grow(current.nodes, needed.nodes),
            blas: grow(current.blas, needed.blas),
            instances: grow(current.instances, needed.instances),
        };
        const keys = Object.keys(next) as (keyof RaySceneCapacity)[];
        if (keys.every((k) => next[k] === current[k])) return false;
        this.redescribe(this.getDescriptors(), { ...current, ...next });
        return true;
    }
}
