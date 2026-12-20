import type { ResourceDirectory } from '../../scene/contracts/ResourceDirectory';
import type { EntityId } from '../../scene/world/EntityId';
import type { World } from '../../scene/world/World';
import { InstanceRange } from '../geometry/InstanceRange';

// As instâncias de uma peça de grafo de geometria na estrutura dos raios (spec 049): uma instância por posição da faixa.

/** A faixa de matrizes de mundo das instâncias da entidade, ou `undefined` sem `InstanceRange` (ou ainda sem alocar). */
export function instanceRangeOfEntity(
    world: World,
    resources: ResourceDirectory,
    id: EntityId,
): { readonly first: number; readonly count: number } | undefined {
    const range = world.resourcesOf(id).find((r) => r instanceof InstanceRange);
    return range === undefined ? undefined : resources.poolRangeOfResource(range, 'world');
}

/** As instâncias além de uma por entidade: a soma das posições das faixas menos uma por entidade com faixa. */
export function rangeExtraOf(
    ids: ReadonlyMap<EntityId, unknown>,
    rangeOf: (id: EntityId) => { readonly count: number } | undefined,
): number {
    let extra = 0;
    for (const id of ids.keys()) extra += (rangeOf(id)?.count ?? 1) - 1;
    return extra;
}

/**
 * A instância `base` repetida pelas posições da faixa (o registro de desenho anda um slot por posição e a matriz de
 * mundo é a da faixa, a partir do `first` dela); sem faixa, a própria instância.
 */
export function expandRange<T extends { readonly renderable: number; readonly world: number }>(
    base: T,
    range: { readonly first: number; readonly count: number } | undefined,
): T[] {
    if (range === undefined) return [base];
    return Array.from({ length: range.count }, (_, k) => ({
        ...base,
        renderable: base.renderable + k,
        world: range.first + k,
    }));
}

/** As instâncias da estrutura: uma por entidade desenhada, uma por corpo de esferas e as posições a mais das faixas. */
export function instanceTotal(entities: number, spheres: number, extra: number): number {
    return entities + spheres + extra;
}
