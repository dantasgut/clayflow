# Cenas — a lista da T071 e a conferência da T080

Todas as cenas existentes, do app (`claflow-web/src/scenes/`) e do motor (`src/__smokes__/`, `bench/scenes/`), com as
fontes de luz, a iluminação global (GI), a exposição, o que mudou para usar o sistema de luz integrado (FR-016) e a
conferência de cada uma.

O que conta como caminho antigo (spec, "Para contornar o que falta"):

- **(a)** painel pequeno e forte sem sombra, só para a faísca;
- **(b)** luz de área sem sombra numa cena com objetos que fazem sombra;
- **(c)** duas direcionais para um sol: uma fraca e sem sombra só para o céu, outra para modelar;
- **(d)** exposição calculada por tabela na cena;
- **(e)** filtro temporal ou dispersão desligados por ruído;
- **(f)** sol ou céu escalados à mão para caber na exposição ou para equilibrar;
- **(g)** GI com a qualidade fixada na cena em vez de vir do perfil.

## Como foi conferido (T080, 2026-12-03)

Um quadro de cada cena do app lido da GPU pelo gravador (`recorder.html`, 1280 × 720, perfil alto, depois do
aquecimento da cena), antes e depois da mudança; nas cenas sem aquecimento ou que mudam no tempo, também um quadro
adiantado (`cena@n`). Para cada par: a razão das luminâncias médias, a diferença média por pixel (em 255) e os dois
quadros lado a lado, olhados. O tempo é a mediana do tempo de GPU por quadro na mesma captura.

**Conferida** traz a razão da luminância (depois / antes) e o tempo de GPU antes → depois, em ms.

## 1. App — catálogo (`claflow-web/src/scenes/catalog.ts`, 31 cenas)

| Cena                        | Fontes                                                            | GI                                    | O que mudou                                                                                                                                   | Conferida                                                                                                |
| --------------------------- | ----------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `nuvens`                    | 1 direcional de 100 000 lx com sombra e disco; céu físico; nuvens | —                                     | exposição automática com teto de −11,5 EV; sai a tabela de fotômetro (d)                                                                      | × 1,07; 16,6 → 13,7                                                                                      |
| `pordosol`                  | idem                                                              | —                                     | idem                                                                                                                                          | × 1,41 no começo, × 1,08 no quadro 480; 20,0 → 21,9                                                      |
| `solposto`                  | idem                                                              | —                                     | idem                                                                                                                                          | × 1,13 no começo, × 1,37 no quadro 900; 25,9 → 26,3                                                      |
| `solposto-chao`             | idem                                                              | —                                     | idem                                                                                                                                          | × 1,45 (o gramado mais claro); 20,1 → 20,7                                                               |
| `raios`                     | idem                                                              | —                                     | idem, com compensação de +1 EV (o quadro é quase todo céu claro: a medida sozinha deixava as nuvens cinzentas, × 0,48)                        | × 1,01; 9,5 → 10,5                                                                                       |
| `raios-vaos`                | idem                                                              | —                                     | idem                                                                                                                                          | × 0,84; 13,8 → 14,4                                                                                      |
| `raios-chao`                | idem                                                              | —                                     | idem, com compensação de −1,3 EV (a base escura do convés: a medida sozinha abria demais e os feixes sumiam no claro, × 2,52)                 | × 1,15; 13,4 → 13,7                                                                                      |
| `solpostolento`             | idem                                                              | —                                     | idem, com compensação de +0,6 EV                                                                                                              | × 0,89; 15,3 → 15,6                                                                                      |
| `solpostooposto`            | idem                                                              | —                                     | idem                                                                                                                                          | × 2,66: o gramado e as nuvens mais claros, olhado e mantido (antes o chão saía quase preto); 22,1 → 22,0 |
| `voo`                       | idem                                                              | —                                     | idem, com compensação de +0,85 EV                                                                                                             | × 0,95; 9,8 → 10,2                                                                                       |
| `sombrasnuvens`             | idem, mais a água e a esfera de vidro                             | —                                     | idem                                                                                                                                          | × 1,73: o gramado mais claro; 24,3 → 24,4                                                                |
| `tempestade`                | idem                                                              | —                                     | idem                                                                                                                                          | × 0,97; 20,5 → 22,4                                                                                      |
| `lente`                     | 1 direcional de 100 000 lx com sombra; céu físico                 | espaçamento 0,5 m                     | a qualidade da GI pelo perfil (g); o disco do sol declarado na luz                                                                            | × 1,00 (quadro 120); 39,8 → 53,4                                                                         |
| `dispersao`                 | idem                                                              | idem                                  | idem                                                                                                                                          | × 1,00; 44,2 → 58,3                                                                                      |
| `ondulacao`                 | idem                                                              | idem                                  | idem                                                                                                                                          | × 0,99; 57,6 → 70,1                                                                                      |
| `agua`                      | 1 direcional de 4,8 com sombra e disco; panorâmica a 0,075        | espaçamento 0,1 m, 3 cascatas, centro | o sol declarado na montagem, sem o laço nos registros (f); filtro temporal ligado (e). **A dispersão segue desligada** (ver abaixo)           | × 1,00 (quadro 120); 82,1 → 91,5                                                                         |
| `molhar`                    | 1 direcional de 1,2 com sombra e disco; hemisfério                | idem                                  | nada                                                                                                                                          | × 1,00; 86,8 → 93,7                                                                                      |
| `molharperto`               | idem                                                              | idem                                  | nada                                                                                                                                          | × 1,00; 61,5 → 59,2                                                                                      |
| `causticas`                 | idem                                                              | idem                                  | nada                                                                                                                                          | × 1,00; 80,2 → 87,0                                                                                      |
| `pendparada`, `pendagitada` | idem                                                              | idem                                  | nada (as cenas do smoke `fluidSurface`: a água sem absorção e sem dispersão declaradas)                                                       | × 1,00; 62,5 → 62,6 e 68,3 → 66,2                                                                        |
| `pendagitadasem`            | idem, cáusticas desligadas                                        | idem                                  | nada                                                                                                                                          | × 1,03; 64,3 → 62,7                                                                                      |
| `pendcoexistencia`          | idem                                                              | idem                                  | nada                                                                                                                                          | × 1,00; 61,0 → 64,3                                                                                      |
| `penddentro`                | idem                                                              | idem                                  | nada                                                                                                                                          | × 1,00; 92,2 → 117,3                                                                                     |
| `causticasvidro`            | 1 direcional de 100 lx com sombra                                 | 1 rebatimento, 1 cascata, centro      | o sol a 100 lx (era dividido por 40) com a exposição (−5,3 EV) e o ambiente declarados na mesma escala (f); a qualidade da GI pelo perfil (g) | × 1,00, imagem idêntica; 39,2 → 39,4                                                                     |
| `natureza`                  | 1 direcional de 100 000 lx com sombra e disco; céu físico         | espaçamento 0,4 m                     | a qualidade da GI pelo perfil (g)                                                                                                             | × 1,00 (quadro 200); 98,2 → 126,4                                                                        |
| `cornell`                   | 1 direcional de 100 lx com sombra                                 | espaçamento e centro da cena          | a qualidade da GI pelo perfil (g)                                                                                                             | × 1,00 (quadro 120); 12,1 → 21,3                                                                         |
| `dia`                       | 1 direcional de 100 000 lx com sombra; céu físico                 | idem                                  | idem                                                                                                                                          | × 1,01 (quadro 240); 17,2 → 29,7                                                                         |
| `nevoa`                     | idem, mais a névoa                                                | idem                                  | idem                                                                                                                                          | × 1,00 (quadro 120); 18,1 → 30,6                                                                         |
| `sprites`                   | 1 direcional de 3 com sombra; hemisfério                          | —                                     | nada                                                                                                                                          | × 1,01; 10,5 → 10,3                                                                                      |
| `pano`                      | idem                                                              | —                                     | nada                                                                                                                                          | × 1,00; 5,5 → 4,5                                                                                        |

**A dispersão da água está ligada** (2026-12-04; antes ficava desligada porque o respingo virava pontos roxos e
verdes: no quadro 70 da `agua`, 313 a 428 pixels claros e saturados de cor). A causa: numa interface perto do ângulo
crítico um canal de cor passava e o outro refletia, e cada um seguia um caminho — numa bolha de 1 a 2 cm isso não se
resolve no pixel. O motor passou a abrir o cone do pixel pela curvatura da superfície da água e só separa as cores
onde a diferença entre os ângulos críticos passa de meio pixel do cone (`789ee7e3`): 1, 0 e 0 pixels saturados de
cor nos quadros 70, 120 e final, com o mesmo brilho.

**O custo da GI pelo perfil.** As cenas fixavam a qualidade `medium`; no perfil alto (o padrão do app) a GI custa mais:
de 9 a 14 ms a mais por quadro nas cenas acima. No perfil médio a qualidade é a de antes.

## 2. App — materiais (`claflow-web/src/scenes/materiais.ts`, 34 cenas)

O estúdio (`studio`): três painéis retangulares com sombra, que giram, o hemisfério branco constante e a GI com
espaçamento de 0,5 m, sem a coleta na tela. A tenda (`tentLights`): o estúdio mais quatro luzes pequenas e o clarão da
lente. Em todas, a qualidade da GI passou a vir do perfil (g).

| Cena                      | Fontes                                                                                        | O que mudou além da GI                                                                                                  | Conferida                                    |
| ------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `vitrine-metais`          | a tenda; 1 direcional com sombra                                                              | as quatro faíscas, antes painéis de 22 cm sem sombra (a), são esferas de 5 cm com sombra, de mesma intensidade luminosa | × 1,00; 36,2 → 106,5                         |
| `vitrine-vidros`          | idem                                                                                          | idem                                                                                                                    | × 0,99; 151,4 → 287,8                        |
| `vitrine-gemas`           | idem                                                                                          | idem                                                                                                                    | × 0,99; 79,9 → 135,4                         |
| `vitrine-cristais`        | idem                                                                                          | idem                                                                                                                    | × 1,00; 90,3 → 167,8                         |
| `vitrine-metais-lavrados` | o estúdio; 1 direcional com sombra                                                            | —                                                                                                                       | × 0,98; 20,7 → 32,6                          |
| `vitrine-metais-acabados` | idem                                                                                          | —                                                                                                                       | × 1,00; 41,4 → 56,8                          |
| `vitrine-madeiras`        | idem                                                                                          | —                                                                                                                       | × 1,00; 37,1 → 51,2                          |
| `vitrine-madeiras-relevo` | idem                                                                                          | —                                                                                                                       | antes perdia a GPU (ver abaixo); depois 66,6 |
| `vitrine-tecidos`         | idem                                                                                          | —                                                                                                                       | × 0,98; 34,3 → 49,9                          |
| `vitrine-pedra`           | idem                                                                                          | —                                                                                                                       | × 1,00; 34,0 → 46,5                          |
| `vitrine-terra-plasticos` | idem                                                                                          | —                                                                                                                       | × 1,01; 33,4 → 45,7                          |
| `vitrine-plantas`         | idem                                                                                          | —                                                                                                                       | × 1,00; 46,3 → 58,7                          |
| `vitrine-translucidos`    | idem                                                                                          | —                                                                                                                       | × 1,00; 112,8 → 125,3                        |
| `vitrine-organicos`       | idem                                                                                          | —                                                                                                                       | × 1,00; 34,6 → 50,5                          |
| `vitrine-pavimentos`      | idem                                                                                          | —                                                                                                                       | × 1,00; 37,5 → 52,2                          |
| `vitrine-alvenaria`       | idem                                                                                          | —                                                                                                                       | × 1,00; 45,5 → 62,1                          |
| `materiais-metais`        | o estúdio                                                                                     | —                                                                                                                       | × 1,04; 36,8 → 50,5                          |
| `materiais-madeiras`      | o estúdio                                                                                     | —                                                                                                                       | antes perdia a GPU (ver abaixo); depois 79,1 |
| `pele-rosto`              | o estúdio a 0,12; 3 direcionais com sombra; a caixa de luz de 70 cm; panorâmica fora do fundo | a caixa de luz, antes sem sombra (b), projeta sombra                                                                    | × 0,99; 60,8 → 56,1                          |
| `pele-rosto-perto`        | idem                                                                                          | idem                                                                                                                    | × 1,00; 72,5 → 73,2                          |
| `olho-perto`              | idem                                                                                          | idem                                                                                                                    | × 1,00; 93,4 → 83,0                          |
| `boca-perto`              | idem                                                                                          | idem                                                                                                                    | × 0,99; 87,2 → 88,2                          |
| `pele-rosto-foto`         | idem                                                                                          | idem                                                                                                                    | × 1,00; 60,5 → 58,9                          |
| `pele-rosto-foto-perto`   | idem                                                                                          | idem                                                                                                                    | × 1,00; 74,8 → 90,7                          |
| `pele-rosto-escura`       | idem                                                                                          | idem                                                                                                                    | × 1,00; 60,6 → 70,0                          |
| `pele-rosto-gi`           | idem, GI com espaçamento 0,25 m e a coleta na tela                                            | idem                                                                                                                    | × 1,00; 132,3 → 176,7                        |
| `pele-rosto-luz-dura`     | o estúdio a 0,08; 2 direcionais com sombra; panorâmica fora do fundo                          | —                                                                                                                       | × 1,01; 64,2 → 58,7                          |
| `pele-rosto-luz-dura-sem` | idem                                                                                          | —                                                                                                                       | × 1,00; 63,5 → 57,9                          |
| `materiais-translucidos`  | 1 direcional de 6 com sombra (a contraluz), 1 de 1,6 sem sombra; hemisfério a 0,12; sem GI    | nada                                                                                                                    | × 0,98; 3,3 → 3,1                            |
| `materiais-relevo`        | o sol alto de 1,2, que é o do céu físico; a luz rasante de 3,5 com sombra                     | o sol alto, antes sem sombra (c), projeta sombra                                                                        | × 0,93; 46,3 → 57,8                          |
| `editado-pinho`           | idem, mais um painel a 5                                                                      | o sol alto e o painel, antes sem sombra (b, c), projetam sombra                                                         | × 0,98; 31,0 → 52,6                          |
| `editado-pintura`         | o sol de 3 com sombra, que é o do céu físico; 1 direcional de recorte de 1,2                  | —                                                                                                                       | × 0,99; 21,4 → 27,5                          |
| `editado-verniz`          | idem                                                                                          | —                                                                                                                       | × 1,00; 21,7 → 28,2                          |
| `editado-mistura`         | idem                                                                                          | —                                                                                                                       | × 1,00; 8,2 → 13,2                           |

**As faíscas custam.** As quatro luzes esféricas com sombra somam de 55 a 135 ms por quadro nas quatro vitrines da
tenda (a `vitrine-metais` de 36 para 106 ms). O custo está espalhado pela sombra de área, pelo reflexo traçado e pelo
desenho: são quatro luzes de área a mais em cada sistema. Trocar por luzes de foco com raio foi medido e desfeito (89 e
111 ms nas duas cenas medidas, e a cena 13 % mais escura).

**Um sol só, medido e desfeito.** Fazer da luz rasante o sol do céu físico em `materiais-relevo` e `editado-pinho`
deixava o quadro com 0,41 da luminância e o lado de sombra das peças preto (o céu de um sol a 12° é fraco e quente). Ficou
o sol alto como o sol do céu, agora com sombra, e a luz rasante como segunda fonte.

**O ambiente do rosto** (o hemisfério branco, os painéis e a panorâmica fraca somados): com a GI e a panorâmica na cena, os
estágios padrão retiram o hemisfério e a panorâmica é o único ambiente (spec 042, T055). Nada a mudar na cena.

**Defeito do motor achado e corrigido** (`cab1ce3a`): `vitrine-madeiras-relevo` e `materiais-madeiras` perdiam a GPU já
antes das mudanças, e a `editado-pinho` foi de 31 a 355 ms com o painel com sombra. O passe da luz que entra na
subsuperfície não tinha pré-passe de profundidade: numa malha densa cada fragmento tapado pagava a luz inteira e, para
a sombra de uma luz de área, um raio. Com o pré-passe, as três rodam (66,6, 79,1 e 52,6 ms).

## 3. Motor — vídeo (`src/__smokes__/videoScenes.ts`, 21 cenas)

São as cenas de onde vieram as do catálogo do app, com o mesmo código de montagem; receberam as mesmas mudanças e são
conferidas pelas do app.

| Cena                                             | O que mudou                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `lente`, `dispersao`, `ondulacao`                | a qualidade da GI pelo perfil; o disco do sol declarado na luz                                    |
| `causticasvidro`                                 | o sol a 100 lx com a exposição e o ambiente declarados; a qualidade da GI pelo perfil             |
| `natureza`, `cornell`, `dia`, `nevoa`            | a qualidade da GI pelo perfil                                                                     |
| `agua`, `molhar`, `causticas`, `pend*` (8 cenas) | nada (o `waterScene` do motor: sol de 1,2 com sombra e disco; a dispersão desligada, como no app) |
| `nuvens`, `pordosol`, `voo`, `sombrasnuvens`     | nada (sol de 100 000 lx com sombra e disco; exposição de −13 EV declarada)                        |
| `sprites`, `pano`                                | nada                                                                                              |

## 4. Motor — medição (`bench/scenes/`, 10 cenas)

O adaptador do clayflow no bench põe em toda cena uma direcional de π sem sombra (`bench/engines/clayflow.ts`), igual à
do adaptador do Three (a comparação entre motores pede a mesma luz). Nenhuma cena mudou.

| Cena                                          | Fontes e GI                                                                      | Por que não muda                     |
| --------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------ |
| `clouds` (meio dia, pôr do sol, voo)          | sol de 100 000 lx com sombra e disco; céu; nuvens; exposição de −11 EV declarada | sem contorno                         |
| `global-illumination` (sem GI, média)         | idem; GI `medium` na variante média                                              | a qualidade é o parâmetro da medição |
| `graph-geometry`, `surfaces`                  | 1 direcional de 1,1 sem sombra                                                   | sem contorno                         |
| `particles` (4 variantes com água)            | 1 direcional de 1,2 com sombra                                                   | sem contorno                         |
| `instances`, `rigid-bodies`, `unique-objects` | só a direcional do adaptador                                                     | sem contorno                         |
| `point-lights`, `skinned-characters`          | sem versão do clayflow                                                           | —                                    |

## 5. Motor — smokes (`src/__smokes__/`)

Um smoke mede um recurso; a cena dele é parte da medida. Mudou só o que é contorno e não é o que o caso mede.

| Smoke                                                                                                                                                                                                                                                        | O que mudou, ou por que não muda                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `materials` — a galeria (`gallery`)                                                                                                                                                                                                                          | os painéis do estúdio e o sol alto dos quadros de relevo, deslocamento e telhados projetam sombra (b, c). A qualidade `medium` da GI fica declarada: os tempos do caso foram medidos com ela. O caso roda igual com e sem a mudança: falham, nos dois, as medidas do contorno das peças deslocadas (`relevo`, `madeira-pinho`) e a do realce da folha (`folhas`) |
| `parametricSurfaces` — `lake`                                                                                                                                                                                                                                | o filtro temporal ligado (e); o sol de 4,8 e a panorâmica a 0,075 são os da cena `agua`, declarados na montagem. `lake` passa                                                                                                                                                                                                                                    |
| `support/waterScene.ts` (usado por `fluidSurface`, `fluidField`, `wetting`, `antialiasing`, `caustics`, `deviceFloor`)                                                                                                                                       | não muda: a dispersão desligada é o defeito anotado na seção 1                                                                                                                                                                                                                                                                                                   |
| `caustics` — `area`                                                                                                                                                                                                                                          | não muda: o caso mede o fluxo da cáustica do painel contra a direcional de mesma irradiância, e a sombra do painel não entra na medida                                                                                                                                                                                                                           |
| `antialiasing`                                                                                                                                                                                                                                               | não muda: o filtro temporal desligado numa medida é a própria medida (o rastro do sinal sem o filtro)                                                                                                                                                                                                                                                            |
| `sky` (`moon`, `two-lights`), `clouds` (`local-light`, `other-light`, `other-shadow`)                                                                                                                                                                        | não muda: o sol do céu apagado ao lado de outra luz é o que o caso mede                                                                                                                                                                                                                                                                                          |
| `lighting` (`rect-shadow`)                                                                                                                                                                                                                                   | não muda: o caso compara o painel com e sem sombra                                                                                                                                                                                                                                                                                                               |
| `globalIllumination`, `giNoise`, `fog`, `gpuTiming`, `deviceFloor`, `refraction`                                                                                                                                                                             | não muda: a qualidade, os rebatimentos e as cascatas da GI ficam declarados — os limites de cada caso foram medidos com eles                                                                                                                                                                                                                                     |
| `bigMesh`, `churn`, `drawCulling`, `extensionPoints`, `hdr`, `integration`, `multiApp`, `nodeGraphs`, `particles`, `pointCloud`, `readiness`, `render`, `softSurface`, `stress60s`, `transforms`, `virtualTextures`, `wetting`, `fluidField`, `fluidSurface` | sem contorno: direcionais, pontuais ou nenhuma luz, pelos tipos de luz                                                                                                                                                                                                                                                                                           |
| `adapterLimits`, `computeKernels`, `contactSet`, `dispatchCost`, `energy`, `fluidBehavior`, `limits`, `rayScene`, `rigidContacts`, `scale1m`, `shaderLibrary`, `softEnergy`, `time`, `trajectories`                                                          | sem luz                                                                                                                                                                                                                                                                                                                                                          |

## 6. Tempos por perfil

A mediana do tempo de GPU por quadro (ms), 1280 × 720, no estado novo, numa cena de cada família (as outras da família
têm as mesmas fontes e a mesma GI). No M4, 2026-12-03.

| Cena                    | Alto  | Médio | Baixo |
| ----------------------- | ----- | ----- | ----- |
| `nuvens`                | 13,7  | 13,4  | 11,6  |
| `cornell` (quadro 120)  | 21,3  | 11,9  | 8,9   |
| `lente` (quadro 120)    | 53,4  | 32,3  | 29,7  |
| `agua` (quadro 120)     | 91,5  | 60,0  | 52,1  |
| `natureza` (quadro 200) | 126,4 | 83,5  | 74,4  |
| `materiais-relevo`      | 57,8  | 44,7  | 43,9  |
| `vitrine-metais`        | 106,5 | 70,4  | 72,7  |
| `vitrine-gemas`         | 135,4 | 53,2  | 52,6  |
| `pele-rosto`            | 56,1  | 68,0  | 79,7  |

A `pele-rosto` ficava mais lenta no médio e no baixo: o rosto tem quatro luzes de área com sombra (os três painéis e a
caixa de luz) e o teto de luzes de área com sombra filtrada era 4, 2 e 1 por perfil — as que passavam do teto tinham a
sombra por um raio por pixel no desenho, mais caro que a filtrada.

### Depois das correções de tempo (2026-12-04)

Três mudanças no motor (`7864e07c`, `76f43725`, `f68bfb14`), medidas na `vitrine-gemas` por desligamento de cada parte:

- os pontos por luz de área num ponto atingido pela refração seguem a fração do pixel que o caminho carrega (a grade de
  4 só na fonte larga num caminho com ao menos um quarto do pixel);
- o raio de sonda da iluminação global escolhe uma fonte em vez de somar todas;
- a sombra filtrada das luzes de área atende oito luzes nos três perfis, as largas vistas do ponto; a fonte pequena
  (as faíscas de 5 cm) tem a sombra nítida por um raio por pixel no desenho (`fb9e01d4`: com as faíscas no filtro a
  sombra delas borrava) — 6 a 7 ms por faísca na `vitrine-metais` e na `vitrine-cristais`.

Perfil alto, 1280 × 720, quadro 40, ms de GPU por quadro:

| Cena               | Antes das correções | Depois | Antes da 042 |
| ------------------ | ------------------- | ------ | ------------ |
| `vitrine-metais`   | 106                 | 82     | 36           |
| `vitrine-gemas`    | 139                 | 92     | 59           |
| `vitrine-cristais` | 168                 | 134    | 90           |
| `vitrine-vidros`   | 288                 | 193    | 151          |

A `pele-rosto` fica em 62 / 54 / 53 ms no alto, no médio e no baixo. A `natureza` não muda (133 ms de mediana antes e
depois, no mesmo estado da máquina).

O que a `vitrine-gemas` ainda gasta acima da referência (59 ms, medida em 2026-12-04 com o motor e o app de antes da
042), por parte: a luz direta nos pontos opacos que a refração atinge, com as oito fontes e a sombra de cada uma
(~25 ms; a referência amostrava o centro dos painéis e não tinha sombra nas faíscas); a iluminação global na qualidade
alta do perfil (~11 ms; a cena fixava a média); as cáusticas das fontes locais (~14 ms com as faíscas). Medido e
descartado: escolher uma fonte nos caminhos abaixo de 5 % do pixel (2 a 4 ms, e o caminho deixa de ser recalculado com
a luz mudando).
