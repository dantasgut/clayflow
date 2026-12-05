# Feature Specification: Transporte de luz unificado com tipos de luz parametrizáveis

**Feature Branch**: `feature/042-transporte-de-luz-unificado`

**Created**: 2026-11-25

**Status**: Draft

**Input**: User description: "Estes comportamentos da luz de sorteios deveriam ser globais e o resultado muda conforme
o material? Parece que você vem implementado comportamentos para a luz manualmente a cada pedido, foi assim na água,
nas nuvens e agora" e, aceita a proposta de uma peça de arquitetura: "Sim arquitetura com spec própria e com tipos de
iluminação parametrizáveis para atender aos cenários, avalie se há coisas que deveriam estar na luz global que estejam
com implementações manuais" e "Olhe também todas as cenas existentes para avaliar casos de iluminação especificos para
generalizar" (2026-11-25).

## Contexto e Problema

O motor calcula a luz em vários sistemas — o desenho das superfícies, os reflexos e a refração traçados, a iluminação
global, a névoa, as cáusticas, as nuvens — e cada um foi ganhando, pedido a pedido, o seu próprio jeito de tratar as
fontes de luz. A base comum existe (a luz que chega de uma fonte a um ponto, a sombra e o meio por luz, a luz direta
num ponto atingido por raio, a resposta do material), mas em volta dela há comportamentos escritos à mão em cada
sistema. O resultado é que a mesma cena dá respostas diferentes conforme o sistema que calcula, e cada combinação nova
cai num caso que ninguém escreveu.

O caso que motivou a spec: gemas lapidadas sob luzes pequenas e fortes que giram, com a câmera parada. Em série, a
imagem mostrou uma grade de pontos, depois vibrou, depois ficou com as bordas das facetas em pente e com pontos
coloridos que trocam de lugar a cada quadro. Cada defeito foi tratado com código próprio da refração. O último foi
medido: os pontos são ramos do caminho escolhidos por sorteio que saem na direção de uma luz pequena e forte, e somem
com essas luzes desligadas.

### O que o levantamento do motor mostrou (por leitura, 2026-11-25)

| #   | Comportamento                | Como está hoje                                                                                                                                                                                                          |
| --- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Luz de área                  | O desenho integra a luz sobre o retângulo; os acertos de raio, a iluminação global, a névoa e a refração usam só o centro do painel, com um raio de sombra. A mesma luz dá resultados diferentes conforme quem calcula. |
| 2   | Fonte vista por um raio      | Só a refração enxerga os painéis, e só retângulos. A iluminação global não os vê. O disco do sol só aparece como brilho numa interface de vidro ou água.                                                                |
| 3   | Luz espalhada num meio       | Três implementações (refração, iluminação global, névoa), cada uma com a sua função de fase e a sua sombra; as nuvens têm iluminação própria pelo sol.                                                                  |
| 4   | Escolha entre muitas luzes   | Quatro regras diferentes, uma por sistema.                                                                                                                                                                              |
| 5   | Dividir ou sortear o caminho | Regra escrita dentro da refração, com exceções por tipo de ramo — a origem dos pontos coloridos.                                                                                                                        |
| 6   | Cáusticas                    | Tratam quase só a luz direcional.                                                                                                                                                                                       |
| 7   | "A luz mudou"                | Dois detectores, um na iluminação global e um na refração.                                                                                                                                                              |
| 8   | Contagem de luzes            | Cada sistema guarda a sua.                                                                                                                                                                                              |
| 9   | Luz com as fontes mudando    | A refração guarda os fins de caminho e recalcula só a luz dos ramos que escapam da cena; a dos ramos que terminam numa superfície opaca fica até 6 quadros atrás (o pente).                                             |

### O que o levantamento das cenas mostrou (por leitura, 2026-11-25)

As cenas do app criam só três tipos de fonte: a direcional, a de área retangular e o céu ou mapa de ambiente. Nenhuma
cria luz pontual, de foco, esférica ou de disco; o disco do sol só é definido nas cenas do tanque de água; nenhum
material emissor é usado como fonte. Convivem duas escalas de intensidade: valores físicos (sol de 100 000 lux com a
exposição em −10 ou −14) e valores relativos (de 0,3 a 900 com a exposição padrão).

Para contornar o que falta, as cenas fazem à mão:

- **Faísca nas gemas e nos metais**: quatro painéis de 22 cm com intensidade 500 ou 900, sem sombra — falta uma luz
  pequena ou esférica.
- **Painéis sem sombra**: a caixa de luz do retrato, as faíscas e um painel de material; no rosto os painéis ficam a
  0,12 e as direcionais é que iluminam — falta sombra confiável de luz de área em reentrâncias pequenas.
- **Ambiente de estúdio somado à mão**: um ambiente branco constante, mais painéis, mais uma panorâmica fraca fora do
  fundo.
- **Duas direcionais para um sol**: uma fraca e sem sombra só para alimentar o céu, outra com sombra para modelar.
- **Equilíbrio entre sol e céu ajustado na cena**: a intensidade do sol e do mapa de ambiente trocadas à mão; noutra
  cena o sol dividido por 40 para caber na exposição.
- **Exposição calculada na cena**: tabela de fotômetro numa família de cenas, valores fixos nas outras.
- **Cáustica só do sol**: as cenas com cáustica usam uma direcional; a luz de foco e a de área emitem como se
  fossem pontuais, sem cone, sem forma e com a unidade errada (o caminho das cáusticas já é um só para vidro e água).
- **Recursos desligados por ruído**: o filtro temporal desligado na água; a dispersão da água desligada porque o
  respingo "virava pontos coloridos" — o mesmo defeito das gemas.
- **Tempo limitado**: a tempestade anda devagar porque a reconstrução das nuvens não acumula com a nuvem mudando.

Quem monta uma cena espera declarar as fontes de luz uma vez e ver todas as consequências delas — a iluminação, a
sombra, o reflexo, a imagem através de um vidro, a luz espalhada no ar, a cáustica — coerentes entre si, sem escolher
que sistema enxerga o quê.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - A mesma fonte de luz dá o mesmo resultado em todo lugar (Priority: P1)

Quem monta a cena põe uma fonte de luz com área e ela ilumina, faz sombra, aparece nos reflexos, aparece através de
vidros e gemas, acende a névoa e entra na luz rebatida, tudo de acordo: a superfície iluminada diretamente, a mesma
superfície vista num espelho e a mesma vista através de um vidro mostram a mesma luz.

**Why this priority**: é a raiz dos defeitos em série. Enquanto cada sistema tratar a fonte do seu jeito, toda
combinação nova pede um remendo.

**Independent Test**: uma cena com um painel de luz sobre um chão, um espelho, uma placa de vidro e uma esfera; a luz
no chão medida diretamente, pelo espelho e pelo vidro, contra a referência de precisão dupla.

**Acceptance Scenarios**:

1. **Given** um painel de luz sobre um chão difuso, **When** o chão é visto diretamente, por um espelho e através de
   um vidro plano, **Then** a luz e a penumbra da sombra no chão são as mesmas nas três vistas, dentro da tolerância.
2. **Given** uma fonte com área na cena, **When** um raio de reflexo, de refração ou da luz rebatida a atinge,
   **Then** ele recebe a emissão dela, e a fonte aparece no espelho, na faceta da gema e na luz rebatida.
3. **Given** um painel de luz dentro de um volume de névoa, **When** a cena é desenhada, **Then** o feixe no ar tem a
   forma que a área da fonte dá, igual à da referência, e não a de uma fonte pontual no centro.
4. **Given** uma cena que só usa luz direcional sem disco, **When** desenhada antes e depois desta spec, **Then** a
   imagem não muda além da tolerância.
5. **Given** um objeto que faz sombra de uma fonte qualquer, **When** a sombra é vista diretamente, num espelho,
   através de um vidro, na luz rebatida e num feixe na névoa, **Then** é a mesma sombra, com a penumbra que o tamanho
   da fonte dá, em todos.
6. **Given** uma fonte marcada para projetar sombra, **When** a cena é desenhada, **Then** toda coisa que tapa luz a
   tapa (malhas, partículas, sprites, a água, as nuvens, a névoa), sem opção por objeto para entrar na sombra de um
   sistema e não na de outro.

---

### User Story 2 - Tipos de luz declarados por parâmetros (Priority: P1)

Quem monta a cena escolhe um tipo de luz, como em qualquer motor — a direcional (o sol), a pontual, a de foco, a de
área, a de ambiente (o céu, o mapa de ambiente, o estúdio) — e ajusta os parâmetros dele: a intensidade numa unidade
física, a cor, o tamanho da fonte (o disco angular do sol, o raio da pontual e da de foco, a forma e as medidas da de
área: retângulo, disco, esfera), os cones e o perfil de emissão, o alcance, se projeta sombra, se é visível. Todos os
sistemas de luz atendem cada tipo a partir dessa única declaração. Além dos tipos de luz, a superfície que emite: a
emissão é do material, e todo objeto com material emissor ilumina a cena sem que se declare uma luz para ele.

**Why this priority**: as cenas hoje simulam os tipos que faltam (painéis minúsculos no lugar de uma luz esférica,
uma segunda direcional só para o céu). Um tipo novo não pode exigir código novo em cada sistema.

**Independent Test**: a mesma cena iluminada, uma de cada vez, por cada forma de fonte com o mesmo fluxo luminoso; em
cada uma, a iluminação, a sombra, o reflexo e a imagem através do vidro contra a referência.

**Acceptance Scenarios**:

1. **Given** uma luz esférica pequena e forte, **When** ilumina uma gema lapidada e um metal polido, **Then** aparece
   como um ponto de luz nítido nas facetas e no metal, com sombra, sem painéis auxiliares.
2. **Given** um objeto de qualquer forma com um material que emite (a emissão dada pelo grafo do material, uniforme
   ou variando na superfície), **When** a cena é desenhada, **Then** ele ilumina o que está em volta, com sombra, e
   aparece em reflexos e através de vidros, sem nenhuma luz declarada para ele.
3. **Given** o sol com disco, **When** visto direto, num espelho, numa lâmina de água e através de uma gema,
   **Then** o disco aparece com o mesmo tamanho angular e a mesma luminância em todos.
4. **Given** uma fonte marcada como não visível, **When** a cena é desenhada, **Then** ela ilumina e faz sombra, mas
   não aparece em reflexos nem através de vidros.
5. **Given** um pedido que o motor não atende (uma forma ou combinação fora do suportado), **When** a fonte é
   criada, **Then** há erro ou aviso explícito, nunca um resultado errado em silêncio.

---

### User Story 3 - Faíscas e brilhos estáveis, sem depender de sorteio (Priority: P1)

Quem vê uma gema, um vidro ou a água sob luzes pequenas e fortes vê as faíscas e os reflexos das fontes firmes no
lugar: o mesmo pixel mostra a mesma coisa em quadros seguidos quando nada muda, e acompanha a luz quando ela se move.

**Why this priority**: é o defeito visível que originou o pedido, e o mesmo que obrigou a desligar a dispersão e o
filtro na água.

**Independent Test**: a vitrine das gemas com a câmera parada, quadros seguidos ampliados, com as luzes paradas e com
as luzes girando; a contagem de pixels que mudam sem que nada na cena tenha mudado.

**Acceptance Scenarios**:

1. **Given** gemas com dispersão sob luzes pequenas e fortes paradas e a câmera parada, **When** se comparam quadros
   seguidos, **Then** não há pontos que acendem e apagam.
2. **Given** as mesmas gemas com as luzes girando, **When** se comparam quadros seguidos, **Then** cada faísca se
   desloca de modo contínuo com a luz, sem pontos soltos que trocam de lugar.
3. **Given** a água com dispersão ligada e respingos, **When** a cena roda, **Then** o respingo não vira pontos
   coloridos.

---

### User Story 4 - A luz muda e a imagem acompanha no mesmo quadro (Priority: P1)

Quem move, gira, acende ou apaga uma luz com a câmera e os objetos parados vê, em cada quadro, a imagem que a cena
teria parada naquele estado, na resolução cheia: sem grade, sem pente, sem vibração e sem rastro da luz de quadros
anteriores.

**Why this priority**: é a outra metade do defeito das gemas, e vale para todo sistema que guarda resultados entre
quadros.

**Independent Test**: uma cena com vidro, gema, névoa e luz rebatida, a câmera parada e as luzes mudando a cada
quadro; cada quadro comparado com a mesma cena parada naquele estado das luzes.

**Acceptance Scenarios**:

1. **Given** a câmera e a cena paradas e uma luz girando, **When** um quadro é comparado com a cena parada naquele
   estado, **Then** a diferença fica dentro da tolerância em todo pixel, inclusive nos que mostram um chão iluminado
   através de uma gema.
2. **Given** as mesmas condições, **When** a região de uma gema é ampliada 4 vezes em quadros seguidos, **Then** não
   há padrão regular de pixels (grade ou pente) nem deslocamento da imagem de um quadro para o outro.
3. **Given** uma luz que para de mudar, **When** passam alguns quadros, **Then** a imagem é a da cena parada, sem
   resto da luz anterior.
4. **Given** uma luz que muda, **When** qualquer sistema com histórico entre quadros a consulta, **Then** todos
   recebem o mesmo aviso de mudança, de uma única origem.

---

### User Story 5 - Céu, ambiente e exposição como parte do mesmo sistema (Priority: P2)

Quem monta a cena declara o sol uma vez e ele alimenta o céu, ilumina, faz sombra e aparece com o disco; um mapa de
ambiente ou um ambiente de estúdio é uma fonte como as outras; as intensidades estão numa escala física só e a
exposição se ajusta sozinha quando pedida.

**Why this priority**: tira das cenas os contornos de equilíbrio e de exposição; não bloqueia as histórias P1.

**Independent Test**: a cena do pôr do sol e a do retrato montadas sem os contornos (uma direcional para o sol, sem
tabela de exposição, sem ambiente somado à mão) contra as imagens de hoje.

**Acceptance Scenarios**:

1. **Given** um céu físico e um sol declarados uma vez, **When** a cena é desenhada, **Then** a luz que modela, a
   sombra, o disco e o céu vêm da mesma declaração, sem uma segunda luz de apoio.
2. **Given** um mapa de ambiente com sol, **When** usado como fonte, **Then** a proporção entre a luz do sol e a do
   céu é a do mapa, sem ajuste na cena.
3. **Given** a exposição automática ligada, **When** o sol desce do meio-dia ao horizonte, **Then** a imagem segue
   exposta de modo contínuo, sem tabela calculada na cena.
4. **Given** um ambiente de estúdio, **When** um metal polido o reflete, **Then** o reflexo e a iluminação vêm da
   mesma fonte, sem um ambiente constante somado à parte.

---

### User Story 6 - Meios e cáusticas com qualquer fonte (Priority: P2)

Quem põe névoa, água, vidro ou nuvens na cena vê a luz de qualquer tipo de fonte espalhada no meio e concentrada em
cáusticas, por um caminho só.

**Why this priority**: completa a unificação; os casos de hoje (sol na água, sol nas nuvens) já funcionam e não
podem regredir.

**Independent Test**: uma esfera de vidro e uma lâmina de água iluminadas por cada tipo de fonte; a cáustica no chão
e o feixe na névoa contra a referência.

**Acceptance Scenarios**:

1. **Given** uma esfera de vidro iluminada por uma luz esférica ou por um painel, **When** a cena é desenhada,
   **Then** há cáustica no chão com a forma e a energia da referência.
2. **Given** a cáustica de um vidro sólido e a de uma lâmina de água na mesma cena, **When** desenhadas, **Then** as
   duas vêm do mesmo caminho e têm a mesma exatidão.
3. **Given** uma luz que não é o sol sob uma camada de nuvens ou dentro de névoa, **When** a cena é desenhada,
   **Then** ela ilumina o meio com a mesma regra de fase, de sombra e de escolha de luz dos outros sistemas.

---

### User Story 7 - Qualidade e custo por perfil, e as cenas sem contornos (Priority: P3)

Quem ajusta o desempenho escolhe um perfil do renderizador e ele decide quantos ramos cada caminho segue, quantas
amostras de luz toma e quanto histórico guarda. As cenas do app deixam de ter os contornos listados no contexto.

**Why this priority**: é o fecho; depende das histórias anteriores.

**Independent Test**: as cenas do app sem os contornos, comparadas com as de hoje; os tempos por perfil medidos.

**Acceptance Scenarios**:

1. **Given** dois perfis do renderizador, **When** a mesma cena roda em cada um, **Then** a diferença de qualidade e
   de tempo vem só do perfil, sem ajuste na cena.
2. **Given** as cenas das gemas, do rosto, da água e do céu, **When** remontadas, **Then** não têm painéis de faísca
   sem sombra, direcional de apoio para o céu, exposição por tabela, nem filtro ou dispersão desligados por ruído.

### Edge Cases

- Uma fonte com área muito pequena ou muito distante: tende à fonte sem área, sem salto na imagem ao cruzar o limite.
- Uma fonte com área que corta uma superfície ou tem um objeto encostado nela.
- Muitas fontes (centenas): o custo por pixel segue limitado, e a imagem não ganha ruído que troca a cada quadro.
- Uma fonte que se move depressa: nenhum sistema mostra a luz de um estado anterior.
- A câmera e a luz mudando ao mesmo tempo.
- Uma fonte dentro de um meio (uma lâmpada debaixo d'água, dentro de um vidro, dentro da névoa).
- Um caminho que passa por muitas interfaces (uma gema, vidros empilhados) antes de ver a fonte.
- Uma fonte que ilumina mas não é visível, e uma visível com intensidade zero.
- Um objeto com material emissor que se deforma ou se move, e um material cuja emissão muda no tempo.
- Um objeto emissor muito pequeno e muito forte (o filamento, a brasa): sem pontos que trocam a cada quadro.
- A cena sem nenhuma fonte, só com céu ou só com emissores.
- O número de fontes acima do teto declarado: aviso explícito.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: O motor DEVE oferecer os tipos de luz — direcional, pontual, de foco, de área e de ambiente —, cada um
  declarado uma vez pelos seus parâmetros: a intensidade em unidade física, a cor, o tamanho da fonte (o disco
  angular da direcional, o raio da pontual e da de foco, a forma — retângulo, disco, esfera — e as medidas da de
  área), os cones e o perfil de emissão, o alcance, se projeta sombra e se é visível. Todo sistema de luz DEVE ler
  essa mesma declaração.
- **FR-001b**: Os tipos de luz que já existem (direcional, pontual, de foco, de área retangular, céu e mapa de
  ambiente) DEVEM continuar valendo com a mesma forma de declarar; os parâmetros novos DEVEM ter padrão que mantém o
  resultado de hoje.
- **FR-001a**: A emissão DEVE ser propriedade do material, não um tipo de luz: toda superfície cujo material emite
  DEVE iluminar a cena pelo mesmo transporte das fontes declaradas — com sombra, nos reflexos, através de
  transmissivos, na luz rebatida e nos meios —, com a emissão que o grafo do material dá em cada ponto, sem
  declaração de luz à parte.
- **FR-002**: Acrescentar um tipo de luz ou uma forma de fonte NÃO DEVE exigir código próprio em cada sistema de luz.
- **FR-003**: A luz e a sombra de uma fonte com área DEVEM ser calculadas pela área dela em todo sistema — o desenho,
  os acertos de raio, a iluminação global, a névoa, o reflexo e a refração —, com o mesmo resultado dentro da
  tolerância.
- **FR-003a**: A sombra DEVE ser parte do mesmo sistema: uma única pergunta — quanto da fonte se vê deste ponto —
  respondida para todo tipo e forma de fonte e para a superfície emissora, com a penumbra pelo tamanho da fonte, e
  lida por todo sistema (o desenho, os acertos de raio, a iluminação global, a névoa, a refração, o reflexo, as
  cáusticas, as nuvens). O método (mapa de sombra, raios) é escolha do motor pelo tipo de fonte e por quem pergunta,
  nunca da cena; os métodos DEVEM concordar dentro da tolerância.
- **FR-003b**: Tudo o que tapa luz DEVE tapá-la para toda fonte e todo sistema: malhas, corpos de partículas,
  sprites, superfícies de fluido, nuvens e névoa. Os tetos de fontes com sombra DEVEM ser do perfil do renderizador,
  com aviso explícito para a fonte que fica de fora.
- **FR-004**: Toda fonte com área e visível DEVE poder ser atingida por qualquer raio do motor e entregar a emissão
  dela; os tratamentos próprios de um sistema para a fonte vista e para o brilho do sol DEVEM deixar de existir.
- **FR-005**: O céu, o mapa de ambiente e o ambiente de estúdio DEVEM ser fontes do mesmo sistema; o sol DEVE ser
  declarado uma vez e servir ao céu, à iluminação, à sombra e ao disco.
- **FR-006**: O motor DEVE ter uma regra única para decidir quando um caminho segue os dois ramos de uma interface e
  quando escolhe um por sorteio, e uma regra única para escolher entre muitas fontes, usadas por todos os sistemas.
- **FR-007**: A luz de uma fonte vista por um ramo de reflexão ou de refração NÃO DEVE depender de sorteio: com a
  cena parada, o mesmo pixel DEVE mostrar o mesmo valor em quadros seguidos.
- **FR-008**: A luz espalhada num meio DEVE ter uma implementação só — a função de fase, a sombra e a escolha de
  fonte — para a névoa, a água, as nuvens e a iluminação global.
- **FR-009**: As cáusticas DEVEM atender as luzes declaradas de todo tipo e forma (o cone do foco, a área, o raio
  da fonte), com a potência na unidade de cada tipo, e DEVEM continuar num caminho só para sólidos e líquidos
  transparentes. A luz de ambiente e as superfícies emissoras dão cáustica pelo caminho traçado, não por emissão
  própria (limite declarado).
- **FR-010**: As intensidades DEVEM estar numa escala física única, e o motor DEVE oferecer exposição automática por
  medição da cena.
- **FR-011**: O motor DEVE ter um único detector de mudança das fontes e uma única contagem delas, consultados por
  todo sistema que guarda resultado entre quadros.
- **FR-012**: Com a câmera e a cena paradas e as fontes mudando, cada quadro DEVE ser igual, dentro da tolerância e
  na resolução cheia, ao da mesma cena parada naquele estado — também para a luz que chega por caminhos que terminam
  numa superfície opaca. O que se guarda entre quadros DEVE ser o que não depende da luz; a luz se recalcula.
- **FR-013**: Os orçamentos de qualidade (ramos por caminho, amostras de luz, quadros de histórico) DEVEM ser
  parâmetros do perfil do renderizador, não constantes de cada sistema nem ajustes de cada cena.
- **FR-013a**: A iluminação global que já existe DEVE ser aproveitada: a estrutura dela (as sondas, as cascatas, o
  cache, a coleta na tela) continua, e muda só o necessário para ela consumir o transporte comum — como os raios dela
  enxergam as fontes e as superfícies emissoras, a luz de área pela área, o espalhamento em meio, a escolha entre
  muitas fontes, a regra de dividir ou sortear e o detector de mudança das fontes.
- **FR-013b**: Ligar a iluminação global e escolher a qualidade dela (rebatimentos, espaçamento das sondas, cascatas)
  DEVE sair do perfil do renderizador; a cena só diverge do perfil quando declara por quê.
- **FR-014**: Pedir de uma fonte o que o motor não atende DEVE dar erro ou aviso explícito.
- **FR-015**: A imagem NÃO DEVE ser falseada para esconder ruído: nada de limitar o valor de uma amostra, e a
  sombra e a visibilidade DEVEM ser calculadas contra a geometria.
- **FR-016**: TODAS as cenas existentes DEVEM passar a usar o sistema de luz integrado — as do catálogo do app, as
  vitrines e a galeria de materiais, as cenas de vídeo e de teste do motor e as de medição de desempenho: as fontes
  declaradas pelos tipos de luz e pela emissão do material, a iluminação global e os orçamentos pelo perfil do
  renderizador, a exposição automática ou declarada, e nenhum dos contornos listados no contexto. Nenhuma cena fica no
  caminho antigo.
- **FR-017**: Todo recurso com resultado guardado entre quadros DEVE ter um caso de teste com a entrada mudando a
  cada quadro, comparado com o estado parado.
- **FR-018**: As cenas e os testes existentes de refração, sombra, iluminação global, céu, nuvens, cáusticas e
  materiais NÃO DEVEM regredir.

### Key Entities

- **Luz**: uma fonte declarada, de um dos tipos — direcional, pontual, de foco, de área, de ambiente —, com os
  parâmetros do tipo (intensidade em unidade física, cor, tamanho da fonte, cones e perfil de emissão, alcance) e as
  marcas de sombra e de visibilidade.
- **Superfície emissora**: a superfície de um objeto cujo material emite. Não é declarada como luz; o transporte a
  trata como fonte pela emissão do material.
- **Caminho de luz**: o percurso de um raio pela cena, com as regras comuns de seguir, dividir, sortear e terminar.
- **Fim de caminho**: onde um caminho termina e com que peso; não depende das fontes e pode ser guardado entre
  quadros.
- **Sombra**: a fração de uma fonte vista de um ponto, com o que o meio no caminho deixa passar. Uma resposta só por
  fonte e por ponto, qualquer que seja o sistema que pergunta.
- **Meio**: o que espalha ou absorve luz no volume (névoa, água, nuvem, vidro), com a sua função de fase.
- **Perfil do renderizador**: o conjunto de orçamentos de qualidade e custo.
- **Estado das fontes**: o retrato das fontes num quadro, de onde sai o aviso único de mudança.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: Para cada forma de fonte, a luz num chão difuso vista diretamente, por um espelho e através de um vidro
  plano difere da referência de precisão dupla em no máximo 3 % por região, nas três vistas.
- **SC-002**: Na vitrine das gemas, com a câmera e as luzes paradas, a fração de pixels das gemas que muda mais de
  2 % entre quadros seguidos depois de a imagem assentar é menor que 0,1 %.
- **SC-003**: Na mesma cena com as luzes girando, cada quadro difere da cena parada naquele estado em no máximo 3 %
  por região, e a inspeção ampliada 4 vezes não mostra grade, pente, vibração nem pontos que trocam de lugar.
- **SC-004**: A vitrine das gemas em 1280 × 720 não fica mais lenta que hoje (cerca de 55 ms por quadro, dos quais
  cerca de 34 ms na refração, medidos em 2026-11-25 no M4); o custo de cada fonte acrescentada é medido como fração
  do quadro de 60 Hz.
- **SC-005**: Todas as cenas existentes (do app e do motor) usam o sistema de luz integrado, conferidas uma a uma
  numa lista registrada; nenhuma mantém os contornos listados no contexto, e cada cena fica dentro da tolerância
  visual da versão de hoje ou melhor, conferida por quadro.
- **SC-006**: Uma forma de fonte nova é atendida por todos os sistemas de luz com alteração num único lugar do motor.
- **SC-007**: Existe uma única implementação de cada um destes comportamentos: incidência de fonte com área, fonte
  atingida por raio, espalhamento em meio, escolha entre muitas fontes, dividir ou sortear o caminho, detector de
  mudança das fontes.
- **SC-008**: A cáustica de uma esfera de vidro sob cada forma de fonte tem a energia da referência dentro de 10 %.
- **SC-009**: Todos os testes existentes de refração, sombra, iluminação global, céu, nuvens, cáusticas e materiais
  passam sem afrouxar critério.

## Assumptions

- A base comum de hoje (a luz que chega de uma fonte a um ponto, a sombra e o meio por luz, a luz direta num ponto
  atingido por raio, a resposta do material, a estrutura de raios e a avaliação em ondas) é reaproveitada e
  estendida; a spec não cria um caminho paralelo.
- As tolerâncias (3 % por região, 10 % na energia da cáustica) seguem as dos testes de hoje da refração e das
  cáusticas; podem ser ajustadas no plano com justificativa medida.
- O piso de desempenho é o M4; os números de tempo são frações do quadro de 60 Hz, e nada é específico de uma
  plataforma.
- O levantamento do motor e das cenas foi feito por leitura; o plano conferiu que só o sol ilumina as
  nuvens hoje; ficam por conferir na implementação por que o rosto mantém os painéis fracos apesar da sombra de área
  da spec 013 e por que o disco do sol fica desligado nas cenas com vidro ou luz rebatida.
- A água usa o sistema de luz integrado como tudo o mais (pedido do usuário, 2026-11-25: "Água também deve usar o
  sistema de iluminação integrado"): as fontes, a sombra, a luz que atravessa, o espalhamento e as cáusticas. A
  física dela (partículas, superfície, campo) não muda.
- As políticas do projeto valem: Resource, evento e Flow; nada na CPU por quadro; estado entre quadros só pelo canal
  temporal da spec 037; laços de GPU com teto constante; páginas e arena onde couber, sem estrutura paralela
  equivalente; testes pelo caminho de autoria.

## Fora do escopo

- A física da água (partículas, superfície) e a simulação das nuvens.
- Os materiais pendentes da spec 011 (opala, gelo, brita, asfalto, o olho, os da pasta de exemplos).
- As tarefas T043 e T044 da spec 013, salvo se a unificação as resolver de passagem.
- Pelo e cabelo.
