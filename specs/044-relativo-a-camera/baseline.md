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

| Caso                       | Na partida                                                                                   | Critério      |
| -------------------------- | -------------------------------------------------------------------------------------------- | ------------- |
| imagem a 10^6 m            | 4195 pixels além da tolerância (7308 diferentes, máx. 100)                                   | ≤ 245 (0,5 %) |
| imagem a 10^7 m            | 30518 pixels além da tolerância (a imagem quase toda)                                        | ≤ 245         |
| tremor a 10^7 m            | a caixa não aparece                                                                          | ≤ 0,1 px      |
| travessia a 10^7 m         | 5785 pixels além da tolerância já no primeiro quadro                                         | ≤ 245         |
| profundidade, na origem    | 10 m: a placa da frente inteira; 1 km e 10 km: a placa de trás inteira (2116 de 2116 pixels) | 0 da de trás  |
| profundidade, a 10^7 m     | nenhuma placa aparece a 10 m, 1 km nem 10 km                                                 | 0 da de trás  |
| trajetória a 10^6 m        | 3,5 cm da origem depois de 1,5 s                                                             | ≤ 1 mm        |
| trajetória a 10^7 m        | 45 cm da origem                                                                              | ≤ 1 mm        |
| trajetória, duas na origem | 0 (a simulação é determinística)                                                             | —             |

## Fase 8 — o `farOrigin` inteiro (2026-12-07)

| Caso                                                           | Partida                             | Agora                                           |
| -------------------------------------------------------------- | ----------------------------------- | ----------------------------------------------- |
| `imagem` 10^6 / 10^7 m (SC-001)                                | 14–30 mil pixels além da tolerância | 0 / 1 pixel (101 e 93 diferentes, até 9 níveis) |
| `tremor` 10^7 m (SC-002)                                       | a caixa nem aparecia                | 0,000 px                                        |
| `trajetoria` LCP 10^6 / 10^7 m (SC-003)                        | 3,5 cm / 45 cm                      | 1,7·10⁻⁵ m                                      |
| `travessia` 10^7 m (SC-004)                                    | errada já no 1º quadro              | até 7 pixels (limite 245)                       |
| `profundidade` 10 m, 1 km, 10 km na origem e a 10^7 m (SC-005) | a placa de trás aparecia a 1 km     | 0 pixels da placa de trás                       |
| `viagem` 6 km a 10^7 m (sombra e luz rebatida)                 | —                                   | até 112 pixels (limite 245)                     |
| `ruido` fBm 10^6 / 10^7 m                                      | —                                   | 0 pixels (idêntico)                             |
| `fluido` SPH e PBF ~10^7 m                                     | —                                   | 9,3·10⁻¹⁰ m                                     |

## Fechamento — a bateria completa de smokes (T063, 2026-12-10)

Os 48 smokes da pasta, um por vez, sem janela, prazo de 1800 s cada, sobre o registro `5c8bc9af`. Passaram 36 na
bateria. As 12 falhas, conferidas contra a tabela de fechamento da 043 e contra a cópia da partida (`43347f7c`):

### Falhas causadas pela 044, corrigidas

| Smoke           | O que se via                                             | Causa                                                                                                                               | Depois               |
| --------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| `time`          | "os corpos não caíram"                                   | o smoke lia o registro dos corpos rígidos com tamanho fixo (40 números); o registro ganhou o bloco da posição (44)                  | passa                |
| `softEnergy`    | energias fora da referência em todos os corpos           | o mesmo: tamanhos fixos (12 e 32) nos registros dos corpos moles, que ganharam o bloco (16 e 36)                                    | passa                |
| `fluidBehavior` | o hash do estado final diferente em todos os casos       | o hash cobre todos os bytes do registro das partículas, que ganhou o bloco; as medidas físicas passam e o `trajectories` é idêntico | referência regravada |
| `pointCloud`    | 4 pixels diferentes, 1 nível                             | a matriz de mundo composta relativa à câmera (arredondamento)                                                                       | referência regravada |
| `wetting`       | o motor não ficou pronto no prazo (compilando), aos 31 s | a máquina carregada depois de duas horas de bateria                                                                                 | passa isolado        |

Os dois smokes passam a ler o tamanho do próprio registro (`LCPSchema.stride`, `XPBDSoftSchema.stride`,
`MPMSoftSchema.stride`).

### Tempos que dependem do estado da máquina

No dia da bateria a máquina estava num estado lento que não esfria (12 minutos parada não mudaram a medida). Medidos
em par, ramo e cópia da partida, um logo depois do outro:

| Caso                       | Na bateria | Ramo, isolado                             | Partida, isolada                | Teto    |
| -------------------------- | ---------- | ----------------------------------------- | ------------------------------- | ------- |
| `fog` `timing`             | 1,26 ms    | 1,91–1,93 ms                              | 2,13 ms                         | 1,05 ms |
| `clouds` `interior-timing` | 1,08 ms    | 1,16 ms (a diferença de quadros: 2,19 ms) | a diferença de quadros: 2,14 ms | 0,75 ms |

O ramo não custa mais que a partida em nenhum dos dois. Com a máquina no estado normal (2026-12-09) davam 1,01 ms e
0,71 ms (`PENDENCIAS.md`, L14).

### Falhas que já existiam antes da 044

| Smoke, caso                                            | Agora                                                                                           | Onde está                                               |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `gpuTiming` `distinct`                                 | 39 quadros medidos (≥ 90)                                                                       | `PENDENCIAS.md` H7                                      |
| `globalIllumination` `cornell4k`                       | o buffer de 4,7 GB acima do máximo; a luz rebatida some                                         | `PENDENCIAS.md` L15                                     |
| `globalIllumination` `emitter-cost`                    | 2,66 ms na bateria; isolado 2,09 ms no ramo e 2,60 ms na partida                                | depende da máquina                                      |
| `globalIllumination` `living`                          | 94,0 % da mudança em 0,25 s (≥ 95 %); isolado, 4 rodadas: ramo 93,8–98,4 %, partida 95,8–99,2 % | medida instável em volta do limite; `PENDENCIAS.md` L16 |
| `globalIllumination` `lights-walking`                  | 4,2 % na bateria (na execução do erro do `cornell4k`); isolado 1,3 % (≤ 3 %)                    | passa isolado                                           |
| `materials` `gallery` (e `library-compose` em seguida) | o motor não fica pronto no prazo (compilando)                                                   | `PENDENCIAS.md` L9; igual na 043                        |
| `refraction` `gems-still`                              | 0,15 % (< 0,1 %)                                                                                | 042                                                     |
| `refraction` `lights-turning`                          | 3,19 % (≤ 3 %)                                                                                  | 042                                                     |
| `refraction` `lights-turning-glass`                    | 4,19 % (≤ 3 %)                                                                                  | 042                                                     |
| `videoScenes`                                          | pede o nome da cena; não é caso de bateria                                                      | —                                                       |

## Fechamento — o bench contra a partida (T064, SC-009, 2026-12-10)

`npm run bench -- --engine clayflow --headless`, a cópia da partida (`43347f7c`, árvore própria com instalação
própria) e o ramo alternados na mesma sessão, duas rodadas de cada (30 min cada; ordem: partida, ramo, partida, ramo).
A máquina estava mais lenta que em 2026-12-07 nas cenas pesadas e foi acelerando ao longo das duas horas; por isso a
comparação é dentro de cada par. GPU por quadro (mediana, ms):

| Cena                | Variante      | Partida 1 | Ramo 1 | Partida 2 | Ramo 2 | Ramo ÷ partida |
| ------------------- | ------------- | --------- | ------ | --------- | ------ | -------------- |
| instances           | 10k           | 0,30      | 0,31   | 0,26      | 0,24   | 0,98           |
| instances           | 100k          | 0,73      | 0,72   | 0,67      | 0,61   | 0,95           |
| instances           | 1m            | 3,97      | 3,98   | 3,75      | 3,55   | 0,98           |
| instances           | 10k-moving    | 0,26      | 0,28   | 0,24      | 0,23   | 1,02           |
| instances           | 10k-functions | 0,37      | 0,39   | 0,33      | 0,31   | 1,00           |
| unique-objects      | 1k            | 0,64      | 0,65   | 0,61      | 0,56   | 0,97           |
| rigid-bodies        | 1k            | 1,55      | 1,61   | 1,22      | 1,08   | 0,97           |
| rigid-bodies        | 10k           | 3,80      | 3,84   | 3,28      | 3,00   | 0,97           |
| particles           | 4k            | 3,01      | 3,00   | 2,26      | 1,96   | 0,94           |
| particles           | 64k           | 20,73     | 20,21  | 15,87     | 12,79  | 0,90           |
| particles           | 4k-water      | 20,19     | 20,29  | 17,11     | 15,40  | 0,96           |
| particles           | 64k-water     | 55,55     | 55,08  | 45,58     | 38,11  | 0,92           |
| particles           | 4k-cohesion   | 3,41      | 3,40   | 2,55      | 2,18   | 0,94           |
| particles           | 64k-cohesion  | 27,43     | 26,69  | 21,61     | 17,26  | 0,90           |
| particles           | 64k-terrain   | 20,77     | 20,38  | 15,88     | 13,39  | 0,92           |
| surfaces            | wave-uniform  | 0,54      | 0,54   | 0,49      | 0,44   | 0,95           |
| surfaces            | wave-adaptive | 0,50      | 0,53   | 0,45      | 0,43   | 1,01           |
| graph-geometry      | static        | 0,24      | 0,25   | 0,21      | 0,21   | 1,02           |
| graph-geometry      | live          | 0,61      | 0,60   | 0,56      | 0,53   | 0,97           |
| global-illumination | off           | 23,05     | 23,40  | 20,36     | 20,42  | 1,01           |
| global-illumination | medium        | 31,44     | 30,76  | 27,88     | 26,74  | 0,97           |
| clouds              | noon          | 11,40     | 11,04  | 10,17     | 9,63   | 0,96           |
| clouds              | sunset        | 13,66     | 13,11  | 12,10     | 11,32  | 0,95           |
| clouds              | flight        | 14,79     | 14,07  | 12,27     | 11,28  | 0,94           |

**SC-009, GPU**: no primeiro par (o mais justo: as duas rodadas no mesmo estado) o ramo fica entre −4 % e +6 % da
partida, com as cenas pesadas iguais ou abaixo; no segundo o ramo fica abaixo em todas (a máquina acelerando). Nenhuma
cena custa mais no ramo além da variação.

**SC-009, CPU**: igual à partida em todas as cenas menos `instances` `10k-moving`, a única que grava 10 mil posições
por quadro: 4,76 → 5,61 e 4,66 → 5,05 ms. A causa era a divisão da posição no envio criar duas vistas temporárias por
objeto; passou a escrever direto no buffer. Medido de novo só essa variante, alternando (duas rodadas de cada):
partida 3,75 e 3,75 ms; ramo 3,94 e 3,93 ms. Sobram 0,19 ms para 10 mil objetos (19 ns por objeto): é a posição
gravada em duas partes (o bloco e a parte local) em vez de uma.
