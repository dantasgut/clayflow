import { declareViewScope } from '../../scene/flows/frameAccess';
import { Entity } from '../../scene/contracts/Entity';
import type { CompositeFunction } from '../../scene/contracts/ExtensionFunction';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import { viewScoped, type GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { bindPoints } from '../../scene/shaders/bindPoints';
import type { WgslModule } from '../../scene/shaders/WgslModule';
import type { SceneContribution } from '../../scene/shaders/WgslPoint';
import {
    rayMediaScatterPoint,
    rayMediaTransmittancePoint,
    rayVolumeScatterPoint,
    rayVolumeTransmittancePoint,
} from '../raytrace/points';
import { lightTransmissionPoint, lightVolumeVisibilityPoint } from '../scene/points/lighting';
import { sceneFogPoint, sceneNearFogPoint, sceneNearMediumDepthPoint } from '../scene/points/media';
import type { HistoryPrecision } from '../scene/TemporalAntialiasing';
import { FROXEL_GRID, FroxelsSchema, froxelAmbientGrid } from './schemas';
import { composeDensityFunctions } from './composeDensity';
import {
    fogDensityAtPoint,
    mediaLightTransmission,
    mediaLookup,
    mediaNearFog,
    mediaNearFogMedium,
    mediaNearMediumDepth,
    mediaRayMediaScatter,
    mediaRayMediaTransmittance,
    mediaRayScatter,
    mediaRayTransmittance,
    mediaVolumeVisibility,
    mediaVolumes,
    mediaVolumesPoint,
} from './shaders';

/** vec4f do buffer dos meios (o tamanho do descritor). */
export const FogMediaWordSchema = new StructSchema('FogMediaWord', { value: FieldType.vec4f });

/** Palavra do máximo da distância vista (spec 041, R21: o `atomicMax` da redução da profundidade). */
export const FroxelReachWordSchema = new StructSchema('FroxelReachWord', { value: FieldType.u32 });
/** As palavras da redução do alcance que são da tela inteira; depois delas, uma por coluna da grade. */
export const FROXEL_REACH_WORDS = 4;

/** Dado dos `Froxels`: o uniform (escrito pelo estágio), a capacidade do buffer dos meios e se há névoa na cena. */
export interface FroxelsData {
    params: [Record<string, number[]>];
    /** vec4f do buffer dos meios (cabeçalho, registros e grades). */
    capacity: number;
    /** 1 com algum `FogVolume` na cena (as contribuições valem); 0 sem. Escrito só quando muda. */
    active: number;
    /**
     * 1 quando a grade integra o meio contínuo da cena (`scene_medium`: a atmosfera do `Sky`, spec 041 R21) além dos
     * volumes: a névoa no desenho vale mesmo sem `FogVolume`, e os meios perto da câmera dizem até onde o integram.
     * Escrito só quando muda.
     */
    medium?: number;
    /** Revisão da composição das funções de densidade (sobe a cada mudança do conjunto). */
    revision: number;
    /** Precisão dos históricos da névoa (spec 037, R6): 0 half, 1 full. */
    historyPrecision: number;
    /** Froxels por eixo (x, y na tela, z em fatias da profundidade): o valor do perfil do `Renderer` (spec 034, T079). */
    grid: readonly [number, number, number];
}

function grow(current: number, needed: number): number {
    let c = Math.max(1, current);
    while (c < needed) c *= 2;
    return c;
}

/**
 * Froxels dos meios participantes (Camada 3, spec 033, R12): a grade alinhada à câmera (160 × 90 × 128 no perfil alto; fatias
 * exponenciais da profundidade) onde o `FroxelFlow` injeta, acumula no tempo e integra a névoa de todos os `FogVolume`
 * da cena, e o buffer dos meios (os volumes e as grades de densidade, uma ligação só). Contribui aos pontos de cena: a
 * névoa no desenho (`scene_fog`), a transmitância nos raios (`ray_volume_transmittance`: sondas, fótons) e na luz que
 * chega aos pontos (`light_transmission`: as superfícies dentro da névoa, a própria névoa) — só com névoa. Um por cena,
 * inserido pelos estágios padrão.
 */
export class Froxels extends Entity<FroxelsData> implements Resource {
    /** Parâmetros (uniform). */
    static readonly schema = FroxelsSchema;

    static {
        // O que desta classe é de cada vista do quadro (spec 044, US6).
        declareViewScope(Froxels.schema.name);
    }

    state: ResourceState = ResourceState.Uninitialized;
    /** As funções de densidade dos volumes, na ordem dos índices gravados neles (índice k + 1 → `functions[k]`). */
    densityFunctions: readonly CompositeFunction[] = [];

    constructor() {
        super();
        this.data = {
            params: [FroxelsSchema.applyDefaults({}) as Record<string, number[]>],
            capacity: 64,
            active: 0,
            medium: 0,
            revision: 0,
            historyPrecision: 0,
            grid: FROXEL_GRID,
        };
    }

    /** Froxels por eixo. */
    get grid(): readonly [number, number, number] {
        return this.rawData.grid;
    }

    /**
     * Troca a resolução da grade (o perfil do `Renderer`, spec 034 T079): a C2 realoca as grades (o histórico
     * recomeça); a da luz ambiente acompanha (a cada 4 por eixo).
     * @throws RangeError fora de 1–2048 inteiros por eixo (o mínimo garantido de textura 3D do WebGPU).
     */
    set grid(grid: readonly [number, number, number]) {
        if (!grid.every((n) => Number.isInteger(n) && n >= 1 && n <= 2048))
            throw new RangeError(`Froxels: grid [${grid.join(', ')}] fora de 1–2048 por eixo.`);
        const current = this.rawData.grid;
        if (grid.every((n, k) => n === current[k])) return;
        this.redescribe(this.getDescriptors(), {
            ...this.rawData,
            grid: [grid[0], grid[1], grid[2]],
        });
    }

    /**
     * Precisão do histórico da névoa (`half`, o padrão, ou `full`: 32 bits, dobra a banda das duas fatias). `full`
     * exige `float32-filterable` (o histórico é lido filtrado); sem ela, a C2 o mantém em `half` com aviso (spec 037:
     * a precisão de um canal temporal). Mudar realoca o histórico (recomeça).
     */
    get historyPrecision(): HistoryPrecision {
        return this.data.historyPrecision === 1 ? 'full' : 'half';
    }

    set historyPrecision(precision: HistoryPrecision) {
        const value = precision === 'full' ? 1 : 0;
        if (value === this.rawData.historyPrecision) return;
        this.redescribe(this.getDescriptors(), { ...this.rawData, historyPrecision: value });
    }

    getDescriptors(): readonly GPUDescriptor[] {
        const volume = (
            id: string,
            grid: readonly [number, number, number] = this.rawData.grid,
            format: GPUTextureFormat = 'rgba16float',
        ): GPUDescriptor => ({
            id,
            role: 'storage-texture',
            // Só com névoa na cena (o `FroxelFlow` pede): sem ela, as ~45 MB das grades não existem.
            allocation: 'onDemand',
            textureShape: {
                format,
                dimension: '3d',
                width: grid[0],
                height: grid[1],
                depthOrArrayLayers: grid[2],
                access: 'write-only',
            },
        });
        // Tudo da névoa é de cada vista (spec 044, US6): as grades seguem a câmera, e o alcance e o quadro são dela.
        return viewScoped([
            // Os parâmetros (spec 042): `params` é o que vem da cena (enviado quando muda); o estágio dos froxels monta
            // na GPU o registro do quadro (`frame`, uma série: o quadro anterior diz se o histórico vale) e o copia para
            // `frameParams`, o uniforme que os shaders leem (`froxels`).
            { id: 'params', role: 'uniform', schema: Froxels.schema },
            {
                id: 'media',
                role: 'storage-rw',
                schema: FogMediaWordSchema,
                count: this.rawData.capacity,
                upload: 'never',
            },
            volume('scatter'),
            // O quadro da injeção, antes do acúmulo (T058: o acúmulo recorta o histórico pela vizinhança dele).
            volume('current'),
            // O histórico: um canal temporal da C2 (spec 037) — a fatia do quadro anterior, lida filtrada na injeção,
            // e a do quadro, escrita por ela e lida na integração.
            {
                ...volume('history'),
                history: { depth: 2, precision: this.historyPrecision, filtered: true },
            },
            // Até onde a câmera vê (spec 041, R21), série temporal da 037: no fim do quadro, a maior distância da
            // profundidade da cena (o fundo, infinita) e se o meio contínuo conta no quadro seguinte (`(alcance, decisão
            // do seguinte, decisão deste, a profundidade mais perto)`, o texel `(0, grade.y)`); a grade do quadro
            // seguinte a lê. Nos texels `(x, y)` da grade, o alcance de cada coluna (a profundidade da vista mais
            // longe nela e nas vizinhas): a injeção não refaz as células além dele (spec 044, L14). As palavras da
            // redução (`reachMax`): 4 da tela e uma por coluna.
            {
                id: 'reach',
                role: 'storage-texture',
                allocation: 'onDemand',
                textureShape: {
                    format: 'rgba32float',
                    width: this.rawData.grid[0],
                    height: this.rawData.grid[1] + 1,
                    access: 'write-only',
                },
                history: { depth: 2 },
            },
            // A decisão do quadro (lida pelo desenho): escrita no começo da grade a partir do alcance.
            {
                id: 'state',
                role: 'storage-texture',
                allocation: 'onDemand',
                textureShape: { format: 'rgba8unorm', width: 1, height: 1, access: 'write-only' },
            },
            // Os argumentos do despacho indireto da injeção, do acúmulo e da integração (spec 041, R21): a decisão do
            // quadro os escreve — sem o meio nem névoa, nenhum grupo.
            {
                id: 'dispatch',
                role: 'indirect',
                schema: FroxelReachWordSchema,
                count: 8,
                upload: 'never',
            },
            {
                id: 'reachMax',
                role: 'storage-rw',
                schema: FroxelReachWordSchema,
                count: FROXEL_REACH_WORDS + this.rawData.grid[0] * this.rawData.grid[1],
                upload: 'never',
            },
            // Por coluna, a luz que o meio contínuo espalha até o fim da grade sem nenhuma sombra (R21 rodada 16): o que o
            // fundo tira da vista do céu, na resolução da grade.
            {
                id: 'open',
                role: 'storage-texture',
                allocation: 'onDemand',
                textureShape: {
                    format: 'rgba16float',
                    width: this.rawData.grid[0],
                    height: this.rawData.grid[1],
                    access: 'write-only',
                },
            },
            // A luz ambiente (o hemisfério, a luz rebatida) numa grade mais grossa, lida na injeção.
            volume('ambient', froxelAmbientGrid(this.rawData.grid)),
            {
                id: 'sampler',
                role: 'sampler',
                samplerShape: {
                    magFilter: 'linear',
                    minFilter: 'linear',
                    addressModeU: 'clamp-to-edge',
                    addressModeV: 'clamp-to-edge',
                    addressModeW: 'clamp-to-edge',
                },
            },
            { id: 'frameParams', role: 'uniform', schema: Froxels.schema, upload: 'never' },
            {
                id: 'frame',
                role: 'storage-rw',
                schema: Froxels.schema,
                count: 1,
                upload: 'never',
                history: { depth: 2 },
            },
        ]);
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }

    getSceneContributions(): readonly SceneContribution[] {
        return this.contributions;
    }

    /** Liga ou desliga as contribuições (estado `active`, escrito só quando muda). */
    setActive(on: boolean): void {
        const active = on ? 1 : 0;
        if (this.rawData.active !== active) this.data.active = active;
    }

    /** Liga ou desliga o meio contínuo na grade (estado `medium`, escrito só quando muda; spec 041, R21). */
    setMedium(on: boolean): void {
        const medium = on ? 1 : 0;
        if ((this.rawData.medium ?? 0) !== medium) this.data.medium = medium;
    }

    /** Se a grade está em uso (névoa ou o meio contínuo): a leitura no desenho e os meios perto da câmera valem. */
    get lookup(): boolean {
        return this.rawData.active === 1 || this.rawData.medium === 1;
    }

    /** Troca as funções de densidade (a composição muda: as contribuições e os kernels são refeitos). */
    setDensityFunctions(functions: readonly CompositeFunction[]): void {
        this.densityFunctions = functions;
        this.composed.clear();
        this.volumes = undefined;
        this.data.revision = this.rawData.revision + 1;
    }

    /** Garante `words` vec4f no buffer dos meios (potências de dois); `true` quando cresceu (buffer realocado). */
    reserve(words: number): boolean {
        const capacity = grow(this.rawData.capacity, words);
        if (capacity === this.rawData.capacity) return false;
        this.redescribe(this.getDescriptors(), { ...this.rawData, capacity });
        return true;
    }

    /**
     * O módulo com as funções de densidade da cena no lugar da pronta (memorizado por revisão): os volumes compostos uma
     * vez (`media_volumes` com o `switch`) e trocados em cada módulo que os usa — o mesmo objeto no kernel e nas
     * contribuições que entram nele.
     */
    withDensity(module: WgslModule): WgslModule {
        if (this.densityFunctions.length === 0) return module;
        let m = this.composed.get(module);
        if (m === undefined) {
            this.volumes ??= bindPoints(
                mediaVolumes,
                new Map([[fogDensityAtPoint, composeDensityFunctions(this.densityFunctions)]]),
            );
            m = bindPoints(module, new Map([[mediaVolumesPoint, this.volumes]]));
            this.composed.set(module, m);
        }
        return m;
    }

    /** Os volumes com as funções de densidade da revisão atual. */
    private volumes: WgslModule | undefined;
    private readonly composed = new Map<WgslModule, WgslModule>();

    private readonly contributions: readonly SceneContribution[] = [
        {
            point: sceneFogPoint,
            order: 0,
            pools: [],
            build: () => (this.lookup ? mediaLookup : undefined),
        },
        {
            // Os meios perto da câmera (spec 041, R21): a mesma leitura e até onde a grade integra o meio contínuo.
            point: sceneNearFogPoint,
            order: 0,
            pools: [],
            build: () =>
                this.lookup
                    ? this.rawData.medium === 1
                        ? mediaNearFogMedium
                        : mediaNearFog
                    : undefined,
        },
        {
            point: rayVolumeTransmittancePoint,
            order: 10,
            pools: [],
            build: () =>
                this.rawData.active === 1 ? this.withDensity(mediaRayTransmittance) : undefined,
        },
        {
            // Só a névoa, para quem conta os outros volumes como meio próprio (a pilha da refração, T075).
            point: rayMediaTransmittancePoint,
            order: 10,
            pools: [],
            build: () =>
                this.rawData.active === 1
                    ? this.withDensity(mediaRayMediaTransmittance)
                    : undefined,
        },
        {
            // O espalhamento nos raios (T058): quem transporta luz por raios soma a luz que a névoa devolve.
            point: rayVolumeScatterPoint,
            order: 10,
            pools: [],
            build: () =>
                this.rawData.active === 1 ? this.withDensity(mediaRayScatter) : undefined,
        },
        {
            // Só a névoa, para quem espalha no meio próprio (a pilha da refração; spec 042, T090).
            point: rayMediaScatterPoint,
            order: 10,
            pools: [],
            build: () =>
                this.rawData.active === 1 ? this.withDensity(mediaRayMediaScatter) : undefined,
        },
        {
            point: lightTransmissionPoint,
            order: 10,
            pools: [],
            build: () =>
                this.rawData.active === 1 ? this.withDensity(mediaLightTransmission) : undefined,
        },
        {
            point: lightVolumeVisibilityPoint,
            order: 10,
            pools: [],
            build: () =>
                this.rawData.active === 1 ? this.withDensity(mediaVolumeVisibility) : undefined,
        },
        {
            // Até onde a grade integra o meio contínuo no quadro (T074): a tabela da perspectiva aérea não refaz a sombra
            // do trecho que só entra por diferenças.
            point: sceneNearMediumDepthPoint,
            order: 0,
            pools: [],
            build: () =>
                this.lookup && this.rawData.medium === 1 ? mediaNearMediumDepth : undefined,
        },
    ];
}
