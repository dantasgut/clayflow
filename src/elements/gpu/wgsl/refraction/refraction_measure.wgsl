// As medidas do traçado da refração e o que sai delas (spec 034, T065f; spec 011, T114; spec 042: nada na CPU por
// quadro, estado entre quadros só pela série temporal). A cada quadro, depois do traçado: a contagem da fila do quadro
// e as rodadas ao fim das quais ainda havia caminho vivo entram numa janela das últimas `REFRACTION_MEASURE_WINDOW`
// leituras (a série `refraction_measure`: a fatia do quadro anterior lida, a do quadro escrita), e da maior de cada uma
// saem as decisões que a CPU só lê de volta e aplica (`refraction_decision`):
//   - os blocos de pixels a despachar: os que cobrem a fila com folga de um quarto (a fila cresce entre a leitura e o
//     uso), no máximo os que cobrem a tela;
//   - as rodadas por bloco: as que os caminhos usaram mais uma e a folga, até o teto da cena (o teto com caminho vivo
//     depois da última rodada dada em alguma leitura da janela);
//   - os pixels de um bloco pedidos (a fila inteira num bloco só quando cabe: a potência de 2 acima da fila com folga,
//     no máximo o que a tela tem e o que uma ligação de storage comporta das vagas e da onda);
//   - as páginas dos fins de caminho pedidas (o dobro dos ladrilhos cheios que a fila ocupa, com folga, em passos, no
//     máximo uma por ladrilho e o que uma ligação comporta).
// A série: palavra 0 o cursor, 1 as leituras guardadas; da 4 em diante, as contagens da fila e depois as das rodadas.
// Uma invocação. Requer: NONE, REFRACTION_MEASURE_WINDOW, RefractionMeasureParams, RefractionDecision,
// refraction_measure_params, refraction_queue_count_read, refraction_round_count_read, refraction_measure,
// refraction_measure_previous, refraction_decision.

@compute @workgroup_size(1)
fn refraction_measure_main() {
    let p = refraction_measure_params;
    // A fatia anterior só vale se foi escrita no quadro imediatamente anterior (a idade que a série guarda).
    let continuous = p.rounds.w != 0u;
    let cursor = select(0u, refraction_measure_previous[0] % REFRACTION_MEASURE_WINDOW, continuous);
    let filled = select(0u, min(refraction_measure_previous[1], REFRACTION_MEASURE_WINDOW), continuous);
    let queue_now = refraction_queue_count_read[0];
    let alive = refraction_round_count_read[0];
    // Caminho vivo depois da última rodada dada: a leitura vale o teto (o sentinela).
    let rounds_now = select(alive, NONE, alive >= p.rounds.y);
    var queue_max = 0u;
    var rounds_max = 0u;
    for (var k = 0u; k < REFRACTION_MEASURE_WINDOW; k++) {
        var q = 0u;
        var r = 0u;
        if (k == cursor) {
            q = queue_now;
            r = rounds_now;
        } else if (k < filled) {
            q = refraction_measure_previous[4u + k];
            r = refraction_measure_previous[4u + REFRACTION_MEASURE_WINDOW + k];
        }
        refraction_measure[4u + k] = q;
        refraction_measure[4u + REFRACTION_MEASURE_WINDOW + k] = r;
        queue_max = max(queue_max, q);
        rounds_max = max(rounds_max, r);
    }
    refraction_measure[0] = (cursor + 1u) % REFRACTION_MEASURE_WINDOW;
    refraction_measure[1] = min(filled + 1u, REFRACTION_MEASURE_WINDOW);
    refraction_measure[2] = queue_max;
    refraction_measure[3] = rounds_max;

    let blocks = p.sizes.x;
    let chain_pixels = max(p.sizes.y, 1u);
    let tiles = p.sizes.z;
    let binding = p.sizes.w;
    // A fila com folga de um quarto: ceil(1,25 · fila).
    let grown = (5u * queue_max + 3u) / 4u;
    let all = (blocks + chain_pixels - 1u) / chain_pixels;
    let chunks = max(1u, min(all, (grown + chain_pixels - 1u) / chain_pixels));
    // As rodadas: o teto com caminho vivo depois da última dada; senão as usadas mais uma e a folga.
    let full = p.rounds.x;
    let margin = p.rounds.z;
    let open = rounds_max >= NONE - margin - 1u;
    let rounds = select(min(full, rounds_max + 1u + margin), full, open);
    // Os pixels de um bloco: a potência de 2 acima da fila com folga.
    let wanted = max(grown, 1u);
    let power = select(1u, 1u << (32u - countLeadingZeros(wanted - 1u)), wanted > 1u);
    let pixels = max(1u, min(min(blocks, power), min(binding / p.costs.x, binding / p.costs.y)));
    // As páginas dos fins de caminho: ceil(2 · 1,25 · fila / 16 / passo) passos.
    let words = binding / 4u;
    let fixed = p.costs.z + tiles;
    let fits = select(0u, (words - fixed) / p.costs.w, words > fixed);
    let step = p.steps.x;
    let pages_wanted = ((5u * queue_max + 32u * step - 1u) / (32u * step)) * step;
    let pages = min(min(tiles, fits), max(step, pages_wanted));
    refraction_decision[0] = RefractionDecision(chunks, rounds, pixels, pages, blocks, full, 0u, 0u);
}
