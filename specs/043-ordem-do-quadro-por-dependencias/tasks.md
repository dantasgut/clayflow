# Tasks: Ordem do quadro por dependências declaradas

**Input**: Design documents from `/specs/043-ordem-do-quadro-por-dependencias/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/frame-graph.md, quickstart.md,
levantamento.md

**Tests**: pedidos pela spec (SC-003, SC-004, SC-005): testes de unidade do grafo e da ordem; smokes sem diferença de
imagem.

**Organização**: por história, nas 11 fases do plano. Cada fase fecha com um ponto de controle (FR-025): registro no
ramo, entrada datada em `checkpoints.md`, envio do ramo.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: pode rodar em paralelo (arquivos diferentes, sem dependência de tarefa aberta)
- **[Story]**: a história da spec (US1…US8)
- **[GPU]**: precisa de smoke de navegador; um por vez, sem cabeça, avisando antes

## Phase 1: Setup (a referência)

- [x] T001 Criar o teste `src/presentation/flows/__tests__/frameOrder.test.ts` que registra os estágios padrão e os da
      física e grava a ordem atual do quadro (fase, `type`, `bodyType`, prioridade) em
      `src/presentation/flows/__tests__/fixtures/frame-order.json`; o teste passa comparando com a fixture
- [x] T002 [P] Criar `specs/043-ordem-do-quadro-por-dependencias/baseline.md` e registrar nele a relação de cada
      comentário de encaixe de `src/presentation/flows/defaults.ts` e `src/elements/physics/flows/defaultFlows.ts`
      ("depois de X, antes de Y") como uma linha (quem, depois de quem, antes de quem, por qual dado se sabido) — a
      lista que o SC-002 confere
- [x] T003 [GPU] Registrar em `baseline.md` as medidas de partida, com `npm run bench` nas cenas existentes: o tempo de
      CPU e o de GPU por quadro. (A memória dos alvos de desenho passou para a T050, que os lista um a um.)
- [x] T004 Ponto de controle da fase 1 em `specs/043-ordem-do-quadro-por-dependencias/checkpoints.md`; registro e envio

---

## Phase 2: Foundational (o dado, o acesso e o grafo puro)

**⚠️ Bloqueia todas as histórias.** Nada aqui muda o quadro.

- [x] T005 Criar `src/scene/flows/frameAccess.ts`: `FrameDatum` (as chaves `pool:`, `desc:`, `work:`), `FrameAccess`
      (dado, acesso, atraso, `after`, escopo, origem) e os construtores `use.pool`, `use.descriptor`, `use.work`;
      exportar em `src/scene/flows/index.ts`
- [x] T006 [P] Teste de `frameAccess` em `src/scene/__tests__/FrameGraph.test.ts` (junto do grafo): as chaves, os padrões e a
      recusa de `after` sem escrita
- [x] T007 Criar em `src/scene/flows/FlowRegistry.ts` (era um arquivo ao lado, `FrameGraph.ts`; movido em 2026-12-06): nós, arestas do escritor para o leitor com atraso 0, a cadeia por
      `after`, a ordenação topológica com o desempate fixo (rótulo de fase, `type`, `bodyType`), a marca `idle`, o
      `epoch`, e os erros `FrameGraphError` (`cycle`, `unordered-writers`) nomeando os Flows e o dado — puro, sem GPU
- [x] T008 [P] Teste de `FrameGraph` em `src/scene/__tests__/FrameGraph.test.ts`: a ordem, o ciclo com a
      mensagem, dois escritores sem `after`, dois escritores de escopos disjuntos sem erro, a leitura com atraso ≥ 1
      sem aresta, zerar → escrever → ler pela cadeia de `after`, o desempate independente da ordem de inserção, o nó
      `idle`
- [x] T009 Acrescentar a direção aos slots em `src/scene/flows/slots.ts`: a opção `access` (`read` por padrão) e
      `after` em `pool`, `pools`, `bodies`, `singleton`, `texture`, `channel`, `poolChannel` e `work`; `target` como
      escrita, com `after` opcional; `entities.owns` como escrita de escopo `entities`; teste em
      `src/scene/__tests__/slotDirection.test.ts`
- [x] T010 Acrescentar `uses: readonly FrameAccess[]` (padrão vazio) em `src/scene/flows/Flow.ts`, com o JSDoc
- [x] T011 Derivar os acessos de um Flow em `src/scene/systems/flowBinding/FlowRuntime.ts`: dos recursos WGSL que os
      pipelines dele requerem (o fornecedor `pool`, `consumer` e `slot` → o dado; a ligação → o acesso; `lag` → o
      atraso), dos slots e de `uses`, com a declaração do slot prevalecendo; expor `accessesOf()`; o nome do
      `consumer` resolvido para (schema, descritor) pelo registro de `src/elements/consumers.ts`
- [x] T012 [P] Teste da derivação em `src/scene/systems/flowBinding/__tests__/flowAccesses.test.ts`: um Flow de teste
      com um recurso por tipo de fornecedor e de ligação, um slot que corrige um `read_write` só lido, e um `uses`
- [x] T013 Ponto de controle da fase 2 em `checkpoints.md`; registro e envio

---

## Phase 3: US1 — o grafo em paralelo (Priority: P1)

**Goal**: a C2 monta o grafo dos Flows prontos e o compara com a ordem de hoje, sem mudar a gravação.

**Independent Test**: com os estágios padrão, o diagnóstico lista as diferenças entre a ordem do grafo e a antiga.

- [x] T014 [US1] Montar o grafo em `src/scene/systems/flowBinding/FlowBinder.ts`: refeito quando um Flow fica pronto,
      é suspenso ou sai (nunca por quadro), a partir de `accessesOf()` de cada runtime; guardar a lista da ordem
- [x] T015 [US1] Emitir o diagnóstico: o evento `frameGraphDiagnosed` em `src/scene/events/EventMap.ts` com as
      diferenças entre a ordem do grafo e a de `FlowRegistry` (pares invertidos), os erros de montagem como aviso e os
      dados lidos sem escritor; conferido pelo diagnóstico guardado de `frameOrder.test.ts` (T017)
- [x] T016 [US1] Criar a vista do diretório por Flow em `src/scene/flows/FlowDirectoryView.ts`
      (`bufferOf`, `textureViewOf`, `ensureAllocated` e os demais pedidos de leitura conferidos contra os acessos do
      Flow), em modo de aviso: o pedido não declarado entra no diagnóstico com o Flow e o dado; entregá-la como
      `ctx.resources` do Flow em `src/scene/flows/FlowRegistry.ts`; teste em
      `src/scene/__tests__/FlowDirectoryView.test.ts`
- [x] T017 [US1] Estender `frameOrder.test.ts` para montar o grafo dos estágios padrão e imprimir o diagnóstico inteiro
      (diferenças de ordem, escritores sem sequência, acessos não declarados) na fixture
      `src/presentation/flows/__tests__/fixtures/frame-graph-diagnosis.json` — o ponto de partida da fase 4, que a
      encolhe
- [x] T018 [US1] Ponto de controle da fase 3 em `checkpoints.md`, com o tamanho do diagnóstico (quantas diferenças,
      quantos acessos não declarados, por Flow); registro e envio

---

## Phase 4: US1 — a declaração dos 47 estágios (Priority: P1)

**Goal**: o diagnóstico sem diferença que não tenha justificativa.

**Independent Test**: `frameOrder.test.ts` com zero escritores sem sequência, zero acessos não declarados e cada
diferença de ordem listada com a razão.

Em cada tarefa: a direção nos slots, o `after` entre escritores do mesmo dado, `uses` para o que restar de acesso
direto (ou o slot que o substitui), e a linha correspondente do SC-002 em `baseline.md` marcada como coberta por uma
aresta ou justificada como desnecessária.

- [x] T019 [P] [US1] A física: `src/elements/physics/flows/` (SurfaceCollider, LCP, XPBD, FEM, MPM, SPH, PBF),
      `src/elements/physics/energy/` (Energy, SoftEnergy), `src/elements/particles/` (Diffuse, Emitter) — incluindo a
      leitura do `EnergyFlow`, que hoje roda antes dos solvers de prioridade 0
- [x] T020 [P] [US1] As transformações e a geometria: `src/elements/scene/flows/` (Transform, Camera, ShadowMatrix),
      `src/elements/material/pbr/PbrTablesFlow.ts`, `src/elements/physics/flows/SoftSurfaceFlow.ts`,
      `src/elements/geometry/SurfaceFlow.ts`, `src/scene/graph/GraphFlow.ts`, `src/elements/fields/FluidFieldFlow.ts`,
      `src/elements/raytrace/RaySceneFlow.ts`
- [x] T021 [P] [US1] O céu e as nuvens: `src/elements/scene/sky/` (Sky, SkyAmbient, SkyAerial),
      `src/elements/scene/environment/EnvironmentFlow.ts`, `src/elements/media/clouds/` (CloudNoise, CloudLight,
      Cloud), `src/presentation/flows/` (SkyComposite, SkyOverflow, SkyReactive)
- [x] T022 [P] [US1] A sombra e a luz: `src/elements/scene/LightStateFlow.ts`, `src/presentation/flows/ShadowFlow.ts`,
      `ShadowRequestFlow.ts`, `AreaShadowFlow.ts`, `src/elements/lighting/ProbeFlow.ts`,
      `src/elements/lighting/caustics/CausticsFlow.ts`, `src/elements/media/FroxelFlow.ts`,
      `src/presentation/flows/FroxelReachFlow.ts`, `src/elements/material/virtual/VirtualTextureFlow.ts` — com a
      sequência zerar → escrever → ler dos pedidos de páginas
- [x] T023 [US1] O desenho e os alvos do quadro: `src/presentation/flows/ForwardFlow.ts` (com `DrawCulling.ts`),
      `ParticleFlow.ts` (com `ParticleCulling.ts`), `PostFlow.ts`, `DebugFlow.ts`, `UIFlow.ts` — a cadeia de
      escritores de `FrameTargets` (color, depth, motion, reactive, light, overflow) declarada por `after`
- [x] T024 [US1] A refração: `src/elements/lighting/refraction/RefractionFlow.ts`,
      `src/presentation/flows/RefractionVolumeRequestFlow.ts`, `RefractionDenoiseFlow.ts`,
      `RefractionCompositeFlow.ts`, `RefractionMotionFlow.ts` (depende da cadeia dos alvos da T023)
- [x] T025 [P] [US1] O `MotionHistoryFlow` (`src/elements/scene/flows/MotionHistoryFlow.ts`) declarado como está (a
      cópia como escrita com leitura de atraso implícita, com `after` nenhum e a anotação de que sai na fase 7)
- [x] T026 [P] [US1] Os Flows dos smokes: `src/__smokes__/pointCloud.ts`, `rayScene.ts`, `fluidField.ts`,
      `support/volumeQuery.ts`, `support/workOwner.ts`
- [x] T027 [US1] Fechar o diagnóstico: `frameOrder.test.ts` exige zero escritores sem sequência e zero acessos não
      declarados nos estágios padrão; cada diferença de ordem restante listada em `baseline.md` com a razão (SC-003) e
      cada linha do SC-002 coberta ou justificada
- [x] T028 [US1] Ponto de controle da fase 4 em `checkpoints.md`; registro e envio

---

## Phase 5: US1 + US2 — a troca e os erros (Priority: P1)

**Goal**: o quadro é gravado na ordem do grafo; a prioridade deixa de ordenar; os erros de declaração param a
montagem.

**Independent Test**: os testes de erro do quickstart; os smokes dos casos tocados sem diferença de imagem.

- [x] T029 [US1] Gravar pela lista do grafo em `src/scene/systems/ExecutionSystem.ts`, mantendo o `frame.marker` por
      rótulo de fase (um grupo a cada trecho contíguo do mesmo rótulo) e por Flow
- [x] T030 [US1] Tirar a ordem do `FlowRegistry` (`src/scene/flows/FlowRegistry.ts`): a prioridade só escolhe o
      vencedor do `bodyType`; `flowsInPhase` lista por rótulo sem prometer ordem de execução; `Phase.ts` documenta as
      fases como rótulos; ajustar os testes de `src/scene/flows/__tests__/`
- [x] T031 [US1] Tirar as prioridades de ordem e os comentários de encaixe de `src/presentation/flows/defaults.ts` e
      `src/elements/physics/flows/defaultFlows.ts` (ficam as que escolhem `bodyType`); atualizar a fixture e o
      `frameOrder.test.ts` para a ordem do grafo como a referência
- [x] T032 [US2] Fazer os erros valerem: `cycle` e `unordered-writers` recusam a montagem (o Flow que fecha o erro não
      fica pronto e o evento de erro do motor nomeia os Flows e o dado); a vista do diretório lança
      `undeclared-access`; sai o modo de aviso; o dado lido sem escritor emite `frameDatumMissing`; testes em
      `src/scene/systems/flowBinding/__tests__/frameGraphErrors.test.ts` (feito: o acesso não declarado é recusado na
      montagem seguinte, não lançado no pedido — o pedido pode vir antes do pipeline que o declara)
- [x] T033 [US2] [GPU] Conferir que a imagem não muda nos casos que exercitam a ordem: `globalIllumination`
      (`cornell`, `lights-turning`), `refraction` (um caso de vidro), `clouds` (um caso), `fluidField` (um caso),
      `particles`/`pointCloud` — um por vez; registrar em `baseline.md`
- [x] T034 [US1] Ponto de controle da fase 5 em `checkpoints.md`; registro e envio

---

## Phase 6: US3 — a preparação na ordem do quadro (Priority: P2)

**Independent Test**: o registro embaralhado dá a mesma ordem e o mesmo resultado.

- [x] T035 [US3] `FlowBinder.prepareFrame` percorre a lista do grafo (as entregas de entidades, a reconciliação e o
      `framePrepare`) em `src/scene/systems/flowBinding/FlowBinder.ts`; um Flow que fica pronto entra no lugar que o
      grafo dá
- [x] T036 [P] [US3] Teste em `src/scene/systems/flowBinding/__tests__/prepareOrder.test.ts`: um Flow que consome no
      `framePrepare` a marca `produced` de outro, registrado antes do produtor; e um Flow por `bodyType` que nasce
      depois
- [x] T037 [P] [US3] `frameOrder.test.ts`: registrar os estágios padrão em ordem embaralhada (semente fixa, três
      permutações) e conferir a mesma ordem de quadro e de preparação (SC-005)
- [x] T038 [US3] Tirar a dependência da ordem de registro da `RaySceneFlow` (o comentário e o lugar do registro em
      `defaults.ts`; o JSDoc em `src/elements/raytrace/RaySceneFlow.ts`)
- [x] T039 [US3] Ponto de controle da fase 6 em `checkpoints.md`; registro e envio

---

## Phase 7: US4 — o quadro anterior pelo canal (Priority: P2)

**Independent Test**: os smokes de movimento existentes com a cópia retirada.

- [x] T040 [US4] Conferir por leitura e registrar em `research.md` (R8): o que a leitura com atraso 1 de um canal
      devolve quando o produtor não gravou no quadro (a geometria parada), em `src/scene/systems/` (o
      `TemporalChannel`) — e, se não for a fatia válida mais recente, a extensão do canal que o plano prevê
- [x] T041 [US4] `WorldTransform` com `history` e a leitura do quadro anterior pelo canal do pool com atraso 1 em quem
      lê `PreviousWorldTransform` (o desenho, as partículas, a refração); sai o pool `PreviousWorldTransform`
- [x] T042 [US4] O descritor `vertices` das geometrias escritas pela GPU com `history` (`src/elements/geometry/`), a
      leitura com atraso 1 em quem lê `previousVertices`; sai o descritor `previousVertices`
- [x] T043 [US4] Remover a cópia do `MotionHistoryFlow`; o Flow sai se nada mais restar nele, com o registro em
      `defaults.ts`
- [x] T044 [US4] [GPU] Conferir o movimento por pixel: os smokes que medem o vetor de movimento e o antisserrilhado
      temporal (`antialiasing`, e o caso de geometria deformada) — um por vez; registrar em `baseline.md`
- [x] T045 [US4] Ponto de controle da fase 7 em `checkpoints.md`; registro e envio

---

## Phase 8: US5 — o estágio que não roda no quadro (Priority: P3)

**Independent Test**: desligar um efeito com a cena rodando; os leitores seguem certos no mesmo quadro.

- [x] T046 [US5] `ctx.idle()` no `framePrepare` (`src/scene/flows/FlowBinding.ts`, `FlowRuntime.ts`): o Flow não é
      gravado no quadro e tudo o que ele escreve fica não produzido; `fresh` nos slots resolvidos de quem lê;
      `produced` passa a ser o caso de um dado só; teste em
      `src/scene/systems/flowBinding/__tests__/flowIdle.test.ts`
- [x] T047 [US5] Trocar os retornos cedo do `dispatch` por `idle` onde o Flow inteiro não roda (a lista sai do
      levantamento: `MotionHistoryFlow` se ainda existir, `RefractionCompositeFlow`, e os que a leitura achar em
      `src/elements/**` e `src/presentation/flows/`), e as verificações espalhadas dos leitores por `fresh` (o
      `hzb.age(0) === 0` do `ParticleFlow`, o `isProduced` da composição da refração)
- [x] T048 [US5] [GPU] Conferir um caso com a refração desligada e religada em execução (`refraction`) e um com as
      partículas (`particles`); registrar em `baseline.md`
- [x] T049 [US5] Ponto de controle da fase 8 em `checkpoints.md`; registro e envio

---

## Phase 9: US6 — os alvos temporários (Priority: P3)

**Independent Test**: a memória dos alvos numa cena com todos os efeitos, antes e depois.

- [x] T050 [US6] Medir: registrar em `baseline.md` a memória total dos alvos de desenho numa cena com todos os efeitos
      (a soma das texturas com `sizeFromCanvas`, a referência do SC-009) e listar os alvos candidatos (os que nenhum Flow lê com atraso ≥ 1), o
      intervalo de uso de cada um na ordem do grafo e quanto somam os que podem dividir memória (mesma spec,
      intervalos disjuntos), contra essa memória total
- [x] T051 [US6] Se a soma da T050 passar de 5 % da memória de alvos: `transient` no descritor de textura
      (`src/scene/descriptors/`), os intervalos (`DatumLifetime`) no grafo e a mesma textura para descritores
      disjuntos em `src/scene/systems/ResourceSystem.ts`; teste em
      `src/scene/systems/__tests__/transientTargets.test.ts`. Se não passar: registrar a medida e fechar a história
      sem a peça
- [x] T052 [US6] [GPU] Com a peça: um smoke de pós-processamento com todos os efeitos, sem diferença de imagem, e a
      memória medida de novo
- [x] T053 [US6] Ponto de controle da fase 9 em `checkpoints.md`; registro e envio

---

## Phase 10: US7 — mais de uma vista (Priority: P3)

**Independent Test**: uma cena com duas câmeras e uma textura que mostra a vista da segunda.

- [x] T054 [US7] Pesquisar e registrar em `research.md` (R11): quais Flows dependem da vista (pelos acessos do grafo:
      quem lê a câmera ativa ou os alvos do quadro, direta ou indiretamente), como a câmera ativa passa a ser
      fornecida por vista, o que `OffscreenRenderTarget` e `CanvasRenderTarget` já têm, e se algum Flow precisa mudar
      o que calcula
- [x] T055 [US7] Ponto de controle antes de construir, em `checkpoints.md`: o desenho escolhido, ou a saída da
      história para spec própria com a justificativa (plano, Complexity Tracking); registro e envio
- [x] T056 (não se aplica: a história saiu para spec própria, R11) [US7] Se fica: a `Vista` (câmera + alvo) como Resource, os Flows dependentes da vista instanciados por
      vista, os independentes uma vez, a aresta da vista desenhada em textura para a vista que a usa; testes de
      unidade do grafo com duas vistas
- [x] T057 (não se aplica: a história saiu para spec própria, R11) [US7] [GPU] Se fica: um caso de smoke com duas câmeras e a vista da segunda numa textura
- [x] T058 [US7] Ponto de controle da fase 10 em `checkpoints.md`; registro e envio

---

## Phase 11: US8 e fechamento

- [x] T059 [US8] `Application.frameGraph()` e o evento `frameGraphChanged` (`src/presentation/app/`,
      `src/scene/events/EventMap.ts`): os nós na ordem, as arestas com o dado, `idle`, e o tempo por nó do último
      `gpuFrameTimed`; teste em `src/presentation/app/__tests__/frameGraph.test.ts` (a soma dos tempos por nó contra
      o total do quadro, SC-011)
- [x] T060 [P] A documentação: o JSDoc de `Flow`, `slot.*`, `use.*`, `FlowRegistry.register` e `Phase`; o guia dos
      estágios em `clay-engine-doc`; as divergências do levantamento (a fase do `FroxelReachFlow`, a lista de fases de
      `registerPresentationDefaults`, o comentário fora do lugar do `skyReactive`)
- [x] T061 [P] O `ROADMAP.md` (seção 5.4: o item 1 feito) e as `PENDENCIAS.md` (o que ficou aberto, os defeitos de
      ordem anotados no caminho)
- [x] T062 [GPU] A bateria completa de smokes, um por vez, com as fixtures de imagem e de trajetória sem diferença
      (SC-003); registrar em `baseline.md`. **2026-12-07**: os 46 smokes; três falhas causadas pela 043 corrigidas
      (`2ebf42a6`); as outras já existiam antes da 043, conferidas no código de partida (`baseline.md`, "Fase 11")
- [x] T063 [GPU] As medidas contra as da T003: o tempo de CPU da gravação e o de GPU por quadro (SC-007, SC-008), a
      memória dos alvos (SC-009). **2026-12-07**: GPU igual em todas as cenas; CPU dentro da variação da partida, depois
      de `15bbe5db` (trabalho por quadro retirado) e `f4c02194` (o desempate pelo registro); memória 8,7 % menor
- [x] T064 Os portões: `npx vitest run`, `npm run lint`, `npm run format:check`, `npm run check:circular`,
      `npm run check:dead`, `npm run doc:coverage`, `npm run build:lib`. **2026-12-07**: todos passam (338 arquivos de
      teste, 2606 testes, 1 ignorado; lint com 0 erros)
- [x] T065 Ponto de controle final em `checkpoints.md`; registro, envio e o pedido de integração com as tarefas
      abertas

---

## Dependencies & Execution Order

- **Fase 1 → 2 → 3 → 4 → 5**: sequenciais. A 5 é a troca; nada depois dela começa antes.
- **Fases 6, 7 e 8**: independentes entre si, depois da 5.
- **Fase 9**: depois da 5 (precisa da ordem do grafo); **fase 10**: depois da 8 (usa `idle` e `fresh`).
- **Fase 11**: por último.
- Dentro da fase 4, T019–T022, T025 e T026 são paralelas (arquivos diferentes); T023 antes de T024 (a cadeia dos alvos
  do quadro); T027 depois de todas.

### Parallel Example: fase 4

```text
T019 a física
T020 as transformações e a geometria
T021 o céu e as nuvens
T022 a sombra e a luz
T026 os Flows dos smokes
```

## Implementation Strategy

Tudo o que está planejado é entregue, na ordem das fases. As fases 1 a 5 trocam a origem da ordem e são o núcleo: ao
fim da 5 o Princípio IV está cumprido. As fases 6 a 8 fecham o que a ordem fixa escondia (a preparação, o quadro
anterior, os retornos cedo). As fases 9 e 10 têm uma medida ou uma pesquisa antes de construir, com o critério de
decisão escrito na tarefa (T051, T055). A 11 mede, documenta e fecha.

Na iteração, só os testes do que a tarefa mudou e, nos smokes, só os casos listados; a bateria completa é a T062.
