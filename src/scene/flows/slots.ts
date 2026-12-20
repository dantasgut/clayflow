import { NONE } from '../shaders/engineConstants';
import type {
    TextureSpec,
    TextureViewSpec,
    StorageBufferSpec,
    AnyBufferSpec,
    SamplerSpec,
} from '../../core/contracts/index';
import type { Resource } from '../contracts/Resource';
import type { ChannelInfo } from '../contracts/ResourceDirectory';
import type { Schema } from '../descriptors/Schema';
import type { StructSchema } from '../descriptors/StructSchema';
import type { EntityId } from '../world/EntityId';
import type { FrameAccessMode } from './frameAccess';

/** Classe de um Resource (reconhecida por `instanceof`, que sobrevive à minificação). */
export type ResourceType<T extends Resource = Resource> = abstract new (...args: never[]) => T;

/**
 * O que o estágio faz com o dado de um slot (spec 043): a ordem do quadro sai disso. Sem `access`, vale o que a
 * ligação do shader indica (e leitura, sem shader que ligue o dado). Quem escreve um dado que outro estágio também
 * escreve no quadro diz de quem vem depois (`after`: os `type` deles).
 */
export interface SlotDirection {
    /** A direção: lê, escreve, ou lê o que já estava e escreve por cima. */
    readonly access?: FrameAccessMode;
    /** Os `type` dos estágios que escrevem o mesmo dado antes deste (na leitura: os escritores cujo estado ele lê). */
    readonly after?: readonly string[];
    /**
     * Num slot `singleton` ou `work`: os descritores do Resource a que `access` se aplica (os outros o estágio só lê).
     * Obrigatório nesses slots quando `access` não é `read`.
     */
    readonly descriptors?: readonly string[];
}

/** Pool da C2 pela chave (`schema.name` ou `schema.name:algoritmo`). */
export interface PoolSlot<O extends boolean = boolean> {
    /** Tipo do slot. */
    readonly kind: 'pool';
    /** Chave do pool. */
    readonly poolKey: string;
    /** Opcional: o Flow fica pronto sem o pool (resolvido como `undefined`). */
    readonly optional: O;
    /** O que o estágio faz com o dado (spec 043); sem isso, só lê. */
    readonly direction?: SlotDirection;
}

/** O pool do `bodyType` da instância (registro com `bodyType`). Obrigatório. */
export interface BodiesSlot {
    /** Tipo do slot. */
    readonly kind: 'bodies';
    /** O que o estágio faz com o dado (spec 043); sem isso, só lê. */
    readonly direction?: SlotDirection;
}

/** Conjunto de pools; cada um resolvido como o pool ou `undefined` (ainda vazio). Sempre resolvido. */
export interface PoolsSlot {
    /** Tipo do slot. */
    readonly kind: 'pools';
    /** Chaves dos pools. */
    readonly poolKeys: readonly string[];
    /** O que o estágio faz com o dado (spec 043); sem isso, só lê. */
    readonly direction?: SlotDirection;
}

/** O primeiro Resource com `schema` que continua na cena (e passa em `select`). */
export interface SingletonSlot<O extends boolean = boolean> {
    /** Tipo do slot. */
    readonly kind: 'singleton';
    /** Schema do Resource. */
    readonly schema: Schema;
    /** Opcional: o Flow fica pronto sem o Resource (resolvido como `undefined`). */
    readonly optional: O;
    /** Filtro do Resource (padrão: o primeiro com o schema). */
    readonly select?: (resource: Resource) => boolean;
    /** O que o estágio faz com os descritores do Resource (spec 043); sem isso, só lê. */
    readonly direction?: SlotDirection;
}

/**
 * Registro de GPU por entidade de um conjunto `entities`, mantido pela C2 num pool com chave `schema.name`. Cada campo
 * (`u32` no schema) recebe o slot de pool do descritor `descId` do Resource da entidade que é instância do tipo dado —
 * ex.: `Renderable` = `{ transformSlot: [Transform, 'world'], materialSlot: [Material, 'material'] }`. Conjuntos com a
 * mesma declaração compartilham o pool e o slot; estágios só leem.
 */
export interface EntityRecordDeclaration {
    /** Schema do registro (um campo `u32` por entrada de `fields`); o nome é a chave do pool. */
    readonly schema: StructSchema;
    /**
     * Campo → [classe do Resource da entidade, id do descritor em pool cujo slot vai no campo]. Com o terceiro
     * elemento `{ optional: true }`, o tipo não precisa estar em `all`: entidade sem o Resource — ou com o Resource sem
     * o descritor (spec 010) — tem `RECORD_NONE` no campo (spec 009 — ex.: o registro da função `material` da entidade,
     * quando há; a geometria diferencial da superfície, quando ela a declara).
     */
    readonly fields: Readonly<
        Record<string, readonly [ResourceType, string, { readonly optional: true }?]>
    >;
    /**
     * Faixa de instâncias (spec 049): a entidade que tem o Resource `type` com o descritor `descId` em pool de
     * `count: C` (faixa adicional) tem C registros consecutivos em vez de um; neles o campo `field` vale o slot do
     * descritor + k (as matrizes de mundo das cópias), e os outros campos valem o mesmo em todos.
     */
    readonly range?: {
        readonly type: ResourceType;
        readonly descId: string;
        readonly field: string;
        /**
         * Outros campos que também andam um slot por instância: campo → descritor em pool (de `count: C`) do mesmo
         * Resource, com o slot dele + k (ex.: os atributos de cada instância). Sem o descritor no Resource, o campo
         * vale `RECORD_NONE` em todos os registros. Estes campos não entram em `fields`.
         */
        readonly extra?: Readonly<Record<string, string>>;
    };
}

/** Valor de um campo opcional de registro de entidade sem o Resource (`0xFFFFFFFF`). */
export const RECORD_NONE = NONE.value;

/**
 * Grupos de instâncias de um conjunto `entities` (spec 007): a C2 agrupa as entradas pela chave que o estágio dá (ex.:
 * geometria + pipeline) e mantém na GPU a lista de instâncias de cada grupo — um segmento contíguo de um pool com chave
 * `schema.name`, um `u32` por instância. O estágio desenha um grupo com uma chamada (`first`, `count`) e o shader acha a
 * entidade por `lista[instance_index]`. A composição muda só por eventos (inserção, remoção, envio de um Resource da
 * entidade); com a cena parada nada é percorrido.
 */
export interface EntityGroupsDeclaration {
    /** Schema da lista de instâncias (um único campo `u32`); o nome é a chave do pool lido pelo shader. */
    readonly schema: StructSchema;
    /** Chave do grupo da entrada. Reavaliada na inserção e quando um Resource da entidade é enviado. */
    readonly key: (entry: EntityEntry) => string;
    /** Valor por instância: o slot do registro do conjunto (`'record'`) ou o slot de pool do descritor nomeado. */
    readonly instance: 'record' | readonly [ResourceType, string];
    /**
     * Faixa de instâncias (spec 049): a entidade que tem o Resource `type` contribui com as C posições do descritor
     * `descId` dele (em pool, `count: C`) — o valor da posição k é o slot do registro (ou do descritor de `instance`) + k
     * — em vez de uma. Uma entidade com faixa tem grupo próprio (a chave do estágio a distingue).
     */
    readonly range?: readonly [ResourceType, string];
    /**
     * Campos que podem mudar a chave, por schema do pool (ex.: `{ Transform: ['scale'] }`): o envio de um pool listado
     * só reavalia as chaves quando um desses campos mudou. Pools fora do mapa reavaliam a cada envio.
     */
    readonly rekeyOn?: Readonly<Record<string, readonly string[]>>;
}

/** Grupo de instâncias resolvido: um desenho com `count` instâncias a partir de `first` na lista. */
export interface DrawGroup {
    /** Chave do grupo (a da declaração). */
    readonly key: string;
    /** Primeira posição do grupo na lista de instâncias (o `firstInstance` do desenho). */
    readonly first: number;
    /** Instâncias do grupo. */
    readonly count: number;
    /** Uma entrada do grupo (para os dados comuns a todas: geometria, pipeline). */
    readonly representative: EntityEntry;
}

/** Entidades que têm um Resource de cada tipo de `all`, mantidas pela C2 na inserção e na remoção. */
export interface EntitiesSlot<T extends readonly ResourceType[] = readonly ResourceType[]> {
    /** Tipo do slot. */
    readonly kind: 'entities';
    /** Classes de Resource que a entidade precisa ter (todas). */
    readonly all: T;
    /** Registro de GPU por entidade, mantido pela C2 (opcional). */
    readonly record?: EntityRecordDeclaration;
    /** Grupos de instâncias, mantidos pela C2 (opcional). */
    readonly groups?: EntityGroupsDeclaration;
    /**
     * Descritores cujo dado passa a ser da GPU para as entidades do conjunto. Em pool (spec 007): depois do primeiro
     * envio a CPU não os envia mais e mutação em `data` é ignorada com aviso — ex.: a física escreve a pose no
     * `Transform` dos corpos. Individual (spec 008): o conjunto é o escritor declarado de um dado `upload: 'never'`
     * (ex.: os vértices de uma geometria escrita por um kernel; `hasGpuWriter`).
     */
    readonly owns?: readonly (readonly [ResourceType, string])[];
}

/** Textura (e view) alocada pela C2 para o descritor `descId` do primeiro Resource com `schema`. */
export interface TextureSlot<O extends boolean = boolean> {
    /** Tipo do slot. */
    readonly kind: 'texture';
    /** Schema do Resource dono da textura. */
    readonly schema: Schema;
    /** Id do descritor de textura no Resource. */
    readonly descId: string;
    /** Opcional: o Flow fica pronto sem a textura (resolvida como `undefined`). */
    readonly optional: O;
    /** Filtro do Resource (padrão: o primeiro com o schema). */
    readonly select?: (resource: Resource) => boolean;
    /** O que o estágio faz com a textura (spec 043); sem isso, só lê. */
    readonly direction?: SlotDirection;
}

/** Textura de um Resource: `schema` + `descId` do descritor de textura. */
export interface TextureRef {
    /** Schema do Resource dono da textura. */
    readonly schema: Schema;
    /** Id do descritor de textura no Resource. */
    readonly descId: string;
    /** Filtro do Resource (padrão: o primeiro com o schema). */
    readonly select?: (resource: Resource) => boolean;
}

/**
 * Alvo de render: a cor no canvas do quadro, na textura de um Resource, ou nenhuma (`'none'`, passe só de
 * profundidade — ex.: sombra), com profundidade opcional de um Resource.
 */
export interface TargetSlot {
    /** Tipo do slot. */
    readonly kind: 'target';
    /** Cor: o canvas do quadro, nenhuma, ou a textura de um Resource. */
    readonly color: 'canvas' | 'none' | TextureRef;
    /** Profundidade: a textura de um Resource (opcional). */
    readonly depth?: TextureRef;
    /**
     * Cor multiamostrada (spec 008, MSAA): a textura de amostras de um Resource, opcional — quando o Resource a declara,
     * o passe desenha nela e resolve na `color`; sem ela, desenha direto na `color`.
     */
    readonly samples?: TextureRef;
    /**
     * Os `type` dos estágios que desenham no mesmo alvo antes deste (spec 043): o alvo é sempre escrita; quem desenha
     * por cima do que outro desenhou diz de quem vem depois.
     */
    readonly after?: readonly string[];
}

/**
 * O Resource de trabalho da instância do Flow (spec 039): o espaço de trabalho que não é de nenhuma entidade nem de um
 * Resource com um por cena (parâmetros por passo, pares, contadores, filas, a grade do domínio). A C2 chama `create`,
 * insere o Resource no World quando aloca o Flow e o remove quando o libera — um por instância. Sempre resolvido.
 */
export interface WorkSlot<R extends Resource = Resource> {
    /** Discriminante. */
    readonly kind: 'work';
    /** Fábrica do Resource de trabalho (chamada uma vez por instância do Flow). */
    readonly create: () => R;
    /** O que o estágio faz com o dado (spec 043); sem isso, só lê. */
    readonly direction?: SlotDirection;
}

/** Declaração de um slot (valor imutável criado por `slot.*`). */
export type SlotDeclaration =
    | PoolSlot
    | BodiesSlot
    | PoolsSlot
    | SingletonSlot
    | EntitiesSlot
    | TextureSlot
    | ChannelSlot
    | TargetSlot
    | WorkSlot;

/** Slots de um Flow, por nome. */
export type SlotMap = Readonly<Record<string, SlotDeclaration>>;

/** Pool resolvido. Visão viva: contagem, buffer e geração acompanham a C2. */
export interface BoundPool {
    /** Chave do pool. */
    readonly poolKey: string;
    /** Schema do elemento do pool. */
    readonly schema: Schema;
    /** Buffer atual do pool (storage, `array<T>` no shader). */
    readonly buffer: StorageBufferSpec;
    /** Slots ocupáveis (maior slot já usado + 1). */
    readonly count: number;
    /** Bytes por registro. */
    readonly stride: number;
    /** Registros que cabem no buffer atual (cresce por realocação). */
    readonly capacity: number;
    /** Incrementa a cada recriação do buffer. */
    readonly generation: number;
    /** Slots de posse da GPU (escritos por um estágio, não pela CPU). */
    readonly gpuOwned: number;
    /**
     * Bitset de slots ocupados na GPU (`array<u32>`, um bit por slot; spec 008) — o que um kernel que percorre
     * `[0, count)` testa para ignorar faixas liberadas (`pool_live`). Também como fornecedor `{ consumer: '<poolKey>.live' }`.
     */
    readonly live: StorageBufferSpec;
    /** Slot da entidade no pool (o primeiro da faixa), ou `undefined`. */
    slotOf(entityId: EntityId): number | undefined;
    /** Faixa da entidade no pool (`count` slots contíguos a partir de `first`, spec 008), ou `undefined`. */
    rangeOf(entityId: EntityId):
        | {
              /** Primeiro slot da faixa. */
              readonly first: number;
              /** Slots da faixa. */
              readonly count: number;
          }
        | undefined;
    /** O slot é de posse da GPU (escrito por um estágio, não pela CPU)? */
    ownedByGpu(slot: number): boolean;
    /** Entidade que ocupa o slot, ou `undefined`. */
    entityAt(slot: number): EntityId | undefined;
}

/**
 * Canal temporal (spec 037): o descritor `descId` com `history` do primeiro Resource com `schema`, ou o pool `poolKey`
 * (descritor em pool com `history`).
 */
export interface ChannelSlot<O extends boolean = boolean> {
    /** Tipo do slot. */
    readonly kind: 'channel';
    /** Schema do Resource dono do canal (canal de descritor individual). */
    readonly schema?: Schema;
    /** Id do descritor no Resource (canal de descritor individual). */
    readonly descId?: string;
    /** Chave do pool (canal de pool). */
    readonly poolKey?: string;
    /** Opcional: o Flow fica pronto sem o canal (resolvido como `undefined`). */
    readonly optional: O;
    /** Filtro do Resource (padrão: o primeiro com o schema). */
    readonly select?: (resource: Resource) => boolean;
    /** O que o estágio faz com o dado (spec 043); sem isso, só lê. */
    readonly direction?: SlotDirection;
}

/**
 * Canal temporal resolvido (visão viva: cabeça, quadros e carimbos acompanham a C2). O `dispatch` que grava a fatia
 * atual chama `written()`; os bindings do canal vêm do provedor `{ slot, lag }`, e alvos de render usam `view(0)`.
 */
export interface BoundChannel extends ChannelInfo {
    /**
     * A fatia atual é deste quadro (spec 043): o produtor a gravou neste quadro e não parou (`idle`). Lido no `dispatch`
     * de quem vem depois do produtor.
     */
    readonly fresh: boolean;
    /** O dispatch gravou a fatia atual: o anel gira no próximo quadro. */
    written(): void;
    /** A continuidade quebrou (motivo do produtor): nenhuma fatia anterior vale. */
    invalidate(): void;
}

/** Resource único resolvido e o que a C2 alocou para ele. */
export interface BoundSingleton<R extends Resource = Resource> {
    /** O Resource resolvido. */
    readonly resource: R;
    /** Buffer alocado para o descritor `descId` do recurso. */
    bufferOf(descId: string): AnyBufferSpec | undefined;
    /** View alocada para o descritor de textura `descId` do recurso. */
    textureViewOf(descId: string): TextureViewSpec | undefined;
    /** Sampler alocado para o descritor `descId` do recurso. */
    samplerOf(descId: string): SamplerSpec | undefined;
}

/** O Resource de trabalho do Flow resolvido (`slot.work`): o singleton dele e o stride das regiões. */
export interface BoundWork<R extends Resource = Resource> extends BoundSingleton<R> {
    /**
     * Distância em bytes entre as regiões do uniforme por região `descId` (o offset da região `i` é `i × stride`).
     * @throws Error se o descritor não tem `regions`.
     */
    regionStride(descId: string): number;
}

/** Entidade de um slot `entities`, com os Resources dos tipos pedidos. */
export interface EntityEntry {
    /** Id da entidade. */
    readonly entityId: EntityId;
    /** Todos os Resources da entidade. */
    readonly resources: readonly Resource[];
    /** O Resource da entidade que é instância de `type` (um dos tipos de `all`). */
    get<T extends Resource>(type: ResourceType<T>): T;
    /**
     * Slot do registro da entidade no pool do `record` do slot (o `firstInstance` do desenho), ou `undefined` sem
     * `record` ou quando algum campo não tem slot (ex.: descritor fora de pool).
     */
    readonly recordSlot: number | undefined;
    /** Registros da entidade no pool do `record` (1; C com a faixa de instâncias). */
    readonly recordCount: number;
}

/** Conjunto de entidades resolvido, em ordem de inserção. */
export interface BoundEntities {
    /** Entradas, em ordem de inserção. */
    readonly entries: readonly EntityEntry[];
    /** Entrada da entidade, ou `undefined`. */
    entry(entityId: EntityId): EntityEntry | undefined;
    /** Pool dos registros, quando o slot declara `record` (visão viva, como `slot.pool`). */
    readonly records: BoundPool | undefined;
    /** Grupos não vazios, em ordem de criação, quando o slot declara `groups`; senão vazio. */
    readonly groups: readonly DrawGroup[];
    /** Pool da lista de instâncias, quando o slot declara `groups` (visão viva). */
    readonly instances: BoundPool | undefined;
}

/** Textura resolvida. */
export interface BoundTexture {
    /** A textura. */
    readonly texture: TextureSpec;
    /** A view da textura. */
    readonly view: TextureViewSpec;
    /** Nenhum escritor dela parou neste quadro (spec 043: `idle`). */
    readonly fresh: boolean;
}

/** Alvo resolvido. `color: 'canvas'` → `frame.canvasView` no `dispatch`; `'none'` → sem anexo de cor. */
export interface BoundTarget {
    /** Cor: o canvas do quadro, nenhuma, ou a view da textura. */
    readonly color: 'canvas' | 'none' | TextureViewSpec;
    /** Formato de cor do alvo (o do canvas ou o da textura); ausente sem cor. */
    readonly format?: GPUTextureFormat;
    /** View de profundidade, quando o alvo tem. */
    readonly depth?: TextureViewSpec;
    /** Formato da profundidade, quando o alvo tem. */
    readonly depthFormat?: GPUTextureFormat;
    /** View da cor multiamostrada (MSAA), quando o alvo tem: o passe desenha nela e resolve em `color`. */
    readonly samples?: TextureViewSpec;
    /** Amostras por pixel do alvo (1 sem MSAA): o `multisample.count` dos pipelines que desenham nele. */
    readonly sampleCount: 1 | 4;
}

/** Tipo resolvido de cada declaração. */
export type BoundSlot<D extends SlotDeclaration> =
    D extends PoolSlot<infer O>
        ? O extends true
            ? BoundPool | undefined
            : BoundPool
        : D extends BodiesSlot
          ? BoundPool
          : D extends PoolsSlot
            ? ReadonlyMap<string, BoundPool | undefined>
            : D extends SingletonSlot<infer O>
              ? O extends true
                  ? BoundSingleton | undefined
                  : BoundSingleton
              : D extends EntitiesSlot
                ? BoundEntities
                : D extends TextureSlot<infer O>
                  ? O extends true
                      ? BoundTexture | undefined
                      : BoundTexture
                  : D extends ChannelSlot<infer O>
                    ? O extends true
                        ? BoundChannel | undefined
                        : BoundChannel
                    : D extends TargetSlot
                      ? BoundTarget
                      : D extends WorkSlot<infer R>
                        ? BoundWork<R>
                        : never;

/** Slots resolvidos de um Flow. */
export type BoundSlots<TSlots extends SlotMap> = {
    readonly [K in keyof TSlots]: BoundSlot<TSlots[K]>;
};

/**
 * A direção de um slot a partir das opções. Ausente sem `access`: vale então o que a ligação do shader indica. Com
 * `access: 'read'` explícito, o estágio afirma que só lê — é o que corrige um dado ligado como leitura e escrita.
 */
function directionOf(opts: SlotDirection | undefined): { readonly direction?: SlotDirection } {
    if (opts === undefined) return {};
    const after = opts.after ?? [];
    if (opts.access === undefined) {
        if (after.length > 0)
            throw new Error(
                "slot: 'after' sem direção — declare access 'read', 'write' ou 'readWrite'.",
            );
        return {};
    }
    // Na leitura, `after` nomeia os escritores cujo estado o estágio lê (antes de quem escreve por cima).
    if (opts.access === 'read') {
        return {
            direction: Object.freeze({
                access: 'read',
                ...(after.length > 0 ? { after: Object.freeze([...after]) } : {}),
            }),
        };
    }
    const access = opts.access;
    return {
        direction: Object.freeze({
            access,
            ...(after.length > 0 ? { after: Object.freeze([...after]) } : {}),
            ...(opts.descriptors !== undefined
                ? { descriptors: Object.freeze([...opts.descriptors]) }
                : {}),
        }),
    };
}

/** A direção de um slot de Resource (`singleton`, `work`): a escrita diz quais descritores. */
function resourceDirectionOf(
    kind: string,
    opts: SlotDirection | undefined,
): { readonly direction?: SlotDirection } {
    const out = directionOf(opts);
    if (
        out.direction !== undefined
        && out.direction.access !== 'read'
        && (out.direction.descriptors ?? []).length === 0
    )
        throw new Error(
            `slot.${kind}: escrita sem 'descriptors' — diga quais descritores do Resource.`,
        );
    return out;
}

/**
 * Construtores de slots. Um slot é a declaração tipada de um dado que o Flow consome; a Camada 2 o resolve, o mantém
 * atualizado e o entrega ao `dispatch` (`bound.slots`). Slots obrigatórios não resolvidos mantêm o Flow pendente.
 */
export const slot = {
    /** Pool da C2 pela chave. */
    pool<O extends boolean = false>(
        poolKey: string,
        opts?: { readonly optional?: O } & SlotDirection,
    ): PoolSlot<O> {
        return Object.freeze({
            kind: 'pool',
            poolKey,
            optional: (opts?.optional ?? false) as O,
            ...directionOf(opts),
        });
    },
    /** O pool de corpos do `bodyType` da instância. */
    bodies(opts?: SlotDirection): BodiesSlot {
        return Object.freeze({ kind: 'bodies', ...directionOf(opts) });
    },
    /** Conjunto de pools (ex.: colliders); pools ainda inexistentes resolvem como `undefined`. */
    pools(poolKeys: readonly string[], opts?: SlotDirection): PoolsSlot {
        return Object.freeze({
            kind: 'pools',
            poolKeys: Object.freeze([...poolKeys]),
            ...directionOf(opts),
        });
    },
    /** O primeiro Resource com `schema` na cena (ex.: câmera ativa, `Time`). */
    singleton<O extends boolean = false>(
        schema: Schema,
        opts?: {
            readonly optional?: O;
            readonly select?: (resource: Resource) => boolean;
        } & SlotDirection,
    ): SingletonSlot<O> {
        return Object.freeze({
            kind: 'singleton',
            schema,
            optional: (opts?.optional ?? false) as O,
            ...(opts?.select !== undefined ? { select: opts.select } : {}),
            ...resourceDirectionOf('singleton', opts),
        });
    },
    /**
     * Entidades com um Resource de cada tipo de `all` (ex.: geometria + material + transform); com `record`, a C2
     * mantém também um registro de GPU por entidade (ver `EntityRecordDeclaration`); com `groups`, os grupos de
     * instâncias (ver `EntityGroupsDeclaration`); com `owns`, a posse da GPU sobre descritores das entidades.
     */
    entities<T extends readonly ResourceType[]>(opts: {
        readonly all: T;
        readonly record?: EntityRecordDeclaration;
        readonly groups?: EntityGroupsDeclaration;
        readonly owns?: readonly (readonly [ResourceType, string])[];
    }): EntitiesSlot<T> {
        return Object.freeze({
            kind: 'entities',
            all: Object.freeze([...opts.all]) as unknown as T,
            ...(opts.record !== undefined ? { record: opts.record } : {}),
            ...(opts.groups !== undefined ? { groups: opts.groups } : {}),
            ...(opts.owns !== undefined ? { owns: Object.freeze([...opts.owns]) } : {}),
        });
    },
    /** Textura alocada para o descritor `descId` do primeiro Resource com `schema`. */
    texture<O extends boolean = false>(
        schema: Schema,
        descId: string,
        opts?: {
            readonly optional?: O;
            readonly select?: (resource: Resource) => boolean;
        } & SlotDirection,
    ): TextureSlot<O> {
        return Object.freeze({
            kind: 'texture',
            schema,
            descId,
            optional: (opts?.optional ?? false) as O,
            ...(opts?.select !== undefined ? { select: opts.select } : {}),
            ...directionOf(opts),
        });
    },
    /**
     * Canal temporal do descritor `descId` (com `history`) do primeiro Resource com `schema` (spec 037). Os bindings
     * das fatias declaram o provedor `{ slot: '<nome>', lag }`.
     */
    channel<O extends boolean = false>(
        schema: Schema,
        descId: string,
        opts?: {
            readonly optional?: O;
            readonly select?: (resource: Resource) => boolean;
        } & SlotDirection,
    ): ChannelSlot<O> {
        return Object.freeze({
            kind: 'channel',
            schema,
            descId,
            optional: (opts?.optional ?? false) as O,
            ...(opts?.select !== undefined ? { select: opts.select } : {}),
            ...directionOf(opts),
        });
    },
    /** Canal temporal do pool `poolKey` (descritor em pool com `history`; spec 037). */
    poolChannel<O extends boolean = false>(
        poolKey: string,
        opts?: { readonly optional?: O } & SlotDirection,
    ): ChannelSlot<O> {
        return Object.freeze({
            kind: 'channel',
            poolKey,
            optional: (opts?.optional ?? false) as O,
            ...directionOf(opts),
        });
    },
    /**
     * Alvo de render: a cor no canvas do quadro (`'canvas'`) ou na textura de um Resource, com profundidade opcional
     * de um Resource (ex.: `{ color: 'canvas', depth: { schema: FrameTargets.schema, descId: 'depth' } }`).
     */
    target(
        target:
            | 'canvas'
            | {
                  readonly color: 'canvas' | 'none' | TextureRef;
                  readonly depth?: TextureRef;
                  readonly samples?: TextureRef;
                  readonly after?: readonly string[];
              },
    ): TargetSlot {
        if (target === 'canvas') return Object.freeze({ kind: 'target', color: 'canvas' });
        return Object.freeze({
            kind: 'target',
            color: target.color,
            ...(target.depth !== undefined ? { depth: target.depth } : {}),
            ...(target.samples !== undefined ? { samples: target.samples } : {}),
            ...(target.after !== undefined && target.after.length > 0
                ? { after: Object.freeze([...target.after]) }
                : {}),
        });
    },
    /**
     * O Resource de trabalho da instância (spec 039): `create` é chamada uma vez quando a C2 aloca o Flow; o Resource
     * entra no World com o Flow e sai com ele. Os descritores dele (regiões, capacidades por `reserve`, contadores
     * lidos por `read`) são o espaço de trabalho; o shader os lê com o fornecedor `{ slot: nome, descriptor }`.
     */
    work<R extends Resource>(create: () => R, opts?: SlotDirection): WorkSlot<R> {
        return Object.freeze({ kind: 'work', create, ...resourceDirectionOf('work', opts) });
    },
} as const;
