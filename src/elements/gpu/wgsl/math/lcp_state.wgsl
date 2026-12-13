// Estado dos contatos do LCP (spec 004, R19): a mistura e o endereço da tabela de partida a quente e escala do ponto fixo das
// somas por corpo. Os structs (`RBWarmEntry`, `RBBodyDelta`) são gerados dos schemas.

// Sondagem linear limitada: sem entrada em até RB_WARM_PROBES slots, o contato começa sem warm start.
const RB_WARM_PROBES: u32 = 32u;

// A feição do atrito do par na tabela (nenhum ponto de contato a usa: as feições dos pontos têm o bit 31 ou os bits
// das faces abaixo do 30).
const RB_PATCH_FEATURE: u32 = 0xFFFFFFF0u;

// A mistura da identidade do contato (as formas `a` e `b` e a feição) em 32 bits, para endereçar a tabela; 0 é
// reservado para vazia. Duas identidades podem ter a mesma mistura: a entrada guarda a identidade inteira.
fn rb_warm_key(a: u32, b: u32, feature: u32) -> u32 {
    return max(hash_knuth(hash_knuth(a) ^ b) ^ (feature * 0x85EBCA6Bu), 1u);
}

// Slot inicial da chave numa região (capacidade potência de 2).
fn rb_warm_home(key: u32, capacity: u32) -> u32 {
    return hash_knuth(key) & (capacity - 1u);
}

// Somas por corpo em ponto fixo (módulo `fixed_point`): Δv e Δω de cada contato (solver Jacobi com divisão de
// massa) e correção posicional (xyz) + contatos (w) por corpo.
const RB_FIXED_SCALE: f32 = 1048576.0;   // 2^20: resolução ~1e-6, faixa ±2048
// Contribuição máxima de um contato, com margem abaixo da faixa: o excesso é cortado antes da conversão.
const RB_FIXED_LIMIT: f32 = 2000.0;
