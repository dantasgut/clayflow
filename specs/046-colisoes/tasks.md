# Tasks: A colisão única dos solvers

**Input**: Design documents from `/specs/046-colisoes/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/fase-de-contato.md, quickstart.md

**Tests**: pedidos pela spec (SC-001 a SC-007): testes de unidade das formas, do casco, da tabela de classes de par e
da composição dos módulos; smokes novos `shapePairs`, `stacking`, `fastBodies`, `broadphase`; os smokes de física
existentes com as mesmas referências (ou regravados com a diferença explicada).

**Organização**: nas 9 fases do plano (A a I). Cada fase fecha com um ponto de controle: registro no ramo, entrada
datada em `checkpoints.md`, envio do ramo.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: pode rodar em paralelo (arquivos diferentes, sem dependência de tarefa aberta)
- **[Story]**: a história da spec (US1…US6)
- **[GPU]**: precisa de smoke de navegador; um por vez, sem cabeça, avisando antes

## Phase 1: Setup (a referência)

- [x] T001 Criar `specs/046-colisoes/baseline.md`: o inventário de partida (as instâncias de `ColliderSet`, as três
      grades e onde cada uma é montada, os laços sem orçamento com arquivo e linha) — é a conta que a SC-001 fecha
- [x] T002 [GPU] A referência de comportamento da partida são as fixtures dos smokes de física (`baseline.md`); o tempo
      de GPU por estágio é medido na fase C (T035), onde o trabalho na GPU muda — nas fases A e B ele é o mesmo
- [x] T003 Ponto de controle da fase 1 em `specs/046-colisoes/checkpoints.md`; registro e envio

---

## Phase 2: Fase A — o recurso único de colisão (US1, Priority: P1)

**Goal**: os dados derivados dos colisores existem uma vez; os dez estágios leem por slot; o rígido usa o módulo comum
de formas.

**Independent Test**: os smokes de física com as mesmas referências; a busca por `ColliderSet` no código não acha
nada; uma cópia dos derivados na memória da GPU.

- [x] T004 [US1] Criar o Resource singleton `CollisionScene` em `src/elements/physics/collision/CollisionScene.ts`
      com os descritores `owners`, `surfaces`, `large`, `counts` (o que `ColliderSet.ts` monta hoje), no molde de
      `LightViewAtlas` e `RayScene`
- [x] T005 [US1] Criar `CollisionSceneFlow` em `src/elements/physics/collision/CollisionSceneFlow.ts`: mantém os
      derivados por evento (a lógica de `syncColliders` que hoje está copiada nos estágios); entra em
      `src/elements/physics/flows/defaultFlows.ts` antes dos solvers, com a ordem declarada
- [x] T006 [US1] Em `src/elements/physics/colliders/colliderResources.ts`: os derivados passam de `'private'` a
      `{ slot: 'collision', descriptor }`; os registros passam a um resolvedor nomeado que entrega o pool ou, na cena
      sem aquele pool, o buffer mínimo guardado uma vez no `CollisionScene` (os buffers de reserva deixam de existir
      por estágio)
- [x] T007 [P] [US1] `SPHFlow.ts` e `PBFFlow.ts`: declarar `slot.singleton(CollisionScene.schema)`; remover a
      instância de `ColliderSet` e as ligações à mão
- [x] T008 [P] [US1] `FEMFlow.ts` e `XPBDFlow.ts`: o mesmo
- [x] T009 [P] [US1] `MPMFlow.ts` (as duas instâncias, fluido e sólido): o mesmo
- [x] T010 [P] [US1] `src/elements/particles/DiffuseFlow.ts` e `EmitterFlow.ts`: o mesmo
- [x] T011 [P] [US1] `src/elements/fields/FluidFieldFlow.ts` e `src/elements/physics/queries/SpatialQueryFlow.ts`:
      o mesmo
- [x] T012 [US1] `LCPFlow.ts` e `src/elements/physics/shaders/lcp.ts`: o rígido lê do `CollisionScene` os mapas de
      dono, as contagens e a lista dos grandes, e os pools pelo mesmo resolvedor dos outros estágios; não monta nada
      próprio. As funções de forma do `rb_narrowphase.wgsl` ficam até a fase D: o rígido faz as contas no referencial
      do bloco do corpo e liga os corpos para escrita, e o módulo de hoje (`collider_set.wgsl`) faz no da âncora das
      partículas e os liga para leitura — o módulo comum de formas (T040) nasce sem recursos, com a pose por argumento,
      e é ele que os dois passam a usar
- [x] T013 [US1] Remover `src/elements/physics/colliders/ColliderSet.ts` e a exportação em `colliders/index.ts`;
      ajustar `src/elements/gpu/shaders/math.ts`, `constants.ts` e `src/__smokes__/shaderLibrary.ts`
- [x] T014 [US1] Testes de unidade: `ColliderSet.test.ts` vira `CollisionScene.test.ts` (os derivados por evento, a
      realocação, um Resource por cena); `LCPFlow.owners.test.ts` e os testes de contrato dos estágios ajustados
- [x] T015 [GPU] [US1] Os smokes de T002, um por vez, com as mesmas referências; diferença só se explicada
- [x] T016 Ponto de controle da fase A em `checkpoints.md` (com a contagem de cópias antes e depois); registro e envio

---

## Phase 3: Fase B — uma grade de pontos (US1, Priority: P1)

**Goal**: `SpatialHashGrid` é a única implementação de grade; a ordenação na célula e a lista de vizinhos são opções
dela.

**Independent Test**: SPH, PBF, secundárias, campo e contato entre partículas com as mesmas trajetórias; o custo da
busca de vizinhos não sobe.

- [x] T017 [US1] `src/elements/gpu/compute/SpatialHashGrid.ts` e `compute/wgsl/spatial_hash.wgsl`: a função da célula
      como ponto de extensão (tabela periódica ou espalhamento); os estágios opcionais de ordenação dentro da célula e
      de lista de vizinhos (o que hoje são `ns_sort_cells.wgsl` e `ns_find.wgsl`), os dois com teto e contador de
      estouro
- [x] T018 [US1] `src/elements/gpu/NeighborSearchPipeline.ts` vira configuração de `SpatialHashGrid`; os programas
      `ns_*.wgsl` que ficarem duplicados saem
- [x] T019 [US1] A publicação da grade de um pool pelo solver dono: não criada — nenhum leitor pode usá-la (T020)
- [x] T020 [US1] Conferido caso a caso (`research.md`, R5): as secundárias leem as posições do fim do quadro e a grade
      do solver é a de uma iteração atrás; o campo dos fluidos tem outros itens e outra célula; o contato entre
      partículas refaz a lista a cada rodada. Os três ficam com instância própria da mesma implementação
- [x] T021 [US1] `src/elements/physics/coupling/ParticleContactFlow.ts` e `particle_contact.wgsl`: sai a lista
      ligada; entra `SpatialHashGrid` com a ordem determinística
- [x] T022 [US1] Testes de unidade de `SpatialHashGrid` (as duas funções de célula, a ordenação, os tetos) em
      `src/elements/gpu/compute/__tests__/`; `ParticleContact.test.ts` ajustado
- [x] T023 [GPU] [US1] Smokes `limits`, `fluidBehavior`, `trajectories`, `coupling`, `particles`, `contactSet`,
      `rigidContacts` com as mesmas referências; `fluidField` falha só no tempo do caso `high`, como antes (C19). O
      custo da ordenação por célula sai na medida por etapa da T035
- [x] T024 Ponto de controle da fase B; registro e envio

---

## Phase 4: Fase C — tabela de formas e fase larga (US4, Priority: P2)

**Goal**: as formas numa estrutura consultada por pares e por pontos; partículas e consultas param de percorrer todos
os colisores.

**Independent Test**: smoke `broadphase` — as três estruturas dão os mesmos pares; o tempo por etapa publicado.

- [x] T025 [US4] O esquema `CollisionShape` (caixa com o movimento do passo, tipo, slot, dono, nível, camada, máscara,
      superfície física) em `src/elements/physics/collision/schemas.ts`; o programa `collision_table.wgsl` em
      `gpu/wgsl/kernels/`. Quem o roda é um estágio novo, `CollisionIndexFlow`, uma vez por quadro: o
      `CollisionSceneFlow` vem antes do solver rígido (que lê os dados derivados dele) e a tabela precisa da pose que
      o solver rígido deixa — um estágio só não fica nos dois lugares da ordem do quadro (R4, adendo)
- [x] T026 [US4] A grade hierárquica das formas (níveis por potência de dois, via `SpatialHashGrid`): a função de
      célula das formas (`collision_grid_cells.wgsl`, opção `cells` da `SpatialHashGrid`), a grade passada ao índice
      (`collision_index_pack.wgsl`) e os pares candidatos por ela (`collision_pairs.wgsl`, entrada
      `collision_pairs_grid_main`), com teto e contador de estouro. A consulta das formas vale para ponto e para caixa
      (`collision_box_begin`)
- [x] T027 [US4] A consulta por ponto em `gpu/wgsl/math/collision_near.wgsl`: `collision_near_begin_at`,
      `collision_near_next` (orçamento por consulta), conforme o contrato; `collision_near_begin` (no referencial da
      âncora) em `collider_set.wgsl`
- [x] T028 [P] [US4] Varredura e poda num eixo: a chave de cada forma (o canto mínimo no eixo) e a ordenação por
      `RadixSort` uma vez por passo (`PairSweep`, 24 bits, no mesmo passe das chaves); a cada subpasso, a maior margem
      de movimento (um `atomicMax`) e os pares (`collision_pairs_sweep.wgsl`), com orçamento por forma e contador de
      estouro. O eixo de maior variância vem das estatísticas (T031)
- [x] T029 [US4] O construtor de árvore: `ray_lbvh.wgsl` e `ray_refit.wgsl` gravavam os nós só no pool da estrutura
      de raios (um recurso com fornecedor não aceita outra fonte). A parte comum saiu para
      `src/elements/gpu/shaders/lbvh.ts` (os recursos privados da construção, os códigos de Morton, a redução da
      caixa do conjunto e `lbvhModules(nós)`: a hierarquia e as caixas de baixo para cima no destino de quem
      constrói); a estrutura de raios passou a usá-la, e as caixas das folhas de triângulos e de esferas ficaram em
      `ray_refit_prims.wgsl`. Um construtor só
- [x] T030 [US4] A árvore das formas (`PairTree`: os temporários, os nós e os programas do construtor comum ligados a
      eles; `collision_tree_boxes.wgsl`) e os pares por ela (`collision_pairs_tree.wgsl`: a descida com pilha fixa e
      orçamento de nós). Montada a cada passo quando é a estrutura em vigor; a reconstrução só por evento das formas
      paradas entra com as consultas pela árvore (fase H)
- [x] T031 [US4] A escolha da estrutura, no `CollisionScene`, com histerese (`COLLISION_DIRECT_MAX` 64, a volta em 48):
      poucas formas, todas; muitas, a grade para os pontos e a árvore para os pares. **As estatísticas lidas da GPU
      não foram construídas**: medido (T035), a escolha depende só da contagem, que a CPU conhece por evento — a
      árvore ganha ou empata em todas as cenas, com qualquer razão de tamanhos e em cena alongada. O estouro segue
      lido de volta pelo solver rígido a cada 60 quadros. Fixar a estrutura (`indexMode`, `pairMode`, `sweepAxis`) é
      diagnóstico, para o smoke
- [x] T032 [US4] `collider_set.wgsl` e os solvers de partículas: o laço sobre `collider_set_count()` virou a consulta
      por ponto em `contact_response`, `contact_reaction`, `fluid_boundary`, `fluid_adhesion`, `collider_surface` e no
      próprio `collider_set` (a distância, o corpo mais próximo, o trajeto) — SPH, PBF, MPM, FEM, XPBD, emissor e
      secundárias. O dono e a superfície física de cada collider vêm da tabela de formas (uma ligação de storage no
      lugar de duas). A película e as consultas espaciais pedem a distância sem alcance: percorrem a tabela inteira
      até a fase H (a árvore)
- [x] T033 [US4] `LCPFlow.ts`: saíram `rb_broadphase.wgsl`, os proxies, a grade própria e a lista de "grandes" (com o
      descritor `large` e a forma da fase larga do `CollisionScene`). O rígido grava a tabela de formas a cada passo
      (a pose predita) com os mesmos programas (`ShapeIndex`), no índice do `CollisionScene`, e lê dele os pares a cada
      subpasso. O conjunto de contatos é o da referência (`contactSet`, 1 000 e 10 000 corpos, 60 passos)
- [x] T034 [US4] Smoke novo `src/__smokes__/broadphase.ts` pelo caminho de autoria: tamanhos mistos (1 mm a 100 m), a
      tabela lida de volta, as partículas nos dois modos do índice, os três fluidos, a caixa da forma que se move; e os
      pares do solver rígido pelas três estruturas (a grade, a varredura e poda, a árvore) em cena compacta, alongada e
      de tamanhos mistos — o mesmo conjunto em cada um dos 40 passos, sem estouro, com a estrutura pedida em uso
- [x] T035 [GPU] [US4] `broadphase` e os smokes de física passam; os limiares e os custos medidos estão no adendo da
      R4 em `research.md` (a consulta por ponto de 4 a 256 formas; os pares pelas três estruturas em seis cenas; contra
      a fase larga antiga; o custo do índice em cena só de rígidos). Da medida saíram três mudanças: a grade procura só
      dos níveis do tamanho da forma para cima; a hierarquia da árvore é refeita a cada 10 quadros e reajustada nos
      outros passos; a forma de origem é lida uma vez por consulta
- [x] T036 Ponto de controle da fase C; registro e envio
- [ ] T036 Ponto de controle da fase C; registro e envio

---

## Phase 5: Fase D — formas novas e fase estreita (US2, Priority: P1)

**Goal**: toda forma colide com a sua geometria exata; `Contact` só com geometria.

**Independent Test**: smoke `shapePairs` — a matriz de pares de forma contra a referência na mesma representação.

- [x] T037 [P] [US2] `CapsuleCollider.ts`, `CylinderCollider.ts`, `ConeCollider.ts` em
      `src/elements/physics/colliders/` (a base comum em `AxisCollider.ts`: as medidas, o centro, a rotação da forma;
      um pool por tipo, dono, raio de arredondamento no cilindro e no cone). Entram na tabela de formas; os solvers de
      partículas e as consultas colidem com elas. O solver rígido passa a formar pares com elas na T043 em diante
- [x] T038 [P] [US2] `ConvexCollider.ts`: o casco calculado na criação (`convexHull.ts`: vértices, faces com o
      contorno, arestas; triângulos coplanares viram uma face; tetos de 64 vértices e 128 faces) e a arena de cascos
      nos descritores do `CollisionScene` (`hulls`, formato em `hullArena.ts`); a distância e o suporte na GPU em
      `collision_hull.wgsl`; testes de unidade do casco e da distância contra a referência em 64 bits
- [x] T039 [P] [US2] `CompoundCollider.ts`: formas filhas com pose local (cada uma dada como um colisor); entram na
      tabela de formas como formas do mesmo dono. O casco e as filhas não têm pool de tipo: o `CollisionScene` as
      lista por evento (descritor `extra`), e o programa da tabela as põe depois das dos pools. Os mapas de dono e de
      superfície física viraram um só (`meta`, duas palavras por forma): o programa da tabela fica nas 10 ligações
      de storage deste adaptador
- [x] T040 [US2] `gpu/wgsl/math/collision_shapes.wgsl`: distância e função de suporte por forma, sem recursos (a pose
      e as medidas por argumento): a caixa, a esfera, a cápsula, o cilindro e o cone (`shape_distance`,
      `shape_support`, `shape_half`); `collider_set.wgsl` usa o módulo (a geometria vem da tabela de formas; o módulo
      de leitura do índice passou a `collision_index_read.wgsl`). `rb_narrowphase.wgsl` saiu: o solver rígido lê as
      formas no mundo por `collision_world.wgsl` (a pose, a distância, o suporte, a velocidade de um ponto)
- [x] T041 [US2] `src/elements/physics/bodies/RigidBody.ts` e `schemas/LCPSchema.ts`: `body_shape` saiu do registro do
      corpo. A forma é do colisor (cápsula, cilindro, cone, casco e composição entram por `shape`); o volume, o centro
      de massa e a inércia saem da forma (`bodies/massProperties.ts`). O corpo guarda os eixos principais de inércia
      (`inertia_axes`) e o centro de massa a partir da origem da forma (`com`); a inércia é aplicada nesses eixos em
      todo o solver (`rigid_inertia.wgsl`), e a pose publicada é a da origem da forma
- [x] T042 [US2] O registro `CollisionContact` (ponto, normal, profundidade, formas, corpos, feição, contagem do par,
      chave) separado da linha do solve (`RBContact`); `rb_build_lcp.wgsl` monta a linha (a partida a quente é
      procurada ali), `rb_solve_lcp.wgsl` e `rb_contact_accumulate.wgsl` leem os dois pelo mesmo índice
- [x] T043 [US2] Os pares por classe: quatro listas (`collision_pair_list`, uma faixa por classe), a contagem de cada
      uma e uma entrada do despacho indireto por classe; cada par sai uma vez (forma A de um corpo que se move). A
      tabela de classes em `collision_pair.wgsl` (`collision_pair_class`) e na referência (`pairClass`), com teste de
      unidade. A separação é feita na emissão (o contador atômico da classe), sem `Compaction`: não há lista única a
      compactar. Corpos ligados por junta não formam par (`collision_pair_exempt`, adiantado da T081)
- [x] T044 [P] [US2] `collision_narrow_analytic.wgsl`: a esfera e a cápsula contra qualquer forma, e o plano contra
      toda forma
- [x] T045 [P] [US2] `gpu/wgsl/math/sat.wgsl` e `collision_narrow_sat.wgsl`: normais das faces e arestas contra
      arestas, a feição vencedora (a face preferida à aresta por uma fração da profundidade; arestas quase paralelas
      não são eixo), a face recortada com identidade estável de cada ponto, até 4 pontos
- [x] T046 [P] [US2] `gpu/wgsl/math/gjk.wgsl` e `collision_narrow_gjk.wgsl`: GJK e EPA com orçamento fixo e politopo
      de tamanho fixo; os pontos pelo apoio na direção da normal e nas quatro vizinhas
- [x] T047 [P] [US2] `collision_narrow_sdf.wgsl`: os pontos de amostra do convexo no campo de distância (o teste de
      antes, para todas as formas)
- [x] T048 [US2] `collision_contact_at` (partícula contra qualquer forma, distância exata): em `collider_set.wgsl`, e
      não em `collision_near.wgsl` — a consulta das formas não tem recursos de pose, e o contato precisa da pose do
      corpo dono
- [x] T049 [US2] Testes de unidade das formas e dos testes de par contra referência em 64 bits na mesma
      representação: `physics/reference/shapes.ts` com `collisionShapes.test.ts` (a distância direta contra a que sai
      da função de suporte, a normal contra a derivada, o suporte sobre a superfície, a caixa envolvente justa, o
      casco) e `physics/reference/pairs.ts` com `collisionPairs.test.ts` (a tabela de classes; os segmentos; o GJK e o
      EPA contra a folga entre os planos de apoio; os eixos separadores; a face recortada; a aresta contra aresta; a
      cápsula deitada e em pé; o cilindro em pé e o cone deitado; o plano; todo par nos dois sentidos)
- [x] T050 [US2] Smoke novo `src/__smokes__/shapePairs.ts` pelo caminho de autoria: as formas contra a referência
      (raios e partículas) e a matriz de pares do solver de corpos — sete formas como corpo contra sete paradas (49
      pares): os contatos da GPU contra a referência em 64 bits na mesma pose, e a queda de cada uma sobre cada outra
- [x] T051 [GPU] [US2] Rodados `shapePairs`, `rigidShapes`, `rigidContacts`, `contactSet` e os demais smokes do solver
      rígido; medidos os eixos separadores contra o GJK em cascos de 12 e de 42 vértices, com a escolha registrada em
      `research.md` (R6, adendo das medidas): casco de até 36 arestas por eixos separadores, acima disso por GJK
- [x] T052 Ponto de controle da fase D; registro e envio

---

## Phase 6: Fase E — os estabilizadores (US5, Priority: P2)

**Depende de**: 045 fases A e B (o material por corpo: atrito e restituição combinados dos dois lados).

**Goal**: pilhas, repouso e atrito estáveis, sem energia criada.

**Independent Test**: smoke `stacking` — pilha de 20, rampa, duas pilhas; a energia não cresce.

- [ ] T053 [US5] A correção de penetração por impulso separado em `rb_solve_lcp.wgsl` e `rb_lcp_commit.wgsl`; saem
      `lcp_bias` e a correção de posição a 0,1
- [ ] T054 [GPU] [US5] Medir a alternativa do contato mole por subpasso contra o impulso separado (pilha em repouso:
      energia e afundamento); fica o que passar na SC-004 com menor custo; registrar em `research.md` (R10)
- [ ] T055 [US5] A ordem por cores: o `GraphColorer` sobre o grafo de contatos, juntas e molas; o solve cor a cor; o
      que passa do teto de cores segue pela divisão de massa
- [ ] T056 [US5] `rb_joints_main.wgsl` e `rb_springs_main.wgsl` deixam o fio único e entram no mesmo grafo colorido
- [ ] T057 [GPU] [US5] Medir colorir por subpasso contra colorir por passo e reusar; fixar o teto de cores;
      registrar em `research.md` (R11)
- [ ] T058 [US5] As ilhas: `island_label.wgsl` (propagação do menor rótulo com salto de ponteiro, rodadas com
      orçamento); sono e despertar da ilha inteira; o contato com corpo acordado acorda a ilha (corrige
      `rb_solve_lcp.wgsl:194`); o estado pelo canal temporal
- [ ] T059 [US5] O contato persistente pelo canal temporal: a chave (par, feição), os impulsos e as âncoras nos dois
      referenciais (`contact_persist.wgsl`); a tabela de partida a quente de hoje migra; a sondagem com teto
- [ ] T060 [US5] As âncoras de atrito (`contact_anchor.wgsl`); o atrito e a restituição lidos dos dois corpos pela
      regra de combinação da 045
- [ ] T061 [US5] O estado do contato da partícula (forma tocada, âncora, impulso) num pool no slot da partícula; os
      solvers de partículas ganham atrito estático contra sólido
- [ ] T062 [US5] O amortecimento aplicado uma vez (sai a aplicação dupla em `rb_predict.wgsl` e `rb_lcp_commit.wgsl`;
      a 045 fase B fecha o mesmo ponto — fazer uma vez só)
- [ ] T063 [US5] Smoke novo `src/__smokes__/stacking.ts`: pilha de 20 caixas, corpo em rampa no limite do atrito, duas
      pilhas que se tocam, corpo dormindo atingido por outro; a série de energia
- [ ] T064 [GPU] [US5] Rodar `stacking`, `joints`, `energy`, `rigidContacts`, `coupling`; regravar as referências só
      com a diferença explicada pela troca do estabilizador
- [ ] T065 Ponto de controle da fase E; registro e envio

---

## Phase 7: Fase F — contato contínuo (US3, Priority: P2)

**Goal**: nada atravessa por ser rápido ou fino.

**Independent Test**: smoke `fastBodies`.

- [ ] T066 [US3] O corpo rápido (anda mais que a sua menor medida no passo): avanço conservador pela distância do GJK
      até o tempo de impacto, com orçamento; o passo do corpo cortado ali
- [ ] T067 [US3] `collision_sweep` no módulo comum, sobre as formas da fase larga com a caixa do movimento; substitui
      `collider_set_sweep`
- [ ] T068 [US3] SPH, MPM, FEM, XPBD, emissor e secundárias adotam `collision_sweep` (hoje só o PBF varre)
- [ ] T069 [US3] Smoke novo `src/__smokes__/fastBodies.ts`: projétil contra parede fina, partículas rápidas contra
      placa, corpo girando rápido
- [ ] T070 [GPU] [US3] Rodar `fastBodies` e os smokes de fluido
- [ ] T071 Ponto de controle da fase F; registro e envio

---

## Phase 8: Fase G — malhas, corpo mole e tecido (US2, Priority: P1)

**Goal**: malha por triângulos sem tranco nas arestas internas; corpo mole e tecido que não se atravessam.

**Independent Test**: caso `deslizar` do `meshCollider`; caso de tecido dobrado sobre si.

- [ ] T072 [US2] `MeshCollider.ts`: a opção de teste por triângulos (parado) com árvore própria montada na GPU na
      criação, pelo construtor de T029
- [ ] T073 [US2] `collision_narrow_mesh.wgsl`: árvore → triângulos na caixa do convexo (com orçamento) → convexo
      contra triângulo; a normal dos vizinhos nas arestas internas
- [ ] T074 [US2] Partícula contra malha: o triângulo mais próximo pela árvore em `collision_contact_at`
- [ ] T075 [US2] Vértice contra triângulo e aresta contra aresta para corpo mole e tecido, pela grade de pontos
      (`XPBDFlow.ts`, `FEMFlow.ts`); o autocontato
- [ ] T076 [US2] Corpo côncavo em movimento: o campo assado e os pontos de superfície do corpo; ou a composição
      declarada
- [ ] T077 [GPU] [US2] `meshCollider` com os casos novos (`deslizar`, `triangulos`); `softSurface` com o autocontato
- [ ] T078 Ponto de controle da fase G; registro e envio

---

## Phase 9: Fase H — consultas, filtros e orçamentos (US6, Priority: P3)

**Goal**: as consultas pelos mesmos colisores e pela mesma estrutura; nenhum laço sem teto.

**Independent Test**: `spatialQueries` com as formas novas; a busca dos laços de `baseline.md` não acha nenhum sem
teto.

- [ ] T079 [US6] `SpatialQueryFlow.ts`, `RayQuery.ts` e `queries/shaders.ts`: o raio e a forma varrida atravessam a
      árvore das formas com teste exato por forma; saem os passos de distância por todos os colisores
- [ ] T080 [US6] `CharacterController.ts`: a consulta "formas perto do ponto"
- [ ] T081 [US6] `layer` e `mask` em todos os colisores (`Collider.ts`) e na tabela de formas; o teste na fase larga;
      a exceção por par das juntas — **feito na fase D**: a exceção por par das juntas (`collision_pair_exempt`,
      `rb_joint_pairs.wgsl`). **Falta**: `layer` e `mask` nos colisores
- [ ] T082 [US6] Teto e contador de estouro nos laços que restarem da lista de `baseline.md`; o aviso lido como os
      outros contadores. Inclui o contador de estouro dos dois tetos postos na fase B (a ordenação por célula,
      `GRID_SORT_MAX`; os candidatos da busca de vizinhos, `GRID_NEIGHBOR_CANDIDATES`), que hoje cortam sem avisar
- [ ] T083 [US6] `SpatialQueries.test.ts` com as formas novas e os filtros
- [ ] T084 [GPU] [US6] `spatialQueries`
- [ ] T085 Ponto de controle da fase H; registro e envio

---

## Phase 10: Fase I — fechamento

- [ ] T086 [P] Reescrever `clay-engine-doc/docs/guides/colisoes.md` para o que existe; a fase de contato em
      `physics_flows.md`
- [ ] T087 O inventário de fechamento em `baseline.md` (SC-001): uma cópia dos derivados, uma grade, nenhum caminho
      próprio de colisores, nenhum laço sem teto
- [ ] T088 [GPU] A medida de fechamento: o custo da colisão nas cenas existentes contra a partida; 10 mil corpos
      rígidos dentro do quadro de 60 Hz
- [ ] T089 Atualizar `specs/PENDENCIAS.md` e `specs/ROADMAP.md`
- [ ] T090 Os portões: `npm run lint`, `npm run format:check`, `npm run check:circular`, `npm run check:dead`,
      `npx tsc --noEmit`, `npm run test:coverage`, `npm run doc:coverage`, `npm run build:lib`
- [ ] T091 [GPU] A bateria dos smokes de física, um por vez
- [ ] T092 Ponto de controle final; confirmar com o usuário antes do pedido de integração

---

## Dependências

- Fase A antes de tudo, nesta spec e nas irmãs (045 e 047).
- Fase B: só depende da A. A 047 fase A espera por ela.
- Fase C antes da D (os pares) e da H (a árvore).
- Fase D antes da E, da F e da G. A 045 fase C espera por ela.
- Fase E espera a 045 fases A e B (o material por corpo).
- T029 (o construtor de árvore) antes de T030, T072 e T079.

## Estratégia

Entrega inteira, fase a fase na ordem das dependências. Nenhuma fase fica parcial: cada uma fecha com os testes, os
smokes do que mudou e o ponto de controle.
