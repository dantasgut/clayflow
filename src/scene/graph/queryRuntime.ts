import type { Resource } from '../contracts/Resource';
import type { ResourceDirectory } from '../contracts/ResourceDirectory';
import type { NodeGraph } from './NodeGraph';
import type { World } from '../world/World';
import type { EntityId } from '../world/EntityId';
import type { ResourceType } from '../flows/slots';

// Os parâmetros de execução dos nós de regra que consultam outra geometria (spec 049, US6): onde está a geometria
// consultada (a faixa de registros `Renderable` das instâncias dela) e qual é a matriz de mundo do dono do grafo. O autor
// não os conhece; o `GraphFlow` os resolve ao escrever os parâmetros do grafo de ponto.

/** O que o `GraphFlow` sabe da cena para resolver os parâmetros (dado pelo registro do estágio). */
export interface QueryEnvironment {
    readonly world: World;
    readonly resources: ResourceDirectory;
    /** O Resource do dono do grafo que dá a matriz de mundo, e o descritor dela. */
    readonly owner: { readonly type: ResourceType; readonly descId: string } | undefined;
    /** A chave do pool dos registros de desenho (`Renderable`). */
    readonly records: string | undefined;
    /** Os Resources de faixa de instâncias (uma entidade com cópias ocupa uma faixa de registros). */
    readonly ranges: readonly { readonly type: ResourceType; readonly descId: string }[];
}

/** Os objetos da cena que os nós de ponto do grafo consultam (os `subject` dos nós), cada um uma vez. */
export function subjectsOf(graphs: readonly NodeGraph[]): Resource[] {
    const out = new Set<Resource>();
    for (const graph of graphs)
        for (const id of graph.order()) {
            const subject = graph.node(id).definition?.subject;
            if (subject !== undefined) out.add(subject);
        }
    return [...out];
}

/** A faixa de registros de desenho da entidade do `subject`: o primeiro e quantos; `undefined` se ainda não existe. */
export function subjectRecords(
    subject: Resource,
    env: QueryEnvironment,
): { readonly first: number; readonly count: number } | undefined {
    const id = env.world.entityIdOfResource(subject);
    if (id === undefined || env.records === undefined) return undefined;
    const first = env.resources.poolSlotOf(env.records, id);
    if (first === undefined) return undefined;
    for (const resource of env.world.resourcesOf(id))
        for (const range of env.ranges)
            if (resource instanceof range.type) {
                const span = env.resources.poolRangeOfResource(resource, range.descId);
                if (span !== undefined) return { first, count: span.count };
            }
    return { first, count: 1 };
}

/**
 * O valor de um parâmetro de execução de um nó de ponto do grafo da entidade `entity`, ou `undefined` enquanto o que
 * ele pede não existe (a geometria consultada ainda não tem registro, o dono ainda não tem matriz de mundo). Uma
 * geometria que não existe vale a faixa vazia dos registros (nenhum acerto), nunca "todas".
 */
export function runtimeValue(
    kind: string,
    subject: Resource | undefined,
    entity: EntityId,
    env: QueryEnvironment,
): number | undefined {
    if (kind === 'owner') {
        if (env.owner === undefined) return undefined;
        const resource = env.world.resourcesOf(entity).find((r) => r instanceof env.owner!.type);
        return resource === undefined
            ? undefined
            : env.resources.poolRangeOfResource(resource, env.owner.descId)?.first;
    }
    if (subject === undefined) return undefined;
    // O primeiro slot dos atributos por vértice da geometria consultada; sem eles, `NONE` (nenhum atributo).
    if (kind === 'attributes')
        return env.resources.poolRangeOfResource(subject, 'attributes')?.first ?? 0xffffffff;
    const records = subjectRecords(subject, env);
    if (kind === 'first') return records?.first ?? 0xffffffff;
    if (kind === 'count') return records?.count ?? 1;
    return undefined;
}

/** As entidades dos objetos consultados (as que já estão na cena). */
export function queriedEntities(subjects: readonly Resource[], world: World): EntityId[] {
    const out: EntityId[] = [];
    for (const subject of subjects) {
        const id = world.entityIdOfResource(subject);
        if (id !== undefined) out.push(id);
    }
    return out;
}
