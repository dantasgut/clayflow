// Referência em precisão dupla da transformada rápida de Fourier (spec 050, fase D): a mesma conta do kernel `Fft` da
// GPU — a transformada inversa sem normalização, x[n] = Σ X[k] e^(+2πi k n / N), por borboletas de raiz 2 sobre a
// entrada em ordem de bits invertidos.

/** Um vetor complexo: partes reais e imaginárias intercaladas (re, im, re, im…). */
export type Complex = Float64Array;

/** `i` com os `bits` bits de baixo em ordem invertida. */
export function reverseBits(i: number, bits: number): number {
    let out = 0;
    for (let b = 0; b < bits; b++) out |= ((i >> b) & 1) << (bits - 1 - b);
    return out;
}

/**
 * A transformada inversa de `input` (N complexos, N potência de 2), sem normalização: saída[n] = Σ entrada[k]
 * e^(+2πi k n / N).
 */
export function inverseFft(input: Complex): Complex {
    const n = input.length / 2;
    const bits = Math.round(Math.log2(n));
    if (1 << bits !== n) throw new RangeError(`inverseFft: ${n} não é potência de 2.`);
    const x = new Float64Array(2 * n);
    for (let i = 0; i < n; i++) {
        const r = reverseBits(i, bits);
        x[2 * r] = input[2 * i]!;
        x[2 * r + 1] = input[2 * i + 1]!;
    }
    for (let s = 0; s < bits; s++) {
        const half = 1 << s;
        const m = half * 2;
        for (let i = 0; i < n / 2; i++) {
            const j = i % half;
            const a = Math.floor(i / half) * m + j;
            const b = a + half;
            const angle = (2 * Math.PI * j) / m;
            const [wr, wi] = [Math.cos(angle), Math.sin(angle)];
            const [tr, ti] = [
                wr * x[2 * b]! - wi * x[2 * b + 1]!,
                wr * x[2 * b + 1]! + wi * x[2 * b]!,
            ];
            const [ar, ai] = [x[2 * a]!, x[2 * a + 1]!];
            x[2 * a] = ar + tr;
            x[2 * a + 1] = ai + ti;
            x[2 * b] = ar - tr;
            x[2 * b + 1] = ai - ti;
        }
    }
    return x;
}

/** A transformada inversa em duas dimensões de um campo N × N (linhas e depois colunas), sem normalização. */
export function inverseFft2(input: Complex, n: number): Complex {
    const out = new Float64Array(input);
    const line = new Float64Array(2 * n);
    for (let y = 0; y < n; y++) {
        line.set(out.subarray(2 * y * n, 2 * (y + 1) * n));
        out.set(inverseFft(line), 2 * y * n);
    }
    for (let x = 0; x < n; x++) {
        for (let y = 0; y < n; y++) {
            line[2 * y] = out[2 * (y * n + x)]!;
            line[2 * y + 1] = out[2 * (y * n + x) + 1]!;
        }
        const column = inverseFft(line);
        for (let y = 0; y < n; y++) {
            out[2 * (y * n + x)] = column[2 * y]!;
            out[2 * (y * n + x) + 1] = column[2 * y + 1]!;
        }
    }
    return out;
}
