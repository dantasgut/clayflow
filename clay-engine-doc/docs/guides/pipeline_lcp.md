# Pipeline LCP — Corpos rígidos

**Linear Complementarity Problem** resolvido por **Gauss-Seidel projetado por cores**, no espaço de velocidade, para
os corpos rígidos (`RigidBody`) e os corpos articulados (`ArticulatedBody`). Tudo em compute shaders WGSL, no estágio
`LCPFlow`; nada volta à CPU por quadro.

Referências: Catto, _"Solver2D: Soft Step"_ (2024) e _"Numerical Methods"_ (GDC 2015); Tonge, Benevolenski e Voroshilov
2012, _"Mass splitting for jitter-free parallel rigid body simulation"_.

---

## 1. Visão geral

O passo de física é dividido em subpassos (padrão 4). Os contatos são procurados uma vez, no começo do passo, pela
cena de colisão (spec 046; ver [Colisões](./colisoes.md)), e seguem a posição dos corpos pelos pontos presos a cada um.

```mermaid
flowchart TD
    A["**Começo do passo**\nA pose em que os contatos são procurados"]
    B["**Cena de colisão** (046)\nTabela de formas, pares, fase estreita"]
    C["**rb_contact_edges + coloração** (GraphColorRounds)\nPares em contato coloridos: dois da mesma cor\nnunca tocam o mesmo corpo"]
    D["**rb_build_lcp**\nUma linha por contato: os corpos, os pontos presos,\na aproximação, a partida a quente, o atrito do par"]
    subgraph sub ["Subpasso (S vezes)"]
        V["**Velocidade**\ngravidade, campos, giroscópico implícito,\namortecimento do material"]
        J["**Molas e juntas**\nmolas por invocação; juntas cor a cor\ncarga das juntas que quebram"]
        W["**Partida a quente**"]
        S["**Contatos**\ncor a cor, com a correção de penetração;\na cor de sobra por Jacobi com divisão de massa"]
        X["**Posição anda**"]
        RL["**Relaxamento**\nos contatos de novo, sem a correção"]
        V --> J --> W --> S --> X --> RL
    end
    E["**Fim do passo**\nrestituição; impulsos gravados (partida a quente)"]
    T["**Tempo de impacto** do corpo rápido"]
    I["**Ilhas e sono**\nrotulagem por componente conexo (component_label)"]
    F["**Fechamento**\ncorte no impacto, sono da ilha, mudança de bloco,\npose publicada no Transform"]
    A --> B --> C --> D --> sub --> E --> T --> I --> F
```

---

## 2. O corpo

| Campo        | Significado                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------------- |
| `pos`        | centro de massa (local ao bloco do corpo, spec 044); `w` = $m^{-1}$ (0 = parado, cinemático ou estático) |
| `rot`        | quatérnio, nos eixos principais de inércia                                                      |
| `vel`, `omega` | velocidade linear e angular                                                                    |
| `I_inv`      | a inversa da inércia, diagonal nos eixos principais                                             |
| `mat_props`  | restituição, atrito dinâmico, amortecimento linear e angular (do material, por segundo)         |
| `body_record`| o registro do corpo (o sono pelo canal `BodySleep`, o pedido do autor, o cinemático)            |

Com `material`, a massa sai da densidade vezes o volume das formas; o centro de massa e a inércia saem da composição das
formas, no referencial principal (spec 045, T064–T065: esfera, caixa, cápsula e um haltere composto conferidos a 9
algarismos contra a referência analítica). A massa à mão continua valendo.

---

## 3. A velocidade do subpasso

Nos corpos dinâmicos acordados: a gravidade; os campos de força no centro de massa (sem torque); o termo giroscópico
implícito (um passo de Newton de $\mathbf{I}(\boldsymbol{\omega}_2 - \boldsymbol{\omega}_1) + h\,\boldsymbol{\omega}_2 \times \mathbf{I}\boldsymbol{\omega}_2 = 0$:
o explícito ganha energia com o giro fora de um eixo principal); e o amortecimento do material, um só, exponencial:

$$
\mathbf{v} \leftarrow \mathbf{v}\,e^{-k_\text{lin}\,h}, \qquad \boldsymbol{\omega} \leftarrow \boldsymbol{\omega}\,e^{-k_\text{ang}\,h}
$$

O corpo cinemático (`moveTo`) anda com a velocidade que leva a pose ao alvo no tempo que falta do quadro, com massa
zero no solve; nos contatos ele é sempre o lado B, com a velocidade dele no par.

---

## 4. Os contatos

### 4.1 A montagem (`rb_build_lcp`)

Uma vez por passo, por contato da fase estreita: os dois corpos, o ponto do contato preso a cada um (no referencial do
corpo), a velocidade de aproximação antes do solve (para a restituição) e o impulso do passo anterior (partida a
quente, pela série no canal temporal). O atrito e a restituição do par saem dos dois materiais pela regra de combinação
(`material_combine`; spec 045): por padrão a média geométrica no atrito e o maior na restituição. O atrito é do par, não
do ponto (spec 046, R13): resolvido no centro dos pontos do contato, nas duas tangentes, mais a torção em volta da
normal.

### 4.2 A restrição mole

A penetração é desfeita por uma mola amortecida (`contact_hertz`, `contact_damping`) integrada de forma implícita no
subpasso: a velocidade pedida é `bias_rate · s` (s a separação), com o impulso escalado para que a mola não devolva
mais energia do que recebeu. Com folga, o viés $s/h$ deixa as formas se aproximarem só até se tocarem. A correção de
penetração não entra na velocidade que o corpo leva para o passo seguinte (o relaxamento roda sem ela, depois de a
posição andar): nenhum estabilizador cria energia.

Por ponto:

$$
\Delta\lambda_n = -m_\text{eff}\,(v_n + \text{viés}), \qquad \lambda_n \leftarrow \max(\lambda_n + \Delta\lambda_n,\ 0)
$$

e o atrito no cone de Coulomb isotrópico: enquanto o impulso que prende cabe em $\mu_s\lambda_n$, o contato prende;
senão escorrega, com $\mu_d\lambda_n$.

### 4.3 A ordem por cores

Os pares em contato são coloridos na GPU por quadro (`GraphColorRounds`, sobre as arestas de `rb_contact_edges.wgsl`):
dois pares da mesma cor nunca tocam o mesmo corpo. O solve roda cor a cor, e cada par resolve os contatos dele em
sequência (Gauss-Seidel por cores). Os pares que não acharam cor (a cor de sobra) seguem por Jacobi com divisão de
massa: cada contato resolve sobre cópias dos corpos com massa $m/n_i$, e os impulsos somam em ponto fixo.

### 4.4 Restituição e tempo de impacto

A restituição é aplicada ao fim do passo, pela velocidade de aproximação de antes do solve, acima do limiar de
velocidade. O corpo rápido tem o caminho do passo conferido por avanço conservador nos pares da fase estreita e contra
as superfícies; o fechamento corta o passo dele no toque.

---

## 5. Molas e juntas

`SpringConstraint` e `JointConstraint` entram na velocidade antes dos contatos de cada subpasso:

- **Mola**: $\mathbf{F} = -k(|\mathbf{d}| - L_0)\hat{\mathbf{d}} - c\,(\mathbf{v}_\text{rel}\cdot\hat{\mathbf{d}})\hat{\mathbf{d}}$
  nos pontos de fixação, uma invocação por mola (os impulsos somam em ponto fixo).
- **Junta**: a restrição de velocidade no ponto ($\mathbf{v}_B + \boldsymbol{\omega}_B \times \mathbf{r}_B - \mathbf{v}_A - \boldsymbol{\omega}_A \times \mathbf{r}_A = -\beta C/\Delta t$),
  pela massa efetiva 3 × 3 dos dois corpos; a dobradiça e a fixa somam a restrição angular; a deslizante solta o ponto
  ao longo do eixo e trava a rotação. No eixo livre, os limites e o motor. As juntas são coloridas como os contatos e
  resolvidas cor a cor, uma invocação por junta; as de sobra, em sequência. O erro de posição se reparte pelos
  subpassos do passo.

### 5.1 Juntas que quebram (spec 045, T092)

Com `breakForce` (N) ou `breakTorque` (N·m), a junta soma os impulsos linear e angular das passadas de cada subpasso
(`load`, zerado no primeiro); quando o impulso passa do limite vezes a duração do subpasso, a junta quebra (`broken`):
sai do solve, das ilhas e da tabela de pares sem colisão, e os dois corpos voltam a colidir. O rígido que parte é a
composição pré-partida: os pedaços soldados por juntas fixas que quebram. Caso `rigido` do smoke `mechanics`: a caixa
pendurada pela junta forte fica; a da junta fraca cai.

### 5.2 O corpo articulado (spec 045, T062, T095)

`ArticulatedBody` declara os elos (corpos rígidos) e as juntas entre eles como um conjunto. Ao entrar na cena, ele
insere os elos, cada um na sua entidade, e depois as juntas; ao sair, as tira na ordem inversa. As juntas do conjunto
são resolvidas por cores como as outras e ligam os elos numa ilha: o conjunto dorme e acorda inteiro (um elo tocado
acorda todos), `wake()`/`sleep()` valem para o conjunto, e `ArticulatedBody.energyOf` soma as séries de energia dos
elos. Uma junta que quebra separa o conjunto. Caso `articulado` do `mechanics`: o boneco em pé tomba sem as juntas
abrirem (1,8 cm no pior; limite 3 cm) e sem a energia do conjunto subir.

---

## 6. Ilhas e sono

As ilhas são os componentes conexos do grafo dos corpos ligados por contato, por junta ou por mola. A rotulagem é a
conta comum `component_label.wgsl` (spec 046, R12; a mesma dos pedaços dos corpos moles que partem, spec 045): cada
nó fica com o menor índice do componente dele, por rodadas com orçamento — em cada rodada, cada ligação dá às duas
pontas o menor dos rótulos delas, e cada nó salta para o rótulo do nó que o rótulo dele aponta. As leituras são de uma
cópia feita antes de cada metade da rodada: o resultado não depende da ordem das invocações.

O sono é decidido pela ilha a cada passo, não pelo estágio do sono uma vez por quadro (a trajetória não depende da taxa
de quadros): o corpo parado — abaixo de 5 cm/s e de 0,25 rad/s, o limiar dos corpos de partículas — e apoiado soma o
tempo parado; com 0,5 s, a ilha inteira dorme se todos dormem; um corpo acordado acorda a ilha. O pedido do autor
(`wake()`/`sleep()`, `BodySleepControl`) zera o tempo ou o leva ao do sono. O estágio do sono (`BodySleepFlow`) copia o
estado para o canal `BodySleep`, a mesma marca de todo corpo. A edição do material ainda não chega ao rígido (C22).

---

## 7. A pose

A posição anda a cada subpasso com a velocidade que saiu das restrições. No fechamento, o corpo que passa de bloco
(spec 044) muda de bloco, e a pose é publicada direto no pool `Transform` (o estágio é dono dele): mexer no `Transform`
de um corpo dinâmico é ignorado com aviso; o corpo cinemático é movido por `moveTo`.

---

## 8. Opções

| Opção                | Onde        | Padrão | Efeito                                                         |
| -------------------- | ----------- | ------ | -------------------------------------------------------------- |
| `substeps`           | `LCPFlow`   | 4      | subpassos de solve por passo                                   |
| `solveIters`         | `LCPFlow`   | 1      | iterações dos contatos por subpasso, com a correção            |
| `relaxIters`         | `LCPFlow`   | 1      | iterações de relaxamento por subpasso, sem a correção          |
| `maxContactsPerBody` | `LCPFlow`   | 32     | capacidade da lista de contatos (o excesso é contado e avisado)|
| `maxPairsPerBody`    | `LCPFlow`   | 64     | capacidade dos pares candidatos por corpo e forma              |
| `material`           | `RigidBody` | —      | densidade, atrito, restituição, rolamento, amortecimentos      |
| `breakForce`, `breakTorque` | `JointConstraint` | nunca quebra | os limites de ruptura da junta                 |

Medido: a pilha de 10 caixas por 60 s não ganha energia (0,0154 % no máximo; limite 0,1 %) e a de baixo entra 0,17 mm
no chão (SC-003 da spec 045).
