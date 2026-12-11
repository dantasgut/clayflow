# Feature Specification: A colisão única dos solvers

**Feature Branch**: `feature/046-colisoes` (a criar a partir do `develop`, depois que a rodada 2 das pendências entrar)

**Created**: 2026-12-11

**Status**: Draft

**Input**: User description: "Deve haver sistema único de colisões, se não há crie"; "quando falo de sistema único me
refiro aos solvers, não tratar tudo em um solver só, inclusive os flows foram criados para endereçar os problemas
encontrados no legado"; "p/ mim raios pertence ao sistema de iluminação"; "o que faz sentido avaliar melhor é a
geometria de contato, porém a mecânica passa pelos solvers"; "gostaria de completar todos os algoritmos"; "o que
interessa também é como as geometrias são testadas em suas colisões para que haja adequação à forma e nada
interpenetre e que tenha flexibilidade para abranger qualquer forma geométrica"; "Não é para reproduzir os problemas do
legado"; "Hoje os conceitos de slots existem inclusive para eventuais possíveis reuso de fase entre solvers que tenham
fases idênticas" (2026-12-11).

Segunda de três specs irmãs: [**045**](../045-tipos-de-corpos/spec.md) os corpos, **046** as colisões,
[**047**](../047-particulas/spec.md) as partículas.

## Contexto e Problema

A colisão tem três camadas: descartar os pares distantes (fase larga), testar a geometria exata dos pares que sobram
(fase estreita) e resolver o contato. As duas primeiras são geometria e são desta spec. A terceira é mecânica: é de
cada solver, com o material do corpo (045).

Levantamento por leitura do código em 2026-12-11:

**O que já é comum.** Os colisores da cena (plano, caixa, esfera, superfície, malha) são lidos por todos os solvers de
partículas pelo mesmo módulo de geometria, que desde `35f44613` só entrega geometria: ponto, normal, profundidade, quem
foi tocado. A resposta e a reação saíram dele.

**O que está repetido.**

- Os registros dos colisores (planos, caixas, esferas, campo das superfícies) existem uma vez na GPU. O que se repete
  são os **dados derivados** deles — quem é o dono de cada colisor, a física de superfície de cada um, as contagens, a
  lista dos grandes: cada estágio monta a sua cópia. São dez estágios (SPH, PBF, MPM, XPBD, FEM, LCP, emissores,
  partículas secundárias, campo dos fluidos, consultas), onze quando o MPM roda como fluido e como sólido.
- Há **três implementações de grade espacial**, em várias instâncias: a tabela de células com lista de vizinhos (uma
  no SPH, uma no PBF, uma por conjunto de partículas secundárias), a tabela de espalhamento (uma no solver rígido, uma
  no campo dos fluidos) e a lista ligada do contato entre partículas de solvers diferentes.
- O solver rígido lê os colisores por um caminho próprio (não usa o módulo comum) e tem o seu registro de contato, que
  mistura geometria e dados do solve.
- Juntas e molas entre rígidos são resolvidas em série, num único fio da GPU — o mesmo defeito que o legado tinha nos
  contatos.
- Todo teste de partícula e toda consulta percorre **todos** os colisores, sem fase larga.

**O que falta na geometria.**

- Fase larga: só grade e tabela de espalhamento. Não há varredura e poda, árvore de volumes nem estrutura hierárquica
  para cenas de tamanhos muito diferentes.
- Fase estreita: todo teste é "um ponto contra um campo de distância". Não há teste entre dois convexos quaisquer
  (GJK e EPA), eixos separadores (SAT), aresta contra aresta, casco convexo, nem triângulo contra triângulo. O corpo
  rígido só colide como esfera, caixa ou cápsula. A malha vira campo de distância assado.
- Contato contínuo (o corpo rápido que atravessa uma parede fina): existe só num solver de fluido.
- Partícula contra sólido não tem atrito, folga nem contato persistente.

**Estabilizadores** (o que o legado documentou em `colisoes.md`, `pipeline_lcp.md` e `pipeline_rigidbody_gpu.md`,
contra o que há hoje):

| Técnica                                   | Hoje                                             |
| ----------------------------------------- | ------------------------------------------------ |
| Partida a quente com fator                | tem, por par e feição, entre quadros e subpassos |
| Contato persistente                       | tem (é a chave da partida a quente)              |
| Folga de penetração                       | tem                                              |
| Correção de penetração                    | tem duas juntas: viés na velocidade e posição    |
| Contato preditivo                         | tem                                              |
| Cone de atrito sobre o impulso acumulado  | tem, com resistência ao rolamento                |
| Correção giroscópica, amortecimento, sono | tem                                              |
| Âncoras de atrito                         | não tem (no legado, só descritas)                |
| Ilhas                                     | não tem (no legado também não)                   |
| Coloração do grafo de contatos            | só nas arestas do XPBD                           |

Problemas do legado que não se repetem, e que esta spec não pode trazer de volta: o solve dos contatos em série num
único fio da GPU; o passo único sem subpassos para o viés não explodir; o corpo rígido por posição sem contato
persistente; o grampo contra arremesso como remendo.

Dois riscos herdados, a tratar aqui: o viés de penetração na velocidade cria energia (o FR-011 da 045 o proíbe); o
solve paralelo de hoje converge devagar em pilhas altas.

**Raios.** A estrutura de raios do desenho é do sistema de iluminação e não entra nesta spec. A consulta física por
raio (`RayQuery`) anda pelos colisores e fica aqui.

## User Scenarios & Testing _(mandatory)_

Quem usa esta spec é quem monta cenas e quem escreve solvers no motor.

### User Story 1 - Uma geometria de contato só, lida por todos os solvers (Priority: P1)

Os colisores e as formas dos corpos são montados uma vez por quadro. Todo solver lê dali o mesmo registro de contato
(ponto, normal, profundidade, quem tocou, feição). A fase que detecta o contato é uma fase só, ligada por slot em cada
solver; cada solver continua no seu estágio e decide a resposta.

**Why this priority**: é o pedido: o sistema único. Remove as cópias por estágio e as três grades.

**Independent Test**: uma cena com corpos de todos os solvers e os mesmos colisores; os dados dos colisores existem uma
vez na GPU; os smokes de física passam com as mesmas referências.

**Acceptance Scenarios**:

1. **Given** uma cena com seis solvers ativos, **When** o quadro roda, **Then** os dados derivados dos colisores são
   montados uma vez e há uma implementação só de grade espacial, com uma instância por conjunto de pontos e alcance.
2. **Given** um colisor novo acrescentado ao motor, **When** ele é registrado, **Then** todos os solvers colidem com
   ele sem mudar nenhum solver.
3. **Given** um solver novo, **When** ele liga a fase de contato pelo slot, **Then** recebe os contatos sem código de
   geometria próprio.

---

### User Story 2 - Qualquer forma colide com a sua forma exata (Priority: P1)

Além de plano, esfera, caixa e cápsula: cilindro, cone, casco convexo de pontos, composição de formas, malha de
triângulos (parada e em movimento), campo de altura e superfície paramétrica. Cada par de formas usa o teste adequado
à forma. Nada atravessa nem fica entrando no outro além da folga.

**Why this priority**: "adequação à forma e nada interpenetre" e "qualquer forma geométrica".

**Independent Test**: uma matriz de pares de formas, cada par solto em contato de face, de aresta e de canto; a
profundidade de penetração em repouso fica dentro da folga e a normal é a da feição.

**Acceptance Scenarios**:

1. **Given** dois cascos convexos quaisquer, **When** se tocam por face, aresta ou canto, **Then** o contato tem o
   ponto, a normal e a profundidade corretos contra a referência.
2. **Given** duas arestas que se cruzam (duas caixas em cruz), **When** se apoiam, **Then** o contato de aresta contra
   aresta é encontrado e elas não se atravessam.
3. **Given** um corpo sobre uma malha de triângulos, **When** desliza de um triângulo para o vizinho, **Then** não há
   tranco na aresta interna.
4. **Given** um corpo de malha côncava, **When** colide, **Then** é tratado pela sua forma (decomposta ou pelo campo de
   distância), não pela caixa que o envolve.

---

### User Story 3 - Nada atravessa por ser rápido ou fino (Priority: P2)

Um corpo rápido ou uma partícula rápida não atravessa uma parede fina nem outro corpo: o contato é encontrado ao longo
do movimento do passo, para todo solver.

**Why this priority**: sem isso "nada interpenetre" só vale para movimento lento.

**Independent Test**: um projétil contra uma placa fina, em velocidades crescentes, em cada solver.

**Acceptance Scenarios**:

1. **Given** um corpo que anda mais que a própria medida num passo, **When** há uma parede no caminho, **Then** ele
   para na parede.
2. **Given** partículas de fluido lançadas contra uma lâmina fina, **When** a batem, **Then** nenhuma passa.

---

### User Story 4 - A fase larga se adapta à cena (Priority: P2)

A cena pode ter poucos corpos grandes, muitos pequenos, ou os dois juntos, parados ou em movimento. O motor oferece as
estruturas de descarte de pares — grade e tabela de espalhamento, varredura e poda, árvore de volumes, grade
hierárquica — e escolhe pela cena medida, sem o autor configurar.

**Why this priority**: "completar todos os algoritmos"; é o que mantém o custo com muitos corpos e tamanhos mistos.

**Independent Test**: a mesma cena com tamanhos uniformes, com tamanhos muito mistos e com corpos alinhados num eixo;
os mesmos pares em todas as estruturas e o tempo dentro do orçamento.

**Acceptance Scenarios**:

1. **Given** corpos de tamanhos que diferem em 100 vezes, **When** a fase larga roda, **Then** nenhum par real é
   perdido e o número de pares candidatos fica dentro do teto.
2. **Given** duas estruturas diferentes na mesma cena, **When** rodam, **Then** os pares finais são os mesmos.

---

### User Story 5 - O contato estável: pilhas, repouso e atrito (Priority: P2)

Os estabilizadores valem para todo solver que resolve contato: contato persistente com partida a quente, folga,
correção de penetração que não cria energia, atrito que segura o corpo parado na rampa (âncoras), ilhas (o grupo em
repouso dorme junto e o que não se toca é resolvido à parte) e ordem de solve por cores para convergir rápido.

**Why this priority**: são os dois riscos herdados e as técnicas que o legado descreveu e não chegou a ter.

**Independent Test**: uma pilha de 20 caixas, uma parede de tijolos, um corpo parado numa rampa abaixo do ângulo de
atrito, um fluido contra um sólido com atrito.

**Acceptance Scenarios**:

1. **Given** uma pilha de 20 caixas, **When** passam 60 s, **Then** ela fica de pé, não afunda além da folga e a
   energia não cresce.
2. **Given** um corpo numa rampa abaixo do ângulo de atrito, **When** passam 60 s, **Then** ele não escorrega.
3. **Given** duas pilhas que não se tocam, **When** uma é derrubada, **Then** a outra continua dormindo.
4. **Given** uma partícula de corpo mole ou de fluido sobre um sólido, **When** desliza, **Then** o atrito declarado no
   material vale.

---

### User Story 6 - As consultas pelos mesmos colisores (Priority: P3)

Raio, forma varrida, sobreposição e ponto mais próximo andam pela mesma geometria e pela mesma fase larga da colisão,
contra toda forma suportada.

**Why this priority**: fecha a unidade; hoje a consulta tem a própria cópia dos colisores.

**Independent Test**: as consultas de hoje contra as formas novas, comparadas com a referência analítica.

**Acceptance Scenarios**:

1. **Given** uma forma nova da história 2, **When** um raio físico a cruza, **Then** o acerto é o da forma exata.

### Edge Cases

- Formas degeneradas: casco com pontos coplanares, triângulo de área zero, cápsula de altura zero.
- Contato profundo no primeiro quadro (o corpo já nasce dentro de outro): separa sem arremesso.
- Mais contatos que a capacidade: o que sobra é avisado e a escolha dos que ficam é estável entre quadros.
- Corpo muito pequeno contra muito grande; corpo muito longe da origem (044).
- Malha aberta ou com normais invertidas.
- Colisor que muda de forma a cada quadro (superfície paramétrica animada).
- Filtros: pares que o autor manda ignorar, camadas de colisão.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: Os dados dos colisores e das formas dos corpos MUST existir uma vez por quadro na GPU, lidos por todos os
  solvers, pelas consultas e pelos emissores.
- **FR-002**: A detecção de contato MUST ser uma fase reusada por slot em cada solver; cada solver MUST continuar no
  seu estágio. Nenhuma estrutura paralela equivalente às que existem.
- **FR-003**: O registro de contato MUST ser um só para todos os solvers: ponto, normal, profundidade, os dois
  participantes, a feição (para a persistência). Ele MUST NOT conter resposta.
- **FR-004**: A resposta ao contato MUST ficar no solver, com o material do corpo (045).
- **FR-005**: As grades espaciais MUST ser unificadas: uma estrutura por necessidade, partilhada entre os estágios que
  pedem a mesma.
- **FR-006**: A fase larga MUST oferecer grade e tabela de espalhamento, varredura e poda, árvore de volumes e grade
  hierárquica, e escolher pela cena medida.
- **FR-007**: A fase estreita MUST testar cada par com o teste da forma: analítico para os pares simples; distância
  entre convexos e profundidade de penetração (GJK e EPA); eixos separadores (SAT) com aresta contra aresta; teste
  contra triângulos para malha; campo de distância para superfície e forma implícita.
- **FR-008**: As formas MUST incluir plano, esfera, caixa, cápsula, cilindro, cone, casco convexo, composição, malha de
  triângulos parada e em movimento, campo de altura e superfície paramétrica, para todo solver.
- **FR-009**: O contato entre faces MUST gerar o conjunto de pontos da face (não um ponto só), estável entre quadros.
- **FR-010**: O contato contínuo MUST existir para todo solver: nada atravessa por velocidade.
- **FR-011**: O motor MUST oferecer, a todo solver que resolve contato: contato persistente, partida a quente, folga,
  correção de penetração sem criar energia, âncoras de atrito, ilhas e ordem por cores.
- **FR-012**: O solve dos contatos MUST continuar paralelo e com subpassos; o das juntas e molas MUST passar a ser
  paralelo. Os quatro problemas do legado listados no
  contexto MUST NOT voltar.
- **FR-013**: Partícula contra sólido MUST ter atrito, folga e contato persistente quando o solver resolve contato.
- **FR-014**: O autor MUST poder filtrar pares (camadas e exceções).
- **FR-015**: As consultas físicas MUST usar a mesma geometria e a mesma fase larga. A estrutura de raios da
  iluminação MUST NOT ser usada pela física, nem o contrário.
- **FR-016**: Nada MUST ser calculado na CPU por quadro; o estado entre quadros (contatos persistentes, ilhas, sono)
  MUST passar pelo canal temporal; todo laço na GPU MUST ter orçamento total.
- **FR-017**: O guia de colisões MUST ser reescrito para o que existe: as camadas, a tabela de pares de formas e o
  teste de cada um, os estabilizadores.

### Key Entities

- **Forma**: a geometria de um colisor ou de um corpo; tem caixa envolvente, teste de distância e, se convexa, função
  de suporte.
- **Conjunto de colisão**: todas as formas do quadro, uma vez.
- **Par candidato**: o que a fase larga entrega.
- **Contato**: ponto, normal, profundidade, participantes, feição.
- **Contato persistente**: o contato reconhecido de um quadro para o outro, com o impulso acumulado.
- **Ilha**: o grupo de corpos ligados por contatos e juntas.
- **Fase de contato**: o trecho do passo que produz os contatos, ligado por slot.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: Com todos os solvers ativos, os dados derivados dos colisores ocupam uma cópia (hoje dez ou onze) e há
  uma implementação de grade espacial (hoje três).
- **SC-002**: Em toda a matriz de pares de formas, a penetração em repouso fica dentro da folga e o erro de ponto,
  normal e profundidade contra a referência fica dentro do limiar publicado.
- **SC-003**: Nenhum corpo e nenhuma partícula atravessa uma placa de espessura igual a um décimo da sua medida, até a
  velocidade máxima publicada.
- **SC-004**: Pilha de 20 caixas de pé por 60 s, sem ganho de energia; corpo parado na rampa por 60 s.
- **SC-005**: O custo da colisão nas cenas existentes não sobe; com 10 mil corpos rígidos a simulação cabe no quadro
  de 60 Hz na máquina de referência (a meta da F5 do ROADMAP).
- **SC-006**: Os smokes de física existentes passam com as mesmas referências, ou regravadas com a diferença
  explicada.
- **SC-007**: Um solver novo recebe contatos ligando um slot, sem código de geometria.

## Assumptions

- A base é a reorganização de `35f44613`: a geometria do contato já está separada da resposta nos shaders.
- A resposta e o material são da 045; os contatos entre partículas de solvers diferentes continuam pelo estágio de
  hoje, passando a ler a grade e o registro comuns.
- Corpo mole contra corpo mole e autocolisão de tecido entram aqui como pares de formas (triângulos e arestas).
- O limite de ligações de armazenamento por estágio é o do adaptador; a unificação reduz ligações, não acrescenta.
- A escolha entre as estruturas da fase larga e entre SAT e GJK por par fica para a pesquisa do plano, com medida.
- O número 018 do ROADMAP (consultas e controlador) já foi entregue na rodada de pendências (P9); aqui só muda de onde
  as consultas leem.
