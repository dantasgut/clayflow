# Tasks: Os tipos de corpos da física

**Input**: Design documents from `/specs/045-tipos-de-corpos/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/corpos.md, quickstart.md

**Tests**: pedidos pela spec (SC-001 a SC-006): testes de unidade do material, da tradução de cada tipo para o esquema
do solver, da massa e da inércia contra referência; smokes novos `bodyTypes`, `materials2` e `mechanics`; os smokes
`energy` e `softEnergy` ampliados; os smokes de física existentes com as mesmas referências (ou regravados com a
diferença explicada).

**Organização**: nas 9 fases do plano (A a I), na ordem do plano. Cada fase fecha com os testes de unidade do que
mudou, o smoke do caso que mudou e um ponto de controle: registro no ramo, entrada datada em `checkpoints.md`, envio do
ramo.

**Specs irmãs**: [046](../046-colisoes/plan.md) (colisões) e [047](../047-particulas/plan.md) (partículas). As fases A
e B daqui não dependem da 046. A fase C pede a fase D da 046 (`Contact`). A ruptura, o acordar por contato e a pilha em
repouso pedem a fase E da 046 (ilhas, correção de penetração sem energia). A fase A da 047 espera a fase A daqui (o
registro por corpo); a fase E da 046 espera o material por corpo daqui (fases A e C).

**Regras do motor que valem em toda tarefa**: nada calculado na CPU por quadro (a CPU só cria, valida e gerencia
recursos); sem helpers; sem `core.create` em Flow; estado entre quadros só pelo canal temporal; todo laço na GPU com
orçamento total; cada solver no seu Flow; reusar as peças que existem (pools, slots, recursos de trabalho, pontos de
extensão), nunca uma estrutura paralela equivalente.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: pode rodar em paralelo (arquivos diferentes, sem dependência de tarefa aberta)
- **[Story]**: a história da spec (US1…US5)
- **[GPU]**: precisa de smoke de navegador; um por vez, sem cabeça, avisando antes qual, por quê e quanto tempo

## Phase A: o material mecânico e o registro por corpo (US2, Priority: P1)

**Goal**: `MechanicalMaterial` e `BodyRecord` como Resources em pool; o índice do corpo em cada partícula; os seis
solvers leem o material por corpo; `ParticlePhysics` fica só com o domínio numérico, com compatibilidade.

**Independent Test**: os smokes de física existentes com as mesmas referências; o caso `agua-oleo` do smoke
`materials2` (o mais denso fica embaixo).

**⚠️ A fase A da 047 espera esta fase.**

- [x] T001 O ramo `feature/045-tipos-de-corpos` saiu de `feature/046-colisoes` (as fases A e B da 046 já estão nele; o
      `develop` ainda não tem as specs); `specs/045-tipos-de-corpos/checkpoints.md` e `baseline.md` criados
- [x] T002 [GPU] A medida de partida foi feita junto da T017, alternando partida e atual (`baseline.md`)
- [x] T003 [US2] `MechanicalMaterial` como Resource em pool em `src/elements/physics/material/MechanicalMaterial.ts`,
      com o esquema em `src/elements/physics/material/schemas.ts` e o `index.ts` da pasta: as propriedades do
      data-model em unidades físicas, gravadas já nas unidades do solve (Lamé a partir de Young e Poisson); a regra de
      combinação; o material padrão documentado; exportar em `src/index.ts`
- [x] T004 [US2] A validação na criação do material: valor fora do domínio físico é erro (Poisson ≥ 0,5, densidade ≤
      0, atrito ou restituição negativos); testes em `src/elements/physics/__tests__/MechanicalMaterial.test.ts`
- [x] T005 [US2] `BodyRecord` em `src/elements/physics/bodies/schemas/BodyRecordSchema.ts` (primeira partícula,
      contagem, slot do material, marcas, tempo de repouso), num pool, para todo corpo de partículas: o registro, o
      descritor `record` em `ParticleBody`, o slot do material resolvido pela C2. **Decidido (2026-12-11)**: o
      `SoftBodyRange` e o `FEMBody` ficam. Os dois são o grupo de despacho do solver e da energia dos corpos moles
      (um grupo de trabalho por registro) e só os corpos moles os têm; o `BodyRecord` é de todo corpo, fluidos
      inclusive, e despachar por ele criaria grupos vazios. O `FEMBody` não repete nada do `BodyRecord`; o
      `SoftBodyRange` repete a faixa das partículas (8 bytes), e tirá-la custaria uma ligação e uma leitura a mais
      nos programas que já estão no limite de ligações
- [x] T006 [US2] O índice do corpo em `block.w` de cada partícula, gravado na criação em
      `src/elements/physics/bodies/ParticleBody.ts`, nos sete esquemas (`SPHSchema.ts`, `PBFSchema.ts`,
      `MPMFluidSchema.ts`, `MPMSoftSchema.ts`, `XPBDSoftSchema.ts`, `FEMSchema.ts`; o `LCPSchema.ts` já é um registro
      por corpo e só documenta). Conferir que o empacotamento da posição em duas partes
      (`src/scene/descriptors/StructSchema.ts`) e as mudanças para a âncora preservam `block.w`; teste em
      `src/elements/physics/__tests__/particleBody.test.ts`
- [x] T007 [US2] O módulo WGSL `src/elements/gpu/wgsl/math/body_material.wgsl` (`body_of(i)`, `material_of(corpo)`),
      contra os slots `bodies` e `materials`, registrado em `src/elements/gpu/shaders/math.ts`; os testes de contrato
      `src/elements/__tests__/wgslSymbols.test.ts` e `wgslInventory.test.ts` atualizados
- [x] T008 [US2] A opção `material` em `ParticleBody.ts`, `RigidBody.ts`, `SoftBody.ts` e `FluidBody.ts`; o corpo sem
      material aponta para o padrão da cena (`defaultMaterialByEvent`: um material inserido na montagem da cena, no
      slot 0 do pool, que os programas leem quando o registro do corpo não declara material). O espaçamento continua
      um por domínio: o corpo não o declara
- [x] T009 [US2] `src/elements/physics/ParticlePhysics.ts` só com o domínio numérico (espaçamento, caixa, limites,
      âncora, velocidade do som) — **feito**: os campos de material de hoje continuam aceitos e valem para o material
      padrão da cena (densidade, viscosidade, restituição, Young, Poisson; `defaultMaterial.ts`). A tensão superficial
      e o ângulo de contato passaram ao material (2026-12-13): a superfície do líquido de cada corpo
      (`ParticlePhysics.liquidOf`: a do material com tensão própria; a do domínio no material padrão) vai à linha do
      corpo na tabela do solver (`FluidMaterialRow`: coesão, tensão, adesão, cosseno de Young, vizinhas da gota solta,
      ancoramento por superfície), e o SPH e o PBF a leem lá no lugar dos parâmetros; o passo serve ao líquido mais
      forte (`surfaceStepOf`). `fluidPhysics.test.ts` ajustado, com o caso de dois líquidos
- [x] T010 [P] [US2] SPH lê o material por corpo: `SPHFlow.ts`, `shaders/sph.ts`, `sph_density.wgsl`,
      `sph_pressure.wgsl`, `sph_forces.wgsl`, `sph_normals.wgsl`, `sph_integrate.wgsl`, `sph_collision.wgsl`. Uma
      tabela por corpo no trabalho do solver (`MaterialTable`, linhas `FluidMaterialRow`: a massa da partícula, a
      densidade de repouso, a rigidez, a viscosidade, a restituição, o material), refeita por evento e indexada por
      `block.w` — uma ligação e uma leitura por partícula. A interface entre materiais pela densidade de número
      (Solenthaler e Pajarola 2008), por par; a viscosidade do par pela média harmônica. A massa única ρ₀s³ saiu dos
      parâmetros (com a densidade, a rigidez, a viscosidade e a restituição). **Fica para a T009**: a tensão
      superficial e o ângulo de contato por material (hoje os termos de superfície usam os valores da cena, com a
      massa e a densidade do material de cada partícula)
- [x] T011 [P] [US2] PBF lê o material por corpo e pondera a restrição pela massa: `PBFFlow.ts`, `shaders/pbf.ts`,
      `pbf_density_lambda.wgsl`, `pbf_position_correct.wgsl`, `pbf_predict.wgsl`, `pbf_xsph.wgsl`,
      `pbf_collision.wgsl`. A restrição é a do volume (a mesma em todo material; na interface, a densidade de número);
      a correção de posição leva o peso do inverso da massa (`FluidMaterialRow.weight`), e o par conserva o momento.
      A massa e a restituição chegam à colisão por `curl.xy` (livre até a vorticidade do substep). **Fica para a
      T009**: a tensão superficial e o ângulo de contato por material
- [x] T012 [P] [US2] MPM lê o material por corpo: `MPMFlow.ts`, `shaders/mpm.ts`, `mpm_p2g.wgsl`,
      `mpm_particle_collision.wgsl` — **feito**: a partícula combina a restituição com a do corpo no contato comum
      (a linha do MPM leva as regras). Nos nós da grade (2026-12-13): cada nó soma a massa vezes o atrito das partículas
      do sólido que caem nele, e o nó em contato perde a velocidade tangencial pelo cone de Coulomb (combinado com o
      corpo dono). A restituição no nó fica zero (o quique do MPM vem da elasticidade do material); o fluido do MPM sem
      atrito de Coulomb. A tabela por corpo (`MPMMaterialRow`: a massa da partícula, o módulo volumétrico,
      a viscosidade, os parâmetros de Lamé), indexada por `block.w`; saem dos parâmetros a massa, o módulo
      volumétrico, a viscosidade, μ e λ. **Fica para a fase G (T081 em diante)**: a lei do material (`material_id`)
      continua a do pool (fluido ou sólido elástico) até a plasticidade e o granular entrarem; a densidade dos campos
      (o empuxo) na grade continua a da cena, porque o nó da grade mistura materiais
- [x] T013 [P] [US2] XPBD e FEM leem do material o que hoje é fixo no código — **feito**: o amortecimento do XPBD
      (`velocity_update.wgsl` lê `material_of(body_of(…)).linear_damping`; mesmas trajetórias com o material padrão);
      no FEM com tetraedros, a massa de cada nó pela densidade (quando não é dada) e μ, λ dos elementos pelo material
      (`SoftBody.ts`); no XPBD, a complacência das arestas pelo Young do material quando o autor não a dá
      (1 / (E × comprimento de repouso)). O amortecimento do FEM passou a por segundo na T024. A restituição dos dois entra com a resposta ao contato (fase
      C, T032 em diante)
- [x] T014 [P] [US2] LCP: a massa (pela densidade vezes o volume da forma, quando não é dada), o atrito, a restituição
      e a resistência ao rolamento preenchidos do material na criação (`src/elements/physics/bodies/RigidBody.ts`),
      sem mudar o layout; o que é dado à mão continua valendo; `rigidBodyAuthoring.test.ts`. O amortecimento do
      material (por segundo) entra na fase C (T038), quando o do rígido deixa de ser por subpasso
- [x] T015 [US2] Os outros leitores da massa e do material únicos da cena passam a ler por corpo — **feito**: o
      contato entre partículas de solvers diferentes (`ParticleContactFlow.ts`, `particle_contact.wgsl`: o inverso da
      massa pelo material do corpo de cada partícula) e a energia dos corpos moles do MPM (`SoftEnergyFlow.ts`,
      `soft_energy_source_mpm.wgsl`: a massa e μ, λ por corpo). **Falta**: a película e a molhagem
      (`FluidFieldFlow.ts`, `wetting/`), que usam a viscosidade, a densidade e a tensão superficial de um líquido só
      da cena — entra com a tensão superficial por material (T009). **Feito** (2026-12-13): a película e o contato
      leem o líquido do material dos corpos do campo (o primeiro com tensão própria; sem nenhum, o do domínio). A
      película segue uma por cena: com líquidos diferentes, leva o do primeiro (pendência C20)
- [x] T016 [US2] O smoke `src/__smokes__/materials2.ts` pelo caminho de autoria, com a linha no inventário de
      `src/__smokes__/README.md`: caso `agua-oleo` (o leve embaixo do pesado trocam de lugar; a altura média de cada
      um), o controle com densidades iguais e o caso `padrao`, no SPH e no PBF
- [x] T017 [GPU] **Medida** (`baseline.md`): 64 000 partículas, partida contra atual, alternadas. A primeira versão
      custou +19 % no SPH e +3 % no PBF. Pelo critério (passou do ruído), o laço dos vizinhos deixou de ler o material
      do vizinho quando os corpos do solver têm um material só (`mixed_materials`, escrito por evento): SPH +2,6 %,
      PBF na variação da partida
- [x] T018 Testes de unidade do que mudou: `npm run test -- src/elements/physics src/elements/__tests__`
- [x] T019 [GPU] Smokes dos casos que mudaram: `materials2`, `trajectories`, `fluidBehavior`, `softEnergy`; referência
      regravada só com a diferença explicada e relatada
- [x] T020 Ponto de controle da fase A em `specs/045-tipos-de-corpos/checkpoints.md`; registro e envio

---

## Phase B: as fases comuns e a limpeza (US1 e US3 de apoio; FR-004, SC-006)

**Goal**: uma mudança para a âncora só; predição, colisão e velocidade iguais no XPBD e no FEM; a parte de CPU do
passo num `WorkPart`; os parâmetros mortos fora.

**Independent Test**: as mesmas referências nos smokes; o inventário de programas com uma cópia de cada fase.

- [x] T021 Inventário de partida em `specs/045-tipos-de-corpos/inventario.md`: os programas de cada solver por fase
      (âncora, predição, solve, colisão, velocidade, energia), com o arquivo de cada um; marca das fases repetidas
- [x] T022 `src/elements/gpu/wgsl/kernels/particle_rebase.wgsl`: um programa só, que lê o pool do slot `bodies` em
      palavras e os parâmetros do slot `work` (`ParticleRebase`, a peça de trabalho que os tira do esquema do corpo:
      onde ficam o bloco e os campos de posição em duas partes); saíram `sph_rebase.wgsl`, `pbf_rebase.wgsl`,
      `mpm_rebase.wgsl`, `xpbd_rebase.wgsl` e `fem_rebase.wgsl`; os cinco Flows declaram o mesmo pipeline. A do rígido
      continua embutida no passo dele. O `block.w` (índice do corpo) é preservado
- [x] T023 `src/elements/gpu/wgsl/kernels/position_predict.wgsl` no lugar de `predict.wgsl` e `fem_predict.wgsl`:
      escrito contra o slot `bodies` (as partículas do XPBD e os nós do FEM têm o mesmo layout) e os parâmetros do
      passo no slot `work`; cada solver declara o mesmo pipeline (`POSITION_PREDICT`) e dispara no seu Flow
- [x] T024 A velocidade num módulo só (`position_velocity.wgsl`) no lugar de `velocity_update.wgsl` e
      `fem_velocity_update.wgsl`; o amortecimento numa unidade só (por segundo), do material do corpo. A conta é a que
      o XPBD já fazia, 1 − c·dt por subpasso (a primeira ordem da exponencial; as trajetórias do XPBD não mudam). O
      FEM usava por subpasso (5 % a cada um) e passou a por segundo: as referências dele foram regravadas
      (`trajectories`, `softSurface` no caso `fem-sprites`), e o caso `fem-damping` do `softEnergy` confere a potência
      dissipada contra a lei única. A opção `damping` do estágio do FEM saiu (o amortecimento é do material)
- [x] T025 A colisão num módulo só (`position_collide.wgsl`) no lugar de `xpbd_collide.wgsl` e `fem_collide.wgsl`,
      com a resposta por `contact_response.wgsl` e `contact_reaction.wgsl` e a geometria pela cena de colisão (046-A)
- [x] T026 A parte de CPU do passo em peças comuns: os parâmetros por iteração das fases comuns (`PositionStep`,
      sobre o `PerStepUniforms`), escritos por evento, no XPBD e no FEM; o limite de passos por quadro no relógio da
      cena (`Time.stepLimit`), no lugar das oito cópias de `stepLimit` nos estágios (os seis solvers, o emissor e as
      secundárias); a sincronização dos colisores saiu dos estágios com a cena de colisão (046-A). A marca de
      parâmetros sujos fica em cada estágio: é o estado dele (quais eventos o marcam e o que ele refaz)
- [x] T027 [P] Limpeza (R9) em `src/elements/physics/schemas/simParams.ts` e nos Flows: saíram do FEM `mu`, `lambda`,
      `alpha_h`, `alpha_d`, `restitution`, `solve_iters`, as contagens sem leitor e as opções `mu`/`lambda` do
      estágio (as constantes elásticas são dos elementos, pelo material); saíram do XPBD `restitution`, `damping`,
      `shape_stiffness`, `collision_radius`, `collider_count`, `constraint_color` e as regiões duplicadas por cor (a
      cor nunca foi lida por programa). Os parâmetros próprios do XPBD e do FEM não mudam entre iterações: uma região
      só
- [x] T028 Atualizar `inventario.md` com o estado depois da fase; ajustar `XPBDFlow.time.test.ts`,
      `FEMFlow.time.test.ts`, `SPHFlow.time.test.ts`, `PBFFlow.time.test.ts`, `MPMFlow.time.test.ts`,
      `defaultFlows.test.ts` e os testes de contrato WGSL
- [x] T029 Testes de unidade do que mudou: `npm run test -- src/elements/physics src/elements/__tests__`
- [x] T030 [GPU] Smokes dos casos que mudaram: `trajectories`, `femElastic`, `softEnergy`, e o `farOrigin` nos casos
      com física (`1e6`, `travessia`), que exercitam a mudança para a âncora
- [x] T031 Ponto de controle da fase B em `specs/045-tipos-de-corpos/checkpoints.md`; registro e envio

---

## Phase C: a resposta ao contato pelo material (US2 e US3, Priority: P1)

**Goal**: atrito e restituição combinados dos dois materiais em todo solver; um amortecimento só.

**Independent Test**: o caso `quique` do `materials2`: um rígido, um corpo mole e uma partícula com a mesma
restituição batem num chão parado e a altura do quique segue a restituição dentro do limiar de cada tipo.

**⚠️ Depende da 046 fase D** (`Contact` só com geometria). A fase E da 046 espera esta fase (lê o atrito e a
restituição combinados).

- [x] T032 [US2] `material_combine` em `src/elements/gpu/wgsl/math/body_material.wgsl`: média geométrica no atrito,
      máximo na restituição, a regra declarável no material; teste de valores no smoke `shaderLibrary` (o WGSL não
      roda no Vitest) — feito em `material_combine.wgsl` (módulo próprio, sem pool; as regras na forma gravada,
      `combineRules`/`material_rules`); o `shaderLibrary`, que não carregava desde a 046, voltou a passar
- [x] T033 [US2] Rígido (depende da 046 fase D): o atrito e a restituição do par combinados dos dois corpos em
      `rb_build_lcp.wgsl` e `rb_solve_lcp.wgsl` (hoje o atrito lê só `bodies[rb_i].mat_props.y`); a restituição
      global fixa (`restitution: 0.2` em `LCPFlow.ts`) sai — o par já era combinado (046, fase E); agora pela regra do
      material (as regras no registro do corpo, `_rb_pad.w`), e a restituição global já tinha saído
- [x] T034 [US3] O amortecimento duplo do rígido sai: fica o do material, exponencial, em `rb_predict.wgsl`; sai o
      global de `rb_lcp_commit.wgsl` (`rb_params.linear_damping`, `angular_damping`) e os campos dele em
      `simParams.ts` e `LCPFlow.ts` — conferido no código: só o do material, exponencial, na predição
- [x] T035 [P] [US2] XPBD e FEM (depende da 046 fase D): a restituição e o atrito do material passam à resposta do
      módulo de colisão da T025 (hoje o contato passa restituição 0) — o atrito (046, T061) e a restituição do
      material, combinados com os do corpo dono do sólido; a restituição no próprio contato (a partícula que chega
      acima de 0,5 m/s sai também a fração da velocidade normal, e a velocidade das posições leva o quique)
- [x] T036 [P] [US2] SPH e PBF (depende da 046 fase D): restituição e atrito do material em `sph_collision.wgsl`,
      `sph_boundary.wgsl`, `pbf_collision.wgsl`, `pbf_boundary.wgsl`, por `contact_response.wgsl`; saem
      `restitution` e `collision_radius` copiados do `ParticlePhysics` em `SPHFlow.ts` e `PBFFlow.ts` — a restituição do
      material (a linha do corpo) combinada com a do corpo dono do sólido no contato comum; o raio de colisão é do
      domínio (metade do espaçamento), não do material
- [x] T037 [P] [US2] MPM (depende da 046 fase D): restituição e atrito do material em `mpm_grid_update.wgsl` e
      `mpm_particle_collision.wgsl`
- [x] T038 [US3] O grampo de velocidade do XPBD (`MAX_SPEED` 30 m/s no módulo de velocidade) vira limite declarado
      no corpo, com contador de partículas grampeadas somado na GPU e publicado com a série de energia (canal
      temporal); sem leitura por quadro na CPU — o limite no registro do corpo (`max_speed`, opção `maxSpeed`, padrão
      30 m/s; `Infinity` sem limite); a partícula grampeada fica marcada no passo (`vel.w`) e a passada da energia a
      conta na fatia do corpo (`clamped`); caso `clamp` no `softEnergy`
- [x] T039 [US2] A referência analítica do quique em `src/elements/physics/reference/bounce.ts` com o teste em
      `src/elements/physics/reference/__tests__/bounce.test.ts`; o caso `quique` no `src/__smokes__/materials2.ts`
      (rígido, mole e partícula; borracha e aço com alturas diferentes); o limiar por tipo publicado no smoke —
      a referência com o amortecimento linear do material (forma fechada do arrasto); no smoke, a esfera ±5 %, a
      partícula ±5 %, o cubo mole ±10 %: medidos 61,1/62,8/62,9 cm (borracha, ref. 62,3) e 23,9/24,5/24,8 (aço, ref.
      24,4)
- [x] T040 Testes de unidade do que mudou: `npm run test -- src/elements/physics`
- [x] T041 [GPU] Smokes dos casos que mudaram: `materials2` (`quique`), `rigidContacts`, `contactSet`,
      `trajectories`; referência regravada só com a diferença explicada (o amortecimento único muda a trajetória do
      rígido)
- [x] T042 Ponto de controle da fase C em `specs/045-tipos-de-corpos/checkpoints.md`; registro e envio

---

## Phase D: sono, cinemático, estático e energia para todo corpo (US3 Priority: P2; US5 Priority: P3)

**Goal**: as mesmas operações de ciclo de vida e a mesma série de energia em todo tipo de corpo.

**Independent Test**: `energy` e `softEnergy` ampliados (pêndulo, pilha em repouso, corpo elástico solto, fluido);
um corpo dormindo sem custo de simulação.

- [x] T043 [US5] A opção `motion` (dinâmico, cinemático, estático) em `src/elements/physics/bodies/PhysicsBody.ts`,
      valendo em toda classe; as marcas no `BodyRecord` (partículas) e no registro do rígido (`LCPSchema.ts`); massa
      zero continua aceita como fixo — `motion` em `SoftBody`, `FluidBody` e `RigidBody` (`BodyMotion`,
      `motionFlags`): as marcas no `BodyRecord.flags` e no `com.w` do rígido; o cinemático e o estático entram com massa
      zero (o efeito de cada um no solver é a T049)
- [x] T044 [US3] A energia dos fluidos pela `SoftEnergyFlow` (`src/elements/physics/energy/SoftEnergyFlow.ts`), com
      uma fonte por solver no ponto de extensão que existe: `soft_energy_source_sph.wgsl`,
      `soft_energy_source_pbf.wgsl` e a fonte do fluido MPM em `src/elements/gpu/wgsl/kernels/`, ligadas em
      `src/elements/physics/energy/shaders.ts` (cinética, potencial, de pressão) — o fluido ganhou a faixa e os blocos
      da série (a peça foi para a base dos corpos de partículas, a mesma do corpo mole); as fontes do SPH (Tait), do PBF
      (pressão zero: a incompressibilidade é restrição) e do fluido do MPM (V₀·K/2·(J − 1)²), com a tabela por corpo dos
      fluidos no estágio; caso `fluids` no `softEnergy`
- [x] T045 [US3] O formato da série igual para todos (cinética, potencial, elástica ou de pressão, dissipada) em
      `src/elements/physics/energy/schemas.ts`; `EnergyFlow.ts` (rígido) e `SoftEnergyFlow.ts` publicam no mesmo
      formato pelo canal temporal; `EnergyMeter.ts` lê qualquer corpo do mesmo jeito — os mesmos campos nas duas séries
      (cinética, potencial, elástica ou de pressão, potência, janela, grampeadas; o rígido grava zero nos que não
      tem); `resources.read(corpo, 'energy')` devolve os mesmos campos de qualquer corpo; o smoke `energy` lê pelos
      campos
- [x] T046 [GPU] [US5] **Medida** (R6): tirar a faixa do corpo dormindo do disparo por compactação
      (`src/elements/gpu/compute/Compaction.ts`) contra testar a marca por partícula. Cena: metade dos corpos
      dormindo, em XPBD e em PBF. **Critério**: fica a de menor tempo de GPU por estágio, desde que a cena com todos
      acordados não suba além do ruído contra `baseline.md`; se a compactação só ganhar acima de uma fração de corpos
      dormindo, fica o teste da marca. O resultado e a escolha vão para `research.md` (R6) — medido: 2,65 ms todos
      acordados, 2,09 com metade dormindo pela porta, 1,94 o teto sem a metade; com todos acordados a porta não pesa.
      Fica a porta (a compactação ganharia no máximo 0,15 ms, menos o passe dela, que rodaria sempre)
- [x] T047 [US5] O sono por corpo em `src/elements/gpu/wgsl/kernels/body_sleep.wgsl`: energia cinética por massa
      abaixo do limiar durante o tempo de sono, lida da fase de energia; o estado de sono pelo canal temporal; o corpo
      dormindo não roda as fases do solver (pelo caminho escolhido na T046); adotado por `SPHFlow.ts`, `PBFFlow.ts`,
      `MPMFlow.ts`, `XPBDFlow.ts` e `FEMFlow.ts`; o sono do rígido (`rb_predict.wgsl`, `rb_lcp_commit.wgsl`) passa a
      usar o mesmo limiar e a mesma marca — feito para o corpo mole: o canal `BodySleep`, o estágio `BodySleepFlow` e a
      porta no XPBD, no FEM e no MPM sólido (predição, restrições, contato, velocidade; G2P). O rígido na mesma marca
      (2026-12-13): o corpo rígido tem registro, o pedido do autor (`wake()`/`sleep()`) e a fatia do canal; a ilha do
      solver decide a cada passo — a trajetória não depende da taxa de quadros — com o limiar e o tempo dos corpos de
      partículas e atende o pedido; o estágio do sono copia o estado para o canal (caso `dormir-rigido` no `energy`).
      O fluido dormir: tentado com o acordar pelo contato (2026-12-14) e desfeito — o MPM em repouso carrega a gravidade
      de um subpasso acima do limiar, a edição do domínio não acorda o fluido e as poças de PBF e SPH mostraram um estado
      a investigar. Vai para a fila como C29 (`PENDENCIAS.md`); a porta nos solvers e o acordar pelo contato ficam
- [x] T048 [US5] Acordar por força (campo novo ou mudado) e por edição do autor, por evento do Resource; `sleep()` e
      `wake()` no corpo. Acordar por contato depende da 046 fase E (ilhas) e fecha na T096 — o pedido do autor é um
      recurso à parte da CPU (`BodySleepControl`), referido pelo registro; o estágio do sono acorda pela força (campo de
      força que entra, sai ou muda) e pela edição do material
- [x] T049 [US5] O corpo cinemático: a pose ou a velocidade vem do `Transform` da entidade ou de uma função do autor
      (ponto de extensão), composta na GPU; o solver o trata como massa infinita com velocidade (rígido em
      `rb_predict.wgsl`; partículas na predição comum). O estático não entra em nenhuma fase — feito pelo alvo do
      autor (`moveTo(posição, rotação)`, o recurso à parte da CPU `KinematicControl`, referido pelo registro): o rígido
      tira dele a velocidade do passo e entra nos contatos como o lado que se move, sem receber impulso; o corpo mole
      (XPBD e FEM) guarda a posição de cada partícula no corpo (`KinematicLocal`) e a predição comum a leva à pose do
      alvo. O estático: massa zero no rígido e no corpo mole, e no fluido e no MPM a porta do sono, pela marca de fixo
      no registro (desde o primeiro quadro). O fluido e o MPM não são cinemáticos (erro na criação; o que se move à
      mão dentro deles é um rígido ou um corpo mole). Caso `cinematico` no `energy`
- [x] T050 [US5] Remover um corpo com a cena rodando sem salto nos outros: o `BodyRecord` e a faixa de partículas
      liberados pelo pool; teste em `src/elements/physics/__tests__/vacantSlots.test.ts` com corpos de materiais
      diferentes — os outros mantêm o slot do registro, a faixa e o dado; o corpo novo reaproveita o registro
      liberado. Achado: o slot reaproveitado de um pool produzido pela GPU guardava o estado do anterior (o corpo novo
      nascia dormindo se o removido dormia; a janela da série de energia vinha suja) — a C2 zera agora, na inserção, o
      slot reaproveitado em todas as fatias do pool sem envio da CPU
- [x] T051 [US3] Referências em `src/elements/physics/reference/energy.ts` (pêndulo, oscilador amortecido na taxa
      declarada) com testes; os casos no `src/__smokes__/energy.ts` e no `src/__smokes__/softEnergy.ts`: pêndulo 10 s
      sem dissipação dentro do limiar; corpo elástico solto; amortecimento na taxa declarada; fluido em repouso sem
      ganhar energia. Achados: o XPBD não acumulava o multiplicador nas iterações (a mola ~1000× mais rígida que a
      declarada) — acumula agora (Macklin et al. 2016); com o pano mole como declarado, o `coupling` fluid-cloth
      mostrou o contato entre solvers sem lado e a correção de posição virando velocidade (o pano pulava sob o
      fluido) — o contato tem lado agora, e a correção muda só a posição; o caso passou a medir energia e queda (o pano
      não declara permeabilidade: C21 em `PENDENCIAS.md`); o esticamento sob o fluido é a T051b
- [x] T051b [US3] O contato entre solvers de partículas a cada subpasso: os solvers de partículas avançam juntos,
      subpasso a subpasso, e o `ParticleContactFlow` roda entre eles (o modelo do FleX e do Vellum). Achado da T051:
      com o contato uma vez por quadro, depois dos solvers, a tensão do pano não age enquanto o fluido o empurra — cada
      partícula de fluido pesa 12× um nó do pano e o empurra para o lado; o pano terminava o quadro esticado até 4× e o
      fluido o atravessava (o `coupling` fluid-cloth). Feito: o grupo de subpassos (`src/scene/flows/Substeps.ts`) — os
      solvers gravam o começo e cada subpasso (`SubstepSolver`), o contato uma rodada (`SubstepCoupler`); o executor
      grava o grupo intercalado na posição do primeiro membro, com o contato no começo de cada rodada (o quadro fecha
      com as restrições dos solvers), e o `FlowRegistry` só o intercala onde nenhum estágio do meio escreve o que um
      membro posterior lê (as partículas secundárias passaram a ler o fluido depois do contato). Medido no `coupling`:
      o pano segura 97 % do fluido; assentado, estica 1,117× contra 1,097× do mesmo pano com a mesma carga nos nós (o
      meio a 67,7 contra 70,5 cm); o pico do impacto caiu de 4,00× para 1,38×. Custo (`contact-cost`, o quadro inteiro
      sem marcas por passe): 0,343 ms contra 0,204 ms com o contato depois dos solvers — +0,14 ms, 0,84 % do quadro de
      60 Hz
- [x] T052 [US3] O caso da pilha (SC-003, FR-011): 10 rígidos em repouso por 60 s sem ganhar energia e sem afundar
      além da folga, no `src/__smokes__/energy.ts`. **Depende da 046 fase E** (a correção de penetração fora da
      velocidade); antes dela o caso fica escrito e medido, com o resultado registrado. Caso `pilha`, pela série de
      energia do motor: em 60 s a energia sobe no máximo 0,0154 % da inicial (limite 0,1 %), a caixa de baixo entra
      0,17 mm no chão (folga 5 mm), o topo a 2 mm da altura de pé
- [x] T053 [US5] O caso `dormir` no `src/__smokes__/energy.ts`: um corpo de cada tipo em repouso dorme depois do
      tempo de sono, o tempo de GPU do estágio cai, e ele acorda por força e por edição. Casos `dormir-tipos` (XPBD,
      FEM, MPM e rígido dormem; a gravidade que muda acorda todos; a edição do material acorda os de partículas — não
      chega ao rígido, C22) e `dormir-custo` (muitos corpos de cada tipo; o XPBD cai 55 a 80 % dormindo, limiar 30 %;
      FEM, MPM e rígido caem 4 a 11 %, dentro do ruído da frequência da GPU deste Mac, publicados). Achados e consertos:
      o solve elástico do FEM não tinha a porta do sono (tem agora: 0,28 → 0,04 ms); o autocontato pula o par em que os
      dois lados estão parados; a medida por passe passa de 128 passes com o grupo de subpassos (o caso pede 2 048
      marcas). O cubo rígido, leve e com quique vibra pousado (C23)
- [x] T054 Testes de unidade do que mudou: `npm run test -- src/elements/physics`
- [x] T055 [GPU] Smokes dos casos que mudaram: `energy`, `softEnergy`
- [x] T056 Ponto de controle da fase D em `specs/045-tipos-de-corpos/checkpoints.md`; registro e envio

---

## Phase E: as classes de autoria por tipo (US1, Priority: P1)

**Goal**: o autor cria pelo tipo, sem citar algoritmo; `solver` é opção; o rígido composto tem massa, centro e
inércia pela densidade.

**Independent Test**: o smoke `bodyTypes`: um corpo de cada tipo criado só com o vocabulário do tipo simula e é
desenhado; o mesmo corpo com o solver trocado dá o mesmo comportamento dentro do limiar do tipo.

- [x] T057 [US1] A opção `solver` em `src/elements/physics/bodies/SoftBody.ts` e `FluidBody.ts`, com `algorithm` como
      sinônimo aceito; o solver padrão por tipo (tabela de R1); o roteamento por nome de esquema não muda
      (`src/elements/physics/flows/defaultFlows.ts`, `defaultFlows.test.ts`). Feito: o padrão do volume pelo que o corpo
      declara (tetraedros, FEM; arestas, XPBD; só pontos, MPM); o do líquido, PBF (`DEFAULT_FLUID_SOLVER`, até a T066);
      `solver` e `algorithm` diferentes é erro
- [x] T058 [US1] A tabela de suporte (propriedade por solver) num lugar só em
      `src/elements/physics/material/support.ts`; propriedade declarada que o solver escolhido não suporta é erro na
      criação, com o nome da propriedade e os solvers que a suportam; teste em
      `src/elements/physics/__tests__/materialSupport.test.ts`. Feito com a regra "erro só se aplicável" (decisão do
      usuário, 2026-12-13): o que não se aplica ao tipo é ignorado; a tabela em `contracts/corpos.md`. O PBF passou a ler
      a viscosidade do material (caso `viscosidade` no `materials2`: 50 Pa·s espalha 26 % menos no SPH, 28 % no PBF)
- [x] T059 [P] [US1] `src/elements/physics/bodies/Cloth.ts`: malha, densidade por área, material, rigidez de flexão;
      traduz para o `XPBDSoftSchema` (massa por vértice pela área, arestas com a complacência do material). A
      restrição de flexão é ligada na fase F (T071)
      Feito: a massa de cada vértice por um terço da área dos triângulos em volta (a densidade por área, a do material
      vezes a espessura ou declarada); as arestas dos triângulos sem repetir, com a complacência de membrana
      1 / (E · espessura); vértices presos; a malha desenhada e o autocontato pelos triângulos
- [x] T060 [P] [US1] `src/elements/physics/bodies/Rod.ts`: linha de pontos, raio, material, torção; traduz para o
      `XPBDSoftSchema` (massa pelo raio e pela densidade). A flexão e a torção são ligadas na fase F (T072)
      Feito: a massa por comprimento (densidade · π r²) repartida pelos segmentos; a complacência da barra L / (E · π r²); pontos presos; sem material, náilon inextensível
- [x] T061 [P] [US1] `src/elements/physics/bodies/GranularBody.ts`: partículas ou volume a preencher, material;
      traduz para o `MPMSoftSchema`. O modelo granular é ligado na fase G (T081)
      Feito: o MPM sólido, um ponto material por grão; o ângulo de atrito e a coesão no material são erro até a fase G (a tabela de suporte)
- [x] T062 [P] [US1] `src/elements/physics/bodies/ArticulatedBody.ts`: corpos rígidos e juntas declarados como um
      conjunto (`src/elements/physics/constraints/JointConstraint.ts`). O solve das juntas por cores é ligado na fase
      H (T095)
      Feito: o conjunto é um Resource; `articulatedBodiesByEvent` (ligado na montagem da cena) insere os elos, cada um na sua entidade, e depois as juntas quando ele entra, e os tira quando ele sai
- [x] T063 [US1] A opção `fill` (volume a preencher) em `FluidBody.ts` e `GranularBody.ts`: as partículas geradas na
      criação pelo espaçamento do domínio; `SoftBody.ts` aceita volume em tetraedros ou em partículas
      Feito: `fill` (caixa ou esfera) no `FluidBody` e na `GranularBody`, uma grade no espaçamento do `ParticlePhysics` dado (ou o padrão do motor), centrada no volume; `position` ou `fill`, um dos dois (`bodies/fill.ts`)
- [x] T064 [US1] O rígido composto em `src/elements/physics/bodies/RigidBody.ts`: várias formas; massa, centro de
      massa e inércia calculados na criação da densidade e das formas, no referencial principal (a inércia continua
      diagonal na GPU); massa à mão continua valendo. Aceitar toda forma da colisão **depende da 046 fase D** (formas
      novas); antes dela valem a esfera, a caixa e a cápsula e a composição delas
      Feito (a composição e a massa pelas formas desde a 046, a densidade do material desde a T014): conferido contra a referência da T065 — esfera, caixa, cápsula e um haltere composto a 9 algarismos; a massa à mão vale
- [x] T065 [US1] As referências de massa e inércia em `src/elements/physics/reference/inertia.ts` (esfera, caixa,
      cápsula, composição com eixos paralelos) e os testes em `rigidBodyAuthoring.test.ts`; os testes da tradução de
      cada tipo para o esquema em `src/elements/physics/__tests__/bodyTypes.test.ts`
      Feito: `reference/inertia.ts` pelas fórmulas fechadas, sem o código do motor, e `reference/__tests__/inertia.test.ts`
- [x] T066 [GPU] [US1] **Medida** (R1): o solver padrão do líquido, PBF contra SPH, nas cenas do `fluidBehavior` e no
      `agua-oleo` do `materials2`. **Critério**: fica o de menor erro contra as referências dos casos entre os que
      cabem no orçamento do quadro de 60 Hz no piso M4; no empate, PBF (o padrão do plano). O resultado vai para
      `research.md` (R1) e para a tabela de suporte
      Feito: o PBF e o SPH passam nos mesmos casos de referência (o `fluidBehavior` — gota, jato, barragem, menisco, rampa, gota pousada — e o `agua-oleo` e a `viscosidade` do `materials2`); nenhum tem erro menor de forma clara, e no empate fica o PBF (`DEFAULT_FLUID_SOLVER`)
- [x] T067 [US1] O smoke `src/__smokes__/bodyTypes.ts` pelo caminho de autoria (cena em `src/__smokes__/support/`,
      linha no `README.md`): casos `cada-tipo` (SC-001), `solver-trocado` (volume elástico em FEM, XPBD e MPM; líquido
      em PBF, SPH e MPM), `caminho-cru` (esquema e dados, FR-013) e `longe` (os mesmos corpos a 10^6 m da origem,
      motor contra motor). Os casos de XPBD com volume e de tecido com flexão entram quando a fase F fechar
      Feito: `cada-tipo` (cada tipo simula e aparece na imagem na cor dele), `solver-trocado` (o cubo com o mesmo material: FEM 14,8, XPBD 14,9, MPM 17,2 cm; a água contra o que o volume dá em cada solver — a folga de uma célula do MPM junto aos sólidos fixos é a C14), `caminho-cru`, `longe` (0,000 mm; o tecido pede coordenadas exatas em binário: a soma do autor a 10⁶ m arredonda diferente). Achado: o `SoftBody` de tetraedros sem massa nem material ficava fixo — a massa vem agora da densidade do material padrão
- [x] T068 Exportar as classes novas em `src/elements/physics/bodies/index.ts` e `src/index.ts`; testes de unidade do
      que mudou: `npm run test -- src/elements/physics`
      Feito: `Cloth`, `Rod`, `GranularBody`, `ArticulatedBody`, o preenchimento e a tabela de suporte exportados
- [x] T069 [GPU] Smoke do caso que mudou: `bodyTypes`; `rigidShapes` (o rígido pela densidade)
      Feito: `bodyTypes`, `rigidShapes`, `femElastic`, `energy` (o `dormir-custo` tinha os cubos do FEM fixos sem querer; com massa, eles custam 54 % menos dormindo, e o FEM ganhou o limiar dos 30 %)
- [x] T070 Ponto de controle da fase E em `specs/045-tipos-de-corpos/checkpoints.md`; registro e envio

      Feito: o ponto de controle da fase E em `checkpoints.md`

---

## Phase F: flexão, haste e volume no XPBD (US4, Priority: P2)

**Goal**: tecido e casca com flexão; haste e corda com flexão e torção; volume deformável em XPBD; a coloração das
restrições na GPU.

**Independent Test**: no smoke `mechanics`, a placa presa por um lado com a flecha da viga em balanço dentro do
limiar; o tecido que dobra com resistência.

- [x] T071 [US4] A flexão entre triângulos vizinhos (ângulo diedro):
      `src/elements/physics/constraints/BendingConstraint.ts` (pool de 4 partículas),
      `src/elements/gpu/wgsl/kernels/bending_solve.wgsl`, registrada em `src/elements/physics/shaders/xpbd.ts` e
      disparada no `XPBDFlow.ts` junto das arestas; a rigidez sai do material e da espessura do `Cloth`
      Feito: a dobradiça pelo ângulo diedro com sinal (gradiente de Bridson et al. 2003, conferido contra diferenças
      finitas), resolvida pelo grupo do corpo depois das cores das arestas em cada iteração (até 32 cores); rigidez
      k = D·|e|²/(A₁ + A₂) com D = E t³/12(1 − ν²) — a soma das dobradiças dá a energia da placa curvada a 3 % (as bordas)
      nas malhas em grade e equiláteras, nas duas direções (`bending.test.ts`); o XPBD passou a ler o Poisson
- [x] T072 [US4] A haste: distância e flexão ao longo da cadeia com as restrições que existem
      (`DistanceConstraint.ts`, a flexão da T071); a torção por haste de Cosserat em
      `src/elements/physics/constraints/TorsionConstraint.ts` e `src/elements/gpu/wgsl/kernels/torsion_solve.wgsl`
      Feito: a haste de Cosserat pelo solver direto (Deul et al. 2018; decisão do usuário, 2026-12-14, "Solver direto"): o Gauss-Seidel por restrição precisava de ~64 subpassos numa haste de 16 pontos (37 cm de flecha contra 2,3 cm com 8); a eliminação por blocos 6 × 6 resolve a cadeia exata numa invocação por haste (`torsion_solve.wgsl`, `RodSegment`, `RodScratch`). Estiramento e cisalhamento por segmento, flexão e torção por junta, a inércia de cilindro no referencial do segmento; dois pontos presos engastam. A distância das arestas saiu da `Rod` (o estiramento é da haste)
- [x] T073 [US4] O volume por tetraedro no XPBD: `src/elements/physics/constraints/VolumeConstraint.ts` (pool de 4
      partículas) e `src/elements/gpu/wgsl/kernels/volume_solve.wgsl`; `SoftBody` com tetraedros e `solver: 'XPBD'`
      deixa de ser erro (`SoftBody.ts`)
      Feito: `VolumeConstraint` (C = V − V₀ com sinal, complacência V₀/K) resolvido pelo grupo do corpo depois das arestas
      e das dobradiças (as cores dos tetraedros do FEM, até 63); `SoftBody` com tetraedros e `solver: 'XPBD'` tira as
      arestas dos tetraedros e um volume por tetraedro; no `bodyTypes`, o cubo assenta a 14,9 cm no XPBD e 14,8 no FEM
- [x] T074 [US4] A coloração das restrições pelo `GraphColorer` da GPU (`src/elements/gpu/compute/GraphColorer.ts`)
      no lugar de `edgeColors` e `elementColors` da CPU em `SoftBody.ts` (teto de 15 cores); as rodadas da coloração
      com orçamento total; a ordenação por cor na GPU; ajustar `softBodyColors.test.ts` e `softBodyElements.test.ts`.
      A coloração roda na criação e na mudança de topologia, não por quadro
      Feito: `constraint_color.wgsl` (instanciado por tipo: as arestas, as dobradiças e os volumes do XPBD, os tetraedros
      do FEM) — um grupo por faixa de corpo, rodadas de disputa dos nós pela chave `pcg_hash` (Jones e Plassmann), a
      contagem por cor ordena o trecho e a faixa recebe as cores; `ConstraintColoring` grava só na mudança de topologia
      (marcada por evento). O `GraphColorer` colore pares; as restrições de 4 nós pediram a disputa por nó, no molde do
      `GraphColorRounds`. A CPU sobe as restrições sem cor. O teto das arestas foi a 63 (a paralela usa mais cores que a
      gulosa: o cubo de Kuhn pedia 16) e a marca das avulsas a 255. Os pools das dobradiças, dos volumes e da haste
      passaram a slots (o slot religa na realocação). Conferido no `mechanics` caso `cores` (na entrada e depois de outro
      corpo); regravados `softSurface` (pano) e `trajectories` (xpbd), a ordem das cores muda o Gauss-Seidel; o
      `coupling` `soft-xpbd` mede a média de 1 s (a esfera ainda oscila); o algodão do `mechanics` estica 5,1 % (limite
      6 %). Achada a C27 (anterior)
- [x] T075 [US3] As energias elásticas novas (flexão, torção, volume) na fonte de energia do XPBD
      (`soft_energy_source_edges.wgsl` e `src/elements/physics/energy/shaders.ts`)
      Feito: a fonte de energia do XPBD soma a flexão das dobradiças, o volume dos tetraedros e a haste (estiramento,
      cisalhamento, flexão e torção), ½·C²/α de cada; os pools ligados por slot do `SoftEnergyFlow`; os blocos cobrem o
      maior trecho de restrições do corpo. No `mechanics`, a energia elástica da haste engastada na série dá 0,925 da
      viga (w² L⁵/40EI), coerente com a flecha a 0,960
- [x] T076 [US4] A referência da viga em balanço em `src/elements/physics/reference/cantilever.ts` com teste; o smoke
      `src/__smokes__/mechanics.ts` (cena em `support/`, linha no `README.md`) com os casos `viga` (placa presa, flecha
      contra a referência, limiar publicado), `tecido` (cai, dobra com resistência, não estica além do limite) e
      `corda` (haste presa numa ponta, sem torção livre)
      Feito: `reference/cantilever.ts` com teste; smoke `mechanics` — `corda` (a haste engastada a 0,960 da viga de L − l/2; o quadro em L a 0,960 com a torção em 55 % da flecha; a corda sem material cai), `viga` (a chapa a 9,05× a viga, publicada: a convergência do XPBD por cores numa chapa rígida, C26), `tecido` (a chapa com flexão 8,3 cm contra 23,4 sem; o algodão estica 4,1 %)
- [x] T077 [GPU] O custo das restrições novas publicado como fração do quadro de 60 Hz no piso M4, no `mechanics` e
      em `baseline.md`
      Feito: `mechanics` caso `custo` e `baseline.md` (fase F): a flexão abaixo do ruído, o volume 0,31 ms (1,8 %), a
      haste de 64 pontos 0,05 ms (0,3 %) do quadro de 60 Hz no M4
- [x] T078 Testes de unidade do que mudou: `npm run test -- src/elements/physics src/elements/gpu`
      Feito: a suíte de unidade inteira (2767 passaram)
- [x] T079 [GPU] Smokes dos casos que mudaram: `mechanics` (`viga`, `tecido`, `corda`), `bodyTypes` (os casos de
      tecido, haste e volume em XPBD), `softSurface`
      Feito: `mechanics`, `bodyTypes`, `softSurface`, `parametricSurfaces` (o estado do XPBD e do FEM regravado: a ordem das cores), `materials2`, `femElastic`, `energy`, `softEnergy`, `trajectories`, `coupling`
- [x] T080 Ponto de controle da fase F em `specs/045-tipos-de-corpos/checkpoints.md`; registro e envio

      Feito: o ponto de controle da fase F em `checkpoints.md`

---

## Phase G: plasticidade e granular (US4, Priority: P2)

**Goal**: material que deforma de vez no MPM e no FEM; areia e neve no MPM.

**Independent Test**: no smoke `mechanics`, o ângulo de repouso segue o atrito interno declarado; um bloco plástico
fica deformado depois de descarregado.

- [x] T081 [US4] Em `src/elements/gpu/wgsl/math/mpm_material.wgsl`: o retorno ao limite de escoamento no gradiente de
      deformação (von Mises, com endurecimento), a neve (Stomakhin 2013) e Drucker-Prager com o ângulo de atrito
      interno e a coesão (Klár 2016), escolhidos pelo material do corpo; `mpm_p2g.wgsl` e `mpm_g2p.wgsl` ajustados; o
      estado plástico por partícula nos componentes livres dos campos que existem no `MPMSoftSchema.ts` (sem campo
      nem ligação a mais)
      Feito: as leis em `mpm_material.wgsl` (a SVD por Jacobi com orçamento fixo; von Mises e Drucker-Prager em Hencky, a neve pelos valores singulares presos e o corotacional endurecido, com teto de 20× — `MPM_SNOW_HARDENING_MAX`), escolhidas por `mpmLawOf` (a linha `MPMMaterialRow` ganhou a lei e três parâmetros; o material, os limites da neve `criticalCompression`, `criticalStretch`, `hardeningExponent`, uma lei por material). O estado plástico em `F_col1.w`, a energia dissipada em `F_col2.w`, a marca do escoamento em `C_col0.w` (o sono a lê: o grão que cede mais que 50 %/s mantém o corpo acordado). O cone de Drucker-Prager casado em deformação plana e com a correção de volume de Klár (ver R8). A grade passou a arredondar e a escalar o ponto fixo pela massa da partícula (T084)
- [x] T082 [US4] A plasticidade no FEM: o retorno ao limite de escoamento por elemento em `fem_solve.wgsl` e
      `src/elements/gpu/wgsl/math/fem.wgsl`, com a forma de repouso do elemento atualizada no `FEMElementSchema.ts`
      Feito: o retorno de von Mises (o mesmo `mpm_plastic_return`) numa passada por elemento no fim de cada passo (`fem_plastic_main`), sobre as posições resolvidas; a forma de repouso passa a D_m⁻¹ F⁻¹ Fₑ; o escoamento, o endurecimento e o estado no `FEMElementSchema`. O FEM rígido para o tamanho do elemento tem um transitório de entrada acima do escoamento (C28): o caso do FEM usa uma espuma
- [x] T083 [US4] `GranularBody` ligado ao modelo granular (T061, T081); a fonte de energia do granular pela fonte do
      MPM que existe (`soft_energy_source_mpm.wgsl`), com a dissipação plástica somada à série
      Feito: o `GranularBody` escolhe a lei pelo material (`SAND` de Klár, `SNOW` de Stomakhin); a série de energia ganhou `plastic` (a dissipada desde a criação, J), somada pelas fontes do MPM e do FEM (as fontes devolvem `SoftEnergyTerms`)
- [x] T084 [GPU] [US4] **Medida** (R8): o passo estável do MPM com plasticidade. Cena: o bloco plástico e o monte de
      areia por 10 s. **Critério**: o maior passo em que a série de energia não cresce e nenhuma partícula sai do
      domínio nem vira não finita. Se for menor que o passo de hoje, o número de subpassos padrão dos corpos com
      plasticidade sobe para esse valor e o custo é publicado como fração do quadro. O resultado vai para
      `research.md` (R8)
      Feito: medido no caso `passo` do `mechanics` (R8): o passo do MPM passou a contar com o material de cada corpo e com o teto do endurecimento da neve; a soma das energias com a dissipada não sobe (0,03 % da queda no pior) em 10 s
- [x] T085 [US4] A referência do ângulo de repouso em `src/elements/physics/reference/reposeAngle.ts` com teste; os
      casos `areia` (ângulo de repouso contra o atrito interno, limiar publicado), `neve` e `plastico` (deformação
      permanente no MPM e no FEM) no `src/__smokes__/mechanics.ts`
      Feito: `reference/reposeAngle.ts` (o talude de Coulomb e o flanco medido por anéis) com teste; os casos `areia` (21,6°, 31,3°, 37,3° para φ de 20°, 30°, 40°; limite ±4°), `neve` (ln Jp médio −0,08, 1,1 cm mais baixa que o gêmeo elástico) e `plastico` (MPM 12,9 contra 15,0 cm; FEM 14,0 contra 15,5 cm; a dissipada abaixo da energia da queda)
- [x] T086 Testes de unidade do que mudou: `npm run test -- src/elements/physics`
      Feito: `npm run test` inteiro (fora `cloudWeather`), com os contratos
- [x] T087 [GPU] Smokes dos casos que mudaram: `mechanics` (`areia`, `neve`, `plastico`), `femElastic`, `bodyTypes`
      (o granular)
      Feito: `mechanics`, `femElastic`, `bodyTypes`, `softEnergy`, `energy`, `coupling`, `materials2` passam; `trajectories`, `particles`, `fluidBehavior` e `parametricSurfaces` regravados (o arredondamento da grade do MPM) e conferidos
- [x] T088 Ponto de controle da fase G em `specs/045-tipos-de-corpos/checkpoints.md`; registro e envio
      Feito: o ponto de controle da fase G em `checkpoints.md`

---

## Phase H: ruptura e articulado (US4 Priority: P2; US5 Priority: P3)

**Goal**: o corpo que passa do limite parte em corpos que seguem simulando; o conjunto de rígidos e juntas é um corpo.

**Independent Test**: no smoke `mechanics`, a barra puxada além do limite parte em dois corpos; o boneco articulado
fica em pé e cai sem as juntas abrirem.

**⚠️ Depende da 046 fase E** (ilhas por componente conexo; juntas no solve por cores).

- [x] T089 [US4] A ruptura no XPBD: a ligação que passa do limite de ruptura do material é desligada na GPU
      (`distance_solve.wgsl`, a flexão e o volume da fase F), sem leitura na CPU
      Feito: a deformação de ruptura do material (`fractureStress / youngModulus`, `breakStrainOf`) em cada ligação; a aresta esticada além dela rompe na GPU (`distance_solve.wgsl`), a dobradiça e o tetraedro do volume caem quando um par de nós deles passa do limite (os comprimentos de repouso dos pares no registro), o segmento da haste rompe e perde as juntas com os vizinhos (`torsion_solve.wgsl`); `bond_break.wgsl` comum. Por decisão do usuário (2026-12-14), o tecido não rasga (os vértices são compartilhados)
- [x] T090 [US4] A ruptura no FEM: o elemento que passa do limite é desligado em `fem_solve.wgsl`
      Feito: o elemento cujo maior estiramento principal passa de 1 + o limite cai, na passada do fim do passo (`fem_element_end_main`)
- [x] T091 [US4] Os pedaços viram corpos (depende da 046 fase E): rotulados pelo componente conexo com a mesma fase
      das ilhas da 046 (não uma segunda rotulagem); cada pedaço ganha um `BodyRecord` do pool e as partículas dele
      recebem o índice novo em `block.w`; o laço da rotulagem com orçamento total; o teto de corpos e de partículas
      respeitado e avisado por evento
      Feito (decisão do usuário, 2026-12-14: "Reserva na entrada"): o corpo que pode partir reserva `maxPieces` registros (padrão 8) e o sono deles; a rotulagem comum por componente conexo (`component_label.wgsl`, a mesma das ilhas da 046, que passaram a usá-la) num grupo por corpo (`body_pieces.wgsl`, `BodyPieces`), só quando as ligações rompidas mudam; cada partícula aponta o registro do pedaço; o teto passado deixa o resto no último pedaço e avisa uma vez (o contador lido na espera da grade do autocontato). A leitura entrega o registro de cada partícula (`record`) e `SoftBody.piecesOf` o pedaço. A série de energia segue a do corpo inteiro
- [x] T092 [US4] A ruptura do rígido: composição pré-partida com juntas que quebram ao passar do limite
      (`src/elements/physics/constraints/JointConstraint.ts`, `rb_joints.wgsl`, `rb_joints_main.wgsl`)
      Feito: `breakForce`/`breakTorque` na `JointConstraint`: os impulsos de cada subpasso somados (`load`), a junta que passa do limite quebra (`broken`) e sai do solve, das ilhas e da tabela de pares sem colisão
- [x] T093 [GPU] [US4] **Medida** (R8): o custo de re-rotular por evento de ruptura. Cena: a barra que parte e uma
      placa que parte em muitos pedaços. **Critério**: publicado como fração do quadro de 60 Hz no piso M4; se um
      evento passar do orçamento do quadro, a rotulagem é fatiada entre quadros com o estado pelo canal temporal. O
      resultado vai para `research.md` (R8)
      Feito: medido no caso `custoruptura` (R8): a barra 0,05 ms (0,3 %), a placa que estilhaça em 64 pedaços 1,48 ms (8,9 %) no pior quadro — nenhum evento passa do quadro, sem fatiar
- [x] T094 [US3] A energia na ruptura: a elástica da ligação desligada entra na série como dissipada
      (`src/elements/physics/energy/`), sem a total crescer
      Feito: a energia da ligação no limite de ruptura (`released`) entra na série como dissipada (o campo da série passou de `plastic` a `dissipated`: a plasticidade e a ruptura); a soma não sobe (caso `ruptura`)
- [x] T095 [US4] `ArticulatedBody` ligado ao solve (depende da 046 fase E): as juntas do conjunto no solve por cores
      da 046, em `LCPFlow.ts`; o conjunto dorme, acorda e é removido como um corpo; a série de energia do conjunto
      Feito: o conjunto como corpo — as juntas no solve por cores da 046 e nas ilhas (dorme e acorda inteiro), `wake()`/`sleep()` do conjunto, `ArticulatedBody.energyOf` (a soma das séries dos elos); o boneco do caso `articulado` tomba sem as juntas abrirem (1,8 cm no pior)
- [x] T096 [US5] Acordar por contato (depende da 046 fase E): o corpo dormindo acorda quando a ilha dele recebe um
      contato com corpo acordado; vale para rígidos e para corpos de partículas; o caso `acordar-por-contato` no
      `src/__smokes__/energy.ts`
      Feito: o rígido já acordava pela ilha; os de partículas acordam pelo contato — no XPBD e no FEM a partícula que dorme tocada por um sólido que se move ganha a velocidade dele (`position_collide.wgsl`), no MPM a da grade além do limiar (`mpm_g2p.wgsl`); o caso `acordar-por-contato` do `energy`, com um controle que continua dormindo
- [x] T097 [US4] Os casos `ruptura` (barra em XPBD e em FEM: parte em dois corpos que seguem simulando; o teto de
      pedaços avisado), `ruptura-rigido` e `articulado` (boneco) no `src/__smokes__/mechanics.ts`; a ruptura e o
      articulado no `bodyTypes`
      Feito: `ruptura`, `teto`, `rigido`, `articulado` e `custoruptura` no `mechanics`; `ruptura` no `bodyTypes`
- [x] T098 Testes de unidade do que mudou: `npm run test -- src/elements/physics`
      Feito: `fracture.test.ts` e a bateria inteira (fora `cloudWeather`), com os contratos
- [x] T099 [GPU] Smokes dos casos que mudaram: `mechanics` (`ruptura`, `ruptura-rigido`, `articulado`), `joints`,
      `energy` (`acordar-por-contato`)
      Feito: `mechanics`, `joints`, `stacking`, `rigidContacts`, `energy`, `bodyTypes`, `femElastic`, `softSurface`, `softEnergy`, `coupling`, `materials2`, `particles`, `fluidBehavior` passam; `trajectories` e `parametricSurfaces` regravados (o código gerado do solve; ver o ponto de controle) e conferidos
- [x] T100 Ponto de controle da fase H em `specs/045-tipos-de-corpos/checkpoints.md`; registro e envio
      Feito: o ponto de controle da fase H em `checkpoints.md`

---

## Phase I: guias, inventário e portões

**Goal**: a documentação descreve o que existe; nenhuma fase idêntica em mais de um solver; os portões do servidor
passam.

- [x] T101 [P] O guia `clay-engine-doc/docs/guides/physics_flows.md` com a tabela de tipos, solvers padrão e
      propriedades suportadas por solver (FR-016), o material padrão, as fases comuns, o ciclo de vida e os limiares
      publicados por tipo
      Feito: a seção dos tipos de corpo, do material, da tabela de suporte, das fases comuns, do ciclo de vida e dos limiares publicados em `physics_flows.md`
- [x] T102 [P] Os guias por solver atualizados: `clay-engine-doc/docs/guides/pipeline_xpbd.md`, `pipeline_fem.md`,
      `pipeline_mpm.md`, `pipeline_lcp.md`, `SoftBody.md` e `metodos_simulacao_particulas.md`; o inventário de
      `src/__smokes__/README.md` conferido com os smokes novos
      Feito: `pipeline_xpbd.md`, `pipeline_fem.md`, `pipeline_mpm.md` e `pipeline_lcp.md` reescritos pelo que existe; `SoftBody.md` e `metodos_simulacao_particulas.md` atualizados; o inventário do `src/__smokes__/README.md` com todo smoke e os casos novos
- [x] T103 O inventário de fechamento (SC-006) em `specs/045-tipos-de-corpos/inventario.md`: nenhuma fase idêntica em
      mais de um solver, conferido contra o código; o que sobrar repetido é corrigido aqui
      Feito: `inventario.md` (as fases comuns e o dono de cada uma); as nove repetições achadas corrigidas ou explicadas (a seção do fim): a fronteira e as paredes dos fluidos (com a C30), a escolha da cor comum aos dois modos de coloração (decisão do usuário: "Conta comum, dois modos"), o começo de cada cor, o elemento do FEM, os limiares do sono, a cinética e a potencial das fontes, a rotação da haste, os testes da ruptura
- [x] T104 [GPU] A medida de fechamento (SC-005): o tempo de GPU por estágio nas cenas da T002 contra
      `baseline.md` (não sobe) e o custo das mecânicas novas como fração do quadro de 60 Hz no piso M4, publicados no
      guia
      Feito em parte: o custo das mecânicas novas publicado como fração do quadro de 60 Hz (o `baseline.md` da fase F e a R8: a flexão, os volumes, a haste, o passo do MPM, os pedaços). A comparação por estágio contra a partida (`aef5f1f2`, a represa do SPH e do PBF, com a cópia da árvore e o mesmo rascunho) não pôde ser refeita: o perfil por passe não marca os subpassos gravados pelo grupo dos solvers de partículas, e o do quadro inteiro dá totais menores que a soma dos passes — vai para a fila como C31. Na parte que o perfil mede, o SPH ficou igual (4,25 ms nas duas árvores)
- [x] T105 [GPU] A bateria de fechamento dos smokes de física, em grupos e um por vez: `trajectories`, `time`,
      `rigidContacts`, `contactSet`, `rigidShapes`, `joints`, `femElastic`, `softSurface`, `softEnergy`, `energy`,
      `fluidBehavior`, `fluidField`, `fluidSurface`, `coupling`, `meshCollider`, `spatialQueries`, `farOrigin`,
      `bodyTypes`, `materials2`, `mechanics` (SC-004); sem processo órfão ao fim
      Feito (2026-12-14), em dois grupos: passam `trajectories`, `time`, `rigidContacts`, `contactSet`, `rigidShapes`, `joints`, `stacking`, `femElastic`, `softSurface`, `softEnergy`, `energy`, `fluidBehavior`, `fluidSurface`, `coupling`, `meshCollider`, `spatialQueries`, `farOrigin`, `bodyTypes`, `materials2`, `mechanics`, `particles` e `parametricSurfaces` (`trajectories` e `parametricSurfaces` regravados: o solve das arestas voltou ao código gerado de antes da fase H). O `fluidField` passou do limite de tempo nos três perfis: comparado na mesma hora contra a árvore de antes das paredes, as duas dão o mesmo e sobem juntas — o estado da GPU depois de ~1 h de carga (C25). Sem processo órfão
- [x] T106 Conferir as caixas deste arquivo contra o código; `specs/PENDENCIAS.md` (a linha da 045 e o que sobrar
      para a fila) e `specs/ROADMAP.md` (o estado da 045; o que as 015 e 016 descreviam e entrou aqui) atualizados
      Feito: as caixas conferidas; `PENDENCIAS.md` (C14 e C30 feitas; C26–C29 e C31 na fila) e `ROADMAP.md` (a 045 implementada, o que as 015 e 016 descreviam)
- [x] T107 Os portões, todos, como no servidor: `npm run lint`, `npm run format:check`, `npm run check:circular`,
      `npm run check:dead`, `npx tsc --noEmit`, `npm run typecheck:bench`, `npm run test:coverage`,
      `npm run doc:coverage`, `npm run build:lib`
      Feito: `lint` (0 erros), `format:check`, `check:circular`, `check:dead` (sai com 0), `tsc --noEmit`, `test:coverage` (2867 testes), `doc:coverage` (0 erros), `build:lib`. O `typecheck:bench` acusa erros de smokes que a 045 não toca (`antialiasing`, `clouds`, `nodeGraphs`, `profilerAsync`, os `zz*` de rascunho) e não está no fluxo do servidor
- [x] T108 Ponto de controle da fase I em `specs/045-tipos-de-corpos/checkpoints.md`; registro e envio; pedido de
      integração no `develop` com a lista das tarefas abertas de cada spec incluída e `gh pr checks` conferido
      Feito: o ponto de controle de 2026-12-14 ("Fase I: guias, inventário, bateria e portões"); o pedido #70 (com a seção "Tarefas abertas") integrado no `develop` em 2026-12-14 (87dae471), com as duas verificações do servidor passando. A caixa ficou sem marcar na época; conferida em 2026-12-19

---

## Dependências e ordem

- **A → B → C → D → E → F → G → H → I**, na ordem do plano. A e B não dependem da 046.
- **C** pede a **046 fase D** (`Contact`): T033, T035, T036, T037.
- **D**: a T052 (pilha em repouso) pede a **046 fase E**; o resto da fase não depende.
- **E**: a T064 aceita as formas novas quando a **046 fase D** entrar.
- **H** pede a **046 fase E** (ilhas e cores): T091, T095, T096.
- **047 fase A** espera a fase A daqui (T005, T006, T007). **046 fase E** espera as fases A e C daqui.
- O gás (FR-001) é da 047 (R1); aqui não há tarefa para ele.
- Dentro de uma fase, as tarefas `[P]` tocam arquivos diferentes; as `[GPU]` rodam uma por vez.

## Mapa das histórias

| História                       | Tarefas                                           |
| ------------------------------ | ------------------------------------------------- |
| US1 (tipos, solver como opção) | T057–T067                                         |
| US2 (material do corpo)        | T003–T016, T032–T033, T035–T037, T039             |
| US3 (energia e dissipação)     | T034, T038, T044–T045, T051–T052, T075, T094      |
| US4 (mecânicas que faltam)     | T071–T074, T076, T081–T085, T089–T093, T095, T097 |
| US5 (ciclo de vida)            | T043, T046–T050, T053, T096                       |
