# Feature Specification: Desenho e simulação relativos à câmera, profundidade invertida e várias vistas

**Feature Branch**: `feature/044-relativo-a-camera`

**Created**: 2026-12-07

**Status**: Draft

**Input**: User description: item 2 da fila do ROADMAP (seção 5.4) — o pedido 4 da
[ADR 0001](../adr/0001-pedidos-morphsociety.md) ("desenho e simulação relativos à câmera, com a posição em duas partes
(bloco inteiro + posição local em float32), composta na GPU pela diferença exata de blocos — em vez de deslocar a origem
de tempos em tempos"; "entra também: profundidade invertida") e, junto, a história 7 da 043, que saiu para spec própria
(as várias vistas). Pedido do usuário: "Pode começar" (2026-12-07). Para todas as specs da fila: "Faça checkpoints
periódicos, para manter o histórico e evolução da implementação".

## Contexto e Problema

Toda posição do motor é guardada em números de 32 bits com ponto flutuante. Eles têm cerca de sete algarismos
significativos: perto da origem do mundo, a posição é exata até frações de mícron; a 10 km, até cerca de um milímetro; a
1.000 km, até cerca de 6 cm; a 10.000 km, até 1 m. Um mundo do tamanho de um oceano — o que a água em grande escala
(029) pede — põe a câmera e os objetos a centenas ou milhares de quilômetros da origem. Lá, os objetos tremem quando a
câmera anda, as malhas se deformam, a física perde a exatidão e as superfícies próximas brigam pela profundidade.

O levantamento por leitura de 2026-12-07 mostra o estado:

- **As posições**: a pose de cada objeto, a de cada corpo da física, as partículas de todos os solvers, as luzes, os
  emissores, os colisores e os raios guardam a posição absoluta no mundo, em 32 bits. A física publica a pose assim.
  Não existe nenhuma noção de origem móvel ou de referencial relativo.
- **A câmera**: as matrizes dela são compostas na GPU, em 32 bits, a partir da posição absoluta. Cerca de 56 programas
  da GPU leem a câmera, 34 leem a posição dela, 13 reconstroem a posição de um pixel pela profundidade, 16 comparam com
  o quadro anterior.
- **A profundidade**: 24 bits, com o perto em 0 e o longe em 1, a precisão concentrada perto da câmera. Sete programas
  reconhecem o céu por "profundidade 1"; a hierarquia de profundidade usada no recorte guarda o mais distante.
- **O que depende da coordenada absoluta**: o céu (o planeta centrado na origem), as nuvens (a casca e o ruído pela
  posição no mundo), o ruído dos materiais pela posição no mundo, a grade da luz rebatida e o cache de superfície, e
  as páginas da sombra, ancoradas na origem.

A decisão da ADR 0001 é desenhar e simular relativo à câmera: cada posição em duas partes, um bloco inteiro e uma
posição local dentro dele, e a diferença entre o bloco do objeto e o da câmera feita na GPU de forma exata. Não há salto
de origem de tempos em tempos, e por isso nada a reprojetar.

As várias vistas (a história 7 da 043) entram aqui porque tocam os mesmos leitores da câmera. O levantamento da 043
(R11) mostrou que 28 de 50 estágios dependem da vista, que vários guardam estado entre quadros em recursos únicos na cena
e que três mudam de conta com mais de uma vista (as cascatas de sombra, os pedidos de páginas, a malha adaptativa das
superfícies). Hoje todo estágio lê "a câmera ativa", uma só.

## User Scenarios & Testing _(mandatory)_

Quem usa esta spec é quem monta cenas e mundos no motor: o desenvolvedor do motor e o autor de uma aplicação (o
MorphSociety, a água em grande escala).

### User Story 1 - A cena longe da origem desenha igual à cena perto dela (Priority: P1)

O autor põe uma cena a 1.000 km ou a 10.000 km da origem do mundo — objetos, luzes, câmera. A imagem é a mesma que a
da mesma cena na origem: nenhum objeto treme quando a câmera anda, nenhuma malha se deforma, os vetores de movimento e
os acúmulos entre quadros se comportam igual.

**Why this priority**: é a razão da spec; sem isso não há mundo do tamanho de um oceano.

**Independent Test**: a mesma cena montada pelo caminho de autoria na origem, a 10^6 m e a 10^7 m; as imagens
comparadas entre si, com a câmera parada e em movimento.

**Acceptance Scenarios**:

1. **Given** uma cena de desenho com objetos, luzes e câmera na origem, **When** a mesma cena é deslocada 10^6 m e
   10^7 m, **Then** as imagens coincidem com a da origem dentro da tolerância dos smokes de imagem.
2. **Given** a câmera andando devagar a 10^7 m da origem, **When** se comparam quadros seguidos, **Then** nenhum
   objeto parado se desloca na tela além do que o movimento da câmera explica (sem tremor).
3. **Given** o autor quer pôr um objeto numa posição grande, **When** escreve a posição pela API, **Then** ela é guardada
   sem perder exatidão e lida de volta igual, e o objeto aparece onde foi posto.

---

### User Story 2 - Superfícies próximas não brigam pela profundidade, perto ou longe (Priority: P1)

O autor vê, a qualquer distância da câmera, duas superfícies próximas uma da outra — um decalque sobre uma parede, a
água rente à margem — sem que elas pisquem uma sobre a outra.

**Why this priority**: um mundo grande põe coisas a quilômetros da câmera; com a profundidade de hoje, a precisão longe
é a pior.

**Independent Test**: um caso de smoke com pares de superfícies paralelas a distâncias crescentes da câmera, contando os
pixels em que a de trás aparece.

**Acceptance Scenarios**:

1. **Given** pares de planos separados por 1 cm a 10 m, 1 km e 10 km da câmera, **When** a cena é desenhada, **Then**
   o plano da frente cobre o de trás em todos os pixels.
2. **Given** as cenas dos smokes existentes, **When** desenhadas com a profundidade nova, **Then** as imagens coincidem
   com as fixtures, ou a diferença é explicada pela precisão e relatada ao regravar.
3. **Given** o recorte por oclusão, o céu, a névoa e a reconstrução da posição pela profundidade, **When** a
   profundidade muda de convenção, **Then** cada um dá o mesmo resultado de antes.

---

### User Story 3 - A física longe da origem simula igual à física perto dela (Priority: P2)

O autor solta corpos rígidos, corpos moles, tecidos, fluidos e partículas a 10^6 m e a 10^7 m da origem. As trajetórias
são as mesmas da origem: nada vibra parado, nada atravessa o chão, as colisões e as consultas acham o que acham na
origem.

**Why this priority**: a simulação também é relativa (a ADR diz "desenho e simulação"); sem ela, a água e os corpos
longe da origem falham mesmo com o desenho certo.

**Independent Test**: os casos de trajetória existentes repetidos com a cena deslocada, comparados com a trajetória
na origem.

**Acceptance Scenarios**:

1. **Given** um caso de trajetória de cada solver, **When** a cena é deslocada 10^6 m e 10^7 m, **Then** a trajetória
   coincide com a da origem dentro da tolerância do caso.
2. **Given** uma pilha de corpos em repouso a 10^7 m, **When** a simulação roda por vários segundos, **Then** a pilha
   fica parada como na origem.
3. **Given** consultas por raio e a estrutura de raios, **When** a cena está longe da origem, **Then** os acertos são
   os mesmos da cena na origem.

---

### User Story 4 - A câmera atravessa fronteiras de bloco sem salto (Priority: P2)

A câmera viaja por quilômetros, passando de um bloco para o outro muitas vezes. Em nenhum quadro a imagem salta, os
acúmulos entre quadros (o antisserrilhado temporal, a luz rebatida, a névoa, a refração, as sombras de área) não
recomeçam nem deixam rastro.

**Why this priority**: é o que distingue a decisão da ADR de deslocar a origem de tempos em tempos.

**Independent Test**: um caso de smoke com a câmera em movimento constante cruzando várias fronteiras de bloco,
comparando os quadros da travessia com os vizinhos.

**Acceptance Scenarios**:

1. **Given** a câmera em movimento constante cruzando uma fronteira de bloco, **When** se comparam os quadros antes,
   durante e depois, **Then** a diferença entre eles é a do movimento, igual à de quadros sem travessia.
2. **Given** um objeto em movimento cruzando uma fronteira de bloco, **When** se compara o vetor de movimento dele,
   **Then** é igual ao de quadros sem travessia.

---

### User Story 5 - O céu, as nuvens, os materiais, a luz rebatida e as sombras continuam iguais e estáveis (Priority: P2)

O que depende da posição absoluta no mundo — o céu e o planeta, as nuvens e o ruído delas, o ruído dos materiais, a
grade da luz rebatida e o cache de superfície, as páginas da sombra — continua dando a mesma imagem perto da origem e
fica estável longe dela.

**Why this priority**: esses estágios são os que mais sofrem com a perda de exatidão (ruído amostrado por posição
grande vira blocos; páginas ancoradas na origem tremem).

**Independent Test**: os smokes desses estágios perto da origem sem diferença; os mesmos casos deslocados sem tremor e
sem blocos visíveis.

**Acceptance Scenarios**:

1. **Given** os smokes do céu, das nuvens, dos materiais por ruído, da luz rebatida e das sombras, **When** rodam
   perto da origem, **Then** coincidem com as fixtures.
2. **Given** um material com ruído pela posição no mundo a 10^7 m, **When** a câmera anda, **Then** o padrão fica
   preso à superfície, sem tremor nem degraus.
3. **Given** as páginas da sombra e a grade da luz rebatida a 10^7 m, **When** a câmera anda, **Then** a sombra e a luz
   ficam estáveis como na origem.

---

### User Story 6 - Mais de uma vista por quadro (Priority: P3)

O autor põe uma segunda câmera na cena e pede a vista dela numa textura (um retrovisor, um monitor, uma captura). Cada
vista tem a sua própria névoa, refração, sondas de tela, sombra de área, nuvens e pirâmide de profundidade; as páginas
de sombra pedidas pelas duas vistas vão para o mesmo atlas; as cascatas de sombra e a malha adaptativa das superfícies
servem a cada vista.

**Why this priority**: base da captura para textura e das várias câmeras; depende do referencial relativo estar feito,
porque cada vista é relativa à sua câmera.

**Independent Test**: um caso de smoke com duas câmeras, a segunda desenhando numa textura que aparece na cena, cada
vista comparada com a mesma cena desenhada só por aquela câmera.

**Acceptance Scenarios**:

1. **Given** duas câmeras, a segunda para uma textura, **When** a cena é desenhada, **Then** cada vista coincide com a
   imagem da mesma cena desenhada só por ela.
2. **Given** as duas vistas com acúmulos entre quadros, **When** uma delas se move e a outra não, **Then** o histórico
   de uma não vaza para a outra.
3. **Given** uma vista que é removida, **When** o quadro seguinte é montado, **Then** os recursos dela são liberados.

---

### User Story 7 - O grafo do quadro mostra as vistas (Priority: P3)

Quem inspeciona o grafo exportado do quadro (043) vê os estágios de cada vista como nós próprios, com a vista nomeada,
e os tempos por nó.

**Why this priority**: inspeção e painel do app; pequena, depende da história 6.

**Independent Test**: exportar o grafo de uma cena com duas vistas e conferir os nós e as arestas de cada uma.

**Acceptance Scenarios**:

1. **Given** uma cena com duas vistas, **When** o grafo é exportado, **Then** cada estágio que depende da vista
   aparece uma vez por vista, nomeado com ela, e os que não dependem aparecem uma vez.

---

### Edge Cases

- Um objeto exatamente na fronteira entre dois blocos, ou que cruza a fronteira no meio de um passo da física.
- Um filho de outro objeto na hierarquia, com o pai longe da origem e o filho com deslocamento pequeno.
- A câmera e um objeto em blocos muito distantes (o objeto a 10^7 m da câmera): a diferença não cabe com exatidão no
  local e o objeto, que está longe, não precisa dela.
- Cenas sem câmera (só simulação): o referencial que a física usa sem câmera.
- Uma função de transformação do usuário (que escreve a matriz direto) e uma função de câmera do usuário.
- A luz direcional (sem posição) e as luzes pontuais longe da origem.
- O céu e o planeta: a câmera a grande altitude, ou a 10^7 m do centro do planeta na horizontal.
- O quadro em que a câmera é cortada (troca de plano) e o primeiro quadro.
- Uma vista com tamanho de alvo diferente da principal; uma vista desligada num quadro.
- O adaptador sem depth32float com recorte (não existe: depth32float é obrigatório no WebGPU) — conferir e registrar.
- Duas vistas pedindo páginas de sombra além da capacidade do atlas.

## Requirements _(mandatory)_

### Functional Requirements

**Posição em duas partes e composição relativa**

- **FR-001**: A posição de cada objeto DEVE poder ser guardada como um bloco inteiro mais uma posição local dentro do
  bloco, com exatidão de 32 bits na parte local, de modo que um objeto a até pelo menos 10^7 m da origem tenha a mesma
  exatidão de posição que um na origem.
- **FR-002**: A API DEVE permitir escrever e ler uma posição grande sem perda (a partir de números de 64 bits da
  aplicação), e escrever posições pequenas como hoje, sem mudar as cenas existentes.
- **FR-003**: A composição das matrizes de mundo DEVE ser feita na GPU pela diferença exata entre o bloco do objeto e o
  bloco da câmera, produzindo matrizes já relativas à câmera; nada de conta de matriz na CPU por quadro.
- **FR-004**: A hierarquia (pai e filho), as funções de transformação do usuário e as inversas DEVEM continuar
  funcionando no referencial relativo.
- **FR-005**: O quadro anterior das matrizes (a série temporal) DEVE ser coerente com o atual: a diferença entre os dois
  é só o movimento real do objeto e da câmera, também quando um deles cruza uma fronteira de bloco; nenhum histórico é
  reprojetado ou reiniciado por troca de bloco.

**A câmera e os leitores**

- **FR-006**: As matrizes da câmera (vista, projeção, as do quadro anterior, as inversas) DEVEM ser relativas à câmera,
  e todos os estágios que as leem — o desenho, a reconstrução pela profundidade, os vetores de movimento, os raios, a
  névoa, as nuvens, o céu, as sombras, a luz rebatida, a refração, as partículas, o pós — DEVEM trabalhar nesse
  referencial.
- **FR-007**: As posições guardadas pela física, pelas partículas, pelas luzes, pelos emissores e pelos colisores DEVEM
  ser lidas pelo desenho no referencial relativo sem perda de exatidão.

**A simulação**

- **FR-008**: Os solvers (rígidos, moles, tecidos, fluidos e partículas) DEVEM simular num referencial em que a
  exatidão não depende da distância à origem do mundo, com a ligação ao bloco definida pela pesquisa; a troca de
  referencial, se houver, não DEVE introduzir salto na trajetória.
- **FR-009**: As grades de vizinhos, o hash espacial, a estrutura de raios e as consultas DEVEM operar no mesmo
  referencial da simulação e do desenho.
- **FR-010**: O cálculo que cada solver faz NÃO DEVE mudar além do referencial (a física da água inclusive).

**O que depende da coordenada absoluta**

- **FR-011**: O céu, as nuvens, o ruído dos materiais pela posição no mundo, a grade da luz rebatida e o cache de
  superfície, as páginas da sombra e o viés dos raios DEVEM dar a mesma imagem perto da origem e ficar estáveis (sem
  tremor nem degraus) a até 10^7 m.
- **FR-012**: O material DEVE continuar a ter a posição no mundo como entrada, com exatidão suficiente para o ruído a
  qualquer distância da origem coberta por FR-001.

**A profundidade invertida**

- **FR-013**: A profundidade DEVE usar a convenção invertida (o longe em 0, o perto em 1) com 32 bits em ponto
  flutuante, em todos os alvos e estágios que desenham ou leem profundidade.
- **FR-014**: O recorte por oclusão, os testes de céu, a linearização, a reconstrução de posição e a reprojeção DEVEM
  dar o mesmo resultado de antes na convenção nova.
- **FR-015**: O plano distante infinito DEVE ser adotado se a pesquisa mostrar que cabe sem perda para os leitores que
  usam o "longe" da câmera; senão, a razão fica registrada.

**As várias vistas**

- **FR-016**: Uma vista (câmera mais alvo) DEVE ser um recurso da cena; a principal é a de hoje, e o autor pode
  acrescentar vistas que desenham num alvo fora da tela.
- **FR-017**: Os estágios que dependem da vista DEVEM rodar uma vez por vista, cada um com os seus recursos de estado
  entre quadros; os que não dependem rodam uma vez por quadro.
- **FR-018**: Os pedidos de páginas de sombra das várias vistas DEVEM ir para um atlas só; as cascatas de sombra e a
  malha adaptativa das superfícies DEVEM servir a cada vista.
- **FR-019**: A ordem e a divisão de memória dos alvos temporários das vistas DEVEM sair do grafo do quadro da 043;
  ligar, desligar e remover uma vista DEVE ser por evento, sem trabalho na CPU por quadro.
- **FR-020**: O grafo do quadro exportado DEVE mostrar os estágios de cada vista, nomeados com ela.

**Regras gerais**

- **FR-021**: Estado entre quadros só pelo canal temporal (Princípio VII); recursos, eventos e estágios, sem atalhos
  fora do motor; nenhuma ligação nova de memória por estágio além do necessário (o limite do adaptador deste Mac é 10).
- **FR-022**: Os estágios dos smokes e os registrados pela aplicação seguem as mesmas regras.

### Key Entities

- **Posição em duas partes**: o bloco (três inteiros) e a posição local dentro do bloco; o tamanho do bloco é
  constante do motor.
- **Referencial relativo**: o bloco da câmera da vista; todas as matrizes e posições lidas pelo desenho são diferenças
  em relação a ele.
- **Referencial da simulação**: o bloco ao qual um domínio da física se prende (decidido na pesquisa).
- **Vista**: uma câmera e um alvo; dona dos recursos de estado entre quadros dos estágios que dependem dela.
- **Grafo do quadro**: o da 043, agora com os nós por vista.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: A mesma cena de desenho na origem, a 10^6 m e a 10^7 m dá imagens iguais dentro da tolerância dos smokes
  de imagem.
- **SC-002**: Com a câmera em movimento a 10^7 m, nenhum objeto parado se desloca na tela mais de 0,1 pixel além do
  movimento da câmera.
- **SC-003**: Os casos de trajetória dos solvers deslocados 10^6 m e 10^7 m coincidem com os da origem dentro da
  tolerância de cada caso.
- **SC-004**: Na travessia de uma fronteira de bloco, a diferença entre quadros seguidos é a mesma de quadros sem
  travessia (sem salto nem recomeço dos acúmulos).
- **SC-005**: Pares de planos separados por 1 cm não brigam pela profundidade a 10 m, 1 km e 10 km da câmera (zero
  pixels do plano de trás à mostra).
- **SC-006**: As fixtures de imagem e de trajetória dos smokes existentes perto da origem passam sem diferença, ou cada
  diferença regravada é explicada pela profundidade ou pelo referencial e relatada.
- **SC-007**: A composição por blocos tem erro, contra uma referência em 64 bits, igual ao de uma composição na origem,
  para posições até 10^7 m.
- **SC-008**: Com duas vistas, cada uma coincide com a mesma cena desenhada só por ela; remover a segunda devolve a
  memória dela.
- **SC-009**: O custo de GPU por quadro nas cenas do bench (uma vista) é igual ao de antes, dentro da variação da
  partida; nada de trabalho novo na CPU por quadro; o tempo de CPU da gravação sem regressão.

## Assumptions

- O tamanho do bloco é uma constante do motor escolhida na pesquisa (a ordem de grandeza: alguns quilômetros, para que a
  parte local tenha exatidão submilimétrica).
- 10^7 m (dez mil quilômetros) cobre o oceano e o planeta da água em grande escala; o motor não precisa de mais que isso
  nesta spec.
- A profundidade de 32 bits em ponto flutuante existe em todo adaptador WebGPU; o formato com estêncil não é usado.
- O que muda de conta por vista (as cascatas, os pedidos de páginas, a malha adaptativa) é só o necessário para servir
  mais de uma vista; o resto dos estágios calcula o mesmo.
- A medição de GPU e CPU segue o método da 043 (o bench, contra uma cópia da partida).

## Dependências e Fora do Escopo

- **Depende de**: a 043 (o grafo do quadro, as declarações, a série temporal no lugar das cópias), integrada no
  `develop` em 43347f7c.
- **Fora do escopo**: o estágio temporal e o antisserrilhado únicos (item 3 da fila); a carga por região (item 4); os
  portais e o desenho recursivo (F6); os espaços curvos e os planetas (o referencial relativo é a base deles, não a
  entrega); mudar o que os estágios calculam além do referencial e da vista.
