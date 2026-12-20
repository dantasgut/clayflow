// A amostra de superfície (spec 009): o que a função do ponto `material` recebe — posição de mundo, normal, uv da
// geometria, tempo simulado e, nas superfícies com geometria diferencial (spec 010), a primeira forma E, F, G, as
// curvaturas K, H, k₁, k₂ e a direção principal de k₁ em mundo (zeros nas outras geometrias); a largura do pixel ou do
// cone e as derivadas do uv (spec 034); as tangentes do uv (spec 011). O ponto `displacement` (spec 011) recebe a mesma
// amostra, preenchida para o vértice de uma superfície paramétrica (posição e normal locais; o passo da malha no lugar
// das derivadas do uv).
// Requer: world_point.

struct SurfaceSample {
    // A posição de mundo absoluta (spec 044: em f32, a do referencial do quadro mais a posição absoluta da câmera —
    // exata perto da origem; os índices inteiros dos padrões por posição vêm na fase 6). É a entrada dos materiais.
    world_position: vec3f,
    normal: vec3f,
    uv: vec2f,
    time: f32,
    metric: vec3f,
    curvature: vec4f,
    principal: vec3f,
    // Largura no mundo do que o pixel (no desenho) ou o cone do raio (nos acertos) cobre no ponto, e as derivadas do uv
    // na tela (no acerto, isotrópicas pela razão de áreas uv/mundo do triângulo) — para filtrar padrões e texturas
    // na origem (spec 034, H6). Zero onde não há pixel nem cone (kernels sem câmera).
    footprint: f32,
    duvdx: vec2f,
    duvdy: vec2f,
    // Tangentes do uv em mundo (spec 011): ∂posição/∂u e ∂posição/∂v, metros por unidade de uv — o referencial dos
    // padrões de superfície com relevo (`surface.uvSpace`, `surface.bump`) e a direção dos fios e das ranhuras. No
    // desenho, das derivadas de tela da posição e do uv; zero nos acertos dos raios e nos kernels sem câmera (o relevo
    // some ali, a cor do padrão continua).
    dpdu: vec3f,
    dpdv: vec3f,
    // A posição no objeto (spec 011): a do vértice antes da transformação de mundo — a coordenada dos padrões maciços
    // (`surface.solidSpace`: a madeira talhada de um bloco), que acompanha o objeto quando ele se move — e as tangentes
    // do uv nela (∂posição no objeto/∂u e ∂v). Nos acertos dos raios: a posição de mundo e tangentes zero (o padrão
    // coincide com o do desenho só no objeto sem transformação; o relevo some ali).
    object_position: vec3f,
    dodu: vec3f,
    dodv: vec3f,
    // A posição no referencial do quadro (a câmera ativa, spec 044): a que o motor guarda para iluminar depois (a onda
    // dos acertos).
    frame_position: vec3f,
    // A posição de mundo em duas partes (spec 044): o bloco e a parte local da câmera mais a posição no quadro — a
    // entrada `world_position` dos grafos (`WorldPoint`): os nós de rede tiram dela a célula exata.
    world: WorldPoint,
    // Os atributos por vértice da geometria de um grafo, interpolados (spec 049): oito números, nos canais que a
    // geometria declara (`attributeChannels`). Zero nas outras geometrias e nos acertos dos raios.
    attributes0: vec4f,
    attributes1: vec4f,
}
