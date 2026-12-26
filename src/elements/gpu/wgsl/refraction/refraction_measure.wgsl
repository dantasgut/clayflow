// As medidas do traçado da refração (spec 034, T065f; spec 011, T114; spec 042: estado entre quadros só pela série
// temporal). A cada quadro, depois do traçado: a contagem da fila do quadro e as rodadas ao fim das quais ainda havia
// caminho vivo entram numa janela das últimas `REFRACTION_MEASURE_WINDOW` leituras (a série `refraction_measure`: a
// fatia do quadro anterior lida, a do quadro escrita). A maior de cada uma é o que a CPU lê de volta
// (`refraction_decision`), com a tela e o teto de rodadas para que foram medidas: dimensionar os blocos, as rodadas,
// as vagas e as páginas é gerenciamento do estágio (`RefractionFlow`), não deste kernel.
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

    // Os representantes de folha de água ampla do quadro (a palavra 11 da contagem, `REFRACTION_QUEUE_SHEETS`).
    refraction_decision[0] = RefractionDecision(queue_max, rounds_max, p.sizes.x, p.rounds.x,
        refraction_queue_count_read[11]);
}
