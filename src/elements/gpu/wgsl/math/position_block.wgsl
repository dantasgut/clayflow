// A posição em duas partes (spec 044, R1): um bloco inteiro de lado `BLOCK_SIZE` e a parte local em f32. A diferença
// entre dois pontos é `f32(Ba − Bb) · S + (La − Lb)`: as partes locais são múltiplos do passo de f32 em `[−S/2, S/2)`
// (blocos centrados: até 512 m da origem, o bloco é 0) e a diferença delas é exata; o erro do resultado é o passo da
// distância entre os dois pontos, não o da distância à origem do mundo. Pura (sem recursos): quem lê passa o bloco e a parte local do referencial (a câmera, a âncora de um domínio).

// O lado do bloco (m), o mesmo de `BLOCK_SIZE` em `scene/descriptors/blockPosition.ts`.
const BLOCK_SIZE: f32 = 1024.0;

// A distância entre os cantos de dois blocos: exata enquanto a diferença de índices cabe em 24 bits.
fn block_delta(a: vec3i, b: vec3i) -> vec3f {
    return vec3f(a - b) * BLOCK_SIZE;
}

// O ponto `(block, local)` no referencial `(ref_block, ref_local)`.
fn relative_point(block: vec3i, local: vec3f, ref_block: vec3i, ref_local: vec3f) -> vec3f {
    return block_delta(block, ref_block) + (local - ref_local);
}

// A matriz de mundo `m` (translação local ao bloco `block`) no referencial `(ref_block, ref_local)`: a mesma rotação e
// escala, a translação pela diferença exata.
fn world_relative(m: mat4x4f, block: vec4i, ref_block: vec4i, ref_local: vec3f) -> mat4x4f {
    var out = m;
    out[3] = vec4f(relative_point(block.xyz, m[3].xyz, ref_block.xyz, ref_local), m[3].w);
    return out;
}

// A inversa `inv` de uma matriz de mundo local ao bloco `block`, para pontos dados no referencial `(ref_block,
// ref_local)`: `inv · (p + c)`, com `c` o canto do referencial visto do bloco (`inv · T(c)`).
fn inverse_relative(inv: mat4x4f, block: vec4i, ref_block: vec4i, ref_local: vec3f) -> mat4x4f {
    let c = relative_point(ref_block.xyz, ref_local, block.xyz, vec3f(0.0));
    var out = inv;
    out[3] = vec4f(inv[3].xyz + mat3x3f(inv[0].xyz, inv[1].xyz, inv[2].xyz) * c, inv[3].w);
    return out;
}

// A posição absoluta aproximada em f32 (`bloco · S + local`): só para quem ainda não tem os índices exatos (perto da
// origem é a mesma de antes; longe dela perde a exatidão do f32).
fn block_absolute(block: vec3i, local: vec3f) -> vec3f {
    return vec3f(block) * BLOCK_SIZE + local;
}
