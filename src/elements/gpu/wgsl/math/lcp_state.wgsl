// Estado dos contatos do LCP (spec 004, R19): chaves e regiões da tabela de warm start e escala do ponto fixo das
// somas por corpo. Os structs (`RBWarmEntry`, `RBBodyDelta`) são gerados dos schemas.

// Sondagem linear limitada: sem entrada em até RB_WARM_PROBES slots, o contato começa sem warm start.
const RB_WARM_PROBES: u32 = 32u;

// A feição do atrito do par na tabela (nenhum ponto de contato a usa: as feições dos pontos têm o bit 31 ou os bits
// das faces abaixo do 30).
const RB_PATCH_FEATURE: u32 = 0xFFFFFFF0u;

// Chave do contato (par, feature) na tabela: os dois misturados em 32 bits (a chave do par já é uma mistura das duas
// formas, e a feição ocupa os 32 bits); 0 é reservado para vazia.
fn rb_warm_key(pair: u32, feature: u32) -> u32 {
    return max(hash_knuth(pair) ^ (feature * 0x85EBCA6Bu), 1u);
}

// Slot inicial da chave numa região (capacidade potência de 2).
fn rb_warm_home(key: u32, capacity: u32) -> u32 {
    return hash_knuth(key) & (capacity - 1u);
}

// Início da região da tabela do substep com o carimbo dado.
fn rb_warm_region(stamp: u32, capacity: u32) -> u32 {
    return (stamp & 1u) * capacity;
}

// Somas por corpo em ponto fixo (módulo `fixed_point`): Δv e Δω de cada contato (solver Jacobi com divisão de
// massa) e correção posicional (xyz) + contatos (w) por corpo.
const RB_FIXED_SCALE: f32 = 1048576.0;   // 2^20: resolução ~1e-6, faixa ±2048
// Contribuição máxima de um contato, com margem abaixo da faixa: o excesso é cortado antes da conversão.
const RB_FIXED_LIMIT: f32 = 2000.0;
