import type { StructSchema } from '../../descriptors/StructSchema';
import type { Resource } from '../../contracts/Resource';
import type { DrawGroup, EntityEntry, EntityGroupsDeclaration } from '../../flows/slots';
import type { EntityId } from '../../world/EntityId';

/** O que os grupos usam da C2: a lista de instâncias (pool) e a localização de slots (implementado pelo `ResourceSystem`). */
export interface InstanceListHost {
    acquireInstanceList(schema: StructSchema): void;
    releaseInstanceList(schema: StructSchema): void;
    setInstance(poolKey: string, index: number, value: number): void;
    clearInstance(poolKey: string, index: number): void;
    poolKeyOf(resource: Resource, descId: string): string | undefined;
    poolSlotOf(poolKey: string, entityId: EntityId): number | undefined;
    /** A faixa que o descritor do Resource ocupa no pool dele (spec 049). */
    poolRangeOfResource(
        resource: Resource,
        descId: string,
    ): { readonly first: number; readonly count: number } | undefined;
}

/**
 * Entrada de conjunto com a sua posição no grupo guardada nela mesma (sem tabela por entidade — spec 007, US7). Cada
 * entrada pertence a um conjunto só, e cada conjunto tem no máximo um `EntityGroups`.
 */
export interface GroupMember extends EntityEntry {
    /** Grupo atual (interno do `EntityGroups`); `undefined` fora de grupo. */
    groupOf: object | undefined;
    /** Posição no grupo. */
    groupIndex: number;
}

/** Grupo de instâncias: segmento contíguo da lista, com capacidade em potência de 2. */
interface Group {
    readonly key: string;
    base: number;
    capacity: number;
    readonly members: GroupMember[];
    /** Grupo de uma entidade com faixa de instâncias (spec 049): as posições são dela, todas. */
    ranged: boolean;
    /** Valor gravado na lista por posição (mesma ordem de `members`). */
    readonly values: number[];
}

/** O valor de instância de uma entrada: o primeiro e quantas posições (1, ou a faixa de instâncias, spec 049). */
interface InstanceValue {
    readonly first: number;
    readonly count: number;
}

/** Capacidade do primeiro segmento de um grupo. */
const INITIAL_SEGMENT = 4;

/**
 * Grupos de instâncias de um conjunto `entities` (spec 007, research R2), mantidos pela C2 por eventos: inserção,
 * remoção e reavaliação da chave quando um Resource da entidade é enviado. Cada grupo ocupa um segmento contíguo da
 * lista de instâncias (pool `schema.name` da declaração): remoção troca o último para a posição liberada (uma escrita);
 * grupo cheio muda para um segmento com o dobro da capacidade; segmentos livres são reaproveitados por capacidade. As
 * escritas vão ao `ResourceSystem`, que as envia em faixas no `frameRecording`. Com a cena parada nada é percorrido.
 */
export class EntityGroups {
    private readonly groups = new Map<string, Group>();
    private readonly freeSegments = new Map<number, number[]>();
    private end = 0;
    private list: readonly DrawGroup[] | null = null;
    private readonly poolKey: string;

    constructor(
        private readonly declaration: EntityGroupsDeclaration,
        private readonly resources: InstanceListHost,
    ) {
        this.poolKey = declaration.schema.name;
        resources.acquireInstanceList(declaration.schema);
    }

    /** Grupos não vazios, em ordem de criação (lista refeita só quando a composição muda). */
    get drawGroups(): readonly DrawGroup[] {
        if (this.list === null) {
            this.list = [...this.groups.values()].map((g) => ({
                key: g.key,
                first: g.base,
                count: g.members.length,
                representative: g.members[0]!,
            }));
        }
        return this.list;
    }

    /** Põe a entrada no grupo da sua chave (sem valor de instância ainda — ex.: registro incompleto —, fica de fora). */
    add(entry: GroupMember): void {
        if (entry.groupOf !== undefined) return;
        const value = this.valueOf(entry);
        if (value === undefined) return;
        this.insert(entry, this.declaration.key(entry), value);
    }

    /** Tira a entrada do seu grupo. */
    remove(entry: GroupMember): void {
        const group = entry.groupOf as Group | undefined;
        if (group === undefined) return;
        const index = entry.groupIndex;
        entry.groupOf = undefined;
        entry.groupIndex = -1;
        if (group.ranged) {
            // A entidade com faixa tem grupo próprio: sai com todas as posições.
            for (let i = 0; i < group.values.length; i++)
                this.resources.clearInstance(this.poolKey, group.base + i);
            group.members.length = 0;
            group.values.length = 0;
            this.groups.delete(group.key);
            this.freeSegment(group.base, group.capacity);
            this.list = null;
            return;
        }
        const last = group.members.length - 1;
        if (index !== last) {
            const moved = group.members[last]!;
            group.members[index] = moved;
            group.values[index] = group.values[last]!;
            moved.groupIndex = index;
            this.resources.setInstance(this.poolKey, group.base + index, group.values[index]);
        }
        group.members.pop();
        group.values.pop();
        this.resources.clearInstance(this.poolKey, group.base + last);
        if (group.members.length === 0) {
            this.groups.delete(group.key);
            this.freeSegment(group.base, group.capacity);
        }
        this.list = null;
    }

    /** Reavalia a chave (e o valor) da entrada: muda de grupo se a chave mudou; entra se ainda não estava. */
    rekey(entry: GroupMember): void {
        const group = entry.groupOf as Group | undefined;
        if (group === undefined) {
            this.add(entry);
            return;
        }
        const key = this.declaration.key(entry);
        const value = this.valueOf(entry);
        if (
            key === group.key
            && value !== undefined
            && value.count === (group.ranged ? group.values.length : 1)
            && value.first === group.values[entry.groupIndex]
        )
            return;
        this.remove(entry);
        if (value !== undefined) this.insert(entry, key, value);
    }

    /** Libera a lista de instâncias. */
    dispose(): void {
        for (const group of this.groups.values()) {
            for (const member of group.members) {
                member.groupOf = undefined;
                member.groupIndex = -1;
            }
        }
        this.groups.clear();
        this.list = null;
        this.resources.releaseInstanceList(this.declaration.schema);
    }

    private insert(entry: GroupMember, key: string, value: InstanceValue): void {
        if (value.count > 1) {
            // A faixa de instâncias (spec 049): grupo próprio, um segmento com as C posições (potência de 2 acima).
            if (this.groups.has(key))
                throw new Error(
                    `EntityGroups: a chave '${key}' tem uma entidade com faixa de instâncias e outra no mesmo grupo — `
                        + 'a chave do estágio tem de distinguir a entidade.',
                );
            let capacity = INITIAL_SEGMENT;
            while (capacity < value.count) capacity *= 2;
            const group: Group = {
                key,
                base: this.allocSegment(capacity),
                capacity,
                members: [],
                ranged: true,
                values: [],
            };
            this.groups.set(key, group);
            for (let k = 0; k < value.count; k++) {
                group.members.push(entry);
                group.values.push(value.first + k);
                this.resources.setInstance(this.poolKey, group.base + k, value.first + k);
            }
            entry.groupOf = group;
            entry.groupIndex = 0;
            this.list = null;
            return;
        }
        let group = this.groups.get(key);
        if (group === undefined) {
            group = {
                key,
                base: this.allocSegment(INITIAL_SEGMENT),
                capacity: INITIAL_SEGMENT,
                members: [],
                ranged: false,
                values: [],
            };
            this.groups.set(key, group);
        } else if (group.ranged) {
            throw new Error(
                `EntityGroups: a chave '${key}' é de uma entidade com faixa de instâncias e outra entrou no grupo.`,
            );
        } else if (group.members.length === group.capacity) {
            this.relocate(group);
        }
        const index = group.members.length;
        group.members.push(entry);
        group.values.push(value.first);
        entry.groupOf = group;
        entry.groupIndex = index;
        this.resources.setInstance(this.poolKey, group.base + index, value.first);
        this.list = null;
    }

    /** Grupo cheio: segmento com o dobro da capacidade; os valores são regravados nas posições novas. */
    private relocate(group: Group): void {
        const oldBase = group.base;
        const oldCapacity = group.capacity;
        group.capacity *= 2;
        group.base = this.allocSegment(group.capacity);
        group.values.forEach((value, i) => {
            this.resources.clearInstance(this.poolKey, oldBase + i);
            this.resources.setInstance(this.poolKey, group.base + i, value);
        });
        this.freeSegment(oldBase, oldCapacity);
    }

    private allocSegment(capacity: number): number {
        const reused = this.freeSegments.get(capacity)?.pop();
        if (reused !== undefined) return reused;
        const base = this.end;
        this.end += capacity;
        return base;
    }

    private freeSegment(base: number, capacity: number): void {
        let list = this.freeSegments.get(capacity);
        if (list === undefined) {
            list = [];
            this.freeSegments.set(capacity, list);
        }
        list.push(base);
    }

    /**
     * O valor de instância da entrada: o slot do registro do conjunto, ou o slot de pool do descritor nomeado — e, com a
     * faixa de instâncias (spec 049) de uma entidade que a tem, as C posições dela a partir daí.
     */
    private valueOf(entry: EntityEntry): InstanceValue | undefined {
        const declared = this.declaration.range;
        const owner =
            declared === undefined
                ? undefined
                : entry.resources.find((r) => r instanceof declared[0]);
        const range =
            owner === undefined
                ? undefined
                : this.resources.poolRangeOfResource(owner, declared![1]);
        // Com a faixa declarada no Resource da entidade e ainda não alocada, a entrada fica de fora até ela existir.
        if (owner !== undefined && range === undefined) return undefined;
        const count = range?.count ?? 1;
        const instance = this.declaration.instance;
        if (instance === 'record') {
            const slot = entry.recordSlot;
            return slot === undefined ? undefined : { first: slot, count };
        }
        // Com a faixa, o valor de cada posição é o slot do descritor da faixa (as matrizes das cópias).
        if (range !== undefined) return { first: range.first, count };
        const [type, descId] = instance;
        const resource = entry.get(type);
        const poolKey = this.resources.poolKeyOf(resource, descId);
        const slot =
            poolKey === undefined ? undefined : this.resources.poolSlotOf(poolKey, entry.entityId);
        return slot === undefined ? undefined : { first: slot, count: 1 };
    }
}
