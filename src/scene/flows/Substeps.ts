import type { Frame } from '../contracts/gpu';
import type { Flow } from './Flow';
import type { BoundFlow } from './FlowBinding';

/**
 * Os subpassos de vários estágios de um mesmo grupo gravados juntos (spec 045, T051b): no quadro, o executor intercala
 * os subpassos dos solvers do grupo e, depois de cada rodada deles, grava os acopladores do grupo — o contato entre os
 * solvers age enquanto cada um ainda itera, não só no fim do quadro (o modelo dos solvers unificados: Macklin et al.,
 * "Unified Particle Physics for Real-Time Applications", 2014). Um estágio que declara o grupo continua com o `dispatch`
 * dele, que grava tudo em sequência: é o que roda quando a ordem do quadro não deixa intercalar.
 */

/** As rodadas de um grupo num quadro, no máximo: acima disso, cada rodada leva mais de um subpasso de cada solver. */
export const MAX_SUBSTEP_SLOTS = 64;

/** Um solver que grava o quadro em partes: uma vez antes dos subpassos, e cada subpasso. */
export interface SubstepSolver {
    /** O grupo dos estágios que avançam juntos. */
    readonly substepGroup: string;
    /** Subpassos que o solver grava neste quadro (0: nada a gravar). Lido na gravação; sem escrita. */
    substepCount(bound: BoundFlow): number;
    /** O que roda uma vez antes dos subpassos do quadro. */
    recordBegin(frame: Frame, bound: BoundFlow): void;
    /** O subpasso `i` do quadro (0 ≤ i < `substepCount`). */
    recordSubstep(frame: Frame, bound: BoundFlow, i: number): void;
}

/** Um acoplador: grava uma rodada depois de cada rodada dos solvers do grupo. */
export interface SubstepCoupler {
    /** O grupo dos estágios que avançam juntos. */
    readonly substepGroup: string;
    /** Uma rodada, das `slots` do quadro (o tempo de cada uma é o do quadro dividido por `slots`). */
    recordCoupling(frame: Frame, bound: BoundFlow, slots: number): void;
}

/** O estágio grava por subpassos? */
export function isSubstepSolver(flow: Flow): flow is Flow & SubstepSolver {
    return 'recordSubstep' in flow && 'substepGroup' in flow;
}

/** O estágio é um acoplador de subpassos? */
export function isSubstepCoupler(flow: Flow): flow is Flow & SubstepCoupler {
    return 'recordCoupling' in flow && 'substepGroup' in flow;
}

/** O grupo do estágio, se ele grava por subpassos ou acopla. */
function substepGroupOf(flow: Flow): string | undefined {
    return isSubstepSolver(flow) || isSubstepCoupler(flow) ? flow.substepGroup : undefined;
}

/**
 * Os grupos de subpassos de uma ordem do quadro: cada grupo grava inteiro na posição do primeiro membro. Um grupo só é
 * intercalado se nenhum estágio de fora dele, entre o primeiro e o último membro, escreve o que um membro posterior lê
 * (`dependsOn(a, b)`: `b` lê o que `a` escreve) — senão os membros rodariam antes do que eles esperam; nesse caso o
 * grupo fica de fora (cada membro grava em sequência, pelo `dispatch`). Grupos com menos de dois membros também ficam
 * de fora, e os sem nenhum solver (só acopladores). Devolve, por primeiro membro, a lista dos membros na ordem do quadro.
 */
export function planSubstepGroups(
    order: readonly Flow[],
    dependsOn: (from: Flow, to: Flow) => boolean,
): Map<Flow, readonly Flow[]> {
    const byGroup = new Map<string, number[]>();
    order.forEach((flow, i) => {
        const group = substepGroupOf(flow);
        if (group === undefined) return;
        const list = byGroup.get(group) ?? [];
        list.push(i);
        byGroup.set(group, list);
    });
    const plan = new Map<Flow, readonly Flow[]>();
    for (const indices of byGroup.values()) {
        if (indices.length < 2) continue;
        // Sem solver no grupo não há rodadas a intercalar (os acopladores gravam depois de cada rodada dos solvers): os
        // membros ficam com o `dispatch` deles.
        if (!indices.some((i) => isSubstepSolver(order[i]!))) continue;
        const members = new Set(indices);
        const first = indices[0]!;
        let safe = true;
        for (let between = first + 1; safe && between < indices[indices.length - 1]!; between++) {
            if (members.has(between)) continue;
            for (const later of indices) {
                if (later > between && dependsOn(order[between]!, order[later]!)) {
                    safe = false;
                    break;
                }
            }
        }
        if (safe)
            plan.set(
                order[first]!,
                indices.map((i) => order[i]!),
            );
    }
    return plan;
}

/** As rodadas de um grupo no quadro: as do solver com mais subpassos, até `MAX_SUBSTEP_SLOTS` (0: nada a gravar). */
export function substepSlots(counts: readonly number[]): number {
    return Math.min(MAX_SUBSTEP_SLOTS, Math.max(0, ...counts));
}

/**
 * Os subpassos de um solver com `count` subpassos que a rodada `slot` (de `slots`) grava: `[from, to)`, na proporção —
 * cada subpasso numa rodada só, todos em ordem, e a rodada de um solver com menos subpassos que as rodadas pode ficar
 * vazia.
 */
export function slotRange(slot: number, count: number, slots: number): readonly [number, number] {
    return [Math.floor((slot * count) / slots), Math.floor(((slot + 1) * count) / slots)];
}
