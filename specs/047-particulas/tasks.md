# Tasks: As partículas num molde só

**Input**: Design documents from `/specs/047-particulas/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/particulas.md, quickstart.md

**Tests**: pedidos pela spec (SC-001 a SC-009): testes de unidade do anel, das formas de emissão, das forças entre
pares e das funções do hidrogênio contra a referência em 64 bits na mesma representação, e da composição dos pontos de
extensão novos; smokes novos `particleEffects`, `particleVolume`, `smoke`, `embers`, `molecules` e `orbitals`; os
smokes existentes (`particles`, `fluidBehavior`, `coupling`, `energy`) com as mesmas referências, ou regravadas com a
diferença explicada.

**Organização**: nas 10 fases do plano (A a J), na ordem do plano. Cada fase fecha com os testes de unidade do que
mudou, o smoke do caso que mudou e um ponto de controle: registro no ramo, entrada datada em `checkpoints.md`, envio do
ramo.

**Regras que valem em toda tarefa**: nada calculado na CPU por quadro; sem helpers; sem `core.create` em Flow; estado
entre quadros só pelo canal temporal (`src/scene/systems/TemporalChannel.ts`); todo laço na GPU com orçamento total;
cada solver no seu Flow; reusar pools, slots, recursos de trabalho, `RadixSort`, `Compaction`, `PrefixSum` e
`GraphColorer` (`src/elements/gpu/compute/`), nunca estrutura paralela. As nuvens ficam no módulo volumétrico (spec
041), fora desta spec. As medidas são pelo tempo por estágio nos smokes; nenhuma tarefa pede bench.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: pode rodar em paralelo (arquivos diferentes, sem dependência de tarefa aberta)
- **[Story]**: a história da spec (US1…US7)
- **[GPU]**: precisa de smoke de navegador; um por vez, sem cabeça, avisando antes

## Phase 1: Fase A — o molde (US1, P1)

**Goal**: todo sistema de partículas é um corpo de partículas em pool com vida na GPU e anel com política declarada; o
emissor e as secundárias do fluido passam para o molde com o mesmo resultado.

**Independent Test**: os smokes `particles` e `fluidBehavior` com as mesmas referências.

**Depende de**: fase A da 045 (registro por corpo, índice do corpo na partícula) e fase B da 046 (a grade única de
pontos) integradas no `develop`.

- [x] T001 Criar o ramo `feature/047-particulas` a partir do `develop`; conferir que a fase A da 045 e a fase B da 046
      estão lá; criar `specs/047-particulas/checkpoints.md` e `specs/047-particulas/baseline.md` (o método das medidas:
      tempo por estágio nos smokes, como fração do quadro de 60 Hz)
      Feito: o ramo (sobre o `develop` com a 045 e a 046 integradas), `checkpoints.md` e `baseline.md` (o método, com o cuidado da C31)
- [x] T002 [GPU] Rodar `particles`, `fluidBehavior`, `coupling` e `energy` na partida, um por vez; registrar em
      `baseline.md` o resultado e o tempo dos estágios `EmitterFlow`, `DiffuseFlow`, `SPHFlow` e `PBFFlow`
      Feito: os quatro smokes passam; o tempo dos estágios pelo smoke novo `particleCost` em `baseline.md`
- [x] T003 [US1] O esquema `ParticleLife` (idade, duração, semente, marcas viva e retirada) em
      `src/elements/particles/ParticleLife.ts`, como pool paralelo no slot da partícula, no molde de
      `src/elements/physics/bodies/schemas/fluidWork.ts`
      Feito: `ParticleLife.ts` (o esquema por pool, as marcas viva e retirada, o dado da criação, o descritor); o `FluidBody` declara a vida no slot das partículas
- [x] T004 [US1] O teste de vida compõe a marca da faixa (CPU) com a marca da GPU em
      `src/elements/gpu/compute/wgsl/pool_live.wgsl` (registro em `src/elements/gpu/compute/shaders.ts`); os programas
      que já chamam `pool_live` em `src/elements/gpu/wgsl/kernels/` recebem o pool de vida pelo slot
      Feito: o teste de vida comum (`particle_life.wgsl`, instanciado por pool em `particles/shaders.ts`; as marcas como constantes comuns) na colisão do SPH e do PBF (onde a retirada acontece; nos outros programas, com uma função de campo do autor, `sph_forces` e `pbf_predict` passavam de 10 buffers ligados, e a retirada segue estacionada) e nos programas do MPM (fluido e sólido: o mesmo programa; o `SoftBody` do MPM declara a vida), pelo slot `life`; a colisão retira pela marca e devolve à vida a gota que a película traz de volta. `fluidBehavior`, `particles`, `wetting` e `mechanics` (areia, neve) idênticos ou passando. Fora: a consulta espacial (raios e personagens), a marca do sono (todos os corpos; a retirada está parada) e os corpos do XPBD, do FEM e rígidos (não são sistemas de partículas). O contato entre partículas e o campo dos fluidos leem a retirada pela posição estacionada: passam à marca na T011
- [x] T005 [US1] `ParticleSystem` em `src/elements/particles/ParticleSystem.ts`: um Resource que declara capacidade,
      política do anel (`whenFull: 'oldest' | 'wait'`), colisão e desenho, e reserva a faixa como
      `src/elements/physics/bodies/ParticleBody.ts` faz. O estado do anel (cabeça, emitidas, não nascidas) fica no
      registro do corpo — **depende do registro por corpo da 045 (fase A)**
      Feito: `ParticleSystem.ts` — um corpo de partículas em pool (`EffectParticle`), com a vida no pool paralelo e o anel (`ParticleRing`: faixa, capacidade, política, cabeça, emitidas, substituídas, não nascidas, colisão) no registro do sistema, apontado por `block.w`; desenhado pelo `ParticleFlow` como os fluidos. O anel ficou num registro próprio do sistema, não no `BodyRecord` (que todo corpo usa): o mesmo papel, sem crescer o registro de todos
- [x] T006 [US1] `ParticleSource` em `src/elements/particles/ParticleSource.ts` (alvo, taxa, forma, vida, função
      `emit`); `src/elements/particles/ParticleEmitter.ts` e `ComputeParticleEmitter.ts` ficam como nomes aceitos de
      `ParticleSource` com sistema implícito; `src/elements/particles/index.ts` e
      `src/elements/extension/EmitFunction.ts` ajustados
      Feito: `ParticleSource.ts` (alvo, taxa, forma, vida, semente; o registro dela aponta o anel do alvo pela C2, como o material de um corpo); `ParticleEmitter` e `ComputeParticleEmitter` são fontes com o sistema implícito (`emissor.system`, na mesma entidade); `index.ts` e `EmitFunction.ts` ajustados
- [x] T007 [US1] O anel com política declarada em `src/elements/gpu/wgsl/kernels/emit_clock.wgsl` e `emit_spawn.wgsl`:
      `'oldest'` substitui a mais velha e conta; `'wait'` não nasce e conta o que não nasceu; nada é sobrescrito em
      silêncio. A conta do anel em ponto fixo tem referência em `src/elements/particles/reference/ring.ts`
      Feito: o anel na GPU (`emit_spawn.wgsl`: substitui e conta, ou não nasce e conta; `emit_advance_main` avança a cabeça depois de cada fonte); `reference/ring.ts` com teste; o caso `ring` do smoke novo `particleEffects` bate exatamente com a referência nas duas políticas e com duas fontes no mesmo sistema
- [x] T008 [US1] `ComputeParticle` passa a esquema de corpo de partículas em pool (`src/elements/particles/EmitterSchemas.ts`);
      `src/elements/particles/EmitterFlow.ts` deixa o buffer da entidade e lê os pools por slot (partículas, vida,
      registro do corpo); `emit_frame.wgsl`, `emit_update.wgsl`, `emit_collide.wgsl` e `emit_fn_ready.wgsl` ajustados;
      registro em `src/elements/particles/shaders.ts`
      Feito: o `EmitterFlow` lê os pools por slot (partículas, vida, anéis, registros das fontes); um despacho do passo e um da colisão sobre o pool inteiro; por fonte, o nascer e o avanço do anel; os parâmetros por passo de todas as fontes num buffer só. O desenho deixou a nuvem de pontos (`PointCloudGeometry`) e passou ao do sistema
- [x] T009 [US1] `DiffuseParticle` passa a esquema em pool (`src/elements/particles/DiffuseSchemas.ts`,
      `DiffuseParticles.ts`); `src/elements/particles/DiffuseFlow.ts` vira uma fonte ("nasce do fluido pelos
      potenciais") sobre o molde, lê só o corpo de origem (não o pool inteiro) e aplica os campos de força
      (`field_accel_ready.wgsl`); programas em `src/elements/gpu/wgsl/diffuse/` (`diffuse_spawn`, `diffuse_update`,
      `diffuse_collide`, `diffuse_common`) e registro em `src/elements/physics/shaders/diffuse.ts`
      Feito: o sistema das secundárias é um `ParticleSystem` com o esquema delas (`DiffuseParticle`: a vida saiu de `vel.w` para o pool paralelo, a cabeça do anel saiu do buffer de estado próprio para o `ParticleRing`, e a viva substituída é contada); `DiffuseParticles.system`; só o corpo de origem gera (o registro dele em `block.w`, pelos parâmetros; a vizinhança é a de todo o fluido do pool); o spray e as bolhas sentem os campos de força (`field_accel`). O desenho segue pela nuvem de pontos e pelo `DiffuseMaterial` até a fase C (cor e tamanho por partícula)
- [x] T010 [US1] As secundárias leem a grade de vizinhos do solver do fluido em vez de montar a delas
      (`src/elements/gpu/NeighborSearchGrid.ts` sai do `DiffuseFlow`) — **depende da grade única de pontos da 046
      (fase B)**
      Fechada pela 046 (R5, T019/T020): a grade do solver é a de uma iteração antes do fim do quadro, e as secundárias leem as posições do fim; ficam com instância própria da mesma implementação (`SpatialHashGrid`). O `NeighborSearchGrid` já não é usado pelo `DiffuseFlow`
- [x] T011 [US1] A convenção de retirada dos fluidos (`FLUID_RETIRED_Y`) vira a marca de `ParticleLife`:
      `src/elements/gpu/wgsl/fields/field_revive.wgsl`, `field_drops.wgsl`, `field_film_absorb.wgsl` e os demais
      leitores achados por busca de `FLUID_RETIRED_Y` nos programas do SPH, do PBF e do MPM
      Feito: a retirada é a marca da vida — a colisão do SPH, do PBF e do MPM marca e desmarca; o campo dos fluidos lista as retiradas pela marca (`field_gather`) e a escreve na devolução (`field_revive`: a gota passada à película fica retirada, o pingo volta à vida); as secundárias geram só da partícula viva pela marca. A posição estacionada (`FLUID_RETIRED_Y`) fica como lugar da retirada: os programas do solver não ligam a vida (o limite de buffers, T004) e a retirada parada longe não entra na vizinhança. O contato entre partículas segue pela altura: ele percorre também os pools do XPBD e do FEM, que não têm vida. `wetting`, `particles`, `readiness` e o lago do `parametricSurfaces` passam (o lago com o mesmo estado; os pingos do `drip` mudam de 61 para 72 com o volume fechando)
- [x] T012 [US1] A partícula morta não é desenhada: `src/elements/gpu/wgsl/point_sprite.wgsl`, `particle_sprite.wgsl`,
      `src/elements/gpu/wgsl/diffuse/diffuse_sprite.wgsl` e `src/presentation/flows/particle_cull.wgsl` leem a marca
      Feito: o descarte do desenho das partículas (`particle_cull.wgsl`) lê a vida de qualquer corpo que a tem (sistemas e fluidos) e não desenha a morta, nem com o descarte desligado. O sprite dos sistemas é o do `ParticleFlow`; o `point_sprite.wgsl` da nuvem de pontos deixou de desenhar partículas; o `diffuse_sprite.wgsl` passa à vida com a T009
- [x] T013 [GPU] Medida (R2): o custo da marca a mais no teste de vida, pelo tempo dos estágios `SPHFlow` e `PBFFlow`
      no `fluidBehavior` contra a `baseline.md`. Critério: até 2% do tempo do estágio, fica o pool paralelo; acima, a
      marca vai para a palavra que o teste já lê. Registrar em `baseline.md`
      Feito: o tempo do `SPHFlow` e do `PBFFlow` não sobe (dentro do ruído, `baseline.md`); fica o pool paralelo
- [x] T014 [GPU] Medida (R2): o disparo sobre a faixa inteira contra o disparo sobre a lista compactada de vivos
      (`src/elements/gpu/compute/Compaction.ts`), com ocupação de 10%, 50% e 100%, num caso do `particles`. Critério:
      a compactação entra se o tempo do estágio mais o da compactação for menor que o do disparo inteiro com 50% de
      ocupação; senão o disparo fica sobre a faixa. Registrar em `baseline.md`
      Feito: o caso `ocupacao` do `particleCost` (2²⁰ slots, 0 a 100 %); a compactação não atende o critério (ela lê a marca de cada slot, quase todo o custo do sistema vazio); o disparo fica sobre a faixa (`baseline.md`)
- [x] T015 [P] [US1] Testes de unidade: `src/elements/particles/__tests__/ParticleSystem.test.ts`,
      `ParticleSource.test.ts` (inclui os nomes aceitos), `ParticleLife.test.ts`, `ring.test.ts` (as duas políticas e
      os contadores contra a referência); `DiffuseParticles.test.ts`,
      `src/elements/physics/__tests__/defaultFlows.test.ts` e `src/presentation/flows/__tests__/cpuPerFrame.test.ts`
      ajustados
      Feito: `ParticleSystem.test.ts`, `ParticleSource.test.ts` (com os nomes aceitos), `ParticleLife.test.ts`, `reference/__tests__/ring.test.ts`; `DiffuseParticles.test.ts` ajustado; a tabela da dívida da CPU por quadro acompanhou o `EmitterFlow` (7 → 6); o `defaultFlows.test.ts` passa sem mudança (o registro dos estágios não mudou)
- [x] T016 [GPU] [US1] Smokes `particles` e `fluidBehavior` com as mesmas referências; `fluidField` pelo caso da
      retirada (T011); regravar só com a diferença explicada e relatada
      Feito: `particles` e `fluidBehavior` com as mesmas referências; a retirada pelo `wetting` (a película recebe e devolve a gota) e pelo lago do `parametricSurfaces`; os casos de comportamento do `fluidField` passam menos o `close` (0,0081 p contra 0,008), que dá o mesmo na árvore de antes da 047 — pendência C32; o tempo do `fluidField` é a C25. Regravadas com a diferença explicada: `extensionPoints` (spiral, emit) e o lago do `parametricSurfaces`
- [x] T017 Ponto de controle da fase A em `specs/047-particulas/checkpoints.md`; registro e envio
      Feito: a entrada da fase A em `checkpoints.md`

---

## Phase 2: Fase B — atributos, evolução, fontes novas e colisão com efeito (US1, US2, P1)

**Goal**: atributos do autor por partícula; o ponto de extensão `particle_update`; fontes de caixa, malha, partícula,
evento de colisão e rajada; a fonte que emite num fluido; colisão com quique, grude, morte e evento.

**Independent Test**: o smoke `particleEffects` (parte 1) e o caso da torneira.

**Depende de**: fase C da 046 (partículas sem percorrer todos os colisores) para o caso de 1 milhão; fase C da 045
(restituição e atrito do material valendo em todo solver); fase E da 046 (contato persistente de partículas) para o
grude.

- [x] T018 [US1] Atributos do autor: o esquema declarado em `ParticleSystem` vira um pool paralelo no slot da partícula
      (`src/elements/particles/ParticleAttributes.ts`), com o leitor `ParticleView` gerado como os registros de
      parâmetros dos pontos de extensão; prontos: cor, tamanho, rotação, temperatura, carga, espécie
      Feito: `ParticleAttributes.ts` — nomes prontos ou nome → tipo; um struct `ParticleAttributes` e um pool por layout na arena da GPU (sem ligação própria), no slot da partícula; o módulo `io` gerado (a vista, a mudança, os acessores); `ParticleSystem({ attributes })`
- [x] T019 [US1] O ponto de extensão `particle_update` (`fn particle_update_fn(p: ParticleView, data: $P) ->
ParticleChange`): `src/elements/particles/UpdateFunction.ts` no molde de `src/elements/extension/EmitFunction.ts`;
      `src/elements/gpu/wgsl/kernels/particle_update_point_types.wgsl` e `particle_update_fn_ready.wgsl`; chamado em
      `emit_update.wgsl`
      Feito: `UpdateFunction.ts`, `particle_update_fn_ready.wgsl`; o passo é por sistema (a faixa dele, o programa do layout e da função dele), com a lista de passes montada por evento; a `ParticleView` traz o slot, a posição local ao bloco, o bloco, a velocidade, a idade, a duração e os atributos
- [x] T020 [US1] A função `emit` e os campos de força leem e escrevem os atributos do autor
      (`emit_point_types.wgsl`, `emit_spawn.wgsl`, `field_point_types.wgsl`); a cor devolvida pelo `emit` passa a ser
      gravada no atributo de cor
      Feito: a função `emit` escreve os atributos em `emitted_attributes` (zerados antes de cada partícula; o `EmittedParticle` ficou como era, para não quebrar as funções existentes) e a cor dela vai ao atributo `color`; os campos de força recebem a carga (`FieldBody.charge`, que era um campo vago). O caso `atributos` do `particleEffects` confere os três
- [x] T021 [US2] A morte por idade, por sair de uma região e por condição do autor, pelas marcas de `ParticleLife` e
      pelo `ParticleChange` (`emit_update.wgsl`); a partícula que sai do domínio de um fluido é retirada ou passa a
      outro sistema, declarado em `ParticleSystem`
      Feito: a morte por idade (a duração), por condição do autor (`ParticleChange.kill`) e por sair da região do sistema (`ParticleSystem({ region })`, nos parâmetros do passo, em duas partes); quem sai passa ao sistema `onExit` (o mesmo layout de atributos) com a vida que restava, pelo anel e pela política dele (`handoff` atômico, somado à cabeça por `emit_handoff_main`; `received` conta). O caso `regiao` do `particleEffects` confere. A gota do fluido que sai do domínio segue retirada (a película a devolve), e uma fonte de saída (`FluidExitEmitterShape`) faz nascer partículas de efeito onde ela saiu (a C33)
- [x] T022 [P] [US2] `BoxEmitterShape` em `src/elements/particles/shapes/BoxEmitterShape.ts`, no molde de
      `EmitterShape.ts`
      Feito: `BoxEmitterShape` (centro, meia-extensão, velocidade; o terceiro vetor das formas, `c`/`shape_c`); o caso `formas` do `particleEffects` confere o ponto, a esfera, o cone e a caixa
- [x] T023 [P] [US2] `MeshEmitterShape` em `src/elements/particles/shapes/MeshEmitterShape.ts`: triângulo sorteado por
      área; a tabela acumulada é calculada na GPU com `src/elements/gpu/compute/PrefixSum.ts` na criação e quando a
      malha muda, nunca por quadro
      Feito: `MeshEmitterShape(malha, velocidade)` — a tabela acumulada calculada na GPU quando a fonte entra e quando a malha muda (as áreas, a maior por máximo atômico, os pesos em ponto fixo relativos a ela, `PrefixSum`, o total; nunca por quadro); o nascer pela malha é uma entrada própria (`emit_mesh.wgsl`: busca binária na tabela, ponto baricêntrico uniforme, a velocidade pela normal; índices de 16 ou 32 bits), com o miolo comum do nascer num módulo (`emit_store.wgsl`). O estágio das partículas de efeito passou a vir depois das secundárias (ele lê as geometrias, e elas escrevem a nuvem de pontos delas). O caso `malha` do `particleEffects` confere (19,3 % no triângulo de 20 %)
- [x] T024 [P] [US2] `ParticleEmitterShape` (subemissor) em `src/elements/particles/shapes/ParticleEmitterShape.ts`: a
      fonte lê o pool de origem pelo slot
      Feito para a origem num sistema de partículas: `ParticleEmitterShape(origem, { rate, inherit, spread })` — cada viva da origem faz nascer pela contagem do relógio dela (a fase pela semente) no anel do alvo, pela passagem (`handoff`); o caso `subemissor` do `particleEffects` confere. A origem num fluido também (C33, feita): o subemissor sobre as vivas de um fluido e a fonte de saída (`FluidExitEmitterShape`), sobre o registro que o passe de retirada de cada solver grava (`FluidExit`); casos `saida` e `subfluido`
- [x] T025 [US2] Os pedidos de nascimento por evento de colisão: um recurso de trabalho do estágio (posição, velocidade,
      origem) com alocação por `src/elements/gpu/compute/wgsl/atomic_alloc.wgsl`, tamanho fixo e contador dos pedidos
      perdidos; `EventEmitterShape` em `src/elements/particles/shapes/EventEmitterShape.ts` os consome no passo
      seguinte
      Feito: `ParticleSystem({ events: { capacity } })` — cada contato vira um pedido (onde tocou, a velocidade depois, o bloco) no pool `ParticleEvent` do sistema, em duas metades (a do passo par e a do ímpar), alocado por contador atômico no anel, com os perdidos contados (`event_lost`); um passe zera no começo do passo a metade que vai ser escrita. `EventEmitterShape(origem, { perEvent, inherit, spread })` consome no passo seguinte os da outra metade. O pool dos eventos é garantido vazio sem sistema que os tenha (ligação privada do estágio). O caso `evento` do `particleEffects` confere (60 faíscas; com espaço para 5, 15 nascidas e 15 perdidos). O contador é o do anel, no molde do `atomic_alloc.wgsl` (o struct dele é outro)
- [x] T026 [US2] A rajada (uma quantidade num instante) pelo mesmo relógio do anel (`emit_clock.wgsl`,
      `ParticleSource.ts`)
      Feito: `ParticleSource({ burst: { count, at } })` — as partículas nascem juntas no passo da física em que o tempo simulado chega a `at`, pelo relógio do anel (`emit_clock.wgsl`: `burst_count` e `burst_step` nos parâmetros; o índice global das seguintes continua depois dela, e a base que a passa a conta). O caso `rajada` do `particleEffects` confere
- [x] T027 [US1] A fonte que emite em qualquer corpo de partículas (a torneira): `emit_spawn.wgsl` grava os atributos
      do solver do pool do alvo (SPH, PBF, MPM; `src/elements/physics/bodies/schemas/`), e a partícula nascida entra
      na vizinhança do fluido no mesmo passo — **depende do índice do corpo na partícula e do material por corpo da
      045 (fase A)**
      Feito: `FluidBody({ capacity })` — a reserva começa retirada (estacionada, fora do solver e do desenho; a película pode usá-la nos pingos) e tem um anel (`ParticleRing` com `offset`: o anel cobre só a reserva) na política `'wait'` (nunca sobrescreve água viva); `ParticleSource({ target: fluido })` grava a partícula pelo layout do pool do solver (`emit_fluid.wgsl`: um programa para SPH, PBF e MPM, em `vec4f`, com o bloco que guarda o registro do corpo). O avanço do anel passou a módulo próprio (`emit_advance.wgsl`), sem o pool das partículas de efeito. As fontes com alvo fluido são do estágio `FluidSourceFlow`, um acoplador do grupo de subpassos das partículas (junto dos solvers na ordem do quadro): em cada rodada, antes dos solvers, ele faz nascer as partículas do passo que a rodada começa — a nascida entra na vizinhança e é simulada no passo em que nasce. O relógio das fontes (a base e a rajada) passou a um módulo comum (`sourceClock.ts`). O caso `torneira` do `particleEffects` confere; `fluidBehavior`, `particles`, `wetting`, `readiness`, `energy`, `coupling` e o lago passam com as mesmas referências
- [x] T028 [US2] A colisão com efeito em `emit_collide.wgsl`: a constante `EMIT_RESTITUTION` sai; a geometria vem do
      recurso único de colisão — **depende da 046 (fases A e C)**; a restituição e o atrito vêm do material do corpo
      — **depende da 045 (fases A e C)**; comportamento por sistema: quicar, morrer, gerar evento (T025)
      Feito: `EMIT_RESTITUTION` saiu; o material do sistema (`ParticleSystem({ material })`: a restituição, o atrito e as regras, no anel) combinado com o do corpo do sólido pela regra dos outros solvers (as contas do par passaram a `contact_material.wgsl`, comum à reação e à resposta sem massa `contact_response_material.wgsl`); a restituição acima do limiar de 0,5 m/s e o atrito de Coulomb pelo impulso normal; `onHit`: `'bounce'` ou `'die'` (o evento é a T025, o grude a T029). O contato é estar a menos do limiar em que a varredura contínua para a partícula — antes, ela parava na superfície sem refletir a velocidade. O caso `quique` do `particleEffects` confere; o resumo do emissor sobre o terreno do `parametricSurfaces` foi regravado por isso
- [x] T029 [US2] O grude: a partícula fica presa ao dono pelo contato persistente — **depende da persistência de
      contato para partículas da 046 (fase E)**
      Feito sem o contato persistente da 046 (ela não o fez para partículas: o atrito de posição desfaz o deslizamento a cada subpasso): `onHit: 'stick'` — no contato, a partícula grava no pool paralelo `ParticleStick` (arena da GPU) o corpo dono do sólido, a posição no referencial dele e a semente da vida (quem nasce depois no slot não herda); a presa vai a cada passo à pose do corpo, com a velocidade dele; no sólido sem corpo, fica onde tocou. A resposta ao contato devolve o corpo tocado (`ContactTouch`). O caso `grude` do `particleEffects` confere
- [x] T030 [US1] As secundárias do fluido com a evolução por tipo (espuma, borrifo, bolha) escrita como funções
      `particle_update` prontas (`src/elements/gpu/wgsl/diffuse/diffuse_update.wgsl`, `src/elements/particles/DiffuseParticles.ts`)
      Feito: a evolução de cada tipo é uma função no formato do `particle_update` (`diffuse_spray_update`, `diffuse_bubble_update`, `diffuse_foam_update`: a vista da partícula e a vizinhança do fluido — quantas e a velocidade média —, devolvendo a mudança); depois dela vale a `UpdateFunction` anexada às secundárias (o passo delas pela função, a nova ao compilar). As secundárias seguem no estágio delas (a classificação lê a grade do fluido, que o estágio das partículas de efeito não tem). O caso `secundarias` do `particleEffects` confere; o lago, o `readiness` e o `wetting` seguem iguais
- [x] T031 [P] Testes de unidade: `src/elements/particles/shapes/__tests__/shapes.test.ts` (cada forma contra a
      referência em 64 bits na mesma representação); `src/elements/particles/__tests__/UpdateFunction.test.ts` (a
      composição do ponto novo); `ParticleAttributes.test.ts` (o leitor gerado); `ParticleSource.test.ts` (rajada,
      alvo fluido)
      Feito: `shapes/__tests__/shapes.test.ts` (a caixa contra a conta em 64 bits e o que cada forma manda à GPU), `UpdateFunction.test.ts` (a função montada no passo do layout, a pronta, a assinatura errada), `ParticleAttributes.test.ts` (o layout, a memorização, o módulo gerado, as recusas), `ParticleSource.test.ts` (a rajada e a torneira, com a reserva do fluido)
- [x] T032 [US2] Criar o smoke `src/__smokes__/particleEffects.ts` e as cenas em
      `src/__smokes__/support/particleEffectScenes.ts`, pelo caminho de autoria. Casos da parte 1: atributos lidos por
      força, cada forma de emissão, rajada, subemissor, quique com a restituição do material, morte na colisão, evento
      que emite no impacto, grude, anel cheio nas duas políticas, sistema vazio e com uma partícula, longe da origem
      atravessando a fronteira de bloco, e `torneira` (a fonte que emite num `FluidBody`)
      Feito: o smoke `particleEffects` com 14 casos — `ring`, `atributos`, `regiao`, `formas`, `rajada`, `quique` (o quique com a restituição do material e a morte na colisão), `evento`, `subemissor`, `malha`, `grude`, `torneira`, `secundarias`, `limites` (o sistema vazio e o de uma partícula), `longe` (a 10⁷ m, atravessando a fronteira do bloco); as cenas ficaram no próprio smoke, uma função por caso (o `support/particleEffectScenes.ts` não foi preciso: nenhuma cena é usada por outro smoke)
- [x] T033 [GPU] [US2] Rodar `particleEffects` (parte 1) e `particles`; `fluidBehavior` só se o T027 mudar programa de
      solver
      Feito: `particleEffects` (14 casos), `particles`, `fluidBehavior` (o T027 não mudou programa de solver, rodado por garantia), `extensionPoints` e `particleCost` passam, com os custos da fase A
- [x] T034 Ponto de controle da fase B em `specs/047-particulas/checkpoints.md`; registro e envio
      Feito: a entrada da fase B em `checkpoints.md`

---

## Phase 3: Fase C — o desenho (US2, P1)

**Goal**: cor, tamanho e rotação por partícula; cartão; transparência ordenada; malha instanciada; rastro; tudo com a
luz e a sombra da cena.

**Independent Test**: o smoke `particleEffects` (parte 2); 1 milhão de partículas no orçamento do quadro (SC-003).

- [x] T035 [US2] Cor, tamanho e rotação por partícula lidos dos atributos em `src/presentation/flows/ParticleFlow.ts`,
      `src/elements/gpu/wgsl/particle_sprite.wgsl` e `src/presentation/flows/particle_cull.wgsl` (o raio do recorte
      pelo tamanho); `src/presentation/flows/ParticleCulling.ts` e `renderSchemas.ts` ajustados
      Feito: conferido na GPU em 2026-12-17 (`particleEffects` e `particles` passam); a rotação é lida pelo cartão
      (T037: o caso `cartao`, o cartão girado de 90°)
- [x] T036 [US2] As partículas do emissor passam a ser desenhadas pelo `ParticleFlow` (recorte por partícula, desenho
      indireto), não mais como nuvem de pontos inteira no `src/presentation/flows/ForwardFlow.ts`
      Feito: já valia desde a fase A (T006: o emissor cria o `ParticleSystem` dele na mesma entidade, e o sistema é um
      corpo de partículas do `ParticleFlow`); conferido no código (nenhum desenho do emissor no `ForwardFlow`) e
      travado por teste de unidade em `ParticleFlow.test.ts`
- [x] T037 [P] [US2] O material de cartão voltado à câmera, com textura ou grafo de material:
      `src/elements/material/ParticleBillboardMaterial.ts`, `ParticleBillboardMaterialSchema.ts`,
      `src/elements/gpu/wgsl/particle_billboard.wgsl`; registro em `src/elements/material/shaders.ts` e `index.ts`
      Feito: o material diz ao `ParticleFlow` como o corpo é desenhado (`Material.particleDraw`: o shader, o pool e o
      tamanho para o recorte), e o estágio deixou de conhecer o tipo do material; a `MaterialFunction` da entidade entra
      no cartão pelo adaptador do forward (a textura é o nó de imagem do grafo). Caso `cartao` do `particleEffects`:
      deitado 83 × 42 px, girado 42 × 84 px, xadrez do grafo 42 × 42 px com as casas recortadas
- [x] T038 [US2] A transparência: `src/elements/material/ParticleTransparentMaterial.ts`; mistura de trás para a frente
      com a lista já recortada ordenada por `src/elements/gpu/compute/RadixSort.ts`, com orçamento de partículas
      ordenadas por quadro; acima do orçamento, mistura ponderada independente de ordem
      Feito: o material transparente é o cartão misturado pela opacidade, depois dos opacos, sem profundidade nem
      movimento; as chaves pela distância e a ordenação da lista recortada num passe de compute só; o orçamento em
      `FrameTargets.particleSortBudget` (os corpos entram na ordem da cena enquanto cabem, pela capacidade); os que
      passam vão a dois alvos do trabalho do estágio (acúmulo e transmitância, com as amostras da cena) e à
      composição sobre a cor. Casos `transparencia` e `ponderada` do `particleEffects`
- [x] T039 [GPU] Medida (R7): a mistura ponderada contra a ordenada, na mesma cena e câmera do `particleEffects`.
      Critério: a ponderada só serve de caminho acima do orçamento se a diferença de imagem ficar dentro do limiar
      publicado no smoke; senão o orçamento da ordenação sobe até caber no quadro e o excesso é avisado. Registrar o
      tempo da ordenação por 100 mil e por 1 milhão de partículas
      Feito (`baseline.md`, T039): a diferença é 4,9 % (limiar 10 %): a ponderada fica como caminho acima do
      orçamento; a ordenação custa 0,96 ms com 100 mil e 2,22 ms com 1 milhão (13 % do quadro), e o orçamento padrão
      é 1 048 576
- [x] T040 [P] [US2] A malha instanciada: `src/elements/material/ParticleMeshMaterial.ts`; a lista recortada do
      `ParticleFlow` como lista de instâncias do desenho por lotes (`src/presentation/flows/DrawCulling.ts`,
      `src/elements/render/Renderer.ts`)
      Feito, com um desvio do texto: a lista recortada é a lista de instâncias de um desenho indexado indireto gravado
      pelo próprio `ParticleFlow` (os buffers de vértice e de índice da geometria do material, os índices dela por
      instância nos argumentos que a GPU monta), e não pelo `DrawCulling` — levantado no código: a lista de instâncias
      do desenho por lotes é de registros `Renderable` (uma entidade com geometria, material e transformação por
      instância) e a contagem dela nunca vem de fora; o `Renderer.ts` só guarda os perfis de qualidade. O mecanismo é
      o mesmo (desenho indireto sobre a lista montada na GPU), sem estrutura paralela. Caso `malhaInstanciada` do
      `particleEffects`: o cubo de frente com 37 px (esperado 36,1), o girado de 45° com 45 px (esperado 43,7), a
      face de frente para a luz mais clara. A ordem do quadro ganhou a dependência `SurfaceFlow → ParticleFlow` pelos
      índices das geometrias (a referência `frame-graph-diagnosis.json` regravada: só essa linha)
- [x] T041 [US2] O rastro: `src/elements/material/ParticleTrailMaterial.ts`; o histórico de posições por partícula no
      canal temporal (`src/scene/systems/TemporalChannel.ts`); a fita em `src/elements/gpu/wgsl/particle_trail.wgsl`,
      sem quebras na travessia de bloco e no nascimento
      Feito: o histórico é uma série de duas fatias no trabalho do `ParticleFlow` (`ParticleTrails`: por partícula o
      bloco, o relógio e os pontos), a fatia de cada quadro sai da anterior num kernel — um ponto novo a cada
      duração ÷ (pontos − 1) de tempo simulado, os pontos levados ao bloco novo na travessia, tudo na posição de agora
      no nascimento e quando a fatia anterior não vale; cada fatia tem o seu par de pipelines do desenho. Caso `rastro`
      do `particleEffects`, na origem e atravessando a fronteira de bloco a 10⁷ m, com a partícula que morre e
      renasce no mesmo slot: a cabeça a 1 px, a fita com 50 px (esperado 51,5), 10 px na cabeça e 2 na ponta
- [x] T042 [US2] Luz e sombra da cena nos quatro materiais novos: a presença nos mapas de sombra
      (`src/presentation/flows/ShadowFlow.ts`) e na estrutura de raios (`src/elements/raytrace/RaySceneFlow.ts`)
      Feito: os quatro são iluminados pelo ponto de cena `scene_lighting` nos shaders deles; nas páginas de sombra e
      na estrutura de raios cada partícula entra como uma esfera dada pelo material (`Material.particleOccluder`: o
      sprite, a esfera de mesma área do cartão, a que envolve a malha, a cabeça do rastro; o transparente fica fora,
      e ele e o rastro não projetam por padrão) — os dois estágios deixaram de conhecer o `PointSpriteMaterial` para
      os corpos. Limite registrado: a sombra é a da esfera, não a do recorte do cartão nem a da malha, e usa o raio
      do material (não o atributo `size` de cada partícula), como já era no sprite. Defeito antigo corrigido no
      caminho: a lista de pares (sprite, página) da sombra era dimensionada pela média por ponto, e dois sistemas de
      uma partícula grande cada deixavam o segundo sem sombra (piso de 4096 entradas). Conferido na GPU pelo caso
      `sombra` (sombras); nos raios, o caminho é o mesmo das esferas do sprite (o `rayScene` passa sem mudança) e não
      há caso novo de imagem
- [x] T043 [P] Testes de unidade: `src/presentation/flows/__tests__/ParticleFlow.test.ts` e `bindingCounts.test.ts`
      ajustados; os esquemas dos quatro materiais em `src/elements/material/__tests__/`
      Feito: seis casos novos no `ParticleFlow.test.ts` (cartão, transparente, ponderada, malha, rastro) e os
      materiais em `ParticleBillboardMaterial.test.ts` e `particleMaterials.test.ts`; o `bindingCounts.test.ts` passa
      sem ajuste (nenhum estágio padrão ganhou ligação)
- [x] T044 [US2] Os casos da parte 2 no `src/__smokes__/particleEffects.ts`: cor e tamanho pela idade, cartão,
      transparência vista de dois ângulos opostos, malha instanciada, rastro com a partícula em movimento, sombra das
      partículas no chão
      Feito: os casos `idade`, `cartao`, `transparencia`, `ponderada`, `malhaInstanciada`, `rastro` e `sombra`
- [x] T045 [GPU] [US2] Rodar `particleEffects` (parte 2) e `particles`
      Feito em 2026-12-18: `particleEffects` (22,8 s) e `particles` (6,3 s) passam; também `rayScene` e `pointCloud`
- [x] T046 [GPU] [US2] Medida (SC-003): o caso `milhao` do `particleEffects` — 1 milhão de partículas de efeito com
      colisão e desenho. Critério: a soma dos estágios dentro do quadro de 60 Hz na máquina de referência, cada
      estágio publicado como fração do quadro em `baseline.md` — **depende da fase C da 046**
      Feito (a 046 está integrada): o caso `milhao` ficou no `particleCost`, onde mora a medida de tempo por estágio —
      a soma é 7,31 ms (43,8 % do quadro): `ParticleFlow` 5,23 ms, `EmitterFlow` 1,40 ms (`baseline.md`, T046). A
      colisão medida é contra um plano
- [x] T047 Ponto de controle da fase C em `specs/047-particulas/checkpoints.md`; registro e envio

---

## Phase 4: Fase D — a ponte entre partículas e volumes (US7, P2)

**Goal**: partículas depositam densidade, temperatura e cor num `FogVolume`; o volume é lido como campo de força e como
fonte; a névoa ganha emissão por célula.

**Independent Test**: o smoke `particleVolume`: a massa do volume é a das partículas; a imagem sai pelo caminho da
névoa.

- [x] T048 [US7] A grade do `FogVolume` escrita na GPU, com temperatura e cor além da densidade:
      `src/elements/media/FogVolume.ts`, `src/elements/media/schemas.ts`, `src/elements/gpu/wgsl/media/media_volumes.wgsl`
      e `media_lookup.wgsl`
      Feito: a grade tem uma palavra por célula (a densidade) ou cinco (densidade, temperatura em kelvin, cor;
      `grid.full`, ou com `temperature`/`color` dadas), e pode nascer vazia para quem a escreve na GPU; a cor da célula
      tinge o albedo (na névoa e no espalhamento dos raios). O `media_lookup.wgsl` não mudou (ele lê os froxels já
      integrados)
- [x] T049 [US7] `ParticleDeposit` em `src/elements/particles/deposit/ParticleDeposit.ts` (de qual sistema, para qual
      volume, quais grandezas) e `ParticleDepositFlow` em `src/elements/particles/deposit/ParticleDepositFlow.ts`: soma
      atômica em ponto fixo (`src/elements/gpu/compute/wgsl/fixed_point.wgsl`), como
      `src/elements/gpu/wgsl/fields/field_density.wgsl` faz; programas em
      `src/elements/gpu/wgsl/media/particle_deposit.wgsl` e `particle_deposit_resolve.wgsl`; o estágio registrado em
      `src/elements/physics/flows/defaultFlows.ts`
      Feito: o estágio foi registrado em `src/presentation/flows/defaults.ts`, junto do das partículas de efeito (o
      `defaultFlows.ts` só tem os solvers por tipo de corpo). As somas usam o `fixed_point.wgsl` com 1/16384 de
      partícula por unidade e são zeradas pelo passe que as resolve; a massa da grade é a das partículas
- [x] T050 [P] [US7] O volume lido como campo de força: `src/elements/physics/forcefields/VolumeField.ts` no molde de
      `ForceField.ts`, com o caso em `src/elements/gpu/wgsl/kernels/field_builtin.wgsl`
      Feito, com um desvio do texto: o `VolumeField` é uma função do ponto `field` (o molde da `FieldFunction`), não um
      caso do `field_builtin.wgsl` — os campos prontos só leem o pool de registros, e um caso que lesse a grade poria
      uma ligação a mais em todos os solvers de toda cena; como função, os solvers só são recompostos na cena que tem
      o campo. A grade fica num pool próprio na arena da GPU (`VolumeFieldGrid`: densidade e temperatura por nó), que o
      `VolumeFieldFlow` copia da grade do volume no começo da física (a do quadro anterior: o ciclo partículas → volume
      → força não vira ciclo na ordem do quadro). A aceleração: contra o gradiente da densidade (`strength`) e para
      cima pela temperatura acima da ambiente (`lift`). Caso `campo` do `particleVolume`: (−1,000, 2,000, 0,000) m/s²,
      o previsto
- [x] T051 [P] [US7] O volume lido como fonte: `src/elements/particles/shapes/VolumeEmitterShape.ts` (nascimento
      proporcional à densidade da célula)
      Feito: a taxa da fonte é a de candidatas espalhadas por igual na caixa do volume; cada uma nasce com a
      probabilidade densidade ÷ a densidade cheia da forma (sem tabela acumulada: nada a refazer quando a grade muda a
      cada quadro). A grade lida é a do quadro anterior (o estágio das partículas vem antes do depósito que a
      reescreve; a ordem do quadro ganhou essa dependência). Limite: o anel do sistema conta as candidatas, não só as
      nascidas. Caso `fonte` do `particleVolume`: nenhuma nasce onde a grade está vazia; 33,7 % das candidatas
      (esperado 34,2 %); a região de densidade 0,5 com 0,53 das nascidas por volume da de densidade 1
- [x] T052 [US7] A emissão por célula na névoa (hoje é por volume): `src/elements/gpu/wgsl/media/media_froxel_inject.wgsl`,
      `medium_light.wgsl` e `src/elements/media/FroxelFlow.ts`
      Feito: a célula emite a radiância de corpo negro à temperatura dela (`math/blackbody.wgsl`) vezes a
      incandescência do volume (`FogVolume.incandescence`), somada à emissão do volume, na injeção dos froxels. O
      `medium_light.wgsl` e o `FroxelFlow.ts` não precisaram mudar (a luz das fontes e os despachos são os mesmos)
- [x] T053 [P] Testes de unidade: `src/elements/media/__tests__/FogVolume.test.ts` ampliado (grade com temperatura e
      cor); `src/elements/particles/deposit/__tests__/ParticleDeposit.test.ts` (a soma em ponto fixo contra a
      referência na mesma representação, `src/__smokes__/support/fixedPointReference.ts` como molde)
- [x] T054 [US7] Criar o smoke `src/__smokes__/particleVolume.ts`: depósito com as partículas paradas e em movimento a
      cada quadro; a massa do volume igual à das partículas dentro do limiar (SC-007); o volume iluminado e com sombra
      pelo caminho da névoa; o campo e a fonte lendo o volume
      Feito: os casos `massa` (0,000 % com as partículas paradas e andando; a grade da GPU contra a referência a
      4 × 10⁻⁵), `media`, `campo`, `fonte`, `imagem` (a nuvem pela névoa, o chão debaixo a 86 %) e `fogo`
- [x] T055 [GPU] [US7] Rodar `particleVolume` e `fog`; os casos de névoa do `clouds` (a imagem das nuvens não muda,
      SC-009)
      Feito em 2026-12-18, com o campo e a fonte: `particleVolume` (8 s), `fog` inteiro (122 s; a névoa a 1,02 ms,
      dentro do limite) e o `fog-in-front` do `clouds` (o único caso das nuvens com volume de névoa) passam; também
      `particleEffects` e `particles`. O `clouds` inteiro não foi rodado nesta fase
- [x] T056 Ponto de controle da fase D em `specs/047-particulas/checkpoints.md`; registro e envio

---

## Phase 5: Fase E — gás, fumaça e fogo (US3, P2)

**Goal**: um solver de gás em grade, no seu Flow, com empuxo por temperatura, vórtices e obstáculos; as partículas são
fontes e traçadores; a imagem é a grade no `FogVolume`.

**Independent Test**: o smoke `smoke`: coluna de fumaça contra um obstáculo, uma chama, densidade total conservada,
sombra.

- [x] T057 [US3] `GasVolume` em `src/elements/particles/gas/GasVolume.ts` (caixa, resolução, material) e os esquemas em
      `src/elements/particles/gas/schemas.ts`: velocidade, densidade, temperatura e pressão em tijolos esparsos, com as
      páginas do campo dos fluidos (`src/elements/fields/`, `src/elements/gpu/wgsl/pages/page_alloc.wgsl`), sem
      estrutura paralela
      Feito, pela saída B que o usuário escolheu (2026-12-18: "Gás B"): os módulos dos blocos do campo dos fluidos
      viraram comuns às grades esparsas — o formato, os endereços da tabela, a busca e a inserção com o alocador de
      páginas (`src/elements/gpu/wgsl/bricks/`, `src/elements/gpu/shaders/bricks.ts`), instanciados por dono com o
      `instantiateModule` (que ganhou as dependências próprias da instância). O campo dos fluidos usa a instância
      `_field` (os mesmos resultados: `fluidField` inteiro passa) e o gás, três vistas das fatias dele (`_gas`,
      `_gas_prev`, `_gas_live`). O `GasVolume` recebe um `FogVolume`: a caixa dele é a do gás e ele é o material (a
      imagem). A velocidade fica nas faces dos voxels (grade escalonada). A tabela e o estado são canais temporais de
      duas fatias que giram na gravação; a tabela é refeita a cada passo (os blocos com fumaça ou calor da fatia
      anterior e os 26 em volta), como a do campo dos fluidos
- [x] T058 [US3] `GasFlow` em `src/elements/particles/gas/GasFlow.ts`, no molde dos solvers, com os programas em
      `src/elements/gpu/wgsl/gas/`: `gas_advect.wgsl`, `gas_forces.wgsl` (empuxo pela temperatura e confinamento de
      vórtices), `gas_divergence.wgsl`, `gas_pressure.wgsl` (iterações com orçamento declarado) e `gas_project.wgsl`;
      registro em `src/elements/particles/shaders.ts` e em `src/elements/physics/flows/defaultFlows.ts`
      Feito: os programas em `src/elements/gpu/wgsl/gas/` — `gas_mark.wgsl` (a tabela do passo), `gas_links.wgsl` (a
      vizinhança), `gas_advect.wgsl`, `gas_forces.wgsl`, `gas_obstacles.wgsl`, `gas_pressure.wgsl` (a divergência, as
      iterações e a projeção num arquivo só, quatro pontos de entrada: leem o mesmo trabalho), `gas_content.wgsl` (as
      marcas dos blocos e as medidas) e `gas_fog.wgsl`. A advecção é semi-lagrangiana com o ponto médio; a fumaça e o
      calor vão pelo transporte conservativo de Lentine, Grétarsson e Fedkiw (2011) — a semi-lagrangiana pura fazia a
      massa crescer 3,6 % a mais que a fonte em um segundo; com ele, −0,1 %. A pressão: Gauss–Seidel em duas cores
      com sobrerrelaxação, 12 iterações por padrão (`iterations`: o orçamento declarado). Os passes correm só sobre os
      blocos alocados (a contagem na GPU → despacho, pelo `CountToArgs`). Os módulos são declarados em
      `src/elements/particles/gas/shaders.ts` e o estágio registrado em `src/presentation/flows/defaults.ts`, junto
      do depósito (como na T049)
- [x] T059 [US3] Os obstáculos do gás pela distância aos colisores (`gas_obstacles.wgsl`) — **depende do recurso único
      de colisão da 046 (fase A)**
      Feito: a célula com o centro dentro de um colisor é sólida; as faces que a tocam levam a velocidade do
      colisor ali e a projeção não mexe nelas. Caso `obstaculo` do `smoke`: dentro de uma laje a densidade fica em
      0,03 % da de baixo dela, e a fumaça passa pelos lados
- [x] T060 [US3] As partículas como fontes do gás: o `ParticleDepositFlow` (T049) aceita um `GasVolume` como destino
      (densidade e calor)
      Feito: o depósito num gás soma, antes do passo do gás no mesmo quadro, a fumaça que cada partícula solta
      (`amount` por segundo) e o calor dela (a densidade vezes os kelvins acima da ambiente) nas fontes do volume, e
      põe na tabela os blocos que as partículas tocam (`gas_deposit.wgsl`). O gás guarda o calor (a grandeza que se
      conserva); a temperatura da fumaça é o calor sobre a densidade
- [x] T061 [US3] As partículas como traçadores: um campo de força que lê a velocidade da grade do gás
      (`src/elements/physics/forcefields/GasField.ts`, `field_builtin.wgsl`)
      Feito, com o mesmo desvio da T050: o `GasField` é uma função do ponto `field`, não um caso do
      `field_builtin.wgsl`. A velocidade do gás é amostrada numa grade própria (pool `GasFieldGrid`, na arena da GPU)
      pelo `VolumeFieldFlow`, do passo anterior do gás; a aceleração leva a velocidade de quem está no gás à dele
      (`drag`). Caso `tracador`: 256 partículas paradas soltas na coluna sobem 0,52 m em meio segundo
- [x] T062 [US3] A imagem: a grade do gás gravada no `FogVolume` (densidade, temperatura), com a emissão pela
      temperatura (corpo negro) em `src/elements/gpu/wgsl/media/blackbody.wgsl`, lida pela emissão por célula (T052)
      Feito: `gas_fog.wgsl` grava em cada nó da grade do `FogVolume` a densidade e a temperatura da fumaça (o calor
      sobre a densidade, mais a ambiente) e a cor branca; a emissão por célula (T052) e o `blackbody.wgsl` são os da
      fase D, sem mudança. Casos `chama` (a fumaça a 1646 K emite luz quente; dois segundos depois de desligada a
      fonte, a 314 K, não) e `sombra` (o chão debaixo da coluna a 78,8 % do chão ao lado)
- [x] T063 [GPU] Medida (R14): o tempo por etapa do `GasFlow` e a memória por célula na resolução do smoke `smoke`,
      contra o método de rede (LBM: 19 valores por célula, passo preso à velocidade do som). Critério: a grade fica se
      o passo do gás couber em 25% do quadro de 60 Hz na máquina de referência com a divergência depois da projeção
      abaixo do limiar; se não couber, o método de rede é escrito no mesmo Flow e fica o de menor fração do quadro com
      a mesma altura da coluna dentro do limiar. Registrar em `baseline.md`
      Feito (2026-12-18, `baseline.md`): na cena do smoke (32 × 48 × 32 voxels, 12 iterações) o passo do gás custa
      1,83 ms — 11,0 % do quadro —, com a divergência que sobra em 0,012 % da velocidade máxima; 72,7 bytes por voxel
      da capacidade. O critério é atendido: a grade fica e o método de rede não foi escrito
- [x] T064 [P] Testes de unidade: `src/elements/particles/gas/__tests__/GasVolume.test.ts`; a advecção e a projeção
      contra a referência em `src/elements/particles/reference/gas.ts` (mesma representação);
      `defaultFlows.test.ts` ajustado
      Feito: `gas.test.ts` (a referência: a conservação, o empuxo, a projeção, a dissipação, a tabela) e
      `GasVolume.test.ts` (a grade, as capacidades, os descritores, a composição dos programas, o depósito e o campo
      com o gás). A GPU contra a referência fica no smoke (caso `referencia`). O `defaultFlows.test.ts` não precisou
      mudar (o estágio do gás é registrado em `presentation/flows/defaults.ts`); o registro da ordem do quadro
      (`frameOrder.test.ts` e a fixture dele) ganhou o gás
- [x] T065 [US3] Criar o smoke `src/__smokes__/smoke.ts`: a coluna sobe pelo empuxo, forma vórtices e desvia do
      colisor; a densidade total se conserva dentro do limiar; a fumaça recebe a luz da cena e projeta sombra no chão;
      a chama perde emissão quando a temperatura cai e sobra fumaça; a fonte parada e movendo-se a cada quadro
      Feito: os casos `coluna` (a massa cresce no ritmo da fonte a −0,11 %; com a fonte desligada muda 0,045 % em
      20 passos; a altura média sobe de 0,40 para 0,78 m), `movel` (a fonte andando a cada quadro: −0,13 %),
      `obstaculo`, `tracador` (com os redemoinhos: o ar desce ao lado da coluna e anda de lado), `chama`, `sombra`,
      `referencia` (a GPU a 0,006 %, 0,006 % e 0,0095 % da referência em CPU na velocidade, na fumaça e no calor,
      depois de 20 passos) e `tempo`
- [x] T066 [GPU] [US3] Rodar `smoke` e `particleVolume`
      Feito em 2026-12-18: `smoke` inteiro (87 s) e `particleVolume` inteiro (8 s) passam; também `fluidField`
      inteiro (a tabela de blocos comum)
- [x] T067 Ponto de controle da fase E em `specs/047-particulas/checkpoints.md`; registro e envio

---

## Phase 6: Fase F — partículas que emitem luz (US4, P2)

**Goal**: a partícula emissora entra no transporte de luz da cena, sem uma luz declarada por partícula.

**Independent Test**: o smoke `embers`: mil brasas num quarto escuro iluminam as paredes; a luz segue a energia
emitida.

- [x] T068 [US4] A esfera da partícula entra na estrutura de raios com a marca de emissor:
      `src/elements/raytrace/RaySceneFlow.ts`, `src/elements/raytrace/schemas.ts` (`emitterCount`),
      `src/elements/gpu/wgsl/raytrace/ray_instances.wgsl`
      Feito: cada esfera tem duas palavras na estrutura (o centro e o raio; a radiância que a partícula emite —
      `ray_gather_spheres.wgsl`, com o módulo do desenho do layout do corpo), e a instância das esferas de um corpo
      cujo material emite (`Material.particleEmitter`; o `PointSpriteMaterial` com `emission`) entra entre as emissoras
      (`emitterCount`), com a marca de emissor. O `ray_instances.wgsl` não mudou (ele copia as marcas)
- [x] T069 [US4] O amostrador de emissores aceita esferas além de triângulos, com o mesmo orçamento de pontos
      (`GI_EMITTER_POINTS` em `src/elements/lighting/schemas.ts`): `src/elements/gpu/wgsl/lighting/emitters_build.wgsl`
      e `emitters_light.wgsl`; o estágio é o `src/elements/lighting/ProbeFlow.ts`. A estrutura de raios continua da
      iluminação
      Feito em `emitters_build.wgsl` (`emitters_sphere_point`): a instância de esferas no rodízio como as de
      triângulos, uma esfera escolhida entre quatro sorteadas pela potência (a luminância vezes o raio ao quadrado) e
      um ponto uniforme nela; o mesmo orçamento (`GI_EMITTER_POINTS`). O `emitters_light.wgsl` não mudou. Pela medida
      da T074, as esferas emissoras entram só pelos pontos: os raios que juntam luz passam por elas
      (`ray_scene_gather`, a marca `RAY_INSTANCE_POINT_EMITTER`) e o peso dos pontos delas é inteiro
- [x] T070 [US4] A intensidade pelo atributo de emissão ou pela temperatura (corpo negro, `blackbody.wgsl` da T062), a
      cor e a intensidade seguindo a temperatura que cai (`particle_update`)
      Feito (`particle_emission.wgsl`, o mesmo para o desenho do sprite e para a esfera dos raios): a intensidade do
      material vezes a cor da partícula (a do material × o atributo `color`), ou vezes o corpo negro à temperatura
      dela (o atributo `temperature`). Desvio do texto: não há um atributo próprio de emissão — quem quer a
      intensidade por partícula a põe na cor dela. Caso `esfria` do `embers`: a 1500 K o verde da luz do chão é o da
      intensidade (a 2,1 % da conta exata) e a luz é quente; frias, a luz some
- [x] T071 [P] [US4] A referência com emissores esféricos em `src/elements/lighting/reference/pathTracer.ts` e o teste
      `src/elements/lighting/reference/__tests__/pathTracerSources.test.ts`; `src/elements/raytrace/__tests__/RayScene.test.ts`
      ajustado
      Feito: a referência já amostrava esferas emissoras pela área (`sampledEmission`); o teste novo confere a luz
      de uma (L · (r/d)², a 2 %), de duas e a oclusão. `RayScene.test.ts`: as esferas que emitem entre as emissoras, e
      a saída delas quando o material deixa de emitir
- [x] T072 [US4] Criar o smoke `src/__smokes__/embers.ts`: mil brasas num quarto escuro, paradas e em movimento a cada
      quadro; a luz recebida por uma parede contra a energia emitida dentro do limiar (SC-008); a brasa que esfria
      Feito: os casos `parede` (mil brasas paradas: a luz do chão a 2,5 % da soma exata das mil esferas, com a
      oclusão entre elas; o dobro da intensidade dá 1,98 a 2,02 × a luz), `movendo` (andando a cada quadro: 2,6 %),
      `esfria` e `tempo`. O quarto tem o chão branco e o resto preto, para a conta exata valer (sem luz rebatida)
- [x] T073 [GPU] [US4] Rodar `embers`; `globalIllumination` só no caso dos emissores de superfície (o amostrador mudou)
      Feito em 2026-12-18: `embers` inteiro (43 s); do `globalIllumination`, os casos `emissive`, `emitter-direct`
      e `emitter-cost` (a luz das superfícies emissoras a até 3,7 % da referência, como antes); também `rayScene` e
      `particleEffects` inteiros
- [x] T074 [GPU] Medida (R8): o tempo do amostrador e da estrutura de raios com mil e com cem mil partículas emissoras,
      e o ruído da luz na parede com muitos emissores pequenos. Critério: o custo a mais com cem mil emissoras dentro
      de 5% do quadro de 60 Hz e o ruído dentro do limiar do `giNoise`; se passar, os emissores pequenos são
      amostrados em rodízio pela janela que o amostrador já tem, sem aumentar o orçamento de pontos. Registrar em
      `baseline.md`
      Feito (2026-12-18, `baseline.md`): com os raios atravessando as esferas emissoras, cem mil brasas custavam
      1,5 ms a mais que mil (9 % do quadro: a travessia da nuvem, não o sorteio) — acima do critério; pela saída
      prevista, elas passaram a entrar só pelos pontos sorteados: 0,48 ms a mais (2,9 %), com a cintilação da luz do
      chão em 0,13 % e a luz a 1,0 % da conta
- [x] T075 Ponto de controle da fase F em `specs/047-particulas/checkpoints.md`; registro e envio

---

## Phase 7: Fase G — espécies, pares, Verlet, termostato e energia (US5, P2)

**Goal**: forças entre pares por espécie, prontas e do autor; integração que conserva energia; limites periódicos;
controle de temperatura; energia medida.

**Independent Test**: o smoke `molecules` (gás de uma espécie): energia conservada e distribuição de distâncias contra
a referência (SC-004).

- [x] T076 [P] [US5] `Species` em `src/elements/particles/pairs/Species.ts` (massa, carga, raio, atributos) e
      `PairInteraction` em `src/elements/particles/pairs/PairInteraction.ts` (espécies A e B, a pronta ou a função,
      corte); a tabela de parâmetros por par de espécies num pool (`src/elements/particles/pairs/schemas.ts`)
- [x] T077 [US5] O ponto de extensão `pair_force` (`fn pair_force_fn(a: PairSide, b: PairSide, r: vec3f, data: $P) ->
PairResult`): `src/elements/gpu/wgsl/kernels/pair_force_point_types.wgsl`, `pair_force_fn_ready.wgsl`; as
      prontas (Lennard-Jones e força elétrica de curto alcance) em `pair_builtin.wgsl`
- [x] T078 [US5] `PairFlow` em `src/elements/particles/pairs/PairFlow.ts`, no molde dos solvers, separado do SPH:
      vizinhos pela grade de pontos com o raio de corte — **depende da grade única da 046 (fase B)**; Verlet de
      velocidade em `pair_kick.wgsl`, `pair_drift.wgsl` e `pair_forces.wgsl`; registro em
      `src/elements/physics/flows/defaultFlows.ts`
- [x] T079 [US5] Os limites periódicos como opção do domínio (`pair_drift.wgsl`, a imagem mais próxima em
      `pair_forces.wgsl`)
- [x] T080 [US5] `Thermostat` em `src/elements/particles/pairs/Thermostat.ts`: Langevin no passo de Verlet (esquema
      BAOAB, `pair_thermostat.wgsl`); sem ele a energia se conserva
- [x] T081 [US5] A energia cinética, potencial e a temperatura do sistema pela série de energia
      (`src/elements/physics/energy/EnergyMeter.ts`, `EnergyFlow.ts`, `src/elements/gpu/wgsl/kernels/body_energy.wgsl`)
      — **depende da energia para todo corpo da 045 (fase D)**
- [x] T082 [US5] O passo estável calculado pelas massas, cargas e rigidezes das espécies, com aviso quando o passo
      pedido passa dele (`PairFlow.ts`, na criação e quando as espécies mudam)
- [x] T083 [US4] A troca de calor entre vizinhos como interação entre pares pronta sobre o atributo de temperatura
      (`pair_builtin.wgsl`)
- [x] T084 [P] Testes de unidade: `src/elements/particles/pairs/__tests__/pairForces.test.ts` (Lennard-Jones e força
      elétrica contra `src/elements/particles/reference/pairForces.ts`, 64 bits, mesma representação);
      `PairInteraction.test.ts` (a composição do ponto novo, a tabela por par); `Thermostat.test.ts`;
      `defaultFlows.test.ts` ajustado
- [x] T085 [US5] Criar o smoke `src/__smokes__/molecules.ts` com o caso `gas`: uma espécie sem termostato, 100 mil
      passos repartidos em quadros com orçamento de passos por quadro e orçamento total; o desvio de energia e a
      distribuição de distâncias contra a referência publicada, dentro dos limiares (SC-004); um potencial escrito
      pelo autor valendo entre duas espécies; o termostato levando à temperatura alvo
- [x] T086 [GPU] [US5] Rodar `molecules` (caso `gas`) e `energy`
- [x] T087 Ponto de controle da fase G em `specs/047-particulas/checkpoints.md`; registro e envio

---

## Phase 8: Fase H — ligações, exclusões e longo alcance (US5, P2)

**Goal**: ligações de distância, ângulo e torção, como força e como restrição; exclusões; força elétrica de longo
alcance com erro limitado e publicado.

**Independent Test**: o smoke `molecules`: água (ângulo e dipolo, SC-005) e a cadeia de mil unidades.

**Depende de**: a árvore de volumes da 046 (fase C de lá) construída sobre as partículas.

- [x] T088 [P] [US5] `Bond`, `Angle` e `Torsion` em `src/elements/particles/pairs/Bond.ts`, `Angle.ts` e `Torsion.ts`,
      com pools por tipo (índices, repouso, rigidez, cor) no molde de
      `src/elements/physics/constraints/DistanceConstraint.ts`
- [x] T089 [US5] As ligações como força (potencial harmônico e periódico) no `PairFlow`: `bond_force.wgsl`,
      `angle_force.wgsl` e `torsion_force.wgsl` em `src/elements/gpu/wgsl/kernels/`
- [x] T090 [US5] As ligações como restrição rígida pelo XPBD (`src/elements/physics/flows/XPBDFlow.ts`,
      `src/elements/gpu/wgsl/kernels/distance_solve.wgsl`), sem solver novo; a coloração por
      `src/elements/gpu/compute/GraphColorer.ts`
- [x] T091 [US5] A lista de exclusões (pares ligados que não interagem pelo par) derivada das ligações na criação, no
      descritor do corpo, e lida em `pair_forces.wgsl`
- [x] T092 [US5] A ligação com partícula morta é desligada (a marca de `ParticleLife` lida nos programas de ligação)
- [x] T093 [US5] O longo alcance da força elétrica somado por árvore: momentos por nó (`pair_tree_moments.wgsl`) e a
      soma com o ângulo de abertura (`pair_tree_force.wgsl`), com orçamento de nós visitados por partícula —
      **depende da árvore de volumes da 046 (fase C)**; o corte simples sem correção não é caminho (FR-013)
- [x] T094 [US5] O caso periódico: a árvore sobre as imagens vizinhas, com o erro publicado. A soma em malha (Ewald)
      pede a transformada de Fourier na GPU, que o motor não tem (entra com a água 029); se ela já estiver no
      `develop`, o caso periódico a usa
- [x] T095 [GPU] Medida (R12): o erro da soma por árvore contra a soma direta em 64 bits na mesma representação, e o
      custo por partícula, com três ângulos de abertura. Critério: o ângulo padrão é o maior com erro relativo da
      força abaixo do limiar publicado no smoke; o erro medido entra no guia. Registrar em `baseline.md`
- [x] T096 [P] Testes de unidade: `src/elements/particles/pairs/__tests__/bonds.test.ts` (as três forças contra a
      referência em 64 bits, as exclusões derivadas, a ligação desligada); `treeSum.test.ts` (os momentos e o critério
      de abertura contra `src/elements/particles/reference/treeSum.ts`)
- [x] T097 [US5] Os casos `agua` e `cadeia` no `src/__smokes__/molecules.ts`: moléculas de água montadas pelo caminho
      de autoria (as espécies e os parâmetros na cena do smoke, não no motor) com o ângulo médio e o momento de dipolo
      na faixa de referência publicada (SC-005); a cadeia de mil unidades estável; a força elétrica de longo alcance
      com o erro publicado
- [x] T098 [GPU] [US5] Rodar `molecules` (`agua` e `cadeia`); `softEnergy` só se o T090 mudar programa do XPBD
- [x] T099 Ponto de controle da fase H em `specs/047-particulas/checkpoints.md`; registro e envio

---

## Phase 9: Fase I — campo de densidade e orbitais (US6, P3)

**Goal**: um campo de densidade dado por função é amostrado por partículas, desenhado como volume e como superfície de
nível; as funções do hidrogênio prontas.

**Independent Test**: o smoke `orbitals`: 1s, 2p e 3d; a distribuição radial contra a analítica (SC-006).

- [x] T100 [US6] O ponto de extensão `density_field` (`fn density_field_fn(x: vec3f, time: f32, data: $P) -> vec2f`):
      `src/elements/particles/sampling/DensityFieldFunction.ts`;
      `src/elements/gpu/wgsl/kernels/density_field_point_types.wgsl` e `density_field_fn_ready.wgsl`
- [x] T101 [P] [US6] `HydrogenOrbital(n, l, m)` em `src/elements/particles/sampling/HydrogenOrbital.ts`, com as funções
      do hidrogênio em `src/elements/gpu/wgsl/kernels/hydrogen_orbital.wgsl` e a referência em 64 bits em
      `src/elements/particles/reference/hydrogen.ts`
- [x] T102 [US6] O caminhante de Metropolis que amostra |ψ|² (`src/elements/gpu/wgsl/kernels/density_walk.wgsl`), como
      evolução das partículas de efeito no `EmitterFlow`, com passos por quadro em orçamento; a fase gravada no
      atributo de cor; a opção `sample` do `ParticleSystem`
- [x] T103 [US6] O campo mudando no tempo: a combinação de dois estados como `DensityFieldFunction`, com os
      caminhantes seguindo o campo
- [x] T104 [P] [US6] As outras duas saídas do mesmo campo: o volume pelo ponto `fog_density`
      (`src/elements/extension/DensityFunction.ts`) e a superfície de nível pelo caminho da superfície contínua
      (`src/elements/fields/`)
      — **Parcial (2026-12-18)**: o volume está feito (`HydrogenOrbital.fog()`, caso `volume` do smoke `orbitals`). A
      superfície de nível não: o motor não tem caminho que desenhe a superfície de nível de uma função do autor (a
      superfície contínua só nasce das partículas dos fluidos); é peça nova de arquitetura, registrada como C36 em
      `specs/PENDENCIAS.md` à espera do aval do usuário
      — **Feito (2026-12-18)**: "peça nova de arquitetura" foi exagero. A `DensitySurface` (o nível, a caixa e o
      centro) na entidade da função entra no campo dos fluidos como um corpo a mais: dois programas por função (os
      blocos em que a densidade chega ao nível; a densidade nos voxels deles) no lugar da soma das partículas, e o
      resto — o filtro, a distância, a malha, o material por raios — é o da água. Caso `superficie` do smoke
      `orbitals`; cena `orbital-superficie` no catálogo
- [x] T105 [P] Testes de unidade: `src/elements/particles/sampling/__tests__/hydrogen.test.ts` (as funções contra a
      referência, a normalização); `DensityFieldFunction.test.ts` (a composição do ponto novo)
- [x] T106 [US6] Criar o smoke `src/__smokes__/orbitals.ts`: 1s, 2p e 3d com 1 milhão de partículas; a distribuição
      radial e angular das amostras contra a analítica dentro do limiar (SC-006); os dois lobos do 2p com fases
      opostas; a combinação de dois estados oscilando na frequência esperada
- [x] T107 [GPU] Medida (R15): os passos de Metropolis por quadro para a distribuição radial ficar dentro do limiar, e
      o tempo deles com 1 milhão de partículas. Critério: o padrão é o menor número de passos que cumpre o limiar em
      até 2 segundos de simulação e cabe em 25% do quadro de 60 Hz; se nenhum couber, o tamanho do passo do
      caminhante passa a se adaptar pela taxa de aceitação. Registrar em `baseline.md`
- [x] T108 [GPU] [US6] Rodar `orbitals`
- [x] T109 Ponto de controle da fase I em `specs/047-particulas/checkpoints.md`; registro e envio

---

## Phase 10: Fase J — guia, inventário e portões

**Goal**: a documentação, o inventário do que existe uma vez só (SC-002) e os portões do servidor.

- [x] T110 O guia `clay-engine-doc/docs/guides/particulas.md`: o molde, as famílias e os exemplos (efeito, fumaça,
      molécula, orbital), com os erros e os custos medidos; `clay-engine-doc/docs/guides/metodos_simulacao_particulas.md`
      atualizado ao que existe; o JSDoc das peças novas (FR-020)
- [x] T111 O inventário (SC-002) em `specs/047-particulas/inventario.md`, conferido por busca no código: a grade de
      vizinhos, o anel de vida e o desenho de partículas existem uma vez; nenhuma tabela de química, leitor de arquivo
      de molécula ou cena pronta dentro de `src/elements/` (FR-019); nenhum `core.create` em Flow; nenhum estado entre
      quadros fora do canal temporal; todo laço novo na GPU com orçamento
- [x] T112 [GPU] A bateria completa de smokes, um por vez: os seis novos, `particles`, `fluidBehavior`, `coupling`,
      `energy`, `fog` e `clouds` (SC-001, SC-009), e os demais; regravar só com a diferença explicada e relatada;
      conferir ao fim que não ficou processo de navegador órfão
      — **Feito (2026-12-18)**: 68 smokes, 64 passaram; as quatro falhas e a tabela em `baseline.md` (T112); o `materials`
      ficou fora (pede o aval do usuário por caso); as duas falhas novas viraram C38 e C39
- [x] T113 `specs/PENDENCIAS.md` atualizado (a linha da 047 na seção 5; o que fechou, na seção 6, com a evidência) e
      `specs/ROADMAP.md` atualizado (a 047 no lugar da `025-gpu-particles` e da `026-fire-smoke` na F9; o estado na
      seção 5.1)
- [x] T114 Os portões, na ordem do servidor: `npm run lint`, `npm run format:check`, `npm run check:circular`,
      `npm run check:dead`, `npx tsc --noEmit`, `npm run test:coverage`, `npm run doc:coverage`, `npm run build:lib`
- [x] T115 O pedido de integração para o `develop`, com a lista das tarefas abertas de cada spec incluída conferida
      contra o código; conferir `gh pr checks`
- [x] T116 Ponto de controle da fase J em `specs/047-particulas/checkpoints.md`; registro e envio

---

## Dependencies & Execution Order

- Fase A → fase B → fase C. A fase A pede a fase A da 045 e a fase B da 046.
- Fase B: pede as fases A e C da 046 (colisão única, partículas sem percorrer todos os colisores), a fase C da 045
  (restituição e atrito do material) e, para o grude (T029), a fase E da 046.
- Fase B → fase D → fase E. A fase E pede a distância aos colisores da 046 (T059).
- Fase D → fase F (a emissão pela temperatura usa `blackbody.wgsl` da T062; a troca de calor é a T083, na fase G).
- Fase B → fase G → fase H. A fase G pede a fase D da 045 (energia para todo corpo); a fase H pede a árvore da 046.
- Fase C → fase I (o desenho por atributo de cor).
- Fase J fecha tudo.

## Parallel Opportunities

- Fase B: T022, T023 e T024 (uma forma por arquivo).
- Fase C: T037 e T040 (materiais diferentes).
- Fase D: T050 e T051.
- Fases G e H: T076 junto do T077; T088 junto do T093.
- Fase I: T101 e T104.
- Os testes de unidade de cada fase rodam junto do código da fase. Os smokes não rodam em paralelo (um por vez).

## Implementation Strategy

Entrega completa de todas as fases na ordem das dependências; nenhuma fase fica para depois. A cada fase, só os smokes
do que ela toca; a bateria completa no fechamento. Toda medida tem o critério escrito na tarefa e o resultado em
`baseline.md`; a decisão que sai dela é aplicada na mesma fase.
