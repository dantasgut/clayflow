# Pesquisa: as partículas num molde só (047)

Data: 2026-12-11. Fonte: leitura do código (com arquivo e linha). Nada foi medido ainda; o que depende de medida está
marcado.

## Estado de partida (fatos do código)

**Emissor** (`EmitterFlow`): registro próprio (`ComputeParticle`), em buffer da entidade (não é pool). Anel por taxa
em ponto fixo; o nascimento grava sobre o que estiver no slot — **o anel cheio sobrescreve partículas vivas em
silêncio**. Formas: ponto, esfera, cone. O ponto de extensão `emit` devolve posição, velocidade, vida e cor; **a cor é
guardada e nunca desenhada** (o desenho usa a cor do material). Forças: gravidade e os campos. Colisão: restituição
fixa 0,3, sem morte, grude, evento nem reação. Desenho pelo `ForwardFlow` como uma nuvem de pontos inteira, sem
recorte por partícula.

**Secundárias** (`DiffuseFlow`): outro registro, outro anel (também sobrescreve em silêncio), a própria grade de
vizinhos sobre o pool do fluido, lê o pool inteiro do esquema (não só o corpo de origem), não usa os campos de força.

**Pools**: o corpo de partículas é uma faixa contígua; o conjunto de vivos é mantido pela CPU; entrar e sair é por
corpo inteiro. **Não há nascimento na GPU dentro de um pool de fluido.** O que existe é a convenção de "retirada"
(a partícula posta a y = −10⁷) e a volta dela como gota pelo campo dos fluidos. Não há compactação.

**Atributos**: os esquemas são fixos; não há atributo do autor por partícula. Pools paralelos no mesmo slot existem
(o trabalho dos fluidos) e servem de molde.

**Interação entre pares**: fixa nos programas do SPH, do PBF e do contato entre partículas. Não há ponto de extensão.

**Ligações**: distância (XPBD), só dentro do mesmo pool. Não há ângulo nem torção, nem lista de exclusões.

**Integração**: Euler simplético (SPH, emissor), por posição (PBF, XPBD, FEM), MLS-MPM. Não há Verlet de velocidade,
controle de temperatura nem temperatura por partícula. Fluidos e emissores não têm medida de energia.

**Desenho**: esfera impostora iluminada, com sombra e presença na estrutura de raios (`ParticleFlow`, com recorte por
partícula pela vista e pela oclusão, desenho indireto). **Não há mistura por transparência, ordenação, malha
instanciada por partícula, rastro, nem cor ou tamanho por partícula.** `RadixSort` existe.

**Volumes**: `FogVolume` aceita grade de densidade; o comentário prevê que um estágio a escreva na GPU, mas nenhum
escreve. A névoa é iluminada por todas as luzes com sombra, tem emissão por volume e faz sombra nas superfícies. O
campo dos fluidos deposita densidade em tijolos de 8³ por soma atômica em ponto fixo — para a superfície, não para a
névoa.

**Emissão de luz**: as superfícies com material emissivo são amostradas a cada quadro (1 024 pontos) e iluminam a
cena sem luz declarada — mas só triângulos. As esferas das partículas entram na estrutura de raios sem a marca de
emissor.

**Pontos de extensão existentes**: `emit`, `field`, `surface`, `displacement`, `space`, `transform`, `camera`,
`material`, `fog_density`, os três das nuvens. O mecanismo (registro por forma de parâmetros, composição, troca do
módulo) serve a pontos novos sem mudança.

## Decisões

### R1 — O molde: um corpo de partículas com partes declaradas

**Decisão**: todo sistema de partículas é um `ParticleBody` num pool (como os fluidos já são),
mais partes declaradas como Resources na mesma entidade ou referidas por ela:

| Parte     | O que é                                            | Peça usada                                                 |
| --------- | -------------------------------------------------- | ---------------------------------------------------------- |
| atributos | os do solver mais os do autor                      | pool paralelo no mesmo slot                                |
| vida      | idade, duração, semente, marcas                    | pool paralelo `ParticleLife`                               |
| fontes    | como e de onde nascem                              | `ParticleSource` (o emissor generalizado) e o ponto `emit` |
| forças    | gravidade e campos                                 | `ForceField` e o ponto `field`                             |
| interação | entre pares, ligações                              | ponto novo `pair_force`; pools de ligação                  |
| colisão   | geometria da 046; resposta pelo material da 045    | fase de contato                                            |
| evolução  | atributos em função da idade e de outros atributos | ponto novo `particle_update`                               |
| morte     | idade, região, colisão, condição                   | marcas de `ParticleLife`; ponto `particle_update`          |
| desenho   | ponto, cartão, malha, rastro, superfície, volume   | materiais e `ParticleFlow`                                 |

O solver é escolhido pelo esquema do pool, como hoje. `ComputeParticle` e `DiffuseParticle` passam a esquemas de
`ParticleBody` em pool; o emissor e as secundárias deixam de ter buffer próprio.

**Por quê**: é o que os fluidos já são; o emissor e as secundárias são os casos fora do molde. Os corpos moles ficam
fora dele (são corpos da 045: a discretização de um corpo contínuo, sem pontos que nascem e morrem; decisão do usuário,
2026-12-13) e reusam a infraestrutura de pontos — os pools com faixas, o conjunto de vivos, a grade, a colisão.

### R2 — Vida e nascimento na GPU dentro de qualquer pool

**Decisão**: o corpo reserva a sua capacidade (a faixa do pool) e a GPU decide quem está vivo dentro dela:
`ParticleLife` por partícula (idade, duração, marcas: viva, retirada). O conjunto de vivos da CPU continua marcando a
faixa; dentro da faixa vale a marca da GPU, lida pelo mesmo teste (`pool_live` passa a compor as duas). A convenção
"y = −10⁷" dos fluidos sai e vira a marca.

O anel declara a política quando enche: `'oldest'` (substitui a mais velha, como hoje, mas declarado e contado) ou
`'wait'` (não nasce; conta o que não nasceu). Nada em silêncio.

Uma fonte pode apontar para qualquer corpo de partículas: a partícula nasce com os atributos do solver daquele pool
(a torneira que emite fluido).

**A medir**: o custo da marca a mais no teste de vida; a compactação de vivos para o disparo quando a ocupação é
baixa (com `Compaction`, que existe).

### R3 — Atributos do autor

**Decisão**: o autor declara um esquema de atributos; ele vira um pool paralelo no slot da partícula. As funções do
autor (`emit`, `particle_update`, `pair_force`, o material do desenho) recebem o registro por um leitor gerado, como
os registros de parâmetros dos pontos de extensão de hoje. Atributos prontos: cor, tamanho, rotação, temperatura,
carga, espécie.

### R4 — Um estágio para as partículas sem interação entre si

**Decisão**: `EmitterFlow` torna-se o estágio das partículas de efeito (nascer, forças, evoluir, colidir, morrer),
para qualquer pool desse tipo. As secundárias do fluido viram uma fonte ("nasce do fluido pelos potenciais", lendo a
grade do solver do fluido pela 046) mais uma função de evolução por tipo (espuma, borrifo, bolha), e passam a usar os
campos de força.

### R5 — Fontes

**Decisão**: formas de emissão novas no molde de `EmitterShape`: caixa, superfície de malha (triângulo sorteado por
área, com a tabela acumulada gravada na criação), volume, outra partícula (subemissor: a fonte lê o pool de origem),
evento de colisão (a colisão grava pedidos de nascimento num buffer com alocação atômica; a fonte os consome no passo
seguinte). Rajada: uma quantidade num instante, pelo mesmo relógio do anel.

### R6 — Colisão com efeito

**Decisão**: a geometria vem da 046; o material (045) dá restituição e atrito. O comportamento por sistema: quicar,
grudar (fica presa ao dono pelo contato persistente), morrer, e gerar evento (R5). A restituição fixa 0,3 sai.

### R7 — Desenho

**Decisão**, tudo como materiais e estágios no molde de `ParticleFlow` (que já recorta e desenha indireto):

- **cor, tamanho e rotação por partícula**, lidos dos atributos (a cor do emissor passa a ser desenhada);
- **cartão voltado à câmera** com textura ou grafo de material;
- **transparência**: mistura com ordenação de trás para a frente por `RadixSort` sobre a lista já recortada, com
  orçamento; acima do orçamento, mistura ponderada independente de ordem (a medir contra a ordenada);
- **malha instanciada**: a lista recortada como lista de instâncias do desenho por lotes;
- **rastro**: histórico de posições por partícula no canal temporal, desenhado como fita;
- **superfície contínua**: a 017, como hoje;
- **volume**: R9.

A luz e a sombra são as da cena em todos.

### R8 — Partículas que emitem luz e calor

**Decisão**: a esfera da partícula entra na estrutura de raios com a marca de emissor, e a amostragem dos emissores
passa a aceitar esferas além de triângulos (o orçamento de pontos é o mesmo). A intensidade vem do atributo de
emissão ou da temperatura (corpo negro). O calor: a temperatura é atributo; a troca entre vizinhos é uma interação
entre pares (R10).

Isto toca o estágio de iluminação num ponto só (o amostrador de emissores); a estrutura de raios continua da
iluminação.

**A medir**: o custo com mil e com cem mil partículas emissoras; o ruído da luz com muitos emissores pequenos.

### R9 — A ponte entre partículas e volumes

**Decisão**: um estágio de depósito grava na grade de um `FogVolume` a soma das grandezas das partículas (densidade;
temperatura e cor ponderadas), por soma atômica em ponto fixo, como o campo dos fluidos faz. É o escritor na GPU que
o `FogVolume` já prevê. O sentido inverso: um campo de força e uma fonte que leem a grade do volume. A névoa ganha
emissão por célula (hoje é por volume) para o fogo. As nuvens do céu (041) não mudam.

### R10 — Interação entre pares por espécie

**Decisão**: um estágio novo, `PairFlow`, no molde dos solvers: grade de pontos da 046 com o raio de corte, forças
entre pares pelo ponto de extensão `pair_force` (recebe as duas espécies, a distância, os atributos; devolve força e
energia), integração por Verlet de velocidade. Prontas: repulsão e atração de curto alcance (Lennard-Jones) e força
elétrica. Tabela de parâmetros por par de espécies num pool. Limites periódicos como opção do domínio.

### R11 — Ligações

**Decisão**: pools de ligação no molde de `DistanceConstraint`: distância, ângulo (3 partículas), torção (4). Duas
formas de uso: como força (potencial harmônico e periódico, para a dinâmica molecular) e como restrição rígida (pelo
XPBD, para ligações que não vibram). A lista de exclusões (pares ligados que não interagem pelo par) é derivada das
ligações na criação. Coloração pelo `GraphColorer`.

### R12 — Longo alcance

**Decisão**: a parte longa da força elétrica é somada por árvore (os distantes agrupados por nó, com o erro
controlado pelo ângulo de abertura), sobre a árvore de volumes da 046 construída sobre as partículas. Em domínio
periódico, soma de Ewald em malha.

**Por quê**: a árvore reusa uma peça da 046 e vale em domínio aberto, que é o caso das cenas do motor. A malha pede
transformada de Fourier na GPU, que o motor ainda não tem (entra com a água 029).

**A medir**: o erro contra a soma direta em 64 bits; o custo por partícula. Se a transformada da 029 chegar antes, o
caso periódico a usa; senão, o caso periódico fica com a árvore sobre as imagens vizinhas e o erro publicado.

### R13 — Temperatura e energia

**Decisão**: termostato de Langevin no passo de Verlet (o esquema BAOAB), com a temperatura alvo do sistema; sem
termostato, a energia se conserva. A medida (cinética, potencial, temperatura) sai pela mesma série de energia da 045.

### R14 — Gás, fumaça e fogo

**Decisão**: um estágio novo de gás em grade (velocidade, densidade, temperatura; advecção, empuxo, confinamento de
vórtices, projeção de pressão com orçamento de iterações; obstáculos pela distância da 046), sobre tijolos esparsos
como os do campo dos fluidos. As partículas são as fontes (depositam densidade e calor) e os traçadores (são levadas
pela velocidade da grade, por um campo de força). A imagem é a grade no `FogVolume` (R9), com emissão pela
temperatura.

**Alternativa a medir**: o método de rede (LBM) que o legado planejava — local e simples na GPU, mas com mais memória
por célula e passo preso à velocidade do som.

### R15 — Orbitais

**Decisão**: um ponto de extensão `density_field` (posição e tempo → amplitude complexa). Pronto: as funções do átomo
de hidrogênio (n, l, m) em WGSL. Três saídas do mesmo campo:

- **partículas**: cada partícula é um caminhante de Metropolis que amostra |ψ|²; a fase vai para um atributo (cor).
  Com o campo mudando no tempo, os caminhantes o seguem;
- **volume**: o campo direto na névoa, pelo ponto `fog_density` que já existe;
- **superfície de nível**: pelo caminho da superfície contínua.

**A medir**: passos de Metropolis por quadro para a distribuição radial dentro do limiar.

### R16 — O que fica fora, e onde

Tabelas de campos de força, leitura de arquivos de moléculas: aplicação. Reações químicas: fora. Resolver a equação
de onda: fora. O solver da água e as dinâmicas da água: 036 e 040.
