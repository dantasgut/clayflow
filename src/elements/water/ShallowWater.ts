import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import { FieldType } from '../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';

/** Opções de um `ShallowWater`. Unidades do SI. */
export interface ShallowWaterOptions {
    /** O centro do domínio no plano (x, z). Padrão (0, 0). */
    readonly center?: readonly [number, number];
    /** Células por lado: [em x, em z]. Padrão [256, 256]. */
    readonly resolution?: readonly [number, number];
    /** O lado de uma célula (m). Padrão 1. */
    readonly cell?: number;
    /** O passo de tempo (s). Padrão 1/120. A onda mais rápida não pode atravessar meia célula num passo. */
    readonly step?: number;
    /**
     * Passos por passo da física da cena. Padrão 2 (com o passo padrão de 1/120 s e a física a 60 Hz, o tempo real). A
     * água anda com o relógio da cena: no quadro com vários passos da física ela dá os dela para cada um.
     */
    readonly stepsPerFrame?: number;
    /** A gravidade (m/s²). Padrão 9,80665. */
    readonly gravity?: number;
    /** O coeficiente de Manning do fundo (s/m^(1/3)); 0 = sem atrito. Padrão 0,03 (leito natural). */
    readonly manning?: number;
    /** A profundidade (m) abaixo da qual a célula é seca. Padrão 10⁻⁴. */
    readonly dry?: number;
    /**
     * A borda aberta ao mar (spec 050, T063): nas células de nível imposto o nível leva as ondas do `Ocean` da cena
     * naquele ponto — a onda entra pela borda com a velocidade que tem em água rasa, e a que volta da praia sai por
     * ela. As águas rasas a fazem empinar, quebrar e correr pela praia. Precisa de um `Ocean` na cena. Padrão `false`.
     */
    readonly openSea?: boolean;
    /**
     * A menor onda do mar que entra pela borda aberta (m, a largura da amostra das ondas): as mais curtas ficam de
     * fora (a grade não as representa e as águas rasas as levariam depressa demais). Padrão 4 células.
     */
    readonly seaFootprint?: number;
    /**
     * Uma ondulação regular que chega pela borda de nível imposto: a altura da crista ao cavado (m) e o período (s).
     * Soma-se às ondas do mar quando há `openSea`. Padrão nenhuma.
     */
    readonly swell?: { readonly height: number; readonly period: number };
    /**
     * A dispersão e a quebra das ondas (o termo de Boussinesq de Madsen & Sørensen, B = 1/15, sobre o esquema das águas
     * rasas): a onda anda com a celeridade da dispersão linear (até k d ≈ 3) e mantém a forma até quebrar — crista
     * aguda, cavado plano — em vez de virar degrau cedo, como nas águas rasas puras. Onde a frente passa de 30° ou sobe
     * mais depressa que 0,6 √(g h) a dispersão sai (a frente vira ressalto, a onda quebrada) e volta quando o Froude do
     * ressalto cai abaixo de 1,3; a marca de quebra, o rolo da frente e a potência dissipada por célula ficam no
     * descritor `surf`. A profundidade de repouso é a inicial (`depth`): serve à água que começa parada (a praia, o
     * lago), não ao rio. Custa um sistema tridiagonal por linha e por coluna a cada passo. Padrão `false`.
     */
    readonly dispersion?: boolean;
}

/** Dado de um `ShallowWater` (layout de `ShallowWater.schema`). */
export interface ShallowWaterData {
    origin: [number, number];
    cell: number;
    step: number;
    width: number;
    height: number;
    gravity: number;
    manning: number;
    dry: number;
    steps: number;
    /** 1: as células de nível imposto levam as ondas do mar da cena. */
    sea: number;
    seaFootprint: number;
    /** A ondulação regular da borda: (a amplitude em m, o período em s; 0 = nenhuma). */
    swell: [number, number];
    /** 1: com o termo dispersivo e a quebra (`dispersion`). */
    dispersion: number;
}

const WordSchema = new StructSchema('ShallowWaterWord', { value: FieldType.vec4f });
const WakeSchema = new StructSchema('ShallowWaterWake', { value: FieldType.vec4i });
/**
 * O registro da quebra de uma célula (`ShallowWater.surf`): `mark` = (o alcance da zona quebrada em m — a marca de
 * quebra, > 0 dentro dela —, o degrau H2 − H1 da frente em m, a espessura do rolo sobre a superfície em m, a potência
 * dissipada na célula em W); `lag` = (a variação da velocidade das faces da célula no último passo, em x e em z, —, —).
 */
const SurfSchema = new StructSchema('ShallowWaterSurf', {
    mark: FieldType.vec4f,
    lag: FieldType.vec4f,
});

/**
 * Um corpo de águas rasas (spec 050, US5): a água sobre um chão num domínio retangular em grade, simulada na GPU pelo
 * `ShallowWaterFlow` — a profundidade e a velocidade por célula, com frentes, remansos, molhar e secar, a massa
 * conservada. O descritor `ground` (um `vec4f` por célula: o chão, a fonte de água em m/s, o nível imposto ou −3·10³⁸, a
 * profundidade inicial) é gravado pelo grafo da entidade (`shallowWaterInput`); o `state` (profundidade, velocidade em
 * x na face oeste, em z na face sul, o volume submerso dos cascos na célula) é o da simulação. Quem desenha a água, as partículas e as consultas leem dali
 * (`shallowWaterSample`). Um por cena.
 */
export class ShallowWater extends Entity<ShallowWaterData> implements Resource {
    /** Os parâmetros (uniform). */
    static readonly schema = new StructSchema(
        'ShallowWater',
        {
            origin: FieldType.vec2f,
            cell: FieldType.f32,
            step: FieldType.f32,
            width: FieldType.u32,
            height: FieldType.u32,
            gravity: FieldType.f32,
            manning: FieldType.f32,
            dry: FieldType.f32,
            steps: FieldType.u32,
            sea: FieldType.u32,
            seaFootprint: FieldType.f32,
            swell: FieldType.vec2f,
            dispersion: FieldType.u32,
        },
        { addressSpace: 'uniform' },
    );

    /** O schema de um `vec4f` do estado e do chão. */
    static readonly wordSchema = WordSchema;

    /** O schema do registro da quebra de uma célula (o descritor `surf`). */
    static readonly surfSchema = SurfSchema;

    state: ResourceState = ResourceState.Uninitialized;

    /** @throws RangeError resolução fora de 4 a 2048, ou célula, passo ou gravidade não positivos. */
    constructor(options: ShallowWaterOptions = {}) {
        super();
        const [width, height] = options.resolution ?? [256, 256];
        const whole = (v: number): boolean => Number.isInteger(v) && v >= 4 && v <= 2048;
        if (!whole(width) || !whole(height))
            throw new RangeError(
                `ShallowWater: resolution [${width}, ${height}] fora de 4 a 2048.`,
            );
        const positive = (name: string, value: number): number => {
            if (!(value > 0) || !Number.isFinite(value))
                throw new RangeError(`ShallowWater: ${name} ${value} tem de ser positivo.`);
            return value;
        };
        const cell = positive('cell', options.cell ?? 1);
        const center = options.center ?? ([0, 0] as const);
        this.data = {
            // A célula (i, j) tem o centro em origem + (i, j) · célula.
            origin: [center[0] - 0.5 * (width - 1) * cell, center[1] - 0.5 * (height - 1) * cell],
            cell,
            step: positive('step', options.step ?? 1 / 120),
            width,
            height,
            gravity: positive('gravity', options.gravity ?? 9.80665),
            manning: Math.max(0, options.manning ?? 0.03),
            dry: positive('dry', options.dry ?? 1e-4),
            steps: Math.max(1, Math.trunc(options.stepsPerFrame ?? 2)),
            sea: options.openSea === true ? 1 : 0,
            seaFootprint: positive('seaFootprint', options.seaFootprint ?? 4 * cell),
            swell:
                options.swell === undefined
                    ? [0, 0]
                    : [
                          0.5 * Math.max(0, options.swell.height),
                          positive('swell.period', options.swell.period),
                      ],
            dispersion: options.dispersion === true ? 1 : 0,
        };
    }

    /** As células do domínio. */
    get cells(): number {
        return this.rawData.width * this.rawData.height;
    }

    /** A resolução: [células em x, em z]. */
    get resolution(): readonly [number, number] {
        return [this.rawData.width, this.rawData.height];
    }

    /** O lado de uma célula (m). */
    get cell(): number {
        return this.rawData.cell;
    }

    /** O centro da célula (0, 0) no plano. */
    get origin(): readonly [number, number] {
        return [this.rawData.origin[0], this.rawData.origin[1]];
    }

    /** O centro do domínio: (x, 0, z). */
    get center(): readonly [number, number, number] {
        const d = this.rawData;
        return [
            d.origin[0] + 0.5 * (d.width - 1) * d.cell,
            0,
            d.origin[1] + 0.5 * (d.height - 1) * d.cell,
        ];
    }

    /** Passos por quadro. */
    get stepsPerFrame(): number {
        return this.rawData.steps;
    }

    /** A borda de nível imposto leva as ondas do mar da cena (`openSea`). */
    get openSea(): boolean {
        return this.rawData.sea !== 0;
    }

    /** Com o termo dispersivo e a quebra das ondas (`dispersion`). */
    get dispersive(): boolean {
        return this.rawData.dispersion !== 0;
    }

    /**
     * Conta as gravações do chão pelo grafo: quando muda, o estágio põe a água na profundidade inicial. Não é dado da
     * entidade (escrevê-lo faria o grafo dela recomeçar).
     */
    seeded = 0;

    /** Os passos que o estágio já gravou desde a última semente (o tempo simulado é `stepped` × o passo). */
    stepped = 0;

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'params', role: 'uniform', schema: ShallowWater.schema },
            {
                id: 'ground',
                role: 'storage-rw',
                schema: WordSchema,
                upload: 'never',
                count: this.cells,
            },
            {
                id: 'state',
                role: 'storage-rw',
                schema: WordSchema,
                upload: 'never',
                count: this.cells,
            },
            // A esteira dos corpos (spec 050, US7): por célula, em ponto fixo, o volume submerso dos cascos, o
            // impulso que deram à água no quadro (x, z) e o volume que deslocaram — somados pelo estágio dos corpos,
            // aplicados e zerados pelo das águas rasas.
            {
                id: 'wake',
                role: 'storage-rw',
                schema: WakeSchema,
                upload: 'never',
                count: this.cells,
            },
            // As células seguradas pela água de partículas (spec 050, US4; `WaterCoupling`): por célula, a profundidade
            // imposta mais 1 (0: a célula é livre), o volume que os fluxos das faces fariam entrar (m³, acumulado
            // pelo passo da profundidade) e dois valores do acoplador.
            {
                id: 'held',
                role: 'storage-rw',
                schema: WordSchema,
                upload: 'never',
                count: this.cells,
            },
            // A espuma (spec 050, T077): por célula, a cobertura (0 a 1) e a do quadro em preparo.
            {
                id: 'foam',
                role: 'storage-rw',
                schema: WordSchema,
                upload: 'never',
                count: this.cells,
            },
            // O registro da quebra (`dispersion`): por célula, a marca de quebra, o degrau da frente, o rolo e a
            // potência dissipada, e a variação da velocidade do último passo. Sem a dispersão, uma célula só.
            {
                id: 'surf',
                role: 'storage-rw',
                schema: SurfSchema,
                upload: 'never',
                count: this.dispersive ? this.cells : 1,
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
