# Feature Specification: Os tipos de corpos da física

**Feature Branch**: `feature/045-tipos-de-corpos` (a criar a partir do `develop`, depois que a rodada 2 das pendências
entrar)

**Created**: 2026-12-11

**Status**: Draft

**Input**: User description: "vamos aproveitar para tratar a dinâmica física de todo tipo de corpo" e "sim spec, vamos
de 3 — 1. Organizar os tipos de corpos; 2. Para estruturar e organizar as colisões; 3. Para organizar e estruturar as
partículas" (2026-12-11). Antes, no mesmo dia: "há dois sistemas envolvidos colisores e sua geometria e os corpos e
como dissipam energia"; "Os solvers são flows, não gostaria que você fizesse nada fora da arquitetura".

Esta é a primeira de três specs irmãs: **045** os corpos, [**046**](../046-colisoes/spec.md) as colisões,
[**047**](../047-particulas/spec.md) as partículas.

## Contexto e Problema

O motor tem hoje três corpos de física e seis solvers, cada solver no seu estágio:

| Corpo       | Solvers        | O que o autor declara                                                     |
| ----------- | -------------- | ------------------------------------------------------------------------- |
| `RigidBody` | LCP            | forma (esfera, caixa, cápsula), massa, atrito, restituição, amortecimento |
| `SoftBody`  | XPBD, FEM, MPM | partículas, arestas (XPBD), tetraedros e material elástico (FEM)          |
| `FluidBody` | SPH, PBF, MPM  | partículas e velocidade                                                   |

Levantamento por leitura do código em 2026-12-11:

- **O autor escolhe o algoritmo, não o corpo.** `SoftBody` e `FluidBody` pedem `algorithm: 'XPBD' | 'FEM' | 'MPM'`.
  Não existe "tecido", "corda", "areia", "gelatina", "gás": o autor monta partículas e arestas à mão.
- **As propriedades mecânicas estão espalhadas e não se correspondem.** O corpo rígido tem atrito, restituição e
  amortecimento por corpo. Os fluidos e os sólidos MPM têm um registro único por cena (`ParticlePhysics`): densidade,
  viscosidade, rigidez e restituição valem para todas as partículas da cena. O corpo mole XPBD tem massa e
  complacência por aresta. O FEM tem o material elástico por corpo. Dois corpos de materiais diferentes no mesmo
  solver de partículas não são possíveis hoje.
- **Faltam mecânicas inteiras.** Não há flexão (tecido e casca dobram sem resistência), nem plasticidade, nem
  ruptura, nem material granular (areia, neve), nem haste ou corda como corpo. As juntas entre rígidos existem; o
  corpo articulado como um todo, não.
- **O corpo rígido só tem três formas** e a massa é dada à mão: a inércia sai da forma, mas não há densidade, forma
  composta, casco convexo nem malha.
- **Como cada corpo dissipa energia não é declarado de um modo só.** Restituição, atrito, amortecimento, viscosidade
  e histerese existem em uns solvers e faltam em outros, com nomes e unidades diferentes.

O legado tinha, além desses, o corpo rígido por posição (PBD). Ele não veio para cá e não volta: o XPBD cobre os
deformáveis e o LCP os rígidos. O guia `colisoes.md` lista os limites daquele caminho (sem contato persistente, sem
partida a quente, sem tombamento natural).

## User Scenarios & Testing _(mandatory)_

Quem usa esta spec é quem monta cenas: o autor de uma aplicação e o desenvolvedor do motor.

### User Story 1 - O autor declara o que o corpo é, e o motor escolhe como simular (Priority: P1)

O autor cria "um tecido", "uma corda", "um bloco de gelatina", "um monte de areia", "um volume de água", "uma caixa de
madeira". Cada tipo tem as propriedades do seu domínio, em unidades físicas. O motor escolhe o solver adequado; o
autor pode trocar o solver quando há mais de um para o mesmo tipo.

**Why this priority**: é a organização pedida. Sem ela, cada corpo novo continua sendo partículas montadas à mão.

**Independent Test**: uma cena com um corpo de cada tipo, criada só com o vocabulário do tipo, sem citar algoritmo,
simula e é desenhada; o mesmo corpo criado com o solver trocado dá o mesmo comportamento dentro do limiar do tipo.

**Acceptance Scenarios**:

1. **Given** um tecido declarado por uma malha e uma densidade por área, **When** a cena roda, **Then** ele cai, dobra
   com resistência à flexão e não estica além do limite do material.
2. **Given** um tipo com dois solvers possíveis, **When** o autor troca o solver, **Then** as propriedades declaradas
   continuam valendo, sem reescrever o corpo.
3. **Given** um corpo declarado pelo caminho cru de hoje (esquema e dados), **When** a cena roda, **Then** ele continua
   funcionando.

---

### User Story 2 - As propriedades mecânicas são do corpo, as mesmas em todo solver (Priority: P1)

Cada corpo carrega o seu material mecânico: densidade, rigidez, atrito, restituição, amortecimento, viscosidade. Dois
corpos de materiais diferentes convivem no mesmo solver. A mesma propriedade tem o mesmo nome, a mesma unidade e o
mesmo efeito em qualquer solver que a suporte.

**Why this priority**: é o segundo sistema que o usuário separou: "os corpos e como dissipam energia". A colisão (046)
entrega a geometria do contato; quem responde é o corpo.

**Independent Test**: água e óleo no mesmo solver de fluido, com densidades e viscosidades diferentes, separam-se por
densidade; uma bola de borracha e uma de aço caem no mesmo chão e quicam alturas diferentes, de acordo com a
restituição de cada uma.

**Acceptance Scenarios**:

1. **Given** dois fluidos de densidades diferentes na mesma cena, **When** a cena roda, **Then** o mais denso fica
   embaixo.
2. **Given** a mesma restituição declarada num corpo rígido, num corpo mole e numa partícula, **When** cada um bate num
   chão parado, **Then** a altura do quique segue a restituição dentro do limiar do tipo.
3. **Given** um corpo sem material declarado, **When** a cena roda, **Then** ele usa um material padrão documentado.

---

### User Story 3 - A energia de cada corpo é medida e a dissipação é declarada (Priority: P2)

Para cada corpo o autor lê a energia (cinética, potencial, elástica) ao longo do tempo. Sem dissipação declarada, a
energia se conserva dentro do limiar do solver; com dissipação, cai na taxa declarada. Nenhum estabilizador cria
energia.

**Why this priority**: é como se confere que a mecânica está certa, e é o risco apontado no levantamento dos
estabilizadores (a correção de penetração entrando na velocidade).

**Independent Test**: um pêndulo, uma pilha em repouso e um corpo elástico solto, cada um com a série de energia
comparada com a referência analítica.

**Acceptance Scenarios**:

1. **Given** um corpo sem dissipação, **When** ele oscila por 10 s, **Then** a energia total fica dentro do limiar.
2. **Given** uma pilha de corpos em repouso, **When** passam 10 s, **Then** a energia não cresce e a pilha não afunda
   além da folga.
3. **Given** um corpo com amortecimento declarado, **When** ele oscila, **Then** a energia cai na taxa declarada.

---

### User Story 4 - As mecânicas que faltam (Priority: P2)

Entram como tipos de corpo, cada um com o seu estágio no molde dos solvers de hoje: tecido e casca com flexão; haste e
corda; material que deforma de vez (plástico) e que rompe; material granular (areia, neve); corpo articulado (rígidos
ligados por juntas, tratado como um corpo); corpo rígido composto de várias formas, com a massa e a inércia calculadas
da forma e da densidade.

**Why this priority**: "todo tipo de corpo". Depende das histórias 1 e 2 para ter onde declarar.

**Independent Test**: um caso por mecânica, contra a referência do tipo (a flecha de uma viga em balanço, o ângulo de
repouso da areia, o limite de ruptura de uma barra).

**Acceptance Scenarios**:

1. **Given** uma placa presa por um lado, **When** ela cede sob o próprio peso, **Then** a flecha segue a da viga em
   balanço dentro do limiar.
2. **Given** um monte de areia despejado, **When** ele assenta, **Then** o ângulo de repouso segue o atrito interno
   declarado.
3. **Given** uma barra puxada além do limite, **When** a tensão passa do limite de ruptura, **Then** ela se parte em
   dois corpos que seguem simulando.

---

### User Story 5 - O ciclo de vida é o mesmo para todo corpo (Priority: P3)

Criar, remover, pôr para dormir e acordar, mover à mão (cinemático), fixar (estático), ler o estado: as mesmas
operações, com o mesmo nome, em todo tipo.

**Why this priority**: fecha a organização; hoje só o rígido dorme e só ele tem modo cinemático.

**Independent Test**: as mesmas operações aplicadas a um corpo de cada tipo, numa cena só.

**Acceptance Scenarios**:

1. **Given** um corpo de qualquer tipo em repouso, **When** passa o tempo de sono, **Then** ele deixa de custar tempo
   de simulação e acorda quando algo o toca.
2. **Given** um corpo de qualquer tipo, **When** o autor o remove com a cena rodando, **Then** os outros seguem sem
   salto.

### Edge Cases

- Um corpo declarado com propriedade que o solver escolhido não suporta: erro claro na criação, com o nome da
  propriedade e os solvers que a suportam.
- Material com valores fora do domínio físico (Poisson ≥ 0,5, densidade ≤ 0): erro na criação.
- Dois corpos com espaçamento de partículas muito diferente no mesmo solver.
- Corpo que rompe em muitos pedaços: o teto de corpos e de partículas é respeitado e avisado.
- Corpo criado longe da origem do mundo (044): o mesmo comportamento que na origem.
- Corpo que muda de tipo durante a cena (gelo que derrete): fora do alcance; fica registrado em Assumptions.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: O motor MUST oferecer um vocabulário de tipos de corpo independente do algoritmo: rígido (simples e
  composto), articulado, tecido e casca, haste e corda, volume deformável (elástico, plástico, que rompe), granular,
  líquido e gás.
- **FR-002**: Cada tipo MUST ter um solver padrão e, onde houver mais de um, a escolha explícita do solver sem mudar a
  declaração do corpo.
- **FR-003**: Cada solver MUST continuar sendo um estágio próprio (um Flow), montado com as peças da arquitetura
  (recursos, eventos, slots, recursos de trabalho, canal temporal). Nenhum solver único para tudo.
- **FR-004**: Fases idênticas entre solvers (predição, integração, publicação da pose, medida de energia, sono) MUST ser
  uma fase só, reusada por slot, em vez de uma cópia por solver.
- **FR-005**: O material mecânico MUST ser do corpo (não da cena), com as mesmas propriedades, nomes e unidades em todo
  solver que as suporte: densidade, rigidez e Poisson, atrito, restituição, amortecimento, viscosidade, limite plástico,
  limite de ruptura, atrito interno.
- **FR-006**: Corpos de materiais diferentes MUST conviver no mesmo solver.
- **FR-007**: A resposta ao contato MUST ser calculada pelo solver do corpo a partir do material do corpo e do registro
  de contato entregue pela colisão (046). A colisão não decide resposta.
- **FR-008**: O corpo rígido MUST aceitar toda forma que a colisão (046) suporte, formas compostas, e ter massa, centro
  de massa e inércia calculados da forma e da densidade (ou dados à mão).
- **FR-009**: O motor MUST entregar as mecânicas que faltam: flexão; haste e corda; plasticidade; ruptura; granular;
  corpo articulado.
- **FR-010**: Todo corpo MUST ter a série de energia (cinética, potencial, elástica) lida pelo autor, no mesmo formato.
- **FR-011**: Nenhum estabilizador MUST criar energia: a correção de penetração não entra na velocidade que o corpo
  leva para o passo seguinte.
- **FR-012**: Todo tipo MUST ter as mesmas operações de ciclo de vida: criar, remover, dormir e acordar, cinemático,
  estático, ler o estado.
- **FR-013**: O caminho cru de hoje (esquema e dados por campo) MUST continuar disponível.
- **FR-014**: O corpo rígido por posição (PBD) do legado MUST NOT ser trazido.
- **FR-015**: Nada MUST ser calculado na CPU por quadro; o estado entre quadros MUST passar pelo canal temporal.
- **FR-016**: O guia de física MUST descrever a tabela de tipos, solvers e propriedades suportadas.

### Key Entities

- **Tipo de corpo**: o que o corpo é para o autor; determina o vocabulário de criação, o solver padrão e as
  propriedades aceitas.
- **Material mecânico**: as propriedades com que o corpo armazena e dissipa energia; pertence ao corpo; pode ser
  partilhado por vários corpos.
- **Solver**: o estágio que simula um conjunto de tipos; composto de fases, algumas partilhadas.
- **Fase partilhada**: um trecho do passo idêntico entre solvers, ligado por slot.
- **Série de energia**: a energia do corpo ao longo do tempo.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: Uma cena com um corpo de cada tipo é criada sem citar nenhum algoritmo.
- **SC-002**: Em cada caso de referência (pêndulo, viga em balanço, ângulo de repouso, quique por restituição,
  separação por densidade), o erro contra a referência analítica fica dentro do limiar publicado para o tipo.
- **SC-003**: Uma pilha de 10 corpos rígidos fica em repouso por 60 s sem ganhar energia e sem afundar além da folga.
- **SC-004**: Os smokes de física existentes passam com as mesmas referências, ou com referências regravadas e a
  diferença explicada.
- **SC-005**: O custo de simulação por quadro das cenas existentes não sobe; o das mecânicas novas é publicado como
  fração do quadro de 60 Hz no piso de máquina do projeto.
- **SC-006**: Nenhuma fase idêntica existe em mais de um solver (conferido por inventário no fechamento).

## Assumptions

- Esta spec depende da 046 para as formas e o registro de contato, e é condição da 047 (as partículas usam o material
  por corpo). A ordem de implementação entre as três fica para o plano; os documentos são escritos juntos.
- Mudança de tipo durante a cena (derreter, congelar, evaporar) fica com a spec 040 (dinâmicas da água), que já existe
  na fila.
- Cabelo e pelo ficam com a spec própria da fila; a haste e a corda daqui são a base.
- Os corpos moles (tecido e casca, haste e corda, volume deformável, granular) são tipos de corpo desta spec, e só dela:
  a 047 os tirou do molde dos sistemas de partículas (decisão do usuário, 2026-12-13 — o corpo mole é um corpo contínuo
  discretizado em pontos, sem pontos que nascem e morrem por conta própria). Eles reusam a infraestrutura de pontos que
  a 047 consolida (os pools com faixas, o conjunto de vivos, a grade de vizinhos, a colisão).
- Os números de spec 015 e 016 do ROADMAP (solvers paralelos, corpos moles e campos) descreviam parte deste alcance; o
  que deles ainda falta entra aqui e na 046.
- Os limiares de cada caso seguem o princípio do projeto: exatidão contra referência e tempo como fração do quadro.
