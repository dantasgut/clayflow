# Feature Specification: O Grafo de Geometria

**Feature Branch**: `feature/049-grafo-de-geometria` (criado do `develop` em `bf05efca`)

**Created**: 2026-12-19

**Status**: Draft

**Input**: User description: "Vamos fazer o geometry nodes com as aguas e terreno primeiro" (2026-12-19) e a definição
de 2026-12-06: "o grafo geométrico da 5 é equivalente ao Geometry Node do Blender".

É a 032 do [ROADMAP](../ROADMAP.md) (fase F8, item 5 da fila da seção 5.4), com o número 049 pela ordem de criação.
Primeira de duas specs: esta entrega o grafo; a **050** entrega o terreno procedural e as águas em grande escala sobre
ele.

## Contexto e Problema

Levantamento por leitura do código em 2026-12-19 (`develop` em `bf05efca`).

O autor de um mundo quer descrever a geometria por regras — um chão que sobe e desce por ruído, pedras espalhadas onde
o chão é inclinado, um leito cavado onde passa um rio — e não entregar malhas prontas. O motor já tem o começo disso
(spec 031): um **grafo de conjunto** que roda na GPU e produz uma malha ou uma nuvem de pontos.

**O que já existe**

| Peça                 | O que faz hoje                                                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| Grafo de conjunto    | Nós que recebem e devolvem conjuntos (malha, pontos, inteiros), executados na GPU              |
| Nós de malha         | Grade plana, malha dada, deslocar pela normal por uma altura, recalcular normais               |
| Nós de pontos        | Distribuir pontos numa malha por densidade e semente; "instanciar" (só esferas, já realizadas) |
| Primitivas paralelas | Sequência, soma de prefixos, ordenar, compactar, reduzir                                       |
| Saídas               | Malha e pontos, desenhados e com sombra                                                        |
| Grupos de nós        | Subgrafos reutilizáveis com parâmetros expostos e serialização                                 |
| Entradas de ponto    | Dois nós aceitam um grafo de ponto que devolve um número por vértice (altura, densidade)       |

**O que falta para ser um grafo de geometria de verdade**

- **Atributos**: o vértice é fixo (posição, normal, coordenada de textura). Não há como guardar "umidade", "bioma" ou
  "direção do fluxo" por ponto ou por face, nem como o material lê-los.
- **Campos**: só dois nós aceitam uma regra por elemento, e ela só devolve um número. Não há seleção (aplicar só onde
  a regra vale), nem regra de vetor ou de cor, nem regra que leia um atributo.
- **Instâncias**: não há como pôr cópias de uma peça qualquer em pontos, com rotação e escala por cópia, sem
  transformar tudo numa malha só.
- **Operações**: faltam primitivas além da grade, subdividir, juntar, apagar por seleção, definir a posição,
  transformar.
- **Ler outra geometria**: um grafo não consulta outra malha (o ponto mais perto, o que há embaixo de um ponto).
- **O resultado no resto do motor**: a malha de um grafo é desenhada e faz sombra, mas não entra nos raios, não colide
  e não responde a consultas; quando o grafo muda a cada quadro, o movimento dela não é conhecido.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Atributos na geometria (Priority: P1)

O autor guarda valores com nome nos elementos de uma geometria — por ponto, por face ou por cópia — e os usa adiante:
noutro nó do grafo e no material que pinta a peça.

**Why this priority**: sem atributos o grafo só move pontos. Terreno, margens e leitos precisam carregar informação
(inclinação, umidade, bioma, direção do fluxo) do grafo até o material e até outras regras.

**Independent Test**: um grafo calcula a inclinação de cada ponto de uma grade deslocada e a guarda como atributo; o
material pinta por esse atributo; a imagem confere com a referência calculada fora do motor.

**Acceptance Scenarios**:

1. **Given** uma malha num grafo, **When** o autor guarda um valor por ponto com um nome, **Then** os nós seguintes e
   o material leem esse valor pelo nome.
2. **Given** um atributo por face, **When** um nó precisa dele por ponto (ou o contrário), **Then** a conversão é
   feita pela regra declarada (média dos vizinhos) sem o autor escrever nada.
3. **Given** uma geometria com atributos, **When** ela passa por um nó que muda a quantidade de elementos (subdividir,
   apagar, juntar), **Then** os atributos seguem os elementos: interpolados nos novos, mantidos nos que ficam.
4. **Given** um atributo pedido que não existe, **When** o grafo é montado, **Then** o autor recebe um erro que diz o
   nome do atributo e o nó que o pediu — antes de qualquer quadro.
5. **Given** os atributos de sempre (posição, normal, coordenada de textura), **When** o autor os lê ou escreve,
   **Then** eles se comportam como os outros, pelos nomes reservados.

---

### User Story 2 - Campos: uma regra por elemento em qualquer entrada (Priority: P1)

Onde um nó pede um valor, o autor pode ligar uma regra que é avaliada em cada elemento — com a posição, a normal, o
índice e os atributos daquele elemento — e uma seleção que diz em quais elementos o nó age.

**Why this priority**: é o que faz um nó servir a muitos usos ("deslocar onde a inclinação é baixa", "escala maior
perto da água") e é a base de tudo o que o terreno e as águas vão descrever.

**Independent Test**: uma grade deslocada só onde um ruído passa de um limiar, com a altura vinda de outro ruído; o
resultado confere, ponto a ponto, com a referência calculada fora do motor.

**Acceptance Scenarios**:

1. **Given** um nó com uma entrada de valor, **When** o autor liga uma regra que depende da posição, **Then** cada
   elemento recebe o valor da regra naquele elemento.
2. **Given** um nó com seleção, **When** a seleção é uma regra, **Then** o nó só age nos elementos em que ela vale, e
   os outros ficam como estavam.
3. **Given** uma regra que lê um atributo guardado, **When** o nó é executado, **Then** o valor lido é o do elemento
   em que a regra é avaliada.
4. **Given** regras de número, de vetor, de cor e de verdadeiro ou falso, **When** são ligadas a entradas do mesmo
   tipo, **Then** funcionam; ligadas a um tipo diferente, o grafo é recusado com a mensagem que diz onde.
5. **Given** uma entrada com um valor fixo, **When** o grafo é executado, **Then** nada muda em relação a hoje: o
   valor fixo é o caso simples de uma regra.

---

### User Story 3 - Cópias de uma peça em pontos (Priority: P1)

O autor põe cópias de uma peça — ou de uma entre várias — em cada ponto de um conjunto, com a rotação, a escala e a
escolha da peça dadas por regras. As cópias são desenhadas como cópias, sem virar uma malha só.

**Why this priority**: pedras, arbustos, tábuas de um cais, postes de uma cerca: quase todo detalhe de um mundo é uma
peça repetida. Realizar tudo numa malha custa memória e impede o descarte por cópia.

**Independent Test**: cem mil cópias de três peças espalhadas numa grade deslocada, alinhadas à normal, com escala por
ruído; o custo de desenhar confere com o de cem mil entidades iguais postas à mão, e a posição de cada cópia confere
com a referência.

**Acceptance Scenarios**:

1. **Given** um conjunto de pontos e uma peça, **When** o autor instancia a peça nos pontos, **Then** há uma cópia em
   cada ponto, com a posição do ponto.
2. **Given** regras de rotação e de escala, **When** as cópias são criadas, **Then** cada cópia tem a sua, e a
   rotação pode alinhar a peça à normal do ponto.
3. **Given** várias peças e uma regra de escolha, **When** as cópias são criadas, **Then** cada ponto recebe a peça
   que a regra indica.
4. **Given** as cópias de um grafo, **When** o quadro é desenhado, **Then** as que estão fora do campo de visão ou
   escondidas não são desenhadas, cópia a cópia, e todas fazem sombra e aparecem nos reflexos.
5. **Given** cópias com um atributo por cópia (uma cor, uma idade), **When** o material é avaliado, **Then** ele lê o
   valor daquela cópia.
6. **Given** o autor que precisa da malha (para deformar as cópias juntas), **When** pede para realizar as cópias,
   **Then** recebe uma malha só, com os atributos das cópias levados aos pontos.

---

### User Story 4 - As operações de malha e as primitivas (Priority: P2)

O autor monta geometria a partir de primitivas e a transforma: subdivide, junta, apaga parte, move, gira.

**Why this priority**: são os tijolos; sem eles o autor volta a entregar malha pronta. Vêm depois dos atributos e dos
campos porque dependem deles (apagar por seleção, mover por regra).

**Independent Test**: cada nó confere com a referência calculada fora do motor, em contagem de elementos e em valores;
um grafo que junta três primitivas, subdivide e apaga por seleção dá a malha esperada.

**Acceptance Scenarios**:

1. **Given** as primitivas (grade, caixa, esfera, cilindro, cone, disco), **When** o autor as cria com as medidas e a
   resolução pedidas, **Then** saem com normais e coordenadas de textura corretas.
2. **Given** uma malha, **When** o autor a subdivide N vezes, **Then** cada face vira 4ᴺ e os atributos são
   interpolados.
3. **Given** duas ou mais geometrias, **When** o autor as junta, **Then** o resultado tem os elementos de todas, e os
   atributos de mesmo nome são um só.
4. **Given** uma seleção, **When** o autor apaga os elementos selecionados, **Then** eles saem e o resto fica íntegro
   (sem faces soltas nem pontos órfãos).
5. **Given** uma regra de posição, **When** o autor define a posição por ela, **Then** os pontos vão para onde a regra
   diz, e as normais podem ser refeitas em seguida.
6. **Given** uma geometria, **When** o autor aplica translação, rotação e escala, **Then** ela é transformada inteira,
   cópias incluídas.

---

### User Story 5 - O que o grafo produz serve ao motor inteiro (Priority: P2)

A geometria que sai de um grafo é uma geometria como as outras: desenhada, com sombra, vista nos reflexos e na luz
rebatida, sólida para a física e para as consultas. Um grafo que não mudou não custa nada no quadro.

**Why this priority**: um terreno em que não se pode andar, ou uma pedra que não aparece no reflexo da água, não
serve. E um mundo tem muitos grafos: os parados não podem custar por quadro.

**Independent Test**: uma bola solta sobre o chão de um grafo pousa nele na altura certa; o chão aparece no espelho
ao lado; com o grafo parado, o tempo do quadro é o da mesma cena com a malha pronta.

**Acceptance Scenarios**:

1. **Given** uma malha produzida por um grafo, **When** um corpo cai sobre ela, **Then** ele colide com a forma que
   se vê, sem atravessar.
2. **Given** a mesma malha, **When** há um espelho, vidro ou luz rebatida na cena, **Then** ela aparece neles como as
   outras geometrias.
3. **Given** um grafo cujas entradas não mudaram, **When** os quadros passam, **Then** ele não é executado de novo e
   não custa tempo de quadro.
4. **Given** um valor de um parâmetro do grafo editado pelo autor, **When** o quadro seguinte é desenhado, **Then** o
   grafo é executado de novo com o valor novo, sem recompilar programas.
5. **Given** um grafo que muda a cada quadro (uma regra que depende do tempo), **When** o quadro é desenhado, **Then**
   o movimento da geometria é conhecido pelo motor (sem rastro nem borrão no antisserrilhado).
6. **Given** um grafo que produziria mais elementos do que a capacidade declarada, **When** isso acontece, **Then** o
   excesso fica de fora, o autor é avisado com a quantidade que faltou, e nada mais quebra.
7. **Given** a mesma cena muito longe da origem, **When** o grafo é executado, **Then** o resultado é o mesmo.

---

### User Story 6 - O grafo lê outra geometria (Priority: P2)

Uma regra pode consultar outra geometria: o ponto mais perto dela, a distância até ela, o que há na vertical de um
ponto, o valor de um atributo dela naquele lugar.

**Why this priority**: é o que deixa pôr coisas sobre o chão, cavar o leito em volta de um traçado e afastar a
vegetação da água — relações entre peças, que o terreno e as águas pedem o tempo todo.

**Independent Test**: pontos soltos no ar são levados à superfície de uma malha ondulada pela vertical; a distância
de cada ponto de uma grade a uma segunda malha confere com a referência.

**Acceptance Scenarios**:

1. **Given** uma geometria de consulta, **When** uma regra pede a distância e o ponto mais perto, **Then** recebe os
   dois, e um atributo da geometria naquele ponto.
2. **Given** uma direção, **When** uma regra lança um raio contra a geometria, **Then** recebe se acertou, onde, a
   normal e a distância.
3. **Given** a geometria de consulta produzida por outro grafo, **When** os dois são executados, **Then** a ordem é
   resolvida sozinha (primeiro o consultado), e um ciclo é recusado com mensagem.
4. **Given** uma imagem ou um campo da cena, **When** uma regra os amostra por posição, **Then** recebe o valor
   naquele lugar.

---

### User Story 7 - Regras reutilizáveis, com semente (Priority: P3)

O autor empacota um trecho de grafo num grupo com parâmetros e o usa várias vezes; os nós de acaso recebem uma semente,
e a mesma semente dá sempre o mesmo resultado.

**Why this priority**: os grupos já existem; falta estendê-los aos tipos novos (atributos, campos, cópias) e garantir
a repetição exata, de que a carga por região (048) depende.

**Independent Test**: o mesmo grupo usado duas vezes com sementes diferentes dá resultados diferentes; com a mesma
semente, em duas execuções, o resultado é igual bit a bit.

**Acceptance Scenarios**:

1. **Given** um grupo com parâmetros expostos, **When** ele é usado em dois lugares com valores diferentes, **Then**
   cada uso tem o seu resultado.
2. **Given** um grupo que recebe e devolve geometria com atributos e cópias, **When** é usado, **Then** se comporta
   como os nós que contém.
3. **Given** a mesma semente e as mesmas entradas, **When** o grafo é executado de novo — noutro quadro, noutra
   sessão —, **Then** o resultado é idêntico.
4. **Given** um grafo com os tipos novos, **When** é gravado e lido de volta, **Then** é o mesmo grafo.

---

### Edge Cases

- Uma geometria vazia (nenhum ponto) atravessando o grafo: todos os nós a aceitam e devolvem vazio.
- Uma seleção que não seleciona nada, ou que seleciona tudo.
- Atributos de mesmo nome e tipos diferentes ao juntar duas geometrias: recusado com mensagem.
- Cópias de cópias (uma peça que já é um conjunto de cópias).
- Uma peça instanciada que muda de forma depois (o grafo dela foi editado).
- Escala zero ou negativa numa cópia.
- A capacidade declarada menor do que o resultado, em qualquer nó do meio do grafo.
- Um grafo consultado que ainda não ficou pronto no primeiro quadro.
- Uma malha com faces degeneradas ou pontos repetidos entrando em subdividir ou em recalcular normais.
- Dois grafos que se consultam um ao outro.
- Um grafo que depende do tempo com a simulação parada.
- Regras que leem um atributo num domínio em que ele não existe (por face numa nuvem de pontos).

## Requirements _(mandatory)_

### Functional Requirements

**Atributos**

- **FR-001**: A geometria de um grafo DEVE poder levar atributos com nome nos domínios ponto, face e cópia, dos tipos
  número, vetor, cor, inteiro e verdadeiro ou falso.
- **FR-002**: O autor DEVE poder guardar um atributo a partir de uma regra e lê-lo adiante pelo nome.
- **FR-003**: A posição, a normal e a coordenada de textura DEVEM ser atributos de nome reservado, lidos e escritos como
  os outros.
- **FR-004**: Um atributo pedido num domínio diferente do que foi guardado DEVE ser convertido por uma regra declarada
  e documentada.
- **FR-005**: Os nós que mudam a quantidade de elementos DEVEM levar os atributos junto (interpolar, manter, descartar
  com o elemento).
- **FR-006**: O material de uma geometria produzida por grafo DEVE poder ler os atributos dela pelo nome.
- **FR-007**: O uso de um atributo inexistente, ou de tipos incompatíveis, DEVE ser recusado na montagem do grafo, com
  o nome do atributo e do nó.

**Campos**

- **FR-008**: Toda entrada de valor de um nó de geometria DEVE aceitar um valor fixo ou uma regra avaliada por
  elemento.
- **FR-009**: A regra DEVE poder usar, do elemento em que é avaliada: a posição, a normal, o índice, a coordenada de
  textura e qualquer atributo guardado.
- **FR-010**: Os nós que agem sobre elementos DEVEM aceitar uma seleção (uma regra de verdadeiro ou falso) e agir só
  nos selecionados.
- **FR-011**: As regras DEVEM poder usar os nós de cálculo que o grafo de material já tem (contas, ruídos, padrões,
  mapas), sem versões duplicadas.

**Cópias**

- **FR-012**: O autor DEVE poder criar cópias de uma geometria em cada ponto de um conjunto, com posição, rotação e
  escala por cópia vindas de regras.
- **FR-013**: O autor DEVE poder dar várias peças e uma regra que escolhe a peça de cada ponto.
- **FR-014**: As cópias DEVEM ser desenhadas como cópias — sem uma malha por cópia — e descartadas uma a uma quando
  fora do campo de visão ou escondidas.
- **FR-015**: As cópias DEVEM levar atributos por cópia, lidos pelo material.
- **FR-016**: O autor DEVE poder realizar as cópias numa malha só quando precisar.
- **FR-017**: Uma peça instanciada DEVE poder ser, ela mesma, o resultado de outro grafo.

**Operações e primitivas**

- **FR-018**: O grafo DEVE oferecer as primitivas grade, caixa, esfera, cilindro, cone e disco.
- **FR-019**: O grafo DEVE oferecer: subdividir, juntar geometrias, apagar por seleção, definir a posição por regra,
  transformar (mover, girar, escalar), deslocar pela normal, recalcular normais, distribuir pontos numa malha por
  densidade (com distância mínima opcional) e converter malha em pontos.
- **FR-020**: Cada nó DEVE ter o resultado definido por uma referência calculada fora da GPU, contra a qual é
  conferido.

**Ler outra geometria**

- **FR-021**: Uma regra DEVE poder consultar outra geometria: o ponto mais perto e a distância, e o acerto de um raio
  (posição, normal, distância), com um atributo dela no ponto achado.
- **FR-022**: Uma regra DEVE poder amostrar uma imagem ou um campo da cena por posição.
- **FR-023**: A ordem de execução entre grafos que se consultam DEVE ser resolvida pelo motor; um ciclo DEVE ser
  recusado com mensagem.

**O resultado no motor**

- **FR-024**: A geometria produzida por um grafo DEVE ser desenhada, fazer sombra, aparecer nos reflexos, na refração e
  na luz rebatida, colidir com os corpos e responder às consultas, como as geometrias que já existem.
- **FR-025**: Um grafo cujas entradas não mudaram NÃO DEVE ser executado de novo nem custar tempo de quadro.
- **FR-026**: A edição de um valor de parâmetro DEVE reexecutar o grafo sem recompilar programas; a edição da
  estrutura DEVE recompilar em segundo plano, com o resultado anterior valendo até o novo ficar pronto.
- **FR-027**: O motor DEVE conhecer o movimento da geometria de um grafo que muda a cada quadro.
- **FR-028**: A capacidade de cada conjunto DEVE ser declarada ou derivada; o excesso DEVE ser descartado com aviso ao
  autor, que diz quanto faltou.
- **FR-029**: A execução do grafo NÃO DEVE ler dados de volta da GPU nem fazer trabalho por elemento fora dela.
- **FR-030**: O resultado DEVE ser o mesmo a qualquer distância da origem.

**Reuso e repetição**

- **FR-031**: Os grupos de nós DEVEM valer para os tipos novos (geometria com atributos, cópias, regras).
- **FR-032**: Os nós de acaso DEVEM receber uma semente; a mesma semente e as mesmas entradas DEVEM dar o mesmo
  resultado, bit a bit, em qualquer execução.
- **FR-033**: Um grafo com os tipos novos DEVE poder ser gravado e lido de volta sem perda.

**Geral**

- **FR-034**: Os grafos de conjunto e de material que já existem DEVEM seguir funcionando, com o mesmo resultado.
- **FR-035**: Os nós novos DEVEM ter guia para o autor e cena de demonstração no catálogo.
- **FR-036**: Tudo DEVE funcionar em qualquer adaptador que o motor já atende, sem caminho por fabricante.

### Key Entities

- **Geometria de grafo**: o que corre pelos fios — uma malha, uma nuvem de pontos ou um conjunto de cópias, com os
  atributos de cada domínio.
- **Atributo**: um valor com nome, tipo e domínio (ponto, face, cópia).
- **Campo (regra)**: um cálculo avaliado em cada elemento, com o contexto daquele elemento.
- **Seleção**: uma regra de verdadeiro ou falso que limita onde um nó age.
- **Cópia**: uma referência a uma peça, com posição, rotação, escala e atributos próprios.
- **Peça**: a geometria que as cópias repetem; pode vir de outro grafo.
- **Grupo de nós**: um trecho de grafo com parâmetros expostos.
- **Capacidade**: o máximo de elementos de um conjunto.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: Cada nó novo confere com a referência calculada fora da GPU: as contagens exatas, e os valores dentro
  da precisão do número de ponto flutuante de 32 bits (erro relativo ≤ 10⁻⁵ nas posições).
- **SC-002**: Um grafo que desloca uma grade de um milhão de pontos por ruído, guarda a inclinação como atributo e
  recalcula as normais é executado em no máximo um quarto do quadro de 60 Hz, medido como razão na mesma rodada.
- **SC-003**: Cem mil cópias de três peças produzidas por um grafo custam, no desenho, no máximo 1,1 vez o custo de
  cem mil entidades iguais postas à mão, e nenhuma memória de malha por cópia.
- **SC-004**: Com o grafo parado, a cena custa o mesmo tempo de quadro, dentro de 2 %, que a mesma cena com a malha
  pronta, e nenhum trabalho por quadro fora da GPU.
- **SC-005**: A edição de um valor de parâmetro aparece no quadro seguinte, sem quadro mais longo que o dobro do
  mediano.
- **SC-006**: Uma bola solta sobre o chão de um grafo pousa a menos de 2 mm da altura da superfície que se vê.
- **SC-007**: O chão de um grafo aparece num espelho com a mesma forma que na vista direta (diferença de silhueta
  abaixo de 1 pixel).
- **SC-008**: O mesmo grafo com a mesma semente dá o mesmo resultado, bit a bit, em duas execuções e a 10⁶ m da
  origem.
- **SC-009**: O material lê um atributo guardado pelo grafo, e a imagem confere com a referência a menos de 1 % da
  luminância média por região.
- **SC-010**: Todos os grafos, as cenas e os testes existentes dão o mesmo resultado de antes.
- **SC-011**: O autor monta o exemplo do guia — um chão por ruído com pedras nas encostas e a cor por altura — sem
  escrever código de sombreamento, em menos de 70 linhas formatadas (medido: 69; o palpite inicial de 40 não contava
  que cada nó e cada ligação do grafo ocupam uma linha).

## Assumptions

- **Duas specs** (decisão minha; o usuário respondeu "Ok" à proposta): esta, o grafo; a 050, o terreno e as águas.
- **Primeira leva do alcance** (idem): atributos, campos, cópias, grupos, operações de malha e leitura de outra
  geometria. Ficam para uma segunda leva: curvas, volumes, zonas de repetição e de simulação, operações booleanas
  entre malhas, extrusão, texto.
- **Domínios**: ponto, face e cópia. Aresta e canto de face ficam para a segunda leva; a coordenada de textura por
  ponto basta para o terreno e as águas.
- **Sobre o grafo de conjunto da 031**: o Grafo de Geometria estende o que existe (os tipos de conjunto, os nós, a
  execução na GPU, os grupos), não cria um segundo sistema de grafo.
- **Sem editor visual**: o grafo é montado em código, como o de material. Um editor é da aplicação.
- **A colisão da malha de um grafo** usa o sistema único de colisão (046); se o custo de reconstruir a estrutura de
  colisão a cada mudança for alto, vale para os grafos que mudam pouco, e o limite fica documentado.
- **Vegetação** (árvores, L-systems, 022) e **criaturas** (023) ficam fora: usarão este grafo depois.
- **As medidas são do Mac**, como razões na mesma rodada.

## Dependências

- **031** (grafos de nós): integrada; é a base estendida aqui.
- **046** (colisão única) e a estrutura de raios: integradas; passam a aceitar a geometria de grafo.
- **047** (partículas): independente; a distribuição de pontos pode alimentar fontes de partículas depois.
- **048** (carga por região): especificada, não implementada; a regra com semente de uma região poderá ser um grafo
  desta spec.
- **050** (terreno e águas): depende desta.
