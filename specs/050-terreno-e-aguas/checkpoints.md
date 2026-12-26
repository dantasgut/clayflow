# Pontos de controle: terreno procedural e águas em grande escala (050)

## 2026-12-24 — Spec, pesquisa, plano e tarefas

- **Feito**: `spec.md` (8 histórias, FR-001 a FR-047, SC-001 a SC-017), `research.md`, `plan.md` (fases A a L),
  `data-model.md`, `contracts/terreno-e-aguas.md`, `quickstart.md`, `tasks.md` (T001 a T109).
- **Lido**: as referências (por agente, com a marca do que abriu e do que veio de segunda mão) e os pontos de integração
  no código.
- **Medido** (M4 Max, 1280 × 720): a água cobrindo a tela custa 37 ms por quadro contra 10 ms da cena seca no perfil
  baixo (58 ms no alto); metade do acréscimo são as cáusticas, a outra metade é custo fixo por pixel da refração. O
  reajuste de 1 milhão de triângulos de topologia fixa nos raios custa 0,87 ms por quadro.
- **Decidido**: o relevo é dado em páginas por níveis, gerado pelo Grafo de Geometria; a malha do terreno e a do mar são
  malhas de grafo em anéis de contagem fixa (entram nos raios por reajuste); a onda na costa, os lagos e os rios perto
  da vista são águas rasas; a região de partículas é o domínio que existe, aberto e do tamanho do mundo, com a âncora
  acompanhando a vista.
- **Aval do usuário** (2026-12-24, "Ok"): as peças novas e as medidas. Das quatro relatadas, duas saíram depois da M2 —
  a primitiva campo de altura nos raios e a extensão da malha adaptativa; ficam o campo em grade no grafo (P1) e a
  âncora das partículas (P4).
- **Decisões minhas, sem pergunta**: uma spec só; domínio de 16 km; relevo por altura, sem cavernas; a região de
  partículas com os solvers que existem.
- **Risco aberto**: o SC-013 (a costa sem contato dentro do quadro de 60 Hz) não fecha com a óptica como está; a fase E
  trata disso.
- **A seguir**: fase A (o campo em grade no grafo).

## 2026-12-24 — Fase A: o campo em grade no Grafo de Geometria

- **Feito**: o domínio `cell` no layout de atributos; o tipo de conjunto `CELLS` (as células e o registro da grade);
  `nodes.set.cells`; a regra por célula pelo nó que já guarda atributos (`storeAttribute(…, 'cell', 'cells')`);
  `cellNeighbor` (a leitura da vizinha, com a borda repetida); a repetição (`cellsRepeatBegin`/`cellsRepeatEnd`, com
  teto de voltas por quadro); a ordem de gravação do plano com trechos repetidos (`scheduleOf`); a referência em
  precisão dupla; a serialização; o guia.
- **Como ficou**: nenhum nó novo para a regra — a célula é mais um domínio de atributo. A leitura da vizinha é um ponto
  vinculável por atributo, trocado no programa do nó pela leitura do buffer de entrada do layout (o nó lê um buffer e
  grava em outro, então todas as células veem o mesmo estado). A repetição é do plano do grafo: o nó que fecha diz as
  voltas e leva o resultado de cada uma ao buffer do nó que abre.
- **Medido**: caso `grade` — 33 × 33 células, a média com as quatro vizinhas 50 vezes: erro 7,35·10⁻⁶ contra a
  referência; com teto de 7 voltas por quadro, o mesmo resultado, em 8 quadros. Casos `atributo` e `consulta` do grafo
  seguem passando (a gravação do grafo mudou). 3 164 testes de unidade.
- **Decidido**: a repetição tem número fixo de voltas (sem "até convergir"): nenhum requisito pede, e os algoritmos da
  fase C têm número de passadas conhecido. Repetição dentro de repetição é recusada na montagem.
- **Mudou de lugar**: a saída em páginas (T008) é feita com as páginas do relevo (T014), de que depende.
- **A seguir**: fase B (o relevo): o Resource `Terrain`, as páginas por níveis, a malha em anéis.

## 2026-12-26 — Fase B (o relevo) quase toda, e o mar por espectro da fase D

Ordem do usuário (2026-12-25): seguir até concluir a 050, sem parar para relatar a cada fase.

- **O relevo** (`terrain(options)`): um grafo de geometria — a vista numa regra (`nodes.view.position`), o campo em grade
  de vários níveis em volta dela (`set.cells` com `levels`: o nível l com a célula dobrada l vezes, preso à grade
  dele), a altura por camadas de ruído filtradas pelo lado da célula do nível, e a malha em anéis de contagem fixa
  (`cellsMesh`). Não há Resource de terreno nem estágio de terreno: o grafo que lê a vista roda no estágio dos grafos
  tardios, de novo quando a câmera ou o dono se movem, e cada nível só é refeito quando muda de lugar.
- **Medido** (smoke `terrain`): 11 níveis de 256², 10 cm sob a vista, 26,2 km de lado, 1 114 112 triângulos fixos; num
  voo a 83 m/s, nenhuma aresta aberta e relógio de 9,8 ms por quadro (o grafo 0,56 ms). A mesma semente dá a mesma
  malha bit a bit, também com o dono a 10⁶ m. O colisor a menos de 2 mm da malha desenhada em 12 pontos (níveis 0 a 4,
  transições e encosta); uma esfera pousa a 2,8 mm. Raios de outro grafo acertam a malha a 0,3 mm, também no quadro em
  que a câmera anda. Com o sol a 12°, 14,7 % do chão à vista fica na sombra dos morros.
- **Colisor**: um modo a mais do colisor de superfície (níveis de altura). O grafo grava os níveis num descritor do
  colisor e o estágio dos colisores os leva ao campo antes da física do quadro seguinte, como já faz o colisor de malha
  de grafo. Tentei gravar o campo direto do grafo: a física roda antes dos grafos tardios no quadro, e a sequência
  pedida virava ciclo na ordem do quadro — desfeito.
- **Estrutura de raios**: três defeitos corrigidos — a geometria do grafo que lê a vista era tratada como a de um grafo
  comum (construída antes de ele gravar); a construção dependia do único quadro em que a marca de gravação vale (com
  os programas ainda compilando, nunca acontecia); e nas rodadas a mesma hierarquia era refeita em todos os níveis.
- **Engano meu, registrado**: passei várias rodadas achando que o terreno não recebia sombra. O bloco do meu experimento
  escondia a própria sombra (o sol e a câmera quase na mesma direção); o agente que pus a investigar mostrou isso com o
  sol de lado. Depois achei que os raios erravam o terreno: a medida contava como erro os raios que caíam exatamente
  em arestas da malha.
- **O mar** (`Ocean`, `OceanFlow`): o espectro de vento (JONSWAP com o fator de profundidade e o espalhamento em
  direção), 4 cascatas de 256² com faixas de onda disjuntas, a transformada de Fourier como kernel genérico (`Fft`).
  Smoke `ocean`: altura significativa +1,2 %, período de pico −0,3 %, direção −0,1°; velocidade de fase a 0,1 % em água
  funda e em água rasa; repetível bit a bit (SC-005).
- **Referências em precisão dupla**: águas rasas (o esquema escolhido conserva massa e momento: Ritter e Stoker abaixo de
  3 %, lago em repouso exato), espectro, transformada, rede de água.
- **Defeito aberto, do motor**: com o plano distante da câmera a dezenas de quilômetros, a profundidade do mapa de
  sombra virtual perde resolução perto da câmera (passo de 2,4 a 4,8 mm contra um viés de 1 texel de 0,5 a 3,9 mm) e
  aparece ruído de sombra no chão junto dela. A corrigir nesta spec (o terreno pede esse alcance).
- **A seguir**: a malha do mar e o material da água; a edição do relevo sem quadro longo; a rede de água (fase C).

## 2026-12-26 (noite) — O mar desenhado, a hierarquia de raios e a costa medida

- **A superfície do mar**: `ocean(options)` (o `Ocean` com a malha em anéis em volta da vista, refeita a cada quadro com
  a altura e o deslocamento horizontal das ondas) e `seaWater()` (a interface, a absorção, o espalhamento, a normal das
  ondas por pixel e a rugosidade das ondas que o pixel não representa). Caso `superficie`: a malha a 2·10⁻⁷ m das ondas
  lidas de volta.
- **Engano meu, registrado**: a primeira medida do mar deu 488 ms por quadro e eu escrevi que era o custo da óptica. Não
  era. O mar quase liso ficava mais lento ainda (655 ms): a hierarquia de raios ordenava as primitivas com 10 bits por
  eixo na caixa da malha, e numa caixa de 30 km por 2 m os triângulos de perto da câmera caíam todos nas mesmas células.
  Com os bits distribuídos pelos lados da caixa: 24 ms. Vale também para o terreno.
- **Mais três correções no motor, achadas pelo mar**: o raio vertical sobre um vértice perdia a caixa (0 × ∞; `terrain`
  `raios` agora 81 de 81); a normal por pixel cujo reflexo cairia atrás da face geométrica perdia o caminho e o pixel
  saía preto (agora é inclinada até o reflexo sair rente à face, no motor e na referência da CPU); a interface áspera
  sorteava uma microfaceta só, e de raspão o Fresnel dela vai de 0,1 a 1 — grão forte; agora cada lobo escolhe entre 8
  candidatas (a mesma esperança; os casos `rough`, `rough-source`, `relief`, `ripple`, `glint` e `sphere` do smoke
  `refraction` passam contra a referência).
- **A costa medida** (caso `custo`: relevo, mar e céu a 1280 × 720, câmera andando; vão da GPU): 41,7 ms no perfil
  alto; 30 ms no médio e no baixo. Sem a óptica da água a cena custa 13,8 ms; a refração e o reflexo traçados somam
  18 ms, o espalhamento do meio 11 ms, as cáusticas 4 ms. **O SC-013 não fecha** com isso; volta no fechamento, com a
  cena inteira (rios e águas rasas).
- **O detalhe pela altura** (`set.cells` com `reach`): no mar a célula dobra a cada vez que a altura da vista dobra. No
  relevo ainda não: a altura que conta é a da vista sobre o chão, e o campo ainda não a conhece.
- **SC-006 em aberto**: de 2 km de altura a faixa de ondas que se vê (6 a 64 m) vem de uma cascata que se repete a cada
  419 m. Com 256 ondas por lado nenhuma escolha de lados evita isso; a saída é somar a mesma cascata espelhada no eixo do
  vento (o mesmo espectro, outra rede de repetição).
- **Grão restante na água** (a costa, um quadro, câmera andando): 0,46 % dos pixels mais de 40 % abaixo dos vizinhos
  (0,19 % sem as cáusticas).
- **A seguir**: a rede de água (fase C) e as águas rasas (fase F).

## 2026-12-27 — Fase C: a rede de água e a erosão; a água doce; o ruído do mar

- **A rede de água na GPU** (`waterNetwork(relevo, opções)`): um grafo de geometria sobre um campo em grade fixo (o
  domínio: 512² células em 16 km por padrão) com as regras por célula em repetições — o enchimento das depressões
  (Planchon & Darboux), o receptor pelo maior declive, a vazão acumulada, o perfil de equilíbrio dos rios (a lei da
  potência do rio em regime), o relevo escavado até ele, o talude das encostas, e de novo o enchimento e a vazão sobre o
  chão escavado. Com teto de passadas por quadro (96): o cálculo se espalha por alguns segundos sem quadro longo. O
  resultado vai para o `WaterNetwork` (um campo por célula: chão escavado, nível, vazão, receptor, relevo de antes).
- **O relevo lê a rede** (`terrain({ water })`): a altura é a regra do relevo menos o que a água escavou (interpolado
  da grade do domínio) e, nos rios, o leito — o rio é a curva que passa pelos meios dos caminhos entre as células, com a
  largura e a profundidade pela vazão, e o fundo só desce. A marca de leito e margem vai pela malha até o material.
- **A água doce** (`freshWaters`, `freshWater`): a superfície dos rios e dos lagos da rede como malha em anéis (a
  solução de regime: o nível ao longo do rio, o plano do lago). É o que se vê de longe; as águas rasas a refinam perto.
- **Medido** (caso `rede`, domínio de 96²): o nível da água a 7·10⁻⁶ m do enchimento do chão que a GPU gravou, a vazão a
  5·10⁻⁷, nenhuma encosta além do talude; a água que sai do domínio é a chuva de todo ele; o nível só desce ao longo dos
  receptores; o fundo do rio na malha desenhada só desce e tem a profundidade da vazão; a superfície da água doce a
  2·10⁻⁶ m do nível do rio. Contra a referência inteira em precisão dupla, 80 % das células a menos de 5 cm: no plano
  de um lago duas vizinhas têm o mesmo declive, o arredondamento decide o receptor e a árvore dos rios muda ali.
- **No motor**: o estágio dos grafos anuncia o que um nó de saída grava fora do alvo do grafo, e refaz (com todos os
  níveis do campo) o grafo que o consulta; a posse de um descritor vale para o recurso que a entidade tem (um grafo sem
  geometria de saída não derruba o estágio).
- **Engano meu**: marquei a rede como calculada escrevendo num dado da entidade dela — isso fazia o grafo da rede
  recomeçar, sem fim, e o relevo lia a rede pela metade. O primeiro teste passou por sorte (a câmera andava e refazia
  os níveis). A marca agora vai no próprio campo, gravada pela GPU.
- **O ruído do mar** (apontado pelo usuário): os pontos escuros vinham em blocos de 2 × 2 e faltava neles só o reflexo.
  Duas causas: a origem do raio refletido era afastada 2·10⁻⁴ × a coordenada ao longo do raio (a 500 m, metros: o raio
  rasante nascia debaixo da onda seguinte), e na segunda interface a roleta escolhia a transmissão e o reflexo sumia
  inteiro. Pixels mais de 40 % abaixo dos vizinhos: 0,46 % → 0,03 %. Sobra um grão de 1,3 % entre dois quadros com tudo
  parado, igual com e sem cáusticas, espalhamento e rugosidade — causa ainda não achada.
- **Aberto da fase C**: as nascentes pontuais, a marca das quedas, `Lake` e `River` postos à mão (T038), a deposição
  de sedimento; pontos brancos soltos em volta do rio na imagem do caso `rede`.

## 2026-12-27 (manhã) — As águas rasas, os corpos na água e as cenas no aplicativo

- **As águas rasas na GPU** (`shallowWater(opções, regras)`): o esquema da referência em precisão dupla, em três
  programas por passo. O chão, a fonte de água, o nível imposto e a profundidade inicial são regras do grafo da
  entidade. Smoke `shallowWater`: o rompimento de barragem a 5·10⁻⁷ m da referência, a 0,36 % de Stoker (a frente a
  0,97 %) e a 0,65 % de Ritter; o lago com ilhas parado depois de 10 000 passos, com a massa exata; o rio num canal com
  a mesma vazão em três seções (0,075 %), igual à da fonte, e a profundidade a 4 % do escoamento uniforme de Manning. A
  malha da superfície sai com a água do próprio quadro (4·10⁻⁷ m): o grafo que lê a água roda depois do estágio dela.
- **Corpos rígidos na água** (`WaterBodies`): o empuxo e o arrasto de cada forma de collider, somados na reação dos
  corpos que os fluidos de partículas já usam. Smoke `waterBodies`: as caixas de densidade 0,3, 0,5 e 0,8 da água
  assentam com 29,9 %, 49,9 % e 79,8 % submersos; a mais densa afunda; no canal, a caixa segue a correnteza (fica atrás
  quando ela acelera, à frente quando freia; 1,8 % no fim); a balsa no mar sobe e desce com as ondas.
- **Dois enganos meus**: amostrei a forma dentro da caixa da tabela de colisão, que é a da esfera envolvente — o cubo
  saía com 9 % de volume a mais e a balsa chata com 40 % a menos (a caixa de densidade 0,8 afundava); agora a grade de
  amostras é a do referencial da forma. E li como defeito do arrasto os 10 % que a caixa ficava atrás da correnteza:
  era o amortecimento linear padrão do corpo rígido (0,1 por segundo).
- **As cenas no aplicativo** (`claflow-web`, ramo local `feature/050-terreno-e-aguas`): `mar`, `costa`, `rio` e
  `objeto-na-agua`, cada uma conferida por um quadro. A 1280 × 720 no perfil alto, sem janela: 32, 18, 66 e 20 quadros
  por segundo — a costa e o mar com corpos estão longe dos 60 (o SC-013 segue aberto).
- **Portões rodados sobre o ramo**: lint (0 erros), formatação, ciclos de importação, código morto, documentação e a
  construção da biblioteca passam; 3 194 testes de unidade passam. A cobertura e a bateria de regressões ficam para o
  fechamento.
- **O que falta da spec**: a água de partículas acionada (fase G), as cachoeiras (H), a esteira e a consulta da água
  (I), as bordas (J), o guia e as cenas do lago e da cachoeira (K), o fechamento (L); e, do que já entrou, a repetição
  do mar visto de cima (SC-006), o custo da costa (SC-013), a onda na costa, as águas rasas em volta da vista
  alimentadas pela rede, as nascentes pontuais, as quedas, `Lake` e `River` postos à mão, a edição do relevo sem quadro
  longo, a sombra com o plano distante da câmera a dezenas de quilômetros.

## 2026-12-27 (noite) — O mar sem repetição, o trecho de rio, a consulta, as regressões e os portões

- **O mar** agora é lido com uma mistura de três grades deslocadas por triângulo (não se repete: de 2 km de altura a
  autocorrelação da superfície no lado da cascata das ondas médias é −0,08) e no nível de uma pirâmide de médias de cada
  cascata, calculada a cada quadro (as ondas menores que o pixel saem da normal e entram na rugosidade). A pirâmide numa
  passada só custava 6,6 ms (uma invocação somava 65 536 amostras); em duas passadas curtas ela some da lista.
- **O trecho de rio do relevo em águas rasas** (`riverReach`): o chão do terreno com o leito, a água no nível da rede, o
  nível imposto na borda. No caso `rede`: 0,77 m de água no leito, a superfície no nível da rede, 0,94 m/s rio abaixo.
- **A consulta da água** (`WaterQuery`), as **nascentes** da rede, o aviso `waterUnavailable`, a medida M5 (águas rasas
  de 512²: 1,04 ms por quadro; de 1024²: 3,37 ms).
- **Regressões** (um smoke por vez): passam `rayScene`, `spatialQueries`, `meshCollider`, `parametricSurfaces`,
  `caustics`, `nodeGraphs`, `transforms`, `render`, `views`, `farOrigin`, `integration`, `rigidContacts`, `stacking`,
  `coupling`, `joints`, `particles`, `particleEffects`, `softSurface`, `fluidSurface`, `sky`, `lighting`, 14 casos do
  `refraction`, os 12 casos do `fluidField` (um por vez: o smoke inteiro passa dos 20 minutos do prazo) e 7 casos do
  `globalIllumination` (`furnace`, `dark`, `leak`, `stability`, `moving`, `response`, `budget`; os casos contra o
  traçador da CPU não rodaram: o smoke inteiro passou dos 20 minutos).
- **Uma regressão minha, achada pela bateria**: a ordenação nova da hierarquia de raios também era usada pela árvore dos
  pares da colisão; a ordem das formas mudou a ordem em que o solver via os contatos, e a bacia do `meshCollider`
  assentava a −3,7 mm (o limite é 3). A colisão voltou à ordem de sempre; a nova fica só na estrutura de raios.
- **Não passa**: o caso `timing` do `fog` — a névoa a 4,31 % do quadro de medida contra 4,2 % (6,18 % logo depois de
  outros smokes pesados). Não mexi na névoa; a medida já constava como instável nas pendências.
- **Portões**: lint (0 erros), formatação, ciclos, código morto, tipos, 3 194 testes com cobertura, documentação e a
  construção da biblioteca passam.

## 2026-12-25 — A esteira dos corpos nas águas rasas (fase I fechada)

- **O que entrou**: o corpo que entra, sai ou anda na água rasa mexe nela. O estágio dos corpos soma por célula o volume
  submerso, o volume deslocado no quadro e o impulso do arrasto (`ShallowWater.wake`, em ponto fixo); o estágio das
  águas rasas os aplica uma vez por quadro, antes dos passos. Os corpos leem a água do quadro anterior (a física vem
  antes das águas rasas no quadro).
- **Medidas** (caso `esteira`, uma balsa de 96 kg solta de 60 cm num lago com praia): a onda a 2 m chega a 36 mm; em
  repouso a coluna de água do lago tem 96,1 L a mais (o peso da balsa em água) e a balsa fica 49,8 % submersa; o
  balanço dela cai até o da água do lago (5 mm aos 18 s, 2,8 mm aos 63 s). O custo do passo das águas rasas de 512²
  foi de 1,04 para 1,24 ms por quadro.
- **O que deu errado no caminho, e por quê**:
  - A água deslocada posta na célula em que o casco mede o nível fecha uma volta de ganho 1 (o casco se levanta com a
    própria água). Posta só na borda do casco, a onda voltava para baixo dele um quarto de período depois e empurrava
    a balsa a favor do movimento. Ficou: o volume na célula do casco, o nível lido na primeira célula além da borda.
  - A velocidade que o corpo traz do solver tem a gravidade do passo e ainda não tem o empuxo: o corpo parado parecia
    descer, o arrasto o segurava 0,4 % acima do equilíbrio e a esteira somava 6 L que ele não deslocou. O arrasto e a
    esteira usam agora o que o corpo andou no último passo (`step_shift`).
  - O empuxo do começo do quadro chega um quadro atrasado; o do fim do quadro (com o que a parcela vai afundar) tirou
    a troca crescente de energia entre o casco e a água.
  - Tentei a célula coberta como escoamento sob pressão (a fenda de Preissmann). Não fechou: a carga de pressão debaixo
    do casco não serve de linha da água para contar o volume deslocado, e o lago ganhava água. Desfeito.
- **O caso `empuxo` mudou de cena**: era um tanque fechado sem atrito, onde a onda que as caixas agora fazem nunca
  morria. É um lago com praia, e a fração submersa é a média de 4 s (30,1 / 50,2 / 80,2 %).
- **Corpos que já estão na água quando ela é posta** não levantam onda: o volume deles é adotado no primeiro quadro.

## 2026-12-25 (noite) — A água de partículas acionada: a região nasce e troca água (fase G em andamento)

- **O que existe**: `particleWater(aguasRasas, opções)` cria o domínio das partículas, o corpo de fluido só com reserva,
  a região (`ParticleRegion`) e o acoplamento (`WaterCoupling`). O `WaterCouplingFlow`, na GPU: acha o toque (a célula
  onde um casco mais deslocou água no quadro, perto de uma vista), põe a região (a maior caixa que o orçamento de
  partículas enche), faz a água dela virar partículas do PBF, troca água pela borda com o volume que o passo das águas
  rasas acumula nas células seguradas (`ShallowWater.held`), e desfaz a região depois do tempo de calma. As paredes do
  PBF passaram a vir de um uniforme do estágio, copiado a cada quadro das paredes da região.
- **Medido** (smoke `waterCoupling`): sem toque, nenhuma região e nenhuma partícula (SC-011); a pedra solta a 5 m da
  câmera aciona a região um quadro depois do toque (SC-012, a primeira metade); 16 381 partículas na caixa de 2 × 2 × 1 m.
- **Defeito aberto, com a causa medida**: o PBF não guarda o volume da coluna. A coluna de 1 m posta em grade afunda
  (a altura de 95 % das partículas vai de 0,90 a 0,70 m em 8 quadros), volta, e assenta com 30 % menos partículas do que
  a grade teria na mesma altura — mais densa embaixo, rala em cima. Como a troca compara a água das partículas (a
  contagem) com o nível de fora, a região exporta 1,1 m³ dos 4 m³ no respingo e fica com a superfície no nível de fora
  mas com menos água. A água total se conserva (a de fora sobe), mas ao desfazer a região a coluna devolvida é 30 % mais
  baixa que a vizinha. Falta: a densidade de repouso do PBF (a soma do núcleo na grade de espaçamento s) ou o nível
  das partículas medido pela superfície delas.
- **Falta da fase G**: o caso `massa` (o ciclo inteiro) e a onda a 20 m; a junção das duas superfícies no desenho
  (T075, T076); a espuma (T077); as secundárias com a água ampla como fonte (T078); o evento do pedido negado.

## 2026-12-25 (fim) — A água de partículas acionada conserva a água e passa a onda (SC-010, SC-011, SC-012)

- **O defeito do volume, resolvido em duas partes**:
  - O PBF cedia sob o peso da coluna porque um subpasso por quadro não leva a pressão ao fundo de 16 camadas. O
    `ParticlePhysics` ganhou `substeps` (o mínimo por passo) e o `particleWater` o calcula da profundidade (um a cada
    2,7 camadas: 6 para 1 m a 6 cm). Com 1, 3 e 6 subpassos a região guardava 70, 81 e 93 % da água.
  - Os 7 % que faltavam eram um erro meu: a partícula encostada nas paredes do lado maior caía, pelo arredondamento, na
    célula vizinha de fora, era retirada e devolvida ali — uma saída contínua pela borda. A célula da partícula agora
    é uma das da região.
- **Medidas** (smoke `waterCoupling`, os três casos passam):
  - `parado`: sem toque, nenhuma região e nenhuma partícula (SC-011).
  - `pedra`: a região nasce um quadro depois do toque; a onda anda 10 m em 196 quadros — 3,06 m/s contra √(g h) =
    3,13 m/s (2 %; SC-012).
  - `massa`: com a região viva e a água assentada, na borda a água de dentro fica a 0,03 cm da de fora (média de meio
    segundo); a água total no ciclo inteiro varia 0,005 % (SC-010); desfeita, zero partículas.
- **A calma** é medida pela velocidade média das partículas (em repouso o PBF treme a 0,06 m/s; o limiar padrão é 0,12).
- **Falta da fase G**: o custo (SC-014), a junção no desenho (T075, T076), a espuma (T077), as secundárias (T078), o
  evento do pedido negado, o momento das partículas retiradas, a âncora por bloco.
- **Depois, no mesmo dia**: sem partículas na região o solver não grava passo nenhum (o estágio do acoplamento lê a
  região da GPU a cada 2 quadros e acorda ou adormece o solver; a água parada custava 3 ms de PBF por quadro, agora
  zero). O pedido negado vira o evento `waterRegionDenied`. Caso `custo` (SC-014): a região viva acrescenta 1,95 ms de
  GPU; as mesmas partículas num tanque com a mesma física custam 4,10 ms.
- **Visto num quadro do aplicativo** (cena `pedra-no-lago`, 1280 × 720, perfil alto): o respingo e a coroa aparecem, e
  a onda segue pelo lago. Três defeitos à vista, todos da junção que ainda não foi feita (T075, T076): a região é um
  quadrado mais escuro (a malha da água do lago continua desenhada por cima da superfície das partículas — duas
  camadas de água); a superfície das partículas é encaroçada ao lado da do lago, lisa; e com a região viva a cena cai
  para 6 a 8 quadros por segundo.

## 2026-12-26 — A junção no desenho: o buraco na malha do lago e a água de fora no campo (T076, em andamento)

- **Buraco na malha do lago**: nó novo `set.cullTriangles` (tira os triângulos com vértice selecionado) e o nó
  `held` das águas rasas; a malha da superfície não cobre mais a região — sumiu o quadrado escuro (duas camadas).
- **A água de fora no campo da superfície** (`FieldBath`, em `elements/fields`): numa faixa de meia célula em volta das
  paredes da região o campo recebe a água do lago como densidade (do chão à superfície), os limites do campo no plano
  passam a ser os da região com a faixa, e a malha e o raio do campo acabam ali. Sumiu a parede lateral.
- **O nível do campo** conservava o volume de todas as partículas do corpo, inclusive a reserva retirada: com 16 mil
  vivas de 20 mil, o nível ia ao mínimo e a superfície inchava (o platô de antes). Agora conta as vivas (na marcação) e
  soma a água de fora que o campo cobre. Vale para qualquer corpo com reserva (a torneira).
- **A troca**: a partícula que entra nasce sobre o topo da coluna, até 2 por quadro numa camada só, em lugares que
  mudam a cada quadro, e só quando o volume acumulado passa de meia camada. Antes nasciam dentro das que estavam ali
  (gotas a 4 m/s sem parar) e, depois, em colunas visíveis.
- **Visto num quadro de perto** (cena `pedra-no-lago`): a superfície das partículas fica no nível do lago, sem parede
  e sem colunas. **Ainda errado**: a água da região e da faixa sai mais clara que a do lago (a mesma aparência, por
  dois caminhos: volume do campo e malha); a região não se desfez em 6,5 s no aplicativo; 6 a 8 quadros por segundo.
- Regressões: `waterCoupling` (4 casos) e `fluidSurface` passam; 3 194 testes de unidade.
- **Depois, no mesmo dia**: a água da região saía clara porque o campo acabava no chão — a face de baixo dele era uma
  interface água–ar rente ao chão, e o raio refletia por dentro. O campo agora segue cheio abaixo do chão na região
  inteira (o raio acha o chão da cena, como na água do lago): a cor das duas águas é a mesma. A calma passou a contar
  passos da física (no aplicativo, a 8 quadros por segundo, a região demorava 11 s para se desfazer): desfaz-se em 2 s.
  O tempo por estágio no aplicativo, com a região viva e sem ela: a refração leva 82 ms dos 125 ms do quadro nos dois
  casos — é o custo da óptica da água ampla (o mesmo da costa, SC-013), não o das partículas (PBF abaixo de 1 ms ali).
- **O nível do campo com a água de fora**: a soma do volume do campo inclui a faixa e o que fica abaixo do chão, com a
  borda dos blocos de fora contada pela metade; somar isso ao alvo deixava o campo sempre 2 % abaixo dele, e o acerto
  levava o nível ao mínimo (0,15) — a superfície das partículas inchava em caroços. Com a água de fora no campo o nível
  fica o de base (0,42). Sem ela (os tanques), segue o acerto pelo volume das partículas vivas.
- **Borrifo, espuma e bolhas da região**: `particleWater({ look })` cria também as partículas secundárias que já
  existiam (`DiffuseParticles` com o corpo da região como origem); `spray: false` as tira.
- Regressões: `waterCoupling` (4 casos), `fluidSurface`, 3 194 testes.

## 2026-12-26 (tarde) — A queda nas águas rasas (fase H, a parte da vazão)

- **A condição da queda livre**: na face em que a superfície de um lado fica abaixo do chão do outro, a água do alto
  sai na velocidade crítica √(g h). Antes o desnível inteiro acelerava a face até o limite e o trecho de cima
  esvaziava. A mesma regra na referência da CPU.
- **Caso `queda`** (smoke `shallowWater`: o canal do caso `rio` com 5 m de queda): a vazão acima, na queda e abaixo
  2,998 / 2,999 / 2,993 m³/s (a fonte: 3); na borda 0,373 m de água a 1,91 m/s (a crítica: 1,91 m/s).
- Regressões: `shallowWater` rio, barragem, repouso; `terrain` rede.
- **Falta da fase H**: de perto, a água da queda em partículas com a névoa (T083 — pede o pedido de região pela
  quebra, T073); de longe, a espuma na lâmina (T084 — pede a espuma, T077).

## 2026-12-26 (noite) — Regressões e portões antes do pedido de integração

- **Uma regressão minha, achada pela bateria**: o estágio do acoplamento escrevia as partículas do PBF entre a torneira e
  o solver — dentro do grupo de subpassos das partículas. Um estágio de fora entre os membros desfaz a intercalação dos
  subpassos: no smoke `coupling` o fluido atravessava o pano (216 partículas) e o cubo mole boiava a 51 % em vez de
  36 %. O acoplamento agora vem antes do grupo inteiro (a torneira depois dele). O caso `torneira` também acusava um
  ciclo na ordem do quadro pelo mesmo motivo.
- **Passam** (um smoke por vez): `waterCoupling`, `waterBodies`, `shallowWater` (barragem, repouso, rio, queda, custo),
  `terrain` (rede), `geometryGraph`, `particleEffects`, `coupling`, `fluidSurface`, `particles`, `softSurface`,
  `rigidContacts`.
- **Portões**: lint (0 erros), formatação, ciclos, código morto, tipos, 3 194 testes com cobertura (89,37 % das linhas),
  documentação, construção da biblioteca.

## 2026-12-27 — A espuma na água ampla, a lâmina da queda, e dois nós meus que duplicavam os que existiam

- **A espuma** (T077): cobertura por célula das águas rasas (descritor `foam`); nasce na frente íngreme, na base e na
  borda de uma queda e na água agitada da região de partículas; a correnteza a leva e ela decai em 4 s. A malha da
  superfície a leva por vértice até o material (`freshWater({ foam: true })`: branca e fosca onde a cobertura é 1).
  No caso `queda`: 1,00 na base, 0,43 a 5 m rio abaixo, 0,00 no trecho calmo de cima.
- **A lâmina da queda**: os vértices da borda e da base andam para fora do paredão (`brink`), e a malha entre eles é a
  lâmina, branca. Queda é o degrau de mais de uma célula e meia (a margem com um fio de água não é).
- **Um erro meu, corrigido**: criei `set.cullTriangles` e `set.markVertices` sem conferir o catálogo; `set.deleteGeometry`
  e os atributos até o material (`storeAttribute`, `meshOutputWith`) já faziam as duas coisas. Os dois nós saíram.
- **A cena `rio` estava errada desde o pedido anterior**: o canal começava seco e leva um minuto para encher; a cena tem
  15 s. O quadro que eu dei como conferido mostrava só a água da cabeceira. O rio começa agora com meio metro de água.
- **Cena nova** `rio-e-cachoeira` (o canal com 5 m de queda). Visto num quadro: o trecho de cima, a borda e a base
  brancas, a espuma descendo o rio e se desfazendo; a lâmina desce 3 m e o pé dela fica atrás do paredão do relevo.

## 2026-12-26 — a fase reprovada e o refazer (ramo `bugfix/050-agua-pendencias`)

O dono do projeto olhou todas as cenas e reprovou a fase: margens em degraus, água de cor chapada e sem fundo, terreno
sem textura, queda como malha pintada, região de partículas como um quadrado, costa sem quebra, mar com grão. A ordem:
refazer as cenas com o que o motor já tem (Grafo de Geometria, materiais por grafo, partículas) e corrigir a
implementação por trás delas.

Feito e medido desde então:

- A placa pintada da queda saiu; a malha das águas rasas não tem face no degrau; a borda da queda pede a região de
  partículas (a água da queda é fluido).
- A margem das águas rasas sem degraus de célula (a folha plana na primeira célula seca, o terreno a corta).
- A luz do sol atravessa a malha de água em linha reta (Fresnel e Beer–Lambert, `straightLight` no material; os fótons
  retiram a linha reta): leito a 0,351 do seco contra 0,348 esperado; a 141 m da câmera, 0,137.
- A sombra com `far` de quilômetros: a profundidade do mapa virtual contada da referência da página (casos `chao` e
  `fundo` do smoke `terrain`).
- O molhado da margem (`WaterWetness`, o ponto `scene_wetness`), lendo um buffer só.
- O material do terreno por grafo no espaço do volume (camadas, relevo na normal, variação em três escalas).
- A água de partículas em qualquer cota; os nascimentos da troca acima da partícula mais alta da célula (a coluna de
  gotas ao céu); a região que acompanha a vista (`follow`, caso `segue`: erro 0,58 m, água 0,0002 %).
- A estrutura de raios com corpos que entram na cena (caso `entrada`); a resistência da rocha na erosão da rede.
- Cenas: `cachoeira` (rocha, pedras e capim pelo grafo, água de partículas com torneira e secundárias) e o capim e as
  pedras do vale (`groundCover`).

Aberto, em ordem: a caixa de partículas igual à água ampla ao lado (em andamento); a água branca da queda; o
contorno da água doce da rede ao longe; a água vista por baixo; a costa com quebra de onda e espuma; o grão e o
desfoque do mar; o que fica debaixo da água nos reflexos; o custo (a óptica da água e as cáusticas); as secundárias
(o borrifo que cai sem parar onde não há chão colisor; a coluna vista no aplicativo com `spray`).

## 2026-12-26 — a arrebentação refeita pela mecânica de ondas (sem registro ainda)

Depois da reprovação da primeira arrebentação ("isso não é onda, é degrau"; a espuma como padrão no material).

Feito:

- A renda por pixel saiu do `seaWater({ surf })` (fica a interface com a normal da malha).
- A dispersão nas águas rasas (`ShallowWater.dispersion`, ligada na `surfZone`): o termo de Madsen & Sørensen (B = 1/15)
  sobre o esquema que existia, um sistema tridiagonal por linha e por coluna a cada passo (Thomas, uma invocação por
  linha), com a quebra híbrida (30° ou 0,6 √(g h), Froude do ressalto ≥ 1,3) e o registro da quebra por célula (`surf`:
  a marca, o degrau, o rolo, a potência dissipada). Medido (smoke `shallowWater`, casos `ondas` e `costa`): a onda de
  k h = 1 com 12,57 m de comprimento (a dispersão linear: 12,57; sem a dispersão 14,38), sem virar degrau em 10
  comprimentos de onda; o empolamento a 1,6 % e 2,1 % da teoria linear; a quebra com H/h = 0,73 (assimetria 1,76,
  crista/cavado 3,5); o alcance 0,238 m contra 0,233 m de Hunt.
- O rolo da frente quebrada na malha da superfície (30° caindo a 10°; comprimento 2,96 degraus).
- As secundárias com a água ampla como origem (T078, `DiffuseParticles({ source: águas rasas })`): nascem da potência
  dissipada na quebra como bolha e borrifo, a bolha sobe e vira espuma; o teto dos nascimentos sem substituir viva.
  Medido no caso `costa`.
- O desenho das secundárias por cobertura acumulada (descarte pontilhado por quadro), raios de milímetros com piso em
  pixels; o borrifo acaba no contato.

Aberto:

- **O desenho iluminado das secundárias trava a GPU na cena `costa`** (o quadro não termina). Isolado: com a cor
  chapada ou só a névoa, não trava; com a iluminação da cena (mesmo sem raios, sem sombra do sol e sem cáusticas),
  trava; na `cachoeira` não trava. A cena `costa` está sem a espuma por isso.
- A onda que dobra (T073): não feita.
- A conferência por número do desenho das secundárias (partícula isolada, aglomerado) num smoke: não feita.

## 2026-12-26 (noite) — o desenho das secundárias por acúmulo (sem registro ainda)

Depois da reprovação do pontilhado ("uma nuvem rala de pontos") e do travamento da GPU na `costa`.

Feito:

- **O desenho por acúmulo** (Ihmsen et al. 2012): cada secundária vale por um punhado de bolhas e desenha uma mancha
  suave que soma espessura óptica (`DiffuseDrawFlow`, mistura aditiva, teste contra a profundidade dos opacos, antes
  de a refração ser composta); a composição (`DiffuseCompositeFlow`) faz a cobertura 1 − exp(−τ) e ilumina UMA vez por
  pixel, com o ponto na frente da mancha mais próxima. Os alvos são dos `FrameTargets` (`diffuseAccum`,
  `diffuseMoment`, sob demanda). O sombreado por partícula (`fs_main`, `fs_depth`, `fs_motion`) saiu.
- `DiffuseMaterial`: raio da mancha e espessura óptica por tipo (`…Radius`, `…Thickness`); sai do desenho principal.
- Medido (smoke `particleEffects`, caso `acumulo`): a espuma sozinha a 1 m cobre 0,118; o aglomerado denso 0,966, com
  0,999 da luminância de uma parede branca difusa; a soma e a composição a 1280 × 720: 0,65 + 1,05 ms com 10 mil e
  1,1 + 0,9 ms com 100 mil; nenhum borrifo parado no plano (até 504 no ar).
- Cenas: a `costa` com a espuma (1 048 576 de teto, uma partícula por joule, mancha de 30 cm); a `cachoeira` com a
  mancha do tamanho do espaçamento. Vistas: o branco nas frentes quebradas e a queda branca contínua.

Aberto:

- **Um travamento da GPU na `costa`** (uma vez, 2026-12-26 20:08), com uma mudança que levava o ponto iluminado um raio
  de mancha ao longo da normal (para a camada de espuma não fazer sombra em si mesma). A mudança foi desfeita; o
  estado que ficou é o que rodou cinco vezes na `costa` sem travar. A causa não foi medida. A leitura aponta o raio da
  luz pela água (`light_transmission` da estrutura de raios, só na `costa`), uma vez por pixel coberto.
- A espuma deitada na água fica cinza onde as esferas de sombra das próprias secundárias a cobrem (o sol baixo).
- As secundárias dentro da água aparecem sem a perda da travessia da água; não gravam movimento.
- O smoke `lighting` (a sombra por tipo mudou de raio e de cobertura) não rodou depois da mudança.
