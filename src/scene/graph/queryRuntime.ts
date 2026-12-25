import type { Resource } from '../contracts/Resource';
import type { ResourceDirectory } from '../contracts/ResourceDirectory';
import type { NodeGraph } from './NodeGraph';
import type { World } from '../world/World';
import type { EntityId } from '../world/EntityId';
import type { ResourceType } from '../flows/slots';
import type { Schema } from '../descriptors/Schema';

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
    /**
     * O que diz que a cena consultada mudou neste quadro (as marcas de produção, spec 031 R5): o descritor da geometria
     * consultada que o produtor dela anuncia, e o schema e o descritor da estrutura que a consulta lê.
     */
    readonly changes:
        | {
              readonly subject: string;
              readonly scene: { readonly schema: Schema; readonly descId: string };
          }
        | undefined;
    /**
     * A transformação das entidades (o Resource e o descritor da intenção, em pool): o grafo que consulta roda de novo
     * quando a do consultado ou a do dono dele muda — escrita pela CPU (`poolWritten`) ou de posse da GPU (um corpo).
     */
    readonly moves: { readonly type: ResourceType; readonly descId: string } | undefined;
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

/** A marca do nó de ponto que lê a vista ativa (spec 050: a posição da câmera no espaço do dono do grafo). */
export const VIEW_TAG = 'scene:view';

/** As regras ligadas às entradas de ponto dos nós de conjunto de `graph`. */
function rulesOf(graph: NodeGraph): NodeGraph[] {
    const rules: NodeGraph[] = [];
    for (const id of graph.setOrder())
        for (const [port, type] of Object.entries(graph.node(id).set!.inputs)) {
            if (!('kind' in type)) continue;
            const rule = graph.pointGraphFor(`${id}.${port}`);
            if (rule !== undefined) rules.push(rule);
        }
    return rules;
}

/**
 * Alguma regra do grafo lê a vista ativa (spec 050)? O grafo roda então depois de a câmera do quadro estar composta, e
 * de novo quando ela ou o dono dele se movem.
 */
export function readsView(graph: NodeGraph): boolean {
    return rulesOf(graph).some((rule) => rule.tags().has(VIEW_TAG));
}

/**
 * Os objetos da cena que as regras de um grafo de conjunto consultam (spec 049): os `subject` dos nós de ponto das regras
 * ligadas às entradas de ponto dos nós de conjunto. Vazio: o grafo não lê nada fora dele.
 */
export function consultedBy(graph: NodeGraph): Resource[] {
    return subjectsOf(rulesOf(graph));
}

/**
 * A cena que o grafo consulta mudou neste quadro (spec 049)? Pelas marcas de produção: a geometria consultada foi gravada
 * pelo produtor dela, ou a estrutura que a consulta lê foi refeita. O grafo que consulta roda de novo no mesmo quadro,
 * depois delas.
 */
export function consultedChanged(subjects: readonly Resource[], env: QueryEnvironment): boolean {
    const changes = env.changes;
    if (changes === undefined) return false;
    for (const subject of subjects)
        for (const d of subject.getDescriptors()) {
            // A geometria consultada anuncia pelo descritor dela; o consultado que não é geometria (spec 050: a rede
            // de água), pelos descritores que só a GPU escreve.
            const announces = d.id === changes.subject || ('upload' in d && d.upload === 'never');
            if (announces && env.resources.isProduced(subject, d.id)) return true;
        }
    // A estrutura que a consulta lê só conta para quem consulta geometria (a rede de água não passa por ela).
    const geometric = subjects.some((subject) =>
        subject.getDescriptors().some((d) => d.id === changes.subject),
    );
    if (!geometric) return false;
    for (const id of env.world.queryBySchema(changes.scene.schema))
        for (const resource of env.world.resourcesOf(id))
            if (
                resource.getDescriptors().some((d) => d.id === changes.scene.descId)
                && env.resources.isProduced(resource, changes.scene.descId)
            )
                return true;
    return false;
}

/** As entidades cuja transformação conta para o grafo de `entity`: a dele (o dono) e as dos objetos consultados. */
function placed(subjects: readonly Resource[], entity: EntityId, world: World): EntityId[] {
    return [entity, ...queriedEntities(subjects, world)];
}

/**
 * A transformação do dono ou de um consultado é escrita pela GPU (um corpo da física a publica todo quadro)? O grafo que
 * consulta roda então a cada quadro.
 */
export function movedByGpu(
    subjects: readonly Resource[],
    entity: EntityId,
    env: QueryEnvironment,
): boolean {
    const moves = env.moves;
    if (moves === undefined) return false;
    for (const id of placed(subjects, entity, env.world))
        for (const resource of env.world.resourcesOf(id))
            if (
                resource instanceof moves.type
                && env.resources.hasGpuWriter(resource, moves.descId)
            )
                return true;
    return false;
}

/** A CPU escreveu (as faixas `ranges` do pool `poolKey`) a transformação do dono ou de um consultado? */
export function movedByCpu(
    subjects: readonly Resource[],
    entity: EntityId,
    poolKey: string,
    ranges: readonly (readonly [number, number])[],
    env: QueryEnvironment,
): boolean {
    for (const id of placed(subjects, entity, env.world)) {
        const slot = env.resources.poolSlotOf(poolKey, id);
        if (slot === undefined) continue;
        if (ranges.some(([first, count]) => slot >= first && slot < first + count)) return true;
    }
    return false;
}
