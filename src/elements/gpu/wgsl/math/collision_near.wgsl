// As formas perto de um ponto ou de uma caixa (spec 046, R4; contrato da fase de contato): quem colide percorre só as
// formas cuja caixa envolvente toca a caixa da consulta (o ponto mais o alcance; a caixa de outra forma), pelo índice
// das formas (`collision_layout.wgsl`), com orçamento por consulta. Só geometria: a distância, a normal e a resposta
// são de quem chama (`collider_set_contact`).
//
//     var near = collision_near_begin_at(p, block, reach);   // ou collision_box_begin(lo, hi, block)
//     while (collision_near_next(&near)) { … near.shape … }
//
// Com poucas formas na cena (`COLLISION_MODE_DIRECT`) todas são visitadas, na ordem da numeração comum. Na grade: os
// planos, as superfícies (sem caixa finita) e, por nível ocupado, as células do canto mínimo da consulta menos uma
// célula ao canto máximo, os itens de cada uma em ordem de índice. Requer: `collision_index` (leitura), `collision_layout`, `position_block`.

// Passos da procura na grade por consulta (uma célula ou um item cada).
const COLLISION_NEAR_BUDGET: u32 = 1024u;
// Células por eixo, num nível, acima das quais a consulta percorre a tabela de formas (o alcance muito maior que as
// formas: a grade por níveis não serve).
const COLLISION_NEAR_SPAN: i32 = 6;

const COLLISION_NEAR_HEAD: u32 = 0u;
const COLLISION_NEAR_TAIL: u32 = 1u;
const COLLISION_NEAR_GRID: u32 = 2u;
const COLLISION_NEAR_SCAN: u32 = 3u;
const COLLISION_NEAR_DONE: u32 = 4u;

struct CollisionCursor {
    // A forma corrente (depois de `collision_near_next` devolver verdadeiro).
    shape: u32,
    // A caixa da consulta no referencial do bloco `block`.
    lo: vec3f,
    hi: vec3f,
    block: vec3i,
    stage: u32,
    // A faixa corrente: formas (cabeça, cauda, varredura) ou itens de uma célula.
    next: u32,
    end: u32,
    levels: u32,
    level: u32,
    // As células do nível: a primeira, quantas a mais por eixo e a corrente (a partir da primeira).
    first: vec3i,
    span: vec3i,
    off: vec3i,
    budget: u32,
}

// A caixa da forma `k` toca a caixa da consulta?
fn collision_near_reaches(c: CollisionCursor, k: u32) -> bool {
    let block = collision_shape_block(k);
    let lo = relative_point(block, collision_shape_vec(k, COLLISION_WORD_MIN), c.block, vec3f(0.0));
    let hi = relative_point(block, collision_shape_vec(k, COLLISION_WORD_MAX), c.block, vec3f(0.0));
    return all(c.hi >= lo) && all(c.lo <= hi);
}

// As células do nível `level` que a consulta visita.
fn collision_near_range(c: ptr<function, CollisionCursor>, level: u32) {
    var span = collision_level_size(level);
    if (level == COLLISION_LEVELS - 1u) {
        span = max(span, bitcast<f32>(collision_head(COLLISION_HEAD_TOP_EXTENT)));
    }
    (*c).level = level;
    (*c).first = collision_cell_of((*c).lo - vec3f(span), (*c).block, level);
    // A diferença dá a volta junto com os índices (longe da origem, nos níveis pequenos): conta as células certas.
    (*c).span = collision_cell_of((*c).hi, (*c).block, level) - (*c).first;
}

// Os itens da célula corrente.
fn collision_near_open(c: ptr<function, CollisionCursor>) {
    let b = collision_bucket((*c).first + (*c).off, (*c).level, collision_head(COLLISION_HEAD_MASK));
    let at = collision_head(COLLISION_HEAD_CELLS) + 2u * b;
    (*c).next = collision_head(COLLISION_HEAD_ITEMS) + collision_index[at];
    (*c).end = (*c).next + collision_index[at + 1u];
}

// O próximo nível ocupado; falso sem mais nenhum.
fn collision_near_level(c: ptr<function, CollisionCursor>) -> bool {
    if ((*c).levels == 0u) { return false; }
    let level = countTrailingZeros((*c).levels);
    (*c).levels &= (*c).levels - 1u;
    collision_near_range(c, level);
    (*c).off = vec3i(0);
    collision_near_open(c);
    return true;
}

// A consulta das formas cuja caixa toca a caixa `[lo, hi]` do referencial do bloco `block`. `everything`: sem alcance
// (a tabela inteira).
fn collision_query_begin(lo: vec3f, hi: vec3f, block: vec3i, everything: bool) -> CollisionCursor {
    var c: CollisionCursor;
    c.shape = NONE;
    c.lo = lo;
    c.hi = hi;
    c.block = block;
    c.budget = COLLISION_NEAR_BUDGET;
    c.next = 0u;
    c.levels = 0u;
    let count = collision_head(COLLISION_HEAD_COUNT);
    if (collision_head(COLLISION_HEAD_MODE) == COLLISION_MODE_DIRECT) {
        c.stage = COLLISION_NEAR_HEAD;
        c.end = count;
        return c;
    }
    c.levels = collision_head(COLLISION_HEAD_LEVELS);
    // Sem alcance, ou a consulta muito maior que as menores formas: a tabela inteira, pela caixa de cada forma.
    var scan = everything;
    if (!scan && c.levels != 0u) {
        collision_near_range(&c, countTrailingZeros(c.levels));
        scan = max(c.span.x, max(c.span.y, c.span.z)) >= COLLISION_NEAR_SPAN;
    }
    if (scan) {
        c.stage = COLLISION_NEAR_SCAN;
        c.end = count;
        return c;
    }
    c.stage = COLLISION_NEAR_HEAD;
    c.end = collision_head(COLLISION_HEAD_HEAD_END);
    return c;
}

// As formas a até `reach` do ponto `p` do referencial do bloco `block` (alcance de 1e30 para cima: todas).
fn collision_near_begin_at(p: vec3f, block: vec3i, reach: f32) -> CollisionCursor {
    if (reach > 1.0e30) { return collision_query_begin(vec3f(-3.0e38), vec3f(3.0e38), block, true); }
    return collision_query_begin(p - vec3f(reach), p + vec3f(reach), block, false);
}

// As formas cuja caixa toca a caixa `[lo, hi]` do referencial do bloco `block`.
fn collision_box_begin(lo: vec3f, hi: vec3f, block: vec3i) -> CollisionCursor {
    return collision_query_begin(lo, hi, block, false);
}

// As formas de caixa finita dos níveis de `mask` (um bit por nível) cuja caixa toca a caixa `[lo, hi]`: quem gera pares
// procura só nos níveis do seu tamanho para cima (as formas menores acham as maiores). Com poucas formas na cena, ou
// com a consulta muito maior que as células do menor nível pedido, todas as formas (quem chama confere o nível).
fn collision_levels_begin(lo: vec3f, hi: vec3f, block: vec3i, mask: u32) -> CollisionCursor {
    var c = collision_query_begin(lo, hi, block, false);
    if (collision_head(COLLISION_HEAD_MODE) == COLLISION_MODE_DIRECT) { return c; }
    c.levels = collision_head(COLLISION_HEAD_LEVELS) & mask;
    c.next = 0u;
    if (c.levels == 0u) {
        c.stage = COLLISION_NEAR_DONE;
        return c;
    }
    collision_near_range(&c, countTrailingZeros(c.levels));
    if (max(c.span.x, max(c.span.y, c.span.z)) >= COLLISION_NEAR_SPAN) {
        c.stage = COLLISION_NEAR_SCAN;
        c.end = collision_head(COLLISION_HEAD_COUNT);
        return c;
    }
    // Direto à grade: os planos e as superfícies não formam par.
    c.stage = select(COLLISION_NEAR_DONE, COLLISION_NEAR_GRID, collision_near_level(&c));
    return c;
}

// Avança à próxima forma perto do ponto; falso no fim (ou no fim do orçamento).
fn collision_near_next(c: ptr<function, CollisionCursor>) -> bool {
    loop {
        let stage = (*c).stage;
        if (stage == COLLISION_NEAR_DONE) { return false; }
        if (stage != COLLISION_NEAR_GRID) {
            // Uma faixa da tabela: a cabeça (todas as formas, ou os planos), a cauda (as superfícies), a varredura.
            if ((*c).next < (*c).end) {
                let k = (*c).next;
                (*c).next = k + 1u;
                if (stage == COLLISION_NEAR_SCAN && !collision_near_reaches(*c, k)) { continue; }
                (*c).shape = k;
                return true;
            }
            if (stage == COLLISION_NEAR_SCAN || collision_head(COLLISION_HEAD_MODE) == COLLISION_MODE_DIRECT) {
                (*c).stage = COLLISION_NEAR_DONE;
            } else if (stage == COLLISION_NEAR_HEAD) {
                (*c).stage = COLLISION_NEAR_TAIL;
                (*c).next = collision_head(COLLISION_HEAD_TAIL_START);
                (*c).end = collision_head(COLLISION_HEAD_COUNT);
            } else {
                (*c).stage = select(COLLISION_NEAR_DONE, COLLISION_NEAR_GRID, collision_near_level(c));
            }
            continue;
        }
        if ((*c).budget == 0u) {
            (*c).stage = COLLISION_NEAR_DONE;
            return false;
        }
        (*c).budget -= 1u;
        if ((*c).next < (*c).end) {
            let k = collision_index[(*c).next];
            (*c).next += 1u;
            // O balde pode ser de outra célula ou de outro nível: o item vale se é desta.
            let level = (*c).level;
            if (collision_shape_word(k, COLLISION_WORD_LEVEL) != level) { continue; }
            if (any(collision_shape_cell(k, level) != (*c).first + (*c).off)) { continue; }
            if (!collision_near_reaches(*c, k)) { continue; }
            (*c).shape = k;
            return true;
        }
        // A próxima célula do nível; no fim dele, o próximo nível.
        var off = (*c).off;
        off.x += 1;
        if (off.x > (*c).span.x) {
            off.x = 0;
            off.y += 1;
            if (off.y > (*c).span.y) {
                off.y = 0;
                off.z += 1;
            }
        }
        if (off.z > (*c).span.z) {
            if (!collision_near_level(c)) { (*c).stage = COLLISION_NEAR_DONE; }
            continue;
        }
        (*c).off = off;
        collision_near_open(c);
    }
}
