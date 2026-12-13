# Pontos de controle da 046

## 2026-12-11 — fases 1 e A: a cena de colisão

**Feito**

- `CollisionScene` (singleton de cena) guarda uma vez os dados derivados dos colisores: os mapas de dono, as
  superfícies físicas, a lista dos grandes e as contagens. `CollisionSceneFlow` o refaz por evento, antes de quem o lê
  (a ordem sai da escrita declarada no slot).
- Os dez estágios (SPH, PBF, MPM, FEM, XPBD, rígido, emissor, secundárias, campo dos fluidos, consultas) declaram
  `slot.singleton(CollisionScene.schema)` e não ligam mais nada à mão. `ColliderSet` saiu.
- Os pools dos registros chegam por um resolvedor nomeado (`CollisionPoolResolver`): o pool, ou o buffer mínimo que a
  cena de colisão guarda para a cena sem aquele pool. É o mecanismo de resolvedores que já existia.
- Antes: 165 buffers em 11 instâncias. Depois: 15 buffers num Resource.

**Desvios do plano**

- O plano dizia `{ pool }` para os registros. Com `{ pool }` o pipeline espera enquanto o pool não existe, e a cena
  sem caixas pararia os fluidos. Ficou o resolvedor nomeado com o buffer mínimo.
- As funções de forma do rígido não saíram nesta fase (T012 reescrita): o rígido conta no referencial do bloco do
  corpo e liga os corpos para escrita; o módulo de hoje conta no da âncora e os liga para leitura. O módulo comum sem
  recursos é a T040 (fase D).
- T002: não medi o tempo da partida; as fases A e B não mudam o trabalho na GPU. A medida fica na T035.

**Achados**

- A ordem do quadro tinha uma dependência falsa: o estágio das consultas constava como escritor do `Transform` mesmo
  sem personagem na cena, porque a posse de escrita era procurada em todos os conjuntos de entidades do estágio e o
  conjunto dos colisores tinha `Transform`. Sem esse conjunto, a dependência some (referência regravada).
- A âncora das partículas nas contagens só era reescrita quando um colisor mudava. Agora o envio do
  `ParticlePhysics` também refaz.
- A dívida de CPU por quadro caiu em nove estágios (a tabela acompanha).

**Conferido**

- Testes de unidade: 2 671 passam. Smokes, com as mesmas referências: `contactSet`, `rigidContacts`, `rigidShapes`,
  `joints`, `coupling`, `meshCollider`, `spatialQueries`, `fluidBehavior`, `trajectories`, `particles`,
  `softSurface`, `femElastic`, `energy`, `softEnergy`.

**Próximo**: fase B (uma grade de pontos).

## 2026-12-11 — fase B: uma grade de pontos

**Feito**

- `SpatialHashGrid` é a única grade: contar, somar prefixos e espalhar existem uma vez, com a função da célula
  trocável (espalhamento ou tabela periódica num domínio). A ordenação por índice dentro da célula e a lista de
  vizinhos são etapas opcionais. `NeighborSearchPipeline` e os programas `ns_*` repetidos saíram.
- O contato entre partículas de solvers diferentes trocou a lista ligada pela grade única com ordem fixa: a soma dos
  pares é determinística.
- A ordenação por célula e a busca de vizinhos ganharam teto (1 024 itens ordenados por célula; 4 096 candidatos por
  partícula).
- Os buffers que a gravação toca são guardados na preparação: nada é procurado por nome a cada quadro.

**Desvios do plano**

- A grade do solver não é publicada e ninguém a reusa (T019, T020; `research.md`, R5): as secundárias leem posições de
  outro instante, o campo tem outros itens e outra célula.
- Os dois tetos novos cortam sem contador de estouro; o contador entra com os outros na fase H (T082).
- A conferência de CPU por quadro (`noCpuPerFrame.test.ts`) passou a tratar como gravação de passe a função que a
  grade executa dentro do passe que ela abre (`record(frame, …, (pass) => …)`). É a mesma regra já escrita no teste
  (gravar comandos não é processamento), estendida a esse caso.

**Conferido**

- Testes de unidade: 1 788 do motor passam. A dívida de CPU por quadro caiu em SPH, PBF, rígido e campo dos fluidos.
- Smokes com as mesmas referências: `coupling`, `limits`, `fluidBehavior`, `trajectories`, `particles`,
  `contactSet`, `rigidContacts`. `fluidField`: só o tempo do caso `high` falha (53,5 ms contra 45), como já estava
  registrado (C19); os passes da grade somam 0,05 ms nesse caso.

**Próximo**: fase C (tabela de formas e fase larga).

## 2026-12-11 — fase C, primeira parte: a tabela de formas, a grade por níveis e a consulta por ponto

**Feito**

- A tabela de formas na GPU (`collision_table.wgsl`): por forma, a caixa com o movimento do quadro, o tipo, o dono, o
  nível, a superfície física. Um estágio novo, `CollisionIndexFlow`, a grava depois do solver rígido.
- A grade por níveis das formas (`SpatialHashGrid` com a função de célula das formas), passada ao mesmo buffer da
  tabela.
- A consulta "formas perto deste ponto" (`collision_near.wgsl`), com orçamento. Os solvers de partículas, o emissor e
  as secundárias deixaram de percorrer todos os colisores.
- Quem colide lê o dono e a superfície física da tabela: uma ligação de storage a menos por programa.

**Mudança de rumo em relação ao plano**

- O plano dizia que o `CollisionSceneFlow` rodava a tabela. Não dá: ele vem antes do solver rígido e a tabela precisa
  da pose que o solver rígido deixa. Ficou em outro estágio, no mesmo `CollisionScene` (adendo da R4).
- Com até 16 formas quem colide percorre todas, como antes. As cenas de hoje dão o mesmo resultado, bit a bit.

**Conferido**

- Testes de unidade: 2 467 passam. Smokes com as mesmas referências: `trajectories`, `coupling`, `contactSet`,
  `fluidBehavior`, `meshCollider`, `particles`, `softEnergy`, `femElastic`, `softSurface`, `farOrigin`, `materials2`,
  `wetting`, `spatialQueries`, `rigidContacts`, `rigidShapes`, `joints`.
- Smoke novo `broadphase`: 37 formas de 1 mm a 100 m; as partículas dão as mesmas posições, bit a bit, percorrendo
  todas as formas e pela grade; a grade repete entre rodadas; os três fluidos não vazam em nenhum dos modos; a caixa
  da esfera que cai cobre o caminho do quadro.

**A medir na T035**: o limiar de 16 formas; o custo do índice numa cena só de corpos rígidos (10 000 corpos), em que
ninguém consulta por ponto.

**Próximo**: os pares entre formas (grade, varredura e poda, árvore) e o solver rígido lendo esses pares (T026 a
T033).

## 2026-12-11 — fase C, segunda parte: os pares entre formas e o solver rígido sobre eles

**Feito**

- A consulta das formas vale também para uma caixa (a de outra forma). Os pares candidatos saem dela
  (`collision_pairs.wgsl`): cada forma de um corpo que se move contra as formas cuja caixa toca a dela, alargada pela
  margem do movimento do subpasso; formas do mesmo corpo não formam par; camada e máscara filtram.
- O solver rígido deixou a fase larga própria (os proxies por esfera envolvente, a grade de um tamanho só, a lista dos
  "grandes" testados contra todos). Ele grava a tabela de formas a cada passo, no mesmo índice da cena, e lê os pares.
- Dois estágios escrevem o índice, em ordem declarada: o solver rígido (a cada passo dele) e depois o
  `CollisionIndexFlow` (o do quadro, com o caminho das formas, para quem roda em subpassos).

**Conferido**

- Testes de unidade: 2 467 passam.
- `contactSet`: o conjunto de contatos é igual ao da referência gravada nos 60 passos, com 1 000 e com 10 000 corpos;
  os pares testados são 0,052 % e 0,039 % de todos os pares possíveis (o critério é até 1 %).
- `rigidContacts`, `rigidShapes`, `joints`, `trajectories`, `coupling`, `farOrigin`, `meshCollider`, `spatialQueries`,
  `broadphase`: passam com as mesmas referências.

**Próximo**: a varredura e poda (T028), a árvore (T029, T030), as estatísticas e a escolha (T031), a comparação dos
pares das três estruturas no smoke (T034) e as medidas (T035).

## 2026-12-11 — fase C, terceira parte: a varredura e poda, a árvore e a comparação das três estruturas

**Feito**

- A varredura e poda num eixo (`PairSweep`, `collision_pairs_sweep.wgsl`): as formas ordenadas uma vez por passo; a
  cada subpasso, a maior margem de movimento e os pares.
- A árvore de volumes das formas (`PairTree`, `collision_pairs_tree.wgsl`), com o construtor que a estrutura de raios
  já usava. Ele gravava os nós só no pool da estrutura de raios; a parte comum saiu para `gpu/shaders/lbvh.ts` e os
  dois o usam. Não há segundo construtor.
- O que as três estruturas têm em comum (quem gera par, a margem, o filtro, o toque das caixas, a gravação do par) é
  um módulo só (`collision_pair.wgsl`).
- A cena de colisão diz a estrutura em vigor (`pairStructure`); o solver rígido prepara as peças dela quando entra.
  Fixar a estrutura (`pairMode`) é diagnóstico, para o smoke.

**Conferido**

- Testes de unidade: 2 470 passam; a dívida de CPU por quadro do solver rígido ficou a mesma (28).
- `broadphase`: os pares da grade, da varredura e da árvore são o mesmo conjunto em cada um dos 40 passos, nas três
  cenas (4 455, 2 280 e 11 166 pares no total), sem estouro, com a estrutura pedida em uso.
- `rayScene` passa com o construtor extraído.

**Próximo**: as estatísticas lidas da GPU e a escolha da estrutura com histerese (T031); as medidas (T035).

## 2026-12-11 — fase C fechada: as medidas e a escolha

**Medido** (adendo da R4 em `research.md`)

- A consulta por ponto pela grade só ganha de percorrer todas as formas acima de umas 80. O limiar passou de 16 para 64.
- Para os pares, a árvore ganha ou empata em todas as cenas (pilha de 40 a 40 000 corpos, fila, tamanhos mistos). A
  varredura e poda perde em todas. A grade perde muito com tamanhos mistos.
- Contra a fase larga antiga do solver rígido: igual com 1 000 corpos, 4 % mais lenta com 10 000, 6 % mais rápida
  com 40 000, 8 % mais lenta na fila e 2,7 vezes mais rápida com tamanhos mistos.

**Mudança de rumo em relação ao plano**

- A escolha automática ficou pela contagem de formas (até 64, todas; acima, a grade para os pontos e a árvore para os
  pares). As estatísticas lidas da GPU a cada N quadros não foram construídas: nenhuma das medidas mostrou uma cena em
  que elas mudassem a escolha.
- A varredura e a grade continuam disponíveis para os pares e conferidas contra a árvore (os mesmos pares), mas a
  escolha automática não as usa acima de 64 formas.

**Feito na última parte**

- A grade: cada forma procura só dos níveis do seu tamanho para cima (a forma grande não desce aos níveis das pequenas).
- A árvore: a hierarquia refeita quando o conjunto muda e a cada 10 quadros; nos outros passos, só as caixas.
- O teste de cada candidata lê a forma de origem uma vez por consulta.

**Conferido**

- Testes de unidade: 2 471 passam. Smokes: `broadphase` (os pares das três estruturas iguais nos 40 passos, nas três
  cenas), `contactSet` (igual à referência com 1 000 e 10 000 corpos, agora pela árvore), `rigidContacts`,
  `rigidShapes`, `joints`, `trajectories`, `coupling`, `fluidBehavior`, `meshCollider`, `particles`, `softEnergy`,
  `femElastic`, `softSurface`, `farOrigin`, `materials2`, `wetting`, `spatialQueries`, `rayScene`.

**Aberto para as fases seguintes**

- A árvore das formas paradas refeita só por evento e as consultas por raio e por forma varrida por ela: fase H.
- A película e as consultas espaciais ainda percorrem a tabela inteira (pedem a distância sem alcance): fase H.

**Próximo**: fase D (formas novas e fase estreita, T037 em diante).

## 2026-12-11 — fase D, primeira parte: a geometria das formas na tabela

**Feito**

- Cada linha da tabela de formas leva também a geometria: o centro e a rotação no corpo dono e as medidas (32 palavras
  por forma). Quem colide (os solvers de partículas, o emissor, as secundárias, as consultas) lê a geometria da
  tabela; os pools de plano, caixa e esfera só são ligados por quem grava a tabela.
- É o que abre lugar para as formas novas: cada tipo novo não custa uma ligação de storage a mais em cada programa que
  colide (a colisão do SPH e a do PBF já estavam no teto de 10 deste adaptador; agora usam 3 a menos).
- O módulo de leitura do índice passou a se chamar `collision_index_read.wgsl`; o nome `collision_shapes.wgsl` fica
  para a geometria das formas (T040).

**Conferido**

- Testes de unidade: 2 471 passam. Smokes com as mesmas referências, as bit a bit inclusive: `trajectories`,
  `coupling`, `fluidBehavior`, `meshCollider`, `particles`, `softEnergy`, `femElastic`, `softSurface`, `farOrigin`,
  `materials2`, `spatialQueries`, `broadphase`, `contactSet`.

**Próximo**: a geometria das formas num módulo só (distância e função de suporte, T040) e os colisores de cápsula,
cilindro e cone (T037).

## 2026-12-11 — fase D, segunda parte: a geometria das formas e os colisores de cápsula, cilindro e cone

**Feito**

- `collision_shapes.wgsl`: a distância com sinal e a direção para fora, a função de suporte e a caixa envolvente de
  cada forma (caixa, esfera, cápsula, cilindro, cone), sem recursos.
- Os colisores de cápsula, cilindro e cone, com rotação própria. Entram na tabela de formas; os solvers de partículas,
  o emissor, as secundárias e as consultas colidem com eles.
- `collision_contact_at`: o contato de um ponto com raio contra a forma da consulta (ponto, normal, profundidade).
- A referência em 64 bits (`physics/reference/shapes.ts`), conferida por outro caminho nos testes de unidade (a
  distância direta contra a que sai da função de suporte).

**Conferido**

- Testes de unidade: 2 477 passam.
- Smoke novo `shapePairs`: 60 raios contra as seis formas acertam a menos de 0,3 mm da referência, com a normal dela;
  uma folha de partículas toca cada forma na queda e nenhuma entra.
- As formas antigas não mudaram: `trajectories`, `coupling`, `fluidBehavior`, `meshCollider`, `particles`,
  `softEnergy`, `femElastic`, `softSurface`, `farOrigin`, `materials2`, `spatialQueries`, `broadphase`, `contactSet`,
  `rigidShapes` passam com as mesmas referências.

**Ainda não**: o solver rígido não forma pares com as formas novas (as listas de pares dele são de caixa e de
esfera); isso entra com as classes de par e a fase estreita nova (T041 a T047).

**Próximo**: o casco convexo (T038) e a composição (T039); depois o registro de contato separado (T042) e as classes
de par.

## 2026-12-11 — fase D, terceira parte: o casco convexo e a composição

**Feito**

- O casco convexo de pontos (`ConvexCollider`): calculado na criação, em 64 bits, com as faces de vários lados e as
  arestas; a GPU o lê de uma arena de cascos do `CollisionScene`. A distância de um ponto ao casco é exata (face,
  aresta ou vértice mais próximo).
- A composição (`CompoundCollider`): formas convexas filhas com pose local, todas do mesmo dono.
- As duas entram na tabela de formas por uma lista de formas sem pool de tipo, montada por evento.
- A caixa filha de uma composição pode ter rotação própria; a caixa que segue o corpo dono faz a mesma conta de antes.

**Conferido**

- Testes de unidade: 2 485 passam (o casco do cubo, do tetraedro, de pontos numa esfera, de uma nuvem e de um prisma;
  a recusa de pontos num plano; a distância ao casco contra a que sai da função de suporte).
- `shapePairs`: 80 raios contra oito formas (com o casco e a composição) acertam a menos de 0,32 mm da referência, com
  a normal dela; a folha de partículas toca as oito e não entra em nenhuma.
- As formas antigas não mudaram: `trajectories`, `coupling`, `fluidBehavior`, `meshCollider`, `particles`,
  `softEnergy`, `femElastic`, `softSurface`, `farOrigin`, `materials2`, `wetting`, `spatialQueries`, `broadphase`,
  `contactSet`, `rigidShapes`, `rigidContacts`, `joints` passam com as mesmas referências.

**Próximo**: separar o registro de contato da linha do solve (T042); depois os pares por classe e a fase estreita nova
do solver rígido (T041, T043 a T047).

## 2026-12-11 — fase D, quarta parte: a referência em 64 bits da fase estreita entre formas

**Feito**

- `physics/reference/pairs.ts`: os algoritmos da fase estreita nova, em 64 bits — a esfera contra qualquer forma; a
  cápsula (os dois eixos mais próximos; o mínimo da distância ao longo do eixo); os poliedros por eixos separadores com
  a face recortada e a aresta contra aresta; os convexos por GJK e EPA com os pontos do contato por direções vizinhas
  da normal; o plano.
- É a definição que os programas da GPU seguem (a próxima parte) e contra a qual o smoke compara os contatos.

**Achados ao testar**

- O EPA partia de um politopo que podia não conter a origem quando o GJK terminava num triângulo ou num segmento
  (duas formas com a mesma orientação dão pontos de apoio coplanares com a origem). Passou a partir de um tetraedro
  com as faces orientadas pelo vértice oposto, e a parar, com o politopo como estava, quando o ponto novo cai sobre
  faces coplanares e o horizonte não fecha.
- Os eixos separadores dão a profundidade exata quando os poliedros se cobrem. Afastados, a separação que eles dão
  pode ficar abaixo da distância (a feição mais próxima é um vértice contra um vértice ou contra uma aresta): o
  contato previsto sai um pouco antes, nunca depois.
- Os pontos por direções vizinhas davam quatro contatos numa esfera sobre um plano. A esfera e a cápsula contra o
  plano ficaram pela conta direta (um e dois contatos).

**Conferido**

- Testes de unidade: 14 casos novos (`collisionPairs.test.ts`), todos por um caminho independente (a folga entre os
  planos de apoio das duas formas, por procura sobre as direções; um algoritmo contra o outro).

**Próximo**: os programas da GPU (`gjk.wgsl`, `sat.wgsl`, `collision_narrow_*.wgsl`), os pares por classe e o solver
rígido sobre eles.

## 2026-12-11 — fase D fechada: a fase estreita entre formas no solver rígido

**Feito**

- O solver de corpos rígidos testa forma contra forma, uma vez por par: os pares saem em quatro listas (esfera,
  cápsula, poliedros, convexos) e um programa por classe é disparado pela lista dela; o plano e o colisor de superfície
  contra toda forma de corpo que se move. `rb_narrowphase.wgsl` saiu.
- O registro de contato é só geometria (`CollisionContact`); a linha do solve fica no mesmo índice.
- A forma saiu do registro do corpo: cápsula, cilindro, cone, casco e composição entram por `shape`, com o volume, o
  centro de massa e a inércia calculados da forma; a inércia é aplicada nos eixos principais do corpo em todo o solver.
- Corpos ligados por junta não colidem entre si.
- A matriz de pares no smoke `shapePairs` e a medida dos cascos (adendo do R6 em `research.md`, com tudo o que a fase
  achou ao ligar o solver).

**Desvios**

- A separação por classe é feita na emissão do par, sem `Compaction` (não há lista única a compactar).
- A exceção das juntas (parte da T081, fase H) foi adiantada: sem ela o smoke `joints` falha com a detecção nova.
- O solver ganhou um teto na velocidade que desfaz a penetração (3 m/s). É provisório: a fase E troca o estabilizador.
- A inércia nos eixos do corpo e o centro de massa fora da origem da forma não estavam nas tarefas; o casco e a
  composição como corpo não funcionam sem eles.

**Conferido**

- Testes de unidade: 2 673 passam.
- `shapePairs`: nos 49 pares, o contato mais fundo difere da referência em 64 bits por 0,23 µm no pior caso, os pontos
  ficam a menos de 0,41 µm da superfície da forma parada e a normal coincide; na queda, nenhum corpo entra mais de
  0,5 cm (a folga do solver) nem é lançado.
- `rigidContacts`: 1 000 corpos em 4,0 ms por quadro, todos em repouso; 10 000 em 7,9 ms, 99,98 % em repouso, nenhum
  atravessa o chão nem sai do recinto.
- `trajectories` (a cena rígida) e `contactSet` regravados: o conjunto de contatos e o registro do corpo mudaram. As
  outras cenas de `trajectories` seguem idênticas bit a bit.

**Próximo**: fase E — o estabilizador (T053 em diante). A pose do passo que fica velha dentro do passo (adendo do R6)
entra com ele.

## 2026-12-12 — fase E fechada: o passo do solver de corpos

**Feito**

- O passo do solver de corpos refeito: contatos uma vez por passo, 8 subpassos com a posição integrada em cada um,
  contato mole com relaxamento, ordem por cores na GPU, ilhas, atrito do par no centro do contato (estático e
  dinâmico, com a torção e a âncora), amortecimento por segundo. Juntas por cores e molas em paralelo. A partida a
  quente pelo canal temporal, com a identidade inteira do contato. Atrito das partículas do solver de posição contra
  sólido. Smoke novo `stacking`. Medidas e desvios no adendo R10–R13 de `research.md`.

**Achados**

- A colisão da chave de 32 bits da partida a quente trocava impulsos entre contatos (defeito da fase D).
- A reação do pano sobre um corpo usava a velocidade das posições sem teto: a esfera flutuava 1,6 cm acima do pano.
- Longe do centro do bloco, somar o deslocamento de cada subpasso direto na posição perdia os deslocamentos pequenos.

**Desvios** (nas tarefas): a coloração não é a do `GraphColorer` (T055b, a unificar); as juntas num grafo próprio; sem
pool de estado do contato das partículas; sem atrito de Coulomb nos fluidos.

**Conferido**

- Testes de unidade: 2 677 passam. Smokes da física: ver o registro desta entrada.
- `coupling`: o critério da esfera sobre o pano passou a ser o contato (a partícula mais próxima à distância de
  contato, ± 1 cm), no lugar de "centro abaixo de 95 cm".
- `energy`: a tolerância do amortecimento conta o arredondamento das 8 multiplicações por passo.
- `femElastic`: o cubo solto de 30 cm agora é olhado aos 10 s, não aos 6 — o atrito do chão prende a base e a vibração
  só se dissipa pelo amortecimento do material (8,2 cm/s aos 6 s, 2,9 aos 10 s, 1,1 aos 24 s: decai, sem energia
  entrando; sem atrito, 2,5 cm/s aos 6 s).
- `rigidContacts`: a conferência de explosão passou a ser a velocidade de queda livre da altura do monte, √(2·g·H), no
  lugar de 1 m/s. O monte de esferas é uma ilha só e não dorme enquanto algo nele se mexe: avalanches tardias soltam
  esferas que rolam a 1–2 m/s aos 9–13 s (ω·r igual a v, freando pela resistência ao rolamento). Repouso: 99,8 %
  parados, média 0,0016 m/s.
- `trajectories` (a cena rígida) e `contactSet` regravados: o atrito estático e a tabela de partida a quente nova
  mudam o conjunto de contatos. As outras cenas de `trajectories` seguem idênticas bit a bit (o atrito das partículas
  não as toca: sem colliders com dono que se move nem contato tangencial nelas).

**Próximo**: a T055b (unificar a coloração), depois a fase F (contato contínuo).

## 2026-12-12 — T055b: uma coloração só

O solver de corpos deixou de ter a coloração própria: o módulo do `GraphColorer` ganhou o modo por quadro, só na GPU
(`GraphColorRounds`), e o solver o usa duas vezes — os pares em contato a cada passo e as juntas quando o pool delas
muda. O solver escreve as arestas (os dois corpos e as duas chaves da disputa) e lê a lista por cor e os argumentos
do despacho de cada cor. As rodadas ficam num passe só: no fim de cada uma, as arestas soltam as disputas dos seus
vértices, no lugar de zerar os buffers por corpo (32 limpezas por passo a menos).

**Conferido**: testes de unidade (2 767) passam, com os do modo novo; CPU por quadro do solver em 18 (igual).
`trajectories` idêntico bit a bit (a mesma coloração), `contactSet`, `stacking`, `joints` e `rigidContacts` passam
(1 000 corpos: 8,0 ms por quadro; 10 000: 8,3 ms, 190 MiB — as arestas têm 16 B por contato no lugar da lista de 4 B).

**Próximo**: a fase F (contato contínuo).

## 2026-12-12 — Fase F fechada: nada atravessa por ser rápido ou fino

As partículas de todos os solvers passam pela mesma colisão contínua (`collision_sweep`, avanço conservador sobre as
formas da caixa do movimento). Os corpos rígidos: o contato preditivo só até a menor medida do par, e o corpo mais
rápido que isso vai pelo tempo de impacto no fim do passo, com o passo cortado no toque. O smoke novo `fastBodies`
passa: projéteis até 400 m/s, a esfera que passa raspando segue, a prancha girando a 80 e 600 rad/s não atravessa,
jatos de PBF, SPH e MPM e corpos moles a 55 m/s não passam de uma placa de 1 cm.

**Achados e consertos** (adendo R9): a massa efetiva do contato passou a ser calculada no solve com os braços do
momento (a prancha girando divergia até NaN: massa da montagem com braços girados); o termo giroscópico passou a
implícito (o explícito ganhava energia e estourava em voo livre).

**Critérios**: `coupling` soft-float — o cubo leve no tanque de PBF fica de face ou inclinado (uma aresta embaixo)
conforme o respingo: com o mesmo código, a semente 8 deixa de face e as 9 e 11 inclinado; "a base acima de 8 cm" não
mede se ele boia quando inclina. O critério passou a ser a fração dos nós acima da superfície do fluido (> 10 %; deu
23–25 % nas quatro sementes, de face ou inclinado; afundado daria 0).

**Regravados**: `trajectories` (a cena rígida, pela massa do momento, o giroscópico implícito e o teto do preditivo; a
do PBF, pela varredura nova; SPH, MPM, XPBD e FEM idênticas bit a bit), `contactSet`, `particles` (a imagem do PBF).

**Conferido**: testes de unidade (2 769) passam; CPU por quadro do solver em 18; a bateria da física passa
(`trajectories`, `contactSet`, `particles`, `fastBodies`, `stacking`, `joints`, `energy`, `rigidContacts`, `shapePairs`,
`rigidShapes`, `farOrigin`, `fluidBehavior`, `wetting`, `coupling`, `meshCollider`, `softSurface`, `femElastic`,
`softEnergy`, `materials2`, `spatialQueries`, `broadphase`). `rigidContacts`: 1 000 corpos 6,6 ms por quadro, 10 000
9,0 ms e 186 MiB.

**Próximo**: a fase G (malhas, corpo mole e tecido).

## 2026-12-12 — Fase G, parte 1: a malha por triângulos (T072–T074)

O colisor de malha ganhou o contato pelos triângulos (`contact: 'triangles'`). Os triângulos, a árvore de volumes
deles (montada na GPU na criação pela peça da fase C) e as normais vizinhas de cada aresta vão no fim do campo do
próprio colisor, no pool que a colisão já lê — nenhuma ligação nova nos solvers. A consulta da superfície passa a dar,
perto da malha, a distância exata ao triângulo mais próximo; a fase estreita dos rígidos soma o outro lado (as quinas
da malha contra a forma).

**Achados**: (1) para um ponto colado no plano, o ponto mais próximo sai do cálculo com erro de arredondamento na
horizontal, e a direção dele virava a normal (de lado): na face, a normal e a distância passam a ser as do plano.
(2) num chão plano, os vértices e as arestas internos viravam contatos empatados com os da caixa, e a escolha dos 4 mais
fundos mudava de quadro a quadro: só as quinas da malha entram. (3) a fase estreita dos rígidos contra a superfície
animada não sabia o passo (desde a fase D): a 30 Hz o segundo passo do quadro usava a cópia do primeiro, e o
`parametricSurfaces` falhava (30 Hz ≠ 60 Hz). A predição grava o tempo do fim do passo no `step_shift.w` do corpo, e a
fase estreita e o tempo de impacto escolhem a cópia por ele.

**Smoke** `meshCollider`, casos novos: `triangulos` (campo 8³: pelos triângulos a esfera de 4 cm pousa exata na borda
de 10 cm — pelo campo ela cai para dentro —, a caixa no fundo a 26,00 cm, o fluido não sai), `deslizar` (caixa sem
atrito a 2 m/s por 40 arestas internas: velocidade vertical e giro zero, velocidade intacta), `quina` (placa nas pontas
de quatro pirâmides e viga sobre duas cristas, as duas a 32,00 cm).

**Critério**: `parametricSurfaces` torusBodies — a caixa de 6 cm que fica apoiada no alto do tubo (inclinado 15°, raio
muito maior que a meia altura dela) conta como desviada: o caso prova que o corpo colide com o tubo, e com o atrito
estático ela é estável ali. **Regravados**: `parametricSurfaces` (os estados mudaram com o solver das fases D a F e a
varredura das partículas; os critérios físicos passam), `trajectories` (só os bytes: o `step_shift.w`; desvio zero).

**Próximo**: T075 (vértice contra triângulo e aresta contra aresta no corpo mole e no tecido, o autocontato).

## 2026-12-13 — Fase G, parte 2: o autocontato do corpo mole e do tecido (T075)

Os triângulos da superfície de cada corpo mole (os da `surface` dada, ou a casca dos tetraedros) viram um pool por
solver, e a cada iteração, depois das restrições, vértice contra triângulo e aresta contra aresta pela grade de pontos
do motor, com atrito, em Jacobi com a média por partícula. Vale dentro de um corpo (o tecido dobrado) e entre corpos do
mesmo solver (dois tecidos, dois cubos de FEM — o contato entre partículas de hoje é só entre solvers diferentes).

**Achados no caminho**: (1) contar o par para a ponta da aresta que recebe peso zero diluía a média das outras: só
quem recebe correção conta. (2) sem atrito, um corpo apoiado em outro escorregava com qualquer inclinação das normais.
(3) num pano quase plano, o vértice e um triângulo vizinho dele na superfície ficam quase no mesmo plano e o lado do
começo do subpasso saía ao acaso — o tecido sozinho no chão saía voando: o par só é contato com o vértice claramente de
um lado no começo do subpasso. (4) com a espessura de metade da menor aresta, arestas da própria superfície de um
sólido deformado entravam nela e o empurravam (o cubo quicava e escorregava): um quarto. (5) no caso, o tecido de baixo
começava dentro do raio de contato com o chão, e o empurrão o lançava a 10 m/s.

**Smoke** `softSurface`, casos novos: `dobra` (as camadas a 0,96 cm; sem o autocontato, na mesma altura), `pilha` (o
tecido de cima a 1,21 cm do de baixo), `cubos` (o cubo de cima apoiado no de baixo, a 1,06 cm). A bateria dos solvers de
posição passa sem regravar nada.

**Próximo**: T076 (o corpo côncavo em movimento).

## 2026-12-13 — Fase G fechada: o corpo de malha côncava em movimento (T076–T078)

O corpo rígido ganhou a forma `mesh`: a massa pelo volume fechado (a soma dos tetraedros da origem às faces, a mesma
conta do casco, agora comum a ele e à malha), e o colisor de malha com o contato pelos triângulos, dono do corpo. A
tabela das formas grava o dono da superfície. A fase estreita contra a superfície aceita a que se move — a pose do corpo
no passo leva o ponto ao espaço da malha (o cabeçalho tem a do quadro anterior) —, e quando só a malha se move ela vira
o lado A do contato. Dois programas novos: o corpo de malha contra os planos (os vértices abaixo do plano, pela árvore,
podando as caixas acima) e contra as outras superfícies e corpos de malha (as feições de um contra a distância do outro,
nos dois sentidos). As partículas consultam o corpo de malha pela pose dele, e a reação vai para ele.

**Achado**: o "corpo do par" exigia o nível na grade, que as superfícies não têm — o dono da bacia sumia e nenhum
contato saía; o dono que se move ficou à parte (`collision_moving_owner`).

**Smoke** `meshCollider`, caso `corpo`: a bacia (côncava, 1 m) como corpo rígido pousa no chão de caixa (−0,18 cm) e
num plano (−0,01 cm); a esfera dentro dela pousa no fundo da cavidade (27,98 e 28,00 cm acima do fundo de fora: 20 + 8);
um cubo de malha também (25,93 e 25,96 cm: 20 + 6); o fluido derramado nela fica na cavidade (0 de 216 fora).
**Regravado**: `parametricSurfaces` (só o estado do torusBodies, em bits: a consulta da superfície foi para uma função
à parte e o compilador arredonda diferente; os critérios físicos passam). Testes de unidade: a massa de um cubo fechado
é a da caixa; a de um L, a soma das duas caixas.

**Próximo**: a fase H (consultas, filtros e orçamentos).

## 2026-12-13 — Fase H fechada: consultas, filtros e orçamentos (T079–T085)

**Consultas**: o raio (e a esfera lançada) não marcha mais pela distância a todos os colisores: é percorrido em oito
trechos, e as formas de cada trecho vêm da grade das formas, a mesma dos pares. De cada forma, o primeiro toque pela
distância exata dela, a partir da entrada na caixa dela (o plano pela conta direta); o raio para no primeiro trecho com
toque, e a normal é a da forma tocada. O personagem usa as formas perto do ponto (a mais perto, com a normal dela). A
consulta tem máscara de camadas. A árvore das formas citada em R14 é a opção privada do solver rígido; a grade é a
estrutura comum que todos leem, e foi ela a usada.

**Filtros**: todo colisor tem camada e máscara (`filter`), e o corpo rígido as passa ao colisor dele; vão para a tabela
das formas (o mapa dos pools com quatro palavras por forma, e o registro das formas sem pool). O mesmo teste vale na fase
larga e nas fases estreitas que não passam por ela.

**Orçamentos**: a ordenação por célula e a busca de vizinhos contam quando passam do teto, e cada estágio com grade
ordenada lê o contador pela espera da tabela de transições e avisa uma vez. A troca atômica da partida a quente tem
teto.

**Smoke** `spatialQueries`: os raios nas formas novas — cápsula 3,3000 (3,3), cilindro 3,5000 (3,5), cone 3,9993 (4,0),
casco 3,6996 (3,7), composição 3,5000 (3,5); o raio que não vê a camada da caixa acerta o chão a 5,0000, o que vê acerta
a caixa a 3,7000; a bola que só vê o chão atravessa a plataforma e pousa a 0,200 m, a de controle pousa nela a 1,300 m.
Os casos antigos iguais. Regressão sem regravar: shapePairs, rigidShapes, stacking, fastBodies, trajectories,
contactSet, particles, fluidBehavior, softSurface, coupling, meshCollider, wetting, parametricSurfaces.

**Próximo**: a fase I (fechamento).

## 2026-12-13 — Fase I: o fechamento (T086–T092)

**Feito**

- O guia `colisoes.md` reescrito para o que existe (formas e colisores, camadas, a cena de colisão, a fase estreita por
  classe, o passo do solver de corpos, o contato contínuo, o autocontato, as consultas, os tetos); `physics_flows.md`
  com a fase de contato, as formas novas do corpo, as consultas pela grade.
- O inventário de fechamento em `baseline.md`: uma cópia dos derivados, uma implementação de grade, nenhum caminho
  próprio de colisores, nenhum dos laços da partida sem teto.
- Os dois itens deixados abertos no fechamento da fase C: a película pedia a distância a todos os colisores — passou a
  pedir só as formas a até duas células mais o raio do pingo (é o que ela compara), e a distância sem alcance saiu do
  módulo comum; a árvore das formas paradas refeita só por evento não foi feita — ela servia às consultas, que ficaram
  na grade, e o custo da árvore dos pares hoje é 0,04 a 0,12 ms.
- `PENDENCIAS.md`: C1 e C2 fechadas; C17 atualizada. `ROADMAP.md`: a linha da 046.

**Medida de fechamento (T088)** — a pilha do `rigidContacts`, tempo de GPU por passe (mediana de 80 a 108 quadros),
a mesma medida na árvore de partida (`eeb2725c`, numa árvore de trabalho à parte, desfeita depois):

| Cena                     | Colisão na partida | Colisão agora | Física rígida inteira, partida → agora |
| ------------------------ | ------------------ | ------------- | -------------------------------------- |
| 1 000 corpos caindo      | 0,97 ms            | 0,51 ms       | 2,60 → 3,78 ms                         |
| 1 000 corpos em repouso  | 0,96 ms            | 0,77 ms       | 2,55 → 5,01 ms                         |
| 10 000 corpos caindo     | 1,55 ms            | 0,65 ms       | 3,38 → 4,05 ms                         |
| 10 000 corpos em repouso | 1,40 ms            | 0,59 ms       | 3,27 → 3,84 ms                         |

A colisão (a tabela, a grade, a árvore, os pares, a fase estreita, o tempo de impacto) caiu em todas (SC-005). O que
subiu na física rígida é o solve com 8 subpassos, cor a cor — a escolha da fase E, medida lá, pela pilha que fica de pé
60 s sem ganhar energia. Os 10 000 corpos cabem no quadro de 60 Hz: 8,4 ms por quadro de GPU e CPU no `rigidContacts`.

**A bateria (T091)**, um smoke por vez: passam `trajectories`, `contactSet`, `particles`, `fastBodies`, `stacking`,
`joints`, `energy`, `rigidContacts`, `shapePairs`, `rigidShapes`, `farOrigin`, `fluidBehavior`, `wetting`, `coupling`,
`meshCollider`, `softSurface`, `femElastic`, `softEnergy`, `materials2`, `spatialQueries`, `broadphase`, `limits`,
`parametricSurfaces`. O `fluidField` falhou no caso de tempo, e a medida na árvore de partida mostrou que era da 046:
o passo da película ia de 1,45 ms (partida) a 3,0 ms — cada ponto dela pedia a distância e a normal por diferenças
(sete consultas), e a consulta passou a ler a tabela das formas. A película e o personagem passaram a usar a forma mais
perto com a normal dela (`collider_set_nearest`, uma consulta só, no módulo comum). Medido de novo: o passo da película
em 1,37 ms, a construção do campo em 7,7 ms (8,1 na partida; teto 8,5), e o caso de tempo passa nos três perfis;
`wetting` e `spatialQueries` passam.

**Portões (T090)**: lint, formatação, dependências circulares, código morto, tipos, cobertura dos testes (2 780),
cobertura da documentação, a biblioteca — todos passam.

**Próximo (T092)**: confirmar com o usuário o pedido de integração.

## 2026-12-13 — Pedido de integração

Confirmado pelo usuário ("Abrir agora"); pedido #66 para o `develop`, com as tarefas abertas da 045 e da 047.
