# Feature Specification: Ordem do quadro por dependências declaradas

**Feature Branch**: `feature/043-ordem-do-quadro-por-dependencias`

**Created**: 2026-12-05

**Status**: Draft

**Input**: User description: primeiro item da fila decidida em 2026-12-05 (ROADMAP 5.4 e 5.6) — a infraestrutura do
renderizador unificado antes da água em grande escala: "Topo o 1 da recomendação". É o pedido 5 da
[ADR 0001](../adr/0001-pedidos-morphsociety.md), "dívida da constituição". Para todas as specs da fila: "Faça
checkpoints periódicos, para manter o histórico e evolução da implementação".

## Contexto e Problema

Um quadro do motor é feito por estágios — hoje 47 — que calculam a física, as transformações, as sombras, a luz, o
desenho e o pós-processamento. Cada estágio lê o que outros escreveram. A ordem em que eles rodam é, portanto, uma
questão de correção: quem lê tem de rodar depois de quem escreve.

Hoje essa ordem não sai do que os estágios leem e escrevem. Sai de três coisas empilhadas: seis fases fixas, um número
de prioridade dentro da fase e, no empate, a ordem em que os estágios foram registrados. Cada estágio novo recebe um
número escolhido à mão para caber entre dois vizinhos, com um comentário do tipo "depois de X, antes de Y". O
levantamento de 2026-12-05 mostra o estado disso:

- as prioridades vão de 1000 a −100, e uma delas já é fracionária (−70,5) porque não havia inteiro livre entre −70 e
  −71;
- há empates decididos de propósito pela ordem de registro, e um estágio que roda antes dos que deveria suceder — e só
  está certo por acidente do que ele mede;
- existe uma segunda ordem escondida, a da preparação do quadro, que segue a ordem em que os estágios foram criados e
  não a do quadro;
- o que os estágios declaram que usam não diz se leem ou se escrevem, e muita leitura não é declarada em lugar nenhum:
  o desenho lê a luz rebatida, a névoa, as sombras, o céu e as nuvens sem que isso conste do que ele declara, e cerca
  de 50 arquivos alcançam os dados de outros estágios por fora de qualquer declaração;
- um estágio guarda o quadro anterior copiando dados à mão antes que os outros os alterem, o que a constituição proíbe
  (Princípio VII) e só funciona porque ele tem a prioridade mais alta do quadro.

A constituição já diz o que deve valer (Princípio IV): "a ordenação entre passes/flows DEVE ser explícita por
dependência declarada, não implícita pela ordem de registro". O motor não cumpre.

O custo aparece a cada spec: a 034, a 041 e a 042 acrescentaram estágios encaixando números. E trava o que vem a
seguir: o estágio temporal único, as várias vistas, a carga por região e a água em grande escala pedem que o
renderizador seja tratado como um sistema só — saber, para cada dado do quadro, quem o escreve, quem o lê e quando.

## User Scenarios & Testing _(mandatory)_

Quem usa esta spec é quem escreve estágios: o desenvolvedor do motor e o autor de uma aplicação que registra os seus.

### User Story 1 - O estágio declara o que lê e escreve, e a ordem sai disso (Priority: P1)

Quem escreve um estágio declara cada dado que ele lê e cada dado que ele escreve. O motor monta, dessas declarações, a
ordem do quadro: quem escreve um dado roda antes de quem o lê no mesmo quadro. Não há número de prioridade a escolher
nem comentário de encaixe a manter.

**Why this priority**: é a regra da constituição e a base de tudo o mais nesta spec; sozinha já acaba com os encaixes.

**Independent Test**: registrar os 47 estágios atuais só com as declarações, sem prioridades de ordem, e comparar a
ordem produzida com a de hoje.

**Acceptance Scenarios**:

1. **Given** os estágios atuais com as leituras e escritas declaradas, **When** o quadro é montado, **Then** todo
   estágio roda depois dos que escrevem o que ele lê no mesmo quadro, e as imagens e trajetórias dos testes existentes
   não mudam.
2. **Given** um estágio novo que lê um dado já escrito por outro, **When** ele é registrado em qualquer ponto do
   código, **Then** ele roda depois do escritor sem que nenhum outro registro seja tocado.
3. **Given** um estágio que lê um dado do quadro anterior, **When** o quadro é montado, **Then** essa leitura não cria
   dependência de ordem com quem escreve o dado neste quadro.
4. **Given** dois estágios que escrevem o mesmo dado no mesmo quadro (os que desenham no mesmo alvo, um depois do
   outro), **When** eles declaram a sequência entre si, **Then** a ordem a respeita; **When** não declaram, **Then** a
   montagem falha dizendo quais são os dois e qual é o dado.

---

### User Story 2 - O erro de ordem aparece na montagem, com nome (Priority: P1)

Quando as declarações não fecham — um ciclo, um dado lido que ninguém escreve, um estágio que alcança um dado que não
declarou —, o motor recusa a montagem e diz quais estágios e quais dados estão envolvidos. Hoje esses erros viram um
quadro errado ou atrasado, descoberto olhando a imagem.

**Why this priority**: sem isso a declaração é só documentação; é a verificação que a torna a fonte da ordem.

**Independent Test**: montar quadros com cada erro de propósito e conferir a mensagem.

**Acceptance Scenarios**:

1. **Given** dois estágios em que cada um lê, no mesmo quadro, o que o outro escreve, **When** o quadro é montado,
   **Then** a montagem falha nomeando os estágios e os dados do ciclo.
2. **Given** um estágio que usa um dado sem tê-lo declarado, **When** ele roda, **Then** o erro nomeia o estágio e o
   dado.
3. **Given** um estágio que lê neste quadro um dado que nenhum estágio presente escreve, **When** o quadro é montado,
   **Then** o motor avisa quem lê e o que falta, e o estágio não roda com dado inválido.

---

### User Story 3 - A preparação do quadro segue a mesma ordem (Priority: P2)

Antes de gravar o quadro, cada estágio tem um momento de preparação em que decide o que vai produzir. Essa preparação
passa a seguir a mesma ordem do quadro, de modo que um estágio que depende do que outro vai produzir já encontra essa
decisão tomada.

**Why this priority**: hoje é uma ordem à parte, definida pela criação dos estágios; quem depende dela funciona por
coincidência de registro.

**Independent Test**: registrar em ordem invertida dois estágios em que um depende do que o outro produz e conferir que
o resultado não muda.

**Acceptance Scenarios**:

1. **Given** um estágio que consome a geometria que outros produzem, **When** ele é registrado antes dos produtores,
   **Then** ele ainda encontra, na preparação, o que eles vão produzir no quadro.
2. **Given** um estágio que só passa a existir quando o primeiro corpo do tipo dele entra na cena, **When** ele entra,
   **Then** a preparação dele ocupa o lugar que a ordem do quadro dá, não o último.

---

### User Story 4 - O quadro anterior sem cópia à mão (Priority: P2)

As transformações e a geometria do quadro anterior, de que o desfoque de movimento e os históricos precisam, passam a
vir do mecanismo de estado entre quadros do motor, e não de uma cópia feita por um estágio que precisa rodar antes de
todos.

**Why this priority**: é a única violação do Princípio VII achada no levantamento, e é uma dependência de ordem que a
declaração não consegue exprimir enquanto for cópia.

**Independent Test**: os testes de movimento existentes, com a cópia retirada.

**Acceptance Scenarios**:

1. **Given** uma cena com objetos e geometria em movimento, **When** o quadro é desenhado, **Then** o movimento de cada
   pixel é o mesmo de antes da mudança.
2. **Given** o primeiro quadro ou um corte de câmera, **When** não há quadro anterior válido, **Then** o movimento é
   nulo, como hoje.

---

### User Story 5 - Ligar e desligar um estágio por quadro (Priority: P3)

Um estágio declara, a cada quadro, se roda. Quem lê o que ele escreveria sabe que não foi escrito e segue pelo caminho
previsto para esse caso. Hoje cada estágio decide sozinho dentro da própria execução, e quem depende dele descobre por
verificações espalhadas.

**Why this priority**: tira os retornos cedo espalhados e é condição das várias vistas; não bloqueia as histórias
anteriores.

**Independent Test**: desligar um efeito com a cena rodando e conferir que os estágios que o leem seguem certos no
mesmo quadro.

**Acceptance Scenarios**:

1. **Given** um estágio desligado no quadro, **When** outro lê o que ele escreveria, **Then** o leitor é informado de
   que o dado não é deste quadro, sem verificação própria.
2. **Given** um estágio religado, **When** o quadro seguinte é montado, **Then** ele volta ao lugar dele na ordem sem
   remontar o que não mudou.

---

### User Story 6 - A memória dos alvos temporários reaproveitada (Priority: P3)

Os alvos de desenho que só vivem durante um trecho do quadro dividem a memória quando os trechos não se sobrepõem. O
motor sabe quando cada um nasce e morre porque sabe quem escreve e quem lê.

**Why this priority**: é ganho de memória que só a ordem declarada permite; não muda a imagem.

**Independent Test**: medir a memória dos alvos temporários numa cena com todos os efeitos, antes e depois.

**Acceptance Scenarios**:

1. **Given** dois alvos temporários de mesmo formato e tamanho cujos usos não se sobrepõem no quadro, **When** o quadro
   é montado, **Then** eles ocupam a mesma memória.
2. **Given** um alvo lido no quadro seguinte, **When** o quadro é montado, **Then** ele não é reaproveitado.

---

### User Story 7 - O mesmo quadro para mais de uma vista (Priority: P3)

O conjunto de estágios que desenha a cena pode ser montado para mais de uma câmera ou alvo: uma segunda vista na tela,
a cena desenhada para uma textura. O que não depende da vista (a física, as transformações, a estrutura de raios) roda
uma vez.

**Why this priority**: é a base da captura para textura e das várias câmeras; os portais e o desenho recursivo ficam
fora.

**Independent Test**: uma cena com duas câmeras e uma textura que mostra a vista da segunda.

**Acceptance Scenarios**:

1. **Given** duas vistas da mesma cena, **When** o quadro é montado, **Then** os estágios que dependem da vista rodam
   uma vez por vista e os que não dependem, uma vez só.
2. **Given** uma vista desenhada para uma textura que um material da outra vista usa, **When** o quadro é montado,
   **Then** a vista da textura roda antes.

---

### User Story 8 - O grafo do quadro à vista (Priority: P3)

O motor entrega o grafo do quadro — os estágios, as dependências entre eles e o dado de cada dependência — com o tempo
medido de cada estágio, para inspeção e para o painel do app.

**Why this priority**: é o que deixa ver o renderizador como um sistema; depende de tudo o que vem antes.

**Independent Test**: exportar o grafo de uma cena e conferir os nós, as arestas e os tempos contra a medição que o
motor já dá.

**Acceptance Scenarios**:

1. **Given** uma cena rodando, **When** o grafo é pedido, **Then** ele lista cada estágio ativo, de quem depende e por
   qual dado, e o tempo do último quadro medido.
2. **Given** um estágio desligado no quadro, **When** o grafo é pedido, **Then** ele aparece marcado como desligado.

---

### Edge Cases

- Um estágio que lê e escreve o mesmo dado no quadro (acumula sobre o que outro escreveu): entra depois do escritor
  anterior e antes do leitor seguinte.
- Um dado zerado por um estágio e preenchido por outros no mesmo quadro (as filas de pedidos de páginas): a sequência
  zerar → escrever → ler tem de sair das declarações.
- Um estágio que escreve um dado só em alguns quadros: quem lê precisa saber, a cada quadro, se foi escrito.
- Um estágio que entra ou sai com a cena rodando (o primeiro corpo de um tipo, um efeito ligado): a ordem é refeita só
  nesse momento, não a cada quadro.
- Estágios sem relação de dados entre si: a ordem entre eles tem de ser a mesma em toda execução, para os resultados
  serem reproduzíveis.
- Um estágio registrado pela aplicação ou por um teste: segue a mesma regra dos do motor.
- A escolha entre dois estágios para o mesmo tipo de corpo (o da aplicação no lugar do padrão) continua existindo e não
  é ordem.

## Requirements _(mandatory)_

### Functional Requirements

**Declaração**

- **FR-001**: Cada estágio DEVE declarar cada dado que lê e cada dado que escreve, distinguindo leitura, escrita e
  leitura com escrita.
- **FR-002**: A declaração DEVE dizer, para cada leitura, se é do dado deste quadro ou de um quadro anterior.
- **FR-003**: O que hoje é lido sem declaração — os dados alcançados pelo desenho sem constar do que ele declara e os
  acessos por fora das declarações — DEVE passar a ser declarado.
- **FR-004**: O acesso de um estágio a um dado que ele não declarou DEVE ser um erro que nomeia o estágio e o dado.
- **FR-005**: A declaração DEVE reusar os meios que os estágios já têm de dizer o que usam, acrescentando a direção, em
  vez de criar um mecanismo paralelo.

**Ordem**

- **FR-006**: O motor DEVE derivar a ordem do quadro só das declarações: quem escreve um dado roda antes de quem o lê
  no mesmo quadro.
- **FR-007**: A leitura de um dado de quadro anterior NÃO DEVE criar dependência de ordem dentro do quadro.
- **FR-008**: Dois estágios que escrevem o mesmo dado no mesmo quadro DEVEM declarar a sequência entre si; sem ela, a
  montagem DEVE falhar nomeando os dois e o dado.
- **FR-009**: Um ciclo de dependências DEVE fazer a montagem falhar com uma mensagem que nomeia os estágios e os dados
  do ciclo.
- **FR-010**: A ordem entre estágios sem dependência entre si DEVE ser determinística: a mesma em toda execução com os
  mesmos estágios.
- **FR-011**: As fases DEVEM deixar de decidir a ordem; ficam como rótulos para a medição e o agrupamento.
- **FR-012**: A prioridade DEVE deixar de decidir a ordem; continua valendo só para escolher o estágio de um tipo de
  corpo quando há mais de um candidato.
- **FR-013**: A ordem DEVE ser refeita só quando um estágio entra, sai, é ligado ou desligado — nunca a cada quadro.
- **FR-014**: A preparação do quadro de cada estágio DEVE seguir a mesma ordem do quadro.

**Estado entre quadros**

- **FR-015**: As transformações e a geometria do quadro anterior DEVEM vir do mecanismo de estado entre quadros do
  motor, sem cópia feita por um estágio.

**Estágios ligados e desligados**

- **FR-016**: Um estágio DEVE poder declarar, a cada quadro, que não roda.
- **FR-017**: Quem lê o dado de um estágio desligado DEVE ser informado, pelo motor, de que o dado não é deste quadro.

**Memória e vistas**

- **FR-018**: Os alvos temporários de mesmo formato e tamanho cujos usos não se sobrepõem no quadro DEVEM dividir a
  memória; um alvo lido em quadro posterior NÃO DEVE ser reaproveitado.
- **FR-019**: O conjunto de estágios que depende da vista DEVE poder ser montado para mais de uma câmera ou alvo, com
  os estágios que não dependem da vista rodando uma vez.
- **FR-020**: Uma vista desenhada para uma textura que outra vista usa DEVE rodar antes desta.

**Inspeção**

- **FR-021**: O motor DEVE entregar o grafo do quadro — estágios, dependências e o dado de cada dependência, com o
  rótulo de fase e se o estágio está ligado — junto do tempo medido de cada estágio.

**Compatibilidade e processo**

- **FR-022**: Os estágios registrados por aplicações e por testes DEVEM seguir a mesma regra dos do motor.
- **FR-023**: A mudança NÃO DEVE alterar o que nenhum estágio calcula: as imagens e as trajetórias dos testes
  existentes ficam iguais.
- **FR-024**: A documentação dos estágios e do registro DEVE descrever a ordem pelo que cada um lê e escreve; os
  comentários de encaixe e as divergências achadas no levantamento saem.
- **FR-025**: A implementação DEVE ter pontos de controle: ao fim de cada fase das tarefas e a cada mudança de rumo, um
  registro no ramo, uma entrada datada em `checkpoints.md` nesta pasta (o que foi feito, medido, decidido e por quê, o
  que foi tentado e desfeito, o que vem a seguir) e o envio do ramo ao remoto.

### Key Entities

- **Estágio**: uma unidade do quadro; tem um nome, um rótulo de fase, o que lê, o que escreve e se roda no quadro.
- **Dado do quadro**: o que um estágio escreve e outro lê — um conjunto de registros, um alvo de desenho, uma série
  entre quadros; tem um ou mais escritores em sequência e zero ou mais leitores.
- **Dependência**: a relação "lê neste quadro o que o outro escreve"; liga dois estágios por um dado.
- **Grafo do quadro**: os estágios ativos e as dependências entre eles; dele saem a ordem do quadro, a da preparação e
  o tempo de vida de cada dado.
- **Vista**: uma câmera com o alvo dela; os estágios que dependem da vista existem uma vez por vista.
- **Ponto de controle**: uma entrada datada do histórico da implementação.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: Nenhum estágio do motor tem a ordem decidida por número de prioridade ou por ordem de registro: os 47
  rodam na ordem derivada das declarações.
- **SC-002**: Para cada relação "depois de X, antes de Y" anotada hoje no registro dos estágios, existe uma dependência
  declarada que a produz, ou uma justificativa escrita de que ela não era necessária. Zero relações sem uma das duas.
- **SC-003**: As imagens e as trajetórias de todos os testes de fumaça existentes ficam iguais às de antes da mudança;
  onde a ordem nova diferir da antiga, cada diferença está listada com a razão.
- **SC-004**: Cada erro de declaração (ciclo, dois escritores sem sequência, acesso não declarado, leitura sem
  escritor) é recusado com uma mensagem que nomeia os estágios e o dado, conferido por teste de cada caso.
- **SC-005**: Registrar os estágios do motor em ordem embaralhada produz os mesmos resultados: os mesmos estágios no
  quadro, cada um depois de tudo de que depende. A ordem entre estágios sem dado em comum segue o registro (revisto em
  2026-12-07: o desempate pelo nome deixava a luz rebatida 1,3 ms mais cara na GPU; o usuário escolheu desempatar pela
  ordem de registro).
- **SC-006**: Nenhum estágio guarda o quadro anterior por cópia feita por ele mesmo.
- **SC-007**: O tempo de processador por quadro da gravação do quadro não aumenta em relação ao de antes, nas cenas de
  medição; a ordem não é recalculada em quadro nenhum em que nada entrou ou saiu.
- **SC-008**: O tempo de GPU por quadro fica igual ao de antes nas cenas de medição, dentro da variação da medida.
- **SC-009**: A memória dos alvos temporários numa cena com todos os efeitos ligados é menor ou igual à de antes.
- **SC-010**: Uma cena com duas vistas roda os estágios que não dependem da vista uma vez por quadro.
- **SC-011**: O grafo exportado de uma cena lista todos os estágios ativos, e a soma dos tempos por estágio confere
  com a medição do quadro que o motor já dá.
- **SC-012**: Acrescentar um estágio novo ao quadro não exige tocar no registro de nenhum outro.

## Assumptions

- A ordem atual está certa onde os testes passam: a spec troca a origem da ordem, não corrige resultados. Um defeito
  de ordem achado no caminho é anotado e tratado à parte, a menos que impeça a troca.
- O estágio que hoje roda antes dos que deveria suceder (a medida de energia) é o único ponto em que a ordem nova pode
  diferir de propósito; a diferença entra na lista do SC-003.
- O dispositivo de referência concede dez ligações de armazenamento por estágio; declarar a direção não pode exigir
  ligações a mais.
- A medição de tempo por fase, por estágio e por passe já existe e é reusada.
- Os testes seguem a economia combinada: na iteração, só o caso do que mudou; a bateria completa no fechamento.
- Fora do escopo: o desenho e a simulação relativos à câmera (o item 2 da fila); o estágio temporal e o
  antisserrilhado únicos (o item 3 — daqui só o quadro anterior das transformações e da geometria); a carga por região
  (o item 4); os portais e o desenho recursivo; mudar o que qualquer estágio calcula; o painel de cena do app (entra
  com o item 3 — daqui só o grafo que ele vai mostrar).
- O levantamento do estado atual, com arquivo e linha de cada afirmação, está em `levantamento.md` nesta pasta.
