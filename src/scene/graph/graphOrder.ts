import type { EntityId } from '../world/EntityId';

// A ordem entre grafos de geometria que se consultam (spec 049, FR-023): o grafo que lê a geometria de outro vem depois
// dele, e um ciclo não tem ordem — é recusado, com o caminho dele na mensagem.

/** O resultado da ordenação: a ordem de execução e os grafos de um ciclo (vazios se não há). */
export interface GraphOrder {
    readonly order: readonly EntityId[];
    readonly cycle: readonly EntityId[];
}

/**
 * Ordena os grafos (`reads`: para cada um, os grafos que ele consulta) com o consultado antes. Os grafos de um ciclo
 * ficam fora da ordem e voltam em `cycle`, na ordem em que um consulta o seguinte.
 */
export function orderGraphs(reads: ReadonlyMap<EntityId, readonly EntityId[]>): GraphOrder {
    const order: EntityId[] = [];
    const state = new Map<EntityId, 'visiting' | 'done'>();
    const path: EntityId[] = [];
    let cycle: EntityId[] = [];
    const visit = (id: EntityId): void => {
        if (state.get(id) === 'done') return;
        if (state.get(id) === 'visiting') {
            if (cycle.length === 0) cycle = path.slice(path.indexOf(id));
            return;
        }
        state.set(id, 'visiting');
        path.push(id);
        for (const other of reads.get(id) ?? []) if (reads.has(other)) visit(other);
        path.pop();
        state.set(id, 'done');
        order.push(id);
    };
    for (const id of reads.keys()) visit(id);
    if (cycle.length === 0) return { order, cycle };
    const blocked = new Set(cycle);
    return { order: order.filter((id) => !blocked.has(id)), cycle };
}
