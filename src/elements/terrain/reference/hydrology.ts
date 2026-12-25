// Referência em precisão dupla da rede de água de um relevo (spec 050, fase C): onde a água se acumula e por onde
// escoa. O enchimento das depressões pela fila de prioridade (Barnes, Lehman & Mulla, "Priority-flood", 2014) dá o
// nível da água de cada célula — o do ponto mais baixo por onde a bacia transborda — e o receptor de cada uma (a
// vizinha para onde ela escoa); a vazão é a chuva acumulada ao longo dos receptores. Os kernels da GPU chegam ao mesmo
// resultado por outro caminho (em passadas paralelas); os testes da GPU conferem contra este.

/** Um relevo em grade: `width` × `height` células de lado `cell` (m); a célula (x, y) no índice y · width + x. */
export interface ReliefGrid {
    readonly width: number;
    readonly height: number;
    readonly cell: number;
    /** A altura do chão (m). */
    readonly ground: Float64Array;
}

/** A rede de água de um relevo. */
export interface WaterNetworkReference {
    /** O nível da água (m): o do chão onde ele escoa, o do transbordo dentro de uma depressão. */
    readonly level: Float64Array;
    /** A célula para onde cada célula escoa; −1 nas saídas (o mar e a borda do domínio). */
    readonly receiver: Int32Array;
    /** A vazão (m³/s) que passa por cada célula: a chuva dela e a de todas as que escoam por ela. */
    readonly discharge: Float64Array;
    /** As células em ordem de escoamento (das saídas para as nascentes): cada uma depois do receptor dela. */
    readonly order: Int32Array;
}

/** Fila de prioridade mínima por nível, com desempate pela ordem de entrada. */
class Heap {
    private readonly keys: number[] = [];
    private readonly items: number[] = [];
    private readonly ticks: number[] = [];
    private tick = 0;

    get size(): number {
        return this.items.length;
    }

    push(key: number, item: number): void {
        let i = this.items.length;
        this.keys.push(key);
        this.items.push(item);
        this.ticks.push(this.tick++);
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (!this.less(i, p)) break;
            this.swap(i, p);
            i = p;
        }
    }

    pop(): [number, number] {
        const out: [number, number] = [this.keys[0]!, this.items[0]!];
        const last = this.items.length - 1;
        this.swap(0, last);
        this.keys.pop();
        this.items.pop();
        this.ticks.pop();
        let i = 0;
        for (;;) {
            const [a, b] = [2 * i + 1, 2 * i + 2];
            let m = i;
            if (a < last && this.less(a, m)) m = a;
            if (b < last && this.less(b, m)) m = b;
            if (m === i) break;
            this.swap(i, m);
            i = m;
        }
        return out;
    }

    private less(a: number, b: number): boolean {
        return (
            this.keys[a]! < this.keys[b]!
            || (this.keys[a] === this.keys[b] && this.ticks[a]! < this.ticks[b]!)
        );
    }

    private swap(a: number, b: number): void {
        [this.keys[a], this.keys[b]] = [this.keys[b]!, this.keys[a]!];
        [this.items[a], this.items[b]] = [this.items[b]!, this.items[a]!];
        [this.ticks[a], this.ticks[b]] = [this.ticks[b]!, this.ticks[a]!];
    }
}

const NEIGHBORS: readonly (readonly [number, number])[] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
];

/**
 * A rede de água do relevo `grid` com o mar no nível `seaLevel` e a chuva `rain` (m/s por célula; um número vale para
 * todas): as saídas são as células abaixo do nível do mar e as da borda do domínio.
 */
export function waterNetwork(
    grid: ReliefGrid,
    seaLevel: number,
    rain: number | Float64Array,
): WaterNetworkReference {
    const { width, height, ground } = grid;
    const n = width * height;
    const level = new Float64Array(n);
    const receiver = new Int32Array(n).fill(-1);
    const order = new Int32Array(n);
    const done = new Uint8Array(n);
    const heap = new Heap();
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1;
            if (ground[i]! > seaLevel && !edge) continue;
            level[i] = Math.max(ground[i]!, seaLevel);
            done[i] = 1;
            heap.push(level[i]!, i);
        }
    // Das saídas para dentro, sempre pela célula de menor nível: a vizinha ainda não visitada escoa para ela, e o
    // nível da água nela é o do chão ou, mais baixo que a célula de onde se chegou, o dela (dentro de uma depressão).
    let count = 0;
    while (heap.size > 0) {
        const [at, i] = heap.pop();
        order[count++] = i;
        const [x, y] = [i % width, Math.floor(i / width)];
        for (const [dx, dy] of NEIGHBORS) {
            const [nx, ny] = [x + dx, y + dy];
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const j = ny * width + nx;
            if (done[j] === 1) continue;
            done[j] = 1;
            level[j] = Math.max(ground[j]!, at);
            receiver[j] = i;
            heap.push(level[j]!, j);
        }
    }
    const area = grid.cell * grid.cell;
    const discharge = new Float64Array(n);
    for (let i = 0; i < n; i++) discharge[i] = (typeof rain === 'number' ? rain : rain[i]!) * area;
    for (let k = n - 1; k >= 0; k--) {
        const i = order[k]!;
        const to = receiver[i]!;
        if (to >= 0) discharge[to] = discharge[to]! + discharge[i]!;
    }
    return { level, receiver, discharge, order };
}

/** A profundidade da água parada em cada célula (m): o nível menos o chão (os lagos e o mar). */
export function standingDepth(grid: ReliefGrid, network: WaterNetworkReference): Float64Array {
    const out = new Float64Array(grid.ground.length);
    for (let i = 0; i < out.length; i++) out[i] = Math.max(0, network.level[i]! - grid.ground[i]!);
    return out;
}

// As mesmas contas dos nós da GPU (`nodes.terrain.*`), em passadas sobre a grade inteira: cada passada lê o estado da
// anterior (Jacobi), como um nó de regra por célula dentro de uma repetição. Os testes da GPU conferem contra estas; os
// testes de unidade conferem estas contra a fila de prioridade.

/** As oito vizinhas na ordem dos nós da GPU (o índice é a direção do receptor): (dx, dy). */
export const FLOW_DIRECTIONS: readonly (readonly [number, number])[] = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
];

/** Uma célula é saída: está na borda do domínio ou abaixo do nível do mar. */
function isOutlet(
    grid: ReliefGrid,
    ground: ArrayLike<number>,
    i: number,
    seaLevel: number,
): boolean {
    const [x, y] = [i % grid.width, Math.floor(i / grid.width)];
    return (
        x === 0
        || y === 0
        || x === grid.width - 1
        || y === grid.height - 1
        || ground[i]! <= seaLevel
    );
}

/** O valor inicial do nível da água antes das passadas de enchimento: o das saídas nelas, "sem teto" nas demais. */
export const UNFILLED = 1e30;

/**
 * Uma passada do enchimento das depressões (Planchon & Darboux, 2001): o nível da água de cada célula é o chão dela ou,
 * mais alto, o menor nível das vizinhas mais a declividade mínima `slope` (m/m) vezes a distância — a água de uma
 * depressão sobe até transbordar, e o plano do lago fica com a inclinação mínima para a saída. As saídas ficam no nível
 * delas. Devolve quantas células mudaram.
 */
export function fillPass(
    grid: ReliefGrid,
    ground: ArrayLike<number>,
    seaLevel: number,
    slope: number,
    level: Float64Array,
    out: Float64Array,
): number {
    let changed = 0;
    for (let i = 0; i < level.length; i++) {
        if (isOutlet(grid, ground, i, seaLevel)) {
            out[i] = Math.max(ground[i]!, seaLevel);
        } else {
            const [x, y] = [i % grid.width, Math.floor(i / grid.width)];
            let low = UNFILLED;
            FLOW_DIRECTIONS.forEach(([dx, dy]) => {
                const j = (y + dy) * grid.width + x + dx;
                low = Math.min(low, level[j]! + slope * grid.cell * Math.hypot(dx, dy));
            });
            out[i] = Math.max(ground[i]!, low);
        }
        if (out[i] !== level[i]) changed++;
    }
    return changed;
}

/** O nível da água do relevo pelo enchimento em passadas, até nada mudar (ou `limit` passadas). */
export function fillLevels(
    grid: ReliefGrid,
    ground: ArrayLike<number>,
    seaLevel: number,
    slope: number,
    limit = 1 << 20,
): { level: Float64Array; passes: number } {
    let level = new Float64Array(ground.length);
    for (let i = 0; i < level.length; i++)
        level[i] = isOutlet(grid, ground, i, seaLevel) ? Math.max(ground[i]!, seaLevel) : UNFILLED;
    let next = new Float64Array(ground.length);
    let passes = 0;
    while (passes < limit) {
        passes++;
        const changed = fillPass(grid, ground, seaLevel, slope, level, next);
        [level, next] = [next, level];
        if (changed === 0) break;
    }
    return { level, passes };
}

/**
 * O receptor de cada célula pelo maior declive do nível da água: a direção (índice em `FLOW_DIRECTIONS`) da vizinha
 * para onde o nível mais cai por metro; −1 nas saídas e onde nenhuma vizinha é mais baixa.
 */
export function steepestReceivers(
    grid: ReliefGrid,
    ground: ArrayLike<number>,
    seaLevel: number,
    level: ArrayLike<number>,
): Int32Array {
    const out = new Int32Array(level.length).fill(-1);
    for (let i = 0; i < level.length; i++) {
        if (isOutlet(grid, ground, i, seaLevel)) continue;
        const [x, y] = [i % grid.width, Math.floor(i / grid.width)];
        let best = 0;
        FLOW_DIRECTIONS.forEach(([dx, dy], k) => {
            const drop = (level[i]! - level[(y + dy) * grid.width + x + dx]!) / Math.hypot(dx, dy);
            if (drop > best) {
                best = drop;
                out[i] = k;
            }
        });
    }
    return out;
}

/** A célula para onde `i` escoa pela direção `direction`, ou −1. */
export function receiverCell(grid: ReliefGrid, i: number, direction: number): number {
    if (direction < 0) return -1;
    const [dx, dy] = FLOW_DIRECTIONS[direction]!;
    return i + dy * grid.width + dx;
}

/**
 * Uma passada da vazão acumulada: a de cada célula é a própria (`base`, m³/s) mais a das vizinhas que escoam para ela,
 * como estavam na passada anterior. Depois de tantas passadas quanto o caminho mais longo, é a vazão de toda a bacia.
 */
export function accumulatePass(
    grid: ReliefGrid,
    receivers: Int32Array,
    base: ArrayLike<number>,
    flow: Float64Array,
    out: Float64Array,
): number {
    let changed = 0;
    for (let i = 0; i < flow.length; i++) {
        const [x, y] = [i % grid.width, Math.floor(i / grid.width)];
        let sum = base[i]!;
        FLOW_DIRECTIONS.forEach(([dx, dy], k) => {
            const [nx, ny] = [x + dx, y + dy];
            if (nx < 0 || ny < 0 || nx >= grid.width || ny >= grid.height) return;
            // A vizinha na direção k escoa para cá se o receptor dela é a direção oposta.
            if (receivers[ny * grid.width + nx] === (k + 4) % 8) sum += flow[ny * grid.width + nx]!;
        });
        out[i] = sum;
        if (out[i] !== flow[i]) changed++;
    }
    return changed;
}

/** A vazão acumulada ao longo dos receptores, em passadas até nada mudar. */
export function accumulate(
    grid: ReliefGrid,
    receivers: Int32Array,
    base: ArrayLike<number>,
    limit = 1 << 20,
): { flow: Float64Array; passes: number } {
    let flow = Float64Array.from(base);
    let next = new Float64Array(flow.length);
    let passes = 0;
    while (passes < limit) {
        passes++;
        const changed = accumulatePass(grid, receivers, base, flow, next);
        [flow, next] = [next, flow];
        if (changed === 0) break;
    }
    return { flow, passes };
}

/** A lei do perfil de equilíbrio do rio: a declividade (m/m) de um trecho de vazão `flow` (m³/s). */
export interface StreamLaw {
    /** A declividade com a vazão de referência de 1 m³/s. */
    readonly steepness: number;
    /** O expoente da concavidade (θ = m/n da lei da potência do rio; 0,4 a 0,6). */
    readonly concavity: number;
    /** A declividade máxima (m/m): a do talude, onde quase não há água. */
    readonly limit: number;
}

/** A declividade de equilíbrio com a vazão `flow`: `steepness` · Q^(−θ), até `limit`. */
export function equilibriumSlope(law: StreamLaw, flow: number): number {
    return Math.min(law.limit, law.steepness * Math.max(flow, 1e-9) ** -law.concavity);
}

/**
 * Uma passada do perfil de equilíbrio (a lei da potência do rio em regime: a erosão iguala o soerguimento quando a
 * declividade é ks · Q^(−θ), Whipple & Tucker 1999): a cota de cada célula é a do receptor mais a declividade de
 * equilíbrio vezes a distância; as saídas ficam no nível delas.
 */
export function profilePass(
    grid: ReliefGrid,
    receivers: Int32Array,
    level: ArrayLike<number>,
    flow: ArrayLike<number>,
    law: StreamLaw,
    bed: Float64Array,
    out: Float64Array,
): number {
    let changed = 0;
    for (let i = 0; i < bed.length; i++) {
        const k = receivers[i]!;
        if (k < 0) {
            out[i] = level[i]!;
        } else {
            const [dx, dy] = FLOW_DIRECTIONS[k]!;
            out[i] =
                bed[receiverCell(grid, i, k)]!
                + equilibriumSlope(law, flow[i]!) * grid.cell * Math.hypot(dx, dy);
        }
        if (out[i] !== bed[i]) changed++;
    }
    return changed;
}

/** O perfil de equilíbrio ao longo dos receptores, em passadas até nada mudar. */
export function equilibriumProfile(
    grid: ReliefGrid,
    receivers: Int32Array,
    level: ArrayLike<number>,
    flow: ArrayLike<number>,
    law: StreamLaw,
    limit = 1 << 20,
): { bed: Float64Array; passes: number } {
    let bed = Float64Array.from(level);
    let next = new Float64Array(bed.length);
    let passes = 0;
    while (passes < limit) {
        passes++;
        const changed = profilePass(grid, receivers, level, flow, law, bed, next);
        [bed, next] = [next, bed];
        if (changed === 0) break;
    }
    return { bed, passes };
}

/**
 * Uma passada do talude: nenhuma célula fica mais alta que uma vizinha mais a declividade `talus` (m/m) vezes a
 * distância — as encostas dos vales escavados caem até o ângulo de repouso.
 */
export function talusPass(
    grid: ReliefGrid,
    talus: number,
    bed: Float64Array,
    out: Float64Array,
): number {
    let changed = 0;
    for (let i = 0; i < bed.length; i++) {
        const [x, y] = [i % grid.width, Math.floor(i / grid.width)];
        let low = bed[i]!;
        FLOW_DIRECTIONS.forEach(([dx, dy]) => {
            const nx = Math.min(Math.max(x + dx, 0), grid.width - 1);
            const ny = Math.min(Math.max(y + dy, 0), grid.height - 1);
            low = Math.min(
                low,
                bed[ny * grid.width + nx]! + talus * grid.cell * Math.hypot(dx, dy),
            );
        });
        out[i] = low;
        if (out[i] !== bed[i]) changed++;
    }
    return changed;
}

/** O relevo depois da água (o relevo `ground` escavado) e a rede de água dele. */
export interface ErodedRelief {
    /** O chão escavado (m). */
    readonly bed: Float64Array;
    /** O nível da água sobre o chão escavado (m). */
    readonly level: Float64Array;
    /** O receptor de cada célula (direção em `FLOW_DIRECTIONS`; −1 nas saídas). */
    readonly receiver: Int32Array;
    /** A vazão (m³/s). */
    readonly flow: Float64Array;
    /** As passadas de cada etapa até nada mudar: enchimento, vazão, perfil, talude, enchimento e vazão finais. */
    readonly passes: readonly number[];
}

/** Opções de `erodeRelief`. */
export interface ErosionOptions {
    readonly seaLevel: number;
    /** A chuva que escoa (m/s). */
    readonly rain: number;
    /** A declividade mínima do plano da água nas depressões (m/m). */
    readonly minSlope: number;
    readonly law: StreamLaw;
    /** A declividade do talude das encostas (m/m). */
    readonly talus: number;
}

/**
 * O relevo que a água escava: enche as depressões, acha por onde a água escoa e quanta, traça o perfil de equilíbrio dos
 * rios das saídas para as nascentes, escava o relevo até ele onde ele é mais baixo, derruba as encostas até o talude, e
 * refaz a rede de água sobre o chão escavado.
 */
export function erodeRelief(grid: ReliefGrid, options: ErosionOptions): ErodedRelief {
    const { ground } = grid;
    const base = new Float64Array(ground.length).fill(options.rain * grid.cell * grid.cell);
    const first = fillLevels(grid, ground, options.seaLevel, options.minSlope);
    const r1 = steepestReceivers(grid, ground, options.seaLevel, first.level);
    const f1 = accumulate(grid, r1, base);
    const profile = equilibriumProfile(grid, r1, first.level, f1.flow, options.law);
    let bed = new Float64Array(ground.length);
    for (let i = 0; i < bed.length; i++) bed[i] = Math.min(ground[i]!, profile.bed[i]!);
    let next = new Float64Array(bed.length);
    let talus = 0;
    for (;;) {
        talus++;
        const changed = talusPass(grid, options.talus, bed, next);
        [bed, next] = [next, bed];
        if (changed === 0) break;
    }
    const second = fillLevels(grid, bed, options.seaLevel, options.minSlope);
    const receiver = steepestReceivers(grid, bed, options.seaLevel, second.level);
    const f2 = accumulate(grid, receiver, base);
    return {
        bed,
        level: second.level,
        receiver,
        flow: f2.flow,
        passes: [first.passes, f1.passes, profile.passes, talus, second.passes, f2.passes],
    };
}
