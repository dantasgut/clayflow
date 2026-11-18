# ADR 0001 — Pedidos do MorphSociety: o que entra no motor e por qual peça da arquitetura

- **Data**: 2026-11-17
- **Estado**: aceita (análise); cada item vira spec própria na ordem da seção "Ordem"
- **Base avaliada**: `develop` em `2fd2429e` (034, 037, 038, 039 e 041 parte 1)
- **Fonte**: "Pedidos do MorphSociety ao Clay Engine" (2026-10-17, atualizado em 2026-11-17), sete pedidos

## Contexto

O MorphSociety (mundo aberto planetário, construção peça por peça, milhares de aldeões) pediu sete capacidades ao
motor. O clayflow é motor, não jogo: só entra o que é capacidade geral, útil a qualquer cena; a semântica do jogo
(rede, autoridade, IA, culturas, portas, escadas) fica no jogo.

Toda capacidade nova segue a arquitetura vigente, sem estrutura paralela:

- **Resource + evento + Flow**; sem helpers; sem `core.create` em Flow; C3/C4 só pela C2.
- **Nada na CPU**: dado gerado, convertido ou montado por kernel; a CPU é protocolo de alocação, despacho e coleta.
- **Estado entre quadros só pelo canal temporal da 037**.
- **Peças estruturais da 034**: a **arena de pools** da C2 (T060i), as **páginas** (séries por páginas T060a/b,
  texturas virtuais T060c), o **atlas** (voxels do campo dos fluidos, páginas das texturas virtuais) e o **desenho
  conduzido pela GPU** (T060d: descarte e lista de desenhos indiretos na GPU em todos os passes).
- **Adaptativo pelo adaptador** (`PlatformAdapter`); nada por Chrome, Deno, Metal ou fornecedor.
- Laço de GPU com orçamento total constante; produção não importa `reference/`; critérios contra referência f64.

Atlas, arena e páginas são usados **quando fizerem sentido** para o caso, não por obrigação: a spec avalia essas
peças primeiro e, onde não cabem, escreve o porquê — sem criar estrutura paralela equivalente a elas.

## Correções ao documento de pedidos

- O documento diz que só restam tarefas abertas da 041 e que a 011 está fechada. A conferência de 2026-11-17
  (`bugfix/reconciliar-011-038`, `514bac38`) mostra **16 abertas na 011** (biblioteca de materiais US5, comparação
  com o Three.js US6, T079 e documentação) e **17 na 038** (Deno no motor, retirada do gravador antigo, guias).
- O pedido 7 sobrepõe-se à biblioteca de materiais da 011 (US5): planejados juntos.

## Decisão, pedido por pedido

### 1. Alocação e liberação em lote — atendido; entra só a compactação automática

- Já atendido pelo Resource com `count: N` em pool (008), dados por instância no mesmo slot, arena de pools,
  envio por faixa suja e leitura em lote da C2.
- **Entra**: compactação disparada por evento quando a fragmentação do pool passa de um limiar, pelo kernel
  `Compaction` (005) na GPU, com a tabela de remapeamento na própria GPU, sem leitura de volta.
- **Não entra**: `insertMany`/`removeMany` e liberação adiada até `frameRetired` (desnecessária: `writeBuffer` segue a
  ordem das submissões).

### 2. Carga dinâmica por região — entra, ajustada

| Fica (geral)                                                                  | Peça da arquitetura                                                     |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Região como unidade de vida (carregar/descarregar em lote, prioridade)        | Resource da região; residência por **páginas** (pedidos por evento)     |
| Dados das peças da região                                                     | Pools na **arena** da C2; faixas contíguas por região                   |
| Níveis por região: só desenhada / desenhada e simulada                        | Ativação de Flows por região (estado, sem recarga); descarte pela T060d |
| Orçamento por quadro (bytes enviados, pipelines compilados) e fila priorizada | C2 (envio) e compilação assíncrona já existente                         |
| Eventos `regionQueued` / `regionReady` / `regionUnloaded`                     | Eventos do motor, como a prontidão da 034                               |
| Geração por semente na GPU (terreno, vegetação, detalhe)                      | Kernels e grafos de nós escrevendo nas páginas/atlas                    |

- **Sai**: montagem de malhas e pacotes em workers da CPU (contra "nada na CPU"). A fonte dos dados é da aplicação,
  pedida por evento — como as páginas das texturas virtuais.
- **Muda**: o "orçamento de VRAM" é a contabilidade do que o motor aloca (o WebGPU não informa a memória ocupada);
  KTX2/Basis por transcodificação na GPU ou pelo formato comprimido nativo quando o adaptador oferece.

### 3. Consultas na GPU com resposta assíncrona — entra quase toda

- **Fica**: `raycast`, `shapecast`, `overlap`, `nearest` e `pick` como serviço em lote sobre a BVH da 033 e a grade de
  vizinhos (007); camadas de colisão; resultado que alimenta outro Flow sem voltar à CPU; leitura de volta por rodízio
  de buffers, sem esperar dentro do quadro.
- **Peças**: pedidos e resultados em pools da **arena**; leitura em lote da C2 (`resources.read`/`readAll`); `RayWave`
  (039) para os raios.
- **Fica como física geral**: controlador de personagem (degraus, rampas) sobre os colisores.
- **Muda**: navegação = grade de custo gerada dos colisores por camada + kernel de campo de fluxo/caminho na GPU; o
  custo de cada tipo e "portas como passagens" são parâmetros do jogo.

### 4. Origem de referência móvel — entra, com outra técnica

- **Decisão**: desenho e simulação **relativos à câmera**, com a posição em duas partes (bloco inteiro + posição local
  em float32), composta na GPU pela diferença exata de blocos — em vez de deslocar a origem de tempos em tempos. Não há
  salto de origem, logo nada a reprojetar (históricos, sondas, física).
- **Peças**: o bloco nos pools do `Transform`; a composição no `TransformFlow`; a BVH e as consultas no mesmo
  referencial relativo.
- **Entra também**: profundidade invertida (`depth32float`, comparação `greater`).
- Coerente com a visão de mundos matemáticos: um planeta é um espaço curvo com cartas locais.

### 5. Ordem do quadro por dependências — entra primeiro (dívida da constituição)

- A constituição (Princípio IV) exige ordem por dependência declarada; o motor ainda usa `PHASE_ORDER` fixo com
  prioridade, e cada spec encaixa mais estágios por prioridade.
- **Fica**: cada Flow declara o que lê e escreve; a C2 monta o grafo acíclico e ordena por ele (ciclo = erro nomeando
  os Flows); fases viram rótulos; reaproveitamento da memória de alvos temporários; estágios ligados/desligados por
  quadro; subgrafo por câmera/alvo; exportação do grafo com tempos por nó.
- **Peças**: as declarações que os Flows já fazem (slots, recursos, `ctx.produced`, `GPUDescriptor.history`).

### 6. Execução sem tela — entra o núcleo geral

- **Fica**: a GPU injetável pelo adaptador de plataforma (Node com Dawn, além de web e Deno); perfil de Flows (só
  simulação); vários mundos num dispositivo; `snapshot`/`restore` do estado (pools da arena e séries); determinismo na
  mesma máquina, **opcional por Flow** (atômicos em ponto fixo, ordem estável têm custo).
- **Sai**: o critério de 16 mundos a 100× o tempo real com 2 000 entidades (dimensionado para o treino da IA do jogo);
  o motor mede o ganho do passo em lote.

### 7. Imagem como nó do grafo de materiais — entra, junto da 011

- **Fica**: amostragem triplanar e estocástica, variantes por camada, canais lineares (normal, altura, rugosidade),
  imagem declarada como recurso do grafo, bake do grafo em compute e uma só altura para deslocamento e normal.
- **Peças**: o nó `image.virtual` (034) e as **páginas** das texturas virtuais; o bake escreve direto nas páginas do
  **atlas**; os raios leem os mapas assados (resolve a H6).
- Planejado com a biblioteca de materiais da 011 (US5) como uma spec de materiais.

### 8. Colisão para qualquer forma — entra antes do pedido 3 (achado da análise, 2026-11-17)

As consultas (pedido 3) e o controlador de personagem dependem das mesmas formas que a física. Hoje (`develop`
`2fd2429e`): corpo rígido só esfera ou caixa, por amostragem do centro ou dos 8 cantos contra o SDF do colisor; o
`MeshCollider` não gera contato (`rb_narrowphase_mesh_main` vazio); caixa × caixa sem aresta × aresta e testada num
sentido; sem CCD para rígidos; acoplamento de uma via (P7); grafo de nós, `set.displace` e morfologia sem colisor;
nenhum oráculo de contato em `reference/`.

- **Decisão**: spec própria antes do pedido 3. Forma como campo de distância vindo do grafo de nós (convexo, não
  convexo, paramétrica, deslocada e morfologia por uma peça); convexos por algoritmo exato; malha pela BVH da 033;
  CCD; duas vias entre solvers; referência f64 com casos analíticos (quique, plano inclinado `tan θ = μ`, rolamento,
  energia no choque).
- **Peças**: pools de formas e contatos na arena; BVH da 033 para malhas; páginas só onde o campo é grande (terreno).
- **Contato comum a todos os solvers e conservação (o usuário, 2026-11-18: "não sei se existe conservação de momento
  linear e angular, tudo era configurado por corpos moles e rígidos, além de flows para trabalhar os solvers")**: a
  geração de contatos vira um Flow próprio, independente do tipo de corpo (cada corpo declara a forma); um recurso de
  contatos comum, lido por todos os solvers (LCP, XPBD, FEM, MPM, SPH/PBF), cada um devolvendo o impulso — duas vias,
  ação e reação. Critérios medidos contra a f64: momento linear e angular totais antes e depois do choque (rígido ×
  rígido sem gravidade nem atrito; rígido × fluido, tecido e MPM), energia no choque elástico, momento angular do corpo
  livre; o que se dissipa de propósito (atrito, amortecimento, restituição < 1) bate com a perda prevista. Um só
  amortecimento; a correção de penetração só mexe em posição, sem virar velocidade.
- **À parte, como correção imediata**: o tensor de inércia inverso, no referencial do corpo, é aplicado a vetores do
  mundo sem rotação (`rb_solve_lcp.wgsl`, `xpbd.wgsl`, `rb_predict.wgsl`) — exato só para esfera e cubo.

### Otimizações citadas no documento — entram como dívida geral

`instances/100k` (0,35 → 0,68 ms), `surfaces/wave-uniform` (0,45 → 1,35 ms) e a água a 64 mil partículas com p95
acima do vsync (H3): regressões de qualquer cena, numa spec curta.

## Fora do motor

Rede, servidor, autoridade, sincronização entre jogadores, IA, semântica das peças (portas, escadas, culturas e eras) e
critérios dimensionados para o treino da IA.

## Ordem

Depois da 041 e da volta às abertas da 011 e da 038:

1. **5** (ordem do quadro) e **4** (relativo à câmera + profundidade invertida) — núcleo; adiar aumenta o retrabalho.
2. **7** com a biblioteca de materiais da 011.
3. **8** (colisão para qualquer forma), depois **3** (consultas) e **6** (sem tela), estes em paralelo.
4. **2** (regiões), a maior, depois do 4.
5. As três regressões de desempenho, como spec curta logo depois da 041.

## Consequências

- Cada item vira spec própria (`/speckit-specify`), cujo plano diz qual peça da arquitetura usa (arena, páginas,
  atlas, desenho conduzido pela GPU, canal temporal) e justifica qualquer peça nova.
- O documento de pedidos do MorphSociety deve ser corrigido quanto às tarefas abertas da 011 e da 038.
