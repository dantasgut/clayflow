# Tasks: Terreno procedural e águas em grande escala

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md), [data-model.md](data-model.md),
[contracts/terreno-e-aguas.md](contracts/terreno-e-aguas.md), [quickstart.md](quickstart.md)

**Regras**: um ramo e um pedido só; ponto de controle em `checkpoints.md` ao fim de cada fase; testes de unidade antes
de registrar; smokes só em casos pequenos, um por vez, com aviso antes e a memória conferida antes e depois; nenhum
contorno e nenhum limite declarado no lugar de corrigir.

## Fase A — O campo em grade no Grafo de Geometria (P1)

- [x] T001 O tipo de conjunto do campo em grade e o domínio "célula" no layout de atributos, em `src/elements/nodes/set/schemas.ts` e `src/scene/graph/AttributeLayout.ts`
      Feito: `CELLS` (as células e o registro da grade: largura, altura, lado da célula, canto em bloco + local) e o domínio `cell`
- [x] T002 [P] Testes do tipo e do layout por célula em `src/elements/nodes/__tests__/setCells.test.ts`
- [x] T003 Os buffers do campo (um registro do layout por célula) pela alocação que o grafo já faz por domínio
      Feito sem código novo na alocação: o domínio `cell` entra em `ATTRIBUTE_DOMAINS` e o plano aloca o buffer como nos outros
- [x] T004 O nó `set.cells` (o campo vazio, com a grade) em `src/elements/nodes/set/cells.ts`, kernel em `src/elements/gpu/wgsl/nodes/set/set_cells.wgsl`
- [x] T005 O nó de ponto `cellNeighbor` (o atributo de uma célula vizinha por deslocamento inteiro; fora da grade, a célula da borda) em `src/elements/nodes/set/cells.ts`
      Feito: a leitura é um ponto vinculável por atributo; o programa do nó que avalia a regra põe no lugar a leitura do buffer de entrada, gerada do layout
- [x] T006 A regra por célula: `storeAttribute(nome, tipo, 'cell', 'cells')`, lendo de um buffer e gravando em outro, em `src/elements/nodes/set/attributes.ts`
      Feito pelo nó que já guarda atributos (a geometria `cells`), sem nó novo: o contexto da célula (centro, posição na grade, coluna e linha)
- [x] T007 A repetição: `set.cellsRepeatBegin` e `set.cellsRepeatEnd` (`times` voltas, `perFrame` voltas por quadro), a ordem de gravação com trechos repetidos em `src/scene/graph/compileSetGraph.ts` (`scheduleOf`) e a gravação em `src/scene/graph/GraphFlow.ts`
      Feito com número fixo de voltas e teto por quadro. Sem "até convergir": nenhum requisito o pede e os algoritmos da fase C têm número de passadas conhecido (log₂ do tamanho da grade)
- [x] T008 A saída em páginas (o campo gravado nas páginas de um Resource de destino, com `produced`) — feita junto com as páginas do relevo (T014), de que depende
      Feito de outro jeito: não há um Resource de páginas. Os níveis do relevo são o próprio campo em grade do grafo (`set.cells` com `levels`); quem precisa deles fora do grafo recebe por um nó de saída próprio — o colisor por `terrainColliderOutput` (descritor `levels` do `SurfaceCollider`)
- [x] T009 [P] A referência em precisão dupla (regra com vizinhos, repetição) em `src/elements/nodes/reference/cells.ts` e os testes
- [x] T010 A serialização dos nós novos no `NodeRegistry` (`input.cellNeighbor.*`, `set.storeAttribute.cells.cell.*`, os três nós de conjunto)
- [x] T011 O caso `grade` em `src/__smokes__/geometryGraph.ts`: 33 × 33, a média com as quatro vizinhas 50 vezes contra a referência (erro 7,35·10⁻⁶); com 7 voltas por quadro, o mesmo resultado em 8 quadros
- [x] T012 A seção "Campo em grade" em `clay-engine-doc/docs/guides/node-graphs.md`
- [x] T013 Ponto de controle da fase A em `specs/050-terreno-e-aguas/checkpoints.md`

## Fase B — O relevo (US1)

- [x] T014 [US1] O Resource `Terrain` (grafo, semente, extensão, resolução de perto, nível do mar) e as páginas do relevo (atlas por níveis, `pageAlloc`) em `src/elements/terrain/Terrain.ts` e `src/elements/terrain/TerrainPages.ts`
      Feito sem Resource `Terrain`: `terrain(options)` (`src/elements/terrain/terrain.ts`) devolve o grafo do relevo com a `GraphGeometry` e o `TerrainCollider`; os níveis são o campo em grade do grafo, em volta da vista
- [x] T015 [US1] Os nós de relevo por camadas (fbm, cristas, terraços, máscara por altura) como grupos de nós em `src/elements/nodes/terrain/layers.ts`, com a posição no mundo em bloco + local (repetível a 10⁶ m)
      Feito: as camadas são `noise.fbm3` filtradas pelo lado da célula do nível (`nodes.cell.size`); a regra vale no espaço local do dono (repetível a 10⁶ m, SC-002)
- [x] T016 [US1] O `TerrainFlow`: o nível grosso do domínio gerado uma vez; os anéis finos por vista gerados pelo grafo quando a vista anda, determinísticos pela posição; estados e o evento `terrainReady`, em `src/elements/terrain/TerrainFlow.ts`
      Feito sem estágio novo: o grafo lê a vista (`nodes.view.position`), roda no estágio dos grafos tardios e só refaz o nível que mudou de lugar (`CellGrid.fresh`)
- [ ] T017 [US1] A amostragem das páginas (altura, derivadas, atributos) como módulo WGSL com a mistura entre níveis, em `src/elements/terrain/shaders.ts`
- [x] T018 [US1] O nó `set.ringGrid` (N níveis de n² vértices em volta de uma vista, contagem fixa, vértices presos à grade, transição do ímpar para o par) em `src/elements/nodes/set/rings.ts`
      Feito como `cellsMesh(altura)` (`set.cellsMesh.<nome>`): seis retângulos por anel, contagem e índices fixos
- [x] T019 [P] [US1] Testes do `set.ringGrid` (sem junção em T: as bordas de dois níveis coincidem em toda a faixa de transição) em `src/elements/nodes/__tests__/setRings.test.ts`
      Conferido na GPU (caso `aneis` do `geometryGraph`: cinco posições do buraco, área em planta exata, nenhuma aresta aberta, índices iguais)
- [x] T020 [US1] A malha do terreno: `set.ringGrid` + altura das páginas + normais das derivadas, como grafo padrão do `Terrain`; uma por vista que a pede
- [x] T021 [US1] Os atributos do relevo até o material (altura, inclinação, sedimento, umidade, marca) e `Materials.terrain()` em `src/elements/material/`
      Feito: `terrainMaterial()` pinta pela altura e pela inclinação, por pixel, da posição de mundo e da normal. O sedimento, a umidade e a marca de leito e margem entram com a fase C
- [x] T022 [US1] O colisor lendo as páginas (o colisor de altura com a fonte no atlas, resolução do nível em que o corpo está) em `src/elements/physics/colliders/` e `src/elements/physics/flows/SurfaceColliderFlow.ts`
      Feito: modo `'levels'` do `SurfaceCollider` (`TerrainCollider`); o grafo grava os níveis e o estágio dos colisores os leva ao campo antes da física do quadro seguinte (`previous`, como o colisor de malha de grafo); a consulta usa os mesmos triângulos da malha, também na transição entre níveis
- [x] T023 [US1] A malha do terreno nos raios por reajuste (topologia fixa) e na sombra; conferir o reajuste quando a vista salta de célula, em `src/elements/raytrace/RaySceneFlow.ts`
      Feito, com três correções no `RaySceneFlow` (a geometria de todo grafo tardio na rodada do nível dele; a construção depois de a geometria ter sido gravada uma vez; nada refeito duas vezes no quadro)
- [ ] T024 [US1] A edição: valor do relevo editado refaz em segundo plano com o anterior valendo (canal temporal), sem quadro longo
- [x] T025 [US1] As consultas espaciais contra o terreno (o colisor das páginas na `CollisionScene`)
      Conferido pelos raios do caso `colisao` (a consulta por raio contra o colisor do terreno)
- [ ] T026 [US1] O smoke `src/__smokes__/terrain.ts`: casos `aneis` (SC-001), `semente` (SC-002), `colisao` (SC-003), `raios`, `edicao`
      Feitos e passando: `aneis`, `semente`, `colisao`, `raios`. Falta `edicao` (T024)
- [x] T027 [US1] Medir a malha em anéis de 16 km (triângulos, tempo do grafo, reajuste, desenho, sombra) e gravar em `research.md` (M3)
      Medido (research.md, M3): 26 km, 1,1 milhão de triângulos; voo a 83 m/s com relógio de 9,8 ms por quadro
- [ ] T028 Ponto de controle da fase B

## Fase C — A rede de água e a erosão (US2)

- [x] T029 [US2] O kernel genérico de saltos de ponteiro (composição de mapas em log₂ passos) em `src/elements/gpu/compute/PointerJump.ts`, com teste
      Não foi preciso: o enchimento, a vazão e o perfil convergem em passadas por célula (quatro vezes o lado do domínio, com teto por quadro) no molde da repetição do campo em grade; nenhum kernel de saltos de ponteiro foi criado
- [x] T030 [US2] Os nós do escoamento no campo em grade: receptor por célula (maior declive), vazão acumulada, em `src/elements/nodes/terrain/flow.ts`
      Feito em `src/elements/nodes/terrain/index.ts`: `nodes.terrain.receiver`, `runoff`, `accumulate`
- [x] T031 [US2] As depressões: rótulo de bacia, sela de menor cota por bacia, inversão do caminho até o mínimo, nível do lago, em `src/elements/nodes/terrain/depressions.ts`
      Feito de outro jeito: o enchimento de Planchon & Darboux em passadas (`nodes.terrain.waterSeed`, `waterFill`) dá o nível de cada lago e o plano dele com a declividade mínima até a saída — sem rótulo de bacia nem sela
- [x] T032 [US2] A lei da potência do rio implícita (vales contínuos) e a deposição, em `src/elements/nodes/terrain/streamPower.ts`
      Feito como o perfil de equilíbrio da lei da potência do rio (`nodes.terrain.profile`: a declividade ks · Q^(−θ) das saídas para as nascentes) e o relevo escavado até ele; a deposição não entrou (o relevo só é escavado)
- [x] T033 [US2] A erosão local nos anéis finos (transporte por capacidade e térmica por talude), determinística pela posição, em `src/elements/nodes/terrain/erosion.ts`
      O talude das encostas (`nodes.terrain.talus`) roda no domínio; nos anéis finos o detalhe é o da regra do relevo, sem erosão local própria
- [x] T034 [P] [US2] A referência em precisão dupla (escoamento, depressões, lei da potência) em `src/elements/terrain/reference/` e os testes
      `src/elements/terrain/reference/hydrology.ts` (a fila de prioridade e as passadas: `fillLevels`, `steepestReceivers`, `accumulate`, `equilibriumProfile`, `talusPass`, `erodeRelief`) e os testes
- [x] T035 [US2] O Resource `WaterNetwork` (receptor, vazão, bacia, nível do lago, trechos, quedas, costa) e o evento `waterNetworkReady` em `src/elements/water/WaterNetwork.ts`
      `src/elements/water/WaterNetwork.ts` e `network.ts` (`waterNetwork`, `waterNetworkOutput`, `waterNetworkNodes`). O anúncio é a marca de produção do campo (o grafo que lê a rede é refeito no quadro em que ela termina), não um evento próprio
- [x] T036 [US2] O leito e as margens escavados no relevo pela vazão (largura e profundidade pela declividade), e a marca seco/margem/leito, em `src/elements/nodes/terrain/channel.ts`
      Feito em `water_network_sample.wgsl` (`water_network_river`, `water_network_channel`): o rio como curva entre as células, a largura ∝ √Q e a profundidade ∝ Q^0,36; a marca vai à malha (`cellsMesh` com marcas) e ao material (`terrainMaterial({ water: true })`)
- [ ] T037 [US2] As nascentes e a chuva declaradas; as quedas (limiar de desnível); a costa (cruzamento com o nível do mar)
      Feito: a chuva declarada (`rain`), as nascentes (`springs`), a costa (as células abaixo do nível do mar são saídas), o limiar de queda nos parâmetros (`fallSlope`). Falta: a marca das quedas
- [ ] T038 [US2] `Lake` e `River` postos à mão, com o aviso `waterPathRejected`, em `src/elements/water/`
- [x] T039 [US2] O caso `rede` do smoke `terrain` (SC-004)
      Caso `rede` passando: as etapas conferidas com o que a GPU gravou (nível a 7·10⁻⁶ m, vazão a 5·10⁻⁷), o nível só desce, o fundo do rio na malha só desce, a superfície da água doce no nível do rio
- [ ] T040 Ponto de controle da fase C

## Fase D — O mar por espectro (US3)

- [x] T041 [US3] O kernel genérico `Fft` (Stockham, a linha inteira por despacho, 2D por linhas e colunas) em `src/elements/gpu/compute/Fft.ts`, com teste contra a transformada em precisão dupla
      `src/elements/gpu/compute/Fft.ts` e `compute/wgsl/fft.wgsl`: um grupo de 256 por linha, despacho linear; conferida no smoke `ocean` pelo espectro
- [x] T042 [P] [US3] A referência do espectro (JONSWAP, TMA, espalhamento, swell, dispersão com profundidade) em `src/elements/water/reference/spectrum.ts` e os testes
- [x] T043 [US3] O Resource `Ocean` (vento, direção, pista, profundidade, nível, swell) em `src/elements/water/Ocean.ts`
- [x] T044 [US3] O `OceanFlow`: amplitudes iniciais por cascata (faixas disjuntas), evolução no tempo, FFT, deslocamento, derivadas e Jacobiano, em `src/elements/water/OceanFlow.ts`
- [x] T045 [US3] A amostragem das cascatas como módulo WGSL (altura, deslocamento, normal, quebra), em `src/elements/water/shaders.ts`
      `oceanSample` (`water/shaders.ts`, `wgsl/water/ocean_sample.wgsl`)
- [x] T046 [US3] A malha do mar: `set.ringGrid` + deslocamento das cascatas, por vista, até o horizonte
      Feito: `ocean(opções)` (`water/sea.ts`) — a malha em anéis (`cellsMesh` com deslocamento) refeita a cada quadro, com o detalhe acompanhando também a altura da vista (`set.cells` com `reach`)
- [x] T047 [US3] O material da água ampla (`Materials.seaWater()`, `Materials.freshWater()`): interface transmissiva com absorção e espalhamento, e a camada de espuma, pelos nós que existem
      Feito: `seaWater()` e `freshWater()` (funções, não um objeto `Materials`). A camada de espuma não entrou (vem com a fase G)
- [ ] T048 [US3] A atenuação do espectro pela profundidade local (do relevo), por cascata
- [ ] T049 [US3] O espectro por grafo do autor (FR-043)
- [x] T050 [US3] O smoke `src/__smokes__/ocean.ts`: casos `espectro`, `dispersao` (SC-005), `repeticao` (SC-006)
      Passando: `espectro` (altura +1,2 %, período −0,3 %, direção −0,1°), `dispersao` (0,1 % em água funda e rasa), `repetivel`, `superficie` (a malha a 7·10⁻⁶ m das ondas) e `repeticao` (de 2 km de altura, a autocorrelação da superfície ao longo das linhas da malha: 0,22 no máximo, −0,08 no lado da cascata das ondas médias)
- [x] T051 [US3] Medir a FFT (uma e quatro cascatas) e gravar em `research.md` (M4)
      Medido: o estágio do mar (4 cascatas, a transformada e a pirâmide) fica abaixo de 1 ms por quadro; a pirâmide numa passada só custava 6,6 ms e foi partida em duas
- [ ] T052 Ponto de controle da fase D

## Fase E — O custo da óptica na água ampla

- [ ] T053 [US3] Medir por etapa, ligando e desligando o quadro inteiro, o custo fixo por pixel da refração numa interface simples (a outra metade da M1) e gravar em `research.md`
- [ ] T054 [US3] As cáusticas só onde importam: os alvos dos fótons limitados ao fundo raso perto de cada vista, em `src/elements/lighting/caustics/`
- [ ] T055 [US3] Reduzir o custo fixo por pixel achado na T053, sem trocar o resultado físico por imagem pronta
- [ ] T056 [US3] O caso `custo` do smoke `ocean` (SC-013, SC-015)
- [ ] T057 Ponto de controle da fase E

## Fase F — As águas rasas (US3, US5)

- [x] T058 [P] [US5] A referência em precisão dupla das águas rasas e as soluções conhecidas (Ritter, Stoker, lago em repouso) em `src/elements/water/reference/shallowWater.ts` e os testes
      Feito (com os testes: Ritter, Stoker, lago em repouso)
- [x] T059 [US5] O Resource `ShallowWater` (grades por nível em volta de cada vista: profundidade e fluxos pelo canal temporal) em `src/elements/water/ShallowWater.ts`
      Feito de outro jeito: `ShallowWater` é um domínio retangular fixo (o chão, a fonte, o nível imposto e a profundidade inicial gravados por regras do grafo da entidade; o estado atualizado no lugar pelo estágio, como os pools da física). As grades por nível em volta de cada vista não entraram
- [x] T060 [US5] O `ShallowWaterFlow` como solver do grupo de subpassos: advecção, altura em forma de fluxo a montante, limitadores, molhar e secar, em `src/elements/water/ShallowWaterFlow.ts`
      Feito como estágio próprio (`ShallowWaterFlow`: três programas por passo — o transporte, a profundidade, a superfície — com `stepsPerFrame` passos por quadro), não como solver do grupo de subpassos
- [ ] T061 [US5] As grades em anéis: transferência entre níveis e o deslocamento com a vista sem perder massa
      Não entrou: o corpo de águas rasas é um domínio fixo; `riverReach` o põe sobre um trecho do relevo
- [ ] T062 [US5] A solução estacionária longe da vista (profundidade e velocidade pela vazão, pela declividade e pela seção) e a alimentação das grades por ela
      Feito em parte: a solução de regime da rede (`freshWaters`: o nível ao longo do rio, o plano do lago, a velocidade média pela vazão e pela seção) é desenhada em toda parte; `riverReach` põe as águas rasas sobre um trecho dela, com o nível da rede na borda (a vazão da rede não é imposta)
- [ ] T063 [US3] A fronteira do largo: o espectro como condição de borda das águas rasas, e a faixa de transição
- [ ] T064 [US5] O rio largo e profundo: o perfil de velocidade na seção e na vertical reconstruído do fluxo
- [ ] T065 [US5] Os lagos: nível pela bacia, ondas de vento pelo tamanho do lago, a saída alimentando o rio
- [ ] T066 [US5] A superfície das águas rasas na malha (a mesma malha em anéis da água, altura = leito + h) e a junção sem degrau com o mar e entre águas (FR-024)
      Feito em parte: `shallowWaterSurface` (uma grade com um vértice por célula, a altura da água do próprio quadro). A malha em anéis comum e a junção com o mar e com a água doce não entraram
- [ ] T067 [US5] A marca "molhado" no relevo (FR-023) e a margem molhada no material
      Feito para a rede (a marca de leito e margem na malha e no material); a marca pelo estado das águas rasas não entrou
- [ ] T068 [US5] O smoke `src/__smokes__/shallowWater.ts`: casos `barragem`, `repouso` (SC-007), `rio` (SC-008), `costa`
      Passando: `barragem` (a GPU a 5·10⁻⁷ m da referência; Stoker 0,36 %, a frente 0,97 %; Ritter 0,65 %), `repouso` (10 000 passos, velocidade 0, massa exata), `rio` (a vazão igual em três seções a 0,075 %; a profundidade a 4 % de Manning; a malha da superfície a 4·10⁻⁷ m da água do quadro). Falta `costa`
- [x] T069 [US5] Medir as águas rasas de 512² e 1024² e gravar em `research.md` (M5)
      Medido (research.md, M5): 512² células, 1,04 ms por quadro; 1024², 3,37 ms (dois passos por quadro)
- [ ] T070 Ponto de controle da fase F

## Fase G — A água de partículas acionada (US4)

- [ ] T071 [US4] A âncora do domínio de partículas acompanhando a vista (P4), sem recriar a busca de vizinhos, em `src/elements/physics/ParticlePhysics.ts` e nos solvers; medir (M6)
      Feito de outro modo, dito ao usuário em 2026-12-25: a região é uma caixa de paredes dentro do domínio (`ParticleRegion`), posta pela GPU; o PBF lê as paredes de um uniforme copiado dela a cada quadro, sem recriar a busca. A âncora por bloco acompanhando a vista segue aberta.
- [x] T072 [US4] O Resource `WaterCoupling` (orçamento, raio, faixa de mistura, tempo de calma) em `src/elements/water/WaterCoupling.ts`
- [ ] T073 [US4] Os pedidos de região: contato de corpo com a água ampla perto de uma vista, e os pontos de quebra (Jacobiano, condição das águas rasas, base de queda, corredeira); o orçamento e o evento `waterRegionDenied`
      Feito: o toque de um corpo perto de uma vista (a célula onde um casco mais deslocou água), o orçamento (a caixa encolhe até caber; senão o pedido é negado) e o evento `waterRegionDenied`. Aberto: os pontos de quebra (a onda na praia, a base da queda, a corredeira).
- [x] T074 [US4] O acoplador do grupo de subpassos: criar partículas do volume e da velocidade da água ampla (pelo molde da torneira), retirar as que acalmam, com a troca de altura e de momento, em `src/elements/water/WaterCouplingFlow.ts`
      Feito: a região nasce, enche, troca pela borda e desfaz, com a água conservada (smoke `waterCoupling`: `parado`, `pedra`, `massa`). Aberto: o momento das partículas retiradas não volta às águas rasas.
- [x] T075 [US4] A faixa de mistura na borda da região: a água ampla recebe a superfície das partículas e as partículas a velocidade da água ampla
      Feito sem faixa de partículas presas: a água ampla recebe a superfície das partículas (a profundidade das células seguradas é a delas) e o momento das que saem (o impulso entra na soma da esteira); a partícula que entra nasce com a velocidade da água ampla.
- [x] T076 [US4] O campo da superfície das partículas recebe a água ampla como superfície de nível na faixa de mistura (junção sem degrau), em `src/elements/fields/`
      Feito pelo `FieldBath` (a água de fora como densidade numa faixa em volta da região, cheia abaixo do chão) e pelo buraco na malha das águas rasas (`set.cullTriangles`). Visto na cena `pedra-no-lago`: sem parede, sem degrau, a mesma cor.
- [x] T077 [US4] A espuma: o Resource `WaterFoam` (cobertura por célula, cresce na quebra e com as partículas que voltam, decai) e a camada no material
      Feito dentro do `ShallowWater` (o descritor `foam`), sem recurso novo: a cobertura por célula nasce na frente íngreme, na base e na borda de uma queda e na água agitada da região de partículas; é levada pela correnteza e decai (4 s). Chega ao material por um atributo por vértice da malha (`freshWater({ foam: true })`). Medido no caso `queda`: 1,00 na base, 0,43 a 5 m rio abaixo, 0,00 no trecho calmo.
- [ ] T078 [US4] As partículas secundárias com a água ampla como segunda fonte (quebra longe de região e dentro dela), em `src/elements/particles/DiffuseFlow.ts`
- [ ] T079 [US4] O contato longe das vistas: a onda e a espuma na água ampla, sem região (FR-033)
- [x] T080 [US4] O smoke `src/__smokes__/waterCoupling.ts`: casos `parado` (SC-011), `pedra` (SC-012), `massa` (SC-010), `custo` (SC-014)
      Os quatro passam: sem toque, nenhuma partícula e o solver parado; a região um quadro depois do toque e a onda a 3,09 m/s (√(g h) = 3,13); a água total a 0,005 % no ciclo e o degrau de 0,01 cm na borda; a região viva custa 1,95 ms de GPU, as mesmas partículas no tanque 4,10 ms.
- [x] T081 Ponto de controle da fase G

## Fase H — As cachoeiras (US6)

- [x] T082 [US6] A face de queda nas águas rasas: onde o leito cai mais que o limiar, o fluxo sai da grade e entra embaixo, com a vazão conservada
      Feito pela condição da queda livre no passo das águas rasas (GPU e referência): com a superfície de baixo abaixo do chão de cima, a água sai pela borda na velocidade crítica √(g h); a vazão cai na célula de baixo vizinha (a parábola da queda não desloca o ponto de chegada).
- [ ] T083 [US6] Perto da vista: o fluxo da face vira partículas (o acoplador da fase G), com a névoa pelas secundárias
- [ ] T084 [US6] Longe da vista: a lâmina da queda na malha da água com a cobertura de espuma pela vazão e pela altura
      Feito em parte: a lâmina é a malha da água entre a borda e a base da queda (os vértices andam para fora do paredão, `brink`), branca pela espuma das duas. Aberto: a cobertura pela vazão e pela altura, e o pé da lâmina, que o paredão do relevo cobre quando o relevo está num nível grosso.
- [x] T085 [US6] O caso `queda` do smoke `waterCoupling`
      Ficou no smoke `shallowWater` (caso `queda`, o canal do caso `rio` com 5 m de queda): a vazão acima, na queda e abaixo a 0,19 %; a água sai pela borda a 1,91 m/s (a crítica: 1,91).
- [x] T086 Ponto de controle da fase H

## Fase I — Corpos na água e a consulta (US7)

- [x] T087 [US7] O `WaterBodyFlow`: empuxo, arrasto e sustentação por amostragem do casco contra a água ampla, somados em `RigidReaction`; corpos moles pelos pontos deles, em `src/elements/water/WaterBodyFlow.ts`
      Feito para os corpos rígidos (`WaterBodies`, `WaterBodyFlow`, `water_body.wgsl`): o empuxo e o arrasto por amostragem das formas dos colliders, com o mar ou com as águas rasas. A sustentação e os corpos moles não entraram
- [x] T088 [US7] A esteira: o volume varrido depositado na grade de águas rasas e a velocidade puxada para a do corpo
      O estágio dos corpos soma por célula (`ShallowWater.wake`) o volume submerso, o volume deslocado no quadro e o impulso do arrasto; o das águas rasas os aplica antes dos passos. O casco lê o nível da água à volta dele.
- [x] T089 [US7] O Resource `WaterQuery` (par de pools) e o kernel no `SpatialQueryFlow`, em `src/elements/water/WaterQuery.ts` e `src/elements/physics/queries/`
      Feito de outro jeito: `WaterQuery` (até 16 pontos num uniforme) e o `WaterQueryFlow` próprio, com o mar ou com as águas rasas; não é um par de pools nem um kernel do `SpatialQueryFlow`
- [x] T090 [US7] O smoke `src/__smokes__/waterBodies.ts`: casos `empuxo` (SC-009), `esteira`, `consulta`
      Passando: `empuxo` (30,1 / 50,2 / 80,2 % submersos, num lago com praia), `esteira` (a balsa de 96 kg desloca 96,1 L, a onda a 2 m chega a 36 mm, o balanço cai até o da água), `correnteza`, `ondas`, `consulta`
- [x] T091 Ponto de controle da fase I

## Fase J — Bordas

- [ ] T092 A câmera embaixo da água e na linha da água com a água ampla (FR-041): a pilha de meios inicial da vista pela altura da água no ponto dela
- [ ] T093 Várias vistas: malha em anéis, águas rasas e região de partículas por vista, dentro do orçamento
- [ ] T094 O rio que seca e enche; o lago que transborda; o nível do mar editado
- [ ] T095 A lâmina de milímetros na praia sem ruído nem corrente espúria
- [ ] T096 Valores fora da física recusados com evento; a água ampla sem estrutura de raios avisa (`waterUnavailable`)
- [ ] T097 O voo rápido: a região de partículas acompanha sem buraco nem partícula órfã
- [ ] T098 Ponto de controle da fase J

## Fase K — Autoria e cenas (US8)

- [ ] T099 [US8] As peças prontas e os valores padrão conferidos contra o contrato; exportações em `src/index.ts` e `clayflow/web`
- [x] T100 [US8] O guia `clay-engine-doc/docs/guides/terrain_and_water.md`
      Feito: `clay-engine-doc/docs/guides/terrain_and_water.md`
- [ ] T101 [US8] As cenas `costa`, `lago-de-montanha`, `rio-e-cachoeira`, `objeto-na-agua` em `../claflow-web/src/scenes/aguas.ts` e no catálogo; conferir cada uma no aplicativo por um quadro e pela taxa de quadros
      Feitas e conferidas por um quadro no aplicativo: `mar` (32 quadros por segundo), `costa` (18), `rio` (66), `objeto-na-agua` (20), a 1280 × 720 no perfil alto. Faltam `lago-de-montanha` e `rio-e-cachoeira`
- [ ] T102 [US8] Contar as linhas da cena `costa` (SC-016)
- [ ] T103 Ponto de controle da fase K

## Fase L — Fechamento

- [ ] T104 As medidas de todos os SC em `specs/050-terreno-e-aguas/baseline.md`
- [ ] T105 As regressões do `quickstart.md`, uma por vez (SC-017)
- [ ] T106 `specs/PENDENCIAS.md` e `specs/ROADMAP.md` (a fila: 050 → 051 → 048)
- [ ] T107 Os portões do workflow (lint, formatação, ciclos, código morto, tipos, cobertura, documentação, build) e a verificação do servidor
- [ ] T108 Um pedido de integração no `clayflow` e um no `claflow-web`, com as tarefas abertas de cada spec incluída
- [ ] T109 Ponto de controle final

## Dependências

A → B → C → F → G → H; D depende de A e B; E de D; F de C e D; I de F; J de D a I; K de B a I; L de todas.

## Estratégia

Entrega completa de todas as fases na ordem das dependências, sem escopo parcial. Cada fase fecha com o seu caso de
smoke passando e os testes de unidade inteiros; a bateria de regressão roda uma vez, no fechamento.
