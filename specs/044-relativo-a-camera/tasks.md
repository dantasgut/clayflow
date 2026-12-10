# Tasks: Desenho e simulação relativos à câmera, profundidade invertida e várias vistas

**Input**: Design documents from `/specs/044-relativo-a-camera/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/posicao-relativa.md, contracts/vistas.md,
quickstart.md

**Tests**: pedidos pela spec (SC-001 a SC-009): testes de unidade da conta exata, do empacotamento, da projeção e da
vista; smokes `farOrigin` e `views`; os smokes existentes perto da origem sem diferença (ou regravados com a diferença
explicada).

**Organização**: nas 11 fases do plano. Cada fase fecha com um ponto de controle: registro no ramo, entrada datada em
`checkpoints.md`, envio do ramo.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: pode rodar em paralelo (arquivos diferentes, sem dependência de tarefa aberta)
- **[Story]**: a história da spec (US1…US7)
- **[GPU]**: precisa de smoke ou bench de navegador; um por vez, sem cabeça, avisando antes

## Phase 1: Setup (a referência)

- [x] T001 Criar `specs/044-relativo-a-camera/baseline.md` com o método (R9); a cópia da partida numa árvore própria
      com `npm ci` próprio fica para o fechamento (T064), onde se mede alternando
- [x] T002 [GPU] As medidas de GPU e CPU da partida em `baseline.md`: a árvore da partida é a mesma do fechamento da 043
      (`d4398c4c`), medida no bench em 2026-12-07; a tabela é aquela, sem medir de novo
- [x] T003 Criar o smoke `src/__smokes__/farOrigin.ts` (e a página dele) pelo caminho de autoria, com os casos `origem`,
      `1e6`, `1e7`, `travessia` e `profundidade` (R10); a comparação motor contra motor com a cena na origem
- [x] T004 [GPU] Rodar `farOrigin` na partida e registrar em `baseline.md` o que falha hoje (o tremor em pixels, a briga
      de profundidade em pixels, a diferença de trajetória)
- [x] T005 Ponto de controle da fase 1 em `specs/044-relativo-a-camera/checkpoints.md`; registro e envio

---

## Phase 2: US2 — a profundidade invertida (Priority: P1)

**Goal**: `depth32float` invertida com o longe infinito, sem mudar a imagem perto da origem.

**Independent Test**: o caso `profundidade` do `farOrigin`; os smokes do desenho, do recorte, do céu e da névoa.

- [x] T006 [US2] A projeção invertida com o longe infinito (perspectiva) e invertida finita (ortográfica) em
      `src/elements/gpu/wgsl/math/camera.wgsl`; `view_depth` e a reconstrução em `view_space.wgsl` e `camera_space.wgsl`;
      a projeção conferida na GPU contra a conta da CPU no caso `camera` do smoke `shaderLibrary` (o WGSL não roda no
      Vitest)
- [x] T007 [US2] O formato `depth32float` e a limpeza em `0` em `src/presentation/flows/FrameTargets.ts`,
      `src/core/gpu/RenderTarget.ts`, `src/core/gpu/GpuFrame.ts`, `src/core/gpu/GpuEngineCore.ts` e nos alvos da
      refração e da subsuperfície
- [x] T008 [US2] As comparações `greater`/`greater-equal` em `src/presentation/flows/ForwardFlow.ts`,
      `src/presentation/flows/ParticleFlow.ts` e nos estágios da refração; os testes
      `ForwardFlow.depthPrepass.test.ts` e `transmission.test.ts` ajustados
- [x] T009 [US2] A hierarquia de profundidade pelo mínimo (`draw_cull_hzb_single.wgsl`, `_ms`, `draw_cull.wgsl`,
      `particle_cull.wgsl`, `cull_test.wgsl`)
- [x] T010 [US2] Os testes de céu (profundidade `0`) em `area_shadow_trace.wgsl`, `shadow_request.wgsl`,
      `temporal_resolve.wgsl`, `cloud_scene_limit.wgsl`, `media_froxel_reach.wgsl`, `refraction_volume_mesh.wgsl`,
      `refraction_volume_request.wgsl`, e os demais leitores de profundidade achados por busca (`textureLoad` de
      profundidade, `inverseUnjitteredViewProjection`)
- [x] T011 [US2] O `far` da câmera fora da projeção e mantido como alcance nos leitores que o usam (a névoa em froxels,
      `camera_params`)
- [x] T012 [GPU] [US2] Smokes `render`, `rayScene`, `clouds` (em grupos), `particles` e `refraction` perto da origem; o
      caso `profundidade` do `farOrigin`; regravar fixtures só com a diferença explicada e relatada
- [x] T013 [US2] Ponto de controle da fase 2 em `checkpoints.md`; registro e envio

---

## Phase 3: Foundational (o bloco e a diferença exata)

**⚠️ Bloqueia as fases 4 a 9.**

- [x] T014 A constante `BLOCK_SIZE` (1024) em TS e em WGSL; a divisão em 64 bits de um campo de posição no empacotamento
      em `src/scene/descriptors/StructSchema.ts` (um campo marcado como posição grava o local no campo e o bloco no
      campo `block` ao lado); testes em `src/scene/__tests__/blockPosition.test.ts` (origem, fronteira, negativos,
      10^7 m)
- [x] T015 (as luzes; os emissores e os colisores vão com a física, fase 7) O campo `block: vec4i` em `Transform` (`src/elements/scene/Transform.ts`) e em `Light`
      (`src/elements/scene/Light.ts`); os emissores (`ComputeParticleEmitter.ts`, `ScriptedParticleEmitter.ts`) e os
      colisores (`SphereCollider.ts`, `VortexField.ts`); teste do empacotamento de cada um
- [x] T016 (a diferença exata no `position_block`; a dupla precisão emulada medida e retirada: o compilador deste adaptador reescreve as somas dela — R4 revisto) [P] As funções WGSL da posição em duas partes (a diferença exata de R1) e da dupla precisão emulada (R4) em
      `src/elements/math/wgsl/`; teste de cálculo no adaptador contra 64 bits num smoke de cálculo (SC-007)
- [x] T017 [GPU] Rodar o smoke de cálculo da T016; registrar o erro medido
- [x] T018 Ponto de controle da fase 3 em `checkpoints.md`; registro e envio

---

## Phase 4: US1/US4 — a composição relativa (Priority: P1)

**Goal**: as matrizes de mundo e da câmera relativas à câmera; o quadro anterior coerente sem salto.

**Independent Test**: os casos `1e6`, `1e7` e `travessia` do `farOrigin` (desenho, sem física).

- [x] T019 [US1] `CameraMatrices` com `block`, `local`, `motion` e os índices por quadro (`src/elements/scene/Camera.ts`);
      `camera_compose.wgsl` com a vista só de rotação, a posição em duas partes e a `previousViewProjection` levada ao
      referencial atual (R3); `camera_compose_fn.wgsl` igual
- [x] T020 (R3 revisto: a matriz guarda o bloco e quem lê faz a diferença) [US1] `TransformFlow` (`transform_compose.wgsl`, `transform_link.wgsl`, `transform_inverse.wgsl`,
      `transform_compose_fn.wgsl`) compondo pela diferença exata com o bloco da câmera
- [x] T021 (sem subtrair: a matriz anterior pela mesma diferença, a vista-projeção anterior no referencial de agora) [US4] Os vetores de movimento pela matriz do quadro anterior subtraindo `motion` (`forward`, `particle_sprite`,
      `point_sprite`, `diffuse_sprite`, `refraction_motion`, `camera_space.wgsl`)
- [x] T022 [US1] As luzes no referencial relativo (o estado das luzes da 042 compõe a posição relativa por quadro na GPU)
- [x] T023 [US1] Os leitores de `cameras[..].position` (34 programas) para a origem do referencial; `camera_ray` partindo de
      `0`
- [x] T024 [GPU] [US1] Smokes `render` e `farOrigin` (`origem`, `1e6`, `1e7`, `travessia` sem física)
- [x] T025 Ponto de controle da fase 4 em `checkpoints.md`; registro e envio

---

## Phase 5: US1 — os leitores restantes (Priority: P1)

- [x] T026 [P] [US1] A estrutura de raios no referencial relativo (`ray_instances.wgsl`, `ray_reduce.wgsl`,
      `ray_morton.wgsl`, `ray_scene.wgsl`); o viés dos raios pela distância à câmera
- [x] T027 [P] [US1] A refração e as cáusticas (registros de raios em `refraction/schemas.ts`, `caustics/schemas.ts` e os
      programas)
- [x] T028 [P] [US1] As partículas e as superfícies dos corpos moles no desenho (`soft_vertex_write.wgsl`, sprites)
- [x] T029 [P] [US1] A névoa em froxels, a sombra de área, a perspectiva aérea, o pós e o resolvedor temporal
- [x] T030 [GPU] [US1] Smokes `rayScene`, `refraction` (`sphere`), `particles`, `clouds` (névoa, em grupos)
- [x] T031 Ponto de controle da fase 5 em `checkpoints.md`; registro e envio

---

## Phase 6: US5 — o que depende da coordenada absoluta (Priority: P2)

- [x] T032 (a altitude exata pelo bloco e pela parte local; corrigidas três funções que liam `position.y`, 0 desde a fase 4) [P] [US5] O céu: a câmera em relação ao centro do planeta pelo bloco e pela parte local dela (`sky_atmosphere.wgsl`)
- [x] T033 (o referencial das nuvens com a câmera no centro na horizontal; os volumes de ruído pelo resto exato; o planeta debaixo da câmera, como no céu; a câmera no referencial do vento em duas partes para o cache de espalhamento) [P] [US5] As nuvens: a casca e o deslocamento inteiro do ruído (`cloud_common.wgsl`, `cloud_density.wgsl`,
      `cloud_scatter_grid.wgsl`)
- [x] T034 (a posição em duas partes no grafo, `WorldPoint`; a célula exata da rede nos nós de ruído 3D e no xadrez 3D) [P] [US5] O ruído dos materiais: `world_position` relativo e o índice inteiro da rede do ruído
      (`src/elements/nodes/input/index.ts`, `nodes/geometry/index.ts`, `nodes/noise.wgsl`, `nodes/pattern.wgsl`,
      `math/noise.wgsl`)
- [x] T035 (índices globais exatos por `wide_int`, R4 revisto; a âncora de `093c81e0` saiu) [P] [US5] A luz rebatida: as cascatas e o cache pela célula exata da câmera (`gi_frame.wgsl`,
      `gi_frame_origin.wgsl`), o hash do cache pelo índice global (`gi_cache.wgsl`, `gi_cache_trace.wgsl`)
- [x] T036 (página exata da câmera no plano da luz por `wide_int`, R4 revisto; a âncora de `024bdb1b` saiu) [P] [US5] As páginas da sombra: o índice global no espaço da luz (`shadow_matrix.wgsl`,
      `shadow_matrix_origin.wgsl`, `math/shadow_virtual.wgsl`, `shadow_pages.wgsl`)
- [x] T037 (a luz rebatida e a sombra: caso `viagem`; o ruído: caso `ruido`, idêntico a 10^6 e 10^7 m; o céu pela altitude exata; as nuvens não têm caso: com o planeta na origem, longe dela a casca fica abaixo do horizonte — pendência de modelo) [US5] Casos do `farOrigin` para o céu, as nuvens, o ruído, a luz rebatida e a sombra a 10^7 m com a câmera em
      movimento, por vários km, sem salto na sombra nem na luz rebatida
- [x] T038 [GPU] [US5] Smokes `clouds` (em grupos), GI `cornell`, `render` (sombras), materiais por ruído; os casos da
      T037
- [x] T039 Ponto de controle da fase 6 em `checkpoints.md`; registro e envio

---

## Phase 7: US3 — a simulação (Priority: P2)

- [x] T040 (o LCP; o XPBD rígido não é usado pelo `RigidBody`) [US3] Os corpos rígidos (LCP, XPBD rígido): o bloco por corpo no estado do solver, a diferença exata nos pares
      de contato, a normalização da parte local, a pose publicada em bloco e local (`rb_publish_pose.wgsl`)
- [x] T041 [US3] O hash espacial com célula potência de dois e índice global inteiro (`spatial_hash.wgsl`,
      `rb_broadphase.wgsl`, `LCPFlow.ts`)
- [x] T042 (âncora única do domínio da `ParticlePhysics` para SPH, PBF, MPM, FEM e XPBD; os emissores com o bloco por partícula e a matriz de mundo da entidade; os campos de força e a densidade da névoa com a posição em duas partes) [P] [US3] A âncora por domínio nos solvers de partículas e corpos moles (SPH, PBF, MPM, FEM, XPBD mole, tecido,
      partículas difusas, emissores): as posições locais à âncora, a grade local (`ParticlePhysics.gridFor`,
      `simParams.ts`), os vértices e as poses publicados com a âncora
- [x] T043 [US3] As consultas e os colisores no mesmo referencial
- [x] T044 (LCP: `trajetoria`; SPH e PBF: `fluido`; MPM, FEM e XPBD cobertos pelo mesmo caminho do rebase e pelo `trajectories` bit a bit perto da origem) [US3] Os casos de trajetória do `farOrigin` (um por solver, na origem, a 10^6 m e a 10^7 m; a pilha em repouso)
- [x] T045 [GPU] [US3] Smokes de física existentes perto da origem (trajetórias) e os casos da T044
- [x] T046 Ponto de controle da fase 7 em `checkpoints.md`; registro e envio

---

## Phase 8: US1–US5 — o `farOrigin` completo

- [x] T047 [GPU] O `farOrigin` inteiro; SC-001 a SC-005 conferidos e registrados em `baseline.md`
- [x] T048 Ponto de controle da fase 8 em `checkpoints.md`; registro e envio

---

- [X] T048b [GPU] [US5] As nuvens no referencial do vento em duas partes: a leitura do mapa de cobertura, do volume de τ até o sol, da grade do cache de espalhamento e do pivô do mapa visto do sol ainda soma a posição da câmera no referencial do vento em f32 (`clouds.coverageMap.xy`): a 10^7 m as bordas das nuvens andam em passos de até 0,5 m (≈ 0,3 pixel a 1,5 km; o `far-origin` passa). Por grade: a página da câmera inteira e o resto dentro dela pela conta inteira (`wi_cell`, como `eyeCell`/`eyeRest` e a `originPage` da sombra), e o ruído da cobertura e do tipo pela célula exata — **feito em 2026-12-09**: a câmera no referencial do vento vai em duas partes por grade (`windCell`/`windRest`: o texel do mapa de cobertura e a célula do volume de τ; `fieldCell`/`fieldRest`: as células dos campos da cobertura e do tipo; `eyeCell.zw`: o centro do cache de espalhamento; o pivô pela mesma conta), e os leitores somam o ponto pequeno ao resto. Junto, o quadrado do tempo (`weatherCenter`): desde a T033 o centro dele saía da câmera do referencial das nuvens (sempre 0), e com a câmera fora da origem o padrão de pressão andava com ela — corrigido, com a rodada `pressure-wind 45° longe da origem` (vento a 0,06 % da referência)

## Phase 9: US6 — as várias vistas (Priority: P3)

- [X] T049 [US6] Ponto de controle antes de construir: conferir o desenho do R8 contra o código e registrar em
      `checkpoints.md`
- [X] T050 [US6] O Resource `View` (câmera e alvo) e a vista principal criada pelo motor (`src/elements/scene/View.ts`);
      teste de unidade
- [X] T051 [US6] A instanciação por vista dos estágios que dependem dela no grafo da 043 (`src/scene/flows/FlowRegistry.ts`,
      `src/scene/systems/flowBinding/FlowBinder.ts`); a ordem entre vistas pelos dados; teste de unidade
- [X] T052 [US6] Os recursos com estado entre quadros por vista (névoa, refração, sondas de tela, sombra de área, marcha
      das nuvens, pirâmide, histórico do antisserrilhado)
- [X] T053 [US6] A matriz de vista de cada vista pela diferença exata entre as câmeras (uma composição de transformações
      por quadro)
- [X] T054 [US6] As sombras: um atlas físico, a tabela de páginas e a janela por vista, os pedidos juntos; as cascatas
      por vista — **feito em 2026-12-09**: cada luz com sombra tem um referencial por vista do quadro (slots seguidos no pool `ShadowMatrix`); a direcional, também uma faixa do atlas por vista, com os níveis em volta da câmera daquela vista; as luzes locais usam as mesmas faixas em todas as vistas. A câmera leva o índice da vista (`Camera.view`, em `shift.w`). `views` `far-views` (câmeras a 300 m): 0,001/255 contra a cena só com a segunda câmera (antes 0,22; 0,63 % além de 8), agora por padrão
- [X] T055 [US6] A malha adaptativa refinada pelo maior detalhe pedido por vista
- [X] T056 [US6] O `OffscreenRenderTarget` consumido como alvo de vista e lido como textura por material — **feito em 2026-12-09**: o nó `nodes.image.view(nome)` lê a textura do que a vista apresentou (o fornecedor `view:<nome>`, registrado quando a vista entra); a vista lida roda antes de quem a lê, e a que enxerga o próprio monitor lê a imagem do quadro anterior (`views` `monitor`: correlação 0,999)
- [X] T057 [US6] O smoke `src/__smokes__/views.ts`: duas câmeras, a segunda numa textura; cada vista contra a cena só com
      ela; a remoção libera a memória
- [X] T058 [GPU] [US6] Rodar `views` e o `render`
- [X] T059 Ponto de controle da fase 9 em `checkpoints.md`; registro e envio

---

## Phase 10: US7 — o grafo com as vistas (Priority: P3)

- [X] T060 [US7] O grafo exportado (`Application.frameGraph()`) com `nome@vista`; teste de unidade
- [X] T061 Ponto de controle da fase 10 em `checkpoints.md`; registro e envio

---

## Phase 11: Polish (o fechamento)

- [X] T062 A documentação: o guia do `Transform`, da câmera, das vistas e da profundidade em `clay-engine-doc/docs/guides/`;
      o JSDoc das peças novas; o ROADMAP (item 2 feito)
- [X] T063 [GPU] A bateria completa de smokes, um por vez
- [X] T064 [GPU] O bench contra a partida (SC-009), registrado em `baseline.md`
- [X] T065 Os portões (tipos, lint, formato, testes); `PENDENCIAS.md` atualizado; a cópia da partida removida
- [X] T066 Ponto de controle de fechamento em `checkpoints.md`; registro e envio

---

## Dependencies & Execution Order

- Fase 1 → fase 2 (independente das 3+) e fase 3.
- Fase 3 → fase 4 → fases 5, 6 e 7 (independentes entre si) → fase 8.
- Fase 4 → fase 9 → fase 10.
- Fase 11 fecha tudo.

## Parallel Opportunities

- Fase 5: T026, T027, T028, T029 (módulos diferentes).
- Fase 6: T032 a T036.
- Fase 7: T042 junto da T040/T041.
- Os smokes não rodam em paralelo (um por vez).

## Implementation Strategy

Entrega completa de todas as fases na ordem das dependências; nenhuma fase fica para depois. A cada fase, só os smokes
do que ela toca; a bateria completa no fechamento.
