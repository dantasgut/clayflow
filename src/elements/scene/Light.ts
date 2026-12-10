import { Entity } from '../../scene/contracts/Entity';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/** Dado de uma luz (layout de `Light.schema`, comum a todos os tipos). */
export interface LightData {
    /** Tipo (código numérico do layout). */
    kind: number;
    /** Projeta sombra (1/0 no layout; booleano nos valores). */
    castShadow: number;
    /** Intensidade: lux na direcional; candela na pontual e na spot; cd/m² na de área (spec 011). */
    intensity: number;
    /** Alcance (pontual e spot): a luz vai a zero suavemente até ele; 0 = sem alcance. */
    range: number;
    /** Posição. */
    position: number[];
    /** Direção. */
    direction: number[];
    /** Cor RGBA linear. */
    color: number[];
    /**
     * Cones da spot em radianos (`[interno, externo, 0, raio da fonte]`); na direcional, `[0, 0, raio angular do disco,
     * 0]` (o sol: 0,00466 rad); na pontual, `[0, 0, 0, raio da fonte]` (o raio em metros, para a penumbra da sombra,
     * spec 013); as meias medidas na de área.
     */
    cones: number[];
    /**
     * Na luz de área retangular, o eixo da largura do retângulo (unitário, perpendicular à direção; as meias medidas
     * em `cones`: `[meia largura, meia altura, 0, 0]`); zeros nas outras.
     */
    axis: number[];
    /**
     * A fonte (spec 042): `[a, b, forma, marcas]` — a medida `a` (o raio angular do disco da direcional, em radianos; o
     * raio da pontual e da de foco, em metros; a meia largura ou o raio da de área), a medida `b` (a meia altura do
     * retângulo), a forma (`LIGHT_SHAPE`) e as marcas (`LIGHT_VISIBLE`: a fonte aparece aos raios que a atingem;
     * `LIGHT_LOCAL`: a direcional nasce dentro da cena).
     */
    source: number[];
}

/** A forma da fonte de uma luz (`source[2]`): sem área, disco, retângulo ou esfera. */
export const LIGHT_SHAPE = Object.freeze({ none: 0, disc: 1, rect: 2, sphere: 3 });
/** A forma de uma fonte com área, na autoria. */
export type LightShape = 'disc' | 'rect' | 'sphere';
/** Marca de `source[3]`: a fonte é visível aos raios que a atingem (reflexos, transmissivos, luz rebatida). */
export const LIGHT_VISIBLE = 1;
/**
 * Marca de `source[3]`: a direcional nasce dentro da cena (um refletor de estúdio distante, de raios paralelos) — não
 * atravessa a atmosfera do `Sky` nem as nuvens e não ilumina o céu. Sem a marca, a direcional vem de fora (o sol, a lua).
 */
export const LIGHT_LOCAL = 2;

/** Valores do construtor das luzes: os campos do dado exceto `kind`, com `castShadow` booleano. */
export interface LightValues extends Partial<
    Omit<LightData, 'kind' | 'castShadow' | 'cones' | 'axis' | 'source'>
> {
    /** Projeta sombra (1/0 no layout; booleano nos valores). */
    castShadow?: boolean;
    /**
     * A fonte aparece aos raios que a atingem — nos reflexos, através de transmissivos e na luz rebatida (spec 042).
     * Só tem efeito na fonte com área (disco, retângulo, esfera). Padrão: `true`.
     */
    visible?: boolean;
}

/**
 * Base dos tipos de luz (`DirectionalLight`, `PointLight`, `SpotLight`, `RectLight`): um struct comum num pool, lido
 * pela contribuição das luzes ao ponto de cena `scene_direct_lighting` (spec 011) — o desenho não conhece nenhuma classe
 * de luz. Cor e intensidade em unidades físicas: lux na direcional, candela na pontual e na spot, candela por metro
 * quadrado (a luminância do emissor) na de área.
 *
 * `kind`: 0 = direcional, 1 = pontual, 2 = spot, 3 = área retangular.
 */
export abstract class Light extends Entity<LightData> implements Resource {
    /**
     * O dado da aplicação (pool `Light`, no WGSL `LightSource`): todos os tipos de luz usam o mesmo layout. A posição é
     * guardada em duas partes (spec 044): `position` é a parte local e `block` o bloco, divididos no empacotamento.
     */
    static readonly schema = new StructSchema(
        'Light',
        {
            kind: FieldType.u32,
            castShadow: FieldType.u32,
            intensity: FieldType.f32,
            range: FieldType.f32,
            position: FieldType.vec4f,
            direction: FieldType.vec4f,
            color: FieldType.vec4f,
            cones: FieldType.vec4f,
            axis: FieldType.vec4f,
            source: FieldType.vec4f,
            block: FieldType.vec4i,
        },
        { wgslName: 'LightSource', blocks: { position: 'block' } },
    );

    /**
     * A luz do quadro (pool `LightFrame`, no WGSL `Light`), só na GPU: o mesmo dado com a posição no referencial da
     * câmera do quadro (spec 044), escrito pelo estado das luzes a cada quadro pela diferença exata de blocos. É o que
     * quem ilumina lê (`lights`).
     */
    static readonly frameSchema = new StructSchema(
        'LightFrame',
        {
            kind: FieldType.u32,
            castShadow: FieldType.u32,
            intensity: FieldType.f32,
            range: FieldType.f32,
            position: FieldType.vec4f,
            direction: FieldType.vec4f,
            color: FieldType.vec4f,
            cones: FieldType.vec4f,
            axis: FieldType.vec4f,
            source: FieldType.vec4f,
        },
        { wgslName: 'Light' },
    );

    /**
     * O campo `source` de uma fonte de medidas `a` e `b` e forma `shape`: medida negativa vale 0; a fonte sem medida
     * não tem área (forma `none`), e só a que tem área leva a marca de visível.
     */
    static source(a: number, b: number, shape: number, visible: boolean | undefined): number[] {
        const size = Math.max(0, a);
        const area = size > 0 && shape !== LIGHT_SHAPE.none;
        return [
            size,
            Math.max(0, b),
            area ? shape : LIGHT_SHAPE.none,
            area && visible !== false ? LIGHT_VISIBLE : 0,
        ];
    }

    state: ResourceState = ResourceState.Uninitialized;

    /** Pool de leitura: a contribuição das luzes itera os slots vivos. */
    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'light',
                role: 'storage-ro',
                schema: Light.schema,
                storage: 'pool',
                // Slot liberado volta a zero (intensidade 0): quem percorre o pool sem o bitset de vivos (os acertos da
                // iluminação global, spec 033) não ilumina com uma luz que saiu.
                clearOnRelease: true,
            },
            {
                // Escrito a cada quadro pelo estado das luzes a partir do dado (que volta a zero no slot liberado).
                id: 'frame',
                role: 'storage-rw',
                schema: Light.frameSchema,
                storage: 'pool',
                upload: 'never',
            },
        ];
    }

    /** Sem pipelines próprios: a luz é dado, a contribuição de cena é quem itera. */
    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
