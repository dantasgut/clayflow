// Referencial do mapa de sombra virtual no quadro (spec 034, T060; spec 013: as vistas em perspectiva das luzes de foco e
// pontuais, em `shadow_matrix_local`): para cada luz direcional que projeta, a base do
// espaço da luz (x e y no plano da luz; z na direção dela, com o "para cima" trocado na luz vertical), a câmera nesse
// espaço, os níveis ativos (do primeiro, de meio lado `firstLevelRadius`, até cobrir o plano distante da câmera), a meia
// faixa de profundidade de uma página (o plano distante) e a sequência do antisserrilhado (a rotação da penumbra e o
// deslocamento das amostras dentro do texel). O referencial do quadro anterior (atraso 1 da série) diz se o cache das
// páginas vale: a luz na direção do cache (até `SHADOW_CACHE_TURN`), o primeiro nível, as páginas por nível e o atlas
// iguais, e a série contínua (a idade dela, em `shadow_params.continuous`) — senão `direction.w` = 1 e o estágio de sombra recomeça as páginas. Enquanto vale, o
// referencial é o da direção do cache.
// A vista no atlas único (spec 013): o mapa traz o índice da faixa dele (`view`) e o atlas, as faixas (`light_view_atlas_params`);
// o referencial leva a primeira palavra da tabela e dos pedidos da vista e a das páginas físicas. A faixa ou o
// reservatório mudados também recomeçam o cache. A luz com `castShadow` desligado, ou o mapa sem vista (acima do teto),
// fica com o referencial vazio (nenhum nível): nada é pedido, alocado nem lido.
// As entradas estão em `shadow_matrix_eye.wgsl` (a câmera ativa, pelo pool das matrizes) e `shadow_matrix_origin.wgsl`
// (sem câmera: os níveis em volta da origem e a vista-projeção zero).
// Requer: structs Light, ShadowMap, ShadowMatrix, ShadowRecord, ShadowMatrixInstance, ShadowMatrixParams, LightViewAtlas;
// constants, sampling, time, position_block, wide_int.

/**
 * Quanto a direção da luz pode se afastar da do cache das páginas sem ele recomeçar (rad): 10⁻⁴ (0,006°) desloca a
 * sombra 0,1 mm por metro entre quem a projeta e quem a recebe — abaixo do texel do nível mais fino. Além disso, a
 * sombra é redesenhada na direção de agora.
 */
const SHADOW_CACHE_TURN: f32 = 1.0e-4;

/**
 * A posição da sequência da amostra no quadro (spec 034): xy = a rotação do padrão 3×3 da penumbra (cosseno, seno; até
 * um quarto de volta, a simetria da grade), zw = o deslocamento da grade do mapa em texels (cada eixo em [−½, ½)).
 * Halton (11; 5, 7) a partir do índice 1, pelo quadro do relógio da cena. Sem sequência (`shadow_params.sequence` 0),
 * nenhum dos dois.
 */
fn shadow_matrix_sample() -> vec4f {
    if (shadow_params.sequence == 0u) { return vec4f(1.0, 0.0, 0.0, 0.0); }
    let i = time.frame % shadow_params.sequence + 1u;
    let angle = 0.5 * PI * sample_halton(i, 11u);
    return vec4f(cos(angle), sin(angle), sample_halton(i, 5u) - 0.5, sample_halton(i, 7u) - 0.5);
}

/** O referencial do quadro anterior foi gravado no quadro imediatamente anterior? A série temporal é quem diz. */
fn shadow_matrix_continues() -> bool {
    return shadow_params.continuous == 1u;
}

/** A luz `i` da lista sem referencial na vista `j` do quadro (a vista sem câmera): nenhum nível. */
fn shadow_matrix_clear(i: u32, j: u32) {
    if (i >= shadow_params.count) { return; }
    let r = shadow_records[shadow_list[shadow_params.first + i].record];
    var none: ShadowMatrix;
    none.direction = vec4f(0.0, 0.0, 0.0, 1.0);
    shadow_matrices[r.matrixSlot + j] = none;
}

/**
 * O referencial da luz `i` da lista na vista `j` do quadro (spec 044, US6: um por vista, em slots seguidos a partir de
 * `matrixSlot`), com a câmera da vista em `eye` e a vista-projeção `view_projection`; `lens` = (o plano
 * distante da câmera, o ângulo de um pixel dela em perspectiva, o tamanho de um pixel na ortográfica). O referencial do
 * quadro (spec 044) é a câmera ativa: `(ref_block, ref_origin)` é a posição dela em duas partes e `eye`, a da câmera da
 * vista a partir dela (0 na principal). Os pontos chegam relativos à ativa. Na luz direcional, as páginas continuam presas à origem do mundo: a posição da câmera girada para o
 * plano da luz e a página exata dela no nível mais grosso ativo saem da conta inteira (`wide_int`); o canto dessa
 * página é o de onde contam as coordenadas do quadro (`originPage`), e a câmera fica a menos de uma página dele.
 */
fn shadow_matrix_write(i: u32, j: u32, eye: vec3f, view_projection: mat4x4f, lens: vec3f, ref_block: vec4i, ref_origin: vec3f) {
    if (i >= shadow_params.count) { return; }
    let r = shadow_records[shadow_list[shadow_params.first + i].record];
    let map = shadow_maps[r.shadowSlot];
    let emitter = lights[r.lightSlot];
    let source = light_sources[r.lightSlot];
    let source_origin = block_absolute(source.block.xyz, source.position.xyz);
    if (emitter.castShadow == 0u || map.view >= light_view_atlas_params.views) {
        // Fora das vistas vivas: o referencial vazio, com o cache por recomeçar quando voltar.
        var none: ShadowMatrix;
        none.direction = vec4f(0.0, 0.0, 0.0, 1.0);
        shadow_matrices[r.matrixSlot + j] = none;
        return;
    }
    let previous = shadow_matrices_previous[r.matrixSlot + j];
    // A faixa: a da vista do quadro na luz direcional (os níveis em volta da câmera de cada vista); a mesma para todas
    // as vistas nas luzes locais (as páginas são do espaço da luz).
    let strip = map.view + select(0u, j, emitter.kind == 0u);
    if (strip >= light_view_atlas_params.views) {
        var none: ShadowMatrix;
        none.direction = vec4f(0.0, 0.0, 0.0, 1.0);
        shadow_matrices[r.matrixSlot + j] = none;
        return;
    }
    let table_base = strip * light_view_atlas_params.stripTableWords;
    let request_base = strip * light_view_atlas_params.stripRequestWords;
    if (emitter.kind != 0u) {
        var local = shadow_matrix_local(emitter, map, previous, eye, view_projection, lens, table_base, request_base,
            source_origin);
        local.refBlock = ref_block;
        local.refOrigin = vec4f(ref_origin, 0.0);
        shadow_matrices[r.matrixSlot + j] = local;
        return;
    }
    let light = normalize(emitter.direction.xyz);
    // A direção com que as páginas do cache foram desenhadas (não a do quadro anterior): a luz que gira devagar não
    // acumula desvio quadro a quadro — passado o limiar desde ela (`SHADOW_CACHE_TURN`), o cache recomeça com a direção
    // de agora.
    let turn = light - previous.cacheDirection.xyz;
    let same = shadow_matrix_continues()
        && dot(turn, turn) < SHADOW_CACHE_TURN * SHADOW_CACHE_TURN
        && previous.firstLevelRadius == map.firstLevelRadius
        && previous.pagesPerLevel == map.pagesPerLevel
        && previous.atlasPages == light_view_atlas_params.atlasPages
        && previous.tableBase == table_base
        && previous.requestBase == request_base
        && previous.pagesBase == light_view_atlas_params.pagesBase
        && sv_levels(previous) != 0u;
    // Enquanto o cache vale, o referencial é o das páginas dele: as páginas, os retângulos das instâncias e a leitura da
    // imagem no mesmo plano da luz (com o da direção de agora, cada quadro abaixo do limiar moveria todos os retângulos
    // e sujaria todas as páginas, lidas num plano que não é o do desenho delas).
    let keep = same;
    let dir = select(light, previous.cacheDirection.xyz, keep);
    let up = select(vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), abs(dir.y) > 0.99);
    let x = normalize(cross(up, dir));
    let y = cross(dir, x);
    let far = max(lens.x, map.firstLevelRadius);
    let levels = u32(clamp(ceil(log2(far / map.firstLevelRadius)) + 1.0, 1.0, f32(SV_MAX_LEVELS)));
    // A câmera no plano da luz, exata (spec 044, R4 revisto): a posição em duas partes em ponto fixo, o produto exato por
    // cada linha da rotação e a página dela no primeiro nível — a conta inteira, igual em todo compilador. As coordenadas
    // do quadro contam do canto dessa página: perto da câmera, menos de uma página fina (a exatidão do f32 do nível mais
    // fino); cada nível soma o resto inteiro da divisão por 2^k (`sv_level_offset`).
    let unit = 2.0 * (map.firstLevelRadius * exp2(0.0)) / f32(map.pagesPerLevel);
    // A câmera da vista: a ativa mais `eye` (a parte local soma em f32; o bloco é o da ativa).
    let px = wi_position(ref_block.x, ref_origin.x + eye.x);
    let py = wi_position(ref_block.y, ref_origin.y + eye.y);
    let pz = wi_position(ref_block.z, ref_origin.z + eye.z);
    let cx = wi_cell(wi_add(wi_add(wi_mul_f32(px, x.x), wi_mul_f32(py, x.y)), wi_mul_f32(pz, x.z)), unit);
    let cy = wi_cell(wi_add(wi_add(wi_mul_f32(px, y.x), wi_mul_f32(py, y.y)), wi_mul_f32(pz, y.z)), unit);
    let cz = wi_cell(wi_add(wi_add(wi_mul_f32(px, dir.x), wi_mul_f32(py, dir.y)), wi_mul_f32(pz, dir.z)), unit);
    // Mundo → luz: as linhas são x, y e a direção (rotação); a translação leva a câmera da vista ao que ela dista do
    // canto (menos de uma página fina): os pontos chegam relativos à câmera ativa, e a da vista está em `eye`.
    let camera = vec3f(cx.rest, cy.rest, cz.rest);
    let view = mat4x4f(
        vec4f(x.x, y.x, dir.x, 0.0),
        vec4f(x.y, y.y, dir.y, 0.0),
        vec4f(x.z, y.z, dir.z, 0.0),
        vec4f(camera - (mat3x3f(vec3f(x.x, y.x, dir.x), vec3f(x.y, y.y, dir.y), vec3f(x.z, y.z, dir.z)) * eye), 1.0),
    );
    var m: ShadowMatrix;
    m.lightView = view;
    m.viewProjection = view_projection;
    m.camera = vec4f((view * vec4f(eye, 1.0)).xyz, f32(levels));
    m.direction = vec4f(dir, select(1.0, 0.0, keep));
    m.originPage = vec4i(cx.index, cy.index, cz.index, 0);
    m.cacheDirection = vec4f(dir, 0.0);
    let seq = shadow_matrix_sample();
    m.kernelRotation = seq.xy;
    m.texelJitter = seq.zw;
    m.firstLevelRadius = map.firstLevelRadius;
    m.depthRange = far;
    m.pagesPerLevel = map.pagesPerLevel;
    m.atlasPages = light_view_atlas_params.atlasPages;
    m.tableBase = table_base;
    m.requestBase = request_base;
    m.pagesBase = light_view_atlas_params.pagesBase;
    // A vista ortográfica da luz direcional (as vistas em perspectiva, de foco e pontual, têm a origem e os planos).
    m.kind = 0u;
    m.origin = vec4f(0.0);
    m.near = 0.0;
    m.far = 0.0;
    m.eye = vec4f(eye, lens.z);
    m.pixel = lens.y;
    m.views = 1u;
    m.stripWords = light_view_atlas_params.stripTableWords;
    m.bias = map.bias;
    m.normalBias = map.normalBias;
    m.penumbraSamples = map.penumbraSamples;
    m.refBlock = ref_block;
    m.refOrigin = vec4f(ref_origin, 0.0);
    shadow_matrices[r.matrixSlot + j] = m;
}

/** O plano próximo de uma vista em perspectiva, como fração do alcance dela (o que está mais perto da luz não projeta). */
const SHADOW_LOCAL_NEAR: f32 = 1.0e-3;

/**
 * O referencial em perspectiva de uma luz local (spec 013, R4): a de foco (uma vista, o eixo na direção dela e a
 * abertura do cone externo) e a pontual (seis vistas de 90°, as faces do cubo em volta da posição: o referencial guarda a
 * origem e a faixa da primeira, e `sv_face` dá o de cada face). A origem na luz; o tronco vai de uma fração do alcance
 * (`SHADOW_LOCAL_NEAR`) ao alcance (sem alcance, o plano distante da câmera); os níveis são os de resolução do tronco
 * (⌊log₂ N⌋). O cache das páginas vale enquanto a luz não muda de lugar, de eixo, de abertura nem de alcance — a câmera
 * pode andar: as páginas são do espaço da luz. A câmera entra só no nível pela resolução na tela (`eye`, `pixel`).
 */
fn shadow_matrix_local(
    emitter: Light,
    map: ShadowMap,
    previous: ShadowMatrix,
    eye: vec3f,
    view_projection: mat4x4f,
    lens: vec3f,
    table_base: u32,
    request_base: u32,
    source_origin: vec3f,
) -> ShadowMatrix {
    let spot = emitter.kind == 2u;
    // A origem relativa à câmera (as contas da vista); a validade do cache pela absoluta, que não muda quando a câmera
    // anda (spec 044).
    let origin = emitter.position.xyz;
    // O eixo da vista: a direção da luz de foco; na pontual, o da primeira face.
    let axis = select(sv_cube_axis(0u), normalize(emitter.direction.xyz), spot);
    let tan_half = select(1.0, tan(clamp(emitter.cones.y, 1.0e-3, SV_CONE_MAX)), spot);
    let far = select(max(lens.x, 1.0e-3), emitter.range, emitter.range > 0.0);
    let near = far * SHADOW_LOCAL_NEAR;
    let views = select(6u, 1u, spot);
    let same = shadow_matrix_continues()
        && previous.kind == 1u
        && all(previous.sourceOrigin == vec4f(source_origin, tan_half))
        && all(previous.cacheDirection.xyz == axis)
        && previous.near == near
        && previous.far == far
        && previous.views == views
        && previous.pagesPerLevel == map.pagesPerLevel
        && previous.atlasPages == light_view_atlas_params.atlasPages
        && previous.tableBase == table_base
        && previous.requestBase == request_base
        && previous.pagesBase == light_view_atlas_params.pagesBase
        && previous.stripWords == light_view_atlas_params.stripTableWords
        && sv_levels(previous) != 0u;
    let levels = max(u32(floor(log2(f32(max(map.pagesPerLevel, 2u))))), 1u);
    var m: ShadowMatrix;
    m.lightView = sv_frame(axis, origin);
    m.viewProjection = view_projection;
    // O centro do tronco no plano da vista e a referência de profundidade das páginas (o meio do tronco).
    m.camera = vec4f(0.0, 0.0, 0.5 * (near + far), f32(levels));
    m.direction = vec4f(axis, select(1.0, 0.0, same));
    m.cacheDirection = vec4f(axis, 0.0);
    let seq = shadow_matrix_sample();
    m.kernelRotation = seq.xy;
    m.texelJitter = seq.zw;
    // O tronco tem meio lado 1 no plano da vista.
    m.firstLevelRadius = 1.0;
    m.depthRange = 0.5 * (far - near);
    m.pagesPerLevel = map.pagesPerLevel;
    m.atlasPages = light_view_atlas_params.atlasPages;
    m.tableBase = table_base;
    m.requestBase = request_base;
    m.pagesBase = light_view_atlas_params.pagesBase;
    m.kind = 1u;
    m.origin = vec4f(origin, tan_half);
    m.sourceOrigin = vec4f(source_origin, tan_half);
    m.near = near;
    m.far = far;
    m.eye = vec4f(eye, lens.z);
    m.pixel = lens.y;
    m.views = views;
    m.stripWords = light_view_atlas_params.stripTableWords;
    m.bias = map.bias;
    m.normalBias = map.normalBias;
    m.penumbraSamples = map.penumbraSamples;
    return m;
}
