# Baseline: a ordem do quadro antes da troca

Estado de partida da spec 043, no `develop` em `7c9f0f63` (2026-12-05).

## A ordem guardada

`src/presentation/flows/__tests__/fixtures/frame-order.json`, gravada e conferida por
`src/presentation/flows/__tests__/frameOrder.test.ts`: os 51 registros dos estágios padrão (47 tipos; o `MPMFlow` tem
dois registros e os solvers contam um por tipo de corpo), na ordem de hoje — a fase, a prioridade decrescente, a ordem
de registro.

| Fase      | Registros |
| --------- | --------- |
| physics   | 13        |
| transform | 11        |
| shadow    | 10        |
| forward   | 14        |
| post      | 2         |
| ui        | 1         |

## Os encaixes (a conferência do SC-002)

Cada linha é uma relação de ordem que hoje vive num comentário e num número de prioridade em
`src/presentation/flows/defaults.ts` ou `src/elements/physics/flows/defaultFlows.ts`. Na fase 4 cada uma recebe a
dependência declarada que a produz, ou a justificativa de que não era necessária. A coluna "Dado" é o que o comentário
ou o levantamento dizem; "?" é para conferir na declaração.

| #   | Estágio                 | Depois de                                                                     | Antes de                                                        | Dado                                                       | Coberta por |
| --- | ----------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------- | ----------- |
| E01 | motionHistory           | —                                                                             | toda escrita nas matrizes de mundo e nos vértices               | `WorldTransform`, os vértices (a cópia do quadro anterior) |             |
| E02 | SurfaceColliderFlow     | —                                                                             | os solvers                                                      | o colisor da superfície                                    |             |
| E03 | energy                  | os solvers (na prática só o LCP)                                              | —                                                               | o pool do LCP                                              |             |
| E04 | softEnergy              | todos os solvers                                                              | —                                                               | os pools dos corpos moles                                  |             |
| E05 | diffuse                 | os solvers                                                                    | os emissores                                                    | as partículas do fluido; ? para os emissores               |             |
| E06 | emitters                | os solvers                                                                    | —                                                               | os campos que os solvers integram                          |             |
| E07 | pbrTables               | —                                                                             | tudo na fase transform                                          | as tabelas do sombreamento                                 |             |
| E08 | transform               | a física (pela fase)                                                          | camera                                                          | `Transform` → `WorldTransform`                             |             |
| E09 | camera                  | transform                                                                     | shadowMatrix                                                    | `WorldTransform` da câmera → as matrizes da câmera         |             |
| E10 | shadowMatrix            | camera                                                                        | —                                                               | as matrizes da câmera, o pool `Light`                      |             |
| E11 | softSurface             | a física                                                                      | a sombra e o desenho                                            | os vértices dos corpos moles                               |             |
| E12 | parametricSurface       | —                                                                             | a sombra e o desenho                                            | os vértices das superfícies                                |             |
| E13 | setGraph                | as superfícies                                                                | —                                                               | a geometria do grafo                                       |             |
| E14 | fluidField              | a física                                                                      | rayScene                                                        | as partículas → o campo; a caixa do volume                 |             |
| E15 | sky                     | —                                                                             | a iluminação global e o desenho                                 | as tabelas da atmosfera, a vista do céu                    |             |
| E16 | cloudNoise              | camera, sky                                                                   | —                                                               | ?                                                          |             |
| E17 | rayScene                | toda geometria escrita na GPU (e registrada depois dela, pelo `framePrepare`) | —                                                               | os vértices, as transformações → a estrutura de raios      |             |
| E18 | lightState              | —                                                                             | o mapa de sombra e todo estágio que ilumina ou guarda histórico | o estado das fontes                                        |             |
| E19 | shadow                  | lightState, as matrizes de sombra, a geometria                                | —                                                               | o atlas das vistas da luz                                  |             |
| E20 | cloudLight              | shadow                                                                        | as sondas                                                       | a cobertura, o ambiente e a sombra das nuvens              |             |
| E21 | skyAmbient              | cloudLight                                                                    | o desenho                                                       | a luz do céu coberto                                       |             |
| E22 | environment             | —                                                                             | o desenho                                                       | a luz da imagem do mundo                                   |             |
| E23 | globalIllumination      | shadow (e rayScene, sky)                                                      | —                                                               | a estrutura de raios, o céu, as sombras                    |             |
| E24 | caustics                | as sondas                                                                     | —                                                               | a estrutura de raios, a superfície da água                 |             |
| E25 | froxels                 | as sondas, a vista da luz da água                                             | —                                                               | a luz rebatida, o meio até as luzes                        |             |
| E26 | skyAerial               | cloudLight, froxels                                                           | o desenho, a marcha das nuvens                                  | a sombra das nuvens no ar, a decisão do quadro dos froxels |             |
| E27 | virtualTextures         | —                                                                             | o desenho                                                       | o atlas, a tabela de páginas, a fatia dos pedidos zerada   |             |
| E28 | forward                 | toda a luz e a sombra (pelas fases)                                           | particles                                                       | os alvos do quadro                                         |             |
| E29 | particles               | forward                                                                       | —                                                               | a profundidade da cena, a hierarquia de profundidade       |             |
| E30 | shadowRequest           | forward, particles                                                            | (a sombra do quadro seguinte)                                   | a profundidade da cena → os pedidos de páginas             |             |
| E31 | areaShadow              | forward, particles                                                            | (o desenho do quadro seguinte)                                  | a profundidade da cena                                     |             |
| E32 | refractionVolumeRequest | forward, particles                                                            | refraction                                                      | o pedido da refração                                       |             |
| E33 | refraction              | o pedido dos transmissivos, particles, o pedido pelos volumes                 | —                                                               | o pedido → a radiância traçada                             |             |
| E34 | refractionDenoise       | refraction                                                                    | refractionComposite                                             | a radiância → a cor filtrada                               |             |
| E35 | refractionComposite     | refraction, refractionDenoise                                                 | a água, a resolução temporal                                    | a cor e a profundidade dos transmissivos nos alvos         |             |
| E36 | refractionMotion        | refractionComposite                                                           | a água                                                          | o movimento do que a refração mostra                       |             |
| E37 | clouds                  | a água (a última superfície que escreve profundidade)                         | skyComposite                                                    | a profundidade                                             |             |
| E38 | skyComposite            | clouds                                                                        | a resolução temporal                                            | a cor                                                      |             |
| E39 | skyOverflow             | skyComposite                                                                  | o pós                                                           | o que passa do teto da cor                                 |             |
| E40 | skyReactive             | o fundo                                                                       | a resolução temporal                                            | a máscara reativa                                          |             |
| E41 | debug                   | tudo na fase forward                                                          | —                                                               | ?                                                          |             |
| E42 | post                    | tudo o que escreve os alvos do quadro                                         | froxelReach                                                     | os alvos do quadro                                         |             |
| E43 | froxelReach             | post                                                                          | (os froxels do quadro seguinte)                                 | a profundidade da cena → o alcance                         |             |
| E44 | ui                      | post                                                                          | —                                                               | o canvas                                                   |             |

Empates decididos pela ordem de registro: `setGraph` e `fluidField` (−50), `skyAmbient` e `environment` (−2), `energy` e
os solvers de prioridade 0.

## Medidas de partida

`npm run bench -- --engine clayflow --headless`, em 2026-12-05 (29,5 min; Apple M4, Chrome 158, 1280 × 720; o
resultado inteiro em `bench/results/2026-12-05T16-51-28-537Z-…-53atjd.json`, fora do repositório). A mediana por cena,
em milissegundos por quadro. É a referência do SC-007 (o tempo de CPU) e do SC-008 (o de GPU).

| Cena                | Variante      | CPU  | GPU   | Quadro (média) | Nota        |
| ------------------- | ------------- | ---- | ----- | -------------- | ----------- |
| instances           | 10k           | 0,11 | 0,79  | 1,55           |             |
| instances           | 100k          | 0,66 | 1,99  | 3,12           |             |
| instances           | 1m            | 0,06 | 2,41  | 2,84           |             |
| instances           | 10k-moving    | 3,75 | 0,78  | 4,00           |             |
| instances           | 10k-functions | 0,16 | 0,98  | 1,81           |             |
| unique-objects      | 1k            | 0,46 | 1,38  | 2,75           |             |
| point-lights        | 256           | —    | —     | —              | unsupported |
| skinned-characters  | 500           | —    | —     | —              | unsupported |
| rigid-bodies        | 1k            | 0,18 | 0,98  | 1,88           |             |
| rigid-bodies        | 10k           | 0,18 | 2,86  | 3,65           |             |
| particles           | 4k            | 0,14 | 1,92  | 2,59           |             |
| particles           | 64k           | 0,25 | 10,17 | 11,10          |             |
| particles           | 4k-water      | 0,53 | 13,56 | 20,88          |             |
| particles           | 64k-water     | 0,61 | 30,24 | 38,67          |             |
| particles           | 4k-cohesion   | 0,15 | 2,19  | 2,90           |             |
| particles           | 64k-cohesion  | 0,27 | 13,85 | 14,82          |             |
| particles           | 64k-terrain   | 0,25 | 10,01 | 10,94          |             |
| surfaces            | wave-uniform  | 0,60 | 1,57  | 2,67           |             |
| surfaces            | wave-adaptive | 0,64 | 1,50  | 2,66           |             |
| graph-geometry      | static        | 0,07 | 0,70  | 1,14           |             |
| graph-geometry      | live          | 0,27 | 1,69  | 2,71           |             |
| global-illumination | off           | 0,12 | 12,80 | 13,50          |             |
| global-illumination | medium        | 0,19 | 18,16 | 19,00          |             |
| clouds              | noon          | 0,12 | 6,74  | 7,57           |             |
| clouds              | sunset        | 0,12 | 7,83  | 8,67           |             |
| clouds              | flight        | 0,13 | 7,28  | 8,31           |             |

A CPU de `instances` `10k-moving` (3,75 ms) é a aplicação escrevendo dez mil transformações por quadro, não a gravação
do quadro. `point-lights` e `skinned-characters` não têm implementação no motor.

**Não medido aqui**: a memória dos alvos de desenho numa cena com todos os efeitos (a referência do SC-009). Fica para
a T050, que lista os alvos um a um na ordem do grafo — antes disso a medida seria uma soma sem uso.
