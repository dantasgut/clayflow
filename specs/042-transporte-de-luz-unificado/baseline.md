# Baseline: o estado de partida da 042

**Data**: 2026-11-25 · **Ramo**: `feature/042-transporte-de-luz-unificado` (do `develop` em `4cb18458`)

## Verificação geral (`npm run ci`)

A primeira execução parou no lint: um erro em `src/elements/geometry/MeshGeometry.ts:144` (`let` que nunca é
reatribuído, da 011). Corrigido em `c4441342`. O resultado da segunda execução fica registrado abaixo.

| Etapa                     | Resultado                                                                                                                                       |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| lint                      | passa (0 erros) depois de `c4441342`                                                                                                            |
| formato                   | passa depois de `6abb2b22` (três arquivos da 011 estavam fora do formato)                                                                       |
| dependências circulares   | passa                                                                                                                                           |
| código morto              | passa                                                                                                                                           |
| tipos                     | passa                                                                                                                                           |
| testes de unidade         | sem medida limpa: rodaram enquanto as luzes já eram editadas (2 falhas não atribuídas); a medida é refeita com a árvore parada no fim da fase 2 |
| cobertura da documentação | passa                                                                                                                                           |
| build da biblioteca       | passa                                                                                                                                           |

**No fim da fase 2, com a árvore parada** (a medida limpa dos testes de unidade): lint, formato, dependências
circulares, código morto, tipos, documentação e build passam; nos testes de unidade, 2458 de 2461. As três falhas,
tratadas:

- só arquivos `shaders.ts` importam `.wgsl`: os dois módulos novos estavam fora dessa convenção — movidos;
- as duas variantes de `area_shadow_depth` (spec 013, com e sem amostras) sem a exceção registrada no teste de
  símbolos — já falhava no `develop`; registrada;
- `cloudWeather` por prazo: 154 s contra o limite de 120 s sob a cobertura; sozinho passa em 48 s.

## Ligações por estágio (T002)

Pela composição real (o layout que a C2 confere contra os limites do adaptador), numa cena com céu, sol com sombra,
névoa, um vidro por função de material e iluminação global. Onde há dois valores, o estágio foi composto duas vezes
(antes e depois de os contribuintes de luz entrarem).

| Estágio                     | Storage | Uniform | Textura amostrada | Textura de storage |
| --------------------------- | ------- | ------- | ----------------- | ------------------ |
| `refraction_queue`          | 2       | 1       | 1                 | 1                  |
| `refraction_chain_roots`    | 3       | 1       | 3                 | —                  |
| `refraction_chain_hit`      | 6       | 2       | —                 | —                  |
| `refraction_chain_light`    | 7 → 8   | 5 → 6   | 8                 | —                  |
| `refraction_chain_follow`   | 8 → 9   | 4 → 5   | 7                 | —                  |
| `refraction_chain_resolve`  | 8 → 9   | 4 → 5   | 8                 | —                  |
| `refraction_chain_change`   | 4       | 1       | 2                 | —                  |
| `refraction_chain_upsample` | 5       | 2       | 4                 | 5                  |
| `gi_trace`                  | 6       | 2       | 3                 | —                  |
| `gi_screen_trace`           | 8       | 3       | 3                 | —                  |
| `gi_cache_trace`            | 9       | 3       | 3                 | —                  |
| `gi_wave_direct`            | 8 → 9   | 4 → 5   | 2                 | —                  |
| `gi_change`                 | 3       | 1       | —                 | —                  |
| `froxel_inject`             | 3       | 2       | 3 → 4             | 1                  |
| `caustics_trace`            | 7 → 8   | 3 → 4   | 1                 | —                  |
| `forward` (material padrão) | 5 → 6   | 4 → 5   | 8 → 14            | —                  |

Leitura: os estágios de luz do traçado estão em 8–9 ligações de storage (o limite conhecido do piso é 10). A injeção
dos froxels tem folga (3). `refraction_chain_follow` e `refraction_chain_resolve` estão em 9: nenhuma ligação nova
cabe com folga neles. A escrita de pedidos de página e a lista de emissores entram nos estágios de luz
(`refraction_chain_light`, `gi_wave_direct`), que ficariam em 9–10 — conferir pela composição a cada tarefa.

## Tempo (vitrine das gemas, 1280 × 720, M4, sem tela)

| Refração  | Quadro                    |
| --------- | ------------------------- |
| ligada    | 50–56 ms (em geral 55 ms) |
| desligada | 20–22 ms (em geral 21 ms) |

Medido duas vezes em 2026-11-25 (com a máquina carregada e livre: o mesmo resultado). O contador é arredondado a
quadros inteiros por segundo.

## Smokes de partida

A medida de cada sistema é tirada logo antes da fase que o altera (só os casos do que vai mudar), para não rodar o
que não muda. Registro por fase:

| Fase               | Smoke e casos                   | Resultado                                                                                                                                    |
| ------------------ | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 2 (depois da T010) | `lighting`, todos os casos      | passa; `rect-shadow` erro médio 1,16 % (maior 1,94 %); `rect-travel` 0,59 %; `penumbra` 1,3–12,2 % do disco; `spot-shadow` borda a 3,7 mm    |
| 2 (depois da T010) | `refraction`: `sphere`, `lit`   | passam; pior erro 0,72 % e 2,09 % (limite 3 %)                                                                                               |
| 2 (depois da T010) | `refraction`: `glint`           | **falha, e já falhava no `develop` (`4cb18458`)**: 0,061 % de vagalumes contra o limite de 0,05 %; pior erro por região 5,07 % (limite 10 %) |
| 2 (depois da T010) | `globalIllumination`: `cornell` | passa; luz indireta a 0,5–1,1 % da referência por região                                                                                     |
| 2 (depois da T010) | `caustics`: `engine`            | passa; fluxo 0,9999× a referência, erro do padrão 3,0 %                                                                                      |

O caso `glint` entrou falhando por uma regressão da retomada da 011, achada por busca entre os registros: o
`e05490e3` (o detector de mudança das luzes na refração). O retrato vazio do começo da cena contava como mudança, e
toda cena passava os primeiros 12 quadros na reconstrução no lugar do valor exato. Corrigido na 042 (o primeiro
retrato não é mudança): 0,021 % de vagalumes, como antes do `e05490e3`.

Depois do estado das fontes (T011–T015, a refração e a GI lendo o detector único): `refraction` `sphere` 0,72 % e
`glint` 0,021 % de vagalumes; `globalIllumination` `cornell` 0,0–0,6 % por região; `lighting` `rect-travel` 0,57 %.
A vitrine das gemas no app: 20 quadros por segundo, sem erro de shader, a imagem com a luz girando como antes da fase
(as facetas firmes; o pente e os pontos coloridos seguem, para as fases 5 e 6).

O caso `rect-travel` do `lighting` alargava a luz escrevendo em `cones`; passou a escrever em `source`.

Fase 4, as superfícies emissoras (2026-12-02): antes da mudança, `globalIllumination` `emissive` a 1,7 % no pior
bloco (a nota da T025 da fase 3) e `furnace` a 0,3 % da série, com o pior pixel a 53 % (medido com os pontos de luz
desligados); depois, 1,0 % e 0,2 % (pior pixel 61 %).

### O que ficou sem medida de partida

A T001 pedia o resultado de partida de `giNoise`, `fog`, `sky`, `clouds`, `materials` e `hdr`. Eles não foram
medidos antes de os sistemas deles mudarem (as fases 7 e 8 e as tarefas T091 e T092), e o estado de partida não se
mede mais. O que há de cada um são os números registrados nas tarefas que os alteraram (`tasks.md`: T025, T060 a
T066, T091, T092). A bateria de fechamento (T075) compara com esta tabela onde ela tem a medida e, no resto, com
esses números.

## Tetos de valor (T005)

Classificação por leitura. **Corte no transporte** = a energia some antes de chegar a um alvo de imagem; **limite do
formato** = o teto está na escrita de um alvo meio-float (65 504) ou num sinal auxiliar.

| Onde                                                         | O que prende                           | Classe                                                             |
| ------------------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------ |
| `math/closure.wgsl:412` (`closure_sanitize`)                 | a emissão do fechamento a 65 000       | **corte no transporte** (vale também nos acertos de raio, em f32)  |
| `refraction/refraction_ends.wgsl:136-148`                    | o peso dos fins de caminho a 65 000    | **corte no transporte**, imposto pela codificação em meia precisão |
| `gi/gi_probe_blend.wgsl:18` (`gi_pack_rgb`)                  | a radiância e a irradiância das sondas | **corte no transporte**, pelo formato do acúmulo                   |
| `scene/environment/EnvironmentMap.ts:122`                    | os texels do mapa a ±65 504            | **corte na fonte**: o sol de um mapa HDR perde energia             |
| `forward_subsurface_irradiance.wgsl:30`                      | a irradiância que chega                | **corte antes do alvo** (redundante com o da linha 35)             |
| `sky/sky.wgsl:29,43` (`SKY_SUN_DISK_MAX`)                    | o disco do sol no fundo a 60 000       | limite do formato; o excesso é guardado à parte (`overflow`)       |
| `forward_background.wgsl:15,52`                              | o fundo                                | limite do formato                                                  |
| `forward.wgsl:195`                                           | a luz dividida pelo albedo             | limite do formato (sinal auxiliar da resolução temporal)           |
| `forward_subsurface_irradiance.wgsl:35`                      | a soma da irradiância                  | limite do formato                                                  |
| `presentation/flows/sky_composite.wgsl:39`, `shaders.ts:972` | a luminância das nuvens                | limite do formato (auxiliar)                                       |
| `presentation/flows/effects/bloom.wgsl`                      | os níveis do espalhamento da lente     | limite do formato                                                  |
| `refraction/refraction_media.wgsl:21`                        | os parâmetros do meio a ±65 504        | limite de codificação de parâmetro, não energia                    |

Cinco cortam energia no transporte e entram na T058: a emissão no fechamento, os pesos dos fins de caminho (saem com
a T048, em palavras de 32 bits), o empacotamento das sondas da GI, a conversão do mapa de ambiente e o primeiro teto
da subsuperfície. Só o disco do sol tem a energia acima do teto guardada à parte.

**Depois da T058 (2026-12-01)**: a emissão do fechamento não tem mais teto (o do formato fica na escrita da cor da
cena); a luz dos nós do registro dos fins é guardada com escala (até 60 000²) e os pesos seguem em meia precisão,
por serem frações do caminho; a imagem do mundo acima de 65 504 é guardada dividida por uma escala que a leitura
devolve; o primeiro teto da subsuperfície saiu. O empacotamento das sondas da GI fica como limite do formato: os
mapas são copiados para atlas `rgba16float` lidos com filtro, e um valor com escala à parte não se filtra.

## A bateria de fechamento (T075 e T076, 2026-12-03)

No registro `e8c4c40a`, um smoke por vez, sem tela, no M4.

**`npm run ci`**: lint (0 erros), formato (depois de acertar `src/__smokes__/fluidField.ts`), dependências
circulares, código morto, tipos, cobertura da documentação e build passam. Os testes de unidade, sob a cobertura,
tiveram 21 falhas e, sem ela, 6 — todas por prazo estourado, nenhuma de valor, com a máquina carregada pela indexação
do sistema; os cinco arquivos das 6 falhas, rodados sozinhos, passam (68 de 68). Na manhã do mesmo dia, com a máquina
livre, a suíte inteira passou (2554).

| Smoke                | Resultado                                                                                                                                                                                                                                                                   | Contra a partida                                                                                                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lighting`           | passa; `rect-travel` 0,57–0,59 %                                                                                                                                                                                                                                            | igual (0,59 %)                                                                                                                                                                              |
| `globalIllumination` | falha só `lights-turning`: 5,8 % na bateria, 4,9 % sozinho (limite 3 %; controle entre duas cenas paradas 0,5–0,9 %)                                                                                                                                                        | já aberto (T051: 3,2–4,4 %); `cornell`, `emissive`, `emitter-direct`, `area-by-area` e os demais passam                                                                                     |
| `giNoise`            | passa                                                                                                                                                                                                                                                                       | sem medida de partida                                                                                                                                                                       |
| `fog`                | falha só `timing`: 1,33 ms na bateria (limite 1,05); `area-beam` 3,1 % médio, 6,8 % pior                                                                                                                                                                                    | o tempo acompanha o estado da máquina: medido em seguida, 2,15 ms no `33ff9138` (antes das mudanças do dia) e 2,13 ms no `e8c4c40a`; a 041 já registrava 1,08–1,10 ms                       |
| `caustics`           | passa a referência e, um a um, `engine` (fluxo 0,9999×, erro do padrão 3,0 %), `spot`, `area`, `point-radius`, `water`, `shadow` e `ripple`                                                                                                                                 | igual (`engine` 0,9999×, 3,0 %)                                                                                                                                                             |
| `sky`                | passa                                                                                                                                                                                                                                                                       | sem medida de partida                                                                                                                                                                       |
| `hdr`                | passa                                                                                                                                                                                                                                                                       | sem medida de partida                                                                                                                                                                       |
| `clouds`             | falham `timing` `high-sun` (3,05 ms; limite 3) e `interior-timing` (2,13 ms; limite 0,5); os outros casos passam; `timing` alto / médio / baixo 1,98 / 1,59 / 0,86 ms                                                                                                       | o `interior-timing` já dava 1,99 ms no `develop` de partida (`4cb18458`), 2,14 ms antes da sombra das nuvens (`00aefe4f`) e 2,24 / 2,21 ms antes e depois das mudanças do dia: não é da 042 |
| `refraction`         | falham `gems-still` (1,50 %; meta 0,1 %), `lights-turning` (6,47 %; limite 3 %) e `lights-turning-glass` no modo temporal (3,33 %; com MSAA 0,69 %); os outros 40 casos passam; a refração na lente 29,6 / 13,3 / 13,6 ms (alto / médio / baixo)                            | os três já abertos nos mesmos valores (T042, T052); `sphere` 0,38 % (era 0,72 %)                                                                                                            |
| `materials`          | os casos antes do `gallery` passam; na execução inteira o `gallery` (a parte do relevo) e o `library-compose` não ficaram prontos no prazo (pipelines compilando); sozinhos, o `library-compose` passa e o `gallery` falha em `relevo`, `panos`, `folhas` e `madeira-pinho` | sem medida de partida; as do `gallery` falham com e sem as mudanças de luz nas cenas (PENDENCIAS, L9)                                                                                       |

**O `quickstart.md`** (T076): os testes de unidade da seção 1 passam; da seção 2, `source-seen` 1,51 %,
`source-through-glass` 1,24 %, `disc-light` 1,73 % (espelho) e 0,98 % (vidro), `sphere-light` 3,26 % (espelho; limite
4 %) e 0,90 % (vidro), `area-by-area` e `emitter-direct` passam; da seção 3, `gems-still` 1,50 %, `gems-turning` 30,7 %
de tremor, `lights-turning` 6,47 % (refração) e 4,9–5,8 % (luz rebatida) — os abertos; da seção 4, `area-beam`,
`spot`, `area`, `local-light`, `sun-once` e `auto-exposure` passam; a seção 5 é a tabela acima; a seção 6 está em
`scenes.md` (as 65 cenas do app, antes e depois). Os casos `disc-light`, `sphere-light` e `source-seen` ficam no smoke
`refraction`, não no `lighting`: os comandos do `quickstart.md` foram corrigidos.

**O tempo da `vitrine-gemas`** (SC-004; 1280 × 720, perfil alto, pelo gravador): 135 ms por quadro com as quatro
faíscas esféricas com sombra, 80 ms antes delas; a partida era ~55 ms. Não cumpre a SC-004 (PENDENCIAS, L7 e a linha
da 042).

### Depois do fechamento (2026-12-04)

- **`clouds` `interior-timing`**: os 1,99 ms "no `develop` de partida" da tabela foram medidos com a máquina lenta
  naquela hora. No mesmo estado da máquina: 1,25 ms no registro em que a 041 entrou (`12ce9375`), 1,22 a 1,34 ms nos
  registros da retomada da 011, 1,33 ms na base da 042 e 1,35 ms no estado atual. Não há regressão da 042 nem da 011; a
  diferença para os 0,36 ms registrados na 041 é do ambiente (máquina e navegador de hoje).
- **`refraction`**: `lights-turning` 4,0 a 5,2 % entre execuções (era 6,5 %), `lights-turning-glass` 3,3 % no temporal,
  `gems-still` 1,2 a 1,5 %; os outros casos iguais. O `lights-turning-glass` com MSAA varia entre execuções com o mesmo
  código (0,69, 1,49 e 1,92 %).
- **`fluidField`**: não estava na bateria. O caso `edge` falha desde o `1692fb1e` (PENDENCIAS, L10); os outros passam.
- **`antialiasing`**: os casos de imagem passam; os dois de tempo (`cost`, `presentCost`) oscilam em volta do limite
  com e sem as mudanças do dia.
- **`gems-still`** (`5ce1aa9c`): 0,15 % dos pixels mudam mais de 2 % entre quadros (era 1,2 a 1,5 %; meta 0,1 %). A
  resolução temporal passou a guardar 256 quadros no pixel parado (eram 64): com 128, 0,2 a 0,5 %; com 256 ou 512, o
  mesmo 0,15 %, porque o caso mede com 240 quadros acumulados.
- **`globalIllumination` `lights-turning`**: 4,6 a 5,8 % entre execuções (limite 3 %), sem mudança — as duas tentativas
  da T051 seguem sendo o que há.
- **Os acertos guardados das sondas de tela** (`gi_screen_kept.wgsl`, 2026-12-04): com uma luz mudando e a cena
  parada, cada sonda de tela recalcula a luz direta nos pontos onde os raios dela bateram da última vez e soma a
  diferença ao histórico, em vez de encurtá-lo. Medido no `lights-turning`, em três execuções de cada, contra a cena
  parada: o erro médio por região de 2,2 % para 2,0 %; a pior região de 6,7–8,4 % (o caso sem a peça, medido no dia)
  para 6,3–6,9 % (limite 3 %: segue falhando); com um rebatimento só, o ruído por pixel de 14 % para 9 % (o piso,
  entre duas cenas paradas, é 1,7 %). O `response` (a luz que acende) de 98,9 % para 99,8 % do convergido em 0,25 s. `stability`,
  `moving`, `cornell` e `budget` passam; no `budget` o tempo dos kernels com a peça recalculando todo quadro sobe de
  6,0–6,8 para 7,2 ms no perfil médio e de 18–23 para 25 ms no alto (relógio de parede, varia com a máquina); com as
  luzes paradas a diferença não se mede.
  O que sobra, medido: (1) a luz do segundo rebatimento em diante vem do cache nas superfícies, que continua com
  memória curta — com a diferença de todas as gerações o erro médio foi para 1,9 % e o pior caso não melhorou; (2) os
  raios raros que batem no teto colado à lâmpada trazem muita luz: a cena parada soma centenas de quadros e os tem, a
  cena com a luz andando quase nunca, e os dois blocos saem 2 a 3 % abaixo em toda variação (com e sem a peça, com um
  ou três rebatimentos, com e sem as sondas extras). PENDENCIAS, L11.
- **Os pontos de luz refletida** (`emitters_build.wgsl`, `emitters_reflected_main`; 2026-12-04): a causa do item (2)
  acima, confirmada baixando a lâmpada do `lights-turning` de 20 cm para 60 cm do teto — o caso passou (pior região
  1,0–1,3 %), o ruído por pixel caiu de 6,4 % para 3,3 % e a diferença entre duas cenas paradas iguais de 1,1 % para
  0,1 %. O conserto: a cada quadro, 256 raios saem das fontes pontuais, de foco e esféricas com sombra; o primeiro
  acerto de cada um vira um ponto de luz com a luz da fonte que a superfície reflete ali, e as sondas de tela e as
  células do cache o juntam pelo caminho das superfícies emissoras (`emitter_gather`, com raio de sombra). Para não
  contar duas vezes, a luz direta dessas fontes no acerto de um raio de sonda leva só a parte que não cabe aos pontos
  (`light_source_ray_part`: a mesma conta dos dois lados, pela distância do acerto à fonte e à origem do raio). As
  fontes de área em retângulo ou disco ficam fora (a luz delas de perto não é a do centro) e as sem sombra também.
  Com a luz mudando, o raio guardado de uma sonda lembra o ponto de luz que escolheu, e o motor lança de novo das
  fontes os raios daquele quadro (`emitters_then_main`) para recalculá-lo com a luz de agora — sem isso a luz dos
  pontos entrava atrasada (em blocos de 32 px, 3,2 % de erro, uma parede acima e a outra abaixo).
  Medido no `lights-turning`, em três execuções: pior região 2,2 a 2,6 % (limite 3 %: **passa**; antes 6,3–6,9 %), erro
  médio por região 1,2 % (antes 2,0 %), ruído por pixel 3,4 % (antes 7,8 %), duas cenas paradas iguais a 0,2 %. O
  `response` 98 a 101 % do convergido em 0,25 s; `stability`, `moving`, `cornell` e `budget` passam. No `budget` (só o
  sol, que não lança pontos) os kernels ficam em 19,8 / 6,3 / 4,1 ms nos três perfis, contra 18,4 / 6,1 / 4,0 de antes,
  dentro da variação da medida; o custo numa cena com fontes pontuais (um raio de sombra a mais por raio de sonda) não
  foi medido.
  O que foi medido e retirado: a mesma medida da mudança nas células do cache e a média da medida entre sondas
  vizinhas (registro `6a2901d2`). Antes dos pontos de luz baixavam o ruído por pixel de 7,8 % para 6,4 %; com eles não
  mudam o ruído e pioram o erro por região (médio 1,2 % contra 0,9–1,0 % sem elas, com a mesma memória). A memória da
  medida ficou em 0,7 (`GI_RESPONSE_SHIFTED`): com 0,8 a pior região chegava a 3,5 %, com 0,9 a 3,8 % — o erro cresce
  com a memória onde a luz está chegando, junto às quinas; a causa não foi achada (com a luz parada e a medida ligada à
  força não há desvio).
- **Os raios guardados lançados de novo com a cena mudando** (`gi_kept_retrace`; 2026-12-04): até aqui a medida da
  mudança só valia com a cena parada (um objeto que se mexia a desligava na cena inteira, e a luz rebatida voltava à
  memória curta). Agora, nos quadros de resposta a uma mudança da cena, a sonda de tela lança de novo os raios
  guardados em vez de recalcular a luz onde bateram — o objeto que entra ou sai do caminho do raio, a sombra dele nos
  pontos atingidos e a luz movida pela transformação dela entram na medida. Caso novo, `block-sliding` (a luz parada, o
  bloco baixo da caixa andando 5 mm por quadro, contra a cena parada com o bloco naquele ponto), em duas execuções:
  a pior região de 2,0–3,1 % para 1,3–1,8 % (limite 3 %), o ruído por pixel de 4,9 % para 3,2–3,5 %. Custo, medido no
  `budget` com a cena contando como mudada em todo quadro: os kernels de 19,4 / 6,3 / 4,1 ms para 24,8 / 7,5 / 4,3 ms
  nos três perfis; com a cena parada não muda (a geometria animada na GPU não conta como cena mudada).
- **A luz girando com a câmera andando** (caso novo `lights-walking`; 2026-12-04): a `lights-turning` com a câmera
  andando de lado 5 mm por quadro, contra a cena parada com a luz e a câmera naquele ponto. A sonda que sai do lugar
  fica sem a medida da mudança (os raios guardados são de outro ponto) e volta à histerese de resposta. Medido, em duas
  execuções: a pior região a 1,9–2,7 % (limite 3 %: passa) e o ruído por pixel a 4,0–4,6 %; o mesmo caso com a câmera
  parada dá 2,4–2,5 % e 3,8–4,0 %. A câmera andando custa meio ponto de ruído. Tentado e desfeito: a sonda aceitar os
  raios guardados da sonda anterior do mesmo ladrilho, na mesma superfície a até um ladrilho dali — 4,0–4,8 %, sem
  ganho. A versão maior (a medida de cada sonda anterior levada pelas vizinhas do histórico, com um conjunto de pontos
  de luz de então por idade) não foi construída: não há meio ponto de ruído que a pague.
