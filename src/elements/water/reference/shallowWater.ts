// Referência em precisão dupla das águas rasas (spec 050, fase F): o mesmo esquema dos kernels da GPU, e as soluções
// conhecidas contra as quais ele é conferido — o rompimento de barragem sobre fundo seco (Ritter, 1892) e sobre fundo
// molhado (Stoker, 1957) e o lago em repouso.
//
// O esquema (Chentanez & Müller, "Real-time Simulation of Large Bodies of Water with Small Scale Details", 2010, com a
// escala das saídas de Mei, Decaudin & Hu, 2007): grade deslocada — a profundidade `h` no centro da célula, a
// velocidade nas faces —; por passo, (1) a velocidade é levada pelo escoamento na forma que conserva o momento
// (Stelling & Duinmeijer, "A staggered conservative scheme for every Froude number in rapidly varied shallow water
// flows", 2003), (2) a profundidade
// anda pelos fluxos das faces com a profundidade de quem está a montante, as saídas de cada célula reduzidas na mesma
// proporção quando levariam mais água do que ela tem (a profundidade nunca fica negativa e a massa se conserva), (3) a
// velocidade ganha o desnível da superfície, e (4) é limitada. A face entre uma célula seca e uma molhada cuja superfície
// está abaixo do chão da seca não deixa passar (a água parada sobre fundo irregular não se move).

/** A gravidade (m/s²). */
export const GRAVITY = 9.80665;

/** Abaixo desta profundidade (m) a célula é seca. */
export const DRY = 1e-4;

/** Um campo de águas rasas: `nx` × `nz` células de lado `cell` (m). */
export interface ShallowField {
    readonly nx: number;
    readonly nz: number;
    readonly cell: number;
    /** O chão (m), por célula. */
    readonly bed: Float64Array;
    /** A profundidade (m), por célula. */
    h: Float64Array;
    /** A velocidade em x nas faces entre (i − 1, j) e (i, j): (nx + 1) × nz; as das bordas valem zero (parede). */
    u: Float64Array;
    /** A velocidade em z nas faces entre (i, j − 1) e (i, j): nx × (nz + 1). */
    w: Float64Array;
}

/** Um campo em repouso sobre o chão `bed`, com a profundidade `depth` por célula. */
export function shallowField(
    nx: number,
    nz: number,
    cell: number,
    bed: (i: number, j: number) => number,
    depth: (i: number, j: number) => number,
): ShallowField {
    const field: ShallowField = {
        nx,
        nz,
        cell,
        bed: new Float64Array(nx * nz),
        h: new Float64Array(nx * nz),
        u: new Float64Array((nx + 1) * nz),
        w: new Float64Array(nx * (nz + 1)),
    };
    for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++) {
            field.bed[j * nx + i] = bed(i, j);
            field.h[j * nx + i] = Math.max(0, depth(i, j));
        }
    return field;
}

/** O maior passo estável (m/s): a onda mais rápida não atravessa meia célula. */
export function shallowStableStep(f: ShallowField): number {
    let fastest = 1e-9;
    for (let k = 0; k < f.h.length; k++) fastest = Math.max(fastest, Math.sqrt(GRAVITY * f.h[k]!));
    for (const v of f.u) fastest = Math.max(fastest, Math.abs(v));
    for (const v of f.w) fastest = Math.max(fastest, Math.abs(v));
    return (0.25 * f.cell) / fastest;
}

const clampIndex = (v: number, n: number): number => Math.min(n - 1, Math.max(0, v));

/** Um passo de `dt` segundos. */
export function shallowStep(f: ShallowField, dt: number): void {
    const { nx, nz, cell } = f;
    const [un, wn] = [(nx + 1) * nz, nx * (nz + 1)];
    // (1) A velocidade levada pelo escoamento, na forma que conserva o momento (Stelling & Duinmeijer, 2003): com os
    // fluxos das faces (a profundidade a montante), o transporte de cada face é a diferença do momento que entra e do
    // que sai, dividida pela profundidade na face — os saltos (a frente de um rompimento) andam na velocidade certa.
    const qx = new Float64Array(un);
    const qz = new Float64Array(wn);
    for (let j = 0; j < nz; j++)
        for (let i = 1; i < nx; i++) {
            const v = f.u[j * (nx + 1) + i]!;
            qx[j * (nx + 1) + i] = v * (v > 0 ? f.h[j * nx + i - 1]! : f.h[j * nx + i]!);
        }
    for (let j = 1; j < nz; j++)
        for (let i = 0; i < nx; i++) {
            const v = f.w[j * nx + i]!;
            qz[j * nx + i] = v * (v > 0 ? f.h[(j - 1) * nx + i]! : f.h[j * nx + i]!);
        }
    const uAt = (i: number, j: number): number =>
        f.u[clampIndex(j, nz) * (nx + 1) + Math.min(nx, Math.max(0, i))]!;
    const wAt = (i: number, j: number): number =>
        f.w[Math.min(nz, Math.max(0, j)) * nx + clampIndex(i, nx)]!;
    const qxAt = (i: number, j: number): number =>
        j < 0 || j >= nz ? 0 : qx[j * (nx + 1) + Math.min(nx, Math.max(0, i))]!;
    const qzAt = (i: number, j: number): number =>
        i < 0 || i >= nx ? 0 : qz[Math.min(nz, Math.max(0, j)) * nx + i]!;
    const u1 = new Float64Array(un);
    const w1 = new Float64Array(wn);
    for (let j = 0; j < nz; j++)
        for (let i = 1; i < nx; i++) {
            const k = j * (nx + 1) + i;
            const depth = 0.5 * (f.h[j * nx + i - 1]! + f.h[j * nx + i]!);
            u1[k] = f.u[k]!;
            if (depth <= DRY) continue;
            // Ao longo de x: os fluxos nos centros das duas células da face, com a velocidade a montante de cada um.
            const [left, right] = [
                0.5 * (qxAt(i - 1, j) + qxAt(i, j)),
                0.5 * (qxAt(i, j) + qxAt(i + 1, j)),
            ];
            const along =
                right * (right >= 0 ? uAt(i, j) : uAt(i + 1, j))
                - left * (left >= 0 ? uAt(i - 1, j) : uAt(i, j))
                - f.u[k]! * (right - left);
            // Através (z): os fluxos de z nos dois cantos da face.
            const [low, high] = [
                0.5 * (qzAt(i - 1, j) + qzAt(i, j)),
                0.5 * (qzAt(i - 1, j + 1) + qzAt(i, j + 1)),
            ];
            const across =
                high * (high >= 0 ? uAt(i, j) : uAt(i, j + 1))
                - low * (low >= 0 ? uAt(i, j - 1) : uAt(i, j))
                - f.u[k]! * (high - low);
            u1[k] = f.u[k]! - (dt / (cell * depth)) * (along + across);
        }
    for (let j = 1; j < nz; j++)
        for (let i = 0; i < nx; i++) {
            const k = j * nx + i;
            const depth = 0.5 * (f.h[(j - 1) * nx + i]! + f.h[j * nx + i]!);
            w1[k] = f.w[k]!;
            if (depth <= DRY) continue;
            const [low, high] = [
                0.5 * (qzAt(i, j - 1) + qzAt(i, j)),
                0.5 * (qzAt(i, j) + qzAt(i, j + 1)),
            ];
            const along =
                high * (high >= 0 ? wAt(i, j) : wAt(i, j + 1))
                - low * (low >= 0 ? wAt(i, j - 1) : wAt(i, j))
                - f.w[k]! * (high - low);
            const [left, right] = [
                0.5 * (qxAt(i, j - 1) + qxAt(i, j)),
                0.5 * (qxAt(i + 1, j - 1) + qxAt(i + 1, j)),
            ];
            const across =
                right * (right >= 0 ? wAt(i, j) : wAt(i + 1, j))
                - left * (left >= 0 ? wAt(i - 1, j) : wAt(i, j))
                - f.w[k]! * (right - left);
            w1[k] = f.w[k]! - (dt / (cell * depth)) * (along + across);
        }
    // (2) Os fluxos das faces (m²/s) com a profundidade a montante, e a escala das saídas de cada célula.
    const fu = new Float64Array(un);
    const fw = new Float64Array(wn);
    for (let j = 0; j < nz; j++)
        for (let i = 1; i < nx; i++) {
            const v = u1[j * (nx + 1) + i]!;
            fu[j * (nx + 1) + i] = v * (v > 0 ? f.h[j * nx + i - 1]! : f.h[j * nx + i]!);
        }
    for (let j = 1; j < nz; j++)
        for (let i = 0; i < nx; i++) {
            const v = w1[j * nx + i]!;
            fw[j * nx + i] = v * (v > 0 ? f.h[(j - 1) * nx + i]! : f.h[j * nx + i]!);
        }
    const keep = new Float64Array(nx * nz);
    for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++) {
            const out =
                Math.max(0, -fu[j * (nx + 1) + i]!)
                + Math.max(0, fu[j * (nx + 1) + i + 1]!)
                + Math.max(0, -fw[j * nx + i]!)
                + Math.max(0, fw[(j + 1) * nx + i]!);
            const have = (f.h[j * nx + i]! * cell) / dt;
            keep[j * nx + i] = out > have ? have / out : 1;
        }
    for (let j = 0; j < nz; j++)
        for (let i = 1; i < nx; i++) {
            const k = j * (nx + 1) + i;
            fu[k] = fu[k]! * (fu[k]! > 0 ? keep[j * nx + i - 1]! : keep[j * nx + i]!);
        }
    for (let j = 1; j < nz; j++)
        for (let i = 0; i < nx; i++) {
            const k = j * nx + i;
            fw[k] = fw[k]! * (fw[k]! > 0 ? keep[(j - 1) * nx + i]! : keep[j * nx + i]!);
        }
    const h1 = new Float64Array(nx * nz);
    for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++) {
            const net =
                fu[j * (nx + 1) + i]!
                - fu[j * (nx + 1) + i + 1]!
                + fw[j * nx + i]!
                - fw[(j + 1) * nx + i]!;
            h1[j * nx + i] = Math.max(0, f.h[j * nx + i]! + (dt / cell) * net);
        }
    // (3) O desnível da superfície acelera a água; a face entre uma célula seca e uma molhada abaixo do chão dela
    // não deixa passar; na queda livre, a velocidade crítica. (4) O limite da velocidade.
    const limit = (0.5 * cell) / dt;
    const surface = (k: number): number => f.bed[k]! + h1[k]!;
    const face = (v: number, a: number, b: number): number => {
        const [dryA, dryB] = [h1[a]! <= DRY, h1[b]! <= DRY];
        if (dryA && dryB) return 0;
        if (dryA && surface(b) <= f.bed[a]!) return 0;
        if (dryB && surface(a) <= f.bed[b]!) return 0;
        let next = v - ((GRAVITY * dt) / cell) * (surface(b) - surface(a));
        // A queda livre (spec 050, US6): a superfície de um lado abaixo do chão do outro — a água do alto sai pela
        // borda na velocidade crítica, √(g h).
        if (!dryA && surface(b) < f.bed[a]!) next = Math.sqrt(GRAVITY * h1[a]!);
        else if (!dryB && surface(a) < f.bed[b]!) next = -Math.sqrt(GRAVITY * h1[b]!);
        return Math.min(limit, Math.max(-limit, next));
    };
    for (let j = 0; j < nz; j++)
        for (let i = 1; i < nx; i++)
            u1[j * (nx + 1) + i] = face(u1[j * (nx + 1) + i]!, j * nx + i - 1, j * nx + i);
    for (let j = 1; j < nz; j++)
        for (let i = 0; i < nx; i++)
            w1[j * nx + i] = face(w1[j * nx + i]!, (j - 1) * nx + i, j * nx + i);
    f.h = h1;
    f.u = u1;
    f.w = w1;
}

/** Avança `seconds` em passos estáveis (o último encurtado para fechar o tempo). Devolve os passos dados. */
export function shallowAdvance(f: ShallowField, seconds: number, maxStep = Infinity): number {
    let [t, steps] = [0, 0];
    while (t < seconds - 1e-12) {
        const dt = Math.min(maxStep, shallowStableStep(f), seconds - t);
        shallowStep(f, dt);
        t += dt;
        steps++;
    }
    return steps;
}

/** O volume de água (m³). */
export function shallowVolume(f: ShallowField): number {
    let sum = 0;
    for (const v of f.h) sum += v;
    return sum * f.cell * f.cell;
}

/**
 * Ritter: a barragem em x = 0 com água de profundidade `h0` à esquerda e fundo seco à direita, `t` segundos depois de
 * romper. Devolve a profundidade e a velocidade em `x`.
 */
export function ritter(h0: number, x: number, t: number): { h: number; u: number } {
    const c0 = Math.sqrt(GRAVITY * h0);
    if (t <= 0) return { h: x < 0 ? h0 : 0, u: 0 };
    if (x <= -c0 * t) return { h: h0, u: 0 };
    if (x >= 2 * c0 * t) return { h: 0, u: 0 };
    const c = (2 * c0 - x / t) / 3;
    return { h: (c * c) / GRAVITY, u: (2 * (c0 + x / t)) / 3 };
}

/**
 * Stoker: a barragem em x = 0 com `hl` à esquerda e `hr` (0 < hr < hl) à direita, `t` segundos depois de romper — a
 * rarefação, o patamar de profundidade `hm` e velocidade `um`, e o choque de velocidade `s`.
 */
export function stoker(
    hl: number,
    hr: number,
): { hm: number; um: number; s: number; at: (x: number, t: number) => { h: number; u: number } } {
    const [cl, cr] = [Math.sqrt(GRAVITY * hl), Math.sqrt(GRAVITY * hr)];
    // O patamar: a velocidade pela rarefação (2(cl − cm)) igual à do choque (Rankine–Hugoniot).
    const gap = (hm: number): number => {
        const cm = Math.sqrt(GRAVITY * hm);
        const shock = (hm - hr) * Math.sqrt((GRAVITY * (hm + hr)) / (2 * hm * hr));
        return 2 * (cl - cm) - shock;
    };
    let [lo, hi] = [hr, hl];
    for (let k = 0; k < 200; k++) {
        const mid = 0.5 * (lo + hi);
        if (gap(mid) > 0) lo = mid;
        else hi = mid;
    }
    const hm = 0.5 * (lo + hi);
    const cm = Math.sqrt(GRAVITY * hm);
    const um = 2 * (cl - cm);
    const s = (hm * um) / (hm - hr);
    void cr;
    return {
        hm,
        um,
        s,
        at: (x, t) => {
            if (t <= 0) return { h: x < 0 ? hl : hr, u: 0 };
            if (x <= -cl * t) return { h: hl, u: 0 };
            if (x <= (um - cm) * t) {
                const c = (2 * cl - x / t) / 3;
                return { h: (c * c) / GRAVITY, u: (2 * (cl + x / t)) / 3 };
            }
            if (x <= s * t) return { h: hm, u: um };
            return { h: hr, u: 0 };
        },
    };
}
