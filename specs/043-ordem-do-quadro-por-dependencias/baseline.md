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

| #   | Estágio                 | Depois de                                                                     | Antes de                                                        | Dado                                                       | Coberta por                                                                                                                                                     |
| --- | ----------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E01 | motionHistory           | —                                                                             | toda escrita nas matrizes de mundo e nos vértices               | `WorldTransform`, os vértices (a cópia do quadro anterior) | `WorldTransform` e `Geometry.vertices` lidos com `previous` (antes de quem os escreve); a cópia sai na fase 7                                                   |
| E02 | SurfaceColliderFlow     | —                                                                             | os solvers                                                      | o colisor da superfície                                    | `pool:SurfaceColliderCell` (→ LCP, XPBD, SPH e os outros solvers)                                                                                               |
| E03 | energy                  | os solvers (na prática só o LCP)                                              | —                                                               | o pool do LCP                                              | `pool:LCPSchema` (LCP → energy)                                                                                                                                 |
| E04 | softEnergy              | todos os solvers                                                              | —                                                               | os pools dos corpos moles                                  | os pools dos corpos moles (XPBD, FEM, MPM → softEnergy)                                                                                                         |
| E05 | diffuse                 | os solvers                                                                    | os emissores                                                    | as partículas do fluido; ? para os emissores               | os pools dos fluidos (solvers → diffuse) e a leitura com `after` do solver (diffuse antes de fluidField); antes dos emissores: desnecessário, sem dado comum    |
| E06 | emitters                | os solvers                                                                    | —                                                               | os campos que os solvers integram                          | `pool:LCPSchema` e os pools dos colisores; depois dos outros solvers: desnecessário, sem dado comum                                                             |
| E07 | pbrTables               | —                                                                             | tudo na fase transform                                          | as tabelas do sombreamento                                 | `PbrTables.dfg` (→ sondas, desenho); antes de toda a fase transform: desnecessário                                                                              |
| E08 | transform               | a física (pela fase)                                                          | camera                                                          | `Transform` → `WorldTransform`                             | `pool:Transform` (LCP → transform), `pool:WorldTransform` (→ camera)                                                                                            |
| E09 | camera                  | transform                                                                     | shadowMatrix                                                    | `WorldTransform` da câmera → as matrizes da câmera         | `pool:WorldTransform`, `pool:CameraMatrices`                                                                                                                    |
| E10 | shadowMatrix            | camera                                                                        | —                                                               | as matrizes da câmera, o pool `Light`                      | `pool:CameraMatrices` (camera → shadowMatrix)                                                                                                                   |
| E11 | softSurface             | a física                                                                      | a sombra e o desenho                                            | os vértices dos corpos moles                               | os pools dos corpos moles (solvers → softSurface); `Geometry.vertices` escrito nas entidades dela (→ sombra, desenho, raios) quando há superfície de corpo mole |
| E12 | parametricSurface       | —                                                                             | a sombra e o desenho                                            | os vértices das superfícies                                | `Geometry.vertices/indices/indirect` (→ sombra, desenho, raios)                                                                                                 |
| E13 | setGraph                | as superfícies                                                                | —                                                               | a geometria do grafo                                       | desnecessário: o grafo escreve só a geometria das entidades dele; `Geometry.*` → leitores quando há entidades                                                   |
| E14 | fluidField              | a física                                                                      | rayScene                                                        | as partículas → o campo; a caixa do volume                 | os pools dos fluidos (`after` do solver de cada um); → rayScene pelos mesmos pools                                                                              |
| E15 | sky                     | —                                                                             | a iluminação global e o desenho                                 | as tabelas da atmosfera, a vista do céu                    | `Sky.transmittance/multiscatter/view` (→ sondas, desenho)                                                                                                       |
| E16 | cloudNoise              | camera, sky                                                                   | —                                                               | ?                                                          | `pool:CameraMatrices` (camera → cloudNoise); depois de sky: desnecessário, não lê o céu                                                                         |
| E17 | rayScene                | toda geometria escrita na GPU (e registrada depois dela, pelo `framePrepare`) | —                                                               | os vértices, as transformações → a estrutura de raios      | `Geometry.*`, `pool:WorldTransform`, `pool:WorldInverse`, os pools dos corpos                                                                                   |
| E18 | lightState              | —                                                                             | o mapa de sombra e todo estágio que ilumina ou guarda histórico | o estado das fontes                                        | `LightState.state` (→ sondas, sombra de área, refração); antes do mapa de sombra: desnecessário, ele lê o pool `Light` da CPU                                   |
| E19 | shadow                  | lightState, as matrizes de sombra, a geometria                                | —                                                               | o atlas das vistas da luz                                  | `pool:ShadowMatrix`, `Geometry.*`, `pool:WorldTransform`; depois de lightState: desnecessário                                                                   |
| E20 | cloudLight              | shadow                                                                        | as sondas                                                       | a cobertura, o ambiente e a sombra das nuvens              | `CloudLayer.panorama`, `LightViewAtlas.column/columnPages` (→ sondas, cáusticas); depois da sombra: desnecessário                                               |
| E21 | skyAmbient              | cloudLight                                                                    | o desenho                                                       | a luz do céu coberto                                       | `CloudLayer.panorama` → skyAmbient e `Sky.ambient` → leitores: derivados do shader quando o céu está coberto e sem luz rebatida (as cenas do teste não os leem) |
| E22 | environment             | —                                                                             | o desenho                                                       | a luz da imagem do mundo                                   | `EnvironmentMap.light` (→ desenho)                                                                                                                              |
| E23 | globalIllumination      | shadow (e rayScene, sky)                                                      | —                                                               | a estrutura de raios, o céu, as sombras                    | `pool:RayBvh/RayGeometry`, `Sky.*`, `LightState.state`; depois da sombra: desnecessário, as sondas traçam a visibilidade                                        |
| E24 | caustics                | as sondas                                                                     | —                                                               | a estrutura de raios, a superfície da água                 | `Caustics.hash` lido pelas sondas com `previous`; `pool:RayBvh`                                                                                                 |
| E25 | froxels                 | as sondas, a vista da luz da água                                             | —                                                               | a luz rebatida, o meio até as luzes                        | `GlobalIllumination.*` (sondas → froxels); a vista da luz da água por `LightViewAtlas.intervals`                                                                |
| E26 | skyAerial               | cloudLight, froxels                                                           | o desenho, a marcha das nuvens                                  | a sombra das nuvens no ar, a decisão do quadro dos froxels | `LightViewAtlas.column` (cloudLight → skyAerial), `Froxels.frameParams`, `Sky.aerial` (→ desenho, nuvens)                                                       |
| E27 | virtualTextures         | —                                                                             | o desenho                                                       | o atlas, a tabela de páginas, a fatia dos pedidos zerada   | `VirtualTextures.requests`: zerada aqui, preenchida pelo desenho (`after: VirtualTextureFlow`)                                                                  |
| E28 | forward                 | toda a luz e a sombra (pelas fases)                                           | particles                                                       | os alvos do quadro                                         | `LightViewAtlas.atlas`, as sondas, o céu; → particles pela cadeia dos alvos (`after: ForwardFlow`)                                                              |
| E29 | particles               | forward                                                                       | —                                                               | a profundidade da cena, a hierarquia de profundidade       | a cadeia dos alvos e as séries do descarte do desenho                                                                                                           |
| E30 | shadowRequest           | forward, particles                                                            | (a sombra do quadro seguinte)                                   | a profundidade da cena → os pedidos de páginas             | `FrameTargets.depth` lido com `after: [ForwardFlow, ParticleFlow]` (antes do vidro); `LightViewAtlas.requests` com `after: ShadowFlow`                          |
| E31 | areaShadow              | forward, particles                                                            | (o desenho do quadro seguinte)                                  | a profundidade da cena                                     | `FrameTargets.depth` com `after`; `AreaShadow.*` lidos pelo desenho e pela névoa com `previous`                                                                 |
| E32 | refractionVolumeRequest | forward, particles                                                            | refraction                                                      | o pedido da refração                                       | `FrameTargets.depth` com `after`; `Refraction.request/requestDepth` com `after: ForwardFlow`; → refraction pelo pedido                                          |
| E33 | refraction              | o pedido dos transmissivos, particles, o pedido pelos volumes                 | —                                                               | o pedido → a radiância traçada                             | `Refraction.request` (desenho e pedido pelos volumes → refraction)                                                                                              |
| E34 | refractionDenoise       | refraction                                                                    | refractionComposite                                             | a radiância → a cor filtrada                               | `Refraction.gradient`, `TemporalFilter.output`                                                                                                                  |
| E35 | refractionComposite     | refraction, refractionDenoise                                                 | a água, a resolução temporal                                    | a cor e a profundidade dos transmissivos nos alvos         | `Refraction.radiance`, `TemporalFilter.output`; a cadeia dos alvos (`after`)                                                                                    |
| E36 | refractionMotion        | refractionComposite                                                           | a água                                                          | o movimento do que a refração mostra                       | `Refraction.*` (refraction → refractionMotion); depois da composição: desnecessário, alvos diferentes                                                           |
| E37 | clouds                  | a água (a última superfície que escreve profundidade)                         | skyComposite                                                    | a profundidade                                             | `FrameTargets.depth` pronto (depois da cadeia inteira); `CloudLayer.tileArgs/view` → skyComposite                                                               |
| E38 | skyComposite            | clouds                                                                        | a resolução temporal                                            | a cor                                                      | `CloudLayer.*`; `FrameTargets.color` com `after: [… RefractionCompositeFlow]`                                                                                   |
| E39 | skyOverflow             | skyComposite                                                                  | o pós                                                           | o que passa do teto da cor                                 | `CloudLayer.view` (clouds → skyOverflow), `FrameTargets.overflow` → post; depois da composição: desnecessário, não lê a cor                                     |
| E40 | skyReactive             | o fundo                                                                       | a resolução temporal                                            | a máscara reativa                                          | `FrameTargets.reactive` com `after: RefractionMotionFlow`, → post                                                                                               |
| E41 | debug                   | tudo na fase forward                                                          | —                                                               | ?                                                          | desnecessário: estágio sem dados                                                                                                                                |
| E42 | post                    | tudo o que escreve os alvos do quadro                                         | froxelReach                                                     | os alvos do quadro                                         | os alvos do quadro lidos prontos; antes de froxelReach: desnecessário                                                                                           |
| E43 | froxelReach             | post                                                                          | (os froxels do quadro seguinte)                                 | a profundidade da cena → o alcance                         | `FrameTargets.depth` pronto; depois do pós: desnecessário, escreve o alcance para o quadro seguinte                                                             |
| E44 | ui                      | post                                                                          | —                                                               | o canvas                                                   | `canvas.color` com `after: PostFlow`                                                                                                                            |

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

## Fase 4: a ordem das dependências contra a de hoje (SC-003)

Medido em 2026-12-06 por `frameOrder.test.ts`, nas duas cenas do teste (desenho e física), que juntas deixam prontos os
51 registros. Nenhum par de escritores sem sequência, nenhum acesso ao diretório sem declaração e nenhuma dependência
que a ordem de hoje grave ao contrário.

São 75 pares de estágios em ordem trocada (a lista está em `reordered`, na fixture). Todos são de estágios sem
dado em comum: a ordem de hoje respeita todas as 337 dependências, a das dependências também, e um par só troca de
lugar quando nenhum caminho do grafo o liga. As duas ordens são válidas. (Com o desempate pela ordem de registro,
adotado em 2026-12-07 na T063, sobram 16 pares: os emissores e a energia contra os solvers, o campo dos fluidos contra
o céu, as tabelas do PBR contra a transformação e o pós contra o alcance dos froxels.) Os grupos maiores:

- os solvers entre si (cada um nos corpos dele) e os emissores, que só leem os colisores;
- a câmera, as matrizes de sombra e a transformação contra os estágios de geometria e o céu, que não as leem nas cenas
  do teste (a superfície paramétrica as lê pela vista adaptativa, declarada);
- o estado das luzes, a sombra e o ambiente do céu contra as cáusticas, as nuvens e a névoa;
- os pedidos de páginas de sombra e a sombra de área depois da refração (leem a profundidade antes do vidro, por
  `after`);
- o estágio de depuração, que não tem dados.

## Leituras do valor do quadro anterior sem série (Princípio VII)

Declaradas com `previous` na fase 4: o estágio vem antes de quem escreve o dado. Hoje funcionam pela ordem; cada uma é
estado entre quadros fora do canal temporal da 037. A fase 7 cuida do histórico do movimento; as outras ficam como
pendência da spec:

| Leitor                       | Dado                                         | Escritor                             |
| ---------------------------- | -------------------------------------------- | ------------------------------------ |
| MotionHistoryFlow            | `WorldTransform`, `Geometry.vertices`        | transform, os produtores de vértices |
| SurfaceColliderFlow          | `Transform`, `WorldTransform`                | LCP, transform                       |
| ForwardFlow, FroxelFlow      | `AreaShadow.output/output_b/point`           | areaShadow                           |
| ForwardFlow                  | `Refraction.radiance` (a marca de produção)  | refraction                           |
| ProbeFlow                    | `Caustics.hash`, `Froxels.media/frameParams` | caustics, froxels                    |
| CausticsFlow, CloudLightFlow | `Froxels.media/frameParams`                  | froxels                              |
| RefractionVolumeRequestFlow  | `Refraction.frame`                           | refraction                           |

## Fase 5: a imagem com a ordem nova (T033)

2026-12-06, o quadro gravado na ordem do grafo, sem prioridades. Cada caso rodou sozinho, sem janela, e passou contra
as referências que já tinha. Os registros foram conferidos à procura de estágio recusado (`fica fora do quadro`):
nenhum.

| Smoke              | Caso             | Resultado | Tempo   |
| ------------------ | ---------------- | --------- | ------- |
| globalIllumination | `cornell`        | passou    | 25,1 s  |
| globalIllumination | `lights-turning` | passou    | 45,1 s  |
| refraction         | `sphere`         | passou    | 8,3 s   |
| clouds             | `noon`           | passou    | 143,2 s |
| fluidField         | `close`          | passou    | 78,7 s  |
| particles          | `mpm-solid`      | passou    | 2,7 s   |
| pointCloud         | `spiral`         | passou    | 1,2 s   |

## Fase 7: o quadro anterior pela série (T044)

2026-12-06, sem a cópia do histórico do movimento: as matrizes de mundo e os vértices escritos pela GPU pela série
temporal. Cada smoke rodou sozinho, sem janela; nenhum estágio recusado e nenhum erro de validação nos registros.

| Smoke                                                                                            | Resultado | Tempo   |
| ------------------------------------------------------------------------------------------------ | --------- | ------- |
| antialiasing (todos os casos: o rastro, a superfície deformada, a órbita, os sprites, os pontos) | passou    | 243,3 s |
| parametricSurfaces                                                                               | passou    | 95,9 s  |
| nodeGraphs                                                                                       | passou    | 19,2 s  |
| rayScene                                                                                         | passou    | 9,0 s   |
| particles                                                                                        | passou    | 2,7 s   |
| softSurface                                                                                      | passou    | 2,4 s   |
| pointCloud                                                                                       | passou    | 1,2 s   |

## Fase 8: o estágio que não roda no quadro (T048)

2026-12-06, a composição, o filtro e o movimento da refração parando por `ctx.idle()` e as partículas perguntando
`fresh` à pirâmide do desenho. Nenhum estágio recusado e nenhum erro de validação.

| Smoke                           | Resultado                                         | Tempo   |
| ------------------------------- | ------------------------------------------------- | ------- |
| refraction (todos os casos)     | falhou em três casos já pendentes da 042 (abaixo) | 530,9 s |
| refraction `gems-still` sozinho | passou                                            | 4,7 s   |
| particles                       | passou                                            | 3,1 s   |

As três falhas da refração já estavam registradas nas pendências da 042 (`specs/PENDENCIAS.md`, a bateria de
fechamento de 2026-12-03): `gems-still` 0,18 % na bateria inteira (lá, 0,15 %; meta 0,1 %), `lights-turning` 4,74 %
(lá, 4,0–5,2 %; limite 3 %) e `lights-turning-glass` 3,78 % (limite 3 %).

## Fase 9: os alvos temporários (T050, T052)

Medido em 2026-12-06 numa cena com tudo ligado (a cena de desenho do teste da ordem: luz, sombra, luz de área, céu com
nuvens, névoa, vidro, luz rebatida, antisserrilhado temporal e os cinco efeitos de pós), tela de 800 × 600.

- Alvos do tamanho da tela: 177,2 MB (as séries contadas pelas fatias).
- Candidatos (sem série, com uso no quadro): 83,1 MB. A conta pela forma e pelo formato dava 18 MB de ganho (10,2 %),
  mas o núcleo só reaproveita a textura de mesma especificação, e a fila da refração e a lista das luzes das nuvens têm
  formas diferentes: o ganho real é dos sete alvos `rgba16float` 800 × 600 — o trabalho e a saída do filtro da
  refração, o gradiente da refração, a vista das nuvens e o pingue-pongue e a saída do antisserrilhado no pós — que
  ficam em três texturas.
- Com a peça: 161,8 MB de texturas físicas, **8,7 % a menos** (15,4 MB a 800 × 600; perto de 250 MB em 4K).

Smokes com a peça (cada um sozinho, sem janela; nenhum erro de validação):

| Smoke                         | Resultado | Tempo   |
| ----------------------------- | --------- | ------- |
| render (o pós com os efeitos) | passou    | 2,9 s   |
| antialiasing (todos os casos) | passou    | 243,9 s |
| clouds `noon`                 | passou    | 132,6 s |
| refraction `sphere`           | passou    | 8,1 s   |

## Fase 11: a bateria de fechamento (T062)

2026-12-06 e 2026-12-07: os 46 smokes, um por vez, sem janela. As falhas foram conferidas contra uma cópia do código de
antes da 043 (o registro `7c9f0f63`, numa árvore separada com instalação própria), caso a caso.

Na primeira rodada passaram 38 e falharam 7; as nuvens estouraram o prazo de 1500 s. Os 38 que passaram:
`adapterLimits`, `antialiasing`, `bigMesh`, `caustics`, `churn`, `computeKernels`, `contactSet`, `deviceFloor`,
`dispatchCost`, `drawCulling`, `energy`, `extensionPoints`, `fluidBehavior`, `fluidSurface`, `giNoise`, `hdr`,
`integration`, `lighting`, `limits`, `multiApp`, `nodeGraphs`, `parametricSurfaces`, `particles`, `pointCloud`,
`rayScene`, `readiness`, `render`, `rigidContacts`, `shaderLibrary`, `sky`, `softEnergy`, `softSurface`, `stress60s`,
`time`, `trajectories`, `transforms`, `virtualTextures`, `wetting`. Nenhum estágio recusado nos registros.

### Falhas causadas pela 043, corrigidas (`2ebf42a6`)

| Smoke, caso                                                                  | O que se via                                                                                   | Causa                                                                                                                           | Depois da correção                        |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `materials` `shadow-face`                                                    | a superfície adaptativa com 0,71 da luz da soma; erro de validação da GPU na passada da sombra | o mesmo buffer de reserva ligado como escrita (`diff`) e como leitura (os vértices do quadro anterior) nas vistas da luz        | 0,0249 %, igual à partida                 |
| `refraction` `shadow-point-mirror` (e os outros espelhos, na rodada inteira) | 5,53 % na pior região (limite 3 %); 1,80 % sozinho                                             | a fila da refração recriada no segundo quadro, sem ter com quem dividir a textura                                               | 1,81 % na rodada inteira (partida 1,81 %) |
| `scale1m`                                                                    | memória além dos pools 170,9 MiB (limite 64)                                                   | só a conta: as matrizes do quadro anterior viraram a segunda fatia da série de `WorldTransform`, e o smoke somava o pool antigo | passa; total igual ao da partida          |

A regra nova dos alvos temporários: só a vaga com dois ou mais ocupantes recebe a textura dividida; o alvo sozinho
fica com a própria textura e não é recriado. A refração ficar sensível à troca da fila no meio da execução é pendência
(`PENDENCIAS.md`, H9).

### Falhas que já existiam antes da 043

| Smoke, caso                         | No ramo                                                            | Na partida                     | Onde está               |
| ----------------------------------- | ------------------------------------------------------------------ | ------------------------------ | ----------------------- |
| `gpuTiming` `distinct`              | 32 a 43 quadros medidos (≥ 90)                                     | 14                             | `PENDENCIAS.md` H7      |
| `globalIllumination` `cornell4k`    | buffer de 4 710 301 696 bytes acima do máximo; a luz rebatida some | igual                          | `PENDENCIAS.md` H8      |
| `fluidField` `edge`                 | realce contínuo, 100 % isolados                                    | igual                          | `PENDENCIAS.md` L10     |
| `fog` `timing`                      | 1,22 ms na bateria; 1,85 / 1,96 ms em seguida                      | 1,94 / 2,01 ms no mesmo estado | depende da máquina; 041 |
| `materials` `gallery`               | o motor não fica pronto no prazo (compilando)                      | —                              | `PENDENCIAS.md` L9      |
| `refraction` `gems-still`           | 0,16–0,18 % (< 0,1 %)                                              | —                              | 042                     |
| `refraction` `lights-turning`       | 4,74 % (≤ 3 %)                                                     | —                              | 042                     |
| `refraction` `lights-turning-glass` | 3,66–3,78 % (≤ 3 %)                                                | —                              | 042                     |

Os outros casos da `globalIllumination` passam (`lights-turning` 1,8 %, `block-sliding` 1,0 %, `lights-walking`
1,7 %, limite 3 %). Na segunda rodada da refração inteira (925,6 s), `sphere-light-mirror` ficou em 3,26 % (limite
4 %) e `shadow-point-mirror` em 1,81 %; só as três falhas da 042 seguem.

### As nuvens

O `clouds` inteiro passa do prazo numa página só desde a 041 (`041-nuvens-volumetricas/tasks.md`, T081 (4)); com
3600 s parou depois do caso `pressure-wind`. Rodado em grupos:

| Grupo de casos                                                                                                             | Resultado                                                                              |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `coverage` a `local-light` (12 casos)                                                                                      | passou, 123,5 s                                                                        |
| `other-light` a `sun-low` (12 casos)                                                                                       | passou, 1198,4 s                                                                       |
| `sun-below`, `fly-through`, `shadow-map`, `ground-shadow`, `panorama`, `noise-volumes`, `ambient`, `noon`, `scatter-cache` | sem falha antes do caso `timing` (o grupo estourou nele, com a GPU ocupada; abaixo)    |
| `timing`, `interior-timing`, `inside-timing`, `sky-timing`                                                                 | falham `timing high-sun` (3,16 ms; limite 3) e `interior-timing` (2,04 ms; limite 0,5) |
| `pressure-wind`, `storm`, `storm-ground`, `front`, `weather-timing`                                                        | passou, 275,5 s                                                                        |

As duas falhas de tempo já estavam abertas antes da 043: `high-sun` na 041 (T074; lá 4,59 ms) e `interior-timing` nas
pendências da 042 (medido sem regressão em 2026-12-04). O perfil alto ficou em 1,98 ms, o médio em 1,57 e o baixo
em 1,08.

Durante a bateria a GPU ficou em 100 % de uso com nenhum smoke rodando (a máquina foi reiniciada). Nesse estado o caso
`timing` dava 23 / 16 / 8 / 31 ms, iguais no ramo e no código de antes da 043, e o `gpuTiming` só lia 5 quadros de 160.
Depois do reinício, os números acima.

## Fase 11: as medidas contra as de partida (T063)

`npm run bench -- --engine clayflow --headless` em 2026-12-07, depois do desempate pela ordem de registro
(`f4c02194`), contra a tabela "Medidas de partida" (2026-12-05). Mediana por cena, ms por quadro.

| Cena                | Variante      | CPU partida | CPU 043 | GPU partida | GPU 043 |
| ------------------- | ------------- | ----------- | ------- | ----------- | ------- |
| instances           | 10k           | 0,11        | 0,12    | 0,79        | 0,79    |
| instances           | 100k          | 0,66        | 0,67    | 1,99        | 1,98    |
| instances           | 1m            | 0,06        | 0,06    | 2,41        | 2,41    |
| instances           | 10k-moving    | 3,75        | 3,75    | 0,78        | 0,78    |
| instances           | 10k-functions | 0,16        | 0,18    | 0,98        | 0,98    |
| unique-objects      | 1k            | 0,46        | 0,46    | 1,38        | 1,40    |
| rigid-bodies        | 1k            | 0,18        | 0,18    | 0,98        | 0,98    |
| rigid-bodies        | 10k           | 0,18        | 0,18    | 2,86        | 2,87    |
| particles           | 4k            | 0,14        | 0,14    | 1,92        | 1,93    |
| particles           | 64k           | 0,25        | 0,26    | 10,17       | 10,16   |
| particles           | 4k-water      | 0,53        | 0,54    | 13,56       | 13,56   |
| particles           | 64k-water     | 0,61        | 0,63    | 30,24       | 30,31   |
| particles           | 4k-cohesion   | 0,15        | 0,15    | 2,19        | 2,19    |
| particles           | 64k-cohesion  | 0,27        | 0,28    | 13,85       | 13,85   |
| particles           | 64k-terrain   | 0,25        | 0,26    | 10,01       | 9,96    |
| surfaces            | wave-uniform  | 0,60        | 0,63    | 1,57        | 1,57    |
| surfaces            | wave-adaptive | 0,64        | 0,67    | 1,50        | 1,51    |
| graph-geometry      | static        | 0,07        | 0,08    | 0,70        | 0,70    |
| graph-geometry      | live          | 0,27        | 0,29    | 1,69        | 1,70    |
| global-illumination | off           | 0,12        | 0,12    | 12,80       | 12,82   |
| global-illumination | medium        | 0,19        | 0,21    | 18,16       | 18,15   |
| clouds              | noon          | 0,12        | 0,12    | 6,74        | 6,78    |
| clouds              | sunset        | 0,12        | 0,13    | 7,83        | 7,88    |
| clouds              | flight        | 0,13        | 0,13    | 7,28        | 7,33    |

- **SC-008 (GPU)**: igual em todas as cenas, dentro de 0,1 ms.
- **SC-007 (CPU da gravação)**: de 0,00 a 0,03 ms acima, dentro da variação da própria partida medida na mesma sessão
  (a luz rebatida média do código de partida deu 0,19, 0,22 e 0,23 ms em três rodadas de 2026-12-07).
- **SC-009 (memória dos alvos)**: 8,7 % menor (fase 9).

Como se chegou aqui, medido lado a lado com uma cópia do código de partida:

- A CPU estava 10–30 % acima em todas as cenas. Saíram três trabalhos por quadro (`15bbe5db`): a conferência de cada
  pedido ao diretório, o Proxy da vista do diretório e as listas refeitas por quadro.
- A luz rebatida média estava 1,3 ms acima na GPU desde a fase 5 (bisseção pelos registros da 043). A causa era o
  desempate pelo nome entre estágios sem relação; com o desempate pela ordem de registro, igual à partida
  (`f4c02194`).
