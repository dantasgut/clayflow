// Inteiros de 64 bits em dois `u32` (spec 044, R4 revisto): a precisão estendida das contas por quadro que precisam da
// posição absoluta inteira — a célula da câmera numa grade do mundo (as cascatas e o cache da luz rebatida) e no plano
// da luz (as páginas da sombra). Só operações inteiras: a soma, o deslocamento e o produto de inteiros são exatos no
// WGSL (o estouro dá a volta), e nenhum compilador os reassocia — ao contrário das somas exatas de Knuth e de Dekker em
// ponto flutuante, que as otimizações rápidas desfazem. Um f32 entra pelos bits dele (`bitcast`), sem conta em ponto
// flutuante.
// Um valor é `vec2u(lo, hi)` em complemento de dois. As posições ficam em ponto fixo de passo `2^-WI_FRAC` m.

/** Bits da fração do ponto fixo das posições: passo de 2⁻²⁴ m (60 nm); cabe até ~5·10¹¹ m em 63 bits. */
const WI_FRAC: u32 = 24u;

fn wi_from_i32(x: i32) -> vec2u {
    // A palavra alta é o sinal estendido (o deslocamento aritmético).
    return vec2u(bitcast<u32>(x), bitcast<u32>(x >> 31u));
}

fn wi_add(a: vec2u, b: vec2u) -> vec2u {
    let lo = a.x + b.x;
    return vec2u(lo, a.y + b.y + select(0u, 1u, lo < a.x));
}

fn wi_neg(a: vec2u) -> vec2u {
    return wi_add(~a, vec2u(1u, 0u));
}

fn wi_sub(a: vec2u, b: vec2u) -> vec2u {
    return wi_add(a, wi_neg(b));
}

fn wi_negative(a: vec2u) -> bool {
    return (a.y & 0x80000000u) != 0u;
}

fn wi_abs(a: vec2u) -> vec2u {
    return select(a, wi_neg(a), wi_negative(a));
}

/** `a · 2ⁿ` (os bits que passam de 64 se perdem). */
fn wi_shl(a: vec2u, n: u32) -> vec2u {
    if (n == 0u) { return a; }
    if (n >= 64u) { return vec2u(0u); }
    if (n >= 32u) { return vec2u(0u, a.x << (n - 32u)); }
    return vec2u(a.x << n, (a.y << n) | (a.x >> (32u - n)));
}

/** `floor(a / 2ⁿ)` (o deslocamento aritmético). */
fn wi_sar(a: vec2u, n: u32) -> vec2u {
    if (n == 0u) { return a; }
    let hi = bitcast<i32>(a.y);
    let fill = bitcast<u32>(hi >> 31u);
    if (n >= 64u) { return vec2u(fill, fill); }
    if (n >= 32u) { return vec2u(bitcast<u32>(hi >> (n - 32u)), fill); }
    return vec2u((a.x >> n) | (a.y << (32u - n)), bitcast<u32>(hi >> n));
}

/** Um f32 pelos bits: `|x| = mantissa · 2^exponent` (a mantissa com o bit implícito, até 24 bits). */
struct WiFloat {
    mantissa: u32,
    exponent: i32,
    negative: bool,
}

fn wi_float(x: f32) -> WiFloat {
    let b = bitcast<u32>(x);
    let e = (b >> 23u) & 0xFFu;
    let m = b & 0x7FFFFFu;
    let negative = (b >> 31u) != 0u;
    if (e == 0u) { return WiFloat(m, -149, negative); }
    return WiFloat(m | 0x800000u, i32(e) - 150, negative);
}

/** `round(x · 2^frac)` (meio para longe do zero), pelos bits de `x`. */
fn wi_fixed(x: f32, frac: u32) -> vec2u {
    let d = wi_float(x);
    let s = d.exponent + i32(frac);
    var r = vec2u(0u);
    if (s >= 0) {
        r = wi_shl(vec2u(d.mantissa, 0u), u32(s));
    } else if (s >= -24) {
        let k = u32(-s);
        r = vec2u((d.mantissa + (1u << (k - 1u))) >> k, 0u);
    }
    return select(r, wi_neg(r), d.negative);
}

/** A posição em duas partes (bloco, parte local) em ponto fixo: `bloco · S + local` exato, passo `2^-WI_FRAC` m. */
fn wi_position(block: i32, local: f32) -> vec2u {
    return wi_add(wi_shl(wi_from_i32(block), 10u + WI_FRAC), wi_fixed(local, WI_FRAC));
}

/** A palavra `k` de um inteiro de 128 bits (0 além da quarta). */
fn wi_word(w: array<u32, 4>, k: u32) -> u32 {
    if (k >= 4u) { return 0u; }
    return w[k];
}

/**
 * `round(a · r)` (meio para longe do zero) no mesmo ponto fixo de `a`, com `r` um f32 qualquer: o produto exato de
 * `|a|` pela mantissa de `r` (até 88 bits, em fatias de 16 bits) deslocado pelo expoente.
 */
fn wi_mul_f32(a: vec2u, r: f32) -> vec2u {
    let d = wi_float(r);
    let m = wi_abs(a);
    let al = array<u32, 4>(m.x & 0xFFFFu, m.x >> 16u, m.y & 0xFFFFu, m.y >> 16u);
    let bl = array<u32, 2>(d.mantissa & 0xFFFFu, d.mantissa >> 16u);
    // O produto em fatias de 16 bits: cada passo soma no máximo (2¹⁶−1)² + 2·(2¹⁶−1) = 2³² − 1, sem estouro.
    var p = array<u32, 8>(0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u);
    for (var j = 0u; j < 2u; j++) {
        var carry = 0u;
        for (var i = 0u; i < 4u; i++) {
            let t = al[i] * bl[j] + p[i + j] + carry;
            p[i + j] = t & 0xFFFFu;
            carry = t >> 16u;
        }
        p[j + 4u] = carry;
    }
    var w = array<u32, 4>(p[0] | (p[1] << 16u), p[2] | (p[3] << 16u), p[4] | (p[5] << 16u), 0u);
    var out = vec2u(0u);
    if (d.exponent >= 0) {
        out = wi_shl(vec2u(w[0], w[1]), u32(d.exponent));
    } else {
        let s = u32(-d.exponent);
        if (s < 96u) {
            // Meio passo para arredondar: soma o bit `s − 1` com o vai-um pelas palavras.
            let h = s - 1u;
            var add = 1u << (h % 32u);
            for (var k = h / 32u; k < 4u; k++) {
                let before = w[k];
                w[k] = before + add;
                if (w[k] >= before) { break; }
                add = 1u;
            }
            let q = s / 32u;
            let b = s % 32u;
            let w0 = wi_word(w, q);
            let w1 = wi_word(w, q + 1u);
            let w2 = wi_word(w, q + 2u);
            if (b == 0u) {
                out = vec2u(w0, w1);
            } else {
                out = vec2u((w0 >> b) | (w1 << (32u - b)), (w1 >> b) | (w2 << (32u - b)));
            }
        }
    }
    return select(out, wi_neg(out), wi_negative(a) != d.negative);
}

/** `floor(a / m)` e o resto, com `a ≥ 0` e `0 < m < 2²⁴`: a divisão longa em fatias de 8 bits (o resto deslocado cabe em 32). */
fn wi_udiv24(a: vec2u, m: u32) -> vec3u {
    var rem = 0u;
    var q = vec2u(0u);
    for (var i = 0u; i < 8u; i++) {
        let shift = 56u - 8u * i;
        let byte = select((a.x >> shift) & 0xFFu, (a.y >> (shift - 32u)) & 0xFFu, shift >= 32u);
        let cur = (rem << 8u) | byte;
        let digit = cur / m;
        rem = cur - digit * m;
        q = vec2u((q.x << 8u) | digit, (q.y << 8u) | (q.x >> 24u));
    }
    return vec3u(q, rem);
}

/** `a = quociente · m + resto`, `0 ≤ resto < m` (a divisão pelo piso, também para `a` negativo). */
struct WiDivision {
    quotient: vec2u,
    remainder: u32,
}

fn wi_floor_div24(a: vec2u, m: u32) -> WiDivision {
    if (!wi_negative(a)) {
        let r = wi_udiv24(a, m);
        return WiDivision(r.xy, r.z);
    }
    let r = wi_udiv24(wi_neg(a), m);
    if (r.z == 0u) { return WiDivision(wi_neg(r.xy), 0u); }
    return WiDivision(wi_neg(wi_add(r.xy, vec2u(1u, 0u))), m - r.z);
}

/** O valor em metros (o ponto fixo de volta a f32, arredondado): só para os números pequenos. */
fn wi_to_f32(a: vec2u) -> f32 {
    let m = wi_abs(a);
    let v = f32(m.y) * 4294967296.0 + f32(m.x);
    return ldexp(select(v, -v, wi_negative(a)), -i32(WI_FRAC));
}

/** A célula de lado `size` (m, > 0) que contém o ponto `a` (ponto fixo): `a = index · size + rest`, `0 ≤ rest < size`. */
struct WiCell {
    index: i32,
    rest: f32,
}

/**
 * A célula exata de `a` numa grade de lado `size` presa à origem do mundo: o lado é `M · 2^E` (os bits dele), e a
 * divisão é a de `a` pelo inteiro `M · 2^(E + WI_FRAC)` — o deslocamento e a divisão longa. O índice cabe em `i32` (o
 * mundo até 2³¹ células).
 */
fn wi_cell(a: vec2u, size: f32) -> WiCell {
    let f = wi_float(size);
    let e = f.exponent + i32(WI_FRAC);
    var a1 = a;
    var low = vec2u(0u);
    if (e > 0) {
        a1 = wi_sar(a, u32(e));
        low = wi_sub(a, wi_shl(a1, u32(e)));
    } else if (e < 0) {
        a1 = wi_shl(a, u32(-e));
    }
    let q = wi_floor_div24(a1, f.mantissa);
    let rest = ldexp(f32(q.remainder), f.exponent) + wi_to_f32(low);
    // O arredondamento da soma não leva o resto ao lado inteiro.
    return WiCell(bitcast<i32>(q.quotient.x), min(rest, bitcast<f32>(bitcast<u32>(size) - 1u)));
}
