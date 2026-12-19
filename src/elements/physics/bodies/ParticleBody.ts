import { KinematicControl, KinematicLocalSchema } from './KinematicControl';
import {
    BODY_ENERGY_HISTORY,
    SoftBodyChunkSchema,
    SoftBodyEnergySchema,
    SoftBodyPartialSchema,
    SoftBodyRangeSchema,
    softEnergyChunks,
} from '../energy/schemas';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import type { StructSchema } from '../../../scene/descriptors/StructSchema';
import { NONE } from '../../../scene/shaders/engineConstants';
import type { MechanicalMaterial } from '../material/MechanicalMaterial';
import { PhysicsBody } from './PhysicsBody';
import { BODY_FLAG, BodyRecordSchema, BodySleepSchema } from './schemas/BodyRecordSchema';
import { BodySleepControl } from './BodySleepControl';

/** Dado por campo das partículas de um corpo: um array por campo do schema, com os componentes de cada partícula. */
export type ParticleFields = Record<string, ArrayLike<number>>;

/**
 * O registro do corpo (`BodyRecord`), por campo (um valor: o corpo tem um registro): os índices locais que a C2 resolve
 * e o que o corpo declara.
 */
export interface BodyRecordData {
    /** Índice local da primeira partícula na faixa do corpo (0; a C2 grava o slot absoluto). */
    first: number[];
    count: number[];
    /** O material do corpo (a C2 grava o slot dele), ou `NONE`. */
    material: (number | { readonly body: MechanicalMaterial; readonly index: number })[];
    flags: number[];
    /** A maior velocidade de uma partícula (m/s; 0 sem limite). */
    max_speed: number[];
    /** O pedido do autor ao sono (a C2 grava o slot dele). */
    sleep_control: { readonly body: BodySleepControl; readonly index: number }[];
    /** O alvo do corpo cinemático (a C2 grava o slot dele), ou 0 nos outros. */
    kinematic: (number | { readonly body: KinematicControl; readonly index: number })[];
    /** A primeira posição no corpo cinemático (local 0; a C2 grava o slot absoluto). */
    kinematic_first: number[];
}

/** Dado de um `ParticleBody`: as partículas por campo (descritor `body`, uma faixa de `count` slots). */
export interface ParticleBodyData {
    /** Partículas por campo. */
    body: ParticleFields;
    /** O registro do corpo (descritor `record`). */
    record?: BodyRecordData;
    /** As posições das partículas no corpo cinemático (descritor `locals`; spec 045, T049). */
    locals?: { local: Float32Array };
}

/** Opções cruas de um corpo de partículas: schema do struct de GPU, contagem e dado por campo. */
export interface ParticleBodyRawOptions {
    /** Schema do struct da partícula (layout de GPU) — define o pool e o estágio que simula. */
    readonly schema: StructSchema;
    /** Número de partículas. */
    readonly count: number;
    /** Dado por campo do schema (`fieldElements(tipo)` números por partícula); campos ausentes ficam com zero. */
    readonly data?: ParticleFields;
    /** O material mecânico do corpo (spec 045). Sem ele, o material padrão da cena. */
    readonly material?: MechanicalMaterial;
}

/** Posições de domínio de um corpo: `x, y, z` por partícula. */
export type ParticlePositions = ArrayLike<number>;

/**
 * Base dos corpos de partículas (spec 008): **um** Resource com N partículas, numa faixa de N slots contíguos do pool
 * do algoritmo (a ordem das partículas é a dos arrays). O dado é por campo (`data.body`), empacotado pela C2 no layout
 * do pool. O estado é da simulação depois da inserção (`upload: 'initial'`); leia-o com `resources.read(corpo, 'body')`.
 *
 * O schema precisa de um campo `pos: vec4f` (posição em `xyz`), que os estágios de desenho leem direto do pool.
 *
 * Cada corpo tem também um registro (`BodyRecord`, descritor `record`: a faixa das partículas, o material mecânico, as
 * marcas), e cada partícula guarda o slot dele em `block.w` (spec 045, R2) — no schema que tem o campo `block: vec4i`.
 * O material é o das opções (`material`), que precisa estar na cena antes do corpo; sem ele, o padrão.
 */
export abstract class ParticleBody<
    TData extends ParticleBodyData = ParticleBodyData,
> extends PhysicsBody<TData> {
    /** Número de partículas. */
    readonly count: number;
    /** Schema do struct da partícula (o do pool). */
    readonly particleSchema: StructSchema;
    /** O material mecânico do corpo (spec 045), ou `undefined`: o padrão da cena. */
    readonly material: MechanicalMaterial | undefined;
    /** O pedido do autor ao sono (spec 045, T048): um recurso à parte, da CPU, parte do corpo. */
    readonly sleepControl = new BodySleepControl();
    /**
     * O alvo do corpo cinemático (spec 045, T049): o recurso à parte, da CPU, que `moveTo` muda; `undefined` nos outros.
     * As partículas seguem a pose dele, cada uma na posição que tinha no corpo na criação (`KinematicLocal`).
     */
    protected kinematic: KinematicControl | undefined = undefined;
    /**
     * Os registros do corpo (spec 045, T091): 1, ou o teto de pedaços do corpo que pode partir — o registro do corpo
     * inteiro e os reservados para os pedaços, em slots seguidos (o pedaço k usa o registro do corpo + k). Os
     * reservados são cópias do primeiro; a GPU aponta as partículas de cada pedaço para o registro dele.
     */
    protected pieceSlots = 1;
    /** O centro das partículas na criação (a origem do referencial do corpo cinemático). */
    private kinematicCenter: readonly [number, number, number] = [0, 0, 0];

    constructor(kind: string, schema: StructSchema, count: number, material?: MechanicalMaterial) {
        super();
        if (!Number.isInteger(count) || count < 1) {
            throw new RangeError(
                `${kind}: o corpo precisa de ao menos uma partícula (recebeu ${count}).`,
            );
        }
        if (!schema.fields.has('pos') || schema.fields.get('pos') !== FieldType.vec4f) {
            throw new TypeError(
                `${kind}: o schema '${schema.name}' precisa do campo pos: vec4f (posição lida pelos estágios de desenho).`,
            );
        }
        this.count = count;
        this.particleSchema = schema;
        this.material = material;
        this.add(this.sleepControl);
    }

    /** Os registros do corpo: 1, ou o teto de pedaços do corpo que pode partir (spec 045, T091). */
    get pieceCount(): number {
        return this.pieceSlots;
    }

    /** O corpo é estático (`motion: 'static'`; spec 045, T049)? A marca de fixo no registro. */
    get isStatic(): boolean {
        const flags = (this.data as ParticleBodyData).record?.flags[0] ?? 0;
        return (flags & BODY_FLAG.fixed) !== 0;
    }

    /**
     * O campo do registro da partícula (`vec4f`) que leva a cor dela no desenho; `undefined` sem ele (o desenho usa a
     * cor do material). Um campo `color` no registro não basta: em alguns solvers ele é dado da simulação.
     */
    get colorField(): string | undefined {
        return undefined;
    }

    /** A partícula guarda o registro do corpo (o schema tem `block: vec4i`)? */
    private get indexed(): boolean {
        return this.particleSchema.fields.get('block') === FieldType.vec4i;
    }

    /**
     * O dado do corpo a partir das partículas por campo: acrescenta o registro do corpo e, em cada partícula, a
     * referência a ele (`block.w`, que a C2 troca pelo slot do registro), com a maior velocidade das partículas
     * (`maxSpeed`, m/s; 0 sem limite).
     */
    protected bodyData(body: ParticleFields, maxSpeed = 0, flags = 0): ParticleBodyData {
        const material = this.material;
        // Um registro por pedaço possível (1 no corpo que não parte), cópias do do corpo inteiro.
        const each = <T>(v: T): T[] => Array.from({ length: this.pieceSlots }, () => v);
        return {
            // Um índice local só (0: o registro do corpo), para todas as partículas da faixa.
            body: this.indexed ? { ...body, 'block.w': 0 as unknown as ArrayLike<number> } : body,
            record: {
                first: each(0),
                count: each(this.count),
                material: each(material === undefined ? NONE.value : { body: material, index: 0 }),
                flags: each(flags),
                max_speed: each(maxSpeed),
                sleep_control: each({ body: this.sleepControl, index: 0 }),
                kinematic: each(
                    this.kinematic === undefined ? 0 : { body: this.kinematic, index: 0 },
                ),
                kinematic_first: each(0),
            },
        };
    }

    /**
     * Faz do corpo um cinemático (spec 045, T049): o alvo começa no centro das partículas, sem rotação, e cada partícula
     * guarda a posição dela em relação a esse centro. Devolve as posições no corpo (o dado do descritor `locals`).
     */
    protected makeKinematic(positions: ArrayLike<number>): Float32Array {
        const n = this.count;
        let cx = 0;
        let cy = 0;
        let cz = 0;
        for (let i = 0; i < n; i++) {
            cx += positions[3 * i]!;
            cy += positions[3 * i + 1]!;
            cz += positions[3 * i + 2]!;
        }
        this.kinematicCenter = [cx / n, cy / n, cz / n];
        const local = new Float32Array(4 * n);
        for (let i = 0; i < n; i++) {
            local[4 * i] = positions[3 * i]! - this.kinematicCenter[0];
            local[4 * i + 1] = positions[3 * i + 1]! - this.kinematicCenter[1];
            local[4 * i + 2] = positions[3 * i + 2]! - this.kinematicCenter[2];
        }
        this.kinematic = new KinematicControl(this.kinematicCenter, [0, 0, 0, 1]);
        this.add(this.kinematic);
        return local;
    }

    /**
     * Move o corpo cinemático à mão (spec 045, T049): a pose em que ele chega no fim do quadro — `position`, onde fica o
     * centro das partículas da criação; `rotation`, a rotação em volta dele. As partículas seguem em bloco, sem ser
     * empurradas (massa infinita), e empurram as outras.
     * @throws Error se o corpo não é cinemático (`motion: 'kinematic'`).
     */
    moveTo(
        position: readonly [number, number, number],
        rotation: readonly [number, number, number, number] = [0, 0, 0, 1],
    ): void {
        if (this.kinematic === undefined)
            throw new Error("moveTo: só o corpo cinemático (motion: 'kinematic') se move à mão.");
        this.kinematic.set(position, rotation);
    }

    /** As posições das partículas no corpo cinemático (`KinematicLocal`, enviadas na inserção); nenhuma nos outros. */
    protected kinematicDescriptors(): readonly GPUDescriptor[] {
        if (this.kinematic === undefined) return [];
        return [
            {
                id: 'locals',
                role: 'storage-ro',
                schema: KinematicLocalSchema,
                storage: 'pool',
                upload: 'initial',
                count: this.count,
            },
        ];
    }

    /**
     * A faixa (`SoftBodyRange`) e os blocos (`SoftBodyChunk`) da série de energia do corpo (spec 037; todo corpo de
     * partículas, spec 045 T044), com os inícios locais — a C2 soma o primeiro slot de cada faixa. `algorithm`: o código
     * da fonte (`SOFT_ENERGY_ALGORITHM`); `edges`: os elementos que a fonte soma além das partículas (as arestas do
     * XPBD, os tetraedros do FEM); `edgeColors`: as cores das arestas.
     */
    protected energyRange(
        algorithm: number,
        edges = 0,
        edgeColors = 0,
        bends = 0,
        bendColors = 0,
        segments = 0,
        volumes = 0,
        volumeColors = 0,
    ): { range: ParticleFields; chunks: ParticleFields } {
        // Os blocos cobrem o maior dos trechos (as partículas e cada tipo de restrição).
        const chunks = softEnergyChunks(this.count, Math.max(edges, bends, segments, volumes));
        return {
            range: {
                first: [0],
                count: [this.count],
                first_edge: [0],
                edge_count: [edges],
                algorithm: [algorithm],
                first_chunk: [0],
                chunk_count: [chunks],
                edge_colors: [edgeColors],
                first_bend: [0],
                bend_count: [bends],
                bend_colors: [bendColors],
                first_segment: [0],
                segment_count: [segments],
                first_scratch: [0],
                first_volume: [0],
                volume_count: [volumes],
                volume_colors: [volumeColors],
            },
            chunks: {
                range: new Uint32Array(chunks),
                chunk: Uint32Array.from({ length: chunks }, (_, k) => k),
            },
        };
    }

    /**
     * Os descritores da série de energia (`energyRange`): a faixa e os blocos, enviados na inserção; a soma de cada
     * bloco (`SoftBodyPartial`) e a série (o canal `SoftBodyEnergy`, de 8 fatias, no slot da faixa), alocadas só quando
     * um `EnergyMeter` as pede. `refs`: os descritores dos inícios da faixa que o corpo tem (as arestas ou os tetraedros,
     * as dobradiças, os segmentos e o rascunho da haste).
     */
    protected energyDescriptors(
        edges: number,
        refs: {
            readonly first_edge?: `self:${string}`;
            readonly first_bend?: `self:${string}`;
            readonly first_segment?: `self:${string}`;
            readonly first_scratch?: `self:${string}`;
            readonly first_volume?: `self:${string}`;
        } = {},
    ): GPUDescriptor[] {
        const chunks = softEnergyChunks(this.count, edges);
        return [
            {
                id: 'range',
                role: 'storage-ro',
                schema: SoftBodyRangeSchema,
                storage: 'pool',
                upload: 'initial',
                count: 1,
                slotRefs: { first: 'self:body', first_chunk: 'self:chunks', ...refs },
            },
            {
                id: 'chunks',
                role: 'storage-ro',
                schema: SoftBodyChunkSchema,
                storage: 'pool',
                upload: 'initial',
                count: chunks,
                slotRefs: { range: 'self:range' },
            },
            {
                id: 'partials',
                role: 'storage-rw',
                schema: SoftBodyPartialSchema,
                storage: 'pool',
                upload: 'never',
                allocation: 'onDemand',
                count: chunks,
            },
            {
                id: 'energy',
                role: 'storage-rw',
                schema: SoftBodyEnergySchema,
                storage: 'pool',
                upload: 'never',
                allocation: 'onDemand',
                // Um registro (sem `count`: a C2 o conta como 1, no grupo e no slot da faixa); lido como o do
                // `RigidBody`, campo a campo.
                history: { depth: BODY_ENERGY_HISTORY },
            },
        ];
    }

    /** Acorda o corpo já (spec 045, T048): o estágio do sono atende no quadro seguinte. */
    wake(): void {
        this.requestSleep(false);
    }

    /** Adormece o corpo já (spec 045, T048): o solver deixa de avançá-lo a partir do quadro seguinte. */
    sleep(): void {
        this.requestSleep(true);
    }

    /** Um pedido novo ao sono, no recurso do pedido (da CPU: o corpo é da GPU depois da inserção). */
    private requestSleep(asleep: boolean): void {
        this.sleepControl.request(asleep);
    }

    /** As partículas numa faixa do pool do schema e o registro do corpo (a simulação é dona depois da inserção). */
    getDescriptors(): readonly GPUDescriptor[] {
        return [this.bodyDescriptor(), this.recordDescriptor(), ...this.sleepDescriptors()];
    }

    /**
     * O sono do corpo (spec 045, T047/T048): o estado — uma fatia do canal temporal `BodySleep` por quadro, escrita pelo
     * estágio do sono (`BodySleepFlow`) e lida pelos solvers; alocada com o corpo (16 bytes; zerada: acordado) — e o
     * pedido do autor, um recurso à parte (`BodySleepControl`), parte do corpo e referido pelo registro.
     */
    protected sleepDescriptors(): GPUDescriptor[] {
        return [
            {
                id: 'sleep',
                role: 'storage-rw',
                schema: BodySleepSchema,
                storage: 'pool',
                upload: 'never',
                history: { depth: 2 },
                // Um estado por registro (o slot do sono é o do registro: cada pedaço dorme por si).
                ...(this.pieceSlots > 1 ? { count: this.pieceSlots } : {}),
            },
        ];
    }

    /** Descritor das partículas: pool do schema, `count` slots, enviado só na inserção. */
    protected bodyDescriptor(): GPUDescriptor {
        return {
            id: 'body',
            role: 'storage-rw',
            schema: this.particleSchema,
            storage: 'pool',
            upload: 'initial',
            count: this.count,
            ...(this.indexed ? { slotRefs: { 'block.w': 'self:record' } } : {}),
        };
    }

    /** Descritor do registro do corpo (`BodyRecord`): um slot, enviado na inserção, com os slots resolvidos pela C2. */
    protected recordDescriptor(): GPUDescriptor {
        return {
            id: 'record',
            role: 'storage-rw',
            schema: BodyRecordSchema,
            storage: 'pool',
            upload: 'initial',
            count: this.pieceSlots,
            slotRefs: {
                first: 'self:body',
                ...(this.material === undefined ? {} : { material: 'ref:material' }),
                sleep_control: 'ref:request',
                ...(this.kinematic === undefined
                    ? {}
                    : { kinematic: 'ref:target', kinematic_first: 'self:locals' }),
            },
        };
    }
}

/**
 * Número de partículas de `positions` (`x, y, z` por partícula).
 * @throws RangeError se o tamanho não é múltiplo de 3 ou é zero.
 */
export function particleCount(kind: string, positions: ParticlePositions): number {
    const n = positions.length / 3;
    if (!Number.isInteger(n) || n < 1) {
        throw new RangeError(
            `${kind}: position tem ${positions.length} valores — são 3 (x, y, z) por partícula, ao menos uma.`,
        );
    }
    return n;
}

/**
 * Confere que `values` tem `per` números por partícula para `count` partículas.
 * @throws RangeError com o campo e os tamanhos.
 */
export function requireLength(
    kind: string,
    field: string,
    values: ArrayLike<number>,
    count: number,
    per: number,
): void {
    if (values.length !== count * per) {
        throw new RangeError(
            `${kind}: ${field} tem ${values.length} valores; com ${count} partículas são ${count * per} (${per} por partícula).`,
        );
    }
}

/** `vec4` por partícula a partir de `xyz` por partícula, com `w` dado por `wOf(i)`. */
export function vec4Of(
    xyz: ArrayLike<number> | undefined,
    count: number,
    wOf: (i: number) => number = () => 0,
): Float64Array {
    // Em 64 bits (spec 044): a posição inteira; o empacotamento a divide em bloco e parte local e grava em f32.
    const out = new Float64Array(count * 4);
    for (let i = 0; i < count; i++) {
        out[i * 4] = xyz?.[i * 3] ?? 0;
        out[i * 4 + 1] = xyz?.[i * 3 + 1] ?? 0;
        out[i * 4 + 2] = xyz?.[i * 3 + 2] ?? 0;
        out[i * 4 + 3] = wOf(i);
    }
    return out;
}

/** O mesmo vetor repetido para `count` partículas. */
export function repeated(values: readonly number[], count: number): Float32Array {
    const out = new Float32Array(values.length * count);
    for (let i = 0; i < count; i++) out.set(values, i * values.length);
    return out;
}
