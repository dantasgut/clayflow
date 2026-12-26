// Grade esparsa em blocos (spec 033, R11; comum a dois donos desde a spec 047, T057 — o campo dos fluidos e o gás): o
// formato da tabela. Blocos de 8³ voxels em coordenadas inteiras (o bloco b cobre [b · 8 · voxel, (b + 1) · 8 · voxel)
// no referencial do dono); a chave empacota as três coordenadas em 10 bits cada (deslocadas de 512, +1 — 0 é o balde
// vazio), cada uma módulo 1024: os blocos de um dono podem ficar em qualquer lugar do referencial dele (a água de um
// rio a 340 m da âncora do domínio das partículas, um lago a 600 m de altitude), desde que juntos não se estendam por
// 1024 blocos ou mais num eixo — dois blocos a 1024 de distância teriam a mesma chave. (A chave valia só a até 511
// blocos da origem do referencial: com blocos de meio metro, a água a mais de 256 m da âncora ficava sem bloco, e a
// superfície dela não existia no campo.) Tudo num buffer só de palavras de 32 bits: o cabeçalho (8 palavras: os limites em voxels, em ordem sem
// sinal, e duas do dono), a tabela (chave e índice do bloco por balde), a dos superblocos (¼ dela, uma palavra por
// balde) e os blocos (coordenadas e uma palavra do dono, 4 palavras) — o que cada dono põe depois é dele. O que depende
// do buffer e das capacidades de um dono fica nas instâncias (`brick_layout`, `brick_lookup`, `brick_insert`).

const BRICK_SIDE: i32 = 8;
const BRICK_VOXELS: u32 = 512u;
const BRICK_EMPTY: u32 = 0u;
const BRICK_HEADER_WORDS: u32 = 8u;

/** As capacidades da tabela de um dono: a máscara dela, as sondagens, os blocos e a primeira palavra deles. */
struct BrickLayout {
    mask: u32,
    probes: u32,
    capacity: u32,
    bricks: u32,
}

/** Chave de um bloco: as coordenadas módulo 1024 (nunca 0, o balde vazio). */
fn brick_key(b: vec3i) -> u32 {
    let u = bitcast<vec3u>(b + vec3i(512)) & vec3u(1023u);
    return (u.x | (u.y << 10u) | (u.z << 20u)) + 1u;
}

/**
 * Passo da sondagem das coordenadas `c` (T068, dupla dispersão): ímpar (percorre a tabela inteira de potência de dois) e
 * tirado da chave — as chaves que caem no mesmo balde seguem por caminhos diferentes. Com a sondagem linear, os blocos
 * vizinhos da água se amontoavam em sequências longas de baldes ocupados (o hash espacial põe vizinhos perto): a marcha
 * do mapa da luz pela água 2,60 → 2,08 ms e a marcação 0,17 → 0,10 ms, na barragem de 64 000.
 */
fn brick_step(c: vec3i) -> u32 {
    return (brick_key(c) << 1u) | 1u;
}

/** Índice de um voxel do interior (0..7 em cada eixo) do bloco `brick`. */
fn brick_interior_at(brick: u32, v: vec3i) -> u32 {
    return brick * BRICK_VOXELS + u32(v.x + BRICK_SIDE * (v.y + BRICK_SIDE * v.z));
}

/** Superbloco (4³ blocos) que contém o bloco `b`: a tabela de superblocos ocupados deixa a marcha pular 4 blocos vazios
 * de uma vez. */
fn brick_super_of(b: vec3i) -> vec3i {
    return b >> vec3u(2u);
}

/** Inteiro com sinal → sem sinal na mesma ordem (os limites por mínimo e máximo atômicos sem sinal). */
fn brick_ordered(x: i32) -> u32 {
    return bitcast<u32>(x) ^ 0x80000000u;
}

fn brick_unordered(u: u32) -> i32 {
    return bitcast<i32>(u ^ 0x80000000u);
}
