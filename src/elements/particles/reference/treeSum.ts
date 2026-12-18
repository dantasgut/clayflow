// Referência em CPU, em 64 bits, da soma da força elétrica por árvore (spec 047, T096; os programas
// `pair_tree_moments.wgsl` e `pair_tree_force.wgsl`), na mesma representação: os momentos de um conjunto de cargas (a
// carga total, o dipolo e o quadrupolo sem traço, em torno do centro da caixa do conjunto), o campo que eles dão num
// ponto de fora, e o critério de abertura (o lado da caixa sobre a distância ao centro contra o ângulo de abertura).
// A soma direta, par a par, é a verdade contra a qual o erro da árvore é medido.

/** Os momentos de um conjunto de cargas em torno de `center`. */
export interface TreeMoments {
    readonly center: readonly [number, number, number];
    /** O maior lado da caixa do conjunto. */
    readonly size: number;
    readonly charge: number;
    readonly dipole: readonly [number, number, number];
    /** O quadrupolo sem traço, Σ q·(3·dᵢ·dⱼ − d²·δᵢⱼ): xx, yy, zz, xy, xz, yz. */
    readonly quadrupole: readonly [number, number, number, number, number, number];
}

/** Os momentos das cargas `items` (índices) em torno do centro da caixa delas. */
export function treeMoments(
    positions: ArrayLike<number>,
    charges: ArrayLike<number>,
    items: readonly number[],
): TreeMoments {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const i of items)
        for (let k = 0; k < 3; k++) {
            min[k] = Math.min(min[k]!, positions[3 * i + k]!);
            max[k] = Math.max(max[k]!, positions[3 * i + k]!);
        }
    const center: [number, number, number] = [
        (min[0]! + max[0]!) / 2,
        (min[1]! + max[1]!) / 2,
        (min[2]! + max[2]!) / 2,
    ];
    let charge = 0;
    const dipole: [number, number, number] = [0, 0, 0];
    const quad: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
    for (const i of items) {
        const q = charges[i]!;
        const d = [0, 1, 2].map((k) => positions[3 * i + k]! - center[k]!);
        const d2 = d[0]! * d[0]! + d[1]! * d[1]! + d[2]! * d[2]!;
        charge += q;
        for (let k = 0; k < 3; k++) {
            dipole[k]! += q * d[k]!;
            quad[k]! += q * (3 * d[k]! * d[k]! - d2);
        }
        quad[3] += q * 3 * d[0]! * d[1]!;
        quad[4] += q * 3 * d[0]! * d[2]!;
        quad[5] += q * 3 * d[1]! * d[2]!;
    }
    return {
        center,
        size: Math.max(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!),
        charge,
        dipole,
        quadrupole: quad,
    };
}

/** O campo elétrico (por unidade da constante de Coulomb) dos momentos `m` no ponto `at`, e o potencial. */
export function momentField(
    m: TreeMoments,
    at: readonly number[],
): { field: [number, number, number]; potential: number } {
    const r = [at[0]! - m.center[0], at[1]! - m.center[1], at[2]! - m.center[2]];
    const d2 = r[0]! * r[0]! + r[1]! * r[1]! + r[2]! * r[2]!;
    const d = Math.sqrt(d2);
    const d3 = d2 * d;
    const d5 = d3 * d2;
    const d7 = d5 * d2;
    const pr = m.dipole[0] * r[0]! + m.dipole[1] * r[1]! + m.dipole[2] * r[2]!;
    const [xx, yy, zz, xy, xz, yz] = m.quadrupole;
    const qr = [
        xx * r[0]! + xy * r[1]! + xz * r[2]!,
        xy * r[0]! + yy * r[1]! + yz * r[2]!,
        xz * r[0]! + yz * r[1]! + zz * r[2]!,
    ];
    const rqr = r[0]! * qr[0]! + r[1]! * qr[1]! + r[2]! * qr[2]!;
    const field: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 3; k++)
        field[k] =
            (m.charge * r[k]!) / d3
            + (3 * pr * r[k]!) / d5
            - m.dipole[k]! / d3
            - qr[k]! / d5
            + (2.5 * rqr * r[k]!) / d7;
    return { field, potential: m.charge / d + pr / d3 + (0.5 * rqr) / d5 };
}

/** O conjunto é aberto (visto de `at`, com o ângulo de abertura `theta`): perto demais para valer pelos momentos. */
export function treeOpens(m: TreeMoments, at: readonly number[], theta: number): boolean {
    const r = [at[0]! - m.center[0], at[1]! - m.center[1], at[2]! - m.center[2]];
    return m.size > theta * Math.sqrt(r[0]! * r[0]! + r[1]! * r[1]! + r[2]! * r[2]!);
}

/** O campo (por unidade da constante de Coulomb) em cada carga pela soma direta de todas as outras. */
export function directField(
    positions: ArrayLike<number>,
    charges: ArrayLike<number>,
): Float64Array {
    const n = charges.length;
    const field = new Float64Array(3 * n);
    for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
            const r = [0, 1, 2].map((k) => positions[3 * i + k]! - positions[3 * j + k]!);
            const d2 = r[0]! * r[0]! + r[1]! * r[1]! + r[2]! * r[2]!;
            const inv = 1 / (d2 * Math.sqrt(d2));
            for (let k = 0; k < 3; k++) {
                field[3 * i + k]! += charges[j]! * r[k]! * inv;
                field[3 * j + k]! -= charges[i]! * r[k]! * inv;
            }
        }
    return field;
}

/**
 * O campo em cada carga pela árvore: os conjuntos partidos ao meio pelo maior lado da caixa até `leaf` cargas; o
 * conjunto que não é aberto vale pelos momentos, a folha aberta pela soma direta. Devolve o campo e a média de nós
 * visitados por carga.
 */
export function treeField(
    positions: ArrayLike<number>,
    charges: ArrayLike<number>,
    theta: number,
    leaf = 8,
): { field: Float64Array; visited: number } {
    interface Node {
        readonly moments: TreeMoments;
        readonly items: readonly number[];
        readonly children: readonly Node[];
    }
    const build = (items: readonly number[]): Node => {
        const moments = treeMoments(positions, charges, items);
        if (items.length <= leaf) return { moments, items, children: [] };
        let axis = 0;
        let widest = -1;
        for (let k = 0; k < 3; k++) {
            let lo = Infinity;
            let hi = -Infinity;
            for (const i of items) {
                lo = Math.min(lo, positions[3 * i + k]!);
                hi = Math.max(hi, positions[3 * i + k]!);
            }
            if (hi - lo > widest) {
                widest = hi - lo;
                axis = k;
            }
        }
        const sorted = [...items].sort(
            (x, y) => positions[3 * x + axis]! - positions[3 * y + axis]!,
        );
        const half = sorted.length >> 1;
        return {
            moments,
            items,
            children: [build(sorted.slice(0, half)), build(sorted.slice(half))],
        };
    };
    const n = charges.length;
    const root = build(Array.from({ length: n }, (_, i) => i));
    const field = new Float64Array(3 * n);
    let visited = 0;
    for (let i = 0; i < n; i++) {
        const at = [positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!];
        const stack = [root];
        while (stack.length > 0) {
            const node = stack.pop()!;
            visited++;
            if (!treeOpens(node.moments, at, theta)) {
                const far = momentField(node.moments, at).field;
                for (let k = 0; k < 3; k++) field[3 * i + k]! += far[k]!;
            } else if (node.children.length > 0) stack.push(...node.children);
            else
                for (const j of node.items) {
                    if (j === i) continue;
                    const r = [0, 1, 2].map((k) => at[k]! - positions[3 * j + k]!);
                    const d2 = r[0]! * r[0]! + r[1]! * r[1]! + r[2]! * r[2]!;
                    const inv = charges[j]! / (d2 * Math.sqrt(d2));
                    for (let k = 0; k < 3; k++) field[3 * i + k]! += r[k]! * inv;
                }
        }
    }
    return { field, visited: visited / n };
}

/** A função erro complementar (Abramowitz e Stegun 7.1.26: erro absoluto abaixo de 1,5·10⁻⁷). */
function erfc(x: number): number {
    const t = 1 / (1 + 0.3275911 * x);
    const poly =
        t
        * (0.254829592
            + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    return poly * Math.exp(-x * x);
}

/**
 * O campo (por unidade da constante de Coulomb) em cada carga de uma caixa cúbica periódica de lado `side`, pela soma
 * de Ewald (a rede infinita de imagens, com o contorno condutor): a parte de curto alcance pela imagem mais próxima
 * até meio lado, a de longo alcance no espaço recíproco até `kmax` por eixo. `group[i]` é o grupo da carga (a
 * molécula): as do mesmo grupo não interagem. A verdade contra a qual a soma pelas imagens vizinhas é medida (T094).
 */
export function ewaldField(
    positions: ArrayLike<number>,
    charges: ArrayLike<number>,
    side: number,
    group: ArrayLike<number>,
    kmax = 9,
): Float64Array {
    const n = charges.length;
    const alpha = 6.4 / side;
    const field = new Float64Array(3 * n);
    const cutoff2 = (side / 2) ** 2;
    const twoOverRootPi = 2 / Math.sqrt(Math.PI);
    for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
            const r = [0, 1, 2].map((k) => {
                const d = positions[3 * i + k]! - positions[3 * j + k]!;
                return d - side * Math.round(d / side);
            });
            const d2 = r[0]! * r[0]! + r[1]! * r[1]! + r[2]! * r[2]!;
            const d = Math.sqrt(d2);
            const gauss = (twoOverRootPi * alpha * Math.exp(-alpha * alpha * d2)) / d2;
            let scale: number;
            if (group[i] === group[j]) {
                // O par do mesmo grupo: tira a parte dele que a soma recíproca traz.
                scale = -((1 - erfc(alpha * d)) / (d2 * d) - gauss);
            } else if (d2 < cutoff2) scale = erfc(alpha * d) / (d2 * d) + gauss;
            else continue;
            for (let k = 0; k < 3; k++) {
                field[3 * i + k]! += charges[j]! * scale * r[k]!;
                field[3 * j + k]! -= charges[i]! * scale * r[k]!;
            }
        }
    const unit = (2 * Math.PI) / side;
    const volume = side ** 3;
    for (let kx = -kmax; kx <= kmax; kx++)
        for (let ky = -kmax; ky <= kmax; ky++)
            for (let kz = -kmax; kz <= kmax; kz++) {
                const m2 = kx * kx + ky * ky + kz * kz;
                if (m2 === 0 || m2 > kmax * kmax) continue;
                const k = [kx * unit, ky * unit, kz * unit];
                const k2 = m2 * unit * unit;
                let cos = 0;
                let sin = 0;
                for (let j = 0; j < n; j++) {
                    const phase =
                        k[0]! * positions[3 * j]!
                        + k[1]! * positions[3 * j + 1]!
                        + k[2]! * positions[3 * j + 2]!;
                    cos += charges[j]! * Math.cos(phase);
                    sin += charges[j]! * Math.sin(phase);
                }
                const weight =
                    ((4 * Math.PI) / volume) * (Math.exp(-k2 / (4 * alpha * alpha)) / k2);
                for (let i = 0; i < n; i++) {
                    const phase =
                        k[0]! * positions[3 * i]!
                        + k[1]! * positions[3 * i + 1]!
                        + k[2]! * positions[3 * i + 2]!;
                    const amount = weight * (Math.sin(phase) * cos - Math.cos(phase) * sin);
                    for (let c = 0; c < 3; c++) field[3 * i + c]! += amount * k[c]!;
                }
            }
    return field;
}
