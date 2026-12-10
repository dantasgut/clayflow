/**
 * A posição em duas partes (spec 044, R1): um bloco inteiro de lado `BLOCK_SIZE` e a posição local dentro dele em
 * `f32`. A aplicação escreve números do JS (64 bits); a divisão é feita no empacotamento do pool, só quando o dado
 * muda, e é exata em 64 bits. Na GPU, a diferença entre dois pontos é `f32(Ba − Bb) · S + (La − Lb)`: as partes locais
 * são múltiplos do passo de `S` em `f32` e a diferença delas é exata, de modo que o erro é o do passo da distância entre
 * os dois pontos, não o da distância à origem do mundo.
 */

/**
 * Lado do bloco (m). Potência de dois: `bloco · S` é exato em `f32`, e a parte local em `[−S/2, S/2)` tem passo de no
 * máximo `2⁻¹⁴ m` (61 µm). Os blocos são centrados na origem: até 512 m dela, o bloco é 0 e a parte local é a posição de
 * sempre, sem mudar nada nas cenas perto da origem. O mesmo valor está em WGSL (`BLOCK_SIZE`, módulo `position_block`).
 */
export const BLOCK_SIZE = 1024;

/** O bloco de uma coordenada: `floor(x / S + ½)`, o mais perto (−0 vira 0). */
export function blockOf(x: number): number {
    return Math.floor(x / BLOCK_SIZE + 0.5) || 0;
}

/**
 * Divide as três primeiras coordenadas de `position` em bloco e parte local. `local` recebe a parte local (o quarto
 * componente de `position` é copiado sem mudança) e `block` os três índices (o quarto fica 0).
 * `localAt` e `blockAt` são onde cada parte começa no seu destino (0 por omissão).
 */
export function splitPosition(
    position: ArrayLike<number>,
    local: number[] | Float32Array,
    block: number[] | Int32Array,
    localAt = 0,
    blockAt = 0,
): void {
    for (let k = 0; k < 3; k++) {
        const x = position[k] ?? 0;
        const b = blockOf(x);
        block[blockAt + k] = b;
        local[localAt + k] = x - b * BLOCK_SIZE;
    }
    block[blockAt + 3] = 0;
    local[localAt + 3] = position[3] ?? 0;
}

/** A posição de volta: `local + bloco · S` em 64 bits (o quarto componente, o de `local`). */
export function joinPosition(local: ArrayLike<number>, block: ArrayLike<number>): number[] {
    return [
        (local[0] ?? 0) + (block[0] ?? 0) * BLOCK_SIZE,
        (local[1] ?? 0) + (block[1] ?? 0) * BLOCK_SIZE,
        (local[2] ?? 0) + (block[2] ?? 0) * BLOCK_SIZE,
        local[3] ?? 0,
    ];
}
