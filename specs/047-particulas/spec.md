# Feature Specification: As partículas num molde só

**Feature Branch**: `feature/047-particulas` (a criar a partir do `develop`, depois que a rodada 2 das pendências
entrar)

**Created**: 2026-12-11

**Status**: Draft

**Input**: User description: "vamos padronizar as partículas usando as peças de arquitetura que temos" e "3. Para
organizar e estruturar as partículas, que inclui os fluidos que já temos, partículas que envolve fumaça, partículas
emissoras energéticas, até partículas que podem compreender simulações de orbitais atômicos, moléculas que inclui
inorgânicas, orgânicas, polaridade molecular que envolve geometria química, proteínas etc. Assim como partículas de
simulação em jogos. Inclui as nuvens em partículas ou faz sentido em módulo próprio de nuvem volumétrica."
(2026-12-11).

Terceira de três specs irmãs: [**045**](../045-tipos-de-corpos/spec.md) os corpos,
[**046**](../046-colisoes/spec.md) as colisões, **047** as partículas.

## Contexto e Problema

Levantamento por leitura do código em 2026-12-11. O motor tem três famílias de sistemas de partículas, cada uma com o
seu registro, o seu estágio e as suas regras — e os corpos moles, que guardam pontos nos mesmos pools mas não são
sistemas de partículas (ver "Os corpos moles", abaixo):

| Família                 | Registro                         | Nasce e morre        | Interage entre si | Colide          |
| ----------------------- | -------------------------------- | -------------------- | ----------------- | --------------- |
| Fluidos (SPH, PBF, MPM) | um por solver                    | só na criação        | sim (vizinhos)    | sim, com reação |
| Emissor                 | próprio (posição, vida, bloco)   | anel por taxa e vida | não               | sim, sem reação |
| Secundárias do fluido   | próprio (espuma, borrifo, bolha) | anel, pelo fluido    | não               | sim, sem reação |

O que isso impede:

- O emissor não cria partícula de fluido nem de corpo: a partícula emitida é de outro tipo e não interage com nada.
- Não há partícula com atributos livres (carga, espécie, temperatura, cor, tamanho que muda com a idade).
- Não há interação entre pares definida pelo autor (atração, repulsão, ligação).
- A grade de vizinhos, o anel de vida, o desenho e a colisão foram escritos mais de uma vez.
- Fumaça, fogo e gás não existem. O guia do legado (`metodos_simulacao_particulas.md`) lista os métodos que ficaram no
  plano: FLIP/APIC para água e o método de rede (LBM) para fumaça e vento.
- A física das partículas é um registro único por cena (tratado na 045: o material passa a ser do corpo).

As peças de arquitetura que já existem e que esta spec reusa: os pools com faixas por corpo e o conjunto de vivos, o
anel de vida do emissor, a grade de vizinhos, os campos de força e o ponto de extensão `field`, o ponto de extensão
`emit`, o canal temporal, os recursos de trabalho, os slots, o recorte de partículas pela vista, a posição em bloco e
parte local (044), o volume de névoa com densidade em grade, a superfície contínua do fluido (017).

### Os corpos moles

Decisão do usuário (2026-12-13, ao perguntar se corpo mole é sistema de partículas): **os corpos moles ficam fora do
molde**. Um pano, uma gelatina, uma viga são um corpo contínuo — forma de repouso, massa, elasticidade, identidade por
toda a cena —, e os pontos que o solver guarda são a discretização dele: os nós da malha de tetraedros (FEM), os
vértices ligados por restrições (XPBD), os pontos materiais (MPM sólido). Nenhum nasce, morre ou existe por conta
própria. Sistema de partículas é o conjunto de elementos com vida própria — nascem de uma fonte, carregam atributos,
interagem por regra, morrem: fluidos, efeitos, secundárias, gases, moléculas. Os corpos moles continuam como corpos
da 045 (tipos de corpos); o que esta spec consolida e eles reusam é só a infraestrutura de pontos — os pools com
faixas por corpo e o conjunto de vivos, a grade de vizinhos, a colisão com os sólidos.

### As nuvens

Resposta à pergunta do pedido, registrada como recomendação a confirmar: **as nuvens ficam no módulo volumétrico
próprio (041)**. Uma nuvem do céu é um campo contínuo de densidade com quilômetros de extensão, percorrido por raios;
em partículas pediria bilhões delas para a mesma imagem. O que as partículas ganham aqui é a **ponte para o volume**:
um conjunto de partículas deposita densidade (e temperatura, e cor) num volume, e esse volume é iluminado e desenhado
pelo mesmo caminho da névoa e das nuvens. Fumaça, vapor, poeira e neblina local são partículas (o movimento) mais
volume (a imagem). A nuvem do céu continua sendo forma e clima, sem partículas.

## User Scenarios & Testing _(mandatory)_

Quem usa esta spec: o autor de jogos e efeitos, o autor de simulações científicas e didáticas, o desenvolvedor do
motor.

### User Story 1 - Um molde só de sistema de partículas (Priority: P1)

Todo conjunto de partículas é descrito do mesmo modo: os atributos de cada partícula, como nascem, que forças sofrem,
como interagem entre si, como colidem, quando morrem, como são desenhadas. Os fluidos, o emissor e as secundárias de
hoje passam a ser casos desse molde, com o mesmo comportamento de antes. Os corpos moles não (são corpos da 045); eles
reusam a infraestrutura de pontos que o molde consolida.

**Why this priority**: é a padronização pedida; tudo o mais se apoia nela.

**Independent Test**: os smokes de fluidos, emissores e secundárias passam com as mesmas referências depois da troca, e
os dos corpos moles também (a infraestrutura de pontos comum); a grade de vizinhos, o anel de vida e o desenho existem
uma vez.

**Acceptance Scenarios**:

1. **Given** as três famílias de hoje, **When** são descritas pelo molde, **Then** a simulação e a imagem são as
   mesmas.
2. **Given** um emissor, **When** ele emite num corpo de fluido, **Then** as partículas nascem como fluido e interagem
   com o resto dele (uma torneira).
3. **Given** um conjunto com um atributo declarado pelo autor, **When** uma força ou o desenho o lê, **Then** o valor
   por partícula está disponível sem mudar o motor.

---

### User Story 2 - Partículas de jogo e de efeito (Priority: P1)

Faíscas, poeira, chuva, neve, folhas, estilhaços, magia: nascem por taxa ou em rajada, de ponto, forma, superfície de
malha ou de outra partícula (subemissor); atributos que variam com a idade (cor, tamanho, opacidade); forças, arrasto,
turbulência; colisão com quique, grude ou morte, e evento no impacto; desenho como ponto, cartão voltado à câmera,
malha instanciada, rastro; ordenação quando há transparência; iluminadas e sombreadas pela luz da cena.

**Why this priority**: "partículas de simulação em jogos"; é o uso mais comum.

**Independent Test**: uma cena de efeitos com cada recurso, pelo caminho de autoria; 1 milhão de partículas dentro do
orçamento do quadro.

**Acceptance Scenarios**:

1. **Given** uma faísca que bate no chão, **When** colide, **Then** quica com a restituição declarada e pode emitir
   outras partículas no ponto do impacto.
2. **Given** partículas transparentes, **When** são desenhadas, **Then** a ordem é correta de qualquer ângulo.
3. **Given** um rastro, **When** a partícula se move, **Then** a fita a segue sem quebras.

---

### User Story 3 - Fumaça, fogo e gás (Priority: P2)

Fumaça que sobe, espalha e contorna obstáculos; fogo com temperatura que esfria e vira fumaça; gás que enche um
recinto. O movimento vem de um solver de gás; a imagem vem do volume que as partículas (ou a grade do solver)
alimentam, iluminado pelas luzes da cena, com sombra própria e emissão pela temperatura.

**Why this priority**: "partículas que envolve fumaça"; é o que liga as partículas ao módulo volumétrico.

**Independent Test**: uma coluna de fumaça contra um obstáculo; uma chama; a densidade total conservada; a imagem
pelo mesmo caminho da névoa.

**Acceptance Scenarios**:

1. **Given** uma fonte de fumaça quente, **When** a cena roda, **Then** ela sobe pelo empuxo, forma vórtices e desvia
   dos colisores.
2. **Given** a fumaça entre a luz e o chão, **When** é desenhada, **Then** projeta sombra e recebe a luz da cena.
3. **Given** uma chama, **When** a temperatura cai, **Then** a emissão de luz cai e sobra fumaça.

---

### User Story 4 - Partículas emissoras de energia (Priority: P2)

Uma partícula pode emitir luz e calor: brasa, faísca, plasma, projétil luminoso. A emissão ilumina a cena de verdade
(entra no transporte de luz), aquece o que está perto quando há temperatura, e decai com a energia da partícula.

**Why this priority**: "partículas emissoras energéticas".

**Independent Test**: brasas num quarto escuro iluminam as paredes; a luz medida segue a energia emitida.

**Acceptance Scenarios**:

1. **Given** mil brasas num quarto escuro, **When** são desenhadas, **Then** as superfícies próximas são iluminadas
   por elas, sem uma luz declarada por brasa.
2. **Given** uma partícula que perde energia, **When** esfria, **Then** a cor e a intensidade seguem a temperatura.

---

### User Story 5 - Interação entre pares e ligações: da molécula à proteína (Priority: P2)

O autor declara espécies de partícula (massa, carga, raio) e como os pares interagem: repulsão e atração de curto
alcance, força elétrica entre cargas, e ligações — distância entre dois, ângulo entre três, torção entre quatro. Com
isso monta átomos em moléculas: a geometria da molécula sai das ligações e dos ângulos, a polaridade sai das cargas
parciais, e uma cadeia longa (um polímero, uma proteína) se move e se dobra. Há controle de temperatura e a energia é
medida.

**Why this priority**: "moléculas que inclui inorgânicas, orgânicas, polaridade molecular que envolve geometria
química, proteínas".

**Independent Test**: um gás de átomos neutros reproduz a distribuição de distâncias de referência e conserva energia;
uma molécula de água mantém o ângulo e o momento de dipolo de referência; uma cadeia de mil unidades simula estável.

**Acceptance Scenarios**:

1. **Given** um gás de uma espécie sem controle de temperatura, **When** simula, **Then** a energia total se conserva
   dentro do limiar e a distribuição de distâncias segue a referência.
2. **Given** moléculas de água, **When** simulam à temperatura ambiente, **Then** o ângulo médio e o dipolo ficam na
   faixa de referência e as moléculas se orientam pelas cargas.
3. **Given** cargas a qualquer distância, **When** interagem, **Then** a força elétrica não é cortada de modo que mude
   o resultado: o erro do longo alcance é limitado e publicado.
4. **Given** um potencial escrito pelo autor, **When** é registrado, **Then** vale entre as espécies indicadas sem
   mudar o motor.

---

### User Story 6 - Orbitais atômicos e campos de probabilidade (Priority: P3)

O autor mostra um orbital atômico ou molecular: uma função de onda dada (as do hidrogênio prontas, outras escritas
pelo autor) é amostrada por partículas na densidade de probabilidade, com a fase em cor, ou desenhada como volume e
como superfície de nível. A função pode mudar no tempo (uma combinação de estados que oscila).

**Why this priority**: "simulações de orbitais atômicos"; é representação de um campo por partículas, não dinâmica
entre elas.

**Independent Test**: os orbitais 1s, 2p e 3d do hidrogênio; a distribuição radial das amostras contra a analítica.

**Acceptance Scenarios**:

1. **Given** o orbital 2p, **When** é amostrado por 1 milhão de partículas, **Then** a distribuição radial e angular
   segue a analítica dentro do limiar e os dois lobos têm fases opostas visíveis.
2. **Given** uma combinação de dois estados, **When** o tempo corre, **Then** a nuvem oscila na frequência esperada.

---

### User Story 7 - A ponte entre partículas e volumes (Priority: P2)

Qualquer conjunto de partículas pode depositar grandezas (densidade, temperatura, cor) num volume, e qualquer volume
pode ser lido pelas partículas (como força, como fonte de nascimento). O volume é desenhado pelo módulo volumétrico
existente.

**Why this priority**: é o que responde à pergunta das nuvens e serve às histórias 3, 4 e 6.

**Independent Test**: partículas depositam num volume; a massa total do volume é a das partículas; a imagem sai pelo
caminho da névoa.

**Acceptance Scenarios**:

1. **Given** um conjunto de partículas com depósito ligado, **When** o quadro roda, **Then** o volume tem a soma das
   grandezas e é iluminado como a névoa.
2. **Given** uma nuvem do céu (041), **When** esta spec entra, **Then** ela continua igual, sem partículas.

### Edge Cases

- O anel cheio: quem morre primeiro é declarado; nada é sobrescrito em silêncio.
- Partícula que sai do domínio de um solver com domínio (fluido): é retirada ou passa a outro conjunto, declarado.
- Espécies com massas ou cargas muito diferentes: o passo estável é calculado e avisado.
- Ligação entre partículas que morrem.
- Conjunto vazio; conjunto com uma partícula.
- Partículas longe da origem (044) e atravessando a fronteira de bloco.
- Transparência com milhões de partículas: a ordenação tem orçamento.
- Moléculas que reagem (ligações que se formam e se quebram): fora do alcance; em Assumptions.

## Requirements _(mandatory)_

### Functional Requirements

- **FR-001**: O motor MUST ter um molde único de sistema de partículas: atributos, nascimento, forças, interação,
  colisão, morte, desenho. As três famílias de hoje (fluidos, emissor, secundárias) MUST passar a ser casos dele, com
  o mesmo resultado. Os corpos moles MUST ficar fora do molde (são corpos da 045) e reusar a infraestrutura de pontos
  que ele consolida (pools e faixas, conjunto de vivos, grade de vizinhos, colisão).
- **FR-002**: O molde MUST ser montado com as peças que existem (pools e faixas, conjunto de vivos, anel, grade de
  vizinhos, campos, pontos de extensão, slots, recursos de trabalho, canal temporal). Nenhuma estrutura paralela
  equivalente. Cada solver continua no seu estágio; as fases idênticas são uma só, por slot.
- **FR-003**: O autor MUST poder declarar atributos por partícula além dos do solver, lidos por forças, interações e
  desenho.
- **FR-004**: O nascimento MUST aceitar: na criação, por taxa, em rajada, de ponto, forma, superfície de malha, volume,
  outra partícula e evento de colisão; e MUST poder criar partículas de qualquer sistema, inclusive de fluido.
- **FR-005**: A morte MUST aceitar: por idade, por sair de uma região, por colisão, por condição do autor.
- **FR-006**: Os atributos MUST poder variar com a idade e com outros atributos (curvas e funções do autor na GPU).
- **FR-007**: O desenho MUST oferecer ponto, cartão, malha instanciada, rastro, superfície contínua (017) e volume; com
  ordenação para transparência, luz e sombra da cena.
- **FR-008**: A colisão MUST vir da 046 (a mesma geometria); a resposta, do material (045), com quique, grude, morte e
  evento.
- **FR-009**: O motor MUST ter um solver de gás para fumaça e fogo, com empuxo por temperatura, vórtices e obstáculos,
  como estágio próprio.
- **FR-010**: Uma partícula MUST poder emitir luz que entra no transporte de luz da cena, sem uma luz declarada por
  partícula, e calor quando há temperatura.
- **FR-011**: O autor MUST poder declarar espécies e interações entre pares por espécie: as prontas (repulsão e
  atração de curto alcance, força elétrica) e as escritas por ele por ponto de extensão.
- **FR-012**: O motor MUST oferecer ligações de distância, ângulo e torção entre partículas, e exclusões entre
  vizinhos ligados.
- **FR-013**: A força de longo alcance MUST ter erro limitado e publicado; cortar a força elétrica num raio sem
  correção MUST NOT ser o caminho.
- **FR-014**: O motor MUST oferecer integração que conserva energia a longo prazo e controle de temperatura, e MUST
  medir energia cinética, potencial e temperatura do conjunto.
- **FR-015**: O motor MUST amostrar um campo de densidade dado por função (as do átomo de hidrogênio prontas; outras
  pelo autor) em partículas, com um atributo de fase, estático ou variando no tempo.
- **FR-016**: Partículas MUST poder depositar grandezas num volume e ler de um volume; o volume MUST ser desenhado
  pelo módulo volumétrico existente.
- **FR-017**: As nuvens do céu MUST continuar no módulo volumétrico (041), sem mudança de imagem.
- **FR-018**: Nada MUST ser calculado na CPU por quadro; o estado entre quadros MUST passar pelo canal temporal; todo
  laço na GPU MUST ter orçamento total.
- **FR-019**: O motor entrega capacidades genéricas. Tabelas de campos de força de química, leitura de arquivos de
  moléculas e cenas prontas MUST NOT entrar no motor: são da aplicação.
- **FR-020**: O guia de partículas MUST descrever o molde, as famílias e os exemplos (efeito, fumaça, molécula,
  orbital).

### Key Entities

- **Sistema de partículas**: um conjunto com atributos, regras de nascimento, forças, interações, colisão, morte e
  desenho.
- **Atributo**: um valor por partícula, do solver ou do autor.
- **Espécie**: um tipo de partícula com massa, carga, raio e o que mais o autor declarar.
- **Interação entre pares**: uma força entre duas espécies em função da distância.
- **Ligação**: distância, ângulo ou torção entre partículas nomeadas.
- **Fonte**: de onde e quando nascem partículas.
- **Volume ligado**: o volume em que as partículas depositam ou do qual leem.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: Os smokes de fluidos, emissores e secundárias passam com as mesmas referências, ou regravadas com a
  diferença explicada; os dos corpos moles também (a infraestrutura de pontos comum).
- **SC-002**: A grade de vizinhos, o anel de vida e o desenho de partículas existem uma vez (conferido por inventário).
- **SC-003**: 1 milhão de partículas de efeito, com colisão e desenho, dentro do quadro de 60 Hz na máquina de
  referência.
- **SC-004**: Gás de uma espécie: desvio de energia abaixo do limiar publicado em 100 mil passos; distribuição de
  distâncias dentro do limiar contra a referência.
- **SC-005**: Água: ângulo médio e momento de dipolo na faixa de referência publicada.
- **SC-006**: Orbitais 1s, 2p e 3d: distribuição radial das amostras dentro do limiar contra a analítica.
- **SC-007**: Fumaça: a massa depositada no volume igual à das partículas dentro do limiar; a imagem pelo caminho da
  névoa, com sombra.
- **SC-008**: Brasas: a luz recebida por uma parede segue a energia emitida dentro do limiar.
- **SC-009**: A imagem das nuvens (041) não muda.

## Assumptions

- **As nuvens ficam no módulo volumétrico** (recomendação desta spec, a confirmar com o usuário; ver "As nuvens").
- Depende da 045 (material por corpo) e da 046 (colisão comum).
- Substitui os números 025 (partículas na GPU) e 026 (fogo e fumaça) da F9 do ROADMAP.
- Reações químicas (ligações que se formam e se quebram), mecânica quântica calculada (resolver a equação de onda em
  vez de recebê-la) e campos de força de química prontos ficam fora; os orbitais daqui são funções dadas.
- O solver da água (036) e as dinâmicas da água (040) seguem como specs próprias; aqui só muda o molde em que os
  fluidos se encaixam.
- A escolha do método do gás (rede, grade com partículas) e do longo alcance fica para a pesquisa do plano, com medida.
- A validação científica é contra referências publicadas, na mesma representação (regra do projeto sobre referência da
  CPU).
