import { describe, expect, it } from 'vitest';
import type { EntityId } from '../../world/EntityId';
import { orderGraphs } from '../graphOrder';

const id = (n: number): EntityId => n as unknown as EntityId;
const reads = (edges: Record<number, number[]>): Map<EntityId, EntityId[]> =>
    new Map(Object.entries(edges).map(([k, v]) => [id(Number(k)), v.map(id)]));

describe('orderGraphs (spec 049, FR-023)', () => {
    it('o consultado vem antes de quem o consulta', () => {
        const { order, cycle } = orderGraphs(reads({ 1: [2], 2: [3], 3: [] }));
        expect(cycle).toEqual([]);
        expect(order).toEqual([3, 2, 1].map(id));
    });

    it('grafos sem relação ficam todos na ordem', () => {
        expect(orderGraphs(reads({ 1: [], 2: [], 3: [] })).order).toHaveLength(3);
    });

    it('um ciclo é devolvido e fica fora da ordem; o resto segue', () => {
        const { order, cycle } = orderGraphs(reads({ 1: [2], 2: [1], 3: [] }));
        expect([...cycle].sort()).toEqual([1, 2].map(id));
        expect(order).toEqual([id(3)]);
    });

    it('os níveis: quem não consulta outro grafo da lista é 0; quem consulta, um a mais que o consultado', () => {
        const { levels } = orderGraphs(reads({ 1: [2], 2: [3], 3: [], 4: [3] }));
        expect([1, 2, 3, 4].map((n) => levels.get(id(n)))).toEqual([2, 1, 0, 1]);
    });

    it('uma consulta a si mesmo é um ciclo', () => {
        expect(orderGraphs(reads({ 7: [7] })).cycle).toEqual([id(7)]);
    });
});
