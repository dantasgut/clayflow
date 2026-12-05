# Data Model: Transporte de luz unificado

**Spec**: [spec.md](./spec.md) · **Pesquisa**: [research.md](./research.md)

## Luz (pool `Light`)

O que já existe mais um campo. Os campos de hoje mantêm o significado, salvo onde indicado.

| Campo        | Tipo  | Conteúdo                                                                             |
| ------------ | ----- | ------------------------------------------------------------------------------------ |
| `kind`       | u32   | 0 direcional, 1 pontual, 2 de foco, 3 de área (como hoje)                            |
| `castShadow` | u32   | como hoje                                                                            |
| `intensity`  | f32   | lux (direcional), candela (pontual, foco), cd/m² (área) — como hoje                  |
| `range`      | f32   | como hoje                                                                            |
| `position`   | vec4f | como hoje                                                                            |
| `direction`  | vec4f | como hoje                                                                            |
| `color`      | vec4f | como hoje                                                                            |
| `cones`      | vec4f | **só** os cones do foco (interno, externo); deixa de levar tamanho e canal de sombra |
| `axis`       | vec4f | o eixo da largura da de área (como hoje)                                             |
| `source`     | vec4f | **novo**: `[a, b, forma, marcas]`                                                    |

`source` por tipo:

| Tipo       | `a`                  | `b`         | `forma`       | Padrão que mantém o resultado de hoje |
| ---------- | -------------------- | ----------- | ------------- | ------------------------------------- |
| Direcional | raio angular (rad)   | —           | 0 ou 1 disco  | 0 (sem disco)                         |
| Pontual    | raio (m)             | —           | 0 ou 3 esfera | 0                                     |
| De foco    | raio (m)             | —           | 0 ou 3 esfera | 0                                     |
| De área    | meia largura ou raio | meia altura | 1, 2 ou 3     | 2 retângulo                           |

`marcas` (bits, guardados como inteiro no float): bit 0 visível a raios; bits 8–15 o canal da sombra de área + 1.

**Validação** (na borda, com erro explícito): medidas ≥ 0; forma compatível com o tipo; a de área com medida > 0; o
pedido fora do suportado gera o evento de aviso, como `shadowUnavailable`.

## Classes de borda

| Classe             | Parâmetros de autoria                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `DirectionalLight` | os de hoje; `angularRadius` (o disco), `visible`                                                                                  |
| `PointLight`       | os de hoje; `radius`, `visible`                                                                                                   |
| `SpotLight`        | os de hoje; `radius`, `visible`                                                                                                   |
| `AreaLight`        | `shape: 'rect' \| 'disc' \| 'sphere'`, `size` ou `radius`, `position`, `direction`, `right`, `intensity`, `castShadow`, `visible` |
| `RectLight`        | como hoje (a `AreaLight` de retângulo)                                                                                            |

`visible` tem padrão `true` nas fontes com área e não tem efeito nas sem área.

## Estado das fontes (`LightState`)

Resource de cena, um por cena.

| Parte      | Conteúdo                                                                                 | Entre quadros |
| ---------- | ---------------------------------------------------------------------------------------- | ------------- |
| `params`   | a contagem das fontes; a contagem das visíveis a raios; o quadro                         | não           |
| `visible`  | a lista compacta dos slots das fontes visíveis (teto do perfil)                          | não           |
| `changed`  | por fonte, o quadro da última mudança                                                    | série 037     |
| `snapshot` | o retrato dos campos de cada fonte no quadro anterior (todos, também `source` e `cones`) | série 037     |

Transições: uma fonte que entra, sai ou muda qualquer campo além da folga grava o quadro em `changed`. Folgas: as da
GI de hoje (3 %, 1°, 1 cm), conferidas contra as da refração (0,5 %, 0,02°, 1 mm) na fase A — fica a mais apertada que
não dispare com o ruído numérico.

## Vistas da fonte (a sombra)

Uma estrutura só de páginas por fonte (o `LightViewAtlas`): a tabela, a série 037, a alocação, o orçamento por quadro e
os pedidos são comuns. Cada vista declara o seu tipo:

| Tipo de vista      | Dado por texel                                | Quem produz            | Residência                         | Fontes                                      |
| ------------------ | --------------------------------------------- | ---------------------- | ---------------------------------- | ------------------------------------------- |
| Opaco              | a profundidade do primeiro opaco              | rasterização           | por pedido; reserva grossa da cena | direcional (1 vista), foco (1), pontual (6) |
| Meio em coluna     | os nós de espessura óptica do trecho (nuvens) | integração por cálculo | a janela residente; erro medido    | qualquer direcional                         |
| Meio em intervalos | a entrada e a saída do meio, o Fresnel (água) | marcha do campo        | a janela do volume                 | qualquer direcional                         |

Por vista: o tipo, o referencial (a série `ShadowMatrix`), a faixa na tabela, o tamanho da página e a escala, o
número de níveis.

**Pedido**: de qualquer ponto — o pixel visível, o acerto de um raio, o ponto da névoa —, com o nível pela pegada de
quem pergunta. Os pedidos acumulam na fatia que o quadro seguinte lê.

**Leitura**: `light_visibility` (o que é opaco) e `light_transmission` (o que o meio deixa passar) por fonte e por
ponto. Devolve também "sem página"; quem pergunta usa então o raio até a fonte naquele quadro.

**Fonte extensa** (de área, superfície emissora): não tem vista; a fração visível vem do raio até um ponto amostrado
da fonte. Para o pixel visível, a série por luz da sombra de área (spec 013) continua.

**O que tapa luz**: o mesmo conjunto nas páginas e na estrutura de raios — `castsShadow` vale nos dois.

## Registro do caminho (refração e reflexo)

Série 037 por páginas (ladrilhos de 8 × 8 pixels; só os ladrilhos com pixel traçado têm página). Por pixel traçado,
até `N` pontos de luz (`N` = vagas do perfil):

| Tipo de ponto     | O que guarda                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------- |
| Escape            | a origem (relativa à câmera), a direção, o peso                                                     |
| Fim opaco         | o registro do acerto da onda (ponto, normal, uv, largura, slot, classe), a direção de vista, o peso |
| Nó com luz direta | o ponto, a normal, a direção de vista, o peso, a classe (a interface áspera, o meio)                |

Mais o quadro do traçado (a validade pelo carimbo) e a parte da luz que vem de caminhos com sorteio (reconstruída
pela média dos representantes, como hoje). Sem teto de valor nos pesos.

Os carimbos e o registro dos blocos passam a séries do mesmo canal.

## Emissores

| Parte          | Conteúdo                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------- |
| Marca          | na instância da estrutura de raios: a função `material` dela declara o lobo de emissão              |
| Lista          | as instâncias com a marca vêm primeiro na estrutura de raios (`RayScene.emitterCount` delas)        |
| Pontos de luz  | por quadro, até 1024 pontos sorteados nas superfícies delas: posição, face, radiância, área         |
| Área por fonte | por instância, a área que emite no quadro (o peso entre os pontos e o raio que atinge a superfície) |

Como ficou (2026-12-02, T033 a T035): a marca e a ordem são da CPU, no evento em que o material entra ou a função
muda. Os pontos são da GPU, a cada quadro, sem estado entre quadros — o ponto que se move, a malha que se deforma e a
emissão que muda no tempo valem no quadro. Eles entram como registros na onda dos acertos da iluminação global (o
kernel de cada classe avalia o material no ponto) e ficam nela: nenhum recurso e nenhuma ligação a mais. A tabela de
potência acumulada por triângulo não foi feita: o triângulo é escolhido pela área entre quatro sorteados, e quem
ilumina escolhe o ponto pela regra comum das luzes (`light_choose`), pelo que cada candidato mandaria ao ponto.

## Meio

`RayVolumeScatter` passa a levar a fase: o tipo (Henyey-Greenstein, mistura com Draine, Rayleigh, Cornette-Shanks) e
os parâmetros dela, no lugar de só a anisotropia.

## Exposição

| Parte         | Conteúdo                                                    | Entre quadros |
| ------------- | ----------------------------------------------------------- | ------------- |
| `ToneMapping` | `exposure` (EV, como hoje), `auto`, `compensation`, a faixa | não           |
| Medição       | a luminância média logarítmica do alvo da cena              | não           |
| Adaptação     | a exposição corrente                                        | série 037     |

## Perfil do renderizador (`RENDER_PROFILES`)

Campos novos, por perfil:

| Campo                                                     | Hoje (fixo)                  |
| --------------------------------------------------------- | ---------------------------- |
| vagas por caminho                                         | 5 (`REFRACTION_CHAIN_SLOTS`) |
| fontes exatas, candidatas                                 | 8, 8 (`ray_direct.wgsl`)     |
| fontes visíveis a raios                                   | — (novo)                     |
| pontos de espalhamento por trecho                         | 4 (refração), 1 (GI)         |
| fontes nas nuvens                                         | 0 (só o sol)                 |
| quadros do detector                                       | 12 (refração), 16 (GI)       |
| GI: `bounces`, `cascades`, `probeSpacing`, `screenGather` | só pela cena                 |

**Como ficou** (T013, T067, T068; 2026-12-03):

- `globalIllumination` ganhou `bounces`, `cascades`, `probeSpacing` e `screenGather` (3, 3, 1 m, ligada nos três
  perfis). A cena que fixa um deles na `GlobalIllumination` vale por cima.
- `transport` (`TransportBudget`): `pathSlots` (8; de 5 a 8), `exactLights` (8), `lightCandidates` (8), `scatterSteps`
  (4, a refração) e `scatterSamples` (1, a GI). São `override` no WGSL e chegam aos kernels na preparação.
- Fora do perfil, por não terem leitor: o teto das fontes visíveis a raios, um teto de fontes nas nuvens e os quadros do
  detector.
