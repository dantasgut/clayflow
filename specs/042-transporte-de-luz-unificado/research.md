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

**Como ficou** (2026-12-02): a luz de uma superfície emissora continua chegando pela iluminação global, como antes;
o que mudou é que quem junta a luz de uma superfície (a sonda de tela, a célula do cache) sorteia pontos nas
superfícies emissoras e traça um raio de sombra até o escolhido, em vez de depender de um raio achá-las. A mesma luz
tem dois caminhos — os pontos e o raio que atinge a superfície —, e cada um leva um peso que soma 1 com o outro
(`emitter_sampled_weight`): a superfície pequena ou distante fica com os pontos, a grande e próxima com o raio. Os
pontos moram na onda dos acertos da iluminação global: nenhuma ligação nova. Não entrou: a luz direta dos acertos e a
dos meios não amostram as superfícies emissoras (a luz delas chega ali pela irradiância guardada), e na imagem
principal a sombra de uma superfície emissora tem a resolução das sondas de tela.

### R10 — Um estado das fontes: contagem e detector

**Decisão**: o Resource `LightState` — a contagem, a lista compacta das fontes visíveis, e por fonte o quadro da
última mudança — calculado na GPU por um Flow, com o retrato anterior numa série 037. Compara todos os campos
(também `source` e `cones`). `gi_change` e `refraction_lights_track` passam a lê-lo.

**Feito (fase 2)**: a série `LightState.state` (duas fatias) com dois retratos por luz — a folga fina (0,5 %, 0,02°,
1 mm: o que muda a imagem; a refração a usa) e a larga (3 %, 1°, 1 cm: a que a GI já usava, para não abrir a resposta
dela com o sol que anda devagar). **A contagem**: a origem já era uma (`poolCount('Light')` da C2); as cópias no
uniform de cada sistema ficam, porque lê-la da série custaria uma ligação de storage em kernels que estão em 8–9 de 10. O detector da sombra de área era uma chave de texto por luz montada na CPU a cada quadro
(`AreaShadowFlow.ts`): trocado pela leitura de `light_changed` na média temporal, na GPU (fase 2).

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

### R17 — A sombra no mesmo sistema: vistas da fonte por páginas

**Fatos** (leitura de 2026-11-25):

- Há três estruturas para "quanta luz desta fonte chega aqui": o mapa virtual dos opacos (profundidade, páginas de
  128², até 16 níveis, pedidos pela profundidade da tela com um quadro de atraso, até 16 vistas); as páginas das
  nuvens (16 nós de espessura óptica por coluna, 8 níveis de 50 m a ±294 km, todas residentes, invalidação por erro
  medido, só o sol); o mapa de luz da água (intervalos de água e Fresnel, uma grade de 512² refeita todo quadro, até 2
  direcionais; o resto marcha).
- O que as três já compartilham: a série por páginas da 037, a alocação (`page_alloc`), o orçamento por quadro, a
  janela em volta da câmera com endereço toroidal. O que difere: o dado guardado, quem o produz (rasterização,
  integração, marcha), a política de residência (pedidos ou janela inteira) e a escala.
- Um ponto fora da tela não lê a sombra por páginas de forma confiável: os acertos de raio nem tentam
  (`ray_direct.wgsl:3`); a reserva grossa é só o nível mais grosso e só nas colunas que cruzam o frustum
  (`shadow_pages.wgsl:398-401`); sem página a leitura devolve 1, luz sem sombra.
- O único escritor de pedidos é o `ShadowRequestFlow`, que esvazia a fatia antes de marcar; o nível sai da distância
  à câmera, não da pegada de quem pergunta.
- O que tapa luz diverge: `castsShadow = false` tapa nos raios e não no mapa; corpos de partículas tapam nos raios por
  padrão e no mapa só com a opção ligada.
- A 041 recusou o mapa virtual para as nuvens por ele ser "binário e por páginas da geometria" (041 R11); a 013 recusou
  o mapa para fonte extensa (013 R5).

**Decisão**: uma estrutura só, as **vistas da fonte**. Cada fonte com sombra declara as suas vistas; toda vista usa a
mesma tabela de páginas, a mesma série 037, a mesma alocação, o mesmo orçamento por quadro e o mesmo mecanismo de
pedidos. O que varia por **tipo de vista** é declarado, não é outra máquina:

| Tipo de vista      | Dado por texel                          | Quem produz            | Residência                    |
| ------------------ | --------------------------------------- | ---------------------- | ----------------------------- |
| Opaco              | profundidade do primeiro opaco          | rasterização           | por pedido                    |
| Meio em coluna     | nós de espessura óptica (nuvens)        | integração por cálculo | janela residente, erro medido |
| Meio em intervalos | entrada e saída do meio, Fresnel (água) | marcha do campo        | janela do volume              |

1. **Pedido de qualquer ponto, no nível que ele precisa**: os kernels de luz dos acertos (refração, reflexo, GI) e a
   névoa gravam pedidos, com o nível pela pegada do cone no ponto (variante de `sv_level` pela largura). Os pedidos
   acumulam na fatia que o quadro seguinte lê (sai o esvaziamento no meio do quadro). A leitura devolve também "sem
   página", e então quem pergunta usa o raio até a fonte naquele quadro. Um quadro de atraso, como na tela.
2. **A reserva grossa cobre a cena**, não só o frustum: um ponto qualquer acha ao menos o nível grosso.
3. **Fonte pequena (direcional, foco, pontual)**: a resposta é a página, em todo sistema, com a penumbra pelo tamanho
   em `source`. O raio de sombra dos acertos fica só como recurso de espera.
4. **Fonte extensa (de área, superfície emissora)**: a fração visível por raio até um ponto amostrado da fonte (R3);
   a página não dá essa fração (013 R5). É o mesmo contrato, com o método escolhido pelo motor.
5. **Nuvens como tipo de vista, com o ganho da 041 preservado**: os nós por trecho (e não a extinção média), as 8 × 8
   páginas por nível, a média da transmitância e não da espessura, o sol por página, o referencial que anda com o
   vento, os degraus do texel com a troca misturada, as provas de erro no mesmo passe. Os casos `far-cloud`, `beam-gap`,
   `sunset` e os tempos da 041 são o critério. Vale para qualquer direcional (o sol, uma lua), não só `sky.sunSlot`.
   As fontes locais através de nuvens seguem pela marcha (limite declarado).
6. **Água como tipo de vista** (a iluminação, não a física): o mapa de intervalos na estrutura comum, para qualquer
   direcional. Autorizado pelo usuário em 2026-11-25: "Água também deve usar o sistema de iluminação integrado". A
   física dela (partículas, superfície, campo) não muda.
7. **O que tapa luz é igual nos dois métodos**: `castsShadow` vale para as páginas e para os raios; os corpos de
   partículas e os sprites tapam nos dois pelo mesmo padrão.

**Racional**: a recusa da 041 era ao dado binário, não às páginas; com o tipo de vista declarando o dado e quem o
produz, a máquina comum (tabela, série, alocação, orçamento) passa a ser uma só, como a regra do projeto pede.

**Riscos**: o teto de ligação do atlas (128 MB no piso; o volume de espessura das nuvens perto da câmera tem 93 MB
sozinho) — os tipos de vista podem precisar de reservatórios separados sob a mesma tabela; páginas de tamanhos
diferentes (128² e 16²) na mesma alocação; os pedidos dos acertos disputando as 256 páginas por quadro; as ligações
de storage nos kernels de luz para gravar pedidos; raios sorteados não repetem o ponto de um quadro para o outro (o
pedido tem de valer para a região, não para o ponto).

**Alternativas**: só raios para tudo — perde o cache e custa mais em cena aberta. Manter três estruturas — é a
estrutura paralela que o projeto proíbe.

## Pontos conferidos na fase 1 (leitura, 2026-11-25)

1. **A série por páginas da 037** (T003): o descritor `storage-rw` com `history: { depth: 1, pages: { record } }`
   (`GlobalIllumination.ts:350-358`; em buffers de trabalho, `paged(wordBuffer(...), record)`,
   `ProbeFlow.ts:543-588`). Vale para buffer de palavras e para textura; aceita `offset` para um cabeçalho
   (precedente: `LightViewAtlas.ts:396`). A C2 dá um carimbo por página e um relógio com a época: a página vale quando o
   carimbo é igual à época; `slot.invalidate()` sobe a época; a realocação invalida. Não há fatia anterior: o kernel
   lê e escreve o mesmo buffer. A alocação ladrilho → página continua do produtor. **Consequência**: os registros dos
   caminhos da refração já têm a forma certa (páginas por ladrilho num buffer de palavras); a migração é declarar o
   descritor como série por páginas e trocar a época e a validade feitas à mão pelos carimbos e pelo relógio da C2.
   Custo: uma ou duas ligações a mais no kernel (os carimbos em storage, o relógio em uniform).
2. **A injeção dos froxels** (T003): por conta própria não liga a estrutura de raios (`media/shaders.ts:417-435`).
   Passa a ligá-la (+2 de storage) quando há luz de área com sombra, porque `light_visibility` cai no raio
   (`area_shadow_read.wgsl:38-43`). Piso de 3 ligações de storage; cerca de 5 com sombra por páginas; cerca de 7 com
   sombra de área.
3. **Os painéis do rosto a 0,12** (T004): o comentário "as luzes de área não projetam sombra"
   (`claflow-web/src/scenes/materiais.ts:1392-1394`) é falso desde o registro `df3318f` do app, que ligou
   `castShadow` em `studio()`. O ganho 0,12 ficou de antes. A única luz de área sem sombra que resta é a caixa de luz
   do retrato. Na remontagem (T078): rever o ganho com a sombra valendo e corrigir o comentário.
4. **`sunDisk` desligado com vidro ou GI** (T004): nada escrito explica. O disco só entra em `sky_background`; os
   raios veem `scene_environment`, sem disco (`sky/points.ts:110-117`). Com o disco ligado ele aparecia no fundo e
   sumia atrás do vidro e nos reflexos. A T031 (o disco em `scene_environment`) tira o motivo.
5. **Ligações por estágio** (T002): em `baseline.md`.

## O que tapa luz em cada método (T083, leitura, 2026-11-27)

Os dois métodos: as **páginas** do mapa de sombra (rasterização vista da luz, `ShadowFlow`) e a **estrutura de raios**
(`RaySceneFlow`; os raios de sombra de `ray_direct`, da sombra de área, da luz rebatida e da refração).

Quem usa qual: no desenho e na névoa, a direcional, a pontual e a de foco com `castShadow` leem as páginas
(`shadowContribution.ts`), e a de área com `castShadow` lê a fração por raios (`area_shadow_read.wgsl`). Nos acertos
de raio (`ray_direct.wgsl`, `gi_wave_direct.wgsl`, `refraction_path.wgsl`) toda luz tem sombra por raio, de qualquer
tipo.

| Coisa                                             | Páginas                                                    | Estrutura de raios                        |
| ------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------- |
| Malha de triângulos com material                  | sim, se `castsShadow` do material (padrão: sim)            | sim, sempre (não consulta `castsShadow`)  |
| Malha sem material (só geometria e transformação) | sim                                                        | não                                       |
| Triângulos sem índices                            | sim                                                        | não (`indexCount < 3`)                    |
| Faces de trás de material de um lado              | não (descarte da face de trás)                             | sim (a interseção não descarta face)      |
| Arame e linhas                                    | só com `castsShadow = true`, como triângulos               | nunca                                     |
| Superfície paramétrica, com ou sem deslocamento   | sim; malha própria por vista da luz nas 4 primeiras vistas | sim, pela malha da câmera                 |
| Corpo de partículas desenhado como sprites        | só com `castsShadow = true` (padrão: não), como esferas    | sempre, como esferas                      |
| Sprites sobre os vértices de uma malha            | só com `castsShadow = true`                                | nunca                                     |
| Corpo mole ou pano com superfície, corpo rígido   | sim, como malha                                            | sim, como malha                           |
| Vidro (material transmissivo)                     | tapa por inteiro                                           | tapa por inteiro                          |
| Água pelo campo dos fluidos                       | não tapa: atenua (`light_transmission`)                    | não tapa: atenua (`light_transmission`)   |
| Nuvens e névoa                                    | não tapam: atenuam (`light_transmission`)                  | não tapam: atenuam (`light_transmission`) |

Divergências (tapa num método e não no outro), que a T084 iguala:

1. `castsShadow` falso no material: some das páginas e continua tapando nos raios (`ShadowFlow.ts:452` contra
   `RaySceneFlow.ts:633-640`).
2. Partículas como sprites (padrão `castsShadow` falso): não tapam nas páginas e tapam sempre nos raios
   (`PointSpriteMaterial.ts:62-63` contra `RaySceneFlow.ts:688-712`).
3. Sprites sobre os vértices de uma malha com `castsShadow = true`: tapam nas páginas e não nos raios.
4. Arame com `castsShadow = true`: tapa nas páginas e nunca nos raios.
5. Malha sem material e triângulos sem índices: tapam nas páginas e ficam fora dos raios.
6. Faces de trás de material de um lado: não tapam nas páginas e tapam nos raios.
7. Malha adaptativa: a forma das páginas é a da malha por vista da luz, a dos raios é a da câmera (diferença de
   silhueta, não de presença).
8. `castShadow` da luz: no desenho decide se há sombra; nos acertos de raio toda luz tem sombra, também a que foi
   declarada sem ela. O mesmo com a luz acima do teto de vistas (`renderer.shadows.views`): sem sombra no desenho, com
   sombra nos raios.

Sem divergência: a água, as nuvens e a névoa entram só como atenuação nos dois; o vidro tapa por inteiro nos dois, e a
luz que o atravessa só volta pelas cáusticas (o que a referência dos smokes também não tem na luz direta — ver o caso
`source-through-glass`). Não existe opção de sombra por objeto, só por material e por luz. Nenhum código grava hoje
uma instância do tipo volume na estrutura de raios: o salto em `ray_scene.wgsl:126` não pega nada.

Contra a spec: o cenário 6 da história 1 pede que toda coisa que tapa luz tape, "sem opção por objeto para entrar na
sombra de um método e não do outro" — as divergências 1 a 6 e 8 são exatamente isso.

## Correções à spec que o levantamento trouxe

- "Dois caminhos para a cáustica" não vale mais: vidro e água já passam pelo mesmo `Caustics`. O defeito real é a
  emissão por tipo de fonte (R12).
- Nuvens: confirmado que só o sol as ilumina (R11).
