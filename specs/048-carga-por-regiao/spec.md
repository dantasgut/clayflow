# Feature Specification: Carga por região, carga à frente da câmera e nível de detalhe

**Feature Branch**: `feature/048-carga-por-regiao` (criado do `develop` em `4005f9c6`)

**Created**: 2026-12-19

**Status**: Draft

**Input**: User description: "Carga por região, streaming e LOD não foram feitos?" e, depois da resposta de que não,
"Vamos fazer" (2026-12-19).

Item 4 da fila do [ROADMAP](../ROADMAP.md) (seção 5.4) e pedido 2 da
[ADR 0001](../adr/0001-pedidos-morphsociety.md), com o nível de detalhe de geometria que a fase F7 previa (a 020, que
nunca foi criada) e a compactação dos pools que a ADR deixou do pedido 1.

## Contexto e Problema

Levantamento por leitura do código em 2026-12-19 (`develop` em `4005f9c6`).

Hoje toda cena do motor existe inteira na GPU do começo ao fim: o que o autor insere é alocado, enviado, compilado,
desenhado e simulado, esteja a um metro ou a dez quilômetros da câmera. Isso basta para as cenas de demonstração e
não serve a um mundo: um mapa de dezenas de quilômetros não cabe na memória, não cabe no quadro e não pode esperar a
carga inteira para começar.

O que um mundo pede é que só o entorno de quem olha exista:

| Anel  | O que acontece ali                                        |
| ----- | --------------------------------------------------------- |
| Perto | Desenhado com todo o detalhe e simulado (física, colisão) |
| Longe | Desenhado com menos detalhe, sem simulação                |
| Fora  | Nada: nem memória, nem desenho, nem simulação             |

E que as partes do mundo entrem e saiam conforme a câmera anda, à frente do movimento, sem quadro longo e sem a
memória crescer.

**O que falta no motor** (nenhuma destas peças existe):

- uma unidade de carga: um conjunto de coisas do mundo que entra e sai junto;
- quem decide o que carregar primeiro, e quanto cabe num quadro;
- a troca entre "só desenhado" e "desenhado e simulado" sem recarregar;
- desenhar a mesma peça com menos detalhe quando ela está longe;
- saber quanta memória está em uso e respeitar um teto;
- devolver a memória de quem saiu sem deixar os pools em pedaços.

**O que já existe e serve de base** (a reusar, não a refazer):

- a carga sob demanda por páginas, com orçamento por quadro, em quatro lugares: as texturas virtuais, as sombras
  virtuais, as nuvens e o campo dos fluidos;
- os pools em arena, em que um recurso ocupa uma faixa de registros;
- a compilação de programas em segundo plano e a prontidão do motor;
- o descarte, na GPU, do que está fora do campo de visão ou escondido;
- a malha adaptativa das superfícies paramétricas pela curvatura e pela distância;
- a posição em duas partes (bloco inteiro e parte local, spec 044), que já dá precisão a um mundo grande, e as várias
  vistas;
- a ordem do quadro por dependências, com a parada declarada de um estágio (spec 043);
- a colisão única por grade (spec 046) e o sono dos corpos (spec 045).

**Escala de referência** (do jogo que pediu, não constante do motor): o anel de perto de 0,5 a 2 km, o de longe até
14 km, deslocamento de até 300 km/h.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - O mundo em regiões que entram e saem (Priority: P1)

O autor de uma cena grande divide o mundo em regiões e diz ao motor o que há em cada uma. O motor mantém carregadas só
as regiões que o autor pede; uma região que sai devolve tudo o que ocupava.

**Why this priority**: é a unidade de que todo o resto depende; sozinha já permite uma cena maior do que a memória,
com o autor decidindo à mão o que carrega.

**Independent Test**: uma cena com 100 regiões declaradas e 4 carregadas ocupa a memória e o tempo de quadro de uma
cena só com essas 4; carregar e descarregar as mesmas regiões 100 vezes deixa a memória no valor do começo.

**Acceptance Scenarios**:

1. **Given** uma cena com regiões declaradas e nenhuma carregada, **When** o autor pede a carga de uma região,
   **Then** o conteúdo dela aparece no quadro em que fica pronta, de uma vez, e o motor avisa que ela está pronta.
2. **Given** uma região carregada, **When** o autor pede a descarga, **Then** nada dela é desenhado nem simulado a
   partir do quadro seguinte, a memória dela volta, e o motor avisa que ela saiu.
3. **Given** uma região declarada e não carregada, **When** o quadro é desenhado, **Then** ela não custa memória de
   vídeo nem tempo de quadro.
4. **Given** regiões carregadas e descarregadas muitas vezes em ordens diferentes, **When** a memória livre fica em
   pedaços pequenos demais para uma região nova, **Then** o motor a reorganiza sozinho, sem o autor pedir, sem parar
   o quadro e sem que nada na tela mude.
5. **Given** o conteúdo de uma região ainda sendo preparado, **When** o autor cancela o pedido ou pede a descarga,
   **Then** a região volta a "fora" sem deixar nada para trás.

---

### User Story 2 - A carga à frente do movimento, sem quadro longo (Priority: P1)

O autor diz ao motor os raios dos anéis em volta de quem olha; o motor decide sozinho o que carregar e descarregar
conforme a câmera anda, começando pelo que está mais perto e na direção do movimento, sem que nenhum quadro demore
mais por causa da carga.

**Why this priority**: sem isto o autor teria de escrever a política de carga a cada jogo, e uma carga sem orçamento
trava o quadro — é o que impede hoje andar por um mundo.

**Independent Test**: num percurso em linha reta, em velocidade alta, por um mundo de regiões sintéticas, o conteúdo
está sempre pronto antes de entrar no campo de visão do anel de perto, e a distribuição do tempo de quadro com a
carga acontecendo é a mesma de quando nada carrega.

**Acceptance Scenarios**:

1. **Given** a câmera andando numa direção, **When** uma região entra no alcance, **Then** as regiões à frente do
   movimento ficam prontas antes das que ficam para trás ou para os lados.
2. **Given** muitas regiões na fila ao mesmo tempo (a câmera deu um salto), **When** o motor as carrega, **Then** o
   trabalho é repartido em vários quadros e nenhum quadro passa do orçamento declarado; as mais próximas primeiro.
3. **Given** uma região com um tipo de peça nunca visto (um material novo, uma forma nova), **When** ela é carregada,
   **Then** a preparação dos programas dela acontece em segundo plano e a região só aparece quando tudo dela está
   pronto — nenhuma peça surge sozinha antes das outras nem o quadro para à espera.
4. **Given** duas vistas (duas câmeras) em lugares diferentes, **When** cada uma anda, **Then** uma região fica
   carregada enquanto qualquer vista precisar dela e sai quando nenhuma precisar.
5. **Given** a câmera parada, **When** os quadros passam, **Then** nada é carregado nem descarregado e o custo do
   quadro é o de uma cena comum com o mesmo conteúdo.
6. **Given** a câmera indo e voltando na fronteira entre duas regiões, **When** ela cruza a fronteira muitas vezes,
   **Then** as regiões não ficam carregando e descarregando a cada cruzada.

---

### User Story 3 - Perto simula, longe só desenha (Priority: P2)

Uma região carregada pode estar em dois níveis: só desenhada, ou desenhada e simulada. A passagem de um nível ao outro
não recarrega nada.

**Why this priority**: é o que faz o anel de longe caber no quadro (a simulação é a parte cara), e o que dá
continuidade ao que se move quando o jogador chega perto.

**Independent Test**: uma cena com uma região de corpos em queda no nível "só desenhada" tem o tempo de física de uma
cena sem esses corpos; ao passar para "simulada", os corpos caem a partir de onde estavam, no quadro seguinte.

**Acceptance Scenarios**:

1. **Given** uma região só desenhada, **When** ela passa a simulada, **Then** a física, a colisão e as consultas
   passam a valer para o que há nela a partir do quadro seguinte, sem novo envio de dados nem nova preparação.
2. **Given** uma região simulada com corpos em movimento, **When** ela passa a só desenhada, **Then** os corpos ficam
   onde estavam, visíveis, e deixam de custar tempo de simulação.
3. **Given** um corpo simulado que cruza a fronteira para uma região só desenhada, **When** ele a atravessa, **Then**
   ele não some, não atravessa o chão dela e não fica simulando sozinho numa região que não simula.
4. **Given** regiões simuladas e só desenhadas lado a lado, **When** o quadro é medido, **Then** o tempo de simulação
   cresce com o que está nas simuladas, e não com o total carregado.

---

### User Story 4 - A mesma peça com menos detalhe ao longe (Priority: P2)

O autor dá a uma peça versões com menos detalhe (ou pede que o motor as escolha entre as que ele forneceu); o motor
desenha a versão que basta para o tamanho com que a peça aparece na tela, sem salto visível na troca.

**Why this priority**: o anel de longe tem a maior parte das peças e a menor parte dos pixels; sem isto o desenho
dele custa como se estivesse perto.

**Independent Test**: uma cena com dez mil cópias de uma peça espalhadas até longe custa, no desenho, uma fração
declarada do que custa com todas no detalhe máximo, e a imagem difere da de detalhe máximo menos do que um limiar por
pixel; andando em direção a uma peça, nenhuma troca de versão muda a imagem além desse limiar de um quadro para o
seguinte.

**Acceptance Scenarios**:

1. **Given** uma peça com várias versões de detalhe, **When** ela ocupa poucos pixels na tela, **Then** é desenhada
   a versão mais simples que mantém a silhueta dentro do erro declarado.
2. **Given** a câmera se aproximando de uma peça, **When** a versão muda, **Then** não há salto visível: a diferença
   da imagem entre o quadro antes e o depois da troca fica dentro do limiar.
3. **Given** muitas cópias da mesma peça a distâncias diferentes, **When** o quadro é desenhado, **Then** cada cópia
   usa a versão da sua distância, e a escolha não custa trabalho por cópia fora da GPU.
4. **Given** uma peça com versões de detalhe que projeta sombra e aparece em reflexos, **When** ela muda de versão,
   **Then** a sombra e o reflexo dela continuam coerentes com o que se vê (sem sombra que se descola nem buraco).
5. **Given** uma peça sem versões de detalhe declaradas, **When** ela é desenhada, **Then** tudo funciona como hoje.
6. **Given** uma peça além da distância em que a versão mais simples ainda ocupa um pixel, **When** o quadro é
   desenhado, **Then** ela não é desenhada.

---

### User Story 5 - A memória sob controle (Priority: P2)

O autor declara quanto de memória de vídeo o mundo pode usar; o motor sabe quanto está usando, por região e no total,
e se mantém dentro do teto.

**Why this priority**: o navegador não diz quanta memória a página ocupa; sem contabilidade própria, a única notícia
de falta de memória é a perda do dispositivo.

**Independent Test**: num vaivém longo por um mundo maior que o teto, o total contado nunca passa do teto e, ao fim,
volta ao valor do começo dentro de uma margem pequena.

**Acceptance Scenarios**:

1. **Given** regiões carregadas, **When** o autor pergunta, **Then** o motor diz quanto cada região ocupa e o total.
2. **Given** o total perto do teto, **When** uma região nova precisa entrar, **Then** o motor libera primeiro as
   regiões de menor prioridade (as mais longe e fora da direção do movimento) e só então a carrega.
3. **Given** o teto menor do que o necessário para o anel de perto, **When** isso acontece, **Then** o motor avisa o
   autor com o quanto falta, mantém o que couber pela prioridade e não perde o dispositivo.
4. **Given** uma hora de ida e volta pelo mesmo trecho, **When** se compara a memória do começo e do fim, **Then**
   ela é a mesma dentro da margem declarada.

---

### User Story 6 - De onde vem o conteúdo de uma região (Priority: P3)

O conteúdo de uma região pode vir de duas formas: a aplicação o fornece quando o motor pede, ou a região declara uma
regra que o motor executa na GPU a partir de uma semente.

**Why this priority**: a primeira forma atende a todo mundo desde já; a segunda é o que permite mundos que não cabem
em arquivo, e é a base em que o terreno procedural vai se apoiar depois.

**Independent Test**: a mesma região carregada, descarregada e carregada de novo pela regra com a mesma semente dá o
mesmo conteúdo, bit a bit; uma região cujo conteúdo a aplicação demora a fornecer não atrasa as outras.

**Acceptance Scenarios**:

1. **Given** uma região cujo conteúdo é da aplicação, **When** o motor decide carregá-la, **Then** ele avisa a
   aplicação, que entrega o conteúdo quando o tiver; a região fica pronta depois disso.
2. **Given** uma região com regra e semente, **When** o motor a carrega, **Then** o conteúdo é produzido na GPU, sem
   passar pela aplicação, e é o mesmo a cada carga.
3. **Given** a aplicação que demora ou falha ao fornecer uma região, **When** o prazo passa, **Then** as outras
   regiões seguem carregando, e o autor é avisado da que falhou.

---

### Edge Cases

- A câmera salta para longe (teletransporte, corte): tudo o que estava carregado sai da prioridade e o entorno novo
  entra; o que o autor vê enquanto isso é declarado (nada, ou o anel de longe primeiro), nunca um quadro travado.
- Uma peça maior do que uma região, ou que fica na fronteira: pertence a uma região só e aparece inteira.
- Uma região vazia: carrega e fica pronta no mesmo instante, sem custo.
- Uma região pedida, cancelada e pedida de novo antes de ficar pronta: um só carregamento chega ao fim.
- O teto de memória menor do que uma única região: aviso ao autor, a região não entra, o resto segue.
- Regiões de tamanhos muito diferentes na mesma fila: uma grande não segura as pequenas mais prioritárias.
- A mesma cena muito longe da origem (a posição em blocos da 044): tudo se comporta igual.
- A perda do dispositivo com regiões carregadas: ao voltar, as regiões que estavam prontas são carregadas de novo
  pela mesma fila.
- Um corpo em movimento rápido numa região que deixa de simular no meio do voo.
- Uma luz, uma sombra ou um reflexo de uma região carregada sobre outra que acabou de sair.
- Versões de detalhe com materiais diferentes entre si, ou com número de partes diferente.
- Uma peça que muda de versão exatamente quando entra ou sai do campo de visão.

## Requirements _(mandatory)_

### Functional Requirements

**A região**

- **FR-001**: O autor DEVE poder declarar regiões do mundo, cada uma com um volume no espaço, e associar a cada região
  o que existe nela.
- **FR-002**: Cada região DEVE ter um estado visível ao autor: fora, na fila, carregando, pronta, saindo.
- **FR-003**: O conteúdo de uma região DEVE aparecer inteiro no mesmo quadro: nenhuma parte dela é desenhada antes de
  toda ela estar pronta.
- **FR-004**: Uma região fora NÃO DEVE custar memória de vídeo nem tempo de quadro.
- **FR-005**: A descarga de uma região DEVE devolver tudo o que ela ocupava; depois de carregar e descarregar as
  mesmas regiões repetidas vezes, a memória em uso DEVE voltar ao valor inicial.
- **FR-006**: O motor DEVE avisar o autor quando uma região entra na fila, quando fica pronta e quando sai, e quando
  a carga dela falha.
- **FR-007**: O autor DEVE poder pedir e cancelar a carga de uma região diretamente, sem usar a política automática.
- **FR-008**: O volume e a posição de uma região DEVEM valer a qualquer distância da origem, com a mesma exatidão
  (a posição em blocos da spec 044).

**A fila e o orçamento**

- **FR-009**: O autor DEVE poder declarar os anéis em volta de quem olha (o alcance de "simulado" e o de
  "desenhado"); o motor DEVE então pedir e liberar regiões sozinho conforme as vistas se movem.
- **FR-010**: A ordem de carga DEVE seguir a prioridade: mais perto primeiro e, à mesma distância, à frente do
  movimento primeiro; a de descarga, o inverso.
- **FR-011**: O trabalho de carga de um quadro (o que se envia e o que se prepara) DEVE respeitar um orçamento
  declarado; o que não couber fica para os quadros seguintes.
- **FR-012**: A carga NÃO DEVE alongar o quadro: a distribuição do tempo de quadro com carga em curso DEVE ficar
  dentro de uma margem declarada da distribuição sem carga.
- **FR-013**: A preparação de programas novos trazidos por uma região DEVE acontecer em segundo plano, e a região só
  fica pronta depois dela.
- **FR-014**: Com várias vistas, uma região DEVE ficar carregada enquanto alguma vista precisar dela, no nível mais
  alto pedido entre elas.
- **FR-015**: O motor DEVE evitar o vaivém na fronteira: uma região só sai depois de estar além do alcance por uma
  folga declarada.
- **FR-016**: Com as vistas paradas e nada na fila, a existência das regiões NÃO DEVE acrescentar trabalho por quadro
  fora da GPU.

**Os níveis de uma região**

- **FR-017**: Uma região pronta DEVE poder estar em "só desenhada" ou em "desenhada e simulada", e passar de um nível
  ao outro sem novo envio de dados nem nova preparação, com efeito no quadro seguinte.
- **FR-018**: O que está numa região só desenhada NÃO DEVE custar tempo de simulação (física, colisão, consultas).
- **FR-019**: Ao voltar a simular, o que há na região DEVE continuar do estado em que parou.
- **FR-020**: O motor DEVE definir e documentar o que acontece com um corpo simulado que chega à fronteira de uma
  região que não simula, e com um corpo em movimento numa região que deixa de simular; em nenhum caso o corpo some,
  atravessa o que é sólido ou segue simulando fora das regiões simuladas.

**O nível de detalhe**

- **FR-021**: O autor DEVE poder dar a uma peça versões com menos detalhe.
- **FR-022**: O motor DEVE desenhar, para cada cópia de cada peça, a versão que mantém o erro na tela dentro de um
  limite declarado, escolhida pelo tamanho com que a cópia aparece em cada vista.
- **FR-023**: A escolha da versão NÃO DEVE custar trabalho por cópia fora da GPU.
- **FR-024**: A troca de versão NÃO DEVE produzir salto visível: a diferença de imagem entre quadros seguidos, na
  troca, DEVE ficar dentro de um limiar declarado.
- **FR-025**: A sombra, o reflexo e a luz rebatida de uma peça com versões de detalhe DEVEM continuar coerentes com a
  peça que se vê.
- **FR-026**: Uma peça que ocuparia menos de um limite declarado de pixels NÃO DEVE ser desenhada.
- **FR-027**: Uma peça sem versões declaradas DEVE se comportar como hoje, sem custo a mais.
- **FR-028**: O nível de detalhe DEVE valer para as malhas comuns e para os conjuntos de cópias de uma mesma peça; as
  superfícies paramétricas seguem com a malha adaptativa que já têm.

**A memória**

- **FR-029**: O motor DEVE contar a memória de vídeo que aloca, e informar ao autor o total e o de cada região.
- **FR-030**: O autor DEVE poder declarar um teto; o motor DEVE manter o total contado dentro dele, liberando as
  regiões de menor prioridade antes de carregar outras.
- **FR-031**: Quando o teto não comporta nem o anel de perto, o motor DEVE avisar o autor com o quanto falta e seguir
  funcionando com o que couber.
- **FR-032**: Quando a memória livre fica em pedaços que não servem a uma região nova, o motor DEVE reorganizá-la
  sozinho, repartindo o trabalho em quadros, sem ler dados de volta da GPU e sem mudar nada na imagem.

**A fonte do conteúdo**

- **FR-033**: O conteúdo de uma região DEVE poder vir da aplicação, entregue em resposta a um pedido do motor, no
  tempo da aplicação.
- **FR-034**: O conteúdo de uma região DEVE poder vir de uma regra com semente, executada na GPU, que dá o mesmo
  resultado a cada carga.
- **FR-035**: A demora ou a falha de uma região NÃO DEVE atrasar as outras.

**Geral**

- **FR-036**: Uma cena que não declara regiões nem versões de detalhe DEVE dar a mesma imagem, a mesma simulação e o
  mesmo tempo de quadro de hoje.
- **FR-037**: Tudo isto DEVE funcionar em qualquer adaptador que o motor já atende, sem caminho próprio por
  fabricante ou por navegador.
- **FR-038**: O que for visível DEVE ter cena de demonstração no catálogo, e um guia para o autor.

### Key Entities

- **Região**: uma parte do mundo que entra e sai inteira. Tem volume, estado, nível, prioridade, o que ocupa de
  memória e a fonte do conteúdo.
- **Conteúdo de uma região**: as peças, os corpos, as luzes e o que mais o autor pôs nela.
- **Anéis**: os alcances em volta de cada vista que dizem o nível que uma região deve ter.
- **Fila de carga**: as regiões à espera, na ordem da prioridade, e o orçamento por quadro.
- **Versões de detalhe de uma peça**: a mesma peça em graus de detalhe, com o erro de cada uma.
- **Conta de memória**: quanto o motor alocou, por região e no total, e o teto.
- **Fonte do conteúdo**: a aplicação (sob pedido) ou uma regra com semente.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: Num percurso de 20 km a 300 km/h por um mundo de regiões, com os anéis na escala de referência, nenhum
  quadro leva mais que o dobro do quadro mediano do mesmo percurso, e o percentil 99 fica dentro de 1,25 vez o
  mediano. (O pedido do jogo: nenhum quadro acima de 33 ms e percentil 99 até 20 ms; medido aqui como razão, na mesma
  rodada, porque o tempo absoluto desta máquina varia de um dia para o outro.)
- **SC-002**: Nesse percurso, o conteúdo de uma região está pronto antes de ela entrar no anel de perto em pelo menos
  99 % das vezes.
- **SC-003**: A troca de nível de uma região (só desenhada para simulada, e de volta) tem efeito no quadro seguinte e
  não acrescenta mais que 10 % ao tempo do quadro em que acontece.
- **SC-004**: A primeira carga de uma região com um tipo de peça nunca visto não produz quadro mais longo que o dobro
  do mediano.
- **SC-005**: Depois de 30 minutos de ida e volta pelo mesmo trecho, a memória contada difere da do começo em no
  máximo 5 %, e nunca passou do teto declarado.
- **SC-006**: Uma cena com 100 regiões declaradas e 4 carregadas custa, em memória e em tempo de quadro, o mesmo que
  a cena só com essas 4, dentro de 2 %.
- **SC-007**: Com dez mil cópias de uma peça espalhadas até o anel de longe, o desenho com versões de detalhe custa
  no máximo um terço do desenho com todas no detalhe máximo, e a imagem difere da de detalhe máximo em menos de 1 %
  da luminância média por região da tela.
- **SC-008**: Aproximando-se de uma peça em velocidade constante, nenhuma troca de versão muda mais que 2 % dos
  pixels dela em mais de 2 % de um quadro para o seguinte.
- **SC-009**: Uma região só desenhada com mil corpos não acrescenta mais que 2 % ao tempo de simulação da cena sem
  eles.
- **SC-010**: Com as vistas paradas, a cena com regiões tem o mesmo tempo de quadro, dentro de 2 %, da mesma cena sem
  regiões, e nenhum trabalho por quadro a mais fora da GPU.
- **SC-011**: Uma região produzida por regra com semente dá o mesmo conteúdo em duas cargas, bit a bit.
- **SC-012**: Todas as cenas e os testes existentes dão o mesmo resultado de antes.

## Assumptions

- **Uma spec só para as três coisas** (decisão minha): a região, a carga à frente da câmera e o nível de detalhe são
  a mesma necessidade — só o entorno existe na GPU, em anéis — e o anel de longe não fecha sem o nível de detalhe.
- **Fora da ordem da fila**: o item 3 (o estágio temporal e o antisserrilhado únicos) fica para depois, pelo "Vamos
  fazer" do usuário sobre este item.
- **A região é do autor**: o motor não impõe uma grade; o autor escolhe o tamanho e a forma das regiões. Uma grade
  regular é o caso comum e deve ser fácil de declarar.
- **Dois níveis por região** (só desenhada; desenhada e simulada), como a ADR 0001 decidiu. Mais níveis de simulação
  (simulação simplificada ao longe) ficam fora.
- **As versões de detalhe são dadas pelo autor.** Gerar versões simplificadas de uma malha automaticamente fica fora;
  entra só se a pesquisa do plano mostrar que cabe sem trabalho na CPU.
- **O nível de detalhe do terreno** fica com o terreno procedural (021), que não existe ainda; aqui entram as malhas
  comuns e os conjuntos de cópias.
- **A fonte dos dados é a aplicação ou uma regra na GPU.** O motor não lê arquivos nem busca dados na rede: no
  navegador isso é da aplicação. Montar malhas em processos auxiliares da CPU ficou fora pela ADR 0001.
- **A memória contada é a que o motor aloca.** O navegador não informa a memória ocupada pela página; o teto vale
  sobre a conta do motor.
- **As medidas são do Mac** (Apple Metal), como razões medidas na mesma rodada; nada é medido na RTX 4090 nesta spec.
- **A simulação de fluidos por região** segue as regras dos domínios que já existem (044, 047); uma região que deixa
  de simular para os fluidos dela como para os corpos.
- **Fora do escopo**: o gerador de terreno (021) e o Grafo de Geometria (032); a vegetação (022) e as criaturas (023);
  a água em grande escala (029); as consultas que faltam do pedido 3 da ADR (`pick`, `overlap`, navegação); rede,
  servidor e sincronização entre jogadores.

## Dependências

- **044** (posição em blocos, várias vistas) e **043** (ordem do quadro, parada de estágio): integradas.
- **045** (sono dos corpos) e **046** (colisão única): integradas.
- A carga sob demanda por páginas e a arena de pools: existentes, a reusar.
- Depois desta spec, e apoiados nela: o terreno procedural (021) e a água em grande escala (029).
