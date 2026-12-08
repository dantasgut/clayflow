# Medidas de partida da 044

## Método (R9)

- Partida: o `develop` em `43347f7c` (a 043 integrada). A árvore é a mesma do registro `d4398c4c`, medido no bench em
  2026-12-07 no fechamento da 043 (T063); `git diff d4398c4c 43347f7c` vazio. A tabela abaixo é aquela medida.
- No fechamento (T064): uma cópia da partida numa árvore própria com `npm ci` próprio, o bench alternando partida e
  ramo na mesma sessão, a GPU conferida ociosa antes.

## GPU e CPU por quadro (mediana, ms; `npm run bench -- --engine clayflow --headless`, Apple M4, 2026-12-07)

| Cena                | Variante      | CPU  | GPU   |
| ------------------- | ------------- | ---- | ----- |
| instances           | 10k           | 0,12 | 0,79  |
| instances           | 100k          | 0,67 | 1,98  |
| instances           | 1m            | 0,06 | 2,41  |
| instances           | 10k-moving    | 3,75 | 0,78  |
| instances           | 10k-functions | 0,18 | 0,98  |
| unique-objects      | 1k            | 0,46 | 1,40  |
| rigid-bodies        | 1k            | 0,18 | 0,98  |
| rigid-bodies        | 10k           | 0,18 | 2,87  |
| particles           | 4k            | 0,14 | 1,93  |
| particles           | 64k           | 0,26 | 10,16 |
| particles           | 4k-water      | 0,54 | 13,56 |
| particles           | 64k-water     | 0,63 | 30,31 |
| particles           | 4k-cohesion   | 0,15 | 2,19  |
| particles           | 64k-cohesion  | 0,28 | 13,85 |
| particles           | 64k-terrain   | 0,26 | 9,96  |
| surfaces            | wave-uniform  | 0,63 | 1,57  |
| surfaces            | wave-adaptive | 0,67 | 1,51  |
| graph-geometry      | static        | 0,08 | 0,70  |
| graph-geometry      | live          | 0,29 | 1,70  |
| global-illumination | off           | 0,12 | 12,82 |
| global-illumination | medium        | 0,21 | 18,15 |
| clouds              | noon          | 0,12 | 6,78  |
| clouds              | sunset        | 0,13 | 7,88  |
| clouds              | flight        | 0,13 | 7,33  |

A memória do `Transform`: 48 bytes por objeto (`position`, `rotation`, `scale`).

## O que falha hoje longe da origem (T004, `farOrigin` em 2026-12-07)

`npm run smoke -- farOrigin --headless --timeout 600` sobre a partida mais o smoke novo:

| Caso                       | Na partida                                                                                     | Critério          |
| -------------------------- | ---------------------------------------------------------------------------------------------- | ----------------- |
| imagem a 10^6 m            | 4195 pixels além da tolerância (7308 diferentes, máx. 100)                                     | ≤ 245 (0,5 %)     |
| imagem a 10^7 m            | 30518 pixels além da tolerância (a imagem quase toda)                                          | ≤ 245             |
| tremor a 10^7 m            | a caixa não aparece                                                                            | ≤ 0,1 px          |
| travessia a 10^7 m         | 5785 pixels além da tolerância já no primeiro quadro                                           | ≤ 245             |
| profundidade, na origem    | 10 m: a placa da frente inteira; 1 km e 10 km: a placa de trás inteira (2116 de 2116 pixels)   | 0 da de trás      |
| profundidade, a 10^7 m     | nenhuma placa aparece a 10 m, 1 km nem 10 km                                                   | 0 da de trás      |
| trajetória a 10^6 m        | 3,5 cm da origem depois de 1,5 s                                                               | ≤ 1 mm            |
| trajetória a 10^7 m        | 45 cm da origem                                                                                | ≤ 1 mm            |
| trajetória, duas na origem | 0 (a simulação é determinística)                                                               | —                 |

## Fase 8 — o `farOrigin` inteiro (2026-12-07)

| Caso | Partida | Agora |
|---|---|---|
| `imagem` 10^6 / 10^7 m (SC-001) | 14–30 mil pixels além da tolerância | 0 / 1 pixel (101 e 93 diferentes, até 9 níveis) |
| `tremor` 10^7 m (SC-002) | a caixa nem aparecia | 0,000 px |
| `trajetoria` LCP 10^6 / 10^7 m (SC-003) | 3,5 cm / 45 cm | 1,7·10⁻⁵ m |
| `travessia` 10^7 m (SC-004) | errada já no 1º quadro | até 7 pixels (limite 245) |
| `profundidade` 10 m, 1 km, 10 km na origem e a 10^7 m (SC-005) | a placa de trás aparecia a 1 km | 0 pixels da placa de trás |
| `viagem` 6 km a 10^7 m (sombra e luz rebatida) | — | até 112 pixels (limite 245) |
| `ruido` fBm 10^6 / 10^7 m | — | 0 pixels (idêntico) |
| `fluido` SPH e PBF ~10^7 m | — | 9,3·10⁻¹⁰ m |
