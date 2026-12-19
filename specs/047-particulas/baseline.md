# Medidas da 047

## Método

O tempo de GPU de cada estágio pelo perfil por passe (`profiling: 'passes'`), em `gpuFrameTimed.flowsMs`: a soma dos
passes que o estágio grava, a mediana de 90 quadros estáveis (depois de 30 de aquecimento), publicado em ms e como
fração do quadro de 60 Hz (16,67 ms). Apple M4, Chrome sem cabeça, uma medida por vez (um agente de GPU).

Cuidados aprendidos na 045 (C31):

- o PBF grava o solve inteiro dentro do passe da busca de vizinhos (`NS.scatter`), com marcas internas sem tempo
  próprio: a medida vale pelo estágio (`PBFFlow`), não pelo nome do passe;
- a comparação entre duas árvores pede a mesma cena com o fluido longe dos lados máximos do domínio (a partida da 045
  não segurava o fluido ali; C30), e rodadas alternadas na mesma hora (a GPU carregada por horas mede mais alto).

As cenas ficam no smoke `particleCost` (o caso de cada estágio), pelo caminho de autoria.

## T002 — a partida (2026-12-14, `9f10e4fe`)

Os smokes `particles`, `fluidBehavior`, `coupling` e `energy` passam (os dois primeiros rodados na partida; os outros
na bateria de fechamento da 045, sobre o mesmo código). O tempo dos estágios (`particleCost`):

| Estágio       | Cena                                         | Tempo de GPU | Fração do quadro de 60 Hz |
| ------------- | -------------------------------------------- | ------------ | ------------------------- |
| `EmitterFlow` | 100 000 partículas vivas (cone, taxa × vida) | 0,146 ms     | 0,87 %                    |
| `DiffuseFlow` | as secundárias da represa de PBF de 27 000   | 1,587 ms     | 9,52 %                    |
| `PBFFlow`     | a mesma represa (com as secundárias)         | 2,110 ms     | 12,66 %                   |
| `SPHFlow`     | a represa de 64 000 partículas (5 cm)        | 6,243 ms     | 37,46 %                   |
| `PBFFlow`     | a represa de 64 000 partículas (5 cm)        | 4,010 ms     | 24,06 %                   |

## T013 — o custo da marca de vida (2026-12-14, `2f5d0558`)

A marca ficou só na colisão do SPH e do PBF (T004: nos outros programas, com uma função de campo do autor, dois deles
passavam de 10 buffers ligados). Duas rodadas do `particleCost` contra a partida: `SPHFlow` 5,803 e 6,213 ms (partida
6,243), `PBFFlow` 3,963 e 3,998 ms (partida 4,010) — dentro do ruído, abaixo de 2 % acima. Fica o pool paralelo.

## T014 — o disparo sobre a faixa contra a lista compactada (2026-12-14)

O passo das partículas de efeito (`EmitterFlow`) num sistema de 2²⁰ slots, a vida de 0,5 s e a taxa pela ocupação
(caso `ocupacao` do `particleCost`, sem colisão):

| Ocupação | Tempo de GPU | Fração do quadro de 60 Hz |
| -------- | ------------ | ------------------------- |
| 0 %      | 0,188 ms     | 1,13 %                    |
| 10 %     | 0,285 ms     | 1,71 %                    |
| 50 %     | 0,747 ms     | 4,48 %                    |
| 100 %    | 1,217 ms     | 7,30 %                    |

A compactação dos vivos lê a marca de cada slot da faixa — o trabalho que já é quase todo o custo do sistema vazio
(0,188 ms) — e ainda soma e escreve a lista; depois o passo roda sobre as vivas (com 50 %, 0,747 − 0,188 = 0,56 ms). Com
50 % de ocupação ela custaria ao menos 0,19 + 0,56 = 0,75 ms, sem ganhar do disparo inteiro: o critério não é atendido e
o disparo fica sobre a faixa.

## T039 — a ordenação das partículas transparentes e a mistura ponderada (2026-12-17)

A ordenação de trás para a frente (as chaves pela distância à câmera e o `RadixSort` da lista já recortada, seis
passadas de 24 bits, num passe de compute só) num sistema de material transparente cheio (caso `ordenacao` do
`particleCost`):

| Partículas | Chaves e ordenação | Fração do quadro de 60 Hz | O estágio inteiro |
| ---------- | ------------------ | ------------------------- | ----------------- |
| 100 000    | 0,957 ms           | 5,74 %                    | 2,147 ms          |
| 1 000 000  | 2,220 ms           | 13,32 %                   | 5,895 ms          |

A reta pelos dois pontos: 0,82 ms fixos (as passadas, mesmo com pouca coisa) mais 1,40 ns por partícula. Com cada
despacho no seu passe, os 100 mil custavam 1,19 ms; num passe só, 0,96 ms.

A mistura ponderada independente de ordem contra a ordenada, na mesma cena e câmera (caso `ponderada` do
`particleEffects`: dois cartões de opacidade 0,5 sobrepostos, a 0,4 m um do outro e a 3 m da câmera): a cor da
sobreposição difere 4,9 % (5,2 % com 4 amostras por pixel) — a ponderada dá a mesma cor de frente e de trás, a ordenada
deixa o da frente dominar. O limiar publicado no smoke é 10 %.

Decisão pelo critério da tarefa: a diferença fica dentro do limiar, então a ponderada serve de caminho acima do
orçamento; e o orçamento padrão (`PARTICLE_SORT_BUDGET`) é 1 048 576 partículas, cuja ordenação cabe no quadro (13 %).

## T046 — 1 milhão de partículas de efeito com colisão e desenho (2026-12-18, SC-003)

O caso `milhao` do `particleCost` (a medida de tempo dos estágios mora nesse smoke): um sistema de 1 000 000 de
partículas vivas (uma fonte em cone, a gravidade), com colisão contra um chão e desenho em sprites com o recorte pela
GPU, num canvas de 64 × 64.

| Estágio          | Tempo de GPU | Fração do quadro de 60 Hz |
| ---------------- | ------------ | ------------------------- |
| `ParticleFlow`   | 5,228 ms     | 31,37 %                   |
| `EmitterFlow`    | 1,402 ms     | 8,41 %                    |
| `PostFlow`       | 0,563 ms     | 3,38 %                    |
| `CameraFlow`     | 0,058 ms     | 0,35 %                    |
| `LightStateFlow` | 0,028 ms     | 0,17 %                    |
| `ForwardFlow`    | 0,027 ms     | 0,16 %                    |
| **Soma**         | **7,306 ms** | **43,84 %**               |

O critério (a soma dos estágios dentro do quadro de 60 Hz na máquina de referência) é atendido. A colisão medida é
contra um plano (dentro do `EmitterFlow`: 1,40 ms, contra 1,22 ms do mesmo passo sem colisão na T014); a cena com muitos
sólidos custa mais e não foi medida aqui.

## T063 — o passo do gás em grade contra o método de rede (2026-12-18, R14)

O caso `tempo` do `smoke`: a coluna de fumaça da cena do smoke (uma fonte quente de 512 partículas numa caixa de
2 × 3 × 2 m), 110 quadros medidos, a mediana de cada passe. Duas resoluções, com 12 iterações da pressão:

| Etapa                                             | 32 × 48 × 32 voxels (6,25 cm) | 64 × 96 × 64 voxels (3,13 cm) |
| ------------------------------------------------- | ----------------------------- | ----------------------------- |
| A tabela do passo e a vizinhança                  | 0,081 ms                      | 0,085 ms                      |
| A advecção (com o transporte conservativo)        | 0,667 ms                      | 1,396 ms                      |
| As forças (empuxo e confinamento de vórtices)     | 0,112 ms                      | 0,174 ms                      |
| Os obstáculos                                     | 0,079 ms                      | 0,092 ms                      |
| A pressão (divergência, 12 iterações, projeção)   | 0,792 ms                      | 1,197 ms                      |
| As medidas e a imagem (a grade da névoa)          | 0,098 ms                      | 0,114 ms                      |
| **O passo**                                       | **1,830 ms (11,0 %)**         | **3,057 ms (18,3 %)**         |
| O depósito das partículas (fora do passo)         | 0,113 ms                      | 0,247 ms                      |
| A divergência que sobra sobre a velocidade máxima | 0,012 %                       | 0,17 %                        |

Memória: 72,7 bytes por voxel da capacidade — as duas fatias do estado (6 valores cada: 48 bytes), as fontes (8), o
trabalho do passo (16) e, por bloco, a vizinhança e a tabela (0,7 por voxel).

O caminho até esses números, na resolução do smoke: 4,44 ms (26,7 % do quadro) na primeira medida, com 24 iterações;
1,64 ms depois de três mudanças — as medidas do passo com uma invocação por voxel reduzida no grupo (era uma por bloco
com um laço de 512), a advecção chegando aos blocos vizinhos pela vizinhança em vez de buscar na tabela a cada amostra,
e 12 iterações da pressão (com 24 a divergência que sobrava era 0,0005 % da velocidade: cem vezes abaixo do limiar).
Na grade maior, despachar os passes só sobre os blocos alocados (a contagem na GPU) levou de 4,31 para 3,04 ms.

O método de rede (LBM, D3Q19) na mesma cena, pela conta: 19 valores por célula em duas cópias, 152 bytes por célula
(76 com a troca no lugar), contra 72,7; e o passo preso à velocidade do som da rede — a velocidade do fluido tem de
ficar abaixo de ~0,1 célula por passo para o método valer, e a coluna do smoke anda a 2,4 m/s, 0,65 célula por quadro
na grade de 6,25 cm: seriam 7 passos da rede por quadro (13 na grade de 3,13 cm), cada um varrendo todas as células.

Decisão pelo critério da tarefa: o passo do gás em grade cabe em 25 % do quadro de 60 Hz na resolução do smoke
(11,0 %) com a divergência depois da projeção abaixo do limiar (0,1 % da velocidade máxima; mede 0,012 %). A grade
fica; o método de rede não foi escrito.

## T074 — as partículas que emitem luz: o custo e o ruído com mil e com cem mil (2026-12-18, R8)

O caso `tempo` do `embers`: o quarto escuro em 640 × 360, com a iluminação global na qualidade alta; as brasas numa
caixa de 1,2 × 0,6 × 1,2 m, com a mesma potência total nas duas quantidades (mil de 1 cm, cem mil de 1 mm). A mediana
dos passes em 120 quadros.

| Cena           | Iluminação global | Estrutura de raios | Luz do chão medida/exata | Cintilação entre quadros |
| -------------- | ----------------- | ------------------ | ------------------------ | ------------------------ |
| Sem brasas     | 3,637 ms          | 0,031 ms           | —                        | —                        |
| Mil brasas     | 4,992 ms          | 0,048 ms           | 0,994 (pior ponto 2,0 %) | 0,13 %                   |
| Cem mil brasas | 5,379 ms          | 0,140 ms           | 1,000 (pior ponto 1,0 %) | 0,13 %                   |

Ter emissores na cena custa 1,37 ms (o sorteio dos pontos e a luz deles em cada acerto: o mesmo que uma só superfície
emissora custa — o `emitter-cost` do `globalIllumination` mede 1,69 ms a 1280 × 720). Cem mil brasas custam 0,48 ms a
mais que mil: 2,9 % do quadro de 60 Hz.

A primeira medida, com os raios de quem junta luz acertando as esferas emissoras como qualquer superfície: cem mil
custavam 1,5 ms a mais que mil (9 % do quadro), e o tempo estava nos passes de traçado (a travessia de uma nuvem de
cem mil esferas por cada raio), não no sorteio, que tem custo fixo. Passava do critério. Pela saída que a tarefa prevê,
as esferas das partículas emitem só pelos pontos sorteados (o orçamento de pontos é o mesmo): os raios de quem junta
luz passam por elas e o peso dos pontos delas é inteiro. Os raios de sombra continuam parando nelas.

Critério da tarefa: o custo a mais com cem mil emissoras dentro de 5 % do quadro (2,9 %) e o ruído dentro do limiar do
`giNoise` (a cintilação até 1 %: mede 0,13 %). Atendido.

## T095 — a soma da força elétrica por árvore contra a soma direta (2026-12-18, R12)

Smoke `molecules`, casos `arvore` e `agua`. A força em cada partícula pela árvore (carga, dipolo e quadrupolo por nó)
contra a conta de 64 bits em CPU; o erro é o relativo médio quadrático da força; o custo, os nós da árvore visitados
por partícula em cada soma.

Duas mil cargas soltas de sinais alternados, domínio aberto, contra a soma direta:

| Ângulo de abertura | Erro da força | Nós por partícula |
| ------------------ | ------------- | ----------------- |
| 0,8                | 4,0 %         | 188               |
| 0,5 (padrão)       | 0,73 %        | 483               |
| 0,3                | 0,12 %        | 1089              |
| 0 (soma direta)    | 0,003 %       | 3999              |

64 moléculas de água numa caixa periódica de 12,4 Å (as imagens vizinhas e o termo do dipolo da caixa), contra a soma
de Ewald:

| Ângulo de abertura | Erro da força | Nós por partícula (27 imagens) |
| ------------------ | ------------- | ------------------------------ |
| 0,5                | 9,4 %         | 452                            |
| 0,3                | 2,9 %         | 1144                           |
| 0,2                | 1,3 %         | 2475                           |
| 0 (soma direta)    | 0,97 %        | 10341                          |

Critério da tarefa: o ângulo padrão é o maior com o erro abaixo do limiar publicado no smoke (1 % nas cargas soltas):
0,5. Atendido para cargas soltas. Com moléculas neutras o erro relativo é bem maior no mesmo ângulo (as cargas de uma
molécula quase se cancelam, e o erro da árvore não): a água usa 0,3, com limiar publicado de 3,5 %. O piso de 0,97 % no
caso periódico é do corte nas imagens vizinhas, não da árvore. Sem o termo do dipolo da caixa o erro era de 9 % a
10 % em qualquer ângulo e a água esquentava de 298 K para 430 K.

O custo em tempo não foi medido por passe: os 10 mil passos das 216 moléculas de água (648 partículas, abertura 0,3)
levam 32 s de relógio com tudo — menos de 3,2 ms por passo.

## T107 — os saltos do caminhante de Metropolis por passo (2026-12-18, R15)

Smoke `orbitals`, caso `tempo`: 1 milhão de partículas amostrando o orbital 2p a partir de uma casca esférica no raio
médio, o salto sorteado num cubo de meio lado igual a metade do raio médio. A distribuição radial é conferida a cada 10
quadros contra a analítica (distância de variação total, limiar 0,03); o tempo é a mediana do passe do caminhante em 60
quadros com o sistema cheio.

| Saltos por passo | Tempo simulado até o limiar | Passe do caminhante | Fração do quadro de 60 Hz |
| ---------------- | --------------------------- | ------------------- | ------------------------- |
| 1                | 0,33 s                      | 0,46 ms             | 2,7 %                     |
| 2                | 0,33 s                      | 0,46 ms             | 2,8 %                     |
| 4                | 0,17 s                      | 0,46 ms             | 2,8 %                     |
| 8                | 0,17 s                      | 0,43 ms             | 2,6 %                     |

As partículas nascem no quadro 6; com a conferência de 10 em 10 quadros, 0,17 s e 0,33 s são a primeira e a segunda
conferência. A distribuição entra no limiar com 14 a 16 saltos.

O tempo do passe não cresce com os saltos: é o piso de ler e escrever 1 milhão de partículas, e a conta do campo (até
9 avaliações da função do hidrogênio por partícula) não aparece nele nesta GPU.

Critério da tarefa: o padrão é o menor número de saltos que cumpre o limiar em até 2 s de simulação e cabe em 25 % do
quadro. Um salto por passo cumpre (0,33 s, 2,7 %): `DEFAULT_WALK_STEPS = 1`. O tamanho do salto não precisou se
adaptar. Para o campo que muda no tempo um salto por passo não basta: a mistura de 1s e 2p a um ciclo por segundo
usa 16 saltos por passo e segue o campo com 96 % da amplitude analítica.

## T112 — a bateria completa de smokes (2026-12-18, SC-001, SC-009)

68 smokes, um por vez, sem janela, das 13:01 às 15:22, na branch `feature/047-particulas-j` (as fases A a I). Fora da
bateria: o `materials` (a galeria e o smoke inteiro pedem o aval do usuário por caso). Entre um smoke e outro a memória
presa ficou entre 2,1 e 2,5 GB; nenhum estourou o limite de tempo; nenhum relatório novo do servidor de janelas; nenhum
processo de navegador órfão ao fim.

**64 passaram, 4 falharam.** As falhas:

| Smoke          | Caso                                                   | Medida                                            | Limite          | Situação                                                                                        |
| -------------- | ------------------------------------------------------ | ------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------- |
| `clouds`       | `interior-timing`                                      | as nuvens em 31,07 % do quadro (1,274 ms de 4,10) | 31 %            | conhecida: oscila desde a 042 (registros nos `baseline.md` da 042 e da 043 e nos pontos da 044) |
| `meshCollider` | `grande`                                               | o campo com 100 800 triângulos em 10,54 ms        | 8,3 ms          | nova nesta bateria; a 047 não mexe nesse código; não repetida sozinha (C39)                     |
| `readiness`    | `lateFog`                                              | 0,66 % logo após a prontidão                      | 0,5 %           | nova nesta bateria; a fase D da 047 mexeu no volume de névoa; não repetida sozinha (C38)        |
| `refraction`   | `gems-still`, `lights-turning`, `lights-turning-glass` | 0,15 %; 3,19 %; 4,19 %                            | 0,1 %; 3 %; 3 % | conhecidas: as três da 042 (C19)                                                                |

Nenhuma referência foi regravada.

| Smoke                | Resultado | Tempo    |
| -------------------- | --------- | -------- |
| `molecules`          | passou    | 144,5 s  |
| `orbitals`           | passou    | 26,0 s   |
| `particleEffects`    | passou    | 23,7 s   |
| `particleVolume`     | passou    | 11,9 s   |
| `smoke`              | passou    | 86,4 s   |
| `embers`             | passou    | 44,0 s   |
| `particles`          | passou    | 6,9 s    |
| `fluidBehavior`      | passou    | 20,9 s   |
| `coupling`           | passou    | 61,0 s   |
| `energy`             | passou    | 97,5 s   |
| `fog`                | passou    | 133,4 s  |
| `clouds`             | falhou    | 1804,2 s |
| `adapterLimits`      | passou    | 0,3 s    |
| `antialiasing`       | passou    | 272,7 s  |
| `bigMesh`            | passou    | 1,9 s    |
| `bodyTypes`          | passou    | 20,4 s   |
| `broadphase`         | passou    | 11,5 s   |
| `caustics`           | passou    | 1,4 s    |
| `churn`              | passou    | 4,4 s    |
| `computeKernels`     | passou    | 9,6 s    |
| `contactSet`         | passou    | 3,4 s    |
| `deviceFloor`        | passou    | 84,0 s   |
| `dispatchCost`       | passou    | 2,7 s    |
| `drawCulling`        | passou    | 12,6 s   |
| `extensionPoints`    | passou    | 11,3 s   |
| `farOrigin`          | passou    | 15,9 s   |
| `fastBodies`         | passou    | 7,0 s    |
| `femElastic`         | passou    | 12,0 s   |
| `fluidField`         | passou    | 1260,6 s |
| `fluidSurface`       | passou    | 202,0 s  |
| `giNoise`            | passou    | 255,7 s  |
| `globalIllumination` | passou    | 790,8 s  |
| `gpuTiming`          | passou    | 7,8 s    |
| `hdr`                | passou    | 6,2 s    |
| `integration`        | passou    | 2,9 s    |
| `joints`             | passou    | 30,4 s   |
| `lighting`           | passou    | 94,2 s   |
| `limits`             | passou    | 1,4 s    |
| `materials2`         | passou    | 16,5 s   |
| `mechanics`          | passou    | 100,6 s  |
| `meshCollider`       | falhou    | 14,5 s   |
| `multiApp`           | passou    | 1,7 s    |
| `nodeGraphs`         | passou    | 20,5 s   |
| `parametricSurfaces` | passou    | 108,4 s  |
| `particleCost`       | passou    | 23,3 s   |
| `pointCloud`         | passou    | 1,9 s    |
| `profilerAsync`      | passou    | 1,4 s    |
| `rayScene`           | passou    | 9,5 s    |
| `readiness`          | falhou    | 18,5 s   |
| `refraction`         | falhou    | 593,2 s  |
| `render`             | passou    | 4,5 s    |
| `rigidContacts`      | passou    | 7,1 s    |
| `rigidShapes`        | passou    | 9,4 s    |
| `scale1m`            | passou    | 21,1 s   |
| `shaderLibrary`      | passou    | 2,5 s    |
| `shapePairs`         | passou    | 3,5 s    |
| `sky`                | passou    | 49,4 s   |
| `softEnergy`         | passou    | 14,7 s   |
| `softSurface`        | passou    | 10,2 s   |
| `spatialQueries`     | passou    | 8,4 s    |
| `stacking`           | passou    | 44,0 s   |
| `stress60s`          | passou    | 39,0 s   |
| `time`               | passou    | 12,4 s   |
| `trajectories`       | passou    | 17,3 s   |
| `transforms`         | passou    | 2,4 s    |
| `views`              | passou    | 64,7 s   |
| `virtualTextures`    | passou    | 12,9 s   |
| `wetting`            | passou    | 116,7 s  |
