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
- [x] T036 Ponto de controle da fase C; registro e envio (o ponto de controle "fase C fechada: as medidas e a
      escolha", 2026-12-11; a caixa tinha ficado sem marcar)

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

- [x] T053 [US5] Saem `lcp_bias` (o viés de Baumgarte na velocidade) e a correção de posição a 0,1
      (`rb_contact_accumulate.wgsl` saiu). No lugar, a escolha da T054: o contato mole por subpasso (`lcp.wgsl`,
      `lcp_normal_step`) e um passe de relaxamento sem a correção depois de a posição andar
- [x] T054 [GPU] [US5] Medido em `research.md` (adendo do R10): a correção rígida desfeita no relaxamento ganha
      energia e balança a torre (até 0,7 m/s); o contato mole fica de pé sem ganho de energia. Fica o contato mole
      (60 Hz, amortecimento 10, 8 subpassos, 2 iterações + 1 de relaxamento)
- [x] T055 [US5] A ordem por cores: os pares em contato coloridos na GPU a cada passo (`rb_color.wgsl`: rodadas com
      orçamento, disputa por corpo com duas chaves), o solve cor a cor; o que não acha cor segue por Jacobi com divisão
      de massa. **Desvio**: não é o `GraphColorer` — ele lê o estado de volta na CPU a cada lote de rodadas e os
      intervalos das cores para gravar os despachos, o que não cabe a cada passo; ficam duas peças de coloração (a
      unificação é a T055b)
- [x] T055b [US5] Unificar a coloração: o módulo do `GraphColorer` ganha o modo só na GPU (`GraphColorRounds`:
      arestas `vec4u` com as duas chaves de quem chama, a contagem lida de um buffer, rodadas fixas num passe só — cada
      rodada solta as disputas no fim, sem zerar buffers —, estado, lista por cor e argumentos indiretos por cor) e o
      solver de corpos o usa para os pares (a cada passo) e para as juntas (quando o pool muda); o solver só escreve
      as arestas (`rb_contact_edges.wgsl`, `rb_joint_edges.wgsl`) e os contatos de sobra por corpo.
      `rb_color.wgsl` e `rb_joint_color.wgsl` saíram. Mesmo resultado: `trajectories` idêntico bit a bit,
      `contactSet`, `stacking`, `joints`, `rigidContacts` passam (10 000 corpos: 8,3 ms por quadro, 190 MiB)
- [x] T056 [US5] As molas: uma invocação por mola, os impulsos somados em ponto fixo (`rb_springs_main.wgsl`). As
      juntas: coloridas na GPU quando o pool delas muda (`rb_joint_color.wgsl`) e resolvidas cor a cor
      (`rb_joints_color_main`); as sem cor, em sequência (`rb_joints_spare_main`). Juntas e molas ligam os corpos nas
      ilhas. **Desvio**: num grafo próprio, não no dos contatos (as juntas são resolvidas antes dos contatos, numa fase
      à parte do subpasso: não disputam corpo com eles)
- [x] T057 [GPU] [US5] Medido em `research.md` (adendo do R11): a coloração por passo (os contatos mudam a cada passo;
      reusar não cabe) custa pouco — de 4 para 16 rodadas, 7,35 para 8,65 ms por quadro na pilha de 10 000, que usa 9
      cores. Teto de 12 cores, 16 rodadas (0 pares de sobra)
- [x] T058 [US5] As ilhas: `island_label.wgsl` (o menor rótulo pelos pares em contato, pelas juntas e pelas molas, com
      salto de ponteiro, 12 rodadas; cada meia rodada lê uma cópia dos rótulos — o resultado não depende da ordem);
      a ilha dorme e acorda inteira; o corpo que chega acorda a ilha. O estado entre quadros é o do corpo (o tempo
      quieto no registro dele); os rótulos são refeitos a cada passo
- [x] T059 [US5] A partida a quente pelo canal temporal: uma série de duas fatias no trabalho do solver (slot `warm`);
      o primeiro passo do quadro lê a anterior, os outros a atual (`rb_warm.wgsl`). A entrada guarda a identidade
      inteira (as duas formas e a feição): duas identidades com a mesma mistura de 32 bits não se sobrescrevem mais
      (era o que fazia o conjunto de contatos de 10 000 corpos variar de uma execução para outra). **Desvio**: as âncoras
      não persistem entre passos (a T060 mostra que não precisa)
- [x] T060 [US5] O atrito estático e o dinâmico no cone (`lcp_friction_step`) e a âncora no centro do contato: o
      deslizamento tangencial acumulado no passo volta pela mesma mola. O atrito é do par (no centro do contato, com a
      torção); atrito e restituição combinados dos dois corpos (média geométrica, máximo). O atrito estático do corpo
      rígido (`staticFriction`, do material ou dado à mão). **Desvio**: sem `contact_anchor.wgsl` à parte (a âncora é
      o centro do contato preso aos dois corpos, em `rb_solve_lcp.wgsl`)
- [x] T061 [US5] Os solvers de posição (XPBD e FEM) ganham atrito estático e dinâmico contra sólido
      (`contact_push_out_frictional`, Müller et al. 2014), com o atrito do material da partícula combinado com o do
      corpo do sólido e a reação tangencial no corpo. **Desvios**: sem pool de estado do contato (o atrito de posição
      desfaz o deslizamento relativo a cada subpasso: o cubo elástico a 20° anda 0,01 cm em 5 s); os fluidos (SPH,
      PBF) não ganham atrito de Coulomb (a fronteira deles é a adesão e a viscosidade); o MPM fica com o contato da
      grade
- [x] T062 [US5] O amortecimento aplicado uma vez, por segundo, em cada subpasso (`rb_predict.wgsl`); o do material
      entra no corpo rígido
- [x] T063 [US5] Smoke novo `src/__smokes__/stacking.ts`: a torre de 20, duas pilhas encostadas, a rampa (25°, 32°, o
      atrito estático a 30°), o corpo dormindo atingido, o cubo elástico na rampa; a energia da torre
- [x] T064 [GPU] [US5] Rodados `stacking`, `joints`, `energy`, `rigidContacts`, `coupling` e o resto da física;
      referências regravadas com a diferença explicada (no ponto de controle)
- [x] T065 Ponto de controle da fase E; registro e envio

---

## Phase 7: Fase F — contato contínuo (US3, Priority: P2)

**Goal**: nada atravessa por ser rápido ou fino.

**Independent Test**: smoke `fastBodies`.

- [x] T066 [US3] O corpo rápido (anda mais que a sua menor medida no passo): avanço conservador pela distância do GJK
      até o tempo de impacto, com orçamento; o passo do corpo cortado ali — `rb_toi.wgsl` (pares das listas da fase
      estreita, planos) e `rb_toi_surface.wgsl` (superfícies, pelos pontos de amostra, agora em
      `collision_samples.wgsl`), o corte em `rb_lcp_commit`. Junto, o contato preditivo com teto na menor medida do
      par (`collision_pair_reach`: o contato fantasma), a massa efetiva do contato calculada no solve com os braços do
      momento (a divergência a NaN do corpo que gira muito no passo) e o termo giroscópico implícito (adendo R9)
- [x] T067 [US3] `collision_sweep` no módulo comum (`collider_set.wgsl`), sobre as formas da consulta com a caixa do
      movimento, por avanço conservador; substitui `collider_set_sweep`
- [x] T068 [US3] SPH, MPM, FEM, XPBD, emissor e secundárias adotam `collision_sweep` (o PBF também)
- [x] T069 [US3] Smoke novo `src/__smokes__/fastBodies.ts`: projétil contra parede fina (até 400 m/s), o que passa
      raspando, prancha girando rápido (80 e 600 rad/s), jatos de PBF, SPH e MPM contra placa e corpos moles caindo a
      55 m/s
- [x] T070 [GPU] [US3] Rodar `fastBodies` e os smokes de fluido — passam; `trajectories` (cenas rígida e PBF),
      `contactSet` e `particles` (a imagem do PBF) regravados; critério do `coupling` soft-float trocado (ver o ponto de
      controle)
- [x] T071 Ponto de controle da fase F; registro e envio

---

## Phase 8: Fase G — malhas, corpo mole e tecido (US2, Priority: P1)

**Goal**: malha por triângulos sem tranco nas arestas internas; corpo mole e tecido que não se atravessam.

**Independent Test**: caso `deslizar` do `meshCollider`; caso de tecido dobrado sobre si.

- [x] T072 [US2] `MeshCollider.ts`: a opção de teste por triângulos (parado) com árvore própria montada na GPU na
      criação, pelo construtor de T029 — `contact: 'triangles'`; a faixa dos triângulos fica no fim do campo do colisor
      (o pool `field`, que a colisão já lê: nenhuma ligação nova): os vértices, os nós da árvore (a peça `PairTree`, no
      `SurfaceColliderFlow`, uma malha por vez) e a normal vizinha de cada aresta (achada pela árvore); o cabeçalho
      (palavras 62 e 63) marca a faixa pronta
- [x] T073 [US2] `collision_narrow_mesh.wgsl`: árvore → triângulos na caixa do convexo (com orçamento) → convexo
      contra triângulo; a normal dos vizinhos nas arestas internas — no ramo da malha da fase estreita contra a
      superfície (`collision_narrow_sdf.wgsl`, sem programa novo): os pontos da forma contra a distância exata da malha
      e, do outro lado, os vértices e o ponto de cada aresta dos triângulos na caixa da forma (até 16, pela árvore)
      contra a distância da forma — só as quinas (arestas convexas e bordas; a plana e a côncava ficam com a face), com
      a normal no cone das normais da feição
- [x] T074 [US2] Partícula contra malha: o triângulo mais próximo pela árvore em `collision_contact_at` — na consulta
      da superfície (`collider_hit_surface`), que partículas, a fase estreita e o tempo de impacto já usam: perto da
      malha, a distância exata ao triângulo mais próximo (na face, a do plano; o sinal pela pseudonormal da aresta);
      longe, o campo
- [x] T075 [US2] Vértice contra triângulo e aresta contra aresta para corpo mole e tecido, pela grade de pontos
      (`XPBDFlow.ts`, `FEMFlow.ts`); o autocontato — os triângulos da superfície (os da `surface` dada ou a casca dos
      tetraedros) viram um pool por solver (`XPBDFace`/`FEMFace`, resolvido pela C2 como as arestas); a cada iteração,
      depois das restrições, a peça `SoftSelfContact` põe os centros deles na grade de pontos do motor e resolve vértice
      contra triângulo (só no interior dele, com o lado claro no começo do subpasso) e aresta contra aresta, com atrito,
      somando por átomos em ponto fixo e aplicando a média (Jacobi); a espessura é um quarto da menor aresta de repouso.
      Vale também entre corpos do mesmo solver (o contato entre partículas era só entre solvers diferentes)
- [x] T076 [US2] Corpo côncavo em movimento: o campo assado e os pontos de superfície do corpo; ou a composição
      declarada — a composição já colidia em movimento (`shapePairs`); a forma `mesh` do corpo rígido (massa pelo volume
      fechado, a soma dos tetraedros — a conta do casco, agora comum) leva o colisor de malha com o contato pelos
      triângulos, e a superfície ganha dono na tabela. A fase estreita contra a superfície aceita a que se move (a pose
      do corpo no passo; com a forma parada, o corpo de malha vira o lado A do contato); dois programas novos: o corpo
      de malha contra os planos (os vértices abaixo do plano, pela árvore) e contra as outras superfícies e corpos de
      malha (as feições de um contra a distância do outro, nos dois sentidos). As partículas consultam o corpo de malha
      pela pose dele, com a reação nele. O tempo de impacto não vale contra a superfície que se move (fica o contato
      preditivo)
- [x] T077 [GPU] [US2] `meshCollider` com os casos novos (`deslizar`, `triangulos`, `quina`, `corpo`); `softSurface`
      com o autocontato (`dobra`, `pilha`, `cubos`)
- [x] T078 Ponto de controle da fase G; registro e envio

---

## Phase 9: Fase H — consultas, filtros e orçamentos (US6, Priority: P3)

**Goal**: as consultas pelos mesmos colisores e pela mesma estrutura; nenhum laço sem teto.

**Independent Test**: `spatialQueries` com as formas novas; a busca dos laços de `baseline.md` não acha nenhum sem
teto.

- [x] T079 [US6] `SpatialQueryFlow.ts`, `RayQuery.ts` e `queries/shaders.ts`: o raio e a forma varrida atravessam a
      árvore das formas com teste exato por forma; saem os passos de distância por todos os colisores — o raio é
      percorrido em trechos, e as formas de cada trecho vêm da grade das formas (a estrutura comum: a árvore é a opção
      privada do solver rígido); de cada forma, o primeiro toque pela distância exata dela (o plano pela conta direta),
      cortado pela caixa da forma, e a normal da própria forma. A consulta ganhou a máscara das camadas
- [x] T080 [US6] `CharacterController.ts`: a consulta "formas perto do ponto" — `query_near`: a forma mais perto
      entre as que chegam ao raio da cápsula, com a normal dela (saíram as diferenças centrais por todos os colisores)
- [x] T081 [US6] `layer` e `mask` em todos os colisores (`Collider.ts`) e na tabela de formas; o teste na fase larga;
      a exceção por par das juntas — **feito na fase D**: a exceção por par das juntas (`collision_pair_exempt`,
      `rb_joint_pairs.wgsl`). **Feito na fase H**: `layer` e `mask` em todo colisor (`Collider.filter`) e nas opções do
      corpo rígido, no mapa por forma (quatro palavras) e nas formas sem pool; o mesmo teste (`collision_pair_admits`)
      na fase larga e nas estreitas que não passam por ela (o plano, a superfície, a malha, o tempo de impacto)
- [x] T082 [US6] Teto e contador de estouro nos laços que restarem da lista de `baseline.md`; o aviso lido como os
      outros contadores. Inclui o contador de estouro dos dois tetos postos na fase B (a ordenação por célula,
      `GRID_SORT_MAX`; os candidatos da busca de vizinhos, `GRID_NEIGHBOR_CANDIDATES`), que hoje cortam sem avisar —
      a grade ordenada tem o contador (`GridOverflow`: a maior célula acima do teto da ordenação; o corte da busca), lido
      pela espera e pela leitura de volta da tabela de transições de cada estágio dono (PBF, SPH, partículas
      secundárias, contato de partículas, índice das formas, XPBD e FEM pelo autocontato), com o aviso uma vez. A
      repetição da troca atômica da partida a quente ganhou teto (`RB_WARM_RETRIES`). Dos outros da lista: a fase larga
      própria e os laços por todos os colisores saíram nas fases B e C; o raio, no T079
- [x] T083 [US6] `SpatialQueries.test.ts` com as formas novas e os filtros (a máscara da consulta; a camada e a
      máscara do colisor e do corpo em `CollisionScene.test.ts`; o contador da grade em `SpatialHashGrid.test.ts`)
- [x] T084 [GPU] [US6] `spatialQueries` (casos `shapes` e `filters`)
- [x] T085 Ponto de controle da fase H; registro e envio

---

## Phase 10: Fase I — fechamento

- [x] T086 [P] Reescrever `clay-engine-doc/docs/guides/colisoes.md` para o que existe; a fase de contato em
      `physics_flows.md`
- [x] T087 O inventário de fechamento em `baseline.md` (SC-001): uma cópia dos derivados, uma grade, nenhum caminho
      próprio de colisores, nenhum laço sem teto
- [x] T088 [GPU] A medida de fechamento: o custo da colisão nas cenas existentes contra a partida; 10 mil corpos
      rígidos dentro do quadro de 60 Hz
- [x] T089 Atualizar `specs/PENDENCIAS.md` e `specs/ROADMAP.md`
- [x] T090 Os portões: `npm run lint`, `npm run format:check`, `npm run check:circular`, `npm run check:dead`,
      `npx tsc --noEmit`, `npm run test:coverage`, `npm run doc:coverage`, `npm run build:lib`
- [x] T091 [GPU] A bateria dos smokes de física, um por vez
- [x] T092 Ponto de controle final; confirmar com o usuário antes do pedido de integração — confirmado
      ("Abrir agora", 2026-12-13); pedido #66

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
