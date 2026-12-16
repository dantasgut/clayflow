import { Entity } from '../contracts/Entity';
import type { Schema } from '../descriptors/Schema';

/**
 * Um dado do quadro (spec 043): a unidade que a C2 aloca e que um estágio escreve e outro lê — um pool
 * (`pool:<chave>`), o descritor de um Resource (`desc:<schema>.<descritor>`) ou um descritor do trabalho de um Flow
 * lido por outro (`work:<type>.<descritor>`). A chave é o que o grafo do quadro compara.
 */
export type FrameDatum = string;

/**
 * A direção de um acesso: só lê, só escreve, lê o que já estava e escreve por cima, ou soma ao que está (`accumulate`:
 * somas atômicas que comutam — a reação dos solvers nos corpos rígidos, C6). Quem soma não depende da ordem dos outros
 * que somam o mesmo dado; vem antes de quem o lê e precisa de sequência com quem o escreve de outro jeito.
 */
export type FrameAccessMode = 'read' | 'write' | 'readWrite' | 'accumulate';

/**
 * O alcance de um acesso: o dado inteiro (`all`), só as entidades do conjunto do estágio (`entities`) ou só os corpos
 * do `bodyType` dele (`bodies`). Escritores de alcances que não são `all` não se sobrepõem e não precisam declarar a
 * sequência entre si; e quem lê só as suas entidades não depende de quem escreve só as dele.
 */
export type FrameAccessScope = 'all' | 'entities' | 'bodies';

/** De onde a declaração veio (aparece nas mensagens de erro). */
export type FrameAccessSource = 'shader' | 'slot' | 'uses';

/** O que um estágio faz com um dado do quadro. */
export interface FrameAccess {
    /** O dado. */
    readonly datum: FrameDatum;
    /** A direção. */
    readonly access: FrameAccessMode;
    /** 0: o dado deste quadro; ≥ 1: o de um quadro anterior (não cria dependência de ordem dentro do quadro). */
    readonly lag: number;
    /**
     * Para quem escreve um dado que outro estágio também escreve no quadro: os `type` dos estágios de que este vem
     * depois. Vazio quando é o único escritor, ou o primeiro. Para quem só lê: os escritores cujo estado ele lê — vem
     * depois deles e antes de quem escreve por cima; vazio, lê o dado pronto, depois de todos os escritores.
     */
    readonly after: readonly string[];
    /** O alcance da escrita. */
    readonly scope: FrameAccessScope;
    /**
     * A leitura é do valor que o quadro anterior deixou num dado que não é série: o estágio vem antes de quem o
     * escreve no quadro. É estado entre quadros fora do canal temporal (Princípio VII) — cada uso é uma dívida a
     * levar para o canal, e fica dito aqui em vez de escondido na ordem.
     */
    readonly previous: boolean;
    /** De onde a declaração veio. */
    readonly source: FrameAccessSource;
}

/** Opções de direção de um slot ou de uma entrada de `uses`. */
export interface FrameAccessOptions {
    /** A direção (padrão: `read`). */
    readonly access?: FrameAccessMode;
    /** O atraso em quadros (padrão: 0). */
    readonly lag?: number;
    /** Os `type` dos estágios que escrevem o mesmo dado antes deste (na leitura: os escritores cujo estado ele lê). */
    readonly after?: readonly string[];
    /** O alcance da escrita (padrão: `all`). */
    readonly scope?: FrameAccessScope;
    /** Lê o valor do quadro anterior de um dado sem série: vem antes de quem o escreve. Só na leitura, sem atraso. */
    readonly previous?: boolean;
}

/** A chave do dado de um pool. */
export function poolDatum(poolKey: string): FrameDatum {
    return `pool:${poolKey}`;
}

/** Os schemas cujos descritores individuais são todos de cada vista, e os dados de cada vista dos demais. */
const VIEW_SCHEMAS = new Set<string>();
const VIEW_DATA = new Set<FrameDatum>();

/**
 * Declara, uma vez por classe de Resource (spec 044, US6), o que dela é de cada vista do quadro: sem `descIds`, todos
 * os descritores individuais; com eles, só esses. É o que dá nome por vista ao dado no grafo do quadro (`dado@vista`)
 * também quando o Resource ainda não está na cena e um estágio já declara que o escreve. A alocação segue a marca do
 * descritor (`scope: 'view'`).
 */
export function declareViewScope(schemaName: string, descIds?: readonly string[]): void {
    if (descIds === undefined) VIEW_SCHEMAS.add(schemaName);
    else for (const id of descIds) VIEW_DATA.add(descriptorDatum(schemaName, id));
}

/** O dado foi declarado como de cada vista (`declareViewScope`)? */
export function declaredViewScope(datum: FrameDatum): boolean {
    if (VIEW_DATA.has(datum)) return true;
    const dot = datum.indexOf('.');
    return dot > 0 && datum.startsWith('desc:') && VIEW_SCHEMAS.has(datum.slice(5, dot));
}

/** A chave do dado do descritor `descId` de um Resource de `schemaName`. */
export function descriptorDatum(schemaName: string, descId: string): FrameDatum {
    return `desc:${schemaName}.${descId}`;
}

/** Uma classe de Resource, concreta ou a base de uma família (`Geometry`, `Material`). */
// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type -- classes abstratas não têm assinatura de construção
export type ResourceClass = Function & {
    /** O schema da classe, quando ela o declara. */
    readonly schema?: Schema;
};

/**
 * A chave do dado do descritor `descId` de um Resource da classe `type`, fora de pool. Vale a família: a classe logo
 * abaixo de `Entity` na herança. Os vértices de uma caixa e os de uma superfície paramétrica são o mesmo dado
 * (`desc:Geometry.vertices`), porque quem os lê pede "a geometria da entidade", não uma forma. A família dá o nome
 * pelo schema dela, ou pelo nome da classe quando não tem schema.
 */
export function resourceDatum(type: ResourceClass, descId: string): FrameDatum {
    let family = type;
    for (;;) {
        const parent = Object.getPrototypeOf(family) as ResourceClass | null;
        if (parent === null || parent === Entity || typeof parent !== 'function') break;
        if (parent === Function.prototype) break;
        family = parent;
    }
    // As vistas de uma geometria (`view:<chave>:<parte>`, uma por câmera ou luz) são um dado por parte: a chave muda
    // com a cena, o papel não.
    const view = /^view:.*:([^:]+)$/.exec(descId);
    return descriptorDatum(
        family.schema?.name ?? family.name,
        view === null ? descId : `view:${view[1]}`,
    );
}

/** A chave do dado do descritor `descId` do trabalho do Flow `type`. */
export function workDatum(type: string, descId: string): FrameDatum {
    return `work:${type}.${descId}`;
}

/**
 * Monta um acesso com os padrões (lê, deste quadro, o dado inteiro).
 * @throws Error se o atraso não é um inteiro ≥ 0, se `after` vem com atraso (o quadro anterior não tem sequência), ou
 *   se `previous` vem com escrita, atraso ou `after`.
 */
export function frameAccess(
    datum: FrameDatum,
    options: FrameAccessOptions,
    source: FrameAccessSource,
): FrameAccess {
    const access = options.access ?? 'read';
    const lag = options.lag ?? 0;
    const after = options.after ?? [];
    if (!Number.isInteger(lag) || lag < 0) {
        throw new Error(`frameAccess: '${datum}' com atraso inválido (${lag}).`);
    }
    if (after.length > 0 && lag > 0) {
        throw new Error(
            `frameAccess: '${datum}' declara 'after' na leitura de um quadro anterior.`,
        );
    }
    const previous = options.previous ?? false;
    if (previous && (access !== 'read' || lag > 0 || after.length > 0)) {
        throw new Error(
            `frameAccess: '${datum}' com 'previous' só vale numa leitura sem atraso nem 'after'.`,
        );
    }
    return { datum, access, lag, after, scope: options.scope ?? 'all', previous, source };
}

/**
 * Os acessos que um estágio declara em `Flow.uses`: o que ele alcança sem slot nem recurso de shader (os pedidos
 * diretos ao diretório de recursos). O que os shaders dos pipelines ligam é derivado pela C2 e não se declara aqui.
 */
export const use = Object.freeze({
    /** Um pool pela chave (o nome do schema, ou `schema:algoritmo`). */
    pool(poolKey: string, options: FrameAccessOptions = {}): FrameAccess {
        return frameAccess(poolDatum(poolKey), options, 'uses');
    },
    /** O descritor `descId` de um Resource de `schema`. */
    descriptor(schema: Schema, descId: string, options: FrameAccessOptions = {}): FrameAccess {
        return frameAccess(descriptorDatum(schema.name, descId), options, 'uses');
    },
    /** O descritor `descId` dos Resources da família de `type` nas entidades (os vértices das geometrias). */
    resource(type: ResourceClass, descId: string, options: FrameAccessOptions = {}): FrameAccess {
        return frameAccess(resourceDatum(type, descId), options, 'uses');
    },
    /** O descritor `descId` do trabalho do Flow `type`. */
    work(type: string, descId: string, options: FrameAccessOptions = {}): FrameAccess {
        return frameAccess(workDatum(type, descId), options, 'uses');
    },
});
