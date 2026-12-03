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
