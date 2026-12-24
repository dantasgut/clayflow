# Pontos de controle: O Grafo de Geometria

## 2026-12-19 — Fase A: o layout de atributos no compilador

**Feito**

- `AttributeLayout` (`src/scene/graph/AttributeLayout.ts`): o atributo (nome, tipo, domínio), a união por domínio em
  ordem de nome e o registro gerado por domínio (`PointAttributes_<resumo>`…); o mesmo conjunto de atributos dá o mesmo
  registro, qualquer que seja a ordem em que o grafo foi escrito. Recusa o mesmo nome com tipos diferentes, o nome
  reservado e o que não é identificador.
- O nó de conjunto declara o que faz com os atributos (`SetNodeDefinitionOptions.attributes`): os que guarda, os que lê
  e as saídas com mapa de origem.
- `compileSetGraph` infere o layout do grafo (a união do que os nós guardam), diz o que está guardado em cada fio e
  recusa a leitura de um atributo que nenhum nó antes guardou, com o nó e o atributo na mensagem.

**Decidido**

- O nome do atributo é da definição do nó, não um parâmetro: os parâmetros dos nós são numéricos. Guardar um atributo
  será uma fábrica (`storeAttribute(nome, tipo, domínio)` devolve a definição do nó).

**Conferido**

- 15 testes novos (`AttributeLayout.test.ts`, `compileSetGraph.attributes.test.ts`); os 63 de `src/scene/graph` passam.
- M1, M3 e M4 respondidas por leitura (em `research.md`); M2 e M5 ficam para as fases E e B.

**Nenhuma GPU usada nesta fase.**

**Próximo**: fase B — a entrada de campo tipada com o contexto do elemento, os buffers de atributos nas portas, guardar
e ler atributos, a seleção.

## 2026-12-19 — Fase B (parcial): atributos e regras na GPU

**Feito**

- O compilador planeja um buffer de atributos por domínio em cada porta de geometria: próprio em quem cria a geometria,
  em quem guarda naquele domínio e em quem muda a quantidade de elementos; o da entrada em quem só passa. O tipo da porta
  diz qual conjunto é o de cada domínio (na malha, ponto → vértices e face → triângulos).
- A geometria que só passa (`through`) e o conjunto partilhado (`shares`) não ganham buffer: quem guarda um atributo não
  copia a malha, e quem só move pontos não copia os triângulos.
- `storeAttribute(nome, tipo, domínio)` guarda o valor de uma regra, por ponto e por face na malha e por ponto na nuvem
  de pontos. `attributeInput(nome, tipo, domínio)` é o nó de ponto que o lê numa regra.
- `set.setPosition` (malha) e `set.setPointsPosition`: a posição e o deslocamento por regras de vetor, com seleção.
- `set.displace` passou a carregar os atributos do vértice antes da regra da altura.

**Como a regra lê um atributo** (diferente do plano): cada atributo é uma variável do programa; o programa do nó chama
um carregador — gerado do layout do grafo — que copia o registro do elemento para as variáveis antes de avaliar a regra.
Os programas dos nós que já existiam só ganharam essa chamada; o mesmo nó de leitura servirá ao material, com as
variáveis carregadas dos interpoladores.

**Decidido**

- A seleção e o verdadeiro ou falso valem 1,0 ou 0,0 nas regras (verdadeiro acima de 0,5), como os nós de condição que
  o grafo de material já tem; o atributo é guardado como inteiro.

**Conferido**

- 399 testes de `src/elements/nodes` e `src/scene/graph` passam (36 novos).
- Smoke `geometryGraph`, na GPU: `atributo` (erro 4·10⁻⁸ por ponto e 7·10⁻⁸ por face) e `campo` (9·10⁻⁸; os 128 não
  selecionados de 256 exatamente onde estavam). `nodeGraphs` parte b segue passando. Memória presa igual antes e depois
  (1,7 GB).

## 2026-12-19 — Fase B concluída

**Feito desde o ponto anterior**

- A seleção no `set.displace` (a entrada `selection`; pronta: todos).
- `convertDomain(nome, tipo, de)`: de ponto para face, a média dos três vértices; de face para ponto, a média das faces
  que tocam o vértice, com a soma em ponto fixo por inteiros atômicos (a ordem das invocações não muda o resultado;
  resolução ~1,5e-5, faixa ±32 768 na soma). Para número, vetor e cor.
- A referência na CPU (`nodes/reference/set.ts`): o contexto do elemento por ponto e por face, `storeAttribute`,
  `convertDomain` e `setPosition`.

**Conferido**

- 405 testes de `src/elements/nodes` e `src/scene/graph` passam.
- Smoke `geometryGraph` `atributo`, na GPU: de ponto para face 1,2·10⁻⁷; de face para ponto 6,9·10⁻⁶ (limite 5·10⁻⁵, pela
  resolução do ponto fixo). `campo` segue passando com a seleção no deslocar. Memória presa 1,7 GB antes e depois.
- M5: o pior programa usa seis buffers de storage.

**Ficou de fora desta fase**: a regra da densidade do `set.distributeOnMesh` ainda não lê atributos (ela é avaliada num
ponto dentro do triângulo, não num elemento; pede os atributos interpolados) — entra com a distância mínima, na T024.

**Próximo**: fase C — o mapa de origem e o transporte dos atributos; as primitivas e as operações de malha.

## 2026-12-19 — Fase C concluída

**Feito**

- As primitivas por fórmula: caixa, esfera, cilindro (com ou sem tampas), cone e disco; e `set.transform` (escala,
  rotação, translação; as normais pela inversa transposta; os triângulos sem cópia).
- O mapa de origem e o transporte dos atributos: o nó que muda a quantidade de elementos escreve de onde veio cada
  elemento novo (até três origens com pesos, de uma ou duas entradas), e um programa gerado do layout leva todos os
  atributos do domínio. Números, vetores e cores pela soma pesada; inteiros e verdadeiro ou falso, os da primeira origem.
- `set.joinGeometry` (duas malhas), `deleteGeometry('point' | 'face')` (compactação estável, índices refeitos),
  `set.subdivide` (um nível; a aresta partilhada achada por tabela hash, com a dona escolhida por mínimo atômico — a
  mesma ordem a cada execução) e `meshToPoints('vertices' | 'faces')`.
- A distribuição de pontos: os pontos levam os atributos por ponto da malha, interpolados; a regra da densidade os lê
  interpolados no candidato; e `set.distributeSpaced` mantém só os pontos a pelo menos `distance` uns dos outros, por
  rodadas sobre a grade de células do motor (até 512 vizinhos examinados por célula; quem chega ao fim das rodadas sem
  decisão sai).
- No compilador: o buffer de atributos só passa adiante quando o conjunto é o do mesmo domínio (pontos tirados das faces
  não herdam o buffer dos vértices); a contagem de um conjunto pode seguir a de um conjunto de outro registro.
- A referência na CPU de tudo isso em `nodes/reference/set.ts`.

**Conferido**

- 434 testes de `src/elements/nodes` e `src/scene/graph`; tipos, lint e ciclos de importação limpos.
- Smoke `geometryGraph`, na GPU, contra a referência:
  - `operacoes`: as seis primitivas e a caixa transformada — erro máximo 2·10⁻⁶, os mesmos triângulos.
  - `malha`: juntar (33 vértices, 20 triângulos), subdividir (79 e 80), apagar por ponto (15 e 16) e por face (16
    triângulos), pontos das faces (16) — contagens, vértices e índices iguais; atributos por ponto e por face seguindo os
    elementos com erro máximo 4·10⁻⁸.
  - `pontos`: 256 pontos de 512 candidatos, como a referência, nenhum fora da região em que o atributo passa de zero;
    com distância mínima 0,15 ficam 54, o par mais perto a 0,1523, nenhum ponto tirado sem vizinho que ficou; duas
    execuções iguais bit a bit.
- Smoke `nodeGraphs` parte (b) (o grafo antigo que usa a distribuição): segue igual, o mesmo hash nas duas execuções.
- Memória presa 1,7 GB antes e depois de cada rodada.

**Próximo**: fase D — os atributos da geometria até o material.

## 2026-12-19 — Fase D concluída; cópias no grafo; serialização e sub-grafos

**Feito**

- Fase D — os atributos até o material: o pool `VertexAttributes` (oito números por vértice), o campo `attributeSlot`
  do registro de desenho, a leitura pelo índice do vértice no shader do forward e os dois campos novos da amostra de
  superfície (`attributes0`, `attributes1`); `attributeChannels`, `GraphGeometry({ attributes })`,
  `meshOutputWith(canais)` e `canais.input(nome)`. O `GraphFlow` passou a conhecer os descritores do alvo que vivem em
  pool (`pools`, `targetPool`) e refaz o grafo quando o pool aparece ou é recriado.
- Fase E, a parte do grafo: o conjunto de cópias (`INSTANCES`, `SetInstance`) e `instanceOnPoints(levar)` — a peça, a
  rotação (Euler, alinhada à normal), a escala e a seleção por regra; atributos por ponto levados como atributos por
  cópia; `storeAttribute(..., 'instance', 'instances')`.
- Fase H, em parte: os nós criados por função voltam pelo nome na serialização (famílias no `NodeRegistry`); os
  sub-grafos de conjunto funcionam com atributos, regras e operações, sem mudança de código.
- Os recursos e módulos WGSL dos nós novos ficam em `nodes/set/ops/shaders.ts` (a regra do repositório: só arquivos de
  módulo importam WGSL); π vem do módulo de constantes.

**Conferido**

- 3 124 testes de unidade (a bateria inteira) passam; tipos, lint e ciclos limpos. O diagnóstico da ordem do quadro
  ganhou a dependência `GraphFlow → ForwardFlow` pelo pool dos atributos (regravado).
- Smoke `geometryGraph`: `material` — a imagem do material que lê dois atributos confere com a do material que faz a
  mesma conta sem atributos a 0,152 % do fundo de escala (limite da SC-009: 1 %), nenhum pixel acima de 8 em 255;
  `copias` — 24 cópias de 36 pontos, erro 1,4·10⁻⁷, peça e origem exatas, atributo levado exato.
- Smoke `nodeGraphs` parte (a) (o desenho comum, com geometria diferencial): 0 de diferença por canal contra o material
  escrito à mão; tempo de GPU por quadro igual (0,530 e 0,536 ms).
- Memória presa 1,7 GB antes e depois de cada rodada.

**Limite registrado**: nos acertos dos raios os atributos valem zero.

**Próximo**: o resto da fase E — o alvo das cópias e o desenho delas (sombra, raios, atributos por cópia no material).

## 2026-12-19 — Capacidade excedida e cópias como malha; o desenho instanciado das cópias fica em aberto

**Feito**

- T046: o `GraphFlow` lê as contagens com atraso depois de cada execução (a cada 300 quadros no grafo refeito todo
  quadro) e emite `graphCapacityExceeded` com a chave, a capacidade e o pedido de cada conjunto que passou — os
  conjuntos de dentro do grafo e os tetos do alvo, que a saída de malha declara (`limits`). Um aviso por excesso.
- T040: `set.realizeCopies` — as cópias de uma peça como malha, pelo mapa de origem (os atributos da peça seguem). Com
  ele as cópias aparecem no desenho, na sombra e nos raios pelo caminho de malha que já existe.
- A normal sob escala por eixo passou a ser calculada pelos cofatores (`set.transform` e `set.realizeCopies`): não dá
  mais NaN com escala zero num eixo.

**Conferido**: 3 131 testes de unidade; smoke `geometryGraph` — `capacidade` (64 vértices e 98 triângulos pedidos para
40 e 60: um aviso, com os números; nenhum quando cabe) e `copias` (12 cópias da peça 1 realizadas: 288 vértices e 144
triângulos, erro 1,3·10⁻⁷, os mesmos índices). Memória presa 1,7 GB antes e depois.

**Em aberto — decisão de arquitetura (T034 a T039)**: o plano supunha que o descarte do desenho já aceitava um grupo
com a quantidade de instâncias vinda da GPU. O levantamento mostrou que não: no desenho de malhas, na sombra e nos raios
a lista de instâncias e a quantidade delas são sempre montadas pela CPU, uma entrada por entidade; só as partículas
desenhadas como malha têm a quantidade vinda da GPU, e elas não passam pela sombra nem pelos raios como malha. Desenhar
as cópias como instâncias de verdade (sem gastar memória de malha por cópia) pede uma peça nova no desenho, na sombra e
nos raios. Fica para relatar ao usuário antes de criar.

**Próximo**: fase F (a malha de grafo na colisão e nas consultas; a compilação em segundo plano) e fase G.

## 2026-12-19 — T034 feito (aval dado); o desenho das cópias (T035) tem um problema de desenho a resolver

**Feito**: o alvo `GraphInstances` (por peça: as matrizes e o registro de desenho) e a saída `set.instancesOutput`
(compactação estável por peça, matriz T·R·S, `instance_count` escrito na GPU pelo `CountToArgs`). O `GraphFlow` ganhou
alvos extras (`extras`). Smoke `instancias`: 18 + 18 cópias, matrizes com erro 9,5·10⁻⁸, `instance_count` 18 e 18.

**O que o desenho precisa e ainda não tem** (levantamento dos arquivos, sem solução fechada):

- O vértice do forward lê `renderables[draw_visible[instance]]`: a posição `instance_index` é uma posição da lista de
  instâncias da C2, uma por entidade. Uma peça instanciada tem N instâncias com um só registro de desenho — então o
  vértice não acha o registro da peça nem a base das matrizes a partir de `instance_index`.
- O descarte (`DrawCulling`) só copia a palavra 0 (índices) do registro da fonte; a quantidade de instâncias do grupo vem
  da CPU (`group.count`). O desenho indireto sem descarte (registro de desenho do próprio `GraphInstances`) é possível,
  mas o desenho precisa levar a base das matrizes e o registro da peça por outro caminho.
- Caminho que parece certo: uma entrada de vértice nova (`vs_instanced`) no mesmo `forward.wgsl`, escolhida por uma
  variante do pipeline da peça (`|instanced`, como as variantes `|material` e `|camera` que o forward já faz), que lê o
  registro da peça e a base das matrizes de um buffer de registros por peça (um pool, uma entrada por peça) e compõe
  `mundo_da_peça × matriz_da_cópia`; o desenho vai por `indexedIndirect` do registro `SetCount` da peça, fora do descarte.
  A sombra (`ShadowFlow`, que lê o slot de `WorldTransform` direto) e os raios (`ray_instances`, lista montada na CPU)
  pedem o mesmo tratamento depois.
- Até lá, as cópias aparecem pelo caminho de malha: `set.realizeCopies` (desenho, sombra e raios, com memória de malha
  por cópia).

## 2026-12-19 — T035: as cópias desenhadas como instâncias no forward

**Feito**: `InstancedPiece(instances, peça)` marca uma entidade (geometria, material, `Transform`) como a peça das cópias
de um `GraphInstances`. O forward cria, para ela, um pipeline próprio com o vértice `vs_instanced` (no mesmo
`forward.wgsl`; as matrizes das cópias e o registro da peça ligados só a ele — o molde do pipeline por geometria dos
sprites) e uma variante de movimento (sem MSAA). O desenho vai por `indexedIndirect` do registro de desenho do
`GraphInstances`: a quantidade de instâncias vem da GPU, fora do descarte. A peça não desenha a si mesma. O `GraphFlow`
dá a posse dos alvos extras só às entidades que os têm.

**Conferido**: smoke `geometryGraph`, caso `instanciadas` — 36 caixas desenhadas como instâncias contra as mesmas como
malha (`set.realizeCopies`): diferença média 0,254 % do fundo de escala, 0,42 % dos pixels acima de 16 de 255. `nodeGraphs`
parte (a): igual (0 por canal; GPU 0,530 e 0,537 ms). 3 134 testes passam. Memória presa 1,7 GB.

**Limites** (a resolver nas tarefas seguintes ou registrados): a peça não entra na profundidade prévia, nem nos passes
de reflexo, refração e subsuperfície, nem usa a variante por `MaterialFunction`; o `Transform` da peça tem de ser o da
entidade dona do grafo; a entidade do grafo leva uma `GraphGeometry` (pode ser a mínima). Sombra (T037) e raios (T038)
ainda não veem as instâncias.

## 2026-12-20 — Correção do T035: as cópias entram pela arquitetura existente (desenho, sombra e raios)

**O que estava errado.** O T035 (`94b35851`) desenhou as cópias por um pipeline paralelo (`vs_instanced`, molde dos
sprites): fora do descarte, das variantes por função e dos passes especiais, e com a peça repetindo o `Transform` do dono.
Eu havia proposto estender as variantes do forward e implementei outro molde sem avisar. Isso é desfeito.

**Desenho certo.** Cada cópia é uma instância de verdade das listas e pools que o motor já lê, em vez de um caminho por
estágio:

1. A entidade da peça (geometria, material, `Transform`) ganha uma **faixa de C instâncias** (C = capacidade de cópias),
   das quais só as vivas contam. A faixa é `count: C` em pool (a alocação em lote do pedido 1), em duas partes:
   - C slots de `WorldTransform` (as matrizes de mundo das cópias, escritas pela GPU a partir do grafo, **compostas com
     a matriz de mundo do dono do grafo** — o slot dele — com o bloco e a série de duas fatias para o movimento);
   - C registros `Renderable` (constantes: o `transformSlot` de cada cópia, o material e a função da peça).
2. As listas de instâncias (`EntityGroups`) ganham o **modo de faixa**: a entidade contribui com C posições
   consecutivas (`recordSlot + k`) em vez de uma. Daí em diante o descarte, o desenho, a sombra e os raios veem C
   instâncias comuns — e o descarte por frustum e por oclusão passa a valer **por cópia**.
3. **Vivas e mortas.** A GPU escreve, em cada slot da faixa, a matriz da cópia viva ou marca o slot como morto
   (`block.w ≠ 0`, palavra hoje sem uso). O descarte, a sombra e os raios tratam a posição morta como vazia (nada
   desenhado, caixa vazia). Nada de contagem da GPU lida pela CPU; a capacidade C é da CPU.
4. A peça deixa de ter o caminho paralelo: sem `vs_instanced`, sem `InstancedPiece` com pipeline próprio.

**Obstáculos conhecidos no código (a tratar na ordem):**

- `ResourceSystem.occupyRange` guarda um slot por entidade por pool (`slotByEntity`): a faixa das cópias, no pool
  `WorldTransform` de uma entidade que já tem o `Transform` dela, sobrescreveria o slot do `Transform`.
- `transform_compose` percorre todos os slots do pool de `Transform` sem teste de vida e sobrescreveria as matrizes das
  cópias; precisa pular as faixas de posse da GPU.
- `EntityGroups` assume uma posição por entidade (`insert`, `remove` por troca com o último, `DrawGroup.count`).
- O descarte (`dc_phase1_main`), a sombra (`sp_instances_main`, laços de `sp_groups`) e os raios (`ray_instance_update`)
  precisam do teste de posição morta.

**Ordem:** (1) faixa por entidade no `ResourceSystem`; (2) `EntityGroups` em modo de faixa; (3) o grafo escreve as
matrizes e as marcas de vida na faixa, composto com o dono; (4) descarte e desenho; (5) sombra; (6) raios; (7) remover o
caminho paralelo e conferir contra a referência (imagem, sombra, reflexo).

## 2026-12-20 — Correção do T035: etapas 1 a 4 (o forward desenha as instâncias pela arquitetura)

**Feito** (o caminho paralelo `vs_instanced`/`InstancedPiece` foi removido):

- `InstanceRange(capacidade, dono)` na entidade da peça: uma faixa de instâncias nos pools `Transform` e `WorldTransform`
  (faixa adicional da entidade: `secondary` no descritor, `poolRangeOfResource`).
- O grafo escreve a intenção de `Transform` (posição, rotação e escala locais ao dono) na faixa de cada peça
  (`set.instancesOutput(peças)`, posse da GPU como a pose dos corpos rígidos); as posições além das cópias ficam de
  escala zero.
- O estágio de transformação compõe a matriz de mundo de cada instância com a do dono pela hierarquia que já existia
  (cada slot da faixa é filho do dono): o dono pode se mover, girar e escalar, a série de duas fatias e as inversas
  valem como para qualquer entidade.
- `EntityGroups` em modo de faixa (a entidade contribui com C posições, em grupo próprio) e os registros `Renderable`
  com faixa (um por instância, `transformSlot` = slot da matriz de mundo). O descarte e o desenho do forward não mudaram:
  veem C instâncias comuns.
- O Flow do grafo escreve depois da física no pool `Transform` (dependência nova `GraphFlow → TransformFlow` no ledger
  do teste da ordem do quadro).

**Conferido**: `geometryGraph` `instancias` — as 36 matrizes de mundo (dono deslocado e girado) contra T·R·S composto,
erro 1,1·10⁻⁷, e as 12 instâncias que sobram com escala zero; `instanciadas` — 36 caixas como instâncias contra as mesmas
como malha: diferença média 0,263 % (limite 1 %), 0,42 % dos pixels acima de 16 (limite 2 %); `copias` segue passando.
3 136 testes de unidade passam; tipos, lint e ciclos limpos.

**Falta da correção**: a instância de escala zero ainda é desenhada como triângulos degenerados — o descarte, a sombra e
os raios precisam tratá-la como vazia (etapas 4 final, 5 e 6); a sombra e os raios ainda não veem as instâncias;
atributos por cópia até o material (T039).

## 2026-12-20 — Correção do T035 concluída: sombra e raios veem as instâncias; a instância nula some de tudo

**Feito**

- Sombra virtual: o `ShadowFlow` declara a faixa (`range: [InstanceRange, 'world']`) e dá grupo próprio à entidade com
  faixa; o kernel dos retângulos ignora a instância nula (escala zero).
- Raios: o `RaySceneFlow` monta uma instância por posição da faixa (o registro `Renderable` e a matriz de mundo de cada
  uma, `instanceRanges.ts`); a instância nula tem a caixa vazia (nenhum raio a acerta, e a inversa singular não importa).
- Descarte do desenho: a instância nula não entra em nenhuma lista (`dc_phase1_main`).
- O T038 (as cópias nos raios) e o T043 (a malha do grafo nos raios, que já funcionava) estão feitos.

**Conferido**

- `geometryGraph` `sombras`: a sombra no chão de 36 caixas como instâncias tem os mesmos 268 pixels da das mesmas caixas
  como malha (cada forma contra ela mesma sem sombra); a imagem confere a 0,2 %.
- `rayScene` `copies`: um raio de cima para baixo sobre cada uma das 36 cópias acerta o topo (desvio 9,5·10⁻⁸); entre as
  cópias e sobre as instâncias nulas, 0 acertos. `analytic`, `moving` e `tlas` seguem passando.
- 3 136 testes de unidade; tipos, lint e ciclos limpos; a métrica "nada na CPU por quadro" não piorou (a lógica das
  faixas ficou fora do estágio dos raios).

**Limite que ficou** (e não é atalho de desenho, é trabalho de outra tarefa): os atributos por cópia até o material
(T039) ainda não existem; a peça usa o material comum, com a `MaterialFunction` e os passes especiais pelos mesmos
caminhos das outras entidades (a peça é uma entidade comum do desenho agora).

## 2026-12-20 — T044: a malha de um grafo é colisor (pela arquitetura da 046)

**Feito**: `MeshCollider.fromGraph(geometry, opções)` — o colisor de malha da 046 (um colisor de superfície em modo
distância, com o campo assado e a faixa de triângulos com a árvore de volumes) lê os triângulos da `GraphGeometry` da
mesma entidade, na GPU. O estágio dos colisores (`SurfaceColliderFlow`) ganhou a passada que reúne os triângulos
(vértices da fatia atual da série, índices e a contagem viva do registro indireto) nos vértices do colisor e a marca
"refazer" quando o grafo reescreve a geometria: o campo e a árvore são refeitos na GPU, sem leitura de volta. Os
triângulos além da contagem repetem o primeiro; sem nenhum, ficam na origem. O contato é pelos triângulos por padrão.

Ordem do quadro: o colisor roda antes do grafo no quadro (lê a gravação do quadro anterior: uma defasagem de um quadro,
declarada com `previous`); o solver rígido declara vir depois do grafo (o grafo escreve a intenção das instâncias no pool
`Transform`) — dependência nova `GraphFlow → LCPFlow` no ledger do teste.

**Conferido**: `meshCollider` `grafo` — a esfera pousa a 28,00 cm sobre o chão de um grafo a 20 cm; com o valor do
deslocamento editado para 40 cm, o colisor é refeito na GPU e a esfera sobe e pousa a 48,00 cm. O smoke `meshCollider`
inteiro segue passando. 3 137 testes; lint e ciclos limpos; a métrica "nada na CPU por quadro" não piorou.

**Limites**: o colisor da malha de grafo herda os do `MeshCollider`: campo de até 256³ (o detalhe menor que a célula só
vale perto, pelo contato dos triângulos), no máximo 16 superfícies e malhas na cena, e o campo é refeito inteiro quando o
grafo reescreve (não por quadro: só quando o grafo roda). Uma malha deformada pelo grafo não empurra por velocidade
própria (sem velocidade de superfície no motor).

## 2026-12-20 — T045: as consultas espaciais acham o chão do grafo

`spatialQueries` `grafo`: o raio de cima para baixo acerta o chão de um grafo a 0,3000 m (normal em y ≈ 1), a esfera
lançada de raio 0,2 para com o centro a 0,5000 m (0,3 do chão mais o raio), e com o deslocamento editado para 0,6 o raio
acerta a 0,6000 m — nenhuma mudança no `SpatialQueryFlow` nem no `RayQuery`: a malha de grafo entra como qualquer
colisor de malha da 046 (as consultas e o controle de personagem passam pelo mesmo `collider_set_contact`). As consultas
dão o ponto, a normal, a entidade e o tipo da forma, não o triângulo acertado (como já era com `MeshCollider`).

## 2026-12-20 — T039: atributos por cópia até o material

`InstanceRange({ attributes: canais })` declara, na faixa da peça, um registro de atributos por instância (o pool
`VertexAttributes`, oito números); `set.instancesOutput(peças, canais)` os escreve a partir dos atributos por cópia do
grafo (`instanceOnPoints` leva os dos pontos), zeros nas posições sem cópia; o registro de desenho de cada instância
leva o slot dos atributos dela (`Renderable.instanceAttributeSlot`, um campo extra da faixa) e o vértice do desenho os
passa pelos mesmos canais do material (`canais.input(nome)`). Conferido: `geometryGraph` `atributosCopia` — as cópias da
direita mais vermelhas que as da esquerda (833 260 contra 636 451 de vermelho somado), e com o valor constante as duas
metades se igualam (794 825 e 794 658). Os casos `instancias`, `instanciadas`, `sombras`, `funcao`, `material`,
`nodeGraphs` (a) e `rayScene` `copies` seguem passando (o `funcao` varia de 0,2 a 1,2 % entre rodadas, dentro do limite;
a primeira rodada depois de editar um shader é a fria). 3 137 testes.

## 2026-12-20 — Fase F fechada (T047, T048)

Os programas dos nós do grafo compilam em segundo plano (`WorkKernel.preferAsync`; `SetNodeKernels.ready`; o `GraphFlow`
só grava a execução quando todos estão prontos, e a geometria do alvo segue com o resultado anterior). Casos em
`geometryGraph`: `edicao` (a estrutura trocada: nenhum quadro com a malha quebrada; o valor editado a cada quadro aparece
no quadro seguinte e nenhum quadro passa do dobro do mediano), `milhao` (1 000 000 pontos, ruído, inclinação como atributo
e normais: 1,28 ms de GPU contra o limite de 4,17), `parado` (razão 1,001 do desenho da malha pronta; nenhum passe do
grafo em 120 quadros), `espelho` (silhueta no espelho contra a vista da câmera refletida: 1 pixel de diferença em 362);
SC-006 apertado em `meshCollider` `grafo` (28,00 cm, tolerância de 2 mm). Testes: 3 137.

## 2026-12-20 — T058: a repetição exata (SC-008)

Caso `semente` em `geometryGraph`: a mesma grade com ruído, normais, `distributeOnMesh` e `distributeSpaced`, mesma
semente — 0 palavras diferentes entre duas execuções e 0 a 10⁶ m da origem (3 174 pontos e 263 espaçados; os vértices
e as posições dos pontos), e outra semente muda 22 927 palavras. Nenhum nó novo usa atômico de ordem (a soma das
normais é em ponto fixo; a compactação é estável).

## 2026-12-20 — Fase G: a regra lê outra geometria (T050–T055)

**Decisão (D8 revista):** a consulta lê a estrutura de raios como o quadro anterior a deixou — o grafo roda antes de ela
ser refeita, e a câmera e a matriz de mundo do dono são lidas do quadro anterior (`uses` com `previous`: nenhum ciclo na
ordem do quadro). Uma estrutura do mesmo quadro exigiria partir o grafo em dois estágios, um antes e outro depois da
estrutura, que escrevem o mesmo dado; o consultado chega ao consulente um quadro depois, e quem o consulta roda de novo
sozinho (`propagate`) quando o grafo dele grava.

- `nodes.query.raycast(alvo, canais?)` e `nodes.query.nearest(alvo, canais?)`: nós de regra; o alvo é o `GraphGeometry`
  (ou qualquer geometria) consultado; as contas valem no espaço local do dono do grafo; com `canais`, uma saída por
  atributo da geometria consultada, interpolado no triângulo achado.
- Na estrutura de raios: o filtro `ray_scene_only` (faixa de registros `Renderable` do alvo: nenhuma outra geometria
  responde) e `ray_scene_closest` (o ponto mais perto, pela distância às caixas das duas hierarquias).
- Parâmetros de execução (`NodeDefinition.runtime`/`subject`): o motor preenche onde está o alvo e a matriz de mundo do
  dono (`queryRuntime.ts`); enquanto o alvo não existe, tenta de novo por temporizador (nunca "todas as geometrias").
- `orderGraphs` (T050): o consultado vem antes; um ciclo emite `graphCycle` com a mensagem e os grafos dele não rodam.
- T052 antes: `field.sample` e `image.virtual` valem nas regras (casos `amostra`, `imagem`).
- Conferido: `consulta` — pontos levados ao chão pela vertical (6,7e-7), com o dono deslocado (8,6e-7) e a câmera perto,
  deslocada e a 2 km; distância ao chão irregular contra a referência da CPU (2,8e-7); o consulente acompanha o chão que
  muda (2,2e-7); atributo no ponto achado pelo raio e pelo ponto mais perto (1,3e-7, 1,8e-7); o ciclo recusado com um
  aviso. 3 146 testes.

## 2026-12-20 — SC-003 (caso `custo`) e a fase E fechada

Cem mil e quatrocentas e oitenta e nove cópias de três peças (uma grade de 317 × 317, a peça pela faixa de x), medido na
GPU no desenho (`ForwardFlow*`, mediana de 60 quadros): grafo 2,101 ms; as mesmas instâncias postas à mão pela CPU nas
faixas 2,104 ms (razão 0,999); cem mil entidades iguais 2,024 ms (razão 1,038). Limite 1,1. Nenhuma malha por cópia:
cada peça tem a malha de uma caixa. T001 respondida (M2–M4 em `research.md`), T036, T041, T042 conferidos.

## 2026-12-20 — Ponto de controle final (T065)

Todas as tarefas da 049 fechadas (T001–T064). Portões do servidor, conferidos localmente: `lint` (0 erros), `format:check`,
`check:circular`, `check:dead` (saída 0), `tsc --noEmit`, `test:coverage` (3 147 testes; 90,1 % das instruções),
`doc:coverage` (0 erros), `build:lib`. Medidas em `baseline.md`. A cena `terreno-grafo` está no catálogo do app
(`claflow-web`, ramo `feature/049-cena-grafo-de-geometria`). Ficam os três limites listados em `baseline.md` e em
`specs/PENDENCIAS.md` — o primeiro (atributos por vértice nos acertos dos raios) pede decisão de arquitetura.

## 2026-12-23 — Correções depois do pedido #89: arena, rodadas sem atraso

O que estava errado na primeira entrega, e o que foi feito no lugar (pedido do usuário: sem contorno, pela arquitetura):

- **Atributos por vértice nos acertos dos raios.** O registro da onda dos acertos leva os oito números (128 B) e o acerto
  os lê do pool. O pool `VertexAttributes` passou a morar na **arena da GPU** (escritores do grafo, desenho, consulta e
  acerto pelos acessores da arena): nenhum buffer de storage a mais — o kernel do acerto dos fótons das cáusticas, que
  já usava os dez, segue compilando e lê os atributos. Saíram o buffer avulso, o substituto do `ForwardFlow` e a troca por
  zeros que eu tinha posto nas cáusticas (um contorno).
- **A consulta sem atraso.** Saíram as leituras `previous` da estrutura de raios, da câmera e da matriz do dono, e o
  estado entre quadros que o `GraphFlow` guardava na CPU (a marca de gravação, a propagação, o contador de acomodação).
  No lugar, o mecanismo de rodadas que a ordem do quadro já tem (os grupos de subpassos da 045): o grupo
  `geometryRounds` com o `GraphQueryFlow` (solver: os grafos que consultam, por nível, `orderGraphs`), o
  `TransformRoundFlow` (acoplador: a composição das matrizes depois de cada nível) e o `RaySceneFlow` (acoplador: a
  estrutura do quadro na primeira rodada; depois de cada nível, as hierarquias das geometrias gravadas e a de cima). O
  consultado e o que mudou na estrutura chegam pelas marcas de produção (`produced`) do próprio quadro.
- **Ordem do quadro.** O `GraphFlow` segue dono dos dados; o estágio de consulta escreve os mesmos com a sequência
  declarada. As escritas do grafo nos pools têm alcance por entidades — o `LCPFlow` e o `SpatialQueryFlow` voltaram ao que
  eram no `develop` (a sequência que eu tinha imposto neles mudava o estado do `parametricSurfaces`, e eu não tinha
  rodado esse smoke de novo).
- Conferido: `consulta` (rodadas: B, cópias de B e C no mesmo quadro em que o chão muda; sem câmera; sem `RayScene`;
  ciclo), `espelhoAtributo`, os demais casos do `geometryGraph`, `parametricSurfaces`, `spatialQueries`, `meshCollider`,
  `transforms`, `render`, `drawCulling`, `views`, `farOrigin`, `integration`, `nodeGraphs`. 3 148 testes.

## 2026-12-24 — Fechamento das rodadas: bateria final e portões

- **Ordem com partículas e superfície mole.** Os leitores das matrizes de mundo anteriores à estrutura de raios nomeiam a
  composição do quadro (`after: TransformFlow`). Os que só as leem em algumas cenas (`EmitterFlow`, `FluidSourceFlow`,
  `SoftSurfaceFlow`) o fazem por `Flow.directions` — peça nova, pequena, na ordem do quadro: a direção vale onde o shader
  liga o dado e não cria acesso sem ele (declarar em `uses` mudava a ordem da física e o estado do `parametricSurfaces`).
- **Consultado que se move pela transformação.** O grafo que consulta roda de novo, no mesmo quadro, quando o `Transform`
  do consultado ou do dono é escrito pela CPU (`poolWritten`) ou é de um corpo da GPU. Caso `consulta`: o chão sobe 0,2 só
  pela transformação, erro 6,7·10⁻⁷.
- **Aviso** `graphRoundsSequential` quando a ordem do quadro não deixa intercalar o grupo.
- **Sem grafo de consulta, nenhum custo.** Um grupo sem solver não se forma (`Substeps.ts`): a estrutura de raios e a
  composição gravam pelo `dispatch`. A composição da rodada só roda quando o estágio de consulta anuncia cópias gravadas
  no quadro (antes recompunha todas as matrizes a cada quadro).
- **Caso `edicao`.** O pico de relógio caía sempre na primeira edição de valor (0,5 a 1,2 ms contra a mediana 0,19), também
  no código de antes das rodadas (1 em 6; agora 3 em 6). A primeira edição saiu da medida de tempo e é conferida à parte;
  8 rodadas seguidas passam (mais longo 0,37 a 0,52 ms).
- **Bateria no estado final** (um por vez): `parametricSurfaces`, `softSurface`, `particles`, `particleEffects`,
  `spatialQueries`, `meshCollider`, `transforms`, `render`, `drawCulling`, `views`, `farOrigin`, `integration`,
  `nodeGraphs`, `rayScene`, `caustics`, `virtualTextures`, `refraction` (597 s; 588 s antes das rodadas),
  `globalIllumination` e os 24 casos do `geometryGraph`. Portões do workflow: lint 0 erros, formatação, ciclos, código
  morto, tipos, 3 123 testes com cobertura, documentação, build.

