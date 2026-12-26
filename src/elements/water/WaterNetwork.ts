import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import { FieldType } from '../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import type { NodeGraph } from '../../scene/graph/NodeGraph';

/** Segundos de um ano (a chuva é declarada em m/ano). */
const YEAR = 365.25 * 24 * 3600;

/** Uma regra por ponto do relevo: os nós, as ligações e a saída (`f32`), com a posição em `graphArgument('position')`. */
export interface ReliefRule {
    readonly nodes: ConstructorParameters<typeof NodeGraph>[0]['nodes'];
    readonly links: NonNullable<ConstructorParameters<typeof NodeGraph>[0]['links']>;
    readonly output: string;
}

/** Uma nascente: o ponto (x, z) no plano e a vazão (m³/s). */
export interface WaterSpring {
    readonly at: readonly [number, number];
    readonly flow: number;
}

/** Opções de uma `WaterNetwork`. Unidades do SI, salvo a chuva. */
export interface WaterNetworkOptions {
    /** O centro do domínio no plano (x, z), no espaço local do terreno. Padrão (0, 0). */
    readonly center?: readonly [number, number];
    /** O lado do domínio (m). Padrão 16 000. */
    readonly extent?: number;
    /** Células por lado do domínio. Padrão 512. */
    readonly resolution?: number;
    /** O nível do mar (m). Padrão 0. */
    readonly seaLevel?: number;
    /** A chuva que escoa (m por ano). Padrão 1. */
    readonly rain?: number;
    /** As nascentes: onde (x, z) e com que vazão (m³/s) a água brota. Padrão nenhuma. */
    readonly springs?: readonly WaterSpring[];
    /** A declividade mínima do plano da água nas depressões (m/m). Padrão 10⁻⁵. */
    readonly minSlope?: number;
    /** A declividade de equilíbrio de um rio de 1 m³/s (m/m). Padrão 0,015. */
    readonly steepness?: number;
    /** O expoente da concavidade do perfil dos rios (θ da lei da potência do rio). Padrão 0,5. */
    readonly concavity?: number;
    /** A declividade do talude das encostas (m/m). Padrão 0,7 (35°). */
    readonly talus?: number;
    /** A vazão a partir da qual o escoamento é rio (m³/s). Padrão 0,25. */
    readonly riverFlow?: number;
    /** A largura do leito de um rio de 1 m³/s (m): a largura cresce com a raiz da vazão. Padrão 7. */
    readonly channelWidth?: number;
    /** A profundidade do leito de um rio de 1 m³/s (m): cresce com a vazão à potência 0,36. Padrão 0,6. */
    readonly channelDepth?: number;
    /**
     * A declividade do leito (m/m) acima da qual o trecho é uma queda: ali o leito só escava o relevo (antes da face do
     * degrau, o nicho da queda) e nunca o enche — depois da face a água cai livre até o chão do relevo. Padrão 0,5.
     */
    readonly fallSlope?: number;
    /** A erosão: com `false` o relevo fica como é e só a rede de água é calculada sobre ele. Padrão `true`. */
    readonly erosion?: boolean;
    /**
     * A resistência da rocha: a regra que dá, em cada ponto, o máximo (m) que a água escava ali abaixo do relevo. Onde
     * ela é pequena o rio não aprofunda o vale e o degrau do relevo fica — uma queda; rio acima o perfil recomeça da
     * cota que ficou. Padrão: sem limite (a rocha cede até o perfil de equilíbrio). Os nós dela não podem repetir os
     * identificadores dos da regra do relevo (a não ser o mesmo nó, como o argumento da posição).
     */
    readonly resistance?: ReliefRule;
    /** Passadas por quadro, no máximo, enquanto a rede é calculada. Padrão 96. */
    readonly passesPerFrame?: number;
}

/** Dado de uma `WaterNetwork` (layout de `WaterNetwork.schema`). */
export interface WaterNetworkData {
    origin: [number, number];
    cell: number;
    sea: number;
    width: number;
    height: number;
    _pad0: number;
    _pad1: number;
    river_flow: number;
    channel_width: number;
    channel_depth: number;
    fall_slope: number;
}

const CellSchema = new StructSchema('WaterNetworkCell', { value: FieldType.vec4f });

/**
 * A rede de água de um relevo (spec 050, US2): onde a água se acumula e por onde escoa num domínio quadrado, calculada
 * na GPU pelo grafo que `waterNetwork(...)` monta — as depressões cheias até transbordarem (os lagos), o receptor e a
 * vazão de cada célula (os rios), o relevo escavado até o perfil de equilíbrio dos rios e o talude das encostas. O
 * descritor `field` tem dois `vec4f` por célula: (chão escavado, nível da água, vazão, direção do receptor) e (relevo
 * de antes da água, —, —, a marca de gravado). Quem desenha o relevo, a água e a física lê dali
 * (`waterNetworkSample`). Enquanto o cálculo não termina, os leitores usam o relevo como é. Uma por cena.
 */
export class WaterNetwork extends Entity<WaterNetworkData> implements Resource {
    /** Os parâmetros da rede (uniform). */
    static readonly schema = new StructSchema(
        'WaterNetwork',
        {
            origin: FieldType.vec2f,
            cell: FieldType.f32,
            sea: FieldType.f32,
            width: FieldType.u32,
            height: FieldType.u32,
            _pad0: FieldType.u32,
            _pad1: FieldType.u32,
            river_flow: FieldType.f32,
            channel_width: FieldType.f32,
            channel_depth: FieldType.f32,
            fall_slope: FieldType.f32,
        },
        { addressSpace: 'uniform' },
    );

    /** O schema de um `vec4f` do campo. */
    static readonly cellSchema = CellSchema;

    state: ResourceState = ResourceState.Uninitialized;

    /** As opções com os padrões (o grafo da rede as lê). */
    readonly options: Required<Omit<WaterNetworkOptions, 'center' | 'resistance'>> & {
        readonly center: readonly [number, number];
        readonly resistance: ReliefRule | undefined;
    };

    /**
     * @throws RangeError extensão, resolução, chuva ou coeficientes não positivos; resolução abaixo de 8 ou acima de
     * 2048.
     */
    constructor(options: WaterNetworkOptions = {}) {
        super();
        const positive = (name: string, value: number): number => {
            if (!(value > 0) || !Number.isFinite(value))
                throw new RangeError(`WaterNetwork: ${name} ${value} tem de ser positivo.`);
            return value;
        };
        const resolution = options.resolution ?? 512;
        if (!Number.isInteger(resolution) || resolution < 8 || resolution > 2048)
            throw new RangeError(`WaterNetwork: resolution ${resolution} fora de 8 a 2048.`);
        this.options = Object.freeze({
            center: options.center ?? ([0, 0] as const),
            extent: positive('extent', options.extent ?? 16_000),
            resolution,
            seaLevel: options.seaLevel ?? 0,
            rain: positive('rain', options.rain ?? 1),
            springs: Object.freeze(
                (options.springs ?? []).map((s) => ({
                    at: [s.at[0], s.at[1]] as const,
                    flow: positive('springs[].flow', s.flow),
                })),
            ),
            minSlope: positive('minSlope', options.minSlope ?? 1e-5),
            steepness: positive('steepness', options.steepness ?? 0.015),
            concavity: positive('concavity', options.concavity ?? 0.5),
            talus: positive('talus', options.talus ?? 0.7),
            riverFlow: positive('riverFlow', options.riverFlow ?? 0.25),
            channelWidth: positive('channelWidth', options.channelWidth ?? 7),
            channelDepth: positive('channelDepth', options.channelDepth ?? 0.6),
            fallSlope: positive('fallSlope', options.fallSlope ?? 0.5),
            erosion: options.erosion ?? true,
            resistance: options.resistance,
            passesPerFrame: Math.max(1, Math.trunc(options.passesPerFrame ?? 96)),
        });
        const o = this.options;
        const cell = o.extent / (resolution - 1);
        this.data = {
            origin: [o.center[0] - 0.5 * o.extent, o.center[1] - 0.5 * o.extent],
            cell,
            sea: o.seaLevel,
            width: resolution,
            height: resolution,
            _pad0: 0,
            _pad1: 0,
            river_flow: o.riverFlow,
            channel_width: o.channelWidth,
            channel_depth: o.channelDepth,
            fall_slope: o.fallSlope,
        };
    }

    /** O lado de uma célula do domínio (m). */
    get cell(): number {
        return this.rawData.cell;
    }

    /** As células do domínio. */
    get cells(): number {
        return this.rawData.width * this.rawData.height;
    }

    /** A chuva que escoa, em m/s. */
    get rainRate(): number {
        return this.options.rain / YEAR;
    }

    /**
     * A rede já foi calculada (o grafo dela gravou o campo). O grafo a marca aqui para quem pergunta na CPU; os
     * leitores da GPU conferem a marca que o próprio campo leva. Não é dado da entidade: escrevê-lo faria o grafo dela
     * recomeçar.
     */
    ready = false;

    getDescriptors(): readonly GPUDescriptor[] {
        const cells = this.rawData.width * this.rawData.height;
        return [
            { id: 'params', role: 'uniform', schema: WaterNetwork.schema },
            {
                id: 'field',
                role: 'storage-rw',
                schema: CellSchema,
                upload: 'never',
                count: 2 * cells,
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
