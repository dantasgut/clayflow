import type { Schema } from '../descriptors/Schema';

/**
 * Um dado do quadro (spec 043): a unidade que a C2 aloca e que um estágio escreve e outro lê — um pool
 * (`pool:<chave>`), o descritor de um Resource (`desc:<schema>.<descritor>`) ou um descritor do trabalho de um Flow
 * lido por outro (`work:<type>.<descritor>`). A chave é o que o grafo do quadro compara.
 */
export type FrameDatum = string;

/** A direção de um acesso: só lê, só escreve, ou lê o que já estava e escreve por cima. */
export type FrameAccessMode = 'read' | 'write' | 'readWrite';

/**
 * O alcance de uma escrita: o dado inteiro (`all`), só as entidades do conjunto do estágio (`entities`) ou só os corpos
 * do `bodyType` dele (`bodies`). Escritores de alcances que não são `all` não se sobrepõem e não precisam declarar a
 * sequência entre si.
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
     * depois. Vazio quando é o único escritor, ou o primeiro.
     */
    readonly after: readonly string[];
    /** O alcance da escrita. */
    readonly scope: FrameAccessScope;
    /** De onde a declaração veio. */
    readonly source: FrameAccessSource;
}

/** Opções de direção de um slot ou de uma entrada de `uses`. */
export interface FrameAccessOptions {
    /** A direção (padrão: `read`). */
    readonly access?: FrameAccessMode;
    /** O atraso em quadros (padrão: 0). */
    readonly lag?: number;
    /** Os `type` dos estágios que escrevem o mesmo dado antes deste. Só com escrita. */
    readonly after?: readonly string[];
    /** O alcance da escrita (padrão: `all`). */
    readonly scope?: FrameAccessScope;
}

/** A chave do dado de um pool. */
export function poolDatum(poolKey: string): FrameDatum {
    return `pool:${poolKey}`;
}

/** A chave do dado do descritor `descId` de um Resource de `schemaName`. */
export function descriptorDatum(schemaName: string, descId: string): FrameDatum {
    return `desc:${schemaName}.${descId}`;
}

/** A chave do dado do descritor `descId` do trabalho do Flow `type`. */
export function workDatum(type: string, descId: string): FrameDatum {
    return `work:${type}.${descId}`;
}

/**
 * Monta um acesso com os padrões (lê, deste quadro, o dado inteiro).
 * @throws Error se `after` vem sem escrita, ou se o atraso não é um inteiro ≥ 0.
 */
export function frameAccess(
    datum: FrameDatum,
    options: FrameAccessOptions,
    source: FrameAccessSource,
): FrameAccess {
    const access = options.access ?? 'read';
    const lag = options.lag ?? 0;
    const after = options.after ?? [];
    if (after.length > 0 && access === 'read') {
        throw new Error(`frameAccess: '${datum}' declara 'after' sem escrever (access: 'read').`);
    }
    if (!Number.isInteger(lag) || lag < 0) {
        throw new Error(`frameAccess: '${datum}' com atraso inválido (${lag}).`);
    }
    return { datum, access, lag, after, scope: options.scope ?? 'all', source };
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
    /** O descritor `descId` do trabalho do Flow `type`. */
    work(type: string, descId: string, options: FrameAccessOptions = {}): FrameAccess {
        return frameAccess(workDatum(type, descId), options, 'uses');
    },
});
