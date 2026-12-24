import type { Schema } from '../../descriptors/Schema';
import {
    descriptorDatum,
    frameAccess,
    poolDatum,
    workDatum,
    type FrameAccess,
    type FrameAccessMode,
    type FrameAccessScope,
    type FrameDatum,
} from '../../flows/frameAccess';
import type {
    EntitiesSlot,
    ResourceType,
    SlotDeclaration,
    SlotDirection,
    SlotMap,
    TargetSlot,
} from '../../flows/slots';
import type { ArenaPoolUse } from '../../shaders/composeWgsl';
import type { WgslBindingKind, WgslResourceDeclaration } from '../../shaders/WgslResource';

/** O que a derivação precisa saber do estágio e da cena. */
export interface FlowAccessInput {
    /** O `type` do Flow. */
    readonly type: string;
    /** O `bodyType` do registro, quando há (o pool do slot `bodies`). */
    readonly bodyType?: string;
    /** Os slots declarados. */
    readonly slots: SlotMap;
    /** Os acessos declarados à mão (`Flow.uses`). */
    readonly uses: readonly FrameAccess[];
    /** As direções que valem onde o shader liga o dado, sem criar acesso (`Flow.directions`). */
    readonly directions?: readonly FrameAccess[];
    /** Os recursos que os shaders dos pipelines do Flow ligam. */
    readonly resources: Iterable<WgslResourceDeclaration>;
    /** Os pools que os shaders alcançam pela arena de pools (sem ligação própria). */
    readonly arenaPools?: Iterable<ArenaPoolUse>;
    /** O dado que o fornecedor `{ pool }` ou `{ consumer }` de nome `name` entrega (ausente: não é dado de estágio). */
    consumerDatum(name: string): FrameDatum | undefined;
    /**
     * O dado do descritor `descId` de um Resource da classe `type` de que o Flow é dono da escrita (`entities.owns`): o
     * pool, quando o descritor vive em pool, ou o descritor.
     */
    ownedDatum(type: ResourceType, descId: string): FrameDatum | undefined;
}

/** O acesso que a ligação de um recurso de shader indica (ausente: amostrador, não é dado). */
export function bindingAccess(binding: WgslBindingKind): FrameAccessMode | undefined {
    if ('uniform' in binding || 'texture' in binding) return 'read';
    if ('storage' in binding) return binding.storage === 'read' ? 'read' : 'readWrite';
    if ('storageTexture' in binding) {
        const access = binding.storageTexture.access;
        return access === 'read' ? 'read' : access === 'write' ? 'write' : 'readWrite';
    }
    return undefined;
}

const schemaName = (schema: Schema | undefined): string => schema?.name ?? '?';

/** Os dados de um slot: um por pool, descritor ou textura que ele alcança, com o descritor quando o slot é de Resource. */
function slotData(
    input: FlowAccessInput,
    decl: SlotDeclaration,
    descriptor: string | undefined,
): FrameDatum[] {
    switch (decl.kind) {
        case 'pool':
            return [poolDatum(decl.poolKey)];
        case 'bodies':
            return input.bodyType === undefined ? [] : [poolDatum(input.bodyType)];
        case 'pools':
            return decl.poolKeys.map(poolDatum);
        case 'singleton':
            return descriptor === undefined
                ? []
                : [descriptorDatum(schemaName(decl.schema), descriptor)];
        case 'texture':
            return [descriptorDatum(schemaName(decl.schema), decl.descId)];
        case 'channel':
            return decl.poolKey !== undefined
                ? [poolDatum(decl.poolKey)]
                : [descriptorDatum(schemaName(decl.schema), decl.descId ?? '?')];
        case 'work':
            // O trabalho é de cada instância: o do estágio de um `bodyType` não é o do mesmo estágio em outro.
            return descriptor === undefined
                ? []
                : [
                      workDatum(
                          input.bodyType === undefined
                              ? input.type
                              : `${input.type}[${input.bodyType}]`,
                          descriptor,
                      ),
                  ];
        default:
            return [];
    }
}

/**
 * Os dados que os slots do estágio nomeiam (sem os de Resource inteiro, que não dizem o descritor): pedi-los ao
 * diretório não é acesso escondido — a ordem sai do shader quando ele os liga.
 */
export function slotNamedData(input: FlowAccessInput): FrameDatum[] {
    return Object.values(input.slots).flatMap((decl) =>
        decl.kind === 'singleton' || decl.kind === 'work' ? [] : slotData(input, decl, undefined),
    );
}

/** A direção declarada de um slot (ausente: vale a ligação do shader). */
function directionOf(decl: SlotDeclaration): SlotDirection | undefined {
    return 'direction' in decl ? decl.direction : undefined;
}

/** O alcance da escrita pelo slot: o pool de corpos é só a parte do `bodyType` do estágio. */
function scopeOf(decl: SlotDeclaration): FrameAccessScope {
    return decl.kind === 'bodies' ? 'bodies' : 'all';
}

/** Os dados a que a direção de um slot se aplica: os descritores listados num slot de Resource, o dado do slot nos outros. */
function directedData(
    input: FlowAccessInput,
    decl: SlotDeclaration,
    direction: SlotDirection,
): FrameDatum[] {
    const descriptors =
        decl.kind === 'singleton' || decl.kind === 'work'
            ? (direction.descriptors ?? [])
            : [undefined];
    return descriptors.flatMap((descriptor) => slotData(input, decl, descriptor));
}

/** O acesso de um dado com a direção `direction` de um slot (a sequência só vale com escrita). */
function directed(
    datum: FrameDatum,
    direction: SlotDirection,
    scope: FrameAccessScope,
): FrameAccess {
    return frameAccess(
        datum,
        {
            ...(direction.access !== undefined ? { access: direction.access } : {}),
            ...(direction.after !== undefined ? { after: direction.after } : {}),
            scope,
        },
        'slot',
    );
}

/** A direção declarada por dado, de todos os slots do estágio. */
function declaredDirections(input: FlowAccessInput): Map<FrameDatum, SlotDirection> {
    const out = new Map<FrameDatum, SlotDirection>();
    for (const decl of Object.values(input.slots)) {
        const direction = directionOf(decl);
        if (direction === undefined) continue;
        for (const datum of directedData(input, decl, direction)) out.set(datum, direction);
    }
    return out;
}

/**
 * Os acessos de um recurso de shader: o fornecedor diz o dado; a ligação, o acesso; `lag`, o atraso. A direção
 * declarada num slot para o mesmo dado prevalece (só no dado do quadro: a fatia de um quadro anterior é sempre leitura).
 */
function shaderAccesses(
    input: FlowAccessInput,
    resource: WgslResourceDeclaration,
    declared: ReadonlyMap<FrameDatum, SlotDirection>,
): FrameAccess[] {
    const provider = resource.provider;
    if (provider === 'private' || 'scene' in provider) return [];
    const access = bindingAccess(resource.binding);
    if (access === undefined) return [];
    if (!('slot' in provider)) {
        const datum = input.consumerDatum('pool' in provider ? provider.pool : provider.consumer);
        if (datum === undefined) return [];
        const direction = declared.get(datum);
        return [
            direction === undefined
                ? frameAccess(datum, { access }, 'shader')
                : directed(datum, direction, 'all'),
        ];
    }
    const decl = input.slots[provider.slot];
    // Slot não declarado: a ligação acusa (`slotSource`). Os registros e as listas de um conjunto de entidades e os
    // carimbos de uma série (`part`) são mantidos pela C2, não por um estágio.
    if (decl === undefined || provider.part !== undefined) return [];
    const lag = provider.lag ?? 0;
    const scope = scopeOf(decl);
    return slotData(input, decl, provider.descriptor).map((datum) => {
        if (lag > 0) return frameAccess(datum, { lag }, 'shader');
        const direction = declared.get(datum);
        return direction === undefined
            ? frameAccess(datum, { access, scope }, 'shader')
            : directed(datum, direction, scope);
    });
}

/** Os acessos do alvo de desenho: escrita; leitura com escrita quando o estágio desenha por cima de outro (`after`). */
function targetAccesses(decl: TargetSlot): FrameAccess[] {
    const after = decl.after ?? [];
    const out: FrameAccess[] = [];
    for (const ref of [decl.color, decl.depth, decl.samples]) {
        if (ref === undefined || ref === 'none') continue;
        const datum =
            ref === 'canvas'
                ? descriptorDatum('canvas', 'color')
                : descriptorDatum(schemaName(ref.schema), ref.descId);
        out.push(
            frameAccess(datum, { access: after.length > 0 ? 'readWrite' : 'write', after }, 'slot'),
        );
    }
    return out;
}

/** Os dados de que o estágio é dono da escrita nas entidades do conjunto (`entities.owns`). */
function ownedData(input: FlowAccessInput, decl: EntitiesSlot): FrameDatum[] {
    return (decl.owns ?? []).flatMap(([type, descId]) => {
        const datum = input.ownedDatum(type, descId);
        return datum === undefined ? [] : [datum];
    });
}

/** Os acessos que um slot declara por si: a direção (também sem shader que ligue o dado), o alvo e a posse da escrita. */
function slotAccesses(input: FlowAccessInput, decl: SlotDeclaration): FrameAccess[] {
    if (decl.kind === 'target') return targetAccesses(decl);
    if (decl.kind === 'entities') {
        return ownedData(input, decl).map((datum) =>
            frameAccess(datum, { access: 'write', scope: 'entities' }, 'slot'),
        );
    }
    const direction = directionOf(decl);
    if (direction === undefined) return [];
    return directedData(input, decl, direction).map((datum) =>
        directed(datum, direction, scopeOf(decl)),
    );
}

/**
 * Deriva o que um estágio lê e escreve (spec 043, research R1), de três fontes: os recursos que os shaders dos
 * pipelines dele ligam (o fornecedor diz o dado; a ligação, o acesso; `lag`, o atraso), os slots com a direção deles e
 * `Flow.uses`. A direção declarada num slot vale para o dado dele também onde o shader o liga — corrige o
 * `read_write` que só lê e acrescenta o `after`. Os recursos privados do estágio, os pontos de cena e os amostradores
 * não são dados do quadro.
 */
export function deriveFlowAccesses(input: FlowAccessInput): FrameAccess[] {
    const declared = declaredDirections(input);
    // As direções do estágio para os dados que só o shader liga: a de um slot, quando há, prevalece.
    for (const d of input.directions ?? [])
        if (!declared.has(d.datum)) declared.set(d.datum, { access: d.access, after: d.after });
    const slots = Object.values(input.slots);
    const out: FrameAccess[] = [];
    // O que o estágio declara à mão vale sobre o que o shader indica para o mesmo dado: a ligação não sabe que a
    // leitura é a do quadro anterior, nem de que escritores é o estado lido.
    const byHand = new Set<FrameDatum>(input.uses.map((a) => a.datum));
    for (const resource of input.resources) {
        for (const access of shaderAccesses(input, resource, declared)) {
            if (access.lag > 0 || !byHand.has(access.datum)) out.push(access);
        }
    }
    for (const use of input.arenaPools ?? []) {
        // A região `<pool>@<atraso>` é a série do pool (spec 043): leitura do quadro anterior, sem ordem no quadro.
        const lagged = /^(.*)@(\d+)$/.exec(use.pool);
        if (lagged !== null) {
            out.push(frameAccess(poolDatum(lagged[1]!), { lag: Number(lagged[2]) }, 'shader'));
            continue;
        }
        const datum = poolDatum(use.pool);
        if (byHand.has(datum)) continue;
        const direction = declared.get(datum);
        out.push(
            direction === undefined
                ? frameAccess(datum, { access: use.write ? 'readWrite' : 'read' }, 'shader')
                : directed(datum, direction, 'all'),
        );
    }
    for (const decl of slots) {
        for (const access of slotAccesses(input, decl)) {
            if (!byHand.has(access.datum)) out.push(access);
        }
    }
    out.push(...input.uses);
    // A escrita num dado de que o estágio é dono só nas entidades dele vale só para elas, venha de onde vier a
    // declaração (o shader liga o pool inteiro, mas o estágio escreve os registros das entidades do conjunto).
    const owned = new Set<FrameDatum>(
        slots.flatMap((decl) => (decl.kind === 'entities' ? ownedData(input, decl) : [])),
    );
    return out.map((a) =>
        owned.has(a.datum) && a.access !== 'read' && a.scope === 'all'
            ? { ...a, scope: 'entities' as const }
            : a,
    );
}
