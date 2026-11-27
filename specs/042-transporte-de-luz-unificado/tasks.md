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

- [ ] T082 [P] [US1] Escrever o caso `shadow-everywhere` em `src/__smokes__/lighting.ts`: a sombra de um objeto vista direto, num espelho, através de um vidro, na luz rebatida e num feixe na névoa, para a direcional, a pontual, a de foco e a de área, contra a referência (a mesma penumbra em todos). **Em andamento** (2026-11-27). Feito, no smoke `refraction` (a mesma descrição de cena dos casos da fonte vista; `case=shadow-everywhere` roda as seis cenas `shadow-<tipo>-mirror` e `shadow-<tipo>-glass`): a sombra do anteparo vista direto, num espelho e por um vidro, para a direcional, a pontual e a de foco (a de área é a dos casos `source-seen` e `source-through-glass`); a referência ganhou a luz de foco. Pior erro por região ou quadrante: direcional 0,1 % / 0,25 % / 2,4 % (direto / espelho / vidro), pontual 0,1 % / 1,8 % / 0,6 %, de foco 1,5 % / 0,3 % / 0,6 %, de área 1,5 % / 0,3 % / 1,1 % (limite 3 %). O caso achou um defeito, corrigido: no espelho a pontual aparecia como um ponto brilhante que a referência não tem (o realce especular de uma luz sem tamanho, pela rugosidade mínima) — onde há reflexo traçado, a parte lisa do especular das luzes locais é do raio refletido (`closure_eval_source`), que vê a pontual e a de foco com raio (`light_sources_seen`); a direcional fica inteira no desenho até a T031. Pela luz rebatida (`globalIllumination`: `shadow-bounce-point`, `shadow-bounce-spot`; a direcional é o `cornell`, a de área o `area-by-area`): pior região 0,5 % e 0,4 %. Pelo feixe na névoa (`fog`: `shadow-beam-point`, `shadow-beam-spot`, a luz do lado de fora da janela; a direcional é o `beam`, a de área o `area-beam`): 3,5 % e 1,8 %. **Falta**: as fontes com tamanho — a penumbra pelo raio da pontual e da de foco e pelo disco da direcional, igual em todas as vistas (depende da T030 e da T086–T088)
- [x] T083 [US1] Conferir e registrar em `research.md` a lista do que tapa luz em cada método (as páginas do mapa de sombra e a estrutura de raios): malhas, corpos de partículas, sprites, superfícies de fluido, nuvens, névoa; onde divergem. Feito em 2026-11-27 (seção "O que tapa luz em cada método" do `research.md`): 8 divergências — `castsShadow` do material e as partículas como sprites só valem nas páginas, as faces de trás e o `castShadow` da luz só nos raios, entre outras
- [ ] T084 [GPU] [US1] Igualar o que tapa luz nos dois métodos: `castsShadow` vale para as páginas e para a estrutura de raios; corpos de partículas e sprites pelo mesmo padrão nos dois (`src/presentation/flows/ShadowFlow.ts`, `src/elements/raytrace/RaySceneFlow.ts`). **Em andamento** (2026-11-27). Feito: `castsShadow` do material vale nos raios de sombra (marca `RAY_INSTANCE_NO_SHADOW` na instância, lida na inserção; o objeto continua visível aos raios de reflexo e de refração), para malhas e para as esferas dos corpos de partículas; sprites e partículas projetam sombra por padrão nos dois métodos (FR-003b; antes só nos raios); as páginas desenham as duas faces de todo material (a face de trás tapa luz, como nos raios); a luz declarada sem sombra não faz sombra nos acertos de raio (`ray_direct`, a luz rebatida, a refração). Referências regravadas, com a diferença conferida (some desligando a sombra dos sprites na cena): `render-*` (34 a 615 pixels) e `softSurface-fem-sprites` (316 pixels) — a sombra dos sprites no chão. Smokes: `lighting`, `rayScene`, `particles`, `pointCloud`, `parametricSurfaces`, `integration`, `transforms`, `churn`, `extensionPoints`, `readiness`, `sky`, `fluidSurface`, `wetting`, `refraction`, `globalIllumination` passam. Ligações: nenhuma nova. **Falta** (divergências 3, 4, 5, 7 e parte da 8 do `research.md`): os sprites sobre os vértices de uma malha e o arame com `castsShadow` nos raios; a malha sem material e os triângulos sem índices nos raios; a malha adaptativa com a mesma forma nos dois; a luz acima do teto de vistas (vem com a T086–T088). Consequência para as cenas (2026-11-27): a parede de fundo de uma face das galerias de materiais passou a tapar a contraluz que vem de trás dela (antes as páginas não desenhavam a face de trás); no smoke `materials` a parede foi marcada com `castsShadow = false`, e a função `backdrop` de `claflow-web/src/scenes/materiais.ts` precisa da mesma marca (fica com a T070, que mexe nas cenas do app)
