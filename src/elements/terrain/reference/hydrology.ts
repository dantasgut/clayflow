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
