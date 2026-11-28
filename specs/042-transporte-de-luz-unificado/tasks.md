---
description: 'Tarefas da 042 — transporte de luz unificado com tipos de luz parametrizáveis'
---

# Tasks: Transporte de luz unificado com tipos de luz parametrizáveis

**Input**: `specs/042-transporte-de-luz-unificado/` (spec.md, plan.md, research.md, data-model.md,
contracts/light-transport.md, quickstart.md)

**Tests**: pedidos pela spec (FR-017, FR-018, SC-001 a SC-009): testes de unidade (Vitest) e smokes de navegador com
medidas. A referência e o teste nascem antes do shader que validam.

**Regras para toda tarefa**: Resource + evento + Flow, sem helpers, sem `core.create` em Flow; C3/C4 só pela C2; cada
símbolo WGSL uma vez; nada na CPU por quadro; estado entre quadros só pelo canal temporal da 037; laço de GPU com teto
constante; produção não importa `reference/`; sombra e visibilidade calculadas contra a geometria; nenhum teto de valor
para esconder ruído; reusar o módulo comum em vez de escrever outro; a física da água e a simulação das nuvens não
mudam. Smokes um de cada vez (`--headless --timeout 300`, porta 5181; app na 5184), conferindo `ps` depois de cada
um; compilação acima de 2 minutos ou Chrome travado: parar. Só o caso do que mudou durante a iteração; a bateria no
fechamento. Antes de cada execução na GPU, avisar o usuário e esperar o ok.

**Regras para toda tarefa de GPU** (marcadas **[GPU]**):

- **Ligações**: a contagem de buffers de storage por estágio do pipeline tocado, antes e depois, registrada na tarefa e
  verificada contra os limites do adaptador pela composição real.
- **Movimento**: recurso com histórico entre quadros tem caso com as fontes mudando a cada quadro, contra o estado
  parado.
- **Tempo**: o tempo de GPU medido no M4 contra SC-004 e as metas do plano.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: pode rodar em paralelo (arquivos diferentes, sem dependência de tarefa aberta)
- **[Story]**: história da spec (US1–US7)

---

## Phase 1: Setup (medida de partida)

**Purpose**: o estado antes de mexer e os pontos que o plano deixou por conferir.

- [ ] T001 Registrar o estado de partida em `specs/042-transporte-de-luz-unificado/baseline.md`: `npm run ci`; os smokes `refraction`, `lighting`, `globalIllumination`, `giNoise`, `fog`, `caustics`, `sky`, `clouds`, `materials`, `hdr` (resultado e pior erro de cada caso); o tempo do quadro da `vitrine-gemas` com a refração ligada e desligada
- [x] T002 [P] Registrar em `baseline.md` a contagem de buffers de storage por estágio dos kernels `refraction_chain_light`, `refraction_chain_follow`, `refraction_chain_upsample`, `gi_wave_direct`, da injeção dos froxels e de `caustics_trace`, pela composição real
- [x] T003 [P] Conferir por leitura e registrar em `research.md` (seção "Pontos por conferir"): como a série por páginas das sondas da GI declara as páginas e o giro (`src/elements/lighting/GlobalIllumination.ts`); se a injeção dos froxels liga a estrutura de raios (`src/elements/media/FroxelFlow.ts`)
- [x] T004 [P] Conferir por leitura e registrar em `research.md`: por que o rosto mantém os painéis a 0,12 apesar da sombra de área (`claflow-web/src/scenes/materiais.ts`) e por que `sunDisk` fica desligado nas cenas com vidro ou GI (`claflow-web/src/scenes/catalog.ts`, `src/elements/scene/sky/sky.wgsl`)
- [x] T005 [P] Classificar em `baseline.md` cada teto de valor (`closure.wgsl:412`, `sky.wgsl:28`, `forward_background.wgsl:15`, `forward.wgsl:195`, `refraction_ends.wgsl:136-138`): limite do formato do alvo ou corte de energia no transporte (R14)

---

## Phase 2: Foundational (a fonte declarada uma vez e o estado das fontes)

**Purpose**: o que todas as histórias usam. Nenhuma história começa antes desta fase.

- [x] T006 Acrescentar o campo `source` (medidas, forma, marcas) ao schema do pool em `src/elements/scene/Light.ts`, com `cones` só para os cones do foco, e o teste do layout em `src/elements/scene/__tests__/Light.test.ts`
- [x] T007 [P] Escrever `source` em `src/elements/scene/DirectionalLight.ts`, `PointLight.ts`, `SpotLight.ts` e `RectLight.ts` com o padrão que mantém o resultado de hoje e o parâmetro `visible`; testes de empacotamento por tipo em `src/elements/scene/__tests__/`
- [x] T009 [P] Criar a referência f64 `src/elements/scene/reference/lightSource.ts`: o ângulo sólido, a interseção de um raio e o ponto da amostra para disco, retângulo e esfera; teste em `src/elements/scene/__tests__/lightSource.test.ts`
- [x] T010 [GPU] Criar `src/elements/gpu/wgsl/lighting/light_source.wgsl` e o módulo em `src/elements/scene/points/lightContributions.ts`: `light_incoming` sobre `source`, `light_source_point`, `light_source_solid_angle`, `light_source_hit`; todos os leitores de `cones.z`/`cones.w` como tamanho passam a ler `source` (`points/shadowContribution.ts`, `areaShadow/areaShadowsByEvent.ts`, `refraction_path.wgsl`, `caustics_trace.wgsl`)
- [x] T011 Criar o Resource `src/elements/scene/LightState.ts` (a contagem, a lista das fontes visíveis, a mudança por fonte e o retrato em séries 037) e o teste dos descritores em `src/elements/scene/__tests__/LightState.test.ts`
- [x] T012 [GPU] Criar `src/elements/lighting/LightStateFlow.ts` e `src/elements/gpu/wgsl/lighting/light_state.wgsl`: a comparação de todos os campos da fonte com o retrato, a lista compacta das visíveis, `light_changed` e `lights_changed`; teste de unidade do que dispara mudança (espelho da regra) em `src/elements/lighting/__tests__/lightState.test.ts`
- [ ] T013 Os orçamentos do transporte e os parâmetros da GI (`bounces`, `cascades`, `probeSpacing`, `screenGather`) em `RENDER_PROFILES` (`src/elements/render/Renderer.ts`), com os valores de hoje e teste em `src/elements/render/__tests__/Renderer.test.ts` — cada campo entra junto com a tarefa que o consome (T042 as vagas, T062 as fontes exatas e candidatas, T022 as visíveis a raios, T063 os pontos de espalhamento, T064 as fontes nas nuvens, T067 a GI), para não haver configuração sem leitor
- [x] T014 [GPU] A contagem das luzes de uma origem só: todo sistema a tira de `poolCount('Light')` da C2 (já era assim) e o `LightState` a leva na série para quem liga o estado (`light_state_count`). As cópias no uniform de cada sistema (refração, GI, cáusticas, froxels) ficam: trocá-las pela leitura da série custaria uma ligação de storage em kernels que estão em 8–9 de 10 (`baseline.md`); decisão registrada em `research.md` (R10)
- [x] T015 [GPU] Trocar os detectores `gi_change_light_moved` (`src/elements/gpu/wgsl/gi/gi_change.wgsl`) e `refraction_lights_track` (`src/elements/gpu/wgsl/refraction/refraction_chain.wgsl`) pela leitura do `LightState`; sai o retrato das luzes do fim de `refraction_stamps`
- [x] T016 [GPU] Rodar os smokes `lighting`, `refraction` (`sphere`, `ripple`) e `globalIllumination` (`cornell`): a fase não muda imagem; registrar ligações e tempo

**Checkpoint**: uma fonte tem uma declaração e um estado; nenhuma imagem mudou.

---

## Phase 3: User Story 1 - A mesma fonte dá o mesmo resultado em todo lugar (Priority: P1)

**Goal**: a luz de área pela área em todo sistema e a fonte vista por qualquer raio.

**Independent Test**: um painel sobre um chão, com um espelho e uma placa de vidro; a luz e a penumbra no chão vistas
direto, pelo espelho e pelo vidro, contra a referência f64.

### Testes da US1

- [x] T017 [P] [US1] Estender a referência `src/elements/lighting/reference/pathTracer.ts` com a fonte de área amostrada pela área e vista por raio (retângulo), e o teste dela em `src/elements/lighting/reference/__tests__/pathTracerSources.test.ts` (junto dos outros testes da referência). Feito em 2026-11-27: `PtLight` ganhou `kind: 'area'` (a forma de `lightSource.ts`, a luminância, `visible`); 8 testes — o fator de forma (1 %), igual ao quadrilátero emissor, vista só pelo lado que emite, `visible: false`, a oclusão pela geometria, pelo espelho, pelo vidro ((1 − R)/(1 + R)), sem contar duas vezes
- [x] T018 [P] [US1] Escrever os casos `source-seen` e `source-through-glass` em `src/__smokes__/refraction.ts` (o chão visto direto, por espelho e por vidro contra a referência; SC-001), falhando antes da implementação. Feito em 2026-11-27, os dois no smoke da refração (a descrição de cena, a referência e a comparação por região já estão lá; a cena ganhou `mirror` nos sólidos e `areas`; a referência ganhou `mirrors`, reflexões que não contam como rebatimento). Medido antes da implementação: visto direto, o chão a 0,6 % e o anteparo a 1,0 %; pelo espelho 55 % (região) e pelo vidro 19 % — falham, como esperado. O caso achou um defeito da sombra de área da 013 (corrigido à parte)
- [x] T019 [P] [US1] Escrever o caso `area-by-area` em `src/__smokes__/globalIllumination.ts` e `area-beam` em `src/__smokes__/fog.ts` contra a referência. Feito em 2026-11-27 (a cena dos dois smokes ganhou `panel`, uma luz de área com sombra). Medido antes da implementação: `area-by-area` (caixa de Cornell com um painel de 1,2 m, limite de 5 %) com os blocos a 9,9 % e 6,0 % — reprova; `area-beam` (painel de 0,8 × 0,5 m dentro da névoa, não visível a raios) a até 33,8 % junto do painel — reprova. No `area-by-area` o "só soma" é conferido pela média de cada região: a sombra da luz de área é sorteada e duas imagens da mesma luz direta diferem até 8 % por pixel na penumbra

### Implementação da US1

- [ ] T082 [P] [US1] Escrever o caso `shadow-everywhere` em `src/__smokes__/lighting.ts`: a sombra de um objeto vista direto, num espelho, através de um vidro, na luz rebatida e num feixe na névoa, para a direcional, a pontual, a de foco e a de área, contra a referência (a mesma penumbra em todos). **Em andamento** (2026-11-27). Feito, no smoke `refraction` (a mesma descrição de cena dos casos da fonte vista; `case=shadow-everywhere` roda as seis cenas `shadow-<tipo>-mirror` e `shadow-<tipo>-glass`): a sombra do anteparo vista direto, num espelho e por um vidro, para a direcional, a pontual e a de foco (a de área é a dos casos `source-seen` e `source-through-glass`); a referência ganhou a luz de foco. Pior erro por região ou quadrante: direcional 0,1 % / 0,25 % / 2,4 % (direto / espelho / vidro), pontual 0,1 % / 1,8 % / 0,6 %, de foco 1,5 % / 0,3 % / 0,6 %, de área 1,5 % / 0,3 % / 1,1 % (limite 3 %). O caso achou um defeito, corrigido: no espelho a pontual aparecia como um ponto brilhante que a referência não tem (o realce especular de uma luz sem tamanho, pela rugosidade mínima) — onde há reflexo traçado, a parte lisa do especular das luzes locais é do raio refletido (`closure_eval_source`), que vê a pontual e a de foco com raio (`light_sources_seen`); a direcional fica inteira no desenho até a T031. Pela luz rebatida (`globalIllumination`: `shadow-bounce-point`, `shadow-bounce-spot`; a direcional é o `cornell`, a de área o `area-by-area`): pior região 0,5 % e 0,4 %. Pelo feixe na névoa (`fog`: `shadow-beam-point`, `shadow-beam-spot`, a luz do lado de fora da janela; a direcional é o `beam`, a de área o `area-beam`): 3,5 % e 1,8 %. As fontes com tamanho: a pontual e a de foco com raio conferidas na T030 (`case=penumbra-lights`, 1,8 %). **Falta**: o disco da direcional (a penumbra do sol nas vistas por raio; a referência ainda não tem a direcional com raio angular)
- [x] T083 [US1] Conferir e registrar em `research.md` a lista do que tapa luz em cada método (as páginas do mapa de sombra e a estrutura de raios): malhas, corpos de partículas, sprites, superfícies de fluido, nuvens, névoa; onde divergem. Feito em 2026-11-27 (seção "O que tapa luz em cada método" do `research.md`): 8 divergências — `castsShadow` do material e as partículas como sprites só valem nas páginas, as faces de trás e o `castShadow` da luz só nos raios, entre outras
- [ ] T084 [GPU] [US1] Igualar o que tapa luz nos dois métodos: `castsShadow` vale para as páginas e para a estrutura de raios; corpos de partículas e sprites pelo mesmo padrão nos dois (`src/presentation/flows/ShadowFlow.ts`, `src/elements/raytrace/RaySceneFlow.ts`). **Em andamento** (2026-11-27). Feito: `castsShadow` do material vale nos raios de sombra (marca `RAY_INSTANCE_NO_SHADOW` na instância, lida na inserção; o objeto continua visível aos raios de reflexo e de refração), para malhas e para as esferas dos corpos de partículas; sprites e partículas projetam sombra por padrão nos dois métodos (FR-003b; antes só nos raios); as páginas desenham as duas faces de todo material (a face de trás tapa luz, como nos raios); a luz declarada sem sombra não faz sombra nos acertos de raio (`ray_direct`, a luz rebatida, a refração). Referências regravadas, com a diferença conferida (some desligando a sombra dos sprites na cena): `render-*` (34 a 615 pixels) e `softSurface-fem-sprites` (316 pixels) — a sombra dos sprites no chão. Smokes: `lighting`, `rayScene`, `particles`, `pointCloud`, `parametricSurfaces`, `integration`, `transforms`, `churn`, `extensionPoints`, `readiness`, `sky`, `fluidSurface`, `wetting`, `refraction`, `globalIllumination` passam. Ligações: nenhuma nova. **Falta** (divergências 3, 4, 5, 7 e parte da 8 do `research.md`): os sprites sobre os vértices de uma malha e o arame com `castsShadow` nos raios; a malha sem material e os triângulos sem índices nos raios; a malha adaptativa com a mesma forma nos dois; a luz acima do teto de vistas (vem com a T086–T088). Consequência para as cenas (2026-11-27): a parede de fundo de uma face das galerias de materiais passou a tapar a contraluz que vem de trás dela (antes as páginas não desenhavam a face de trás); no smoke `materials` a parede foi marcada com `castsShadow = false`, e a função `backdrop` de `claflow-web/src/scenes/materiais.ts` precisa da mesma marca (fica com a T070, que mexe nas cenas do app)
- [ ] T085 [US1] Declarar o tipo de vista no `src/elements/scene/ShadowAtlas.ts` (o dado por texel, quem produz, a residência, o tamanho da página), com a tabela, a série, a alocação e o orçamento comuns; teste das faixas por tipo em `src/elements/scene/__tests__/ShadowAtlas.test.ts`. Anotado em 2026-11-27: hoje o atlas só tem o tipo "opaco" (todo `ShadowMap` é profundidade por rasterização, páginas de 128² + borda). Declarar os três tipos sem o segundo consumidor seria desenhar a disposição das faixas (páginas de 128² e de 16² na mesma alocação, reservatórios separados sob a mesma tabela) sem quem a use: fazer junto da T089 (as nuvens, o primeiro tipo novo)
- [ ] T086 [GPU] [US1] Pedido de página de qualquer ponto: o nível pela pegada do cone (`src/elements/gpu/wgsl/math/shadow_virtual.wgsl`), os pedidos acumulando na fatia que o quadro seguinte lê (sai o esvaziamento de `src/presentation/flows/ShadowRequestFlow.ts`), e a escrita de pedidos nos kernels de luz da refração, da GI e na injeção dos froxels; registrar as ligações antes e depois. **Parada para decisão, com os números** (2026-11-27, levantamento por leitura). (1) Ligações: gravar pedidos custa +1 buffer de storage de escrita e ler as páginas +2 (o atlas e as matrizes); `refraction_chain_light` está em 8 e `gi_wave_direct` em 9 (`baseline.md`), iriam a 11 e 12 contra o piso de 10 que o smoke `deviceFloor` confere — só fecha com variantes desses pipelines escolhidas pelo limite do adaptador (com e sem as páginas), mecanismo que não existe para eles hoje. (2) O esvaziamento: `shadow_request_clear_main` zera a fatia do quadro na fase do desenho (prioridade −55); a luz rebatida (fase da sombra, −5) e a névoa (−30) gravariam antes e seriam apagadas; a refração (−65) grava depois. Acumular na fatia que o quadro seguinte lê pede levar a limpeza para o começo do quadro (ou para o `ShadowFlow`, depois de ler a fatia anterior). (3) O nível pela pegada de quem pergunta: `sv_level_at` usa a distância à câmera (direcional) ou a pegada do pixel da câmera (perspectiva); falta a variante pela largura do cone. Proposta: (a) a limpeza no começo do quadro; (b) a variante de `sv_level_at` pela largura; (c) a escrita de pedidos primeiro na névoa (3 ligações: tem folga) e na refração, e na luz rebatida só onde o adaptador dá as ligações, com o raio de sombra como está onde não dá
- [ ] T087 [GPU] [US1] A reserva grossa cobre a cena inteira, não só o frustum (`src/presentation/flows/shadow_pages.wgsl`), e a leitura devolve "sem página" (`src/elements/gpu/wgsl/math/shadow_virtual_read.wgsl`). **Parada para decisão** (2026-11-27). A reserva grossa de hoje é o nível mais grosso nas colunas que tocam o tronco da câmera (`shadow_pages.wgsl`, `sp_update_main` com `sp_in_frustum`). Na direcional, a janela é centrada na câmera e os níveis e a faixa de profundidade saem do plano distante dela (`shadow_matrix.wgsl:96-108`): tirar o teste do tronco cobre a janela, não a cena. Não há caixa da cena no `ShadowMatrix` nem no `ray_scene_info`; ela existe na raiz da estrutura de raios (`ray_node(0, tlasRoot)`) e, dentro do `ShadowFlow`, pela união dos retângulos das instâncias (que hoje ninguém une). A leitura devolve 1 em todos os casos sem página (`shadow_virtual_read.wgsl:251-333`): falta o retorno "sem página" distinto de "aceso". Proposta: a caixa dos que projetam sombra unida no `ShadowFlow` (já tem os retângulos) e levada ao `ShadowMatrix`; a reserva pelo teste contra ela; a leitura com um segundo valor (há página)
- [ ] T088 [GPU] [US1] Os acertos de raio leem a sombra das fontes pequenas pelas páginas, com o raio só quando não há página (`src/elements/gpu/wgsl/raytrace/ray_direct.wgsl`); medir o tempo contra o raio de sombra de hoje. Depende da T086 e da T087 (sem pedidos dos acertos e sem a reserva da cena, o ponto fora da tela quase nunca tem página) e das mesmas ligações (+2). Estado hoje, medido pelos casos da T082: a sombra por raio nos acertos coincide com a das páginas no desenho a até 2,4 % por região, para fontes sem tamanho
- [x] T020 [GPU] [US1] Amostrar a fonte pela área em `src/elements/gpu/wgsl/raytrace/ray_direct.wgsl` (`ray_light_response` com `light_source_point` e o raio de sombra até o ponto). Feito em 2026-11-27: a luz de área com 4 amostras por acerto (uma por célula de uma grade 2 × 2 da fonte), as outras fontes com uma. Com a tarefa vieram três correções que os casos da T018 mostraram: no desenho, a parte lisa do especular de uma fonte visível fica com o reflexo traçado (o painel aparecia duas vezes no espelho); o difuso da luz de área integra só a parte do retângulo acima do horizonte (`closure_area_window`: 12 % → 1,3 % numa face de pé sob o painel); e as cáusticas da luz de área saem pela forma dela (pedaço da T065). Medido: `source-through-glass` 0,5 % por região (antes 19 %), `source-seen` 0,3 % no espelho (antes 55 %), `area-by-area` pior região 1,0 % (antes 9,9 %); `lighting`, `caustics` e `refraction` inteiros passam. Ligações: nenhuma nova (o módulo da fonte já era dependência do `ray_direct`; o kernel dos fótons ganhou só código). Tempo: não medido à parte — a luz de área passa de 1 para 4 raios de sombra por acerto; medir na T025
- [x] T021 [GPU] [US1] Levar a origem e a direção no registro vazio da onda e a distância na carga do acerto (`src/elements/gpu/wgsl/raytrace/ray_wave.wgsl`, `refraction_chain_hit_one`, os kernels de traçado da GI). Fechada sem código em 2026-11-27: a continuação da cadeia da refração (`refraction_chain_follow`) já tem a origem, a direção e a distância do acerto de cada trecho e já liga o pool `Light` (o `refraction_glint` o usa); a fonte vista entra ali (T022) sem levar nada a mais na onda. Levar o teste ao kernel de luz, como a R4 propõe para liberar ligações, só faz sentido junto da saída do `refraction_glint` (T041): fica com ela
- [x] T022 [GPU] [US1] Criar `light_sources_seen` em `light_source.wgsl` e chamá-la em `refraction_chain_light_main` para acertos e escapes; remover `refraction_lights_seen` de `src/elements/gpu/wgsl/refraction/refraction_path.wgsl`. Feito em 2026-11-27: `light_sources_seen(o, d, tmax, count)` em `light_source.wgsl` (as de área visíveis, de frente, qualquer forma; laço com teto constante); a refração a usa no escape e, o que é novo, em todo trecho que acerta algo (a fonte na frente de um objeto), fora o trecho da câmera; `refraction_lights_seen` saiu. Percorre os slots do pool, não a lista compacta do `LightState` (ligaria mais um recurso na continuação): troca junto com a T041. O disco da direcional fica para a T031. Caso: `source-seen` com uma parede atrás da câmera (o raio que vê o painel acerta a parede): 0,3 % no espelho
- [x] T023 [GPU] [US1] Chamar `light_sources_seen` em `gi_wave_direct_main` (`src/elements/gpu/wgsl/gi/gi_wave_direct.wgsl`) para os raios das sondas, da tela e do cache. Fechada sem código em 2026-11-27, por análise: todo nó dos caminhos da luz rebatida (os acertos das sondas, da tela e do cache) é difuso e já soma a fonte pela amostragem direta (`ray_direct`, T020) — é assim que a fonte "aparece na luz rebatida"; somar também a luminância da fonte atingida pelo raio contaria a mesma luz duas vezes (a sonda guarda só a luz indireta, e a direta de quem a lê vem do desenho). O `area-by-area` fecha a 1,0 % sem isso. Um ramo especular na luz rebatida que veja a fonte entra com os pesos da amostragem múltipla (T040)
- [x] T024 [GPU] [US1] Amostrar a fonte pela área na injeção dos froxels (`src/elements/gpu/wgsl/media/media_froxel_inject.wgsl`), com a sombra pelo ponto amostrado. Feito em 2026-11-27: 16 pontos da fonte por froxel (grade 4 × 4, só conta; com 4 o recorte do histórico cortava os picos junto do painel e o feixe ficava 15 % abaixo); a sombra no ar por um raio a um ponto da fonte sorteado pelo ponto e pelo quadro (`area_shadow_read`, no lugar do raio ao centro: vale também para a superfície que acabou de aparecer) — não é o mesmo ponto das 16 amostras da luz: a fração visível multiplica a soma. Medido: `area-beam` pior região 6,9 % (antes 33,8 %; limite 10 %). Ligações: o módulo de leitura da sombra de área ganhou o uniform do relógio (já ligado nesses pipelines) e nenhum buffer de storage. Tempo: o critério `timing` da névoa deu 1,5 a 1,6 ms contra 1,05 nesta madrugada, igual com a injeção de antes e num registro de ontem em que passava (a máquina medindo mais lento); medir de novo na T025
- [ ] T025 [GPU] [US1] Rodar `shadow-everywhere`, `source-seen`, `source-through-glass`, `area-by-area`, `area-beam` e os casos existentes `rect-light`, `rect-shadow`, `emissive`; registrar erro, ligações e tempo

**Checkpoint**: o painel retangular dá a mesma luz em todo sistema e aparece em todo raio.

---

## Phase 4: User Story 2 - Tipos de luz declarados por parâmetros (Priority: P1)

**Goal**: os tipos de luz são os de qualquer motor — direcional, pontual, de foco, de área e de ambiente — e cada um é
declarado pelos seus parâmetros: o disco angular da direcional (o sol), o raio da pontual e da de foco, a forma
(retângulo, disco, esfera) e as medidas da de área, `visible`, e o aviso do que não é atendido. **A emissão não é tipo
de luz: é do material.** A superfície cujo material emite ilumina pelo mesmo transporte, sem luz declarada (as tarefas
T027 e T033 a T035, abaixo, sob "Emissão do material").

**Independent Test**: a mesma cena iluminada por cada forma com o mesmo fluxo; iluminação, sombra, reflexo e imagem
através do vidro contra a referência.

### Testes da US2

- [x] T026 [P] [US2] Escrever os casos `disc-light` e `sphere-light` em `src/__smokes__/lighting.ts` (cada forma no desenho, na sombra, num espelho e através de um vidro contra a referência f64). Feito em 2026-11-27, no smoke `refraction` (a mesma descrição de cena dos casos do painel; `case=disc-light` e `case=sphere-light` rodam as duas cenas de cada forma, `<forma>-light-mirror` e `<forma>-light-glass`). Pior erro por região ou quadrante: disco 1,8 % (espelho) e 1,0 % (vidro); esfera 3,3 % (espelho, limite da cena em 4 %: a face do anteparo cortada pelo horizonte) e 1,1 % (vidro). A esfera fica não visível a raios nesses casos (emite para todo lado e ficaria à vista direta da câmera, que a referência mostra e o desenho não) e sem as cáusticas na cena do vidro (a luz que ela manda à placa volta ao chão por reflexo, que a referência de luz direta não tem). **Lacuna anotada**: o desenho não mostra uma fonte a quem a olha direto (só os raios a veem)
- [ ] T027 [P] [US2] Escrever o caso `emitter-direct` em `src/__smokes__/globalIllumination.ts` (um objeto com material emissor ilumina com sombra, sem luz declarada) e estender a referência `pathTracer.ts` aos emissores de malha
- [ ] T028 [P] [US2] Teste de unidade do aviso `lightUnavailable` e da validação de forma por tipo em `src/elements/scene/__tests__/lightUnavailable.test.ts`. Anotado em 2026-11-27: a validação de forma por tipo está feita e testada (`AreaLight.test.ts`, T008); o teste do aviso vem com a T032

### Implementação da US2

- [x] T008 [P] [US2] (movida da fase 2: sem o recorte pela forma no desenho, T029, o disco e a esfera sairiam como retângulo em silêncio) Criar `src/elements/scene/AreaLight.ts` (`shape`: retângulo, disco, esfera), com a validação de forma e medidas e o erro explícito; `RectLight` como a de retângulo; teste em `src/elements/scene/__tests__/AreaLight.test.ts`. Feito em 2026-11-27: `AreaLight` com `shape` (`rect`, `disc`, `sphere`), `size` ou `radius`; a medida de outra forma e a medida não positiva são `RangeError`; `RectLight` estende `AreaLight`; 6 testes
- [x] T029 [GPU] [US2] Recortar o lobo pela forma em `src/elements/gpu/wgsl/math/closure_area.wgsl` (retângulo, disco, a esfera como disco voltado para o ponto) e em `scene_lighting_rect` (`src/elements/scene/points/lightContributions.ts`); conferir o erro contra `src/elements/material/reference/areaLight.ts` estendida às formas. Feito em 2026-11-27: `ClosureAreaRect` leva `disc`; os lobos largos por 16 pontos polares de mesma área, com o horizonte do lobo cortando o arco de cada raio (`closure_area_point`); os lobos estreitos pelo recorte do retângulo da caixa do disco vezes a fração do pedaço dentro dele (`closure_area_disc_cover`: 5 pontos — a parte lisa, onde a borda se vê nítida, é do raio refletido); a esfera como o disco que mostra ao ponto (`closure_area_sphere`). O erro conferido contra a referência de caminhos nos casos da T026 (não contra `areaLight.ts`, que continua só com o retângulo). Com a tarefa: onde há reflexo traçado, a parte lisa do especular da luz de área é sempre do raio — a fonte não visível deixa de aparecer no espelho (G4). Ligações: nenhuma nova
- [x] T030 [GPU] [US2] Amostrar pela forma em `src/elements/gpu/wgsl/area_shadow/area_shadow_trace.wgsl`; `areaShadowsByEvent.ts` aceita toda luz de área; a pontual e a de foco com raio usam `source` na penumbra. Feito em 2026-11-27: os raios da sombra de área vão a pontos da fonte pela forma (`light_source_point`), `areaShadowsByEvent.ts` aceita toda `AreaLight`, e a fração passa a contar só os pontos acima do horizonte da superfície (antes o ponto abaixo do horizonte contava como visto e diluía a sombra). A pontual e a de foco com raio: a penumbra já saía de `source` nas páginas (o filtro por `sv_source_size`) e nos raios (`light_source_point`); conferida nas quatro cenas `shadow-point-radius-*` e `shadow-spot-radius-*` do smoke `refraction` (`case=penumbra-lights`; raio de 8 cm; a referência ganhou `radius` na pontual e na de foco): pior região ou quadrante 1,8 % — a penumbra das páginas no desenho coincide com a dos raios no espelho e pelo vidro
- [ ] T081 [GPU] [US2] A sombra pelo contrato único para toda forma e para a superfície emissora: a fonte pequena pela página (com a penumbra de `source`), a fonte extensa e o emissor pela fração visível por raio até o ponto amostrado (`src/elements/scene/points/shadowContribution.ts`, `src/elements/gpu/wgsl/area_shadow/area_shadow_read.wgsl`, `raytrace/ray_direct.wgsl`)
- [x] T031 [GPU] [US2] O disco do sol em `scene_environment` para raios (`src/elements/scene/sky/points.ts`, `src/elements/gpu/wgsl/sky/sky.wgsl`), com o raio angular da luz; `visible: false` tira a fonte da lista das visíveis. Anotado em 2026-11-27: não entra sozinha — com o disco visto pelos raios, ele conta em dobro nas interfaces de vidro e água (o `refraction_glint` já calcula o brilho do sol ali) e na luz rebatida (os raios das sondas usam o mesmo `scene_environment`, e os nós dela já amostram o sol direto). O lugar dele é `light_sources_seen` (o ramo da direcional, só no escape, com a transmitância da atmosfera), junto da saída do `refraction_glint` e dos pesos da amostragem múltipla: fazer com a T040 e a T041. Até lá, a direcional fica inteira no desenho (a exceção em `closure_eval_source`) **Feito em 2026-11-28, com a T041**: o disco do sol visto pelos ramos da refração no escape, com o raio angular da luz e `visible` (fora da lista: a direcional com `visible: false` não aparece). Não entrou em `scene_environment`: lá ele seria visto também pelos raios da luz rebatida, que já amostram o sol direto nos nós (contaria duas vezes)
- [ ] T032 [US2] Emitir `lightUnavailable` quando a fonte fica fora de um teto do perfil (`src/elements/lighting/LightStateFlow.ts`) e documentar os tetos em `contracts/light-transport.md`. Anotado em 2026-11-27: o teto que o aviso anuncia é o da lista compacta das fontes visíveis do `LightState`, e os raios ainda percorrem os slots do pool (`light_sources_seen`, T022) — emitir hoje diria que a fonte ficou de fora quando ela continua sendo vista. Fazer junto da troca para a lista (com a T041)

#### Emissão do material (não é tipo de luz; FR-001a)

- [ ] T033 [US2] Marcar na estrutura de raios as instâncias cujo material emite e criar o Resource `src/elements/lighting/emitters/Emitters.ts` (a lista, a área e a potência por triângulo), com teste dos descritores
- [ ] T034 [GPU] [US2] Montar a lista de emissores e a distribuição por potência na GPU, por evento de geometria e de material (`src/elements/lighting/emitters/EmittersFlow.ts`, `src/elements/gpu/wgsl/lighting/emitters_build.wgsl`)
- [ ] T035 [GPU] [US2] Amostrar um emissor na luz direta (`src/elements/gpu/wgsl/lighting/light_direct.wgsl`): o emissor e o triângulo pela potência, o ponto, o raio de sombra, a emissão pelo kernel da classe na onda
- [ ] T036 [GPU] [US2] Rodar `disc-light`, `sphere-light`, `emitter-direct` e medir o custo dos emissores; registrar erro, ligações e tempo; se o custo ou as ligações não fecharem, parar e reportar com os números (R9)

**Checkpoint**: todo tipo de luz, com os parâmetros dele, e a superfície de material emissor valem em todo sistema.

---

## Phase 5: User Story 3 - Faíscas e brilhos estáveis, sem depender de sorteio (Priority: P1)

**Goal**: a regra única da luz direta num nó e a regra única de dividir ou sortear.

**Independent Test**: a vitrine das gemas com a câmera parada; a fração de pixels que muda entre quadros seguidos com
tudo parado e com as fontes girando.

### Testes da US3

- [x] T037 [P] [US3] Teste de unidade dos pesos da amostragem múltipla (somam 1; o lobo estreito pesa o ramo, o largo pesa a fonte) em `src/elements/lighting/__tests__/lightDirect.test.ts`. Feito em 2026-11-27: a regra em f64 em `src/elements/lighting/reference/lightDirect.ts` (`directWeights`, `lobeSolidAngle`) e o teste em `src/elements/lighting/reference/__tests__/lightDirect.test.ts` (junto dos outros testes da referência; 5 testes). A regra: peso da fonte = Ω_lobo / (Ω_lobo + Ω_fonte), peso do ramo = Ω_fonte / (Ω_lobo + Ω_fonte), com Ω_lobo = 4π · αx · αy · n·v (o inverso do pico da densidade do lobo GGX refletido) e π no difuso — sem sorteio
- [x] T038 [P] [US3] Teste de unidade da regra de vagas (o espelho da tomada de vaga: qualquer vaga divide, sem vaga o lobo menor é truncado, nenhum lobo delta por sorteio) em `src/elements/lighting/refraction/__tests__/slots.test.ts`. Feito em 2026-11-27: o espelho em `src/elements/lighting/refraction/reference/slots.ts` (`takeSlots`: a tomada de vaga num contador do pixel, tudo ou nada; `splitLobes`: o lobo de mais energia na vaga do caminho, os outros nas vagas livres do mais forte para o mais fraco, o resto truncado; `usesRoulette`: só a microfaceta áspera e a transmissão parcial) e o teste em `reference/__tests__/slots.test.ts` (9 testes)
- [x] T039 [P] [US3] Escrever os casos `gems-still` e `gems-turning` em `src/__smokes__/refraction.ts` (a fração de pixels que muda mais de 2 % entre quadros; SC-002), falhando antes da implementação. Feito em 2026-11-27: três gemas lapidadas simples (malha de faces planas montada no smoke: mesa octogonal, 16 facetas na coroa, 8 no pavilhão; diamante, diamante com dispersão, safira) sob três luzes de área esféricas de 3 cm com sombra e um painel, 640 × 360, modo temporal, câmera parada; medida na imagem apresentada depois de 240 quadros, em 12 quadros seguidos, só nos pixels com pedido de transmissivo. **Medido antes da implementação**: `gems-still` — 15,6 % dos pixels das gemas mudam mais de 2 % entre quadros seguidos (pior par 18,1 %; meta SC-002 < 0,1 %): reprova, com a grade de pontos e os pontos coloridos da gema com dispersão visíveis no mapa da mudança; `gems-turning` (as luzes pequenas girando 0,5° por quadro) — 42,5 % tremem (a segunda diferença no tempo acima de 2 %; registrado, sem critério: a meta com as fontes girando é a SC-003, da T045)

### Implementação da US3

- [ ] T040 [GPU] [US3] Criar `light_direct` em `src/elements/gpu/wgsl/lighting/light_direct.wgsl`: a luz direta num nó com os pesos entre a amostragem da fonte e o ramo que a atinge; usá-la em `refraction_shade` e em `gi_shade_direct`. **Plano** (2026-11-27, do levantamento da cadeia): (1) o registro do caminho (`RefractionChainSchema`, 328 bytes num passo de 336) ganha `lobe: f32` no fim, sem mudar o passo — o Ω do lobo do nó de onde o trecho saiu (0 na câmera, na parede fina e nos lobos delta; preservado na passagem); gravado em `refraction_chain_continue`, por onde passam todos os ramos filhos, e zerado em `refraction_chain_roots_main`; (2) `light_sources_seen` recebe o Ω do lobo e pesa cada fonte por Ω_fonte / (Ω_lobo + Ω_fonte) (`light_source_solid_angle` visto da origem do trecho), nas três chamadas da refração; (3) `light_direct` no nó de interface: a amostragem das fontes (`light_source_point`, a grade 2 × 2 da de área, a sombra até o ponto) com o lobo refletido da interface (o Fresnel exato, como o `refraction_glint`) vezes Ω_lobo / (Ω_lobo + Ω_fonte); (4) no ponto opaco o caminho termina: o peso da amostragem ali é 1, como hoje (`ray_direct`); (5) o recálculo dos fins (`refraction_ends`, 4 palavras por fim sem palavra livre) precisa do Ω do lobo por fim para aplicar o mesmo peso — uma palavra a mais por fim (24 → 29 palavras por pixel) ou a direção reempacotada. Ligações: nenhuma nova (o estágio de continuação já liga as luzes e a estrutura de raios; está em 9). **Achado a conferir antes**: `n.alpha` do nó só é gravado no ramo da dispersão (`refraction_path.wgsl`); na interface áspera sem dispersão fica 0, e a continuação a trata como lisa (`polished` sempre verdadeiro, sem roleta nem a marca `SAMPLED`). **Primeiro passo feito** (2026-11-27): os itens (1) a (3) para as fontes com tamanho que não são a direcional — o campo `lobe` no registro do caminho (passo de 336 bytes mantido), `light_lobe_solid_angle` e `light_source_weight` em `light_source.wgsl`, `light_sources_seen` com o peso do ramo, e `refraction_direct_sources` na interface áspera (a amostragem da fonte com o lobo GGX e o Fresnel exato da interface); a interface lisa segue toda pelo ramo, sem sorteio, e os fins guardados (só de caminhos sem sorteio) ficam com o peso 1, coerente sem palavra nova. Caso `rough-source` no smoke `refraction` (o painel refletido por um bloco de vidro de rugosidade 0,3): 0,6 % na região do bloco, pior quadrante 2,0 %. Achado e corrigido antes (`da034123`): a rugosidade do nó não chegava à continuação. Ligações: nenhuma nova. **Falta**: o arquivo `light_direct.wgsl` com a função comum, o uso em `gi_shade_direct`, a direcional (com a T041 e a T031) e o item (4) conferido por um caso com a fonte vista depois de uma interface áspera com acerto atrás
- [x] T041 [GPU] [US3] Usar `light_direct` nas interfaces da cadeia no lugar de `refraction_glint` e remover `refraction_glint` de `refraction_path.wgsl`. Com a T040: o `refraction_glint` (só direcionais com disco, a rugosidade somada à do disco) sai, e com ele entram a T031 (o disco da direcional em `light_sources_seen`, só no escape, com `light_transmission`) e a T032 **Feito em 2026-11-28**: `refraction_glint` saiu. O sol pela regra comum: amostrado no nó (`refraction_direct_sources` aceita a direcional com disco) com o peso da amostragem, em toda interface com rugosidade (também a lisa, de α pequeno), e visto pelo ramo no escape (`refraction_sources_seen`: a iluminância sobre o ângulo sólido do disco, com `light_transmission`) com o peso do ramo; os filhos de reflexão levam o lobo. No desenho, a parte lisa do especular da direcional com disco visível passa ao raio refletido. Medido: `glint` 1,3 %, `dispersed` 1,6 %, `lens` 0,3 %, a fonte vista e a sombra da direcional passam; `lighting`, `fluidSurface`, `parametricSurfaces` passam. O `water-highlight` mostrou a segunda imagem do sol pela face de baixo da placa de água de 0,5 m (real: os ramos agora veem o sol; +70 % na energia somada); o caso passou a usar a placa de 5 m, em que ela sai do quadro: −3,0 % de R(45°) E
- [x] T042 [GPU] [US3] A regra de vagas em `refraction_chain_follow_one` (`src/elements/gpu/wgsl/refraction/refraction_chain.wgsl`): o contador atômico de vagas por pixel, qualquer vaga divide, o lobo menor truncado sem vaga, o sorteio só nos lobos contínuos; o número de vagas pelo perfil. **De onde vêm os 15,6 % do `gems-still`** (experimentos pela cena, 2026-11-27; a fração dos pixels das gemas que muda mais de 2 % entre quadros seguidos): a cena inteira 15,6 %; sem as três luzes pequenas 8,3 %; sem a dispersão 11,3 %; sem as cáusticas 14,9 %; sem o filtro temporal 16,8 %; sem o xadrez do traçado 15,5 % (igual); só o painel e sem dispersão 6,1 %; a cena inteira sem o deslocamento da amostra (MSAA) 5,2 %; só o painel, sem dispersão e sem o deslocamento 3,9 %; com os pontos da fonte fixos na luz direta dos acertos (T020) 15,4 % (não é ela). Leitura: o deslocamento da amostra do antisserrilhado temporal triplica a instabilidade (cada quadro traça outro ponto do pixel, e nas facetas o caminho muda inteiro); as luzes pequenas e a dispersão somam cada uma uns 4 a 7 pontos (ramos escolhidos por sorteio que atingem ou não a fonte); e sobram 3,9 % mesmo sem nada disso — o pixel do bloco 2 × 2 traçado da vez e a reconstrução dos outros três. A regra de vagas ataca a parte das luzes pequenas e da dispersão; a parte do deslocamento e da reconstrução é da fase 6 (o caminho guardado e a luz recalculada, em resolução cheia) **Feito em 2026-11-27**: a interface lisa nunca decide por sorteio — também o canal da dispersão já aberto, a dispersão adiada sem vaga e a interface em que nem todos os canais passam, que iam pela roleta; o lobo de mais energia segue na vaga do caminho, o outro toma uma vaga do pixel num contador atômico (`refraction_chain_spare`, depois das duas listas da fila; qualquer caminho do pixel divide) ou é truncado; o sorteio fica na microfaceta áspera e na transmissão parcial. As vagas por pixel passam de 5 para 8 (as três novas são de lobos menores). Medido contra a referência: `dispersed` 7,9 % → 1,8 %, `glint` 5,0 % → 1,5 %, `immersed` 6,1 % → 0,3 %, `lit` 2,1 % → 0,5 %, `lens` 0,75 % → 0,05 %, `prism` 0,7 %; a refração inteira passa menos o `gems-still` (19 %: sem sorteio de lobo liso, o que varia entre quadros é o ponto do pixel traçado da vez — fase 6); `gems-turning` 42,5 % → 31 %. O número de vagas ainda é constante nos três lugares (o perfil é da T068)
- [ ] T043 [GPU] [US3] Medir a energia truncada por pixel e o tempo da refração na `vitrine-gemas` com 5 vagas e, se preciso, com mais; registrar em `baseline.md`; se passar de SC-004, parar e reportar com os números (R6). **Medido em 2026-11-27, e passa da SC-004 — pendência aberta**. A refração na cena da lente a 1280 × 720 (caso `cost`, perfis alto / médio, medidas lado a lado no mesmo estado da máquina): 5 vagas 37 / 18 ms; 6 vagas 46 / 22,6 ms; 7 vagas 55,7 / 25,9 ms; 8 vagas 66 / 26,3 ms — +45 % no médio e +78 % no alto com 8. A exatidão por número de vagas, sem sorteio de lobo liso: 5 → `prism` 9,5 %, `dispersed` 11,8 % (reprovam); 6 → `prism` 5,7 %; 7 → `prism` 0,7 %, `dispersed` 7,3 %; 8 → 0,7 % e 1,7 %. O custo cresce com as vagas mesmo vazias (a lente quase não usa as novas): a onda de raios é dimensionada e reiniciada pelo teto (2 entradas por vaga por pixel, a cada rodada), não pelas vagas vivas — **hipótese que a leitura desmentiu**: o reinício da onda zera só as contagens por classe. Primeiro corte feito: o fechamento por pixel não carrega mais o registro (336 bytes) das vagas vazias — 8 vagas: 61 / 24,4 ms (era 66 / 26,3). O resto do custo por vaga vazia ainda não foi localizado: medir por passe (5 contra 8 vagas) o traçado, a continuação, o fechamento e a reconstrução dos fins (`refraction_ends_light` percorre as 8 vagas por pixel reconstruído), e o tamanho dos blocos (`pixels` em `RefractionFlow`, que cai com as vagas quando o limite é a ligação). Falta também medir a energia truncada por pixel e o tempo na `vitrine-gemas` do app **Resolvido no smoke (2026-11-27)**: medido por passe, o custo a mais está todo no traçado (`RefractionFlow.trace` 13,3 → 20,1 ms) e vem de ramos reais — com vagas, todo lobo menor passava a ser seguido, também o de energia desprezível. O lobo menor de uma interface lisa só toma vaga se o maior canal do peso dele desde a câmera passa de 0,5 % (`REFRACTION_MINOR_CUT`); abaixo disso é truncado. Com 8 vagas e o corte: lente 38,6 / 18,5 ms (antes da T042: 37 / 18 ms — dentro da SC-004), e `lens` 0,3 %, `dispersed` 1,6 %, `prism` 1,1 %, `glint` 1,4 %, `immersed` 1,1 % (com o corte em 2 %: 32,8 / 15,7 ms, mas `lens` 2,8 % e `dispersed` 4,8 %). `gems-still` 14,6 %, `gems-turning` 26,3 %. **Falta**: a energia truncada por pixel e o tempo na `vitrine-gemas` do app (com a T044)
- [ ] T044 [GPU] [US3] Rodar `gems-still`, `gems-turning`, `glint`, `dispersed`, `water-highlight` e conferir no app a `vitrine-gemas` em quadros seguidos ampliados 4 vezes. **Achado e corrigido em 2026-11-28** (`refraction_motion.wgsl`): a resolução temporal tratava a gema parada como em movimento para sempre — numa faceta, o deslocamento da amostra do antisserrilhado faz o ponto mostrado pelo pixel saltar de um quadro para o outro, e esse salto entrava no vetor de "o que está atrás". Agora o salto só conta onde a cena mudou em volta do pixel (`refraction_change`) ou a câmera andou. `gems-still`: 14,6 % → 0,84 % a 1,1 % (meta SC-002: 0,1 %); `gems-turning` 27 % (luz mudando: fase 6). `fluidSurface`, `water-absorption`, `ripple`, `lens` passam. Também: o caminho cujo peso cai abaixo de `REFRACTION_MINOR_CUT` termina truncado (lente 38,6 / 18,5 → 32 / 15,7 ms, mesma exatidão). **Falta**: o resto até 0,1 % e a conferência no app

**Checkpoint**: nenhum ponto que acende e apaga com a cena parada.

---

## Phase 6: User Story 4 - A luz muda e a imagem acompanha no mesmo quadro (Priority: P1)

**Goal**: o caminho guardado em série 037 e a luz recalculada; o estado temporal da refração e das cáusticas no canal.

**Independent Test**: vidro, gema, névoa e luz rebatida com a câmera parada e as fontes mudando a cada quadro; cada
quadro contra a cena parada naquele estado.

### Testes da US4

- [ ] T045 [P] [US4] Escrever o caso `lights-turning` em `src/__smokes__/refraction.ts` e em `src/__smokes__/globalIllumination.ts` (cada quadro contra a cena parada naquele estado; SC-003), falhando antes da implementação
- [ ] T046 [P] [US4] Teste de unidade do registro do caminho (o empacotamento dos pontos de luz, sem teto de valor nos pesos) em `src/elements/lighting/refraction/__tests__/pathRecord.test.ts`

### Implementação da US4

- [ ] T047 [US4] Declarar os registros do caminho, os carimbos e o registro dos blocos como séries do canal 037 em `src/elements/lighting/refraction/Refraction.ts` e `shaders.ts` (por páginas, pelo modelo conferido na T003); saem os buffers de trabalho `refraction_stamps`, `refraction_blocks` e `refraction_ends`
- [ ] T048 [GPU] [US4] Guardar no registro todos os pontos em que a luz entra (escape, fim opaco com o registro do acerto, nó com luz direta) em `refraction_chain_resolve_main` e `src/elements/gpu/wgsl/refraction/refraction_ends.wgsl`; sai `rest`
- [ ] T049 [GPU] [US4] Criar o passe de recálculo em `src/elements/lighting/refraction/RefractionFlow.ts`: repor os registros na onda, avaliar os materiais por classe, rodar o kernel de luz e somar, só quando o `LightState` acusa mudança
- [ ] T050 [GPU] [US4] Passar o `hash` das cáusticas a série do canal 037 (`src/elements/lighting/caustics/Caustics.ts`, `caustics_resolve.wgsl`), ou registrar a exceção medida em `plan.md` (R15)
- [ ] T051 [GPU] [US4] A sombra de área e a GI com as fontes mudando: o histórico encurtado pelo `LightState` (`area_shadow_temporal.wgsl`, `gi_change.wgsl`), conferido contra o estado parado
- [ ] T052 [GPU] [US4] Rodar `lights-turning` (refração e GI), `sun-travel`, e conferir no app a `vitrine-gemas` com as fontes girando, ampliada 4 vezes (sem grade, pente, vibração); medir o custo do passe de recálculo

**Checkpoint**: as histórias P1 fechadas; a vitrine das gemas sem os quatro defeitos.

---

## Phase 7: User Story 5 - Céu, ambiente e exposição no mesmo sistema (Priority: P2)

**Goal**: o sol declarado uma vez, o mapa de ambiente como luz, a exposição automática.

**Independent Test**: a cena do pôr do sol e a do retrato sem os contornos, contra as imagens de hoje.

- [ ] T053 [P] [US5] Escrever os casos `sun-once` em `src/__smokes__/sky.ts` e `auto-exposure` em `src/__smokes__/hdr.ts`
- [ ] T054 [GPU] [US5] O céu lê o sol na GPU pelo slot (direção, cor, intensidade e o disco de `source`); sai a cópia por quadro de `src/elements/scene/sky/SkyFlow.ts` e a constante `SUN_ANGULAR_RADIUS` de `Sky.ts`
- [ ] T055 [GPU] [US5] O `EnvironmentMap` contribui a `scene_ambient_lighting` e a `scene_ambient` com a irradiância e o especular pré-filtrados, preparados na GPU quando o mapa muda (`src/elements/scene/environment/`)
- [ ] T056 [P] [US5] Acrescentar `auto`, `compensation` e a faixa a `src/presentation/resources/ToneMapping.ts`, com teste
- [ ] T057 [GPU] [US5] Medir a luminância média logarítmica do alvo da cena na GPU e adaptar a exposição numa série 037 (`src/presentation/flows/PostFlow.ts`, `src/presentation/flows/effects/`)
- [ ] T058 [GPU] [US5] Tratar os tetos de valor classificados na T005: tirar os que cortam energia no transporte; documentar os do formato do alvo
- [ ] T059 [GPU] [US5] Rodar `sun-once`, `auto-exposure` e os casos existentes de `sky`, `hdr` e `clouds` (`noon`, `dusk-blocks`)

---

## Phase 8: User Story 6 - Meios e cáusticas com qualquer fonte (Priority: P2)

**Goal**: uma fase e uma luz no meio; as cáusticas pela forma da fonte.

**Independent Test**: uma esfera de vidro e uma lâmina de água sob cada tipo de fonte; a cáustica e o feixe na névoa
contra a referência.

- [ ] T060 [P] [US6] Escrever os casos `spot`, `area` e `point-radius` em `src/__smokes__/caustics.ts` e `local-light` em `src/__smokes__/clouds.ts`; estender a referência `lightTrace` às formas
- [ ] T061 [GPU] [US6] Criar `src/elements/gpu/wgsl/media/medium_phase.wgsl` (Henyey-Greenstein, a mistura com Draine, Rayleigh, Cornette-Shanks) e levar a fase em `RayVolumeScatter` (`src/elements/raytrace/points.ts`); saem `froxel_phase`, `gi_scatter_phase`, `refraction_phase_hg` e `cloud_hg`
- [ ] T062 [GPU] [US6] Criar `light_choose` em `src/elements/gpu/wgsl/lighting/light_choose.wgsl` (a reamostragem de `ray_direct_lights`, com os tetos do perfil) e usá-la nos acertos de raio
- [ ] T063 [GPU] [US6] Criar `src/elements/gpu/wgsl/media/medium_light.wgsl` e usá-la no lugar de `refraction_inscatter`, `refraction_fog_inscatter`, `gi_scatter_lights` e do laço da injeção dos froxels
- [ ] T064 [GPU] [US6] As outras fontes nas nuvens por `medium_light`, com teto do perfil, mantendo a sombra e o transporte do sol (`src/elements/gpu/wgsl/clouds/cloud_light.wgsl`)
- [ ] T065 [GPU] [US6] (a luz de área adiantada em 2026-11-27, com a T020: a intensidade pela área e pelo cosseno, nada por trás do lado que emite, a saída de um ponto da fonte — antes o painel era um ponto que emitia igual em todas as direções, com a luminância lida como candela; falta o resto) A emissão dos fótons pela forma da fonte em `src/elements/gpu/wgsl/caustics/caustics_trace.wgsl`: o cone do foco, a área com cosseno, o raio da pontual, a potência na unidade de cada tipo, a mira nos alvos para as fontes locais, o borrão pelo tamanho; a lista das fontes com alvo no lugar dos slots 0–7
- [ ] T089 [GPU] [US6] A sombra das nuvens como tipo de vista "meio em coluna" na estrutura comum, para qualquer direcional, preservando os nós por trecho, as 8 × 8 páginas por nível, a média da transmitância, o sol por página, o referencial do vento, os degraus do texel e as provas de erro (`src/elements/gpu/wgsl/clouds/cloud_shadow*.wgsl`, `src/elements/scene/ShadowAtlas.ts`); os casos `far-cloud`, `beam-gap`, `sunset`, `dusk-blocks` e os tempos da 041 sem piorar
- [ ] T090 [GPU] [US6] A água no sistema de luz integrado, sem tocar a física (partículas, superfície, campo): o mapa de luz dela como tipo de vista "meio em intervalos" na estrutura comum, para qualquer direcional (`src/elements/gpu/wgsl/fields/field_light_*.wgsl`, `src/elements/fields/`); o espalhamento do corpo da água por `medium_light` (a água contribui a `ray_volume_scatter`); a luz local através dela pelo mesmo contrato; os casos `water-fresnel`, `water-absorption`, `water-highlight`, `water-deep` e `field*` do smoke `refraction` e as cáusticas da água sem regressão
- [ ] T066 [GPU] [US6] Rodar `spot`, `area`, `point-radius`, `local-light` e os casos existentes de `caustics`, `fog`, `giNoise` (`fogWalk`) e `clouds`

---

## Phase 9: User Story 7 - Qualidade e custo por perfil, e todas as cenas no sistema integrado (Priority: P3)

**Goal**: a GI pelo perfil e todas as cenas existentes (do app e do motor) no sistema de luz integrado, sem os
contornos listados na spec. Nenhuma cena fica no caminho antigo (FR-016).

**Independent Test**: a lista de todas as cenas, cada uma conferida contra a versão de hoje; os tempos por perfil.

- [ ] T067 [US7] `src/elements/lighting/GlobalIllumination.ts` lê do perfil `bounces`, `cascades`, `probeSpacing` e `screenGather` quando a cena não os fixa; teste em `src/presentation/flows/__tests__/GlobalIllumination.test.ts`
- [ ] T068 [P] [US7] Tirar das constantes WGSL os orçamentos que passaram ao perfil (`RAY_EXACT_LIGHTS`, `RAY_LIGHT_CANDIDATES`, `REFRACTION_CHAIN_SLOTS`, `REFRACTION_SCATTER_STEPS`, `GI_SCATTER_SAMPLES`), como constantes de preparação do kernel
- [ ] T069 [P] [US7] Remontar em `claflow-web/src/scenes/materiais.ts` a tenda das gemas e dos metais com luz esférica com sombra no lugar dos painéis de faísca, os painéis do rosto com sombra, e uma direcional só para o sol nas cenas de material
- [ ] T070 [P] [US7] Remontar em `claflow-web/src/scenes/catalog.ts` e `support/waterScene.ts` as cenas das nuvens com a exposição automática (sai a tabela de fotômetro), a `agua` com o filtro e a dispersão ligados e sem o equilíbrio sol/céu à mão, e a GI pelo perfil
- [ ] T071 [US7] Listar em `specs/042-transporte-de-luz-unificado/scenes.md` todas as cenas existentes — as 31 do catálogo e as vitrines, a galeria e as cenas de rosto do app (`claflow-web/src/scenes/`), as de vídeo e de teste do motor (`src/__smokes__/videoScenes.ts`, as cenas dos smokes) e as de medição (`bench/scenes/`) — com, para cada uma: as fontes, a GI, a exposição e o que precisa mudar para usar o sistema integrado
- [ ] T077 [P] [US7] Passar ao sistema integrado todas as demais cenas do catálogo do app não cobertas pela T070 (palco de vidro, tanque de partículas, cáusticas, natureza, interiores de GI, sprites, pano): as fontes pelos tipos de luz, o disco do sol pela luz, a GI e os orçamentos pelo perfil, a exposição automática ou declarada (`claflow-web/src/scenes/catalog.ts`, `support/giScenes.ts`, `support/waterScene.ts`, `support/causticScenes.ts`)
- [ ] T078 [P] [US7] Passar ao sistema integrado todas as demais vitrines, a galeria e as cenas de rosto, olho e boca não cobertas pela T069 (`claflow-web/src/scenes/materiais.ts`, `support/materialScenes.ts`)
- [ ] T079 [P] [US7] Passar ao sistema integrado as cenas de vídeo e de teste do motor e as de medição (`src/__smokes__/videoScenes.ts`, `bench/scenes/`), sem alterar o que cada teste mede
- [ ] T080 [GPU] [US7] Conferir por quadro cada cena da lista da T071 contra a versão de hoje (SC-005), marcar cada uma em `scenes.md` e medir os tempos por perfil; nenhuma cena fica sem marca

---

## Phase 10: Polish & Cross-Cutting

- [ ] T072 [P] Atualizar o guia de luzes e o de transporte de luz na documentação e o JSDoc dos exports novos (`AreaLight`, `visible`, `ToneMapping.auto`, os perfis)
- [ ] T073 [P] Atualizar `specs/ROADMAP.md` (a 042) e `specs/PENDENCIAS.md` com o que ficou fora do plano (a lista de luzes por região, as fontes como instâncias, a extração do sol de um mapa, os fótons de ambiente e de emissores)
- [ ] T074 Conferir por busca no código que nenhuma cena do app nem do motor usa o caminho antigo (painel de faísca sem sombra, direcional só para o céu, tabela de exposição na cena, contagem ou detector próprios) e o SC-007: uma implementação só de incidência com área, fonte atingida por raio, espalhamento em meio, escolha entre muitas fontes, dividir ou sortear e detector de mudança
- [ ] T075 [GPU] A bateria de fechamento: `npm run ci` e todos os smokes da T001, um por vez, contra o `baseline.md` (SC-009), e o tempo da `vitrine-gemas` (SC-004)
- [ ] T076 Rodar o `quickstart.md` de ponta a ponta e registrar o resultado

---

## Dependencies & Execution Order

- **Setup (Phase 1)** → **Foundational (Phase 2)** bloqueia todas as histórias.
- **US1 (Phase 3)** depende da Phase 2.
- **US2 (Phase 4)** depende da US1 (a fonte vista por raio e a amostragem pela área).
- **US3 (Phase 5)** depende da US1 e da T031 e T035 da US2 (o disco do sol e os emissores entram em `light_direct`); a regra de vagas (T042) só depende da US1.
- **US4 (Phase 6)** depende da Phase 2 e da US3 (o registro guarda os nós de `light_direct`).
- **US5 (Phase 7)** depende da US2 (T031). **US6 (Phase 8)** depende da US1 e da Phase 2.
- **US7 (Phase 9)** depende de todas. **Polish** por último.

### Dentro de cada história

Referência e testes antes do shader; Resource antes do Flow; o Flow antes do smoke; o smoke da história antes de
passar à seguinte.

### Paralelo

- Phase 1: T002 a T005 juntas.
- Phase 2: T007, T008 e T009 juntas, depois da T006.
- Em cada história, as tarefas de teste marcadas [P] juntas; as de GPU uma por vez (um agente de GPU por vez).
- US5 e US6 podem andar em paralelo no código, com as execuções de GPU alternadas.

## Implementation Strategy

Entrega completa, na ordem das fases: Setup → Foundational → US1 → US2 → US3 → US4 (as quatro P1 fecham a vitrine das
gemas) → US5 e US6 → US7 → Polish. Cada fase fecha com os testes dela verdes e os existentes sem regressão. Três pontos
de parada para reportar com números, sem seguir no escuro: o custo dos emissores (T036), o custo da regra de vagas
(T043) e os tetos de valor que esconderem energia (T058).
