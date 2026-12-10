import { Entity } from '../../scene/contracts/Entity';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/** Tipo de projeção da câmera. */
export type CameraProjection = 'perspective' | 'orthographic';

/** De onde vem a razão de aspecto: do canvas (acompanha o redimensionamento) ou o valor `aspect` fixo. */
export type CameraAspectMode = 'canvas' | 'fixed';

/** Valores de construção de uma `Camera` (todos opcionais). */
export interface CameraValues {
    /** Projeção. Default `'perspective'`. */
    readonly projection?: CameraProjection;
    /** Campo de visão vertical em radianos (perspectiva). Default `π/4`. */
    readonly fov?: number;
    /** Altura visível em unidades de mundo (ortográfica). Default 10. */
    readonly orthoHeight?: number;
    /** Plano próximo. Default 0,1. */
    readonly near?: number;
    /**
     * Alcance da câmera (m). Default 1000. Na perspectiva não corta nada: a projeção invertida tem o longe no infinito
     * (spec 044); o alcance é lido por quem precisa de um (a névoa em froxels, a extensão das sombras). Na ortográfica,
     * é o plano distante.
     */
    readonly far?: number;
    /** Razão de aspecto usada com `aspectMode: 'fixed'`. Default 16/9. */
    readonly aspect?: number;
    /** Origem da razão de aspecto. Default `'canvas'`. */
    readonly aspectMode?: CameraAspectMode;
}

/** Dado de uma `Camera` (layout de `Camera.schema`). */
export interface CameraData {
    /** Projeção: 0 perspectiva, 1 ortográfica. */
    projection: number;
    /** Origem da razão de aspecto: 0 canvas, 1 fixa. */
    aspectMode: number;
    /** Campo de visão vertical (radianos). */
    fov: number;
    /** Altura visível da projeção ortográfica. */
    orthoHeight: number;
    /** Plano próximo. */
    near: number;
    /** Plano distante. */
    far: number;
    /** Razão de aspecto fixa. */
    aspect: number;
    /**
     * Cortes de câmera (spec 034): a contagem dos cortes pedidos (`Camera.cut()` soma um). O estágio da câmera, na GPU,
     * compara com a contagem do quadro anterior guardada nas matrizes: no quadro em que ela muda a imagem não continua
     * a anterior (teletransporte, troca de plano) — os históricos (antisserrilhado, luz de tela, névoa) recomeçam e a
     * sequência das posições da amostra volta ao início. Nada na CPU desliga o corte.
     */
    cut: number;
    /**
     * O tamanho (pixels) do alvo em que a câmera é desenhada, quando não é o canvas (spec 044: a câmera de uma `View`
     * com alvo fora da tela; a vista o preenche); `[0, 0]`: o canvas. É a escala do deslocamento da amostra dentro do
     * pixel.
     */
    targetSize: [number, number];
    /**
     * O índice da vista do quadro em que a câmera é desenhada (spec 044, US6): 0 na vista principal; 1, 2… nas vistas
     * com alvo, na ordem de entrada (posto por `viewIndicesByEvent`). Quem guarda um dado por vista num pool da cena
     * (o referencial da sombra de cada luz) o acha por ele.
     */
    view: number;
}

/**
 * Câmera — os **parâmetros** de projeção (spec 007). Posição e orientação vêm do `Transform` da mesma entidade
 * (obrigatório: a câmera olha para −Z local; `Transform.lookRotation` mira um ponto); os controllers mutam esse
 * `Transform`. View, projection e viewProjection são produzidas na GPU pelo `CameraFlow`, num segundo descritor do
 * mesmo recurso (pool `CameraMatrices`, mesmo slot), que o render principal lê.
 *
 * ```ts
 * const camera = new Camera({ fov: Math.PI / 4 });
 * camera.add(new Transform({ position: [0, 3, 6, 1], rotation: Transform.lookRotation([0, 3, 6], [0, 0, 0]) }));
 * app.world.insert(camera);
 * ```
 *
 * Mudança incompatível: as matrizes (`view`, `projection`, `viewProjection`, `position`) não são mais dado da câmera
 * — ver o guia de migração.
 */
export class Camera extends Entity<CameraData> implements Resource {
    /** Parâmetros de projeção (pool `Camera`). `projection`: 0 perspectiva, 1 ortográfica; `aspectMode`: 0 canvas, 1 fixo. */
    static readonly schema = new StructSchema('Camera', {
        projection: FieldType.u32,
        aspectMode: FieldType.u32,
        fov: FieldType.f32,
        orthoHeight: FieldType.f32,
        near: FieldType.f32,
        far: FieldType.f32,
        aspect: FieldType.f32,
        cut: FieldType.u32,
        targetSize: FieldType.vec2f,
        view: FieldType.u32,
    });

    /**
     * A câmera ativa da cena para os shaders (spec 042): o slot dela nos pools `Camera` e `CameraMatrices`. Um uniform
     * por câmera; o resolver `Camera.view` liga o da primeira câmera da cena — a mesma regra do slot `camera` dos
     * estágios. É o único lugar de onde um shader tira a câmera ativa.
     */
    static readonly viewSchema = new StructSchema(
        'CameraView',
        { slot: FieldType.u32, _pad0: FieldType.u32, _pad1: FieldType.u32, _pad2: FieldType.u32 },
        { addressSpace: 'uniform' },
    );

    /** Produto do `CameraFlow`, só na GPU (pool `CameraMatrices`, mesmo slot da câmera). */
    static readonly matricesSchema = new StructSchema('CameraMatrices', {
        view: FieldType.mat4x4f,
        projection: FieldType.mat4x4f,
        viewProjection: FieldType.mat4x4f,
        position: FieldType.vec4f,
        /** `viewProjection` sem o deslocamento da amostra dentro do pixel (spec 034): reprojeção e vetores de movimento. */
        unjitteredViewProjection: FieldType.mat4x4f,
        /** A `unjitteredViewProjection` do quadro anterior (igual à atual no primeiro quadro e no corte). */
        previousViewProjection: FieldType.mat4x4f,
        /**
         * Deslocamento da amostra dentro do pixel neste quadro: xy em NDC (já na `projection` e na `viewProjection`), zw em
         * pixels. Zero sem antisserrilhado temporal.
         */
        jitter: FieldType.vec4f,
        /** x = 1 quando o quadro não continua o anterior (primeiro quadro ou corte): históricos recomeçam. */
        history: FieldType.vec4f,
        /**
         * Inversa da vista (spec 037): vista → mundo. Rígida na câmera padrão; afim numa `CameraFunction` (a vista dela
         * não é garantidamente rígida).
         */
        inverseView: FieldType.mat4x4f,
        /** Inversa da `unjitteredViewProjection` (spec 037): clip → mundo sem o deslocamento da amostra. */
        inverseUnjitteredViewProjection: FieldType.mat4x4f,
        /** A `view` do quadro anterior (igual à atual no primeiro quadro e no corte), spec 037. */
        previousView: FieldType.mat4x4f,
        /**
         * O referencial das matrizes em duas partes (spec 044): o bloco (xyz) e a parte local dentro dele (`origin`, xyz)
         * da câmera ativa da cena. Na ativa `position` é 0 e a `view` só gira; nas outras (as das vistas a mais, US6)
         * `position` é a diferença exata entre as duas câmeras e a `view` leva essa translação. As matrizes de mundo são
         * levadas a ele por `world_relative`.
         */
        block: FieldType.vec4i,
        origin: FieldType.vec4f,
        /**
         * O deslocamento exato da câmera desde o quadro anterior (xyz). As matrizes do quadro anterior
         * (`previousViewProjection`, `previousView`) já vêm levadas ao referencial deste quadro.
         */
        motion: FieldType.vec4f,
        /**
         * A translação do referencial destas matrizes em relação ao de (`block`, `origin`) (xyz): 0 nas matrizes da
         * câmera; nas do referencial das nuvens (`CameraAbsolute`), o que leva um ponto do referencial da câmera ativa
         * ao das nuvens desta câmera. `w`: 1 na câmera desenhada numa vista do quadro (a ativa ou a de uma `View`).
         */
        shift: FieldType.vec4f,
    });

    /**
     * O referencial do quadro (pool `FrameReference`, um elemento, na GPU; spec 044): o bloco, a parte local e o
     * deslocamento da câmera ativa, escritos pelo estágio da câmera. Existe também sem câmera (zerado: a origem do mundo)
     * — quem precisa do referencial sem depender de haver câmera o lê aqui (`frame_reference[0]`).
     */
    static readonly frameReferenceSchema = new StructSchema('FrameReference', {
        block: FieldType.vec4i,
        origin: FieldType.vec4f,
        motion: FieldType.vec4f,
    });

    /**
     * As mesmas matrizes no referencial absoluto em f32 (pool `CameraAbsolute`, mesmo slot; spec 044), escritas junto pelo
     * estágio da câmera: a posição absoluta da câmera e as matrizes com a translação dela. Para quem ainda calcula no mundo
     * absoluto — as nuvens, presas à casca do planeta — até os índices inteiros da fase 6: um pipeline as liga no lugar de
     * `cameras` pelos `pools` dele. Longe da origem perdem a exatidão do f32.
     */
    static readonly absoluteSchema = new StructSchema(
        'CameraAbsolute',
        Object.fromEntries(Camera.matricesSchema.fields),
    );

    state: ResourceState = ResourceState.Uninitialized;

    constructor(values: CameraValues = {}) {
        super();
        this.data = {
            projection: values.projection === 'orthographic' ? 1 : 0,
            aspectMode: values.aspectMode === 'fixed' ? 1 : 0,
            fov: values.fov ?? Math.PI / 4,
            orthoHeight: values.orthoHeight ?? 10,
            near: values.near ?? 0.1,
            far: values.far ?? 1000,
            aspect: values.aspect ?? 16 / 9,
            cut: 0,
            targetSize: [0, 0],
            view: 0,
        };
    }

    /**
     * Corte de câmera (spec 034): o próximo quadro não continua o anterior — o antisserrilhado temporal, a luz de tela e a
     * névoa descartam o histórico nele. Use ao teletransportar a câmera ou trocar de plano.
     */
    cut(): void {
        this.data.cut = (this.data.cut + 1) >>> 0;
    }

    /**
     * Parâmetros (CPU envia a cada mutação) + matrizes (produzidas só pela GPU) + o slot da câmera nos pools (`view`,
     * escrito pelo estágio da câmera quando as câmeras ou os pools mudam).
     */
    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'camera', role: 'storage-ro', storage: 'pool', schema: Camera.schema },
            {
                id: 'matrices',
                role: 'storage-rw',
                storage: 'pool',
                schema: Camera.matricesSchema,
                upload: 'never',
                // A câmera que sai da cena deixa o slot zerado: quem percorre o pool (a malha adaptativa, pelas câmeras
                // das vistas) não a conta mais.
                clearOnRelease: true,
            },
            {
                id: 'absolute',
                role: 'storage-rw',
                storage: 'pool',
                schema: Camera.absoluteSchema,
                upload: 'never',
            },
            { id: 'view', role: 'uniform', schema: Camera.viewSchema, upload: 'never' },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
