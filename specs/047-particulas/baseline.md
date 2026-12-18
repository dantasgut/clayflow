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
