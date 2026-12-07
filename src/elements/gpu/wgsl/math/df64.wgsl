// Dupla precisão emulada por dois f32 (spec 044, R4): um valor é `hi + lo`, com `|lo| ≤ ½ ulp(hi)`. Para os poucos
// valores por quadro que precisam da posição absoluta inteira (o índice das páginas da sombra no espaço da luz, a célula
// da luz rebatida, a câmera em relação ao centro do planeta), calculados numa invocação; a conta por pixel fica em f32.
// Soma de Knuth e produto de Dekker pela divisão de Veltkamp, sem FMA (o WGSL não o garante). Exatas se o compilador não
// reassociar as somas — conferido no adaptador pelo caso `df64` do smoke `shaderLibrary`.

// a + b exato: (soma arredondada, erro).
fn df_two_sum(a: f32, b: f32) -> vec2f {
    let s = a + b;
    let v = s - a;
    let e = (a - (s - v)) + (b - v);
    return vec2f(s, e);
}

// a + b exato quando |a| ≥ |b|.
fn df_quick_two_sum(a: f32, b: f32) -> vec2f {
    let s = a + b;
    return vec2f(s, b - (s - a));
}

// Veltkamp: `a = hi + lo`, cada parte com 12 bits.
fn df_split(a: f32) -> vec2f {
    let c = 4097.0 * a;
    let hi = c - (c - a);
    return vec2f(hi, a - hi);
}

// a · b exato: (produto arredondado, erro).
fn df_two_prod(a: f32, b: f32) -> vec2f {
    let p = a * b;
    let x = df_split(a);
    let y = df_split(b);
    let e = ((x.x * y.x - p) + x.x * y.y + x.y * y.x) + x.y * y.y;
    return vec2f(p, e);
}

fn df_add(a: vec2f, b: vec2f) -> vec2f {
    let s = df_two_sum(a.x, b.x);
    let t = df_two_sum(a.y, b.y);
    var r = df_quick_two_sum(s.x, s.y + t.x);
    return df_quick_two_sum(r.x, r.y + t.y);
}

fn df_mul_f(a: vec2f, b: f32) -> vec2f {
    let p = df_two_prod(a.x, b);
    return df_quick_two_sum(p.x, p.y + a.y * b);
}

fn df_mul(a: vec2f, b: vec2f) -> vec2f {
    let p = df_two_prod(a.x, b.x);
    return df_quick_two_sum(p.x, p.y + (a.x * b.y + a.y * b.x));
}

// Uma coordenada em duas partes (bloco inteiro e local f32) em dupla precisão: `bloco · S` é exato em f32 até 2²⁴
// blocos.
fn df_from_block(block: i32, local: f32) -> vec2f {
    return df_two_sum(f32(block) * BLOCK_SIZE, local);
}

// `floor(a / c)` exato para `c` > 0 e o resultado em i32: o quociente aproximado e a correção pelo resto em dupla
// precisão.
fn df_floor_div(a: vec2f, c: f32) -> i32 {
    var q = floor(a.x / c);
    let r = df_add(a, df_mul_f(vec2f(q, 0.0), -c));
    let rest = r.x + r.y;
    q += floor(rest / c);
    return i32(q);
}

// O resto `a − floor(a / c) · c` em f32 (em `[0, c)`), com o mesmo quociente de `df_floor_div`.
fn df_mod(a: vec2f, c: f32) -> f32 {
    let q = f32(df_floor_div(a, c));
    let r = df_add(a, df_mul_f(vec2f(q, 0.0), -c));
    return r.x + r.y;
}
