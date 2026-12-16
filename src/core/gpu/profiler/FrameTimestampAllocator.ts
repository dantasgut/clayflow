/** Par de índices de timestamp de um passe (início/fim) com o rótulo do passe. */
export interface TimestampPair {
    readonly first: number;
    readonly last: number;
    readonly label: string;
    /** Caminho dos grupos de depuração em que o passe foi aberto (`fase/Flow`); vazio fora de grupo. */
    readonly scope?: string;
}

/**
 * Alocador de pares de timestamps por quadro — lógica pura, sem tipos WebGPU.
 *
 * O QuerySet do profiler é dividido em duas regiões: `[0, base)` é dos índices
 * manuais (`Profiler.timestampWritesFor`) e `[base, base + capacity)` é deste
 * alocador. Cada passe sem timestamps explícitos recebe um par; passes com
 * timestamps explícitos são registrados para entrarem na soma.
 */
export class FrameTimestampAllocator {
    private next: number;
    private readonly list: TimestampPair[] = [];
    private overflow = false;
    private frame = 0;

    constructor(
        /** Número de timestamps da região automática (2 por passe). */
        readonly capacity: number,
        /** Primeiro índice da região automática no QuerySet. */
        readonly base = 0,
    ) {
        this.next = base;
    }

    /** Abre um quadro: zera pares e estouro. */
    begin(frameIndex: number): void {
        this.frame = frameIndex;
        this.next = this.base;
        this.list.length = 0;
        this.overflow = false;
    }

    /** Índice do quadro aberto por `begin`. */
    get frameIndex(): number {
        return this.frame;
    }

    /** True se algum passe do quadro ficou sem par por falta de capacidade. */
    get overflowed(): boolean {
        return this.overflow;
    }

    /** Pares do quadro (automáticos e explícitos), na ordem dos passes. */
    get pairs(): readonly TimestampPair[] {
        return this.list;
    }

    /** Fim (exclusivo) do maior índice usado no quadro — quantos timestamps resolver. */
    get end(): number {
        let end = 0;
        for (const p of this.list) end = Math.max(end, p.first + 1, p.last + 1);
        return end;
    }

    /** Reserva um par na região automática; `undefined` (e estouro) quando não cabe. */
    allocatePair(label: string, scope = ''): TimestampPair | undefined {
        if (this.next + 2 > this.base + this.capacity) {
            this.overflow = true;
            return undefined;
        }
        const pair = {
            first: this.next,
            last: this.next + 1,
            label,
            ...(scope !== '' ? { scope } : {}),
        };
        this.next += 2;
        this.list.push(pair);
        return pair;
    }

    /**
     * Tira do quadro o par que começa em `first` (o passe não executou); o último par alocado devolve os índices.
     */
    discard(first: number): void {
        const i = this.list.findLastIndex((p) => p.first === first);
        if (i < 0) return;
        const [pair] = this.list.splice(i, 1);
        if (pair !== undefined && pair.last + 1 === this.next && pair.first >= this.base)
            this.next = pair.first;
    }

    /** Registra um par de timestamps explícitos (respeitado e somado). */
    registerExplicit(pair: TimestampPair): void {
        this.list.push(pair);
    }

    /**
     * Soma dos intervalos válidos em ms. Ignora pares com `last <= first` (timestamp inválido ou
     * não escrito — passe que não executou) ou fora do array; `undefined` quando nenhum par é válido.
     */
    static sumIntervals(ns: BigInt64Array, pairs: readonly TimestampPair[]): number | undefined {
        let total = 0;
        let valid = 0;
        for (const p of pairs) {
            const d = FrameTimestampAllocator.interval(ns, p);
            if (d === undefined) continue;
            total += d;
            valid++;
        }
        return valid === 0 ? undefined : total / 1e6;
    }

    /**
     * Duração do quadro em ms: do primeiro início ao último fim entre os pares válidos (`undefined` sem nenhum). Numa GPU
     * que sobrepõe passes seguidos (TBDR: o vértice de um passe começa enquanto o fragmento do anterior termina), a soma
     * dos intervalos conta a sobreposição mais de uma vez; a duração não.
     */
    static span(ns: BigInt64Array, pairs: readonly TimestampPair[]): number | undefined {
        let begin: bigint | undefined;
        let end: bigint | undefined;
        for (const p of pairs) {
            if (FrameTimestampAllocator.interval(ns, p) === undefined) continue;
            const a = ns[p.first]!;
            const b = ns[p.last]!;
            if (begin === undefined || a < begin) begin = a;
            if (end === undefined || b > end) end = b;
        }
        return begin === undefined || end === undefined ? undefined : Number(end - begin) / 1e6;
    }

    /** Intervalos válidos em ns agrupados por rótulo (rótulos repetidos acumulam). */
    static intervalsByLabel(
        ns: BigInt64Array,
        pairs: readonly TimestampPair[],
    ): Record<string, number> {
        const out: Record<string, number> = {};
        for (const p of pairs) {
            const d = FrameTimestampAllocator.interval(ns, p);
            if (d === undefined) continue;
            out[p.label] = (out[p.label] ?? 0) + d;
        }
        return out;
    }

    /**
     * Intervalos válidos em ns pelo caminho completo do passe (`escopo/rótulo`; só o rótulo fora de grupo). Rótulos
     * repetidos no mesmo escopo acumulam.
     */
    static intervalsByScope(
        ns: BigInt64Array,
        pairs: readonly TimestampPair[],
    ): Record<string, number> {
        const out: Record<string, number> = {};
        for (const p of pairs) {
            const d = FrameTimestampAllocator.interval(ns, p);
            if (d === undefined) continue;
            const key = p.scope !== undefined && p.scope !== '' ? `${p.scope}/${p.label}` : p.label;
            out[key] = (out[key] ?? 0) + d;
        }
        return out;
    }

    private static interval(ns: BigInt64Array, p: TimestampPair): number | undefined {
        const a = ns[p.first];
        const b = ns[p.last];
        if (a === undefined || b === undefined || b <= a) return undefined;
        return Number(b - a);
    }
}
