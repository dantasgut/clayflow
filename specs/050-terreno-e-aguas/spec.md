# Feature Specification: Terreno procedural e águas em grande escala

**Feature Branch**: `feature/050-terreno-e-aguas` (criado do `develop` em `bcd92838`)

**Created**: 2026-12-24

**Status**: Draft

**Input**: User description: "Vamos fazer a água AAA para lagos, oceanos rios cachoeiras, e vamos aproveitar para fazer
efeito de espuma, respingos que já fizemos no tanque somente no local onde a câmera está mais próximo da camera e
quando há interação de contato com a água" (2026-12-05); no mesmo dia: os rios podem ser largos e profundos, não só
rasos, e o terreno procedural entra nesta fase, com os rios sobre ele; "Vamos fazer o geometry nodes com as aguas e
terreno primeiro" (2026-12-19); "Pode iniciar" (2026-12-24).

É a 029 (água em grande escala) com a 021 (terreno procedural) do [ROADMAP](../ROADMAP.md) — item 6 da fila da seção
5.4, descrito na seção 5.5 —, com o número 050 pela ordem de criação. Segunda de duas specs: a
[049](../049-grafo-de-geometria/spec.md) entregou o Grafo de Geometria; esta entrega o terreno e as águas sobre ele.
Depois dela vêm a 051 (vegetação procedural) e a implementação da 048 (carga por região e nível de detalhe).

## Contexto e Problema

Levantamento por leitura do código em 2026-12-24 (`develop` em `bcd92838`).

O autor de um mundo quer um relevo com quilômetros de extensão, o mar até o horizonte, lagos, rios e cachoeiras — e
quer que a água se comporte como água onde alguém olha de perto ou toca nela. Hoje o motor tem água de verdade só num
tanque: partículas simuladas, com superfície contínua, refração, reflexo e cáusticas traçados, espuma e borrifo. Isso
não cobre um oceano, e um oceano inteiro de partículas não cabe em máquina nenhuma.

**O que já existe**

| Peça                      | O que faz hoje                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Água de partículas        | Três solvers de fluido num domínio único por cena (uma caixa presa a uma âncora)                           |
| Superfície das partículas | Campo de distância em blocos esparsos, refeito a cada quadro; um por cena                                  |
| Óptica                    | Refração, absorção e reflexo traçados; qualquer superfície transmissiva e os volumes passam por ela        |
| Cáusticas                 | Fótons traçados da luz, através da água, até o fundo                                                       |
| Espuma, borrifo e bolhas  | Partículas secundárias que nascem de um corpo de fluido                                                    |
| Torneira                  | Fonte que faz nascer partículas do solver numa reserva                                                     |
| Colisão                   | Um sistema só para todos os solvers; colisor de altura de uma superfície e colisor da malha de um grafo    |
| Grafo de Geometria        | Grade, deslocar, normais, distribuir, cópias como instâncias, atributos até o material, ruídos, consulta   |
| Superfície paramétrica    | Malha que se adapta à curvatura e à distância; um domínio só (usada como relevo de ±6 km nas cenas do céu) |
| Páginas sob demanda       | Quatro usos com orçamento por quadro e um alocador comum                                                   |
| Mundo grande              | Posição em bloco inteiro mais parte local; várias vistas                                                   |
| Céu e luz                 | Céu físico, nuvens, sol; transporte de luz comum                                                           |

**O que falta**

- **Água ampla**: não há ondas por espectro, nem águas rasas, nem qualquer água descrita por altura. Existe só uma
  ondulação procedural da normal, sem simulação.
- **Terreno**: o exemplo de terreno do grafo é uma grade de 40 m. Não há relevo em escala de quilômetros com detalhe
  pela distância, nem erosão, nem leito ou margem.
- **Onde a água fica**: nada deriva do relevo onde há lago, por onde corre um rio, onde ele cai.
- **A água de partículas acionada**: o domínio de partículas é fixo na cena. Não nasce onde há contato nem perto da
  câmera, não troca massa com outra água e não some quando ninguém olha.
- **Corpos na água ampla**: nada flutua nem é arrastado fora do tanque de partículas.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Um relevo de quilômetros gerado por semente (Priority: P1)

O autor declara um terreno por regras — camadas de relevo, uma semente, a extensão — e obtém um relevo que vai até
onde a vista alcança, com o detalhe concentrado perto de quem olha.

**Why this priority**: tudo o mais desta spec acontece sobre o terreno — a costa, o leito dos rios, a bacia dos lagos.
E é o terreno que a 048 vai cortar em regiões.

**Independent Test**: um terreno de 16 km com a câmera a 2 m do chão, depois voando sobre ele; conferir que não há
fresta entre níveis de detalhe, que o chão sob a câmera tem resolução de centímetros e o horizonte de dezenas de
metros, e que a mesma semente devolve o mesmo relevo.

**Acceptance Scenarios**:

1. **Given** um terreno declarado com semente e extensão, **When** a cena roda, **Then** o relevo aparece inteiro até o
   limite declarado, sem a aplicação entregar malha alguma.
2. **Given** a câmera em movimento sobre o terreno, **When** o detalhe muda com a distância, **Then** não aparece
   fresta, degrau nem salto visível na troca.
3. **Given** a mesma semente e os mesmos parâmetros, **When** o terreno é gerado de novo — na origem ou a 10⁶ m dela —,
   **Then** o resultado é idêntico.
4. **Given** um corpo solto sobre o terreno, **When** ele cai, **Then** para sobre o relevo que se vê, em qualquer
   ponto dele.
5. **Given** o sol baixo, **When** o terreno é desenhado, **Then** as montanhas fazem sombra sobre os vales e aparecem
   no reflexo da água.
6. **Given** um valor do terreno editado (a altura de uma camada, a semente), **When** o quadro seguinte roda,
   **Then** o relevo novo aparece, sem travar o quadro.

---

### User Story 2 - O relevo tem a forma que a água lhe deu (Priority: P1)

O relevo não é só ruído: a erosão escava vales e deposita sedimento, e do relevo sai onde a água fica e por onde
corre. O autor não desenha o rio; ele declara a chuva e as nascentes, e o rio aparece no vale.

**Why this priority**: um relevo de ruído puro não tem vales contínuos, e um rio posto à mão sobre ele sobe morro. A
água precisa de um leito que desça.

**Independent Test**: num terreno com erosão, soltar água numa nascente e conferir que o caminho calculado só desce,
chega ao mar ou a um lago, e que o terreno tem leito escavado e margem marcada ao longo dele.

**Acceptance Scenarios**:

1. **Given** um terreno com erosão ligada, **When** ele é gerado, **Then** tem vales contínuos que descem até uma bacia
   ou até o nível do mar, e o material distingue rocha exposta de sedimento depositado.
2. **Given** nascentes ou chuva declaradas, **When** o terreno é gerado, **Then** os rios seguem as linhas por onde a
   água escoa, os lagos ocupam as bacias fechadas até o ponto em que transbordam, e a costa fica onde o relevo cruza o
   nível do mar.
3. **Given** um rio calculado, **When** se olha o terreno sem a água, **Then** há leito e margens escavados ao longo
   dele, e os pontos do terreno sabem se são leito, margem ou seco.
4. **Given** um desnível abrupto no leito, **When** o rio passa por ele, **Then** ali há uma cachoeira.

---

### User Story 3 - O mar até o horizonte (Priority: P1)

O autor declara um mar pelo vento que sopra sobre ele — velocidade, direção, a distância em que o vento age — e pela
profundidade. As ondas têm a estatística de um mar real e vão até o horizonte.

**Why this priority**: é a maior superfície de água da cena e a que não se pode simular por partículas.

**Independent Test**: um mar com vento de 10 m/s; medir a altura das ondas, o período dominante e a direção contra o
espectro declarado, e a velocidade das cristas contra a profundidade; olhar do nível da água até o horizonte e de
cima, a 2 km de altura.

**Acceptance Scenarios**:

1. **Given** um mar com vento, pista e profundidade declarados, **When** a cena roda, **Then** a altura significativa,
   o período de pico e a direção média das ondas são os do espectro declarado.
2. **Given** o vento mais forte, **When** o valor é editado, **Then** o mar cresce, as cristas ficam agudas e a espuma
   aparece onde a onda quebra.
3. **Given** o mar visto de perto e de 2 km de altura, **When** se olha, **Then** há detalhe de centímetros perto e não
   se percebe padrão repetido até o horizonte.
4. **Given** a costa, **When** as ondas chegam à água rasa, **Then** elas diminuem de velocidade, encurtam, viram de
   frente para a praia e quebram.
5. **Given** a água funda e a rasa, **When** se olha através dela, **Then** o fundo aparece refratado na rasa e a cor
   escurece com a profundidade, pela mesma óptica da água do tanque.
6. **Given** o sol, **When** a luz atravessa as ondas na água rasa, **Then** há cáusticas no fundo.

---

### User Story 4 - A água de perto é água de verdade (Priority: P1)

Perto da câmera e onde algo toca a água, a água ampla dá lugar a partículas simuladas: um corpo que cai levanta
respingo, a onda quebra na praia, a base da cachoeira ferve. Longe disso, nenhuma partícula existe.

**Why this priority**: é o pedido original — a espuma e os respingos do tanque, só onde a câmera está perto e onde há
contato. É o que separa esta água de uma superfície animada.

**Independent Test**: soltar uma pedra num lago calmo, perto da câmera: conferir o respingo, as ondas que saem do
ponto e seguem pela água ampla, a massa total conservada, e que depois de a água acalmar as partículas somem. Repetir
com a pedra longe da câmera e sem ninguém olhando: conferir que nenhuma partícula nasce.

**Acceptance Scenarios**:

1. **Given** uma água ampla em repouso e nenhum contato, **When** a cena roda, **Then** nenhuma partícula de água é
   simulada.
2. **Given** um corpo que entra na água perto da câmera, **When** ele toca a superfície, **Then** a água em volta dele
   passa a ser de partículas, com respingo, espuma e bolhas.
3. **Given** a região de partículas ativa, **When** se olha a junção com a água ampla, **Then** as duas superfícies se
   encontram sem degrau, e a onda que sai da região continua na água ampla.
4. **Given** a água que passa de ampla a partículas e de volta, **When** se soma a massa das duas, **Then** ela se
   conserva.
5. **Given** a região ativa sem contato e a água em repouso por um tempo, **When** ele passa, **Then** as partículas
   voltam à água ampla e a região se desfaz.
6. **Given** a onda que quebra na praia, a base da cachoeira e a corredeira, **When** a câmera está perto, **Then** ali
   a água é de partículas sem que nenhum corpo tenha tocado nela.
7. **Given** um contato longe da câmera, **When** ele acontece, **Then** a água ampla responde (a onda, a espuma como
   cobertura) sem região de partículas.

---

### User Story 5 - Lagos e rios (Priority: P2)

Os lagos ficam nas bacias, com a superfície no nível em que a bacia enche. Os rios correm no leito: rasos, com
corredeira e remanso em volta das pedras; largos e profundos, com correnteza mais rápida no meio que na margem.

**Why this priority**: são os pedidos de 2026-12-05 depois do mar; dependem do relevo da história 2.

**Independent Test**: um rio raso com uma pedra no meio: conferir o remanso atrás da pedra e a água mais rápida onde o
leito estreita; a vazão medida em três seções ao longo do rio é a mesma. Um lago sobre fundo irregular em repouso:
conferir que a água não se move sozinha.

**Acceptance Scenarios**:

1. **Given** um lago numa bacia, **When** a cena roda, **Then** a superfície fica plana no nível da bacia, com ondas
   pequenas do vento, e não cria corrente sozinha.
2. **Given** um rio raso, **When** a água corre, **Then** a profundidade e a velocidade variam com o leito: acelera
   onde estreita ou inclina, forma remanso atrás de obstáculo e salto onde a corrente rápida encontra a lenta.
3. **Given** um rio largo e profundo, **When** a água corre, **Then** a correnteza é mais rápida no meio e na
   superfície que junto à margem e ao fundo.
4. **Given** um rio da nascente à foz sem afluente nem perda, **When** se mede a vazão em seções diferentes, **Then**
   ela é a mesma.
5. **Given** a nascente com mais água, **When** o valor é editado, **Then** o rio sobe, alarga e pode transbordar para
   a margem.
6. **Given** a foz, **When** o rio encontra o mar ou um lago, **Then** as duas águas se juntam sem degrau.

---

### User Story 6 - Cachoeiras (Priority: P2)

Onde o leito cai, a água cai: uma lâmina que se desfaz em gotas na queda, a base que ferve e a névoa que sobe.

**Why this priority**: pedido de 2026-12-05; depende do rio e da água de partículas acionada.

**Independent Test**: uma queda de 20 m vista de perto e de 1 km: de perto, a água que cai e a base são partículas com
espuma e névoa; de longe, a queda se vê sem partículas de água simuladas; a vazão acima e abaixo da queda é a mesma.

**Acceptance Scenarios**:

1. **Given** uma queda no leito, **When** a câmera está perto, **Then** a água que cai e a da base são simuladas, com
   espuma, bolhas e névoa.
2. **Given** a mesma queda longe da câmera, **When** se olha, **Then** ela aparece com a largura, a altura e a
   brancura certas, sem simulação de partículas de água.
3. **Given** o rio acima e abaixo da queda, **When** se mede a vazão, **Then** é a mesma.

---

### User Story 7 - Corpos na água (Priority: P2)

Um barco flutua no mar e sobe com a onda; um tronco desce o rio com a correnteza; um corpo pesado afunda. A aplicação
pergunta a altura e a velocidade da água num ponto.

**Why this priority**: sem isso a água ampla é cenário. É o que um jogo usa.

**Independent Test**: um cubo de densidade metade da água solto num lago: fica com metade submersa. O mesmo cubo num
rio: desce com a velocidade da correnteza. Um casco em movimento num lago calmo: deixa esteira.

**Acceptance Scenarios**:

1. **Given** um corpo menos denso que a água, **When** é solto nela, **Then** flutua com a fração submersa dada pela
   razão das densidades, e oscila até parar.
2. **Given** um corpo num rio, **When** é solto, **Then** é levado pela correnteza.
3. **Given** um corpo no mar, **When** as ondas passam, **Then** ele sobe, desce e inclina com elas.
4. **Given** um corpo que se move na água ampla, **When** ele passa, **Then** levanta onda e deixa esteira, também
   longe da câmera.
5. **Given** um ponto do mundo, **When** a aplicação pergunta, **Then** recebe a altura da água, a profundidade e a
   velocidade da corrente ali.

---

### User Story 8 - Descrever tudo em poucas linhas (Priority: P3)

Quem não quer descer o nível declara um terreno, um mar, um lago e um rio com peças prontas e parâmetros físicos com
unidade. Quem quer, troca a regra do relevo, o espectro do mar ou o material da água pelo grafo.

**Why this priority**: é a forma de uso; vem depois de a capacidade existir.

**Independent Test**: escrever a cena "costa com mar e praia" contando as linhas; trocar a regra do relevo por um grafo
próprio sem tocar no resto.

**Acceptance Scenarios**:

1. **Given** as peças prontas, **When** o autor declara terreno, mar, lago e rio, **Then** a cena funciona com os
   valores padrão, e cada parâmetro tem unidade física.
2. **Given** um grafo próprio para o relevo, **When** o autor o põe no lugar do padrão, **Then** a água, a colisão e o
   detalhe pela distância seguem valendo.
3. **Given** o catálogo de cenas do aplicativo, **When** se abre, **Then** há uma costa com mar e praia, um lago de
   montanha, um rio com corredeira e cachoeira, e um objeto que cai na água.

---

### Edge Cases

- A câmera embaixo da água: a superfície vista por baixo, a janela de luz, a cor pela distância percorrida na água.
- A câmera exatamente na linha da água (metade dentro, metade fora).
- A câmera que se move rápido (voo): a região de partículas acompanha sem deixar buraco nem partícula órfã.
- Dois contatos distantes ao mesmo tempo, ambos perto de alguma vista: o que acontece quando não cabem os dois.
- Várias vistas (duas câmeras): o detalhe do terreno e do mar por vista, e a região de partículas perto de qualquer
  uma.
- Um rio que seca (vazão zero) e um leito que enche de novo.
- Um lago sem saída que transborda quando a nascente aumenta.
- A maré ou o nível do mar editado: a costa muda de lugar.
- Terreno com inclinação vertical ou negativa (paredão, saliência): onde a descrição por altura não basta.
- Água rasa de milímetros sobre a praia: não vira ruído nem corrente espúria.
- O corpo muito maior que a região de partículas (um navio) e o muito menor que uma célula da água ampla (uma gota).
- Sem estrutura de raios na cena: a água ampla sem reflexo nem refração traçados avisa, como já faz a consulta do
  grafo.
- Valores fora da física (vento negativo, profundidade zero, densidade zero): recusados com aviso, não propagados.
- O terreno a 10⁶ m da origem: mesma forma, sem tremor.

## Requirements _(mandatory)_

### Functional Requirements

**Terreno**

- **FR-001**: O autor MUST poder declarar um terreno por regras (camadas de relevo, semente, extensão, resolução de
  perto), sem entregar malha.
- **FR-002**: O terreno MUST ser gerado e mantido na GPU; nenhuma etapa por quadro passa pela CPU.
- **FR-003**: O detalhe do terreno MUST acompanhar a distância a cada vista, sem fresta e sem salto visível na troca,
  inclusive com a câmera em movimento.
- **FR-004**: A mesma semente e os mesmos parâmetros MUST devolver o mesmo terreno, também a 10⁶ m da origem.
- **FR-005**: O terreno MUST ser colisor de todos os solvers, receber e projetar sombra, aparecer nos reflexos e na
  refração e responder às consultas espaciais, com a mesma forma que se vê.
- **FR-006**: O terreno MUST carregar valores por ponto que o material e outras regras leem: altura, inclinação,
  quanto foi escavado ou depositado, umidade, e se é leito, margem ou seco.
- **FR-007**: O terreno MUST poder ter erosão pela água, que escava vales contínuos e deposita sedimento, calculada na
  GPU a partir do relevo e da chuva declarados.
- **FR-008**: A edição de um valor do terreno MUST aparecer no quadro seguinte ao fim do recálculo, sem quadro longo; o
  terreno anterior vale enquanto o novo não está pronto.

**Onde a água fica**

- **FR-009**: O motor MUST derivar do relevo, na GPU, onde a água se acumula (bacias) e por onde escoa (linhas de
  escoamento), a partir das nascentes e da chuva declaradas.
- **FR-010**: Os rios MUST seguir as linhas de escoamento e só descer; os lagos MUST ocupar as bacias até o nível em
  que transbordam; a costa MUST ficar onde o relevo cruza o nível do mar declarado.
- **FR-011**: O leito e as margens MUST ser escavados no próprio terreno ao longo dos rios e sob os lagos.
- **FR-012**: O autor MUST poder também pôr um corpo de água à mão (um lago num lugar dado, um rio por um caminho
  dado), e o motor avisa quando o caminho sobe.

**Mar**

- **FR-013**: O mar MUST ser descrito por parâmetros físicos: velocidade e direção do vento, distância de ação do vento
  (pista), profundidade, nível.
- **FR-014**: As ondas MUST ter a estatística do espectro declarado (altura significativa, período de pico, espalhamento
  em direção) e a velocidade de propagação dada pela profundidade.
- **FR-015**: As ondas MUST ter deslocamento horizontal (cristas agudas, cavas largas), e o motor MUST saber onde a
  onda dobra sobre si (a quebra).
- **FR-016**: Na água rasa junto à costa as ondas MUST diminuir de velocidade, encurtar, alinhar-se à praia e quebrar.
- **FR-017**: O mar MUST ir até o horizonte com detalhe pela distância a cada vista, sem padrão repetido perceptível.
- **FR-018**: O mar MUST evoluir no tempo de forma contínua e repetível: o mesmo tempo e os mesmos parâmetros dão a
  mesma superfície.

**Lagos e rios**

- **FR-019**: A superfície de um lago MUST ficar no nível da bacia, com ondas de vento proporcionais ao tamanho do
  lago, e em repouso sobre fundo irregular MUST NOT criar corrente.
- **FR-020**: Num rio raso o motor MUST calcular, por ponto do leito, a profundidade e a velocidade da água, de modo que
  apareçam aceleração onde o leito estreita ou inclina, remanso atrás de obstáculo e salto hidráulico.
- **FR-021**: Num rio largo e profundo o motor MUST dar a correnteza por seção (mais rápida no meio e na superfície)
  e a superfície com as ondas dela.
- **FR-022**: A vazão MUST se conservar ao longo do rio, somando afluentes e descontando o que transborda.
- **FR-023**: A água MUST molhar e secar o terreno (a margem que o rio cobre quando sobe, a praia que a onda cobre e
  descobre), e o terreno MUST saber onde está molhado.
- **FR-024**: Onde duas águas se encontram (foz, saída de lago) as superfícies MUST se juntar sem degrau.

**Cachoeiras**

- **FR-025**: Onde o leito cai mais que um limiar declarado, o motor MUST tratar o trecho como queda: a água deixa o
  leito, cai e entra na água de baixo, com a vazão conservada.
- **FR-026**: A queda MUST ser vista de longe com a forma e a brancura certas sem simulação de partículas de água, e de
  perto MUST ser de partículas.

**A água de partículas acionada**

- **FR-027**: Sem contato e longe de toda vista, nenhuma partícula de água MUST existir nem ser simulada.
- **FR-028**: O motor MUST acionar uma região de partículas onde há contato perto de uma vista (um corpo que entra ou
  atravessa a superfície) e nos pontos de quebra perto de uma vista (a onda na praia, a base da queda, a corredeira).
- **FR-029**: A região MUST nascer da água ampla — as partículas ocupam o volume que a água ampla tinha ali, com a
  velocidade dela — e voltar a ela quando o contato cessa e a água acalma.
- **FR-030**: A troca entre água ampla e partículas MUST conservar massa nos dois sentidos, e a superfície das duas
  MUST ser contínua na junção.
- **FR-031**: A onda criada na região MUST continuar na água ampla, e a onda da água ampla MUST entrar na região.
- **FR-032**: A espuma, o borrifo e as bolhas MUST nascer da simulação (das partículas e dos pontos de quebra), não de
  imagem pronta; a espuma que fica sobre a água ampla depois que a região se desfaz MUST persistir e se dissipar no
  tempo.
- **FR-033**: Um contato longe de toda vista MUST ainda mudar a água ampla (onda, espuma), sem região de partículas.
- **FR-034**: Quando há mais pedidos de região que o orçamento declarado, o motor MUST atender os mais próximos das
  vistas e avisar dos que ficaram sem; os não atendidos seguem pela água ampla.

**Corpos e consultas**

- **FR-035**: Corpos rígidos e moles MUST receber da água ampla empuxo, arrasto e a força das ondas, pelo volume
  submerso.
- **FR-036**: Um corpo que se move na água ampla MUST perturbá-la (onda, esteira).
- **FR-037**: A aplicação MUST poder perguntar, por evento, a altura da água, a profundidade e a velocidade num ponto,
  respondido na GPU pelo mecanismo de consultas que já existe.

**Óptica**

- **FR-038**: Toda água desta spec MUST ser vista pela mesma óptica da água do tanque: refração, absorção pela
  distância percorrida, reflexo e cáusticas traçados; nenhuma imagem pronta no lugar do resultado.
- **FR-039**: A água ampla MUST aparecer nos reflexos e na refração de outras superfícies e receber sombra.
- **FR-040**: A cor da água MUST sair do material (absorção e espalhamento, com unidade), e a espuma MUST ser uma
  cobertura da superfície com espalhamento próprio.
- **FR-041**: A câmera MUST poder ficar embaixo da água e na linha da água com a imagem certa.

**Autoria**

- **FR-042**: Terreno, mar, lago, rio e cachoeira MUST ter peças prontas com valores padrão, e parâmetros com unidade.
- **FR-043**: O relevo, o espectro e o material MUST poder ser trocados por grafo do autor sem perder o resto.
- **FR-044**: A edição de um parâmetro da água MUST valer no quadro seguinte.
- **FR-045**: O catálogo de cenas do aplicativo MUST ganhar as cenas da história 8.

**Do motor**

- **FR-046**: Tudo MUST entrar pelos mecanismos que o motor já tem (recursos, eventos e estágios; o Grafo de Geometria;
  as páginas; a colisão única; a ordem do quadro; o estado entre quadros pelo canal temporal). Peça nova de arquitetura
  só relatada antes.
- **FR-047**: Nada MUST depender de uma plataforma; os limites vêm do adaptador.

### Key Entities

- **Terreno**: o relevo de um domínio, definido por regras e semente; tem valores por ponto e níveis de detalhe.
- **Rede de água**: o que se deriva do relevo — bacias, linhas de escoamento, quedas, costa — com a vazão em cada trecho.
- **Mar**: superfície ampla definida por vento, pista, profundidade e nível.
- **Lago**: superfície numa bacia, com nível.
- **Rio**: trecho de água corrente sobre um leito, com vazão; raso ou profundo.
- **Queda**: trecho em que a água deixa o leito.
- **Região de partículas**: volume local, temporário, em que a água é simulada por partículas; nasce da água ampla e
  volta a ela.
- **Espuma**: cobertura da superfície, que nasce da quebra e das partículas e se dissipa.
- **Consulta da água**: a pergunta por altura, profundidade e velocidade num ponto.

## Success Criteria _(mandatory)_

### Measurable Outcomes

Medidos no Mac (M4), sem a RTX 4090. Os de tempo são razões do quadro de 60 Hz medidas na mesma rodada.

- **SC-001**: Terreno de 16 km de lado: resolução de 10 cm ou melhor sob a câmera e nenhum pixel de fresta entre níveis
  em 600 quadros de voo.
- **SC-002**: Mesma semente: diferença zero entre duas gerações, e entre a origem e 10⁶ m dela.
- **SC-003**: Um corpo em repouso sobre o terreno fica a menos de 1 cm da superfície desenhada, em dez pontos do
  relevo, incluindo encosta.
- **SC-004**: Em todo rio derivado do relevo, o leito nunca sobe mais que a tolerância de uma célula ao longo do
  caminho; todo rio termina num lago ou no mar.
- **SC-005**: Mar: altura significativa e período de pico a menos de 5 % do espectro declarado; direção média a menos
  de 5°; velocidade de fase a menos de 2 % da relação de dispersão, em água funda e em água rasa.
- **SC-006**: Mar visto de 2 km de altura: nenhuma periodicidade acima do ruído na autocorrelação da imagem da
  superfície.
- **SC-007**: Águas rasas: o rompimento de barragem sobre fundo molhado e sobre fundo seco a menos de 3 % da solução
  conhecida (posição da frente e perfil); o lago em repouso sobre fundo irregular com velocidade abaixo de 10⁻⁴ m/s
  depois de 10 000 passos; massa conservada a 10⁻⁴ relativo.
- **SC-008**: Rio: vazão igual a menos de 1 % em três seções.
- **SC-009**: Flutuação: fração submersa a menos de 2 % da razão das densidades; o corpo no rio atinge a velocidade da
  correnteza a menos de 5 %.
- **SC-010**: Troca água ampla ↔ partículas: massa total conservada a menos de 0,5 % num ciclo completo (acionar,
  agitar, acalmar, desfazer); degrau na junção menor que 1 cm em repouso.
- **SC-011**: Sem contato e com a câmera longe da água: zero partículas de água vivas.
- **SC-012**: Uma pedra solta a 5 m da câmera: região ativa em até 2 quadros depois do toque; as ondas dela medidas na
  água ampla a 20 m com a velocidade de fase certa a menos de 5 %.
- **SC-013**: Custo, costa com terreno, mar e céu, sem contato: dentro do quadro de 60 Hz no perfil de qualidade
  padrão.
- **SC-014**: Custo, a mesma cena com uma região de partículas ativa: o acréscimo não passa do custo que a mesma
  quantidade de partículas tem hoje no tanque, medido na mesma rodada.
- **SC-015**: Custo com tudo parado (mar calmo, câmera parada, nada editado): o terreno e a rede de água não custam
  nenhum passe por quadro além do desenho.
- **SC-016**: A cena "costa com mar e praia" em até 40 linhas de autoria; nenhuma linha de sombreamento.
- **SC-017**: Nenhuma regressão: os smokes de água, refração, cáusticas, colisão, partículas, grafo e ordem do quadro
  que passam hoje seguem passando.

## Assumptions

- **Uma spec só** para o terreno e as águas (o usuário as juntou em 2026-12-05 e de novo em 2026-12-19).
- **Sem carga por região**: o terreno e a água existem inteiros no domínio declarado, com o detalhe pela distância. A
  048 os corta em regiões carregadas e descarregadas, depois da 051. O domínio de referência é 16 km de lado; o mar
  vai além dele até o horizonte.
- **O relevo é descrito por altura** (um valor por ponto do plano). Paredões verticais e saliências ficam como peças do
  grafo postas sobre o terreno; cavernas ficam fora.
- **A região de partículas usa os solvers que existem.** O solver novo da água (036) e as dinâmicas de absorção e
  evaporação (040) ficam fora; se a região expuser um limite desses solvers, ele é medido e registrado, não contornado.
- **Hoje há um domínio de partículas e um campo de superfície por cena.** A região acionada precisa que ele se mova e
  que haja mais de um; como isso entra é do plano, e se pedir peça nova de arquitetura é relatado antes.
- **O custo da água traçada em tela cheia é o risco maior**: hoje a água funda do tanque custa de 44 a 155 ms por quadro
  a 1280 × 720, conforme o perfil. O SC-013 só fecha se o traçado da água ampla custar muito menos por pixel que isso;
  o plano mede antes de desenhar, e o critério é ajustado com a medida se a qualidade e o desempenho reais forem
  alcançados.
- **Tolerâncias** dos SC são as usuais das referências (espectros de vento, soluções de águas rasas); o plano as revê
  contra as referências lidas.
- **Vistas**: o detalhe é por vista; a região de partículas atende a qualquer vista dentro do orçamento.
- **Marés, tempestades e furacões** ficam para a atmosfera dinâmica; aqui o nível do mar é um parâmetro.

## Dependências

- **049** (Grafo de Geometria): integrada. O terreno é um grafo; o que faltar no grafo para ele (por exemplo, a regra
  que lê o vizinho, que a erosão pede) entra aqui como nó novo.
- **043, 044, 045, 046, 047, 037**: ordem do quadro, bloco + local e vistas, corpos, colisão, partículas, canal
  temporal — integradas.
- **017, 030, 034, 039, 042**: superfície e óptica da água, coesão, refração traçada, onda de acertos, transporte de
  luz — integradas.
- **051** (vegetação) e **048** (carga por região): dependem desta.
- Fora: 036, 040, atmosfera dinâmica, MPM de neve, areia e lama, curvas e tubos (051).
