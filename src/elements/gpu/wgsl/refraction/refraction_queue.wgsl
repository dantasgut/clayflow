// Fila da refração (spec 034, R1): uma invocação por pixel; os pixels com pedido entram na fila compacta (o texel k
// guarda o índice linear do k-ésimo, na largura do canvas linha a linha) pela contagem atômica — o traçado depois é
// despachado só para eles (argumentos indiretos derivados da contagem). A ordem da fila varia entre quadros; nada do
// traçado depende dela (a semente de cada caminho é o pixel).
// A contagem vai também para o estado do quadro (`refraction_frame_out`, texel `REFRACTION_FRAME_COUNT`): o traçado
// ignora as invocações além dela.
// Em meia resolução (spec 039 refeita, `refraction_block.wgsl`): só o representante do bloco 2×2 no quadro entra.
// Com as luzes mudando entram os quatro pixels do bloco (`refraction_block_traced`): os representantes do começo da fila
// para a frente e os outros do fim para trás (`REFRACTION_QUEUE_LEADS`, `REFRACTION_QUEUE_EXTRAS` da contagem) — se os
// blocos despachados não cobrem a fila (a medida dela é de quadros atrás), ficam de fora os outros, nunca um
// representante.
// A folha de água ampla vista de cima (`REFRACTION_REQUEST_SHEET`, spec 050) não entra na fila: com a câmera fora de
// todo meio (`refraction_queue_sheets`: a pilha de meios dela no estado do quadro anterior), a óptica de orçamento fixo
// a traça por bloco (`refraction_sheet.wgsl`); os representantes dela são só contados (`REFRACTION_QUEUE_SHEETS`), e a
// decisão e a contagem vão ao estado do quadro (z e w do texel da contagem).
// Requer: WORKGROUP_SIZE, REFRACTION_REQUEST_VALID, REFRACTION_REQUEST_REFLECT, REFRACTION_REQUEST_SHEET, refraction,
// REFRACTION_FRAME_COUNT, REFRACTION_FRAME_CAMERA, refraction_block, refraction_ends, refraction_request,
// refraction_queue_out, refraction_queue_count, refraction_frame_out, refraction_frame (o estado do quadro anterior).

/** As palavras da contagem (`SetCount`, as de folga) com os representantes e com os outros pixels da fila. */
const REFRACTION_QUEUE_LEADS: u32 = 9u;
const REFRACTION_QUEUE_EXTRAS: u32 = 10u;
/** A palavra da contagem com os representantes de folha de água ampla do quadro (fora da fila). */
const REFRACTION_QUEUE_SHEETS: u32 = 11u;

/**
 * As folhas de água ampla saem da fila neste quadro: a refração ligada e a câmera fora de todo meio — pelo que o
 * traçado do quadro anterior gravou (`REFRACTION_FRAME_CAMERA`: x a marca de gravado, y os meios da câmera); sem
 * gravação ainda, fora.
 */
fn refraction_queue_sheets() -> bool {
    if (refraction.enabled == 0u) { return false; }
    let camera = textureLoad(refraction_frame, vec2u(REFRACTION_FRAME_CAMERA, 0u), 0);
    return camera.x == 0u || camera.y == 0u;
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn refraction_queue_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let size = textureDimensions(refraction_request);
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= size.x * size.y) { return; }
    let pixel = vec2u(i % size.x, i / size.x);
    refraction_ends_sweep(pixel, size);
    if (!refraction_block_traced(pixel, size)) { return; }
    let lead = refraction_block_lead(pixel, size);
    // Cada pedido com o caminho de luz dele ligado: a refração dos transmissivos, o reflexo dos opacos lisos.
    let marks = textureLoad(refraction_request, pixel, 0).y;
    let reflects = (marks & REFRACTION_REQUEST_REFLECT) != 0u;
    if (select(refraction.enabled, refraction.reflection, reflects) == 0u) { return; }
    if ((marks & REFRACTION_REQUEST_SHEET) != 0u && refraction_queue_sheets()) {
        if (lead) { atomicAdd(&refraction_queue_count[REFRACTION_QUEUE_SHEETS], 1u); }
        return;
    }
    // A página dos fins de caminho do ladrilho do pixel traçado (`refraction_ends.wgsl`).
    refraction_ends_claim(pixel, size);
    var k = 0u;
    if (lead) {
        k = atomicAdd(&refraction_queue_count[REFRACTION_QUEUE_LEADS], 1u);
    } else {
        k = size.x * size.y - 1u - atomicAdd(&refraction_queue_count[REFRACTION_QUEUE_EXTRAS], 1u);
    }
    textureStore(refraction_queue_out, vec2u(k % size.x, k / size.x), vec4u(i, 0u, 0u, 0u));
}

@compute @workgroup_size(1)
fn refraction_queue_count_main() {
    refraction_ends_turn(textureDimensions(refraction_request));
    // A contagem da fila (a palavra 0, de onde saem os argumentos do traçado) e, no estado do quadro, ela e a dos
    // representantes (o traçado lê os outros do fim da fila).
    let leads = atomicLoad(&refraction_queue_count[REFRACTION_QUEUE_LEADS]);
    let total = leads + atomicLoad(&refraction_queue_count[REFRACTION_QUEUE_EXTRAS]);
    atomicStore(&refraction_queue_count[0], total);
    textureStore(refraction_frame_out, vec2u(REFRACTION_FRAME_COUNT, 0u), vec4u(total, leads,
        select(0u, 1u, refraction_queue_sheets()), atomicLoad(&refraction_queue_count[REFRACTION_QUEUE_SHEETS])));
}
