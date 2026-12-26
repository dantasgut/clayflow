// A água de partículas acionada (spec 050, US4): onde um corpo toca as águas rasas perto de uma vista, a água de uma
// caixa em volta do toque passa a ser de partículas (o PBF) e volta a ser das águas rasas quando acalma. Com
// `coupling.follow` (m), a água perto da vista é de partículas o tempo todo: a célula molhada a menos dessa distância
// da vista pede a região (o pedido de proximidade), e a caixa viva anda atrás dele, uma célula por quadro em cada
// eixo — as células que entram viram colunas de partículas, as que saem devolvem a água às águas rasas.
//
// A caixa (a região) são células inteiras das águas rasas; as paredes dela são as do domínio das partículas
// (`ParticleRegion.walls`). As células de dentro ficam seguradas (`ShallowWater.held`): a profundidade delas é a da água
// que as partículas ali somam, e o passo das águas rasas, em vez de mudar essa profundidade, acumula o volume que
// entraria ou sairia pelas faces — volume que vira partículas que nascem no topo da coluna ou são retiradas dela. A
// onda atravessa a borda nos dois sentidos pelo fluxo das águas rasas, e a água (a das células livres, a das
// partículas e o resto por célula) é a mesma do começo ao fim.
//
// A cada quadro, antes dos solvers:
//   - `coupling_clear_main` (células): zera a contagem de partículas.
//   - `coupling_count_main` (partículas): conta as vivas por célula, o total e a soma das velocidades.
//   - `coupling_request_main` (células): o pedido — a célula perto de uma vista onde um casco mais deslocou água no
//     quadro (a soma da esteira, `ShallowWater.wake`); e o pedido de proximidade (com `follow`).
//   - `coupling_region_main` (uma invocação): a região — nasce no pedido (do tamanho que o orçamento de partículas
//     enche), dura enquanto há toque, a vista está perto ou a água de dentro se move, anda atrás do pedido de
//     proximidade, e é desfeita depois do tempo de calma.
//   - `coupling_exchange_main` (células): enche a célula que entrou na região, troca o volume acumulado por
//     partículas, e devolve às águas rasas a célula que saiu.
//   - `coupling_retire_main` (partículas): retira as que a troca pediu (ou todas, ao desfazer) e guarda as vagas.
// Este arquivo: as constantes e as contas comuns. Requer: coupling (os parâmetros), shallow_water.


// Os contadores (`coupling_counters`): as vagas na pilha, as vagas nunca usadas já tomadas, as partículas vivas, a
// soma das velocidades delas (mm/s), o pedido (a prioridade nos bits altos, a célula nos 22 baixos), os pedidos negados
// e o pedido de proximidade (o mesmo formato do pedido; à parte, para o toque de um quadro não o apagar).
const COUPLING_STACK: u32 = 0u;
const COUPLING_FRESH: u32 = 1u;
const COUPLING_ALIVE: u32 = 2u;
const COUPLING_SPEED: u32 = 3u;
const COUPLING_REQUEST: u32 = 4u;
const COUPLING_DENIED: u32 = 5u;
const COUPLING_NEAR: u32 = 6u;

// Por célula (`coupling_cells`, 8 inteiros, 5 usados): as partículas vivas, as que a troca manda retirar, as devolvidas ao
// desfazer, e a soma das velocidades das vivas (mm/s: a agitação da água da célula, que vira espuma).
const COUPLING_COUNT: u32 = 0u;
const COUPLING_QUOTA: u32 = 1u;
const COUPLING_RETURNED: u32 = 2u;
const COUPLING_STIR: u32 = 3u;
// A partícula mais alta da célula (a cota local à âncora, em mm; o menor inteiro sem partículas): quem nasce pela
// troca nasce acima dela.
const COUPLING_TOP: u32 = 4u;
// Inteiros por célula em `coupling_cells`.
const COUPLING_CELL_WORDS: u32 = 8u;

// O estado da região.
const COUPLING_IDLE: u32 = 0u;
const COUPLING_ACTIVE: u32 = 1u;
const COUPLING_DISSOLVING: u32 = 2u;

// Onde fica a partícula retirada (o mesmo de `FLUID_RETIRED_Y`: abaixo da cena, fora da busca de vizinhos).
const COUPLING_PARKED_Y: f32 = -1.0e7;

// De quantos lugares da camada anda, a cada quadro, o primeiro lugar das que nascem pela troca (o teto delas é uma
// camada por passo da física, em `coupling_exchange_main`).
const COUPLING_BIRTHS: i32 = 2;

fn coupling_cell_count() -> u32 {
    return shallow_water.width * shallow_water.height;
}

// A célula das águas rasas do ponto do mundo (pode cair fora do domínio).
fn coupling_cell_of(xz: vec2f) -> vec2i {
    return vec2i(round((xz - shallow_water.origin) / shallow_water.cell));
}

fn coupling_inside(c: vec2i) -> bool {
    return c.x >= 0 && c.y >= 0 && c.x < i32(shallow_water.width) && c.y < i32(shallow_water.height);
}

// O volume de uma partícula e a área de uma célula.
fn coupling_volume() -> f32 {
    return coupling.spacing * coupling.spacing * coupling.spacing;
}

fn coupling_area() -> f32 {
    return shallow_water.cell * shallow_water.cell;
}
