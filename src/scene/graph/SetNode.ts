import type { ResolvedSource } from '../consumers/ResolvedSource';
import type {
    AnyBufferSpec,
    EngineCore,
    Frame,
    IndirectBufferSpec,
    StorageBufferSpec,
} from '../contracts/gpu';
import type { WorkContext } from '../flows/FlowWork';
import type { ExtensionParamValue } from '../contracts/ExtensionParams';
import type { Resource } from '../contracts/Resource';
import type { StructSchema } from '../descriptors/StructSchema';
import type { BindingSource } from '../flows/FlowBinding';
import type { BindablePoint } from '../shaders/bindPoints';
import type { WgslModule } from '../shaders/WgslModule';
import type { WgslPoint } from '../shaders/WgslPoint';
import type { WgslResource } from '../shaders/WgslResource';
import type {
    AttributeDomain,
    AttributeLayout,
    AttributeRead,
    AttributeSpec,
} from './AttributeLayout';
import type { NodeParam } from './NodeDefinition';
import { NodeGraphError } from './NodeGraphError';

/**
 * Tipo de uma porta de conjunto (spec 031, R10): um nome (a identidade nas ligações — `mesh` só liga em `mesh`) e os
 * conjuntos que a porta carrega, cada um com o schema do elemento (ex.: malha = vértices `MeshVertex` + triângulos).
 */
export interface SetType {
    readonly name: string;
    readonly sets: Readonly<Record<string, StructSchema>>;
    /**
     * Os domínios de atributo da geometria deste tipo (spec 049): o conjunto cujos elementos são os do domínio (na
     * malha, `point` → os vértices e `face` → os triângulos). Cada domínio com atributos no grafo leva um buffer a mais
     * na porta, com um registro por elemento desse conjunto.
     */
    readonly domains: Readonly<Partial<Record<AttributeDomain, string>>>;
}

/** Tipo de porta de conjunto `name` com os conjuntos `sets` e os domínios de atributo `domains`. */
export function setType(
    name: string,
    sets: Readonly<Record<string, StructSchema>>,
    domains: Readonly<Partial<Record<AttributeDomain, string>>> = {},
): SetType {
    for (const [domain, set] of Object.entries(domains))
        if (!(set in sets))
            throw new NodeGraphError(
                'node-signature',
                `setType('${name}'): o domínio '${domain}' nomeia '${set}', que não é conjunto do tipo`,
                [name],
            );
    return Object.freeze({
        name,
        sets: Object.freeze({ ...sets }),
        domains: Object.freeze({ ...domains }),
    });
}

/** O que a compilação de um grafo de ponto usa do ponto alvo: a assinatura, o alias dos parâmetros e o estágio. */
export type PointTarget = Pick<WgslPoint, 'name' | 'required' | 'context' | 'paramsAlias'>;

/**
 * Entrada de ponto de um nó de conjunto (spec 031, FR-018): o grafo de ponto ligado a ela é compilado contra `target`
 * (assinatura com os argumentos por elemento e os parâmetros) e fundido no kernel do nó, que chama a função `at` —
 * a mesma assinatura sem os parâmetros. Sem ligação, o kernel usa o pronto de `at` (o valor padrão da entrada).
 */
export interface SetPointInput {
    readonly kind: 'point';
    readonly target: PointTarget;
    /** Ponto vinculável que o kernel chama (o pronto devolve o padrão); trocado pelo grafo compilado. */
    readonly at: BindablePoint;
    /** Nome da função de `at`. */
    readonly fn: string;
}

/** Entrada de ponto: o grafo ligado é compilado contra `target` e chamado pelo kernel por `fn` (ponto `at`). */
export function setPointInput(target: PointTarget, at: BindablePoint, fn: string): SetPointInput {
    return Object.freeze({ kind: 'point' as const, target, at, fn });
}

/** Um conjunto alocado: o buffer, a capacidade (elementos) e o índice do registro `SetCount` com a contagem. */
export interface SetBuffer {
    readonly buffer: StorageBufferSpec;
    readonly capacity: number;
    readonly slot: number;
}

/** Grafo de ponto fundido numa entrada: o módulo que implementa `at` e a fonte do uniform dos parâmetros. */
export interface FusedPoint {
    readonly module: WgslModule;
    readonly params: BindingSource;
    /** O recurso declarado do uniform dos parâmetros (ligar com `params`). */
    readonly resource: WgslResource;
}

/** O que a instância de um nó de conjunto recebe do `GraphFlow`. */
export interface SetNodeContext {
    readonly core: EngineCore;
    /**
     * O espaço de trabalho do nó (spec 039): o Resource de trabalho do `GraphFlow` dono, o diretório da C2 e o core.
     * Parâmetros, buffers próprios e os primitivos (`PrefixSum`, `Compaction`…) declaram neles os seus descritores.
     */
    readonly work: WorkContext;
    /** Prefixo único dos recursos desta instância. */
    readonly id: string;
    /** Os registros `SetCount` do grafo (descritor `indirect`, lido como `array<SetCount>`). */
    readonly counts: IndirectBufferSpec;
    /** Conjunto ligado à entrada `port`. */
    input(port: string, set: string): SetBuffer;
    /** Conjunto alocado para a saída `port`. */
    output(port: string, set: string): SetBuffer;
    /** Grafo de ponto fundido na entrada `port`, ou `undefined` (o kernel usa o pronto). */
    point(port: string): FusedPoint | undefined;
    /** Os atributos do grafo, por domínio (spec 049). */
    readonly layout: AttributeLayout;
    /**
     * Registra quem compila em segundo plano nesta instância (spec 049): o grafo só grava depois que todos estão
     * prontos, e até lá o resultado anterior segue valendo.
     */
    track(part: { ready(): boolean }): void;
    /**
     * O buffer de atributos do domínio `domain` da geometria na porta `port` (de entrada ou de saída), ou `undefined`
     * sem atributos nesse domínio no grafo (ou sem o domínio no tipo da porta). Um registro por elemento, com a
     * contagem do conjunto do domínio.
     */
    attributes(
        side: 'input' | 'output',
        port: string,
        domain: AttributeDomain,
    ): SetBuffer | undefined;
    /** Valores atuais dos parâmetros do nó (pelo nome do parâmetro). */
    values(): Readonly<Record<string, ExtensionParamValue>>;
    /** Buffer `descId` do Resource alvo do grafo (a geometria de saída), ou `undefined`. */
    target(descId: string): Exclude<AnyBufferSpec, { subkind: 'staging' }> | undefined;
    /**
     * O descritor `descId` do alvo como fonte de ligação (spec 043): a fatia atual da série, que o bind group acompanha
     * (os vértices escritos pela GPU giram quando o grafo anuncia a gravação). Sem série, o buffer.
     */
    targetSource(descId: string): ResolvedSource | undefined;
    /**
     * O descritor `descId` do alvo que vive num pool (spec 049: os atributos por vértice da `GraphGeometry`): o buffer
     * do pool e o primeiro slot da entidade nele. `undefined` se o alvo não tem o descritor ou o pool ainda não existe
     * (o grafo é refeito quando ele aparece ou é recriado).
     */
    targetPool(
        descId: string,
    ): { readonly buffer: StorageBufferSpec; readonly first: number } | undefined;
    /** Os Resources da entidade dona do grafo (ex.: as peças das cópias, spec 049). */
    readonly resources: readonly Resource[];
    /**
     * A faixa que o descritor `descId` do `resource` (de outra entidade: a peça das cópias, spec 049) ocupa no pool dele:
     * o buffer do pool, o primeiro slot e quantos. `undefined` se o pool ou a faixa ainda não existem (o grafo é refeito
     * quando eles aparecem ou o pool é recriado).
     */
    poolRange(
        resource: Resource,
        descId: string,
    ):
        | { readonly buffer: StorageBufferSpec; readonly first: number; readonly count: number }
        | undefined;
}

/** Instância de um nó de conjunto num grafo: grava os passes; reage a valores novos. */
export interface SetNodeInstance {
    /** Valores dos parâmetros mudaram (escrever uniforms). */
    update(): void;
    /** Grava os passes do nó (o grafo está desatualizado). */
    record(frame: Frame): void;
    /** Libera kernels e buffers próprios. */
    dispose(): void;
    /**
     * Os tetos que o nó impõe a conjuntos de entrada (spec 049, FR-028: a saída grava no alvo só até a capacidade
     * dele): por conjunto, o registro de contagem, a capacidade e um nome. O `GraphFlow` avisa quando a contagem lida
     * passa do teto.
     */
    limits?(): readonly {
        readonly name: string;
        readonly slot: number;
        readonly capacity: number;
    }[];
    /**
     * Do nó que fecha uma repetição (spec 050): quantas vezes o trecho roda (`times` ≥ 1) e quantas no máximo por
     * quadro (`perFrame`; 0 = todas no mesmo quadro). Com o teto por quadro, o grafo segue pelos quadros seguintes de
     * onde parou e só então grava o que vem depois da repetição.
     */
    repeats?(): { readonly times: number; readonly perFrame: number };
    /**
     * Do nó de saída que grava num Resource que não é o alvo do grafo (spec 050: a rede de água): o Resource e o
     * descritor. O `GraphFlow` anuncia a produção dele no quadro em que a gravação do grafo termina — o grafo que o
     * consulta roda de novo nesse quadro, depois.
     */
    produces?(): readonly { readonly resource: Resource; readonly descId: string }[];
    /** Do nó que fecha uma repetição: leva o resultado do trecho de volta à entrada dele, para a volta seguinte. */
    feedback?(frame: Frame): void;
}

/** O que a regra de capacidade de um nó lê: valores dos parâmetros e capacidades das entradas. */
export interface CapacityContext {
    readonly values: Readonly<Record<string, ExtensionParamValue>>;
    /** Capacidade do conjunto `set` ligado à entrada `port`. */
    input(port: string, set: string): number;
}

/** Contagem de um conjunto de saída: da CPU (= a capacidade), da GPU (escrita por um kernel), ou a de uma entrada. */
export type SetCountRule = 'cpu' | 'gpu' | { readonly same: string };

/** Opções de `defineSetNode`. */
export interface SetNodeDefinitionOptions {
    readonly name: string;
    readonly inputs?: Readonly<Record<string, SetType | SetPointInput>>;
    readonly outputs?: Readonly<Record<string, SetType>>;
    readonly params?: Readonly<Record<string, NodeParam>>;
    /**
     * Capacidade de cada conjunto de saída (`'porta.conjunto'` → elementos), pelos valores e pelas entradas. Mudou com
     * um valor novo: o `GraphFlow` realoca e recria a instância.
     */
    readonly capacity?: (c: CapacityContext) => Readonly<Record<string, number>>;
    /** Contagem de cada conjunto de saída (`'porta.conjunto'`); padrão `cpu`. */
    readonly counts?: Readonly<Record<string, SetCountRule>>;
    /** O nó depende do tempo: o grafo é refeito a cada quadro. */
    readonly animated?: boolean;
    /**
     * Portas de saída que são a própria geometria de uma entrada (`saída → entrada`, do mesmo tipo; spec 049): os
     * conjuntos da saída são os da entrada, sem cópia nem buffer novo — o nó que só guarda um atributo, ou só lê.
     */
    readonly through?: Readonly<Record<string, string>>;
    /**
     * Conjuntos de saída que são o próprio conjunto de uma entrada (`'saída.conjunto' → 'entrada.conjunto'`, do mesmo
     * schema; spec 049): o nó que muda as posições e mantém os triângulos não os copia.
     */
    readonly shares?: Readonly<Record<string, string>>;
    /** Os atributos que o nó guarda e lê na geometria que passa por ele (spec 049). */
    readonly attributes?: SetNodeAttributes;
    /**
     * O nó fecha uma repetição (spec 050): `begin` é a porta de entrada ligada ao nó que a abre. Os nós entre os dois
     * (os que dependem do que abre e de que o que fecha depende) rodam `repeats().times` vezes; a cada volta o que fecha
     * leva o resultado à entrada do trecho (`feedback`).
     */
    readonly repeat?: { readonly begin: string };
    /** Cria a instância (kernels ligados aos conjuntos). */
    readonly create: (c: SetNodeContext) => SetNodeInstance;
}

/**
 * O que um nó de conjunto faz com os atributos da geometria (spec 049, D2 e D3): os que guarda (`stores`: entram no
 * layout do grafo e passam a existir nas saídas dele), os que lê (`reads`: conferidos na montagem — têm de ter sido
 * guardados antes, no fio que chega ao nó) e as saídas cuja quantidade de elementos não é a de uma entrada (`remaps`:
 * o nó escreve o mapa de origem delas, e o compilador leva os atributos por ele).
 */
export interface SetNodeAttributes {
    readonly stores?: readonly AttributeSpec[];
    readonly reads?: readonly AttributeRead[];
    /** Portas de saída com mapa de origem. */
    readonly remaps?: readonly string[];
    /**
     * Domínios em que o nó tem buffer de atributos próprio mesmo sem guardar um atributo novo (spec 050: o nó que abre
     * uma repetição copia os atributos para o buffer em que o trecho recebe, a cada volta, o resultado da anterior).
     */
    readonly owns?: readonly AttributeDomain[];
}

/** Definição de um nó de conjunto (imutável). */
export interface SetNodeDefinition {
    readonly level: 'set';
    readonly name: string;
    readonly inputs: Readonly<Record<string, SetType | SetPointInput>>;
    readonly outputs: Readonly<Record<string, SetType>>;
    readonly params: Readonly<Record<string, NodeParam>>;
    readonly capacity: (c: CapacityContext) => Readonly<Record<string, number>>;
    readonly counts: Readonly<Record<string, SetCountRule>>;
    readonly animated: boolean;
    readonly through: Readonly<Record<string, string>>;
    readonly shares: Readonly<Record<string, string>>;
    readonly attributes: Required<SetNodeAttributes>;
    readonly repeat: { readonly begin: string } | undefined;
    readonly create: (c: SetNodeContext) => SetNodeInstance;
    /** Uso do nó com valores próprios. */
    with(values: Readonly<Record<string, ExtensionParamValue>>): SetNodeUse;
}

/** Um nó de conjunto no grafo: a definição e os valores deste uso. */
export interface SetNodeUse {
    readonly definition: SetNodeDefinition;
    readonly values: Readonly<Record<string, ExtensionParamValue>>;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Define um nó de conjunto (spec 031, R10): portas de conjunto e de ponto, parâmetros, a regra de capacidade e de
 * contagem de cada conjunto de saída e a fábrica da instância. Confere na criação os nomes e que toda regra nomeia um
 * conjunto de saída (`same`: um conjunto de entrada; o registro pode ser outro).
 *
 * @throws NodeGraphError (`node-signature`) nomeando o nó e o problema.
 */
export function defineSetNode(options: SetNodeDefinitionOptions): SetNodeDefinition {
    const inputs = Object.freeze({ ...(options.inputs ?? {}) });
    const outputs = Object.freeze({ ...(options.outputs ?? {}) });
    const params = Object.freeze({ ...(options.params ?? {}) });
    const counts = Object.freeze({ ...(options.counts ?? {}) });
    const fail = (message: string): never => {
        throw new NodeGraphError('node-signature', `defineSetNode('${options.name}'): ${message}`, [
            options.name,
        ]);
    };
    for (const n of [...Object.keys(inputs), ...Object.keys(outputs), ...Object.keys(params)])
        if (!IDENT.test(n)) fail(`'${n}' não é identificador WGSL`);
    const outSets = new Map<string, StructSchema>();
    for (const [port, type] of Object.entries(outputs))
        for (const [set, schema] of Object.entries(type.sets))
            outSets.set(`${port}.${set}`, schema);
    const inSets = new Map<string, StructSchema>();
    for (const [port, type] of Object.entries(inputs)) {
        if ('kind' in type) continue;
        for (const [set, schema] of Object.entries(type.sets)) inSets.set(`${port}.${set}`, schema);
    }
    for (const [key, rule] of Object.entries(counts)) {
        const schema = outSets.get(key);
        if (schema === undefined) fail(`contagem para '${key}', que não é conjunto de saída`);
        // A contagem pode seguir um conjunto de outro registro (um ponto por vértice, ou por triângulo, de uma malha).
        if (typeof rule === 'object' && !inSets.has(rule.same))
            fail(`a contagem de '${key}' segue '${rule.same}', que não é conjunto de entrada`);
    }
    const attributes: Required<SetNodeAttributes> = Object.freeze({
        stores: Object.freeze([...(options.attributes?.stores ?? [])]),
        reads: Object.freeze([...(options.attributes?.reads ?? [])]),
        remaps: Object.freeze([...(options.attributes?.remaps ?? [])]),
        owns: Object.freeze([...(options.attributes?.owns ?? [])]),
    });
    for (const port of attributes.remaps)
        if (!(port in outputs)) fail(`mapa de origem para '${port}', que não é porta de saída`);
    const through = Object.freeze({ ...(options.through ?? {}) });
    for (const [out, from] of Object.entries(through)) {
        const source = inputs[from];
        if (!(out in outputs)) fail(`'${out}' passa adiante, mas não é porta de saída`);
        if (source === undefined || 'kind' in source || source !== outputs[out])
            fail(`'${out}' passa adiante '${from}', que não é entrada do mesmo tipo`);
        if (attributes.remaps.includes(out))
            fail(`'${out}' passa adiante e tem mapa de origem ao mesmo tempo`);
    }
    const shares = Object.freeze({ ...(options.shares ?? {}) });
    for (const [out, from] of Object.entries(shares)) {
        const schema = outSets.get(out);
        if (schema === undefined) fail(`'${out}' é partilhado, mas não é conjunto de saída`);
        if (inSets.get(from) !== schema)
            fail(`'${out}' partilha '${from}', que não é conjunto de entrada do mesmo schema`);
    }
    const repeat = options.repeat === undefined ? undefined : Object.freeze({ ...options.repeat });
    if (repeat !== undefined) {
        const begin = inputs[repeat.begin];
        if (begin === undefined || 'kind' in begin)
            fail(`a repetição abre em '${repeat.begin}', que não é porta de conjunto de entrada`);
    }
    const definition: SetNodeDefinition = Object.freeze({
        level: 'set' as const,
        name: options.name,
        inputs,
        outputs,
        params,
        capacity: options.capacity ?? (() => ({})),
        counts,
        animated: options.animated === true,
        through,
        shares,
        attributes,
        repeat,
        create: options.create,
        with(values: Readonly<Record<string, ExtensionParamValue>>): SetNodeUse {
            for (const k of Object.keys(values))
                if (!(k in params)) fail(`valor para parâmetro desconhecido '${k}'`);
            return Object.freeze({ definition, values: Object.freeze({ ...values }) });
        },
    });
    return definition;
}
