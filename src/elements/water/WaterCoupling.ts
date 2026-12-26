import { Entity } from '../../scene/contracts/Entity';
import type { Resource } from '../../scene/contracts/Resource';
import { ResourceState } from '../../scene/contracts/ResourceState';
import { FieldType } from '../../scene/descriptors/FieldType';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import type { FluidBody } from '../physics/bodies/FluidBody';

/** Opções de um `WaterCoupling`. Unidades do SI. */
export interface WaterCouplingOptions {
    /** O corpo de fluido (PBF, com reserva e sem partículas iniciais) de onde saem as partículas da região. */
    readonly particles: FluidBody;
    /** Células das águas rasas da cena (largura × altura). */
    readonly cells: number;
    /** O lado de uma célula das águas rasas (m). */
    readonly cell: number;
    /** Partículas por lado de célula: o espaçamento delas é o lado da célula sobre este número. Padrão 4. */
    readonly perSide?: number;
    /** O meio lado da região (m), no máximo: ela encolhe até o orçamento de partículas a encher. Padrão 1,5. */
    readonly radius?: number;
    /** Até que distância de uma vista (m) um toque aciona a região. Padrão 30. */
    readonly reach?: number;
    /** O tempo (s) sem toque e com a água de dentro parada depois do qual a região se desfaz. Padrão 2. */
    readonly calm?: number;
    /**
     * A velocidade média das partículas (m/s) abaixo da qual a água de dentro conta como parada. Padrão 0,12 (em
     * repouso as partículas do PBF tremem a 0,06 m/s em média — medido, smoke `waterCoupling`).
     */
    readonly calmSpeed?: number;
    /** O volume (m³) que um casco tem de deslocar numa célula num quadro para acionar a região. Padrão 10⁻⁴. */
    readonly trigger?: number;
    /** A âncora do domínio das partículas (o bloco). Padrão a origem. */
    readonly anchor?: readonly [number, number, number];
    /**
     * A distância da vista (m) até onde a água é de partículas o tempo todo: a célula molhada a menos dela pede a
     * região sem toque, e a região viva anda atrás da vista (uma célula por quadro em cada eixo). Padrão 0: desligado
     * (a região só nasce no toque ou na borda de uma queda).
     */
    readonly follow?: number;
}

/** Dado de um `WaterCoupling` (layout de `WaterCoupling.schema`). */
export interface WaterCouplingData {
    anchor: [number, number, number, number];
    /** O primeiro slot do corpo de fluido no pool das partículas (escrito pelo estágio quando o pool muda). */
    first: number;
    capacity: number;
    per_side: number;
    half: number;
    spacing: number;
    reach: number;
    calm_speed: number;
    trigger: number;
    calm_frames: number;
    /** A distância da vista (m) do pedido de proximidade; 0 sem ele. */
    follow: number;
    _pad1: number;
    _pad2: number;
}

const RegionSchema = new StructSchema('WaterCouplingRegion', {
    lo: FieldType.vec2i,
    hi: FieldType.vec2i,
    state: FieldType.u32,
    calm: FieldType.u32,
    age: FieldType.u32,
    alive: FieldType.u32,
    floor: FieldType.f32,
    /** Os pedidos negados desde o começo (contador). */
    denied: FieldType.f32,
    /** Quanto a caixa andou no quadro (células): a caixa de antes é `lo − shift`, `hi − shift`. */
    shift: FieldType.vec2i,
});
const WordSchema = new StructSchema('WaterCouplingWord', { value: FieldType.u32 });
const CellSchema = new StructSchema('WaterCouplingCell', {
    value: FieldType.vec4i,
    more: FieldType.vec4i,
});

/** Os contadores de um `WaterCoupling` (o descritor `counters`), na ordem dos programas. */
export const WATER_COUPLING_COUNTERS = 8;

/** O estado da região de um `WaterCoupling` (o campo `state` do descritor `region`). */
export const WATER_REGION_STATE = Object.freeze({ idle: 0, active: 1, dissolving: 2 });

/**
 * A água de partículas acionada (spec 050, US4): o que liga as águas rasas da cena (`ShallowWater`) ao corpo de fluido
 * de partículas que as substitui onde um corpo as toca perto de uma vista. O `WaterCouplingFlow` põe a região (uma
 * caixa de células inteiras das águas rasas, do tamanho que o orçamento de partículas enche) no toque, faz a água dela
 * virar partículas, troca água com as células de fora pelo fluxo das águas rasas na borda e, quando o toque cessa e a
 * água acalma, devolve tudo às águas rasas. Com `follow`, a água perto da vista é de partículas o tempo todo: a região
 * nasce sem toque e anda atrás da vista, enchendo as células que entram e devolvendo a água das que saem. A água é
 * conservada do começo ao fim. O orçamento é a capacidade do corpo de fluido. Um por cena.
 *
 * Descritores escritos na GPU: `region` (a caixa, o estado, as partículas vivas), `cells` (por célula das águas
 * rasas: as partículas, as retiradas pedidas, as devolvidas), `free` (a pilha de vagas) e `counters`.
 */
export class WaterCoupling extends Entity<WaterCouplingData> implements Resource {
    static readonly schema = new StructSchema(
        'WaterCoupling',
        {
            anchor: FieldType.vec4i,
            first: FieldType.u32,
            capacity: FieldType.u32,
            per_side: FieldType.u32,
            half: FieldType.u32,
            spacing: FieldType.f32,
            reach: FieldType.f32,
            calm_speed: FieldType.f32,
            trigger: FieldType.f32,
            calm_frames: FieldType.u32,
            follow: FieldType.f32,
            _pad1: FieldType.u32,
            _pad2: FieldType.u32,
        },
        { addressSpace: 'uniform' },
    );

    /** O schema da região (o descritor `region`). */
    static readonly regionSchema = RegionSchema;

    state: ResourceState = ResourceState.Uninitialized;

    /** O corpo de fluido das partículas da região. */
    readonly particles: FluidBody;

    private readonly cells: number;

    /** @throws RangeError com o corpo sem reserva, ou valores não positivos. */
    constructor(options: WaterCouplingOptions) {
        super();
        const body = options.particles;
        if (body.reserve < 1)
            throw new RangeError('WaterCoupling: o corpo de fluido precisa de reserva (capacity).');
        const positive = (name: string, value: number): number => {
            if (!(value > 0) || !Number.isFinite(value))
                throw new RangeError(`WaterCoupling: ${name} ${value} tem de ser positivo.`);
            return value;
        };
        const perSide = Math.max(1, Math.trunc(options.perSide ?? 4));
        const cell = positive('cell', options.cell);
        this.particles = body;
        this.cells = Math.max(1, Math.trunc(options.cells));
        const anchor = options.anchor ?? ([0, 0, 0] as const);
        this.data = {
            anchor: [anchor[0], anchor[1], anchor[2], 0],
            first: 0,
            capacity: body.reserve,
            per_side: perSide,
            half: Math.max(2, Math.round(positive('radius', options.radius ?? 1.5) / cell)),
            spacing: cell / perSide,
            reach: positive('reach', options.reach ?? 30),
            calm_speed: positive('calmSpeed', options.calmSpeed ?? 0.12),
            trigger: positive('trigger', options.trigger ?? 1e-4),
            // O tempo de calma em passos da física de 60 Hz.
            calm_frames: Math.max(1, Math.round(positive('calm', options.calm ?? 2) * 60)),
            follow: Math.max(0, options.follow ?? 0),
            _pad1: 0,
            _pad2: 0,
        };
    }

    /** O orçamento: as partículas que a região pode ter. */
    get capacity(): number {
        return this.rawData.capacity;
    }

    /** O espaçamento das partículas (m). */
    get spacing(): number {
        return this.rawData.spacing;
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [
            { id: 'params', role: 'uniform', schema: WaterCoupling.schema },
            { id: 'region', role: 'storage-rw', schema: RegionSchema, upload: 'never', count: 1 },
            {
                id: 'cells',
                role: 'storage-rw',
                schema: CellSchema,
                upload: 'never',
                count: this.cells,
            },
            {
                id: 'free',
                role: 'storage-rw',
                schema: WordSchema,
                upload: 'never',
                count: this.capacity,
            },
            {
                id: 'counters',
                role: 'storage-rw',
                schema: WordSchema,
                upload: 'never',
                count: WATER_COUPLING_COUNTERS,
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
