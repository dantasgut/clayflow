// A luz ou a cena que mudou (spec 034, T059, T060e; constituição VII): uma invocação por quadro, antes dos raios. A luz
// vem do estado das fontes da cena (`lights_changed_coarse`, spec 042: o detector único, pela folga larga — o tipo, a
// sombra, a intensidade ou a cor mais de 3 %, a direção mais de 1° ou a posição mais de 1 cm, ou outra contagem de
// luzes; o sol que anda devagar, abaixo da folga a cada quadro, muda quando se afasta do retrato guardado) e abre
// `GI_CHANGE_FRAMES` quadros de resposta; o envio de um pool da cena no quadro (`gi.bounces.z`, do evento
// `poolWritten`) abre os mesmos quadros. Grava a fatia do quadro (`gi_change`): os quadros que faltam da resposta da
// luz e da cena e, na palavra 4, a maior — que o `ProbeFlow` copia para `gi.bounces.z`, lido pelos acúmulos
// (`gi_response`). Na palavra 5, os mesmos quadros com a marca da cena (`GI_CHANGE_SCENE`) enquanto ela muda — copiada
// para `gi.counts.z`: nesses quadros as sondas de tela medem a mudança da luz pelos raios guardados (`gi_screen_kept`),
// recalculando a luz onde eles bateram ou, com a cena mudando, lançando-os de novo.
// Requer: WORKGROUP_SIZE, gi, gi_common, GI_CHANGE_FRAMES, light_state_read, gi_change, gi_change_previous.

@compute @workgroup_size(WORKGROUP_SIZE)
fn gi_change_main(@builtin(local_invocation_index) lid: u32) {
    if (lid != 0u) { return; }
    // A mudança deste quadro (a janela de um quadro); a primeira guarda das luzes não é mudança (`light_state.wgsl`).
    let light = select(max(gi_change_previous[0], 1u) - 1u, GI_CHANGE_FRAMES, lights_changed_coarse(1u));
    let scene = select(max(gi_change_previous[1], 1u) - 1u, GI_CHANGE_FRAMES, gi.bounces.z != 0u);
    gi_change[0] = light;
    gi_change[1] = scene;
    gi_change[2] = 0u;
    gi_change[3] = 1u;
    gi_change[4] = max(light, scene);
    gi_change[5] = max(light, scene) | select(0u, GI_CHANGE_SCENE, scene != 0u);
}
