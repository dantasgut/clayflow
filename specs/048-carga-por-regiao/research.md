# Research: Carga por região, carga à frente da câmera e nível de detalhe

**Data**: 2026-12-19 · **Base**: `develop` em `4005f9c6`

Levantamento por leitura do código (três leituras em paralelo, conferidas por amostragem). Nada foi medido aqui: o que
depende de medida está marcado em "A medir antes de fechar o desenho".

## 1. O que existe

### 1.1 Carga sob demanda por páginas

| Sistema           | Quem pede                          | Prioridade                      | Orçamento por quadro  | A aplicação participa? |
| ----------------- | ---------------------------------- | ------------------------------- | --------------------- | ---------------------- |
| Texturas virtuais | A GPU marca a página usada         | Na GPU: do grosso ao fino       | 64 páginas (teto 256) | Sim, por eventos       |
| Sombras virtuais  | A GPU, pela profundidade da cena   | Na GPU: grosso ao fino, rodízio | 256 páginas           | Não                    |
| Nuvens            | Ninguém: janela em volta da câmera | Na GPU: idade                   | 128 / 128 / 200       | Não                    |
| Campo dos fluidos | A GPU, refeito a cada quadro       | Nenhuma                         | A capacidade          | Não                    |

- Só as texturas virtuais têm o ciclo de que a região precisa: a GPU monta a fila (`vt_pages.wgsl`), a lista volta
  pela leitura atrasada da C2 (`VirtualTextureFlow.loadsRead`), o motor emite `virtualTextureRequest` e a aplicação
  responde com `virtualTextureDelivery` quando puder (`EventMap.ts`).
- Comum aos quatro: só a soma de prefixos (`pages/page_alloc.wgsl`) e a série por páginas da C2
  (`HistoryShape.pages`). Tabela, idade, fila e orçamento são cópias por sistema. Não há peça genérica de "páginas com
  pedido".
- A prontidão (`EngineReadiness`) não enxerga páginas pendentes: `whenReady` resolve com páginas por chegar.

### 1.2 Pools, memória e envio

- A alocação é do `ResourceSystem`: lista de livres por pool (`FreeRanges`, first-fit, junta vizinhos ao liberar),
  crescimento por dobra com cópia na GPU (`growPool`, evento `poolReallocated`), arena única (`PoolArena`).
- **Os pools só crescem.** Não há encolhimento nem desfragmentação; a memória de quem saiu volta à lista de livres,
  nunca ao sistema.
- **Não há inserção nem remoção em lote.** `World.insert` e `World.remove` trabalham por entidade e emitem um evento
  por entidade. A ADR 0001 deixou `insertMany`/`removeMany` de fora.
- **A conta total de memória existe** (`GpuResourceStore`: bytes de buffers e de texturas, `memoryUsage(topN)`), com
  teto e aviso único (`memoryBudgetMB`, `memoryWarning`). Não há conta por região: um pool inteiro é um buffer só.
- **Não há orçamento por quadro** no envio (`flushDirty` envia todo o pendente) nem na compilação.
- A compilação em segundo plano existe por pipeline (`preferAsync`, `verify`); o `ForwardFlow` e o `ShadowFlow` têm a
  opção e os padrões do aplicativo não a ligam.
- O kernel `Compaction` compacta listas de índices por predicado; ninguém o usa para mover registros de pool.

### 1.3 Desenho, nível de detalhe e sombras

- O desenho é conduzido pela GPU (`DrawCulling`, `draw_cull.wgsl`): os grupos são (geometria, material, topologia,
  orientação, função de material); o descarte por campo de visão e por oclusão escreve a lista de visíveis e os
  argumentos indiretos de cada grupo. A caixa é por grupo; não há dado por cópia além da matriz de mundo.
- **Não existe nível de detalhe de malha.** O único análogo é a malha adaptativa das superfícies paramétricas
  (`surface_adapt.wgsl`): nível por retalho pelo erro de corda e pelo tamanho na tela em todas as vistas, com um viés
  que faz o total caber num orçamento de triângulos.
- **Não existe `InstanceSet`.** As cópias de uma peça são entidades que caem no mesmo grupo de desenho.
- A sombra (`ShadowFlow`, slot `casters`) e os raios (`RaySceneFlow`, uma estrutura por geometria) têm listas
  próprias, separadas da do desenho.

### 1.4 Simulação parada e vistas

- O sono dos corpos (045): a marca `asleep` no registro do corpo; os solvers continuam despachados e pulam a partícula
  (`body_sleeping`). O corpo que dorme não sai de lista nenhuma: custa uma invocação que retorna cedo.
- A parada de estágio (043, `ctx.idle()`) vale para o estágio inteiro, não por entidade.
- Fora das camadas de colisão (046), não há máscara nem grupo por entidade que um solver consulte.
- As câmeras de todas as vistas estão no pool `CameraMatrices` (posição, bloco, deslocamento desde o quadro anterior,
  marca de câmera desenhada). A malha adaptativa já percorre esse pool na GPU.

## 2. Decisões

### D1 — A região é um Resource com registro na GPU; o conteúdo dela são entidades comuns

- **Decisão**: `Region` (C3) declara o volume (em blocos, 044), a fonte do conteúdo e o estado. Um registro por região
  num pool (`RegionRecord`: caixa, estado, nível, carimbo) fica visível aos kernels. Carregar uma região é inserir as
  entidades dela no mundo; descarregar é removê-las.
- **Por quê**: tudo o que o motor sabe desenhar e simular já é entidade com Resources; uma estrutura paralela para
  "conteúdo de região" duplicaria o mundo. O registro na GPU é o que deixa o descarte e os solvers consultarem a região
  sem trabalho por quadro na CPU.
- **Alternativa descartada**: a região como página de um atlas (ADR: "residente por páginas"). As páginas dos quatro
  sistemas guardam dados homogêneos de tamanho fixo; o conteúdo de uma região é heterogêneo (malhas, corpos, luzes). O
  que se reusa das páginas é o ciclo (pedido na GPU, leitura atrasada, evento, orçamento) e a soma de prefixos.

### D2 — Grupo de alocação nos pools (peça nova da C2)

- **Decisão**: a C2 ganha o **grupo de alocação**: as entidades inseridas sob um grupo recebem faixas de um bloco
  contíguo reservado para o grupo em cada pool; o grupo é liberado de uma vez; a C2 sabe quanto o grupo ocupa.
- **Por quê**: é a decisão da ADR ("faixas contíguas por região") e resolve três coisas com uma peça: a descarga em
  bloco sem fragmentar, a conta de memória por região e a realocação de uma região inteira (D8).
- **Alternativa descartada**: deixar o first-fit espalhar as entidades. Depois de muitas cargas e descargas de regiões
  de tamanhos diferentes, a lista de livres fica em pedaços e o pool cresce sem necessidade.
- **É mudança de arquitetura**: relatada ao usuário antes de criar.

### D3 — A carga é medida pelo que se insere por quadro; nenhuma parte aparece antes de todas

- **Decisão**: a fila insere o conteúdo de uma região aos poucos, até o orçamento do quadro (bytes de registro e de
  malha estimados pelos esquemas, e programas novos). As entidades entram escondidas e sem simular; a região passa a
  `pronta` — e aparece inteira — quando tudo foi inserido e os programas dela compilaram.
- **Por quê**: o envio da C2 não tem orçamento e a inserção não tem lote. Medir na origem (quantas entidades entram no
  quadro) dá o orçamento sem mexer no envio, e o estado da região no registro da GPU dá o "aparece inteira".
- **A conferir**: o custo de CPU de inserir e remover N entidades num quadro (ver a seção 3). Se for alto, entra a
  inserção em lote na C2, que a ADR tinha deixado de fora.

### D4 — A prioridade é calculada na GPU e volta pela leitura atrasada

- **Decisão**: um kernel lê as câmeras de todas as vistas (posição e deslocamento) e os registros das regiões, e
  escreve o nível pedido de cada uma (fora, desenhada, simulada) com a folga da fronteira, e a lista ordenada do que
  mudou. A lista volta pela leitura atrasada da C2; a CPU só age quando ela muda (evento), como nas texturas virtuais.
- **Por quê**: com milhares de regiões declaradas, decidir na CPU a cada quadro contraria "nada na CPU por quadro". O
  atraso de um ou dois quadros não pesa: a carga leva muitos quadros.
- **Anéis**: `RegionRings` (C3), um por cena: os alcances de "simulada" e de "desenhada", a folga e o orçamento.

### D5 — Os dois níveis pela tabela de regiões: o descarte e os solvers a consultam

- **Decisão**: cada entidade de uma região leva o índice da região (`RegionMember`, um registro por entidade). O
  descarte do desenho esconde a cópia cuja região não está pronta. O registro do corpo recebe a marca de "região sem
  simulação", e os solvers a tratam como o sono (o mesmo `body_sleeping`), sem poder acordar.
- **Por quê**: troca de nível é um registro escrito; nada é reenviado nem recompilado. Reusa o caminho do sono (045).
- **Custo conhecido**: o corpo parado ainda custa uma invocação que retorna cedo. Se a SC-009 não fechar com isso, o
  passo seguinte é tirar das listas de trabalho as faixas das regiões paradas (as faixas são contíguas pela D2).
- **A fronteira (FR-020)**: o corpo dinâmico simula enquanto a posição dele estiver dentro do volume de alguma região
  simulada; ao sair, congela onde está (dorme sem poder acordar) até uma região simulada cobri-lo de novo. Os
  colisores das regiões só desenhadas continuam na grade de colisão para o que chega da região vizinha (o chão de uma
  região só desenhada segura o corpo que cruza a fronteira no quadro em que ele congela).

### D6 — O nível de detalhe no descarte do desenho, pelo erro na tela

- **Decisão**: `GeometryLevels` (C3) dá a uma entidade as versões da geometria, cada uma com o erro geométrico em
  metros. O descarte do desenho calcula, por cópia, o erro projetado na tela e manda a cópia para o grupo da versão que
  fica dentro do limite (padrão: 1 pixel); a mais simples que ocuparia menos que o mínimo de pixels não é desenhada.
- **Sem transição cruzada**: com o erro abaixo de um pixel a troca não deveria aparecer. A SC-008 mede isso; se
  falhar, entra a troca pontilhada resolvida pelo antisserrilhado temporal.
- **Sombra e raios**: o nível escolhido por cópia fica publicado (um registro por cópia); o `ShadowFlow` e o
  `RaySceneFlow` passam a lê-lo, para a sombra e o reflexo serem os da malha que se vê.
- **Por quê**: o descarte já percorre as cópias na GPU e já escreve os argumentos por grupo; escolher o grupo ali não
  cria estágio novo.
- **Alternativa descartada**: agrupamentos de triângulos com hierarquia (como o Nanite). É outra arquitetura de
  desenho; fica para depois, se o nível por peça não bastar.

### D7 — A memória: a conta total que existe, mais a conta por grupo e o teto ativo

- **Decisão**: a conta por região é a soma das faixas do grupo de alocação dela (D2) e dos buffers e texturas próprios
  dos Resources dela. O teto dos anéis é ativo: perto dele, a fila descarrega as regiões de menor prioridade antes de
  carregar outras; se nem o anel de perto couber, avisa (`regionMemoryShort`) e segue com o que couber.
- **"Devolver a memória"** quer dizer voltar a ficar livre para outra região. A capacidade dos pools só diminui com a
  D8.

### D8 — A reorganização move grupos inteiros, pela troca de slot que a C2 já sabe fazer

- **Decisão**: quando os blocos livres não servem a uma região nova, a C2 realoca grupos de alocação para o começo do
  pool (cópia na GPU, sem leitura de volta) e avisa os estágios pela transição de slot trocado que já existe; quando a
  ocupação cai abaixo de um limiar, o pool encolhe. Um número limitado de grupos por quadro.
- **Diferença da ADR**: a ADR previa o kernel `Compaction` com tabela de remapeamento na GPU. A C2 conhece os slots de
  cada grupo; mover o grupo inteiro não precisa de remapeamento na GPU nem de leitura de volta.

### D9 — A fonte do conteúdo: eventos, como as texturas virtuais; a regra com semente escreve cópias na GPU

- **Decisão**: `regionRequest` (o motor pede) e `regionDelivery` (a aplicação entrega as entidades, quando puder);
  `regionQueued`, `regionReady`, `regionUnloaded`, `regionFailed`. A regra com semente (`RegionGenerator`) é uma função
  WGSL do autor, no molde dos pontos de extensão, que escreve as cópias de peças declaradas nas faixas reservadas da
  região.
- **A conferir**: como uma entidade com `count: N` vira N cópias desenhadas e descartadas uma a uma (ver a seção 3).

### D10 — A prontidão por região

- **Decisão**: a região fica pronta quando todo o conteúdo foi inserido e nenhum programa trazido por ele está
  pendente. A C2 passa a dizer quais pendências pertencem a um grupo de alocação.
- **Primeira versão aceitável**: enquanto a C2 não separar as pendências por grupo, a região espera a fila de
  compilação inteira esvaziar; regiões carregando ao mesmo tempo esperam umas pelas outras.
- Os estágios de desenho passam a compilar em segundo plano (`preferAsync`) quando a cena tem regiões.

## 3. A medir antes de fechar o desenho

| #   | Pergunta                                                                                 | Como                                           |
| --- | ---------------------------------------------------------------------------------------- | ---------------------------------------------- |
| M1  | Quanto custa na CPU inserir e remover 1 000 e 10 000 entidades num quadro?               | Teste de unidade com o relógio, sem GPU        |
| M2  | Uma entidade com `count: N` desenha N cópias pelo `DrawCulling`?                         | Leitura do `ForwardFlow` e um teste de unidade |
| M3  | Quanto custa por corpo a invocação que retorna cedo no sono?                             | Smoke curto, um caso, razão na mesma rodada    |
| M4  | A transição de slot trocado cobre todos os estágios que guardam slots em tabelas da GPU? | Leitura dos estágios                           |

## 4. Riscos

- **A máquina de desenvolvimento**: a memória de GPU ficou presa duas vezes por smokes pesados (2026-12-16 e 19). Os
  smokes desta spec são casos pequenos, um por vez, com o teto de memória conferido antes e depois; o percurso de 20 km
  usa regiões sintéticas leves.
- **A D2 e a D8 mexem no coração da C2** (a alocação dos pools). Cada uma entra com testes de unidade da C2 antes de
  qualquer estágio depender dela.
- **O custo do corpo parado** (D5) pode não fechar a SC-009 em cenas muito grandes; o passo seguinte está descrito.
- **A coerência da sombra e dos raios** com o nível de detalhe (D6) toca dois estágios grandes; entra depois de o
  desenho estar certo e medido.
