# Pesquisa: a colisão única dos solvers (046)

Data: 2026-12-11. Fontes: leitura do código (com arquivo e linha) e os guias do legado (`colisoes.md`,
`pipeline_lcp.md`, `pipeline_rigidbody_gpu.md`). Nada foi medido ainda; o que depende de medida está marcado.

## Estado de partida (fatos do código)

- **Colisores**: os registros (planos, caixas, esferas), o campo das superfícies, os corpos rígidos e a soma das
  reações são pools únicos da cena. `ColliderSet` (`physics/colliders/ColliderSet.ts`) monta em cada estágio os dados
  derivados (`owners`, `surfaces`, `large`, `counts`, sete buffers vazios de reserva) no Resource de trabalho do
  estágio; todos os recursos de `colliderResources.ts` são `'private'`, e por isso cada estágio os liga à mão. Dez
  instâncias (onze com o MPM em dois pools).
- **O solver rígido não usa o módulo comum**: `rb_narrowphase.wgsl` tem as suas funções de pose e os seus recursos
  (`physics/shaders/lcp.ts:103-194`); só o campo da superfície é comum.
- **Formas do corpo rígido**: esfera ou caixa com raio de arredondamento (a cápsula é uma caixa de meias medidas
  (0, h, 0) mais raio). Todo teste é ponto contra distância: oito cantos da caixa interna e um ponto mais próximo por
  oito projeções alternadas. Não há GJK, EPA, SAT nem aresta contra aresta.
- **Fase larga**: só no rígido (`SpatialHashGrid`, célula pelo dobro do maior raio pequeno; os "grandes" numa lista
  percorrida inteira; planos e superfícies testados contra todos). As partículas e as consultas percorrem todos os
  colisores (`collider_set_count()`); o raio físico anda por passos de distância (até 192), cada passo por todos os
  colisores.
- **Grades**: `NeighborSearchPipeline` (tabela periódica de até 80 células por eixo, ordenada, com lista de vizinhos;
  SPH, PBF e uma por conjunto de secundárias), `SpatialHashGrid` (tabela de espalhamento por contagem e soma de
  prefixos; rígido e campo dos fluidos) e a lista ligada do `ParticleContactFlow` (ordem não determinística).
- **Registro de contato** (`RBContact`): geometria (normal, ponto, profundidade, par, feição) misturada com o solve
  (impulsos, diagonais, restituição, peso).
- **Estabilizadores**: partida a quente por (par, feição) em tabela de espalhamento com duas regiões; viés de
  penetração na velocidade (`lcp_bias`, β = 0,2) **e** correção de posição (fator 0,1) — os dois juntos; sono só no
  rígido, e **o contato não acorda um corpo dormindo** (`rb_solve_lcp.wgsl:194` preserva a marca); o atrito lê só o
  corpo A; o amortecimento é aplicado duas vezes (por corpo no predict e global no commit).
- **Juntas e molas**: um fio só (`@workgroup_size(1)`), Gauss-Seidel sobre todas.
- **Contato contínuo**: `collider_set_sweep` (8 amostras e 12 bisseções), usado só no PBF.
- **Laços sem orçamento**: a ordenação por célula (`ns_sort_cells`), os candidatos em `ns_find`, a faixa de células e
  os baldes da fase larga rígida, a repetição de troca atômica em `rb_warm_store`, e todo laço sobre
  `collider_set_count()`.
- **Utilidades de compute prontas**: `RadixSort`, `PrefixSum`, `Compaction`, `CountToArgs`, `Reduce`, `GraphColorer`
  (este só usado num smoke), `atomic_alloc`.
- **Mecanismos de partilha que já existem**: singleton de cena com descritores lido por slot (`LightViewAtlas`,
  `RayScene`); pool publicado por um estágio e lido por outros com ordem declarada (`SurfaceColliderCell`,
  `RigidReaction`); módulo WGSL com recursos nomeados por slot; `WorkPart` para a parte de CPU de um trecho do passo.

## Decisões

### R1 — Os dados derivados dos colisores viram um singleton de cena

**Decisão**: um Resource singleton, `CollisionScene`, com os descritores que hoje são de cada `ColliderSet`, e um
estágio, `CollisionSceneFlow`, que o mantém (por evento, como hoje) e roda a fase larga das formas. Os recursos de
`colliderResources.ts` deixam de ser `'private'` e passam a `{ slot: 'collision', descriptor }` (os derivados) e
`{ pool }` (os registros). Cada solver declara `slot.singleton(CollisionScene.schema)`.

**Por quê**: é o molde de `LightViewAtlas` e `RayScene`. Remove as dez cópias, as dez ligações à mão e a lógica de
`syncColliders` copiada em cada estágio.

**Alternativas**: um estágio ler o Resource de trabalho de outro (não há precedente; cria dependência entre estágios);
manter `ColliderSet` e partilhar só os buffers (continua com dez donos).

### R2 — Toda forma é um colisor; a forma do corpo é o colisor dele

**Decisão**: mantém-se o que já existe — o corpo rígido anexa um colisor com dono. Entram pools novos por tipo de
forma (cápsula, cilindro, cone, casco convexo, composição), no molde de `BoxCollider`. `body_shape` do registro do
corpo deixa de carregar geometria: o corpo aponta para a sua faixa de formas. A malha e a superfície continuam com o
campo assado; a malha ganha também os triângulos com árvore própria (R6).

**Por quê**: uma descrição de forma só, lida igual por rígidos, partículas e consultas. Um pool por tipo permite
disparar um programa por tipo de par, sem ramos.

**Alternativas**: um pool único com um registro genérico (registro do tamanho do maior tipo, ramo por tipo em todo
teste).

### R3 — Uma tabela de formas por quadro, montada na GPU

**Decisão**: o `CollisionSceneFlow` grava a cada passo, na GPU, a tabela de formas: por forma, a caixa envolvente no
referencial da âncora (com o movimento do passo), o tipo, o slot no pool do tipo, o dono, a camada de filtro. É a
entrada de toda fase larga e substitui os "proxies" do rígido.

### R4 — Fase larga: uma estrutura das formas, consultada por pares e por pontos

**Decisão**: as formas entram numa **grade hierárquica** (níveis por potência de dois do tamanho; a tabela de
espalhamento de hoje é um nível dela), construída com `SpatialHashGrid`. Dela saem (a) os pares candidatos entre
formas e (b) a consulta "formas perto deste ponto" usada pelas partículas, pelo contato contínuo e pelas consultas,
com orçamento por consulta. As outras estruturas entram como alternativas escolhidas pela cena medida:

- **Varredura e poda** num eixo (ordenação por `RadixSort`, eixo de maior variância): para cenas alongadas e para
  pares entre formas.
- **Árvore de volumes** (códigos de Morton e `RadixSort`): para as formas paradas (reconstruída só por evento) e para
  as consultas por raio e por forma varrida.

A escolha é do `CollisionSceneFlow`, por estatísticas lidas da GPU a cada N quadros (contagem, razão de tamanhos,
variância por eixo, pares candidatos por forma), com histerese. O autor não configura.

**Por quê**: a grade hierárquica resolve os tamanhos mistos sem a lista de "grandes" percorrida inteira e serve às
partículas sem lista de pares. As três estruturas pedidas ficam disponíveis e conferidas uma contra a outra (os mesmos
pares).

**A medir**: os limiares da escolha; o custo da árvore reconstruída por quadro contra a grade.

**Sobre a árvore dos raios**: a estrutura de raios é da iluminação e não é usada. O construtor (Morton, ordenação,
ligação dos nós) é uma utilidade de compute; se o que está em `gpu/wgsl/raytrace/ray_lbvh.wgsl` puder ser usado sem
os dados da cena de raios, usa-se o mesmo programa com outros recursos por slot. Se não, a peça comum é extraída para
`gpu/compute`. Não se escreve um segundo construtor.

**Adendo (fase C, 2026-12-11) — como ficou**

- **Dois estágios**. O `CollisionSceneFlow` mantém os dados derivados por evento e vem antes do solver rígido, que os
  lê. A tabela de formas precisa da pose que o solver rígido deixa no quadro. Um estágio só não ocupa os dois lugares
  da ordem do quadro; a tabela e a grade são de outro, `CollisionIndexFlow`, que escreve o descritor `index` do mesmo
  `CollisionScene` (a ordem do quadro é por descritor).
- **Um buffer só** (`collision_layout.wgsl`): cabeçalho, tabela de formas, células e itens. Quem colide troca as duas
  ligações de storage de antes (donos e superfícies físicas) por uma. Neste adaptador o teto é de 10 por estágio, e
  a colisão do SPH e a do PBF já usam as 10.
- **Formas sem caixa finita**: o plano e o colisor de superfície (o campo dele continua fora da caixa, e o de alturas
  vale em toda a coluna). Ficam fora da grade e são sempre visitados (os planos; as superfícies são até 16).
- **Poucas formas**: até `COLLISION_DIRECT_MAX` (16) quem colide percorre todas, na ordem de antes — a procura pela
  grade custa mais que o teste de poucas formas, e os resultados das cenas de hoje não mudam nem no último bit. O
  limiar é medido na T035.
- **A grade**: a forma entra na célula do canto mínimo da caixa, no menor nível cuja célula cobre a caixa; quem
  consulta visita, por nível ocupado, as células de `p − alcance − célula` a `p + alcance`. Alcance muito maior que
  as menores formas (mais de 6 células por eixo): a consulta percorre a tabela pela caixa de cada forma.
- **O movimento do quadro**: quem roda em subpassos reconstitui a pose do corpo dono para trás pela velocidade. A
  caixa da forma cobre esse caminho (o deslocamento do quadro; com rotação, a esfera em volta do centro do corpo).
- **Quando é gravado**: formas todas paradas, só quando a cena de colisão muda; com corpo dono, a cada quadro em que a
  física avança.
- **O solver rígido** monta a sua tabela a cada passo com os mesmos programas (T033): a pose predita do passo não é a
  do fim do quadro.

**Adendo (fase C, T035) — as medidas e a escolha**

M4, sem janela; tempo por quadro (CPU da gravação mais GPU), mediana de 7 lotes de 20 quadros.

_Consulta por ponto_ (PBF, 8 000 partículas num tanque de 5 caixas, o resto das formas em volta):

| formas | todas (ms) | grade (ms) |
| ------ | ---------- | ---------- |
| 4      | 1,07       | 3,31       |
| 16     | 1,60       | 4,40       |
| 64     | 3,96       | 4,91       |
| 256    | 13,07      | 6,20       |

As curvas se cruzam perto de 80 formas. O limiar ficou em 64 (`COLLISION_DIRECT_MAX`), com a volta em 48.

_Pares do solver rígido_, pelas três estruturas (ms):

| cena                       | grade | varredura | árvore |
| -------------------------- | ----- | --------- | ------ |
| pilha, 40 corpos           | 0,61  | 0,72      | 0,61   |
| pilha, 400                 | 0,90  | 2,38      | 0,70   |
| pilha, 10 000              | 3,99  | 7,96      | 2,99   |
| pilha, 40 000              | 19,9  | 52,7      | 8,1    |
| fila de 8 000 (eixo certo) | 1,63  | 5,57      | 1,61   |
| tamanhos mistos, 8 000     | 41,4  | 9,9       | 2,0    |

A árvore ganha ou empata em todas. A escolha automática ficou: até 64 formas, o índice sem estrutura (todas contra
todas); acima, a árvore. Depende só da contagem, que a CPU conhece por evento.

- **As estatísticas lidas da GPU (T031) não foram construídas**: a escolha medida não depende de razão de tamanhos,
  de variância por eixo nem de pares por forma. O estouro continua lido de volta a cada 60 quadros pelo solver rígido,
  como já era.
- **A varredura e poda** perde em todas as cenas medidas, também na fila ao longo do eixo dela. Tem um limite próprio:
  uma forma que cobre o eixo inteiro (o chão) percorre todas as outras, e o orçamento por forma (1 024) corta os pares
  além dele (contados como estouro). Fica disponível e conferida (os mesmos pares) onde o orçamento basta; a escolha
  automática não a usa.
- **A grade para os pares** é lenta com tamanhos mistos e corpos rápidos: cada forma procura dos níveis do seu
  tamanho para cima com a caixa alargada pela maior margem de movimento do subpasso, e um corpo rápido alarga a
  procura de todas. Fica disponível e conferida; a escolha automática só a usa sem estrutura (poucas formas).
- **A hierarquia da árvore** é refeita quando o conjunto muda e a cada 10 quadros; nos outros passos só as caixas são
  reajustadas.

_Contra a fase larga antiga do solver rígido_ (o registro `56ceeedb`, a mesma medida, cena em repouso):

| cena                   | antes (ms) | agora (ms) |
| ---------------------- | ---------- | ---------- |
| pilha, 1 000           | 0,67       | 0,67       |
| pilha, 10 000          | 2,72       | 2,84       |
| pilha, 40 000          | 11,52      | 10,79      |
| fila de 8 000          | 1,45       | 1,56       |
| tamanhos mistos, 8 000 | 5,12       | 1,91       |

Nas cenas de um tamanho só a árvore custa de 0 a 8 % a mais que a grade de um nível de antes (a descida da árvore
contra 27 células); com tamanhos mistos, menos da metade.

_O índice numa cena só de corpos rígidos_ (ninguém consulta por ponto): a grade do `CollisionIndexFlow` custa 0,05 ms
por quadro com 10 000 corpos e 0,08 ms com 40 000.

### R5 — Uma implementação de grade de pontos

**Decisão**: `SpatialHashGrid` passa a ser a única grade (contagem, soma de prefixos, espalhamento), com dois estágios
opcionais que hoje são do `NeighborSearchPipeline`: a ordenação dentro da célula (determinismo) e a lista de vizinhos.
`NeighborSearchPipeline` vira essa configuração; a lista ligada do `ParticleContactFlow` sai. A grade de um pool é
publicada pelo solver dono do pool como recurso lido por slot: as secundárias, o campo dos fluidos e o contato entre
partículas leem a grade do solver quando o alcance deles cabe na célula (a conferir caso a caso), em vez de montar
outra.

**Por quê**: os três algoritmos são o mesmo (contar, prefixar, espalhar). A tabela periódica de 80 por eixo e a de
espalhamento diferem só na função da célula.

**Conferido na fase B (2026-12-11), caso a caso — nenhum dos três reusa a grade do solver, e a grade não é publicada**
(não se cria a publicação sem leitor):

- **Secundárias** (`DiffuseFlow`): a célula e o domínio são os do solver, mas o instante não é. O solver monta a grade
  no começo de cada iteração, antes de integrar; as secundárias rodam depois dele e leem as posições do fim do quadro.
  A grade do solver é a das posições de uma iteração atrás.
- **Campo dos fluidos** (`FluidFieldFlow`): os itens são outros (as partículas de todos os corpos de fluido juntas, de
  vários pools) e a célula é o alcance do campo (`FIELD.neighborhood` × espaçamento), não o núcleo do solver.
- **Contato entre partículas** (`ParticleContactFlow`): a lista é a de todos os pools juntos, refeita a cada rodada
  depois de as partículas andarem.

Os três usam a mesma implementação (`SpatialHashGrid`), cada um com a sua instância.

**A medir**: o custo da ordenação por célula como opção (na medida por etapa da fase C, T035).

### R6 — Fase estreita: um programa por classe de par, disparado pelos pares

Os pares candidatos são separados por classe (compactação por classe e disparo indireto, como o rígido já faz para
caixa e esfera). Classes e testes:

| Par                                                                           | Teste                                                                                                                                                    |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| esfera, cápsula, plano entre si                                               | analítico                                                                                                                                                |
| poliedro contra poliedro (caixa, casco)                                       | eixos separadores: normais das faces e arestas contra arestas, com a feição vencedora; a face de contato recortada dá o conjunto de pontos (até 4)       |
| convexo arredondado (cilindro, cone, cápsula, formas com raio) contra convexo | distância por GJK sobre a função de suporte; penetração por EPA; orçamento fixo de iterações e politopo de tamanho fixo                                  |
| convexo contra malha de triângulos                                            | árvore da malha → triângulos na caixa do convexo (com orçamento) → convexo contra triângulo; as arestas internas usam a normal dos vizinhos (sem tranco) |
| convexo contra campo de distância (superfície, altura, forma côncava assada)  | pontos de amostra do convexo no campo (o teste de hoje, generalizado)                                                                                    |
| côncavo em movimento contra qualquer                                          | o corpo carrega o campo assado e pontos de superfície; ou a composição de convexos dada pelo autor                                                       |
| partícula (ponto com raio) contra qualquer forma                              | distância exata da forma: analítica, planos e regiões do casco, triângulo mais próximo pela árvore, campo                                                |
| triângulo e aresta de corpo mole e tecido                                     | vértice contra triângulo e aresta contra aresta, pela grade de pontos                                                                                    |

**Decisão sobre SAT e GJK**: SAT para poliedros (dá feição estável para o contato persistente); GJK e EPA para o que
tem curva. **A medir**: o custo do SAT de cascos com muitas faces contra GJK com conjunto de pontos por
perturbação.

**Decomposição convexa automática** de malha côncava: fora. É trabalho pesado de CPU na criação; o campo assado na
GPU já existe e cobre o caso. O autor que tiver a decomposição a declara como composição.

**Adendo (fase D, 2026-12-11) — o desenho da fase estreita do solver de corpos com formas**

Levantado do código de hoje (`rb_narrowphase.wgsl`): todo teste é "os cantos da caixa do corpo, ou o centro da esfera,
contra o campo de distância do colisor"; o par (corpo, colisor) é testado de um lado só, com uma regra para não
aplicar o impulso duas vezes entre dois corpos que se movem.

O que entra no lugar, com as formas todas na tabela (cada uma com distância exata e função de suporte):

- **O par** é (forma A, forma B), uma vez por par: A é de um corpo que se move; se B também, o par sai da de menor
  índice. A margem do par é a soma das margens de movimento das duas. As três estruturas da fase larga dão o mesmo
  conjunto.
- **As classes** (a tabela de classes, pelo tipo e pelo arredondamento das duas formas):
  1. _ponto_ — uma das duas é esfera: a distância da outra no centro da esfera, menos o raio. Um contato.
  2. _segmento_ — uma é cápsula (e a outra não é esfera): entre duas cápsulas, os pontos mais próximos dos dois
     segmentos; contra as demais, o mínimo da distância da outra ao longo do segmento (busca de seção áurea, número
     fixo de passos) e as duas pontas. Até dois contatos.
  3. _poliedros_ — caixa e casco sem arredondamento: eixos separadores (as normais das faces das duas e os produtos das
     arestas), a feição vencedora; por face, a face incidente recortada pelos lados da de referência (até 4 pontos);
     por aresta contra aresta, o par de pontos mais próximos.
  4. _convexos_ — o resto (cilindro, cone, caixa e casco arredondados): GJK sobre a função de suporte para a distância
     e a direção; com penetração, EPA com orçamento fixo e politopo de tamanho fixo; os pontos do contato por quatro
     direções vizinhas da normal (suporte de cada forma) e a profundidade de cada um pela distância da outra forma.
  5. _plano_ — toda forma de corpo que se move contra todo plano: quatro pontos de suporte em direções vizinhas de −n
     (a esfera dá um, a cápsula dois, a face apoiada quatro).
  6. _campo_ — contra o colisor de superfície: os pontos de amostra da forma no campo de distância (o teste de hoje,
     para todas as formas).
- **O contato existe** se as formas se penetram ou se vão se penetrar no subpasso (a distância mais a velocidade
  relativa normal vezes a duração). É a regra de hoje, com a velocidade relativa dos dois corpos.
- **O registro** `Contact`: ponto, profundidade (positiva com penetração), normal (de B para A), feição, as duas
  formas, a chave do par e quantos contatos o par tem. A fase estreita grava também quantos contatos cada corpo tem
  no subpasso. A linha do solve (os impulsos acumulados, as diagonais, a restituição, o peso) é do solver rígido, no
  mesmo índice, preenchida pela montagem.
- **A referência em 64 bits** (`physics/reference/pairs.ts`) tem os mesmos algoritmos; os testes de unidade a conferem
  por outro caminho e o smoke `shapePairs` compara os contatos lidos da GPU com ela.

#### R6 — adendo das medidas e do que a fase D achou ao ligar o solver (2026-12-11)

**Eixos separadores contra GJK em cascos** (T051; 500 cascos empilhados sobre uma caixa parada, M4, mediana de 30
quadros sincronizados por leitura de volta):

| Casco                          | Eixos separadores | GJK e EPA |
| ------------------------------ | ----------------- | --------- |
| cubo, 8 vértices, 12 arestas   | 3,4 ms            | 4,5 ms    |
| icosaedro, 12 vértices, 30 ar. | 5,7 ms            | 6,8 ms    |
| 42 vértices, 120 arestas       | 38,7 ms           | 8,9 ms    |

O custo dos eixos separadores cresce com o produto das arestas dos dois poliedros (14 400 pares de arestas no último
caso); o do GJK, com os vértices. **Escolha**: o casco de até 36 arestas (`COLLISION_SAT_EDGES`) sem arredondamento é
da classe dos poliedros (eixos separadores: o contato de face sai inteiro, recortado); acima disso é da classe dos
convexos (GJK e EPA, com os pontos pelo apoio). O limite fica entre os dois casos medidos, perto de onde os custos se
cruzam. A caixa é sempre da classe dos poliedros.

**O que mudou em relação ao desenho acima**

- **Os pares por classe** saem direto em quatro listas (o contador atômico de cada classe na emissão); não há lista
  única a compactar. Cada par sai uma vez: a forma A é de um corpo que se move (com os dois se movendo, a de menor
  índice), e a margem do par é a soma das margens de movimento das duas no subpasso. A correção de posição vale para
  os dois corpos do par (antes o par saía dos dois lados e cada lado corrigia o seu).
- **Eixos separadores**: arestas quase paralelas (seno abaixo de 0,005) não são eixo — a direção do produto delas não
  é confiável e a separação delas é a de uma face. Com penetração, a aresta só vence a face por 10 % da profundidade,
  e a face de B a de A por 2 %: um eixo de aresta quase igual à normal de uma face dava um ponto só onde a face dá o
  contorno inteiro, e a pilha de caixas girava. Cada ponto do contorno recortado tem identidade estável (o vértice da
  face incidente, o cruzamento de um lado dela com um lado da de referência, ou um canto da de referência), para a
  partida a quente.
- **EPA**: (a) o tetraedro inicial sem volume — quatro pontos de apoio numa face plana da diferença, quando duas faces
  planas se tocam — volta a ser o triângulo de maior área e ganha o quarto ponto pelo apoio do lado em que há volume;
  sem isso as faces dele não tinham lado de fora confiável e a profundidade saía absurda (23 cm num cubo pousado). (b)
  Ao fim, entre as faces que empatam na menor distância e estão na superfície da diferença, vale a que contém a
  projeção da origem; a profundidade é o alcance da diferença na direção dela (a translação que de fato separa, mesmo
  com o orçamento esgotado). (c) O ponto que o EPA devolve só vale se está mesmo no contato (em B e dentro de A); senão
  o ponto mais fundo é o de apoio na direção da normal, com a profundidade do EPA.
- **Os pontos entre convexos**: além das quatro direções vizinhas, o apoio na própria direção da normal; dois pontos a
  menos de 1 % da maior medida das formas contam como o mesmo.
- **Corpos ligados por junta não colidem** (adiantado do R16): a detecção nova enxerga a âncora dentro da caixa do
  trilho do smoke `joints`, que a antiga não via. A tabela dos pares que não colidem é refeita das juntas vivas a cada
  quadro com juntas (`rb_joint_pairs.wgsl`) e consultada na decisão do par.
- **A inércia nos eixos do corpo**: o solve de contato aplicava a diagonal da inércia nos eixos do mundo (exato só
  para a esfera e o cubo). Passou a aplicá-la nos eixos principais do corpo (`rigid_inertia.wgsl`), com a rotação
  desses eixos guardada no corpo — o que o casco e a composição exigem.

**O que fica para a fase E** (o estabilizador):

- A velocidade que desfaz a penetração ganhou um teto (3 m/s, `push_limit`): sem ele, duas caixas sobrepostas 25 cm
  eram lançadas a 12 m/s. É um limite no estabilizador de hoje; a fase E troca o estabilizador (T053).
- **A pose do passo fica velha dentro do passo**: a tabela de formas e os contatos usam a pose predita no começo do
  passo, e a posição só anda no fim, com a velocidade final. Um corpo que muda de sentido num subpasso (bate embaixo e
  sobe, ou é empurrado de cima) termina o passo longe da pose em que os contatos foram procurados, e a penetração só
  aparece no passo seguinte. Em pilhas alinhadas de caixas (cinco de altura, soltas juntas) a caixa de baixo entra no
  chão alguns centímetros e volta. Já era assim antes da fase D (a fase estreita antiga usava a mesma pose); a matriz
  de pares e as pilhas dos smokes passam. Entra na fase E com a correção de penetração e no smoke `stacking` (T063).

### R7 — O registro de contato é só geometria

**Decisão**: `Contact` = ponto, normal, profundidade, os dois participantes, a feição. O que é do solve (impulsos
acumulados, diagonais, peso, restituição) fica numa linha do solver rígido, no mesmo índice. As partículas não gravam
lista: recebem o contato pela função do módulo comum (`collision_contact_at`), no próprio programa, e guardam o que
precisa persistir (a forma tocada, a âncora de atrito, o impulso) num pool no mesmo slot da partícula.

**Por quê**: a lista de contatos para milhões de partículas custaria memória sem ganho; a interface é a mesma
(mesmos campos), a entrega difere.

### R8 — A fase de contato é um trecho reusado por slot

**Decisão**: "fase" aqui é um conjunto de módulos WGSL escritos contra nomes de slot (`collision`, `bodies`,
`contacts`) mais um `WorkPart` para a parte de CPU. Um solver a adota declarando os slots e incluindo os programas na
sua lista; não há código de geometria no solver. O solver rígido passa a usar o mesmo módulo de formas que as
partículas.

**Por quê**: é o uso dos slots que o usuário descreveu ("reuso de fase entre solvers que tenham fases idênticas").
Hoje slot é declaração de dado; nenhum estágio recebe um trecho por slot — esta é a primeira aplicação, sem mecanismo
novo.

### R9 — Contato contínuo

**Decisão**: (a) corpos: o contato preditivo de hoje para o caso geral; para o corpo marcado como rápido (anda mais
que a sua menor medida no passo), avanço conservador pela distância do GJK até o tempo de impacto, com orçamento, e o
passo do corpo é cortado ali. (b) partículas: a varredura de `collider_set_sweep` passa a valer para todo solver de
partículas, sobre as formas vindas da fase larga com a caixa do movimento.

#### R9 — adendo da fase F: como ficou (2026-12-12)

- **Partículas**: `collision_sweep` no módulo comum (`collider_set.wgsl`), no lugar de `collider_set_sweep` (8 amostras
  e 12 bissecções, só no PBF). As formas vêm uma vez da consulta com a caixa do movimento (até 16; com mais, a distância
  volta à consulta por ponto) e o trajeto é percorrido por avanço conservador — cada passo anda a distância livre, então
  nenhum passo pula uma parede, por fina que seja; perto da superfície (um quarto da medida da partícula, ou 1/32 do
  trajeto), o resto do deslocamento segue sem a parte que entra. Todos os solvers de partículas a usam: PBF, SPH,
  XPBD e FEM (desde o começo do subpasso), MPM (a medida é zero: o empurrão dele é de um ponto), o emissor e as
  secundárias (pelo `v · dt` do passo).
- **Corpos**: o contato preditivo alcança só a menor medida das formas do par (`collision_pair_reach`); sem o teto, um
  contato achado longe na pose do começo do passo segurava um corpo rápido que só passaria perto — a esfera a 400 m/s
  2 cm acima da parede voltava a 79 m/s (o contato fantasma). O corpo que anda mais que a sua menor medida no passo vai
  pelo tempo de impacto no fim do passo (`rb_toi.wgsl`): avanço conservador pelo GJK nos pares das listas da fase
  estreita, pelo ponto de apoio contra os planos e pelos pontos de amostra contra as superfícies; o passo dele é
  cortado no toque (`rb_lcp_commit`), e o contato do passo seguinte o resolve.
- **Achados no caminho** (o smoke `fastBodies`): (1) a massa efetiva do contato vinha da montagem (os braços do começo
  do passo) e o impulso usava os braços girados — a prancha a 80 rad/s (76° num passo) via uma massa centenas de vezes
  maior que a dela e o impulso divergia até NaN. A massa passou a ser calculada no solve, com os braços e a inércia do
  momento (`rb_pair_mass`); a linha do solve perdeu as massas guardadas (144 → 128 B). Fixar os braços no começo do
  passo (o caminho do Box2D v3) também resolvia, mas mudava o contato que rola: na cena do vórtice do `farOrigin` o
  arredondamento a 10⁶ m virava 2,9 mm em 1,5 s, contra 0,17 mm com os braços do momento. (2) O termo giroscópico era
  explícito e ganhava energia: a prancha girando fora do eixo principal (600 rad/s) crescia até NaN em voo livre. Passou
  ao implícito, um passo de Newton (Catto, GDC 2015; o `computeGyroscopicImpulseImplicit_Body` do Bullet).

| Caso (`fastBodies`)                                                                   | Resultado                                  |
| ------------------------------------------------------------------------------------- | ------------------------------------------ |
| esfera e caixa a 20, 100 e 400 m/s contra parede de 1 cm                              | param na parede (voltam com a restituição) |
| esfera a 400 m/s 2 cm acima da parede                                                 | segue a 398 m/s                            |
| prancha de 1 m a 80 e 600 rad/s, andando para a parede ou parada com a ponta varrendo | nenhum canto passa; o giro muda            |
| jatos de 64 partículas de PBF, SPH e MPM a 60 m/s contra placa de 1 cm                | nenhuma passa                              |
| cubos de XPBD e FEM sob 1 500 m/s² (55 m/s) sobre placa de 1 cm                       | nenhuma partícula passa                    |

### R10 — Correção de penetração sem criar energia

**Decisão**: sai o par viés na velocidade + correção de posição a 0,1. Entra um mecanismo só: a penetração é
corrigida por uma velocidade à parte, que move o corpo e não fica na velocidade dele (impulso separado). A folga
continua. Critério: a pilha em repouso não ganha energia (SC-004) e não afunda.

**Alternativa a medir**: contato "mole" por subpasso (rigidez e amortecimento do contato derivados de uma frequência),
que também não acumula energia e dispensa o segundo vetor de velocidade.

### R11 — Ordem por cores no lugar de Jacobi; juntas e molas em paralelo

**Decisão**: o grafo de contatos e juntas do passo é colorido na GPU com o `GraphColorer` existente; o solve roda cor
a cor (Gauss-Seidel por cores). O que passar do teto de cores continua pela divisão de massa de hoje. As juntas e as
molas entram no mesmo grafo e deixam o fio único.

**A medir**: o custo de colorir a cada subpasso contra colorir por passo e reusar; o teto de cores.

### R12 — Ilhas

**Decisão**: rótulo de componente conexo na GPU sobre o grafo de contatos e juntas (propagação do menor rótulo com
salto de ponteiro, rodadas com orçamento). A ilha dorme e acorda inteira; o contato com um corpo acordado acorda a
ilha (corrige o defeito de hoje). O estado da ilha passa pelo canal temporal.

### R13 — Âncoras de atrito e contato persistente para partículas

**Decisão**: o contato persistente guarda o ponto de contato no referencial de cada participante; a deriva
tangencial entre os dois é corrigida dentro do cone de atrito. Para partícula contra sólido, o mesmo num pool no slot
da partícula (R7). O coeficiente vem do material (045), combinado dos dois lados.

#### R10–R13 — adendo da fase E: o passo do solver de corpos (2026-12-11 e 12)

**O passo.** Os contatos são procurados uma vez por passo, na pose do começo; o passo tem 8 subpassos, e em cada um a
velocidade (gravidade, campos, giroscópico, amortecimento por segundo), as molas e as juntas, os contatos com a
correção de penetração, a posição, e os contatos de novo sem a correção (o relaxamento; Catto, "Solver2D: Soft Step",
2024). A separação de cada contato em cada subpasso sai dos pontos presos aos dois corpos e do deslocamento deles desde
o começo do passo (`step_shift`): a pose velha dentro do passo, achada na fase D, deixa de existir. O deslocamento soma à
parte e a posição é arredondada uma vez — longe do centro do bloco o f32 da posição anda em dezenas de micrômetros, e a
soma direta perdia os deslocamentos pequenos (o caso do vórtice do `farOrigin` errava 2,7 mm a 10⁶ m; com a soma à
parte, 0,17 mm, abaixo do que a mesma diferença de partida dá na origem).

**R10 — a correção de penetração (T053, T054).** Medido na torre de 20 caixas e na pilha de 5 (posição do topo e o
corpo mais rápido depois de 4 s; o tremor numa pilha que devia estar parada):

| Correção                                    | Topo da torre (9,75) | Mais rápido     | Energia      |
| ------------------------------------------- | -------------------- | --------------- | ------------ |
| Viés de Baumgarte + correção a 0,1 (antes)  | desaba               | —               | sobe 3 778 % |
| Rígida (viés 0,2/h) desfeita no relaxamento | 9,73 a 9,79 m        | 0,6 a 0,7 m/s   | sobe         |
| Mole 60 Hz, 4 subpassos, 2 + 1 iterações    | 9,722 m              | 0,03 a 0,08 m/s | não sobe     |
| Mole 120 Hz (teto ¼ da taxa), 8 subpassos   | 9,743 m              | 0,03 a 0,05 m/s | não sobe     |

Fica o contato mole: frequência 120 Hz limitada a um quarto da taxa dos subpassos (60 Hz com 8 subpassos a 60 Hz),
amortecimento 10, velocidade de saída até 3 m/s, folga zero; 8 subpassos, 2 iterações e 1 de relaxamento. Com 4
subpassos a torre fica de pé por 10 s e desaba aos 12 s (o tremor cresce); com 8 fica 60 s.

**R13 — o atrito é do par.** Com o atrito em cada ponto de um contato de face, os quatro pontos ficavam com forças
tangenciais presas entre si (os impulsos de cada ponto trocavam de sinal a cada passo), alimentando um balanço da
pilha que não amortecia. O atrito passou a ser resolvido no centro do contato (as duas tangentes, com a soma dos
impulsos normais do par como carga) mais a torção em volta da normal (o cone com o raio do contato); o balanço da
pilha de 5 caiu de 0,1 m/s para menos de 0,01 m/s. Atrito estático e dinâmico no cone; a âncora é o centro do contato
preso aos dois corpos, e o deslizamento acumulado no passo volta pela mesma mola do contato. Na rampa a 25° (μ 0,5) a
caixa não anda em 60 s; a 32° desce a 0,1 % do analítico; a 30° com μ estático 0,7 e dinâmico 0,4 fica, e só com o
dinâmico desce a 0,1 %.

**R11 — a ordem por cores (T055, T057).** Os pares em contato são coloridos na GPU a cada passo: em cada rodada, cada
par sem cor disputa os corpos dele (duas chaves de 32 bits — a disputa não depende da ordem das invocações) e o que
ganha os dois toma a menor cor livre neles. Medido (pilhas do `rigidContacts`, mediana por quadro com leitura de
volta):

| Cena         | Pares  | Cores usadas | Sobra com 16 / 12 / 10 / 4 rodadas | Custo com 16 / 4 rodadas |
| ------------ | ------ | ------------ | ---------------------------------- | ------------------------ |
| pilha 10 000 | 18 650 | 9            | 0 / 79 / 510 / 8 127               | 8,65 / 7,35 ms           |
| pilha 1 000  | 1 001  | 2            | 0 em todas                         | 5,40 / 4,93 ms           |
| torre de 20  | 20     | 3            | 0 em todas                         | 5,47 / 4,88 ms           |

Teto de 12 cores e 16 rodadas. Colorir por passo e reusar entre passos não cabe: os contatos mudam a cada passo. A
coloração não é a do `GraphColorer` (ele lê o estado de volta na CPU a cada lote de rodadas e os intervalos das cores
para gravar os despachos): ficaram duas peças de coloração, e a unificação é a T055b. As juntas têm a coloração delas
(refeita quando o pool delas muda) e são resolvidas antes dos contatos; as molas, uma invocação por mola, somando em
ponto fixo. No smoke `joints`, o período do pêndulo ficou exato (antes −0,02 %), a dobradiça anda 0,10 cm (antes
0,76), o motor fraco dá 0,1 % do τ/I (antes −3,9 %).

**R12 — as ilhas.** O rótulo pelos pares, pelas juntas e pelas molas, com salto de ponteiro, 12 rodadas; cada meia
rodada lê uma cópia dos rótulos. O sono é da ilha: um corpo parado no meio de uma pilha que se mexe não dorme sozinho.

**A partida a quente (T059).** Uma série do canal temporal de duas fatias; a entrada guarda a identidade inteira do
contato. Com a mistura de 32 bits só, duas identidades com a mesma mistura se sobrescreviam conforme a ordem das
invocações — impulsos de partida trocados entre contatos, e o conjunto de contatos da pilha de 10 000 variava de uma
execução para outra a partir do passo 47.

**As partículas (T061).** Os solvers de posição ganham atrito contra sólido (Müller et al. 2014): o cubo elástico a
20° anda 0,01 cm em 5 s, a 40° desce a 3,4 % do analítico. E a reação de uma partícula no corpo passou a ter o teto do
que ela foi empurrada (a velocidade das posições do pano carrega o puxão das arestas, que não é contato): a esfera
sobre o pano ficava 1,6 cm acima dele; agora toca (15,00 cm do centro à partícula mais próxima, o contato).

**O custo.** `rigidContacts` 1 000 corpos: 3,7 ms por quadro antes da fase, 6 a 7,6 ms agora; 10 000: 7,5 antes, 7,3 a
9,2 agora (a medida varia entre execuções). O que subiu é a quantidade de despachos (8 subpassos × as cores), não o
trabalho por contato. A tabela de partida a quente dobrou de tamanho (32 bytes por entrada, a identidade inteira).

### R14 — Consultas

**Decisão**: `SpatialQueryFlow` lê `CollisionScene`. O raio e a forma varrida atravessam a árvore das formas com
teste exato por forma (não mais passos de distância por todos os colisores); o controlador de personagem usa a
consulta "formas perto do ponto".

### R15 — Orçamento em todo laço

**Decisão**: os laços listados no estado de partida ganham teto fixo com contador de estouro lido como os outros
(aviso, não silêncio). A repetição de troca atômica da tabela de partida a quente passa a sondagem com teto.

### R16 — Filtros

**Decisão**: camada e máscara por forma (dois `u32` na tabela de formas), testadas na fase larga; exceções por par
como juntas que desligam a colisão entre os dois corpos.

## O que do legado não volta

O solve em série num fio (R11 o remove também das juntas); o passo único sem subpassos; o corpo rígido por posição; o
grampo contra arremesso (o contato profundo no primeiro quadro separa pela velocidade limitada do impulso separado,
R10).
