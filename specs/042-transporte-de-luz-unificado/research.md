# Research: Transporte de luz unificado com tipos de luz parametrizáveis

**Data**: 2026-11-25 · **Spec**: [spec.md](./spec.md)

O levantamento foi feito por leitura do código (três leituras independentes: luzes e sombras; traçado; meios,
cáusticas, nuvens e céu). Cada decisão cita o que foi lido. O que é inferência está marcado e vira tarefa de
conferência antes de ser usado.

## O que o código tem hoje (resumo dos fatos)

- **Pool `Light`** (`src/elements/scene/Light.ts:56-66`): `castShadow`, `intensity`, `range`, `position`, `direction`,
  `color`, `cones`, `axis`. O tamanho da fonte existe espalhado: `cones.z` (raio angular da direcional), `cones.w` (raio
  da pontual e da de foco), `cones.xy` (meias medidas da de área). Só a sombra por mapa o lê
  (`points/shadowContribution.ts:64-65`) e, na direcional, o `refraction_glint`. Não há campo de forma, de visibilidade
  a raios nem de perfil de emissão.
- **Incidência**: `light_incoming` (`points/lightContributions.ts:64-89`) é o ponto único de raios, névoa e desenho
  pontual; a de área vale **pelo centro**. O desenho integra a de área à parte (`scene_lighting_rect`,
  `closure_area_eval`: grade polar da GGX recortada contra o retângulo, erro medido ≤ 3 %).
- **Sombra**: direcional, foco e pontual pelo mapa virtual (um módulo só, `light_visibility_shadow`); a de área por
  raios a meia resolução com média de até 32 quadros, até 4 luzes (`AREA_SHADOW_MAX_LIGHTS`); os acertos de raio usam
  **um raio de sombra ao centro**, sem tamanho de fonte (`raytrace/ray_direct.wgsl:23-40`).
- **Fonte vista por raio**: só `refraction_lights_seen` (retângulo, no escape, sem oclusão) e `refraction_glint` (disco
  do sol em interface). A iluminação global só vê `scene_environment`. O disco do sol só existe em `sky_background`.
- **Emissão do material**: `closure_emitted` é somada onde um raio atinge a superfície (desenho, refração, GI). Não há
  amostragem de superfície emissora como fonte.
- **Dividir ou sortear**: só na cadeia da refração (`refraction_chain_follow_one`): 5 vagas por pixel, só a vaga 1
  divide; fora disso, roleta de Fresnel com piso 0,06. A GI segue um acerto por raio, sem interface.
- **Escolha entre muitas luzes**: reamostragem (`ray_direct`: 8 exatas, 8 candidatas), uniforme × contagem (dois laços
  de meio da refração, um da GI) e todas (névoa, desenho).
- **Meios**: a mesma Henyey-Greenstein escrita quatro vezes (`froxel_phase`, `gi_scatter_phase`,
  `refraction_phase_hg`, `cloud_hg`); três laços "luz no ponto do meio" com três sombras. **Nenhuma luz do pool ilumina
  as nuvens**: tudo é `sky.sun*`.
- **Cáusticas**: um caminho só (`Caustics`) para vidro e água. Só as direcionais nos slots 0–7 miram os alvos; foco e
  área caem no ramo da pontual isotrópica (sem cone, sem forma, a de área com a unidade errada).
- **Céu**: o `Sky` exige uma `DirectionalLight`; `SkyFlow.syncSun` copia direção e cor a cada quadro na CPU; o raio do
  disco está em dois lugares (`SUN_ANGULAR_RADIUS` fixo no céu e `cones.z` na luz). O `EnvironmentMap` só ilumina pelos
  raios.
- **Exposição**: `ToneMapping.exposure` em EV, aplicada na apresentação. Não há medição de luminância.
- **Mudança das luzes**: dois detectores (`gi_change.wgsl`, pelo canal 037; `refraction_lights_track`, fora dele),
  nenhum compara `cones` nem `axis`. Cada sistema grava a sua contagem a partir de `poolCount('Light')`.
- **Estado entre quadros fora do canal 037**: `refraction_stamps`, `refraction_ends`, `refraction_blocks`, os alvos
  `radiance`/`albedo`/`noise` da refração e o `hash` das cáusticas.
- **Restrições escritas**: ligações de storage por estágio (a GI precisa de 7; a luz foi separada em kernels próprios
  por isso); tamanho de shader (uma chamada de sombra por luz quebrou o compilador); tetos de valor por causa do alvo
  meio-float (emissão 65 000, disco 60 000, pesos dos fins 65 000).

## Decisões

### R1 — A declaração da fonte: um campo `source` no pool `Light`

**Decisão**: o pool ganha `source: vec4f` = `[medida a, medida b, forma, marcas]`. Forma: 0 sem área, 1 disco, 2
retângulo, 3 esfera. Marcas: bit 0 visível a raios. A direcional escreve o raio angular em `a` (forma 1); a pontual e
a de foco, o raio em `a` (forma 3); a de área, as meias medidas ou o raio e a forma. `cones` volta a ser só os cones
do foco; o canal da sombra de área sai de `cones.z` para `marcas`. As classes de borda mantêm o vocabulário
(`angularRadius`, `radius`, `size`); entra `AreaLight({ shape })`, e `RectLight` continua como a de retângulo.

**Racional**: hoje quatro lugares guardam o tamanho, e cada leitor precisa saber o tipo para achá-lo. Um campo lido
por um módulo só é o que permite a FR-002.

**Alternativas**: reaproveitar as palavras livres (`axis.w`, `direction.w`, `position.w`) — mantém o espalhamento;
um pool por tipo — multiplica ligações de storage, que são o limite apertado.

### R2 — Um módulo `light_source` para tudo o que depende da forma

**Decisão**: um módulo WGSL com: a incidência pelo centro (a `light_incoming` de hoje), o ponto da fonte para uma
amostra (`light_source_point`), o ângulo sólido da fonte vista de um ponto, a interseção de um raio com a fonte
(`light_source_hit`) e a luminância emitida. Desenho, acertos de raio, névoa, cáusticas, sombra de área e detector
usam só ele.

**Racional**: forma nova = um ramo neste módulo.

### R3 — A luz de área pela área em todo sistema

**Decisão**:

- **Desenho**: `closure_area_eval` passa a recortar a grade do lobo contra a forma (retângulo ou disco; a esfera vista
  de um ponto é um disco voltado para ele). A técnica e o erro medido (≤ 3 %) se mantêm.
- **Acertos de raio, névoa, luz no meio**: um ponto da fonte por amostra (sequência de baixa discrepância por pixel e
  quadro, como a sombra de área já faz), o raio de sombra até esse ponto e a resposta do fechamento naquela direção.
  Sem viés; o ruído é o que os filtros de cada sistema já tratam.
- **Sombra de área**: `area_shadow_trace` amostra pela forma (hoje os eixos do retângulo são fixos);
  `areaShadowsByEvent` deixa de filtrar por `RectLight`.

**Alternativas**: integral analítica também nos acertos de raio — 48 cantos por lobo e por luz em cada acerto;
recusada pelo custo. Manter o centro — é o defeito 1 do levantamento.

### R4 — Fonte vista por raio: no estágio de luz da onda, com oclusão

**Decisão**: a interseção do trecho de cada raio com as fontes visíveis é feita no kernel de luz que cada sistema já
tem (`refraction_chain_light_main`, `gi_wave_direct_main`), para todo registro da onda — acerto ou escape —, limitada
pela distância do acerto. O registro vazio (escape) passa a levar a origem e a direção; o do acerto, a distância na
carga. `refraction_lights_seen` e `refraction_glint` saem. O disco do sol entra em `scene_environment` para raios (a
mesma função do fundo), com o raio angular da luz.

**Racional**: os kernels de luz já ligam o pool `Light`; os de traçado e de continuação não têm folga de ligações
(`refraction_chain.wgsl:307-311`, `ProbeFlow.ts:204-212`). O laço é sobre a lista compacta das fontes visíveis, com
teto do perfil.

**Alternativas**: as fontes como instâncias na estrutura de raios — pede primitiva de retângulo e de disco, máscara
por instância (o raio de sombra acertaria a própria fonte) e emissão nas palavras da instância; fica registrada como
caminho se o teto de fontes visíveis crescer. Manter o teste só no escape — a fonte na frente de um objeto não era
vista.

### R5 — Uma regra para a luz de uma fonte num nó do caminho (amostragem múltipla)

**Decisão**: em todo nó (ponto opaco ou interface), a luz direta de cada fonte é a soma de duas estimativas com os
pesos da amostragem por importância múltipla (Veach 1995, heurística do balanço): a que amostra a fonte (R3) e a do
ramo seguido que a atinge (R4). Lobo mais largo que a fonte: pesa a amostragem da fonte. Lobo mais estreito (o
espelho, a faceta lisa): pesa o ramo que a atinge. O peso usa o ângulo sólido da fonte e a largura do lobo, sem
sorteio. Vale para a refração, o reflexo e a GI.

**Racional**: `refraction_glint` (amostra o disco na interface áspera) e `refraction_lights_seen` (o ramo que atinge
o painel) são casos particulares desta regra; hoje cada um vale para um tipo de luz.

### R6 — Dividir ou sortear: lobos delta nunca por sorteio

**Decisão**: numa interface lisa, os dois lobos são seguidos enquanto houver vaga; qualquer vaga pode dividir, e a
vaga livre é tomada por um contador atômico por pixel. Sem vaga, segue o lobo de maior peso e o outro termina como
truncado (a energia dele vai à luz de todas as direções, como já acontece no teto de interfaces). O sorteio fica só
para os lobos contínuos (a microfaceta áspera, a transmissão parcial), onde R5 cobre as fontes e o filtro trata o
resto. O número de vagas e o teto de interfaces são do perfil. A energia truncada por pixel é medida e tem limite nos
critérios.

**Racional**: os pontos coloridos são ramos delta escolhidos por sorteio que atingem uma fonte pequena e forte
(confirmado desligando as fontes). Um lobo delta não pode ser amostrado pela fonte; só o ramo o resolve.

**Alternativas**: limitar o valor da amostra — proibido (FR-015). Mais histórico — vira rastro com a luz girando
(testado em 2026-11-25). Roleta com vagas sobrando — é a regra de hoje.

**Risco**: mais ramos por pixel custam traçado. A vitrine das gemas gasta ~34 ms de ~55 ms na refração; a regra é
medida com 5 vagas antes de qualquer aumento. Se o custo passar do SC-004, a decisão volta ao mantenedor com os
números.

### R7 — Com as luzes mudando: guardar o caminho, recalcular a luz

**Decisão**: o registro por pixel passa a guardar todos os pontos em que a luz entra no caminho, não só os escapes:
o fim opaco de cada vaga (o registro do acerto da onda — ponto, normal, uv, largura, slot e classe —, a direção de
vista e o peso), o escape (origem, direção, peso) e os nós com luz direta. Com o detector (R10) acusando mudança, um
passe repõe os registros na onda, avalia os materiais por classe e roda o kernel de luz para todo pixel guardado;
`rest` deixa de existir. Os registros são uma série temporal por páginas do canal 037, como as sondas da GI.

**Racional**: FR-012 pede o chão visto através da gema com a luz de agora (o pente). O levantamento do traçado
confirma os passes necessários e que são até 4 vezes os pontos do kernel de luz de hoje, só nos quadros em que a luz
muda.

**Por conferir**: como a série por páginas da GI (`probes`) declara as páginas e o giro, para reaproveitar.

### R8 — Uma escolha entre muitas fontes

**Decisão**: a reamostragem de `ray_direct_lights` vira o módulo `light_choose`, usado pelos acertos de raio e pelos
três laços de meio. Os tetos (fontes exatas, candidatas) são do perfil. A névoa dos froxels usa a mesma regra acima
do teto de exatas (hoje percorre todas sem teto). O desenho continua percorrendo as vivas; a lista por região fica
fora desta spec (ver Fora do escopo do plano).

### R9 — Superfície emissora como fonte

**Decisão**: o material declara que emite (o grafo tem nó de emissão); a estrutura de raios marca as instâncias
emissoras e monta, na GPU e por evento (geometria ou material mudou), a lista delas com a área e a potência estimada
por triângulo. A lista entra no mesmo buffer das fontes, como entradas internas. A luz direta de um emissor: escolhe
o emissor e o triângulo pela potência, um ponto nele, o raio de sombra, e a emissão avaliada pelo material naquele
ponto (registros a mais na onda, avaliados pelo kernel da classe). O acerto por um ramo continua somando
`closure_emitted`; R5 pesa as duas.

**Racional**: FR-001a; hoje um emissor pequeno só ilumina por acaso.

**Risco**: é a parte de maior incerteza de custo e de ligações. Fica numa fase própria, depois das fontes
declaradas, e é medida antes de ligar por padrão.

### R10 — Um estado das fontes: contagem e detector

**Decisão**: o Resource `LightState` — a contagem, a lista compacta das fontes visíveis, e por fonte o quadro da
última mudança — calculado na GPU por um Flow, com o retrato anterior numa série 037. Compara todos os campos
(também `source` e `cones`). `gi_change` e `refraction_lights_track` passam a lê-lo; as contagens próprias saem.

### R11 — Uma fase e uma luz no meio

**Decisão**: o módulo `medium_phase` (Henyey-Greenstein, a mistura com Draine das nuvens, Rayleigh,
Cornette-Shanks), escolhida pelo meio; `RayVolumeScatter` passa a levar a fase, não só a anisotropia. O módulo
`medium_light` — a luz das fontes num ponto do meio, com R3, R8 e a sombra por raio quando a estrutura está ligada e
pelo mapa quando não — substitui os três laços. As nuvens mantêm a sombra e o transporte próprios do sol e ganham as
outras fontes por `medium_light`, com teto do perfil.

### R12 — Cáusticas por forma de fonte

**Decisão**: a emissão dos fótons usa `light_source` (o cone do foco, a área com cosseno, o raio da pontual), mira os
alvos também nas fontes locais, calcula a potência na unidade de cada tipo e borra pelo tamanho da fonte; a
restrição aos slots 0–7 dá lugar à lista compacta das fontes com alvo. Ambiente e superfícies emissoras não emitem
fótons nesta spec: a cáustica deles vem do caminho traçado. Fica como limite declarado.

### R13 — Sol declarado uma vez, ambiente como fonte

**Decisão**: o raio do disco é o `source` da direcional; o céu o lê na GPU pelo slot do sol (sai a cópia por quadro na
CPU de `SkyFlow.syncSun`). O disco entra em `scene_environment` (R4). O `EnvironmentMap` passa a contribuir a
`scene_ambient_lighting` e a `scene_ambient` com a irradiância e o especular pré-filtrados do mapa, preparados na GPU
quando o mapa muda. O sol de um mapa não é extraído: a luz dele entra pela integral do mapa, sem sombra nítida.

**Por conferir**: por que as cenas com vidro ou GI desligam `sunDisk`.

### R14 — Exposição automática e os tetos de valor

**Decisão**: medição da luminância média logarítmica do alvo da cena na GPU (redução), adaptação numa série 037,
`ToneMapping.auto`. Os tetos de valor são classificados: os que existem por causa do alvo meio-float ficam e são
documentados como limite do formato; os que cortam energia no meio do transporte (os pesos dos fins de caminho, a
emissão no fechamento) são retirados ou trocados por formato que comporte o valor.

**Risco**: a escala física com o disco do sol (~10⁹ cd/m²) não cabe em meio-float; se a classificação mostrar que o
teto esconde energia visível, a saída é a pré-exposição do alvo da cena, que é peça à parte e volta ao mantenedor.

### R15 — Estado entre quadros pelo canal 037

**Decisão**: `refraction_stamps`, `refraction_blocks`, os registros dos fins e o `hash` das cáusticas passam a séries
do canal 037 (R7), ou recebem exceção registrada em Complexity Tracking com a justificativa medida. Nenhum fica como
está sem registro.

### R16 — Orçamentos no perfil

**Decisão**: `RENDER_PROFILES` ganha: vagas por caminho, fontes exatas e candidatas, fontes visíveis a raios, pontos
de espalhamento por trecho, fontes nas nuvens, quadros do detector, e os parâmetros da GI que hoje só a cena dá
(`bounces`, `cascades`, `probeSpacing`, `screenGather`). A cena só diverge declarando.

### R17 — A sombra no mesmo sistema

**Fatos**: há quatro respostas para "quanto da fonte se vê deste ponto". O mapa virtual (direcional, foco, pontual),
com penumbra pelo tamanho; os raios a meia resolução com média temporal para a de área, até 4 luzes, só retângulo e
só para o pixel visível (quem pergunta fora da tela cai num raio ao centro, `area_shadow_read.wgsl:37-42`); um raio
de sombra à direção ou ao centro, sem tamanho de fonte, nos acertos de raio (`ray_direct.wgsl:23-40`); e as sombras
próprias das nuvens e da água, só para o sol ou só para direcionais. A sombra de sprite é opção do material,
desligada por padrão.

**Decisão**: um contrato só, `light_visibility(fonte, ponto, normal)` com a transmissão do meio por
`light_transmission`, e dois métodos atrás dele escolhidos pelo motor: o mapa virtual onde o ponto está nas páginas
da fonte, e o raio até um ponto amostrado da fonte (`light_source_point`, R3) em todo o resto — acertos de raio,
névoa, meio, e qualquer ponto fora da tela. A penumbra sai do tamanho em `source` nos dois. A sombra de área por
raios continua para o pixel visível e passa a valer para toda forma. A superfície emissora usa o raio até o ponto
amostrado (R9). As nuvens e a água mantêm as estruturas próprias do sol e respondem pelo mesmo contrato para as
outras fontes (por `light_transmission`). Os tetos (vistas de mapa, luzes de área com sombra) continuam no perfil,
com o aviso `shadowUnavailable`. Tudo o que entra na estrutura de raios tapa luz para os raios; o que entra no mapa
tapa no mapa — a lista do que entra em cada um é conferida e igualada (sprites, partículas, a água).

**Alternativa**: só raios para tudo — a sombra do sol em cena aberta por raio em resolução cheia custa mais que as
páginas e perde o cache; recusada. Só mapa — não responde à fração visível de uma fonte extensa (decisão R5 da 013).

**Por conferir**: a lista do que tapa luz em cada método (o que entra nas páginas do mapa e o que entra na
estrutura de raios) e onde divergem.

## Pontos por conferir antes de usar (tarefas de leitura)

1. A série por páginas da GI como modelo para os registros dos fins (R7).
2. Se a névoa dos froxels tem a estrutura de raios ligada (R3, R11).
3. Por que o rosto mantém os painéis a 0,12 com a sombra de área da 013.
4. Por que `sunDisk` fica desligado nas cenas com vidro ou GI (R13).
5. As ligações de storage por estágio antes e depois de cada fase, pela composição real.

## Correções à spec que o levantamento trouxe

- "Dois caminhos para a cáustica" não vale mais: vidro e água já passam pelo mesmo `Caustics`. O defeito real é a
  emissão por tipo de fonte (R12).
- Nuvens: confirmado que só o sol as ilumina (R11).
