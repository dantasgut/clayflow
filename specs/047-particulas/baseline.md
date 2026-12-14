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
