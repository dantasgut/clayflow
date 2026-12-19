// Inserção na tabela de blocos de um dono (spec 033, R11; spec 047, T057 — instanciado por dono, `brickTable`): a
// chave entra por troca atômica (sondagem com passo ímpar tirado da chave) e o índice dos blocos vem do alocador de
// páginas comum à sombra e às texturas virtuais (`page_alloc.wgsl`, T060f): a soma de prefixos dos blocos ganhos no
// grupo e um atômico por grupo no contador do dono (até a capacidade — além dela, o bloco fica de fora); então as
// coordenadas e a palavra do dono. Os grupos são de 256 invocações (as do alocador).
// Requer: NONE, page_alloc, brick_common, a instância de `brick_layout` do dono e, dele:
// `brick_claim(palavra, chave) -> vec2u` (a troca atômica do balde vazio pela chave: o valor antigo e 1 se trocou),
// `brick_store(palavra, valor)` e `brick_take(n) -> u32` (soma n ao contador dos blocos e devolve o valor antigo).
// As listas da invocação e do grupo são variáveis sem sufixo: uma tabela por programa insere.

/** Marca o superbloco `s` como ocupado. */
fn brick_insert_super(s: vec3i) {
    let key = brick_key(s);
    if (key == BRICK_EMPTY) { return; }
    let probes = brick_layout().probes;
    var slot = brick_super_bucket(s);
    let step = brick_step(s);
    for (var k = 0u; k < 4u * probes; k++) {
        let old = brick_claim(brick_super_word(slot), key);
        if (old.y == 0u && old.x == BRICK_EMPTY) { continue; }
        if (old.y == 1u || old.x == key) { return; }
        slot = (slot + step) & brick_super_mask();
    }
}

/** Blocos ganhos por uma invocação no máximo (o suporte de uma partícula cobre até 2 × 2 × 2 blocos). */
const BRICK_INSERT_WON: u32 = 8u;
/** Invocações do grupo de quem insere: as do alocador de páginas comum (`page_alloc.wgsl`). */
const BRICK_INSERT_GROUP: u32 = 256u;

// Os baldes que a invocação ganhou na troca da chave (o bloco e a palavra do dono de cada um): o índice dos blocos sai
// depois, pela soma de prefixos do grupo (`pa_exclusive`) e um atômico por grupo — os blocos de um grupo ficam juntos,
// na ordem das invocações.
var<private> brick_won_slot: array<u32, BRICK_INSERT_WON>;
var<private> brick_won_brick: array<vec4i, BRICK_INSERT_WON>;
var<private> brick_won_count: u32;
var<workgroup> brick_wg_base: u32;

/** Insere a chave do bloco `b` (com a palavra do dono `m`) na tabela; o balde ganho fica na lista da invocação. */
fn brick_insert(b: vec3i, m: u32) {
    let key = brick_key(b);
    if (key == BRICK_EMPTY) { return; }
    let table = brick_layout();
    var slot = brick_bucket(b);
    let step = brick_step(b);
    var probes = 0u;
    for (var k = 0u; k < 4u * table.probes && probes < table.probes; k++) {
        let old = brick_claim(brick_key_word(slot), key);
        // A troca fraca pode falhar com o balde ainda vazio: tenta o mesmo balde de novo.
        if (old.y == 0u && old.x == BRICK_EMPTY) { continue; }
        if (old.y == 1u) {
            if (brick_won_count < BRICK_INSERT_WON) {
                brick_won_slot[brick_won_count] = slot;
                brick_won_brick[brick_won_count] = vec4i(b, i32(m));
                brick_won_count++;
            }
            return;
        }
        if (old.x == key) { return; }
        slot = (slot + step) & table.mask;
        probes++;
    }
}

/** Grava os blocos ganhos pela invocação a partir do índice `first` (até a capacidade; além dela, ficam de fora). */
fn brick_store_won(first: u32) {
    let capacity = brick_layout().capacity;
    for (var j = 0u; j < brick_won_count; j++) {
        let index = first + j;
        if (index >= capacity) { return; }
        let b = brick_won_brick[j];
        let w = brick_word(index);
        brick_store(w, bitcast<u32>(b.x));
        brick_store(w + 1u, bitcast<u32>(b.y));
        brick_store(w + 2u, bitcast<u32>(b.z));
        brick_store(w + 3u, u32(b.w));
        brick_store(brick_key_word(brick_won_slot[j]) + 1u, index);
        brick_insert_super(brick_super_of(b.xyz));
    }
}

/**
 * Dá índice aos blocos ganhos pelas invocações do grupo e os grava: a posição deles no grupo e a base do grupo (um
 * atômico por grupo). Todas as invocações do grupo chamam, depois das inserções.
 */
fn brick_allocate_won(lid: u32) {
    let offset = pa_exclusive(lid, brick_won_count);
    if (lid == BRICK_INSERT_GROUP - 1u) { brick_wg_base = brick_take(pa_rank[lid]); }
    let base = workgroupUniformLoad(&brick_wg_base);
    brick_store_won(base + offset);
}

// Chaves dos blocos já inseridos pelo grupo (os itens de um grupo, na ordem da grade, cobrem poucos blocos: uma
// inserção global por bloco em vez de uma por item).
const BRICK_WG_KEYS: u32 = 512u;
var<workgroup> brick_wg_keys: array<atomic<u32>, BRICK_WG_KEYS>;

/** Limpa as chaves do grupo e a lista da invocação; todas as invocações chamam, antes de uma barreira. */
fn brick_insert_begin(lid: u32) {
    for (var k = lid; k < BRICK_WG_KEYS; k += BRICK_INSERT_GROUP) { atomicStore(&brick_wg_keys[k], BRICK_EMPTY); }
    brick_won_count = 0u;
}

/** Insere o bloco `b` se o grupo ainda não o inseriu. */
fn brick_insert_once(b: vec3i, m: u32) {
    let key = brick_key(b);
    if (key == BRICK_EMPTY) { return; }
    var slot = brick_bucket(b) & (BRICK_WG_KEYS - 1u);
    for (var k = 0u; k < 16u; k++) {
        let old = atomicCompareExchangeWeak(&brick_wg_keys[slot], BRICK_EMPTY, key);
        if (!old.exchanged && old.old_value == BRICK_EMPTY) { continue; }
        if (old.exchanged) { brick_insert(b, m); return; }
        if (old.old_value == key) { return; }
        slot = (slot + 1u) & (BRICK_WG_KEYS - 1u);
    }
    // Tabela do grupo cheia: direto na global (que também deduplica).
    brick_insert(b, m);
}
