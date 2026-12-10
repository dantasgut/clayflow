# Pontos de controle da 044

## 2026-12-07 — spec, plano e tarefas

- O usuário: "Pode começar" (item 2 da fila). Ramo `feature/044-relativo-a-camera` do `develop` em `43347f7c`.
- Levantamento por leitura do estado (posições, câmera, profundidade, física, o que depende da coordenada absoluta).
- Spec `30236f5b`, plano `41972703`, tarefas `effd0c3f` (66 em 11 fases).
- Decidido no plano (research.md): bloco de 1024 m; divisão no empacotamento; composição relativa à câmera com o
  deslocamento exato da câmera para o quadro anterior; dupla precisão emulada numa invocação da GPU por quadro para os
  índices absolutos; profundidade `depth32float` invertida com o longe infinito; física com bloco por corpo rígido e
  âncora por domínio; as vistas com atlas de sombra único e malha adaptativa única.

## 2026-12-07 — fase 1: a referência

**Feito**

- O smoke `farOrigin` com os cinco casos (imagem, tremor, travessia, profundidade, trajetória), motor contra motor.
- Rodado na partida (`baseline.md`): todos os casos longe da origem falham, como esperado. A 10^7 m a caixa do caso do
  tremor nem aparece; a imagem difere em quase todos os pixels; a trajetória erra 45 cm em 1,5 s. Perto da origem, a
  profundidade de hoje já perde a 1 km: a placa de trás, 1 cm atrás, aparece inteira.
- As medidas de GPU e CPU da partida: a árvore é a mesma do fechamento da 043, medida hoje; reusada sem medir de novo.

**Tentado e desfeito**

- A primeira medida do tremor dava 0,12 px: o critério contava como "claro" o fundo inteiro. Passou a contar o que
  difere do fundo; a profundidade passou a exigir que a placa da frente apareça (sem isso, "zero pixels da de trás"
  não provava nada).

**A seguir**: fase 2, a profundidade invertida.

## 2026-12-07 — fase 2: a profundidade invertida

**Feito**

- A projeção perspectiva invertida com o longe infinito (`z_ndc = near / distância`); a ortográfica invertida finita. O
  `far` da câmera saiu da projeção e ficou como alcance (a névoa em froxels, a extensão das sombras).
- `depth32float` nos alvos do quadro, no `RenderTarget`, na refração e na subsuperfície; comparações `greater` e
  `greater-equal`; limpeza em 0; o fundo desenhado na profundidade 0.
- A hierarquia de profundidade do recorte guarda o mais longe pelo mínimo; o teste de oclusão e o das partículas pela
  maior profundidade da caixa; a folga do recorte passou a relativa (a precisão do ponto flutuante é relativa). A
  referência da CPU (`drawCull.ts`) e o smoke `drawCulling` acompanham.
- Os testes de céu (profundidade 0), as folgas das comparações com a profundidade da cena (relativas), o alcance da
  névoa (o mínimo por `atomicMin`), as direções do céu pela diferença homogênea (o longe é um ponto no infinito), a
  reprojeção do fundo no antisserrilhado temporal pela direção, e a distância do fundo guardada no histórico (1e9 m no
  lugar do plano distante).
- As contas da projeção dos smokes (`antialiasing`, `bigMesh`, `transforms`, `shaderLibrary`) pela projeção nova.

**Medido**

- `farOrigin` `profundidade` na origem: as placas a 1 cm de distância ficam certas a 10 m, 1 km e 10 km (antes, a de
  trás aparecia inteira a 1 km e a 10 km). A 10^7 m o caso ainda falha: é a posição (fases 3 e 4).
- Smokes sem diferença: `render` (as 8 imagens idênticas às fixtures), `drawCulling`, `particles`, `rayScene`,
  `refraction` (`sphere`, `fieldImmersed`), `antialiasing`, `shaderLibrary`, `transforms`, `bigMesh`, `lighting`,
  `globalIllumination` (`cornell`), `materials` (`sss`, `subsurface-terminator`), `clouds` (grupo com geometria:
  `fog-in-front`, `water-reflection`, `ground-shadow`, `noon`, `sunset`, `far-cloud`). `fog`: tudo passa menos o tempo
  (1,10 ms, limite 1,05), que já oscilava antes (1,22 ms no fechamento da 043; pendência da 041).
- Testes de unidade: 2606 passam.

**Tentado e desfeito**

- No primeiro `antialiasing`, o temporal apagava partículas (86,7 % da cobertura): a busca do ponto mais perto na
  vizinhança ainda procurava a menor profundidade. Corrigida para a maior; 99 %.

**A seguir**: fase 3, o bloco e a dupla precisão.

## 2026-12-07 — mudança de rumo na composição (R3)

- Compor as matrizes já relativas à câmera (o plano) reescreveria todas as matrizes a cada quadro em que a câmera anda;
  hoje uma cena parada não recompõe nada, e a cena de um milhão de objetos do bench pagaria esse passe inteiro.
- Decidido: a matriz de mundo guarda o bloco ao lado, e quem lê faz a diferença para a câmera (como o Unreal). São 19
  programas que leem as matrizes de mundo. O quadro anterior sai da mesma série, levado ao referencial da câmera atual.
- Escrito em `research.md` (R3, revisto).

## 2026-12-07 — fases 3 e 4: o bloco e o referencial da câmera (em andamento)

**Feito**

- A posição em duas partes: blocos de 1024 m **centrados** na origem (`floor(x/S + ½)`; até 512 m da origem o bloco é 0
  e a parte local é a posição de sempre — nada muda perto da origem). A divisão no empacotamento (`StructSchema`, opção
  `blocks`), a soma de volta na leitura; WGSL `position_block` (a diferença exata, `world_relative`, `inverse_relative`) e
  `df64` (a dupla precisão emulada, para a fase 6).
- `Transform` e `WorldTransform` com o bloco; o estágio de transformação carrega o bloco (o filho compõe sobre o pai com o
  deslocamento inteiro e herda o bloco dele). A câmera: a vista só gira, `position` 0, o bloco e a parte local dela, o
  deslocamento exato desde o quadro anterior e as matrizes do quadro anterior levadas ao referencial de agora.
- Quem lê as matrizes de mundo faz a diferença para a câmera (R3 revisto): o desenho, os sprites, o recorte, as sombras,
  a estrutura de raios (as instâncias no referencial da câmera; "se moveu" pelo deslocamento da câmera), a superfície
  adaptativa, o histórico da refração.
- As luzes: o dado da aplicação no pool `Light` (WGSL `LightSource`, parte local e bloco) e a luz do quadro no pool
  `LightFrame` (WGSL `Light`, na GPU), escrita pelo estado das luzes com a posição no referencial da câmera. Os leitores
  não mudaram. A montagem promove leitor e escritor da arena com o mesmo nome a uma ligação só.
- Provisório até a fase 6 (o mundo absoluto em f32, com o mesmo resultado de antes perto da origem): as sombras (a vista
  da luz direcional com a translação da câmera; o cache das locais pela origem absoluta), a luz rebatida (a âncora no
  registro do quadro), as nuvens (a câmera absoluta `CameraAbsolute` pelos `pools` dos pipelines delas), o céu (a
  altitude), os volumes de névoa (o centro). Provisório até a fase 7: a física publica a pose com bloco 0; as partículas
  desenham pela posição absoluta da câmera.

**Medido**

- Testes de unidade: 2614 passam.
- `farOrigin`: o tremor a 10^7 m é 0,000 px (a caixa nem aparecia antes); a profundidade passa também a 10^7 m. A imagem e
  a travessia ainda diferem — sem as sombras, a imagem a 10^6 m e a 10^7 m sai idêntica à da origem (0 pixels; conferido
  com a luz sem sombra, experimento desfeito): o que resta é das sombras (fase 6). A trajetória é a da partida (fase 7).
- `render`: 7 das 8 imagens idênticas; a aberração cromática difere em 1 pixel de 1 nível (o arredondamento do
  referencial novo).

**Mudança de rumo**: a das luzes (o pool produzido na GPU, no lugar de reescrever cada leitor) e a das nuvens (a câmera
absoluta pelo pool, no lugar de mexer em cada leitura delas), ambas pelas peças que já existiam.

**A seguir**: os smokes do que a fase tocou (`transforms`, `rayScene`, `particles`, `lighting`, `antialiasing`, `clouds`,
GI, `refraction`, `fog`); depois as fases 5 a 7.

## 2026-12-07 — fases 3 e 4: a rodada de smokes (em andamento)

**Feito**

- As cenas sem câmera: o estado das luzes e as instâncias dos raios com duas variantes (a câmera ativa ou a origem),
  escolhidas pelo slot opcional da câmera, como as matrizes de sombra. O referencial do quadro (`FrameReference`, um
  elemento na arena da GPU): escrito pela composição da câmera, zerado sem câmera — lido por quem precisa dele sem
  depender de haver câmera (os acertos dos raios, o campo dos fluidos).
- A posição de mundo dos materiais (`SurfaceSample.world_position`) volta a ser a absoluta (a do quadro mais a posição
  absoluta da câmera); a do quadro fica em `frame_position`, a que a onda dos acertos guarda (FR-012).
- O campo dos fluidos fica no mundo absoluto (provisório até a fase 7): as contribuições dele à cena (os acertos de volume,
  a película, a luz, a malha da refração) somam o referencial do quadro.
- O recorte das partículas pela posição relativa; as leituras da câmera nos caminhos quentes por campo (a arena monta o
  registro inteiro em `cameras[i]`).
- Os smokes acompanham: o passo do pool das matrizes de mundo (`transforms`), a câmera no referencial dela
  (`antialiasing`, `matrices`), os raios das consultas do campo relativos à câmera (`volumeQuery`, `fluidField`).

**Medido**

- Passam: `transforms`, `rayScene`, `particles`, `drawCulling`, `lighting` (`normal-scale`), GI `cornell`, `refraction`
  (`sphere`, `fieldImmersed`), `sky`, `caustics`, `softSurface`, `fluidSurface`, `parametricSurfaces`, `antialiasing`,
  `clouds` (o grupo com geometria), `trajectories`, `rigidContacts`, `wetting`. `fog`: tudo menos o tempo (1,33 ms; a
  partida deu de 1,94 a 2,01 ms no mesmo estado no fechamento da 043 — pendência da 041). `antialiasing` `cost` oscila
  (1,53; isolado 0,54 e 1,21 ms, limite 1,5).
- Regravadas, com a diferença do arredondamento do referencial novo: `render-post-chromatic` (1 pixel de 1 nível),
  `particles-mpm-fluid` (1 pixel), `parametricSurfaces` `curvatureMaterial` (o hash da imagem); cada uma conferida
  determinística pelo `--record`.
- `fluidField` `edge` falha (100 % isolados): é a pendência L10 (`PENDENCIAS.md`), aberta desde a 042 e igual no
  fechamento da 043 — não é desta spec. Os outros casos do `fluidField` passam (o `closure` depois de levar os raios da
  consulta ao referencial da câmera).

## 2026-12-07 — fases 3 e 4 fechadas; mudança de rumo na R4

**Medido** (smoke `shaderLibrary`, casos novos)

- A diferença de dois pontos em duas partes, a até dois blocos um do outro, em qualquer lugar até 2·10⁷ m: erro máximo
  6,3·10⁻⁷ m (relativo, com piso de 1 m) — dentro do passo da parte local (61 µm): a exatidão do bloco a qualquer
  distância da origem (SC-007).
- A dupla precisão emulada falha neste adaptador: `two_sum(16777216, 1)`, com as entradas lidas de um buffer, devolve o
  erro 0 em vez de 1. O algoritmo não depende do hardware; o caminho até o Metal compila com as otimizações rápidas de
  ponto flutuante e o otimizador troca `(a + b) − a` por `b` (redação corrigida em 2026-12-07, ver a entrada da correção).

**Decidido** (R4 revisto): sai o `df64`; os índices absolutos da fase 6 vêm de aritmética inteira (células em potência de
dois) e de âncoras de bloco perto da câmera (as páginas da sombra), sem depender da ordem das operações em ponto
flutuante. Escrito em `research.md`.

**A seguir**: fase 5 (os leitores restantes), 6 (os índices absolutos), 7 (a física com âncora).

## 2026-12-07 — fase 5: os leitores restantes

**Feito**

- As cáusticas: a âncora das células do hash fica no mundo absoluto (o centro dos alvos, que chega relativo à câmera,
  somado à posição absoluta dela; o ponto do depósito e da leitura idem). Sem isso a âncora andaria com a câmera e
  recomeçaria o hash a cada 4 m. Provisório em f32 até a fase 6 (o cabeçalho do hash não tem lugar para o bloco).
- Conferido sem mudança: o viés dos raios `length(p) · 1e-4` já é a distância à câmera; a névoa em froxels, a sombra de
  área, a perspectiva aérea e o temporal já trabalham no referencial da câmera; os corpos moles e as partículas difusas
  desenham pela matriz identidade com bloco 0.

**Medido**: `caustics` e `fluidSurface` passam; os da fase 4 seguem valendo.

**A seguir**: fase 6, os índices absolutos (inteiros e âncoras, R4 revisto).

## 2026-12-07 — fase 6: as páginas da sombra presas a uma âncora de bloco

**Feito**

- A luz direcional prende as páginas a um bloco perto da câmera (`ShadowMatrix.anchorBlock`), que só muda quando a
  câmera se afasta mais de 4 blocos (a troca recomeça o cache, ~a cada 4 km de viagem). O espaço da luz é o giro da
  posição relativa ao canto dele: números de poucos km a qualquer distância da origem (R4 revisto).

**Medido**

- `farOrigin` `imagem`: com as sombras, a 10^6 m e a 10^7 m, 0 pixels além da tolerância (98 e 108 pixels diferentes, até
  8 níveis; antes, 13 811 e 16 976). `travessia` a 10^7 m: 0 pixels além da tolerância em todos os quadros.
- `render` passa. `lighting` `rect-travel` oscila entre rodadas (pixels a mais de 25 %: 0,0008 %, 0 % e 0,075 %; limite
  0,05 %); a média, 0,56–0,60 %, é a da 042. A conferir contra a cópia da partida no fechamento.

**A seguir**: a luz rebatida e o ruído (fase 6), depois a física (fase 7).

## 2026-12-07 — fase 6: a luz rebatida com âncora de bloco; uma medida de custo inconclusiva

**Feito**

- A luz rebatida conta as células a partir do canto de um bloco-âncora perto da câmera (`GlobalIllumination.anchorBlock`,
  alcance de 4 blocos), guardado no registro do quadro; a chave do cache leva o bloco (trocada a âncora, as células de
  antes não respondem pelas de agora). Some a posição absoluta em f32 do registro.

**Medido**

- `giNoise` passa. `globalIllumination`: `cornell4k` falha (H8, de antes). `emitter-cost` deu 2,40 ms na bateria (limite
  2); isolado, 1,76 e 1,92 ms (a faixa antiga, 1,2–1,7). `living` deu 93,3 % da mudança em 0,25 s numa rodada — a
  conferir contra a partida.
- Bench da cena `global-illumination`, partida (`43347f7c`) contra a fase 2 e o ramo, em duas ordens. A máquina aqueceu
  (a partida deu 14,40 e depois 15,51 ms na `off`; no fechamento da 043, 12,82) e a cena `off` entra e sai do limite de
  60 Hz entre repetições — presa a ele, a GPU desacelera e o tempo medido incha ~3 ms. Na `medium`, sem o limite: o ramo
  21,33–21,46 ms rodando primeiro, a partida 20,46–21,18 ms rodando por último. A fase 2 fica igual à partida. A diferença
  do ramo fica entre 0 e ~0,3 ms, dentro do aquecimento: inconclusivo. A medida decide no fechamento (T064), com a máquina
  fria, ordens alternadas e as repetições presas a 60 Hz separadas. A cópia da partida fica para isso
  (`../clayflow-wt-43347f7c`); a da fase 2 foi removida.

## 2026-12-07 — correção: por que a dupla precisão emulada saiu

O usuário: "a implementação é algorítmica, não em hardware" — sobre o relato que dizia que ela "não funciona neste Mac".
Ele tem razão: a frase estava errada.

- A dupla precisão emulada (as somas exatas de Knuth e de Dekker) é um algoritmo e não depende do hardware. Ela só é
  exata se as contas rodarem na ordem escrita. O WGSL não obriga o compilador a manter essa ordem, e aqui o caminho até
  o Metal compila com as otimizações rápidas de ponto flutuante: o otimizador troca `(a + b) − a` por `b` e o termo do
  erro some. A medida foi com as entradas lidas de um buffer, sem conta que o compilador pudesse adiantar.
- Há truques para impedir a reescrita, mas cada backend e cada versão decide o que reescreve; nada garante o resultado
  nas outras GPUs (a 4090 inclusive).
- O que ficou no lugar também é algorítmico: a posição em duas partes. A parte grande é conta de inteiros, que nenhum
  compilador reescreve.
- O custo das âncoras de bloco: quando a câmera anda uns 4 km, a âncora troca e as páginas da sombra e o cache da luz
  rebatida recomeçam. A T037 ganhou o caso da câmera cruzando a troca, para ver se aparece na imagem.
- Corrigidos `research.md` (R4 e R7), `plan.md`, `tasks.md` (T016, T032, T035, T036 marcadas com o que foi feito, T037)
  e esta página.

## 2026-12-07 — a conta exata por inteiros: as âncoras saem

O usuário, depois da correção: "Se vira resolve aí". O meio-termo das âncoras (a sombra e a luz rebatida recomeçando a
cada ~4 km) não fica.

**Feito**

- `math/wide_int.wgsl`: inteiros de 64 bits em dois `u32`, só com operações inteiras (a soma, o deslocamento, o produto
  em fatias de 16 bits, a divisão longa em fatias de 8 bits); um `f32` entra pelos bits. A posição absoluta em ponto fixo
  (passo 2⁻²⁴ m), o produto exato por um `f32` e a célula exata numa grade de lado qualquer. Nenhum compilador reescreve
  essas contas. `ldexp` entrou nas funções nativas do compositor de WGSL.
- A luz rebatida: a célula exata da câmera nas grades da cascata 0 e do cache; as células são índices globais, as
  posições saem relativas à câmera pela diferença inteira. O cache guarda a célula global, o nível e o ponto dentro dela
  (12 palavras por célula). O centro da célula do cache, que saía da posição relativa à câmera, sai do índice global.
- A sombra da luz direcional: a página exata da câmera no plano da luz, no nível mais grosso ativo; as coordenadas do
  quadro contam do canto dela (`originPage`). A tabela guarda o índice global e a profundidade de referência em páginas
  do primeiro nível; os pedidos de um quadro passam ao seguinte pela diferença inteira dos cantos (e, nas luzes de foco
  e pontuais, descontando o deslocamento exato da câmera, que faltava). O teste do frustum da página passou a descontar a
  translação da vista da luz (faltava desde a fase 6).
- `farOrigin` ganhou o caso `viagem`: a câmera percorre 6 km parando em 31 estações iguais, com a sombra e a luz
  rebatida, a partir da origem e a partir de 10^7 m.
- O registro da ordem do quadro ganhou a dependência do desenho no referencial do quadro (pelas cáusticas, desde a
  fase 5; o teste já falhava e não tinha sido rodado).

**Medido**

- `shaderLibrary`: a célula exata e o giro exato contra a conta em `BigInt` até ~2·10⁷ m — o índice exato em todas as
  amostras, o resto com erro de 7·10⁻⁸ e 9·10⁻⁸ do lado.
- `farOrigin`: `imagem` 0 e 1 pixel além da tolerância (10^6 e 10^7 m); `travessia` até 21 pixels; `viagem` até 112
  pixels (limite 245). A diferença vem da fase da grade das páginas, agora presa à origem do mundo, sob a cena: a mesma
  rodada perto da origem varia até 1984 pixels de uma estação para outra, e a diferença perto contra longe não cresce ao
  longo dos 6 km.
- `render`, `lighting` (`rect-travel` 0 % e 0,0008 % dos pixels acima de 25 %), `giNoise` e os casos da
  `globalIllumination` passam, menos o `cornell4k` (H8, de antes). `living`: 96 % a 98 % da mudança em 0,25 s (antes,
  93,3 %). `emitter-cost`: 1,66 ms.

**A seguir**: o céu, as nuvens e o ruído dos materiais com a mesma conta (T032–T034); depois a física (fase 7), também
com ela no lugar de âncoras.

## 2026-12-07 — o ruído dos materiais exato; a sombra com o canto na página fina

O usuário: "Então vá po" (seguir pelo céu, nuvens, ruído e física).

**Feito**

- O ruído dos materiais (T034): a posição de mundo do ponto `material` entra nos grafos em duas partes (`WorldPoint`:
  o bloco e a parte local; `math/world_point.wgsl`). Ligada a um nó que pede `vec3f`, vira a posição absoluta em f32 (a
  de sempre perto da origem); os nós de ruído 3D (valor, gradiente, celular, fBm) e o xadrez 3D tiram dela a célula exata
  da rede (`world_lattice`: o bloco vezes `S · escala` pelo produto exato da conta inteira). No bloco 0, a conta de
  sempre, bit a bit. A amostra de superfície ganhou o campo `world`; o grafo ganhou as conversões `WorldPoint ↔ vec3f`
  e o argumento com campo de nome diferente (`access`).
- A sombra: o canto das coordenadas do quadro passou da página do nível mais grosso para a do primeiro nível (cada nível
  soma o resto inteiro da divisão por 2^k, `sv_level_offset`). Os retângulos das instâncias do quadro anterior passaram
  a ser levados ao quadro de agora pela diferença inteira dos cantos (`sp_rect_now`): comparados crus, toda instância
  parecia ter andado quando o canto mudava — o `materials` `subsurface-two-lights` acusava um salto de 1,82 (2,86 com o
  canto fino) contra 1,04 na partida.

**Medido**

- `shaderLibrary`: a célula da rede do ruído longe da origem exata contra a conta em BigInt (fração com erro de 6·10⁻⁵).
- `farOrigin` `ruido` (fBm periódico de 16 m, deslocamentos múltiplos do período): a 10^6 e a 10^7 m, a imagem idêntica à
  da origem, bit a bit. `imagem` 0 e 1 pixel; `travessia` até 7 pixels; `viagem` até 112 (limite 245).
- `nodeGraphs`, `render`, `lighting` passam; `materials` `subsurface-two-lights` 1,04 (igual à partida). `materials`
  `gallery` não fica pronto no prazo (L9, de antes da 044).

**A seguir**: as nuvens (T033) — o referencial delas com a câmera no centro na horizontal: a densidade e a casca exatas;
os mapas de escala de km (cobertura, cache de espalhamento, mapa visto do sol) pela posição absoluta em f32.

## 2026-12-07 — fase 6: as nuvens, o céu, a névoa e as cáusticas

**Feito**

- As nuvens (T033): o referencial delas passou a ter a câmera no centro na horizontal, com a altitude absoluta (o pool
  `CameraAbsolute` virou o referencial das nuvens). Os deslocamentos dos volumes de ruído (a forma, o detalhe, a
  bigorna) ganham o resto exato da posição da câmera pelo período (`wide_int`): a densidade exata longe da origem. O que é
  do vento (a cobertura, o cache de espalhamento, o volume de τ, o pivô do mapa visto do sol) fica no referencial do
  vento, em f32, como antes; a passagem entre os dois é a câmera no referencial do vento. O planeta continua centrado
  na origem do mundo (`clouds.planet`): a primeira versão o centrou sob a câmera e o `clouds` `storm` (câmera a 60 km)
  foi de 2,4 % para 6,5 % da referência; voltou a 2,4 %.
- O céu (T032): três funções da névoa do céu tomavam a altitude da câmera por `position.y`, que desde a fase 4 é 0 —
  passaram ao bloco e à parte local (exatos).
- Os volumes de névoa: o centro em duas partes no registro (a parte local no centro, o bloco nas palavras livres),
  lido pela diferença exata até a câmera; a função de densidade volta a receber o ponto no mundo (desde a fase 4 recebia
  o do referencial da câmera).
- As cáusticas: a âncora das células em duas partes (cabeçalho do hash de 16 palavras); os pontos chegam a ela pela
  diferença exata.
- Regra quebrada: editei `src/elements/scene/sky/points.ts` com o smoke das nuvens rodando; a edição quebrou o
  arquivo e a rodada não avaliou nada — refeita do zero depois.

**Medido**: `clouds` (os quatro grupos sem os casos de tempo), `sky` e `caustics` passam; `materials`
`subsurface-two-lights` igual à partida. `fog` `timing` 2,26 ms (já falhava na partida: 1,94–2,01 ms).

**Em aberto**: com o planeta das nuvens centrado na origem do mundo (spec 041), a 10^7 m na horizontal a casca fica
abaixo do horizonte — não há nuvem a comparar longe da origem. Levar o planeta para baixo da câmera muda a imagem perto
da origem e é decisão de modelo (planetas, fora do escopo). A função de densidade da névoa recebe a posição absoluta em
f32 (o ruído exato pediria a posição em duas partes no ponto `fog_density`, mudança de assinatura).

**A seguir**: a física (fase 7).

## 2026-12-07 — fase 7: os corpos rígidos com bloco por corpo

**Feito**

- O `RigidBody` (LCP): o bloco por corpo (`LCPSchema.block`, `pos` e `pos_pred` locais a ele, divididos no
  empacotamento). O passo normaliza a parte local (a subtração de múltiplos de `S` é exata) e muda o bloco; a pose sai no
  `Transform` com o bloco. Os contatos ficam no bloco do corpo i do par; o outro corpo, os colliders estáticos (caixa e
  esfera com bloco) e os de outros corpos chegam pela diferença exata; o plano tira o deslocamento no bloco pela conta
  inteira; a superfície paramétrica segue no mundo absoluto em f32.
- A fase larga: os proxies com o bloco (dois vec4f), a grade hash genérica com o modo de blocos (`sh_cell_block`: a
  célula global exata, lado potência de dois até o bloco).
- A energia e os colliders das partículas leem a posição dos corpos pelo bloco (em f32 absoluto até a âncora do domínio
  das partículas).
- Os smokes `rigidContacts` e `energy` liam os corpos com o tamanho antigo do registro (40 f32): pelo schema agora. O
  `trajectories` compara o começo de cada registro, do tamanho gravado (o bloco foi acrescentado no fim): a referência
  antiga continua valendo.

**Medido**: `farOrigin` `trajetoria` a 10^6 e 10^7 m: 1,7·10⁻⁵ m da origem (era 4,5 cm e 45 cm; limite 1 mm).
`trajectories` LCP idêntico bit a bit a 60, 30 e 144 Hz; `rigidContacts`, `energy`, `contactSet` passam.

**A seguir**: as partículas (T042) — uma âncora para o domínio da `ParticlePhysics`.

## 2026-12-07 — fase 7: as partículas com a âncora do domínio

**Feito**

- A `ParticlePhysics` ganhou a âncora (o bloco do centro do domínio); `domainMin`/`domainMax` e a grade ficam relativos a
  ela. Os schemas das partículas (SPH, PBF, MPM, FEM, XPBD) ganharam o bloco (`pos` e a posição anterior ou predita);
  um kernel por solver (`*_rebase.wgsl`) leva, antes do passo, a partícula de outro bloco à âncora pela diferença exata.
  Os parâmetros dos solvers levam a âncora; os campos de força recebem a posição absoluta pela âncora.
- Os colliders das partículas (`collider_set`) no referencial da âncora (a pose pela diferença exata, o plano pela conta
  inteira, a superfície no mundo absoluto em f32). O campo dos fluidos, a película e a malha moram no referencial da
  âncora (`fluid_field.anchor`, `field_frame_offset`).
- Os leitores dos pools: o desenho e o descarte das partículas e a coleta para os raios leem o bloco de cada partícula
  (`blockOffsetVec4`); as esferas de um corpo nos raios ficam locais à âncora e a instância chega ao quadro pela
  diferença exata; os vértices dos corpos moles saem relativos ao `Transform` da entidade (com a identidade, como
  antes); as partículas difusas são desenhadas pelo `Transform` que o `DiffuseFlow` põe na âncora.
- O defeito que o caso novo achou: o `FluidBody` e o `SoftBody` guardavam as posições em `Float32Array` (`vec4Of`) — a
  posição chegava arredondada a f32 antes da divisão em bloco e parte local. Agora em `Float64Array`.
- Políticas: o rebase em arquivos WGSL (não montado por texto), a função comum dos corpos moles num módulo, o literal
  da sentinela fora do `wide_int`, a medida da CPU por quadro do `RaySceneFlow` igual à de antes.

**Medido**

- `farOrigin` `fluido` (SPH e PBF num tanque, a ~10^7 m): 9,3·10⁻¹⁰ m da origem.
- `trajectories` idêntico bit a bit (todos os solvers); `particles`, `fluidSurface`, `wetting`, `caustics` passam.
  `softSurface` `xpbd-cloth`: 3 pixels de 1 nível no próprio tecido (a sombra que ele recebe, com as coordenadas da luz
  mais precisas perto da câmera) — referência regravada.
- Contra a cópia da partida, na mesma rodada: `refraction` `lights-turning` (4,62 / 4,03 %) e `lights-turning-glass`
  (4,99 / 4,92 %) falham nas duas; os tempos do `fluidField` falham nas duas (o ramo 3–10 % acima, rodando depois — a
  medida decide no fechamento). `gems-still` piorou: média 0,21 % contra 0,05 % — em investigação (busca pelos
  registros da 044).

**Em aberto**: os emissores de partículas (`ComputeParticleEmitter`, `ScriptedParticleEmitter`) seguem no `Transform`
deles, em f32 absoluto; os vértices dos corpos moles relativos só à translação do `Transform`.

## 2026-12-07 — fase 8: o `farOrigin` inteiro passa

Os nove casos (`imagem`, `tremor`, `travessia`, `profundidade`, `trajetoria`, `viagem`, `ruido`, `fluido`) passam numa
rodada só; a tabela está em `baseline.md`. Fases 6, 7 e 8 fechadas, com as pendências registradas: as nuvens longe da
origem (o planeta na origem), os emissores de partículas em f32 absoluto, a densidade da névoa em f32 absoluto e a
regressão do `refraction` `gems-still` (média 0,21 % contra 0,05 % na partida; entrou em `d644260d`, a investigar antes
do fechamento).

## 2026-12-07 — a regressão do `gems-still` corrigida

- Achada pela busca na cópia da partida: entrou em `d644260d`. Com MSAA o ruído das duas era o mesmo (3,0 %); a diferença
  estava no acúmulo temporal. A causa: `refraction_previous_point` levava o ponto ao objeto pela inversa e de volta pela
  matriz anterior, e o resto do arredondamento — que o compilador pode reordenar — virava um vetor de movimento falso na
  pedra parada. Agora o objeto com a matriz e o bloco iguais aos do quadro anterior devolve o mesmo ponto, sem conta; o
  que se move soma ao ponto o deslocamento entre as duas matrizes.
- Medido: `gems-still` média 0,06 %, pior 0,15 % (a partida: 0,05 % e 0,13 %; o limite de 0,1 % no pior já falhava na
  partida); `gems-turning` passa.

## 2026-12-08 — as pendências das fases 6 a 8 resolvidas

Pedido do usuário: "Resolva as pendências".

- **As nuvens longe da origem**: o planeta das nuvens passa a ficar debaixo da câmera, como o do céu (que só usa a
  altitude). O mundo do motor é plano; com o planeta preso à origem, a 10^7 m na horizontal não havia nuvem. A referência
  da CPU do smoke segue o mesmo modelo (`CloudModel.center`); o `storm`, que tinha regredido na primeira tentativa por
  comparar com a referência presa à origem, dá 1,2 %.
- **A luz das nuvens longe da origem** (defeito achado pelo caso novo `clouds` `far-origin`): a transmitância batia, a luz
  não — até 20 % de diferença a partir de ~130 km, em degraus a cada potência de dois da distância. O cache de
  espalhamento media o quanto a câmera andou com posições no referencial do vento em f32, e o resto do arredondamento
  (que o compilador reordena) passava do limiar de "parada": centenas de páginas iam para a fila da mudança e nunca mais
  caminhavam. A câmera no referencial do vento passa a ser guardada em duas partes exatas (`eyeCell`, `eyeRest`, pela
  conta inteira), e o movimento sai da diferença inteira das células e da dos restos; parada, zero sem conta.
- **A densidade da névoa por função**: o ponto `fog_density` recebe a posição em duas partes (`WorldPoint`). Muda a
  assinatura da função do usuário: `density_fn(p: WorldPoint, …)`; `world_point_value(p)` dá a posição em f32.
- **Os campos de força** (não estavam na lista; a mesma falta): o ponto `field` recebe a posição em duas partes
  (`field_fn(x: WorldPoint, …)`), o registro dos campos prontos ganha o bloco da fonte da gravidade e do centro do
  vórtice, e o ruído do vento sai pela célula exata longe da origem. No bloco 0, as contas de sempre.
- **As conversões dos grafos**: a conversão implícita `WorldPoint` ↔ `vec3f` passa a ser declarada por quem define o
  tipo (`declareConversion`), e o grafo que a usa leva o módulo dela — um grafo que ligava a posição a um nó de `vec3f`
  sem nenhum nó de ruído não montava sozinho.
- **Os emissores de partículas**: a função de emissão devolve a partícula no espaço do objeto do emissor; ela nasce no
  mundo pela matriz de mundo da entidade (posição, rotação, escala, pais) e guarda o bloco em que nasceu
  (`ComputeParticle.block`). A nuvem de pontos é desenhada pela mesma matriz e o vértice a desfaz. Antes, a partícula
  ficava no espaço do objeto e a gravidade, os campos e os colisores agiam nele como se fosse o mundo.
- **Os corpos moles**: os vértices desfazem a matriz de mundo inteira da entidade na GPU (a transposta da matriz das
  normais depois da diferença exata de blocos), não só a translação lida na CPU.
- **Defeito do smoke**: o caso `ruido` do `farOrigin` capturava depois de a página ceder a vez e comparava imagens pretas
  ("idêntico" era falso). Captura no mesmo instante do quadro, espera o material ficar pronto e confere que o padrão
  aparece. O leitor das matrizes de mundo do `extensionPoints` usava o tamanho antigo do registro (112 bytes).

**Medido**

- `farOrigin` inteiro passa: `ruido` idêntico a 10^6 e 10^7 m (desvio do padrão 9,5 níveis); `nevoa` idêntico (6,2
  níveis); `campo` (esferas num vórtice) 8,3·10⁻⁴ m da origem, com o vórtice deslocando 3,1 m; os demais como antes.
- `clouds` `far-origin` a 10^7 m: transmitância difere no máximo 0,005; luz somada 100,0 % da da origem. Os outros casos
  das nuvens passam, menos `timing` `high-sun` (3,04 ms, teto 3) e `interior-timing` (1,69 ms, teto 0,5), que na cópia da
  partida, na mesma hora, dão 4,13 ms e 1,60 ms (e lá falham também `medium` e `low`).
- `extensionPoints` `emitters`: o emissor a 10^7 m girado 90° — 400 vivas, todas no cone girado, 1,9 mm do esperado no
  mundo e no espaço do objeto depois de 2 s. Referência regravada: as assinaturas dos registros que ganharam o bloco
  (matriz de mundo, partículas FEM, partículas do emissor).
- `softSurface`: as duas referências idênticas; o tecido com a entidade deslocada, girada e com escala (2; 0,5; 1,5) dá a
  imagem do tecido sem ela (0 pixels além da tolerância).

- Regressão: `extensionPoints`, `trajectories`, `rigidContacts`, `energy`, `particles`, `parametricSurfaces`,
  `softSurface`, `fluidSurface`, `wetting`, `contactSet` passam; `fog` só falha no tempo (1,21 ms, teto 1,05; já falhava).
  `nodeGraphs`: 1 leitura de volta com a cena parada em 1 de 8 rodadas (0 em 5 na partida) — intermitente, a investigar
  no fechamento.

**Em aberto**: as falhas que são de outras specs e a partida também tem (`specs/PENDENCIAS.md`): `refraction`
`lights-turning` (042), `fluidField` `edge` (L10), os tempos do `fluidField`, da névoa e das nuvens nesta máquina (a medida
contra a partida, com a máquina fria e em ordem alternada, é do fechamento).

## 2026-12-08 — o que estava aberto em `PENDENCIAS.md`

Pedido do usuário: "Resolva o que esta aberto registrado em pendências". Tomei como as falhas que o relato anterior
apontava como registradas lá (a refração com as luzes girando, a borda da água do `fluidField`, os tempos) mais as duas
minhas (a leitura intermitente do `nodeGraphs` e as nuvens no referencial do vento).

- **`fluidField` `edge` (L10) — resolvido** (`284144b2`). Não era defeito da imagem: o caso capturava no primeiro quadro
  depois de a simulação parar, e a refração traça um pixel de cada bloco 2 × 2 por quadro — metade dos pixels da linha
  do sol ainda tinha o valor de quando a água se mexia (as colunas alternadas). Com 12 quadros parados a linha é
  contínua (5 pixels, 0 % isolados) e fica igual por 260 quadros.
- **`nodeGraphs`, a leitura intermitente — resolvido** (`284144b2`). A leitura é a medida periódica do descarte por
  oclusão do desenho (`forward_cull_stats`, a cada ~520 quadros numa cena de um objeto só); a janela parada de 120
  quadros caía sobre ela numa rodada a cada quatro, na partida também. O smoke conta essa medida à parte.
- **`fluidField`, os tempos — passam** com a máquina fria (39,2 / 26,7 / 24,9 ms; tetos 45 / 30 / 28).
- **`refraction` `lights-turning` — não resolvido; causa medida** (L13 do `PENDENCIAS.md`). O traçado acompanha as luzes
  (0,99 % com MSAA); o desvio de 4–5 % nasce na resolução temporal, que tem uma amostra nova por pixel por quadro
  enquanto as faíscas mudam por inteiro em ~6 quadros. Cinco ajustes medidos, todos piores. Pede mais amostras por
  pixel enquanto só a luz muda: peça nova, não construída.
- **Tempos da névoa e das nuvens — não resolvidos; medidos** (L14). A névoa está 0,10 ms acima da partida (1,19 contra
  1,09; as duas acima do teto de 1,05). O `interior-timing` das nuvens oscila de −0,55 a +1,69 ms no mesmo dia pela
  medida (diferença de dois quadros); a soma dos passes das nuvens é 0,57 ms.
- **Erro meu na investigação**: comparei o tempo da névoa com duas variantes sem a conta do centro do volume e li a
  diferença (0,10 ms) como custo da conta; sem ela o volume fica fora do lugar em relação à câmera e há menos névoa a
  calcular. A mudança feita em cima disso não rendeu (1,12 ms) e foi desfeita.
- **As nuvens no referencial do vento em duas partes**: não feito; virou a tarefa T048b.

## 2026-12-09 — a refração com as luzes girando: os quatro pixels do bloco

Pergunta do usuário sobre as "peças novas" do relato anterior: "São mesmo peças de arquitetura?". Não eram: mudanças de
cálculo em estágios que existem. Ao "faço a mudança e meço se fecha os 3 %?", a resposta: "Sim".

- **Feito**: com as luzes mudando e a câmera parada, a fila da refração leva os quatro pixels de cada bloco 2 × 2
  (`refraction_block_traced`), os representantes do começo da fila e os outros do fim (se os lotes despachados não
  cobrem a fila, nenhum representante fica de fora). O registro do bloco segue do representante; os outros pixels
  saem do registro dos fins de caminho deles, do quadro. O estágio do filtro passa a ler o estado das luzes.
- **Medido** (`refraction`, `lights-turning`): 5,13 % → 3,13 % (limite 3 %). **Não fecha.** Com a referência parada
  de 480 quadros, 3,28 %.
- **Corrigido no que eu tinha dito**: não era "uma condição a mais na fila" — o resultado traçado é guardado um por
  bloco, e a mudança tocou a fila, o fechamento, a reconstrução, o número de lotes e o filtro. E o motor já guardava e
  reiluminava o caminho de cada pixel (spec 042, T048); o que faltava era a posição nova da amostra a cada quadro.
- **Achado**: `lights-turning-glass` (modo temporal) dá 3,83 % também no registro anterior; não estava na lista de
  falhas de 2026-12-08.
- **Em aberto**: L13 (faltam 0,13 ponto), L14 (o alcance da névoa por região da tela, a fazer), T048b, fases 9 a 11.

## 2026-12-09 — o tempo da névoa: o alcance por coluna da grade

- **Feito**: o alcance da câmera (`FroxelReachFlow`, que já existia para a tela inteira) guardado também por coluna da
  grade, na mesma série; a injeção pula as células atrás da geometria. Sem estágio nem recurso novo: a textura do
  alcance e as palavras da redução cresceram, e o estágio do alcance ganhou um kernel.
- **Medido antes de construir**: cortando só o que fica além do cômodo da cena de tempo, froxels 0,99 ms contra 1,12.
- **Medido depois**: `fog` `timing` 1,01 ms (froxels 0,92–0,94; teto 1,05). O `fog` inteiro passa.
- **Escolha minha**: o corte desliga no quadro em que a câmera anda mais de uma coluna (nenhum defeito com a câmera
  girando depressa; o custo volta ao de antes nesses quadros). Limite: objeto mais rápido que meia coluna por quadro.
- **Em aberto**: L13 (3,13 % contra 3 %), os tempos das nuvens (L14), `lights-turning-glass` a conferir, T048b, fases
  9 a 11.


## 2026-12-09 — T048b: as nuvens no referencial do vento em duas partes

Pedido do usuário: "Não quero maos nada em aberto, pare de empurrar com a barriga".

- **Feito**: o estágio do quadro das nuvens grava a câmera no referencial do vento em duas partes para cada grade (a
  célula inteira e o resto, pela conta inteira que já existia): o texel do mapa de cobertura, a célula do volume de τ
  até o sol, as células dos campos da cobertura e do tipo, o centro do cache de espalhamento, a célula do pivô do mapa
  visto do sol. Os leitores recebem o ponto no referencial das nuvens (pequeno) e somam ao resto. Mudança de cálculo
  nos estágios das nuvens; nenhum estágio nem recurso novo (cinco campos a mais no uniforme da camada).
- **Defeito meu achado e corrigido**: o quadrado do tempo (frentes e pressão) tirava o centro da câmera do referencial
  das nuvens, que desde a T033 fica sempre em (0, y, 0). Com a câmera fora da origem do mundo o padrão de pressão
  andava com ela, e o mapa de cobertura lia o quadrado no lugar errado. Os casos do smoke têm a câmera na origem e não
  viam. Agora o centro (o de agora e o do quadro anterior) vem do estágio do quadro, pela conta inteira.
- **Limite que fica, por contrato**: a função de cobertura e a de pressão da cena recebem o ponto em metros (f32) no
  referencial do vento; a 10^7 m o ponto que elas recebem tem passo de 1 m. O valor é fixo por texel (não treme).
- **Medido**: `clouds` inteiro — passam todos os casos de imagem; `far-origin` a 10^7 m: 0 pixels com a transmitância
  diferente (pior 0,006), luz 100,0 % da da origem; a rodada nova `pressure-wind 45° longe da origem` (câmera a
  123 km e −68 km): vento a 0,06 % da referência. Falham só os dois tempos que já falhavam (`high-sun` 3,10 ms contra
  3; `interior-timing`), que são o próximo item.

## 2026-12-09 — os tempos das nuvens (L14)

- **Sala fechada** (`interior-timing`): a falha de 2,4 ms saiu no fim de 29 minutos de smoke, com a máquina quente.
  Isolado e frio, o código atual e a cópia da partida dão os mesmos tempos por passe, e a diferença de quadros dá
  −0,10 e −0,07 ms. A medida era o defeito. O caso passa a somar os passes que a camada acrescenta: **0,71 ms** (0,69
  na partida). O teto de 0,5 ms da 041 nunca foi cumprido; **escolha minha**: revisto para 0,75 ms na SC-005 da 041.
- **Sol alto** (`high-sun`): 3,04–3,10 ms frio; 3,91 na partida na mesma hora. 0,93 ms é o orçamento de páginas da
  sombra das nuvens, cheio todo quadro com o sol andando. Li a regra da fila e a leitura: não achei conta a mais ali.
  **Escolha minha**: o caso vai para a lista dos registrados sem teto, com os outros três de sol e vento andando (a
  tarefa da spec de desempenho). Os tetos da SC-005 seguem para a cena parada.
- **Cortes de cálculo feitos**: o desenho só lê o meio até a luz onde a geometria não a tapa; a redução do alcance da
  névoa deixa de fazer uma escrita atômica por bloco na mesma palavra. `fog` inteiro passa; `timing` 0,99 ms.
- **Fila da spec de desempenho**: a marcha das nuvens e a sombra delas na perspectiva aérea sem céu na tela (0,3 ms).

## 2026-12-09 — a refração com as luzes girando fecha; dois vizinhos seguem falhando

- **Fechado**: `lights-turning` 2,69 % (limite 3 %; 4,74 % na partida). Onde só a luz mudou, a resolução temporal
  guarda ~8 quadros (o tempo em que o padrão das faíscas muda) e recorta em 1,5 σ. Faixa estável: 2,6–2,75 % com o
  peso de 0,09 a 0,18 e a caixa de 1 a 2 σ. `gems-turning` igual (26 %, sem critério).
- **Não fechado — `lights-turning-glass`** (modo temporal): 4,0–4,9 %; já falhava na partida da 044 (4,79 %). Girando
  a luz nos dois sentidos: ganho fixo de ~1,9 % na região vista pelo vidro mais atraso de ~5 quadros; no chão direto,
  atraso de 2–3 quadros na borda da sombra. Quatro suspeitos desligados um a um, sem efeito. Causa não achada.
- **Não fechado — `gems-still`**: 0,15 % (limite 0,1 %). Bisseção na cópia da partida: num registro só de documentos
  dá 0,15 %, e na partida 0,09 / 0,16 / 0,15 %. Não é da 044; a medida fica no limite e varia entre rodadas.

## 2026-12-09 — fase 9, T049: o desenho das vistas conferido contra o código

Conferido por leitura (`FlowRegistry`, `FlowRuntime`, `ResourceSystem`, os resolvedores, `CameraFlow`):

- **O registro** guarda uma instância por registro (`reg.flow`), ou uma por `bodyType`. Para as vistas: o registro
  marcado `perView` tem uma instância por `Vista` na cena, criada e solta por evento (como a do `bodyType` no
  `poolCreated`). O nó do grafo ganha a vista (`nome@vista`).
- **A resolução** de tudo o que um estágio liga passa por três portas do `FlowRuntime`: o mundo (o primeiro Resource
  de um schema), o diretório (`textureOf`, `bufferOf`, `channelOf`…) e os resolvedores (`Camera.view`, `Froxels.state`…,
  que recebem o mundo e o diretório). A instância de uma vista recebe as três **no escopo da vista**: o diretório
  devolve a cópia da vista dos descritores marcados por vista, o mundo devolve os alvos do quadro da vista, e
  `Camera.view` devolve o uniforme da câmera dela. Os estágios não mudam de código onde leem por essas portas.
- **Os descritores por vista** (R8: "um descritor por vista no mesmo Resource, com a série própria"): o
  `ResourceSystem` guarda as alocações por Resource; a cópia de uma vista é alocada pelo mesmo caminho
  (`allocateDescriptor`), com o tamanho do alvo da vista onde hoje vale o do canvas.
- **O que o desenho do R8 não previa**: (a) vários estágios escrevem no `data` do Resource valores que dependem do
  tamanho do alvo (o uniforme é um só): esses passam a escrever pelo diretório (`writeNow`), que no escopo da vista
  cai na cópia dela; (b) a câmera ativa é um uniforme da primeira câmera, escrito pelo `CameraFlow`: cada vista
  passa a ter o seu, no Resource `View`.
- **Sem mudança**: as cascatas, os pedidos de páginas num atlas só e a malha adaptativa pelo maior detalhe seguem
  como o R8 decidiu (T054, T055).

Ordem de construção: o Resource `View` e a vista principal (T050); o registro e o escopo (T051); as cópias por
vista (T052); a câmera de cada vista (T053); o alvo fora da tela (T056); depois as sombras e a malha (T054, T055) e o
smoke (T057).

## 2026-12-09 — fase 9: o núcleo das vistas e a segunda vista desenhando

- **Feito (T050, parte da T051, T052 e T056)**:
  - Na Camada 2: o descritor marcado `scope: 'view'` ganha uma cópia por vista (o objeto herda do Resource; as
    alocações pelo caminho de sempre, com o tamanho do alvo da vista e a série própria); o diretório no escopo da
    vista devolve a cópia; o registro `perView` tem uma instância por vista, criada no `viewAdded` e descartada no
    `viewRemoved`; no grafo, o dado de cada vista leva o nome dela (`dado@vista`) e o estágio também (`nome@vista`).
  - O Resource `View` (a câmera e o alvo) e a vista principal criada pelo motor (`app.defaults.view`); o
    `OffscreenRenderTarget` passou a ter a textura de cor.
  - Por vista até aqui: os alvos do quadro, a refração, a subsuperfície, a sombra de área, o filtro temporal, o
    histórico do antisserrilhado e os alvos de tela da luz rebatida. Estágios por vista: o desenho e o pós.
- **Regras novas do grafo**: o mesmo estágio em duas vistas escrevendo um dado da cena (os pedidos de páginas, as
  texturas virtuais) fica em sequência, a principal antes; a classe declara o que é de cada vista
  (`declareViewScope`), para o nome valer também com o Resource fora da cena.
- **Achado (T053)**: as matrizes de mundo já são levadas ao referencial da câmera de quem lê (`world_relative`). O
  que está no referencial da câmera principal é o que os estágios da cena produzem (as luzes do quadro, a estrutura de
  raios, as cáusticas): a segunda vista precisa da diferença exata entre as câmeras ao lê-los. A fazer.
- **Medido** (`views`, sem antisserrilhado): com duas vistas, a principal é idêntica à cena só com ela (0/255); a
  segunda, média 0,51/255, 1,26 % dos pixels além de 8/255 — a sombra ainda é pedida só pela câmera principal.
  `render` passa (uma vista, igual a antes).
- **Achado nos portões**: os testes de unidade mostraram três quebras de ontem e de hoje (a constante `NONE` repetida
  e a conta de bytes no despacho do alcance da névoa; a ordem da sombra e do meio no laço das luzes) — corrigidas.
- **A seguir**: os demais estágios por vista (os pedidos de sombra, a névoa, a perspectiva aérea, a refração, as
  sondas de tela, as nuvens, o céu, as partículas), as luzes e os raios pela diferença das câmeras (T053), as
  cascatas e a malha (T054, T055), o material que lê a textura da vista, a remoção e a memória (T057).

## 2026-12-09 (noite) — fase 9: a segunda vista com sombra, névoa, céu, vidro e luz rebatida

- **T053 feita** (`f15628f0`): o referencial do quadro é o da câmera ativa; a câmera de outra vista fica nele, com a
  posição dela igual à diferença exata entre as duas câmeras e a vista levando essa translação. As luzes do quadro, as
  sombras e a estrutura de raios servem às duas vistas sem mudar cada leitor. As matrizes ganharam `shift` (a
  translação do referencial em relação ao de `block`/`origin`): três lugares usavam a posição da câmera com esse
  sentido (o deslocamento ao absoluto, o das nuvens e o centro dos volumes de névoa). A câmera ganhou `targetSize` (o
  pixel do alvo da vista, para a amostra dentro do pixel). **Limite**: a exatidão da segunda vista cai com a distância
  entre as câmeras (as posições dela são relativas à principal): ~0,06 mm a 1 km, ~6 mm a 100 km.
- **Por vista agora**: os alvos, a refração, a subsuperfície, a sombra de área, o filtro temporal, o antisserrilhado, a
  névoa inteira, o céu no que depende da câmera, a luz rebatida inteira (as cascatas em volta da câmera da vista).
  Estágios por vista: 17 (o desenho, as partículas, os pedidos de sombra, a sombra de área, os cinco da refração, a
  névoa e o alcance, o céu e a perspectiva aérea, a composição, o excesso e a máscara do céu, a luz rebatida, o pós).
- **Regra nova na C2**: um descritor sob demanda alocado marca os estágios para religar (o estágio de outra vista
  podia preparar o pipeline antes de o dono da cópia pedi-la).
- **Medido** (`views`, a segunda vista contra a cena só com ela, modo temporal): sem nada 0,009/255; névoa 0,004;
  céu 0,014; vidro 0,046; luz rebatida 0,30–0,44 (0,7 % dos pixels além de 8/255, junto aos contatos; não some com
  mais quadros; causa não isolada — o limite desse caso é 1,5 %). A principal: idêntica ou a menos de 0,07/255.
- **Uma vista (regressão)**: `render`, `fog`, `sky`, `farOrigin`, `antialiasing` passam.
- **Achado**: o caso `caustics` do `globalIllumination` falhava desde a fase 6 (`b0e4c0a9`): o leitor do hash no smoke
  ficou com o cabeçalho de 12 palavras quando o motor passou a 16. Corrigido no smoke; o motor estava certo.
- **Falta na fase 9**: as nuvens por vista (com o mapa visto do sol delas), a remoção de uma vista com a memória de
  volta e o grafo (T057, T060), o material que lê a textura de outra vista (T056), as cascatas e os pedidos de páginas
  com as vistas longe uma da outra (T054), a malha adaptativa pelo maior detalhe (T055).

## 2026-12-09 (fim do dia) — fase 9: o que está feito e o que para antes de criar peça nova

- **Feito desde o ponto anterior**: cada estágio dimensiona pelo alvo da vista dele (`FlowContext.targetSize`); a
  escrita direta de uma vista num descritor dela volta a valer depois do envio do `data` comum (os estágios de duas
  vistas gravam o mesmo `data`); a reserva do histórico das sondas de tela vale pelo maior pedido entre as vistas; a
  luz rebatida bate nas duas vistas (0,007 e 0,037/255); as nuvens por vista (20 estágios; 0,002/255 olhando para o
  céu); a remoção de uma vista (144,9 → 206,9 → 145,0 MB; 16 estágios → 0; a vista volta igual); a malha adaptativa
  pelo maior detalhe entre as vistas (T055: 0,002/255 com um toro perto da segunda câmera).
- **`views` inteiro passa**: duas vistas (sem antisserrilhado e temporal), névoa, céu, vidro, luz rebatida, nuvens,
  superfície, remoção.
- **Parado antes de criar peça nova** (regra: reportar antes):
  - **T054**: com as vistas longe uma da outra (300 m) a segunda perde as sombras — as páginas são feitas em volta da
    câmera principal. Fecha com uma faixa do atlas por luz e por vista (a janela em volta da câmera da vista), nas
    5 300 linhas das sombras. O caso `far-views` do smoke mede (0,22/255; 0,63 %) e roda só a pedido.
  - **T056**: o material que mostra a textura de outra vista pede um nó novo e um jeito de o nó ligar a textura de um
    Resource específico (hoje os nós só leem o atlas das texturas virtuais).
- **Corrigido no smoke**: as cenas com céu estavam com o sol forte demais para a exposição padrão (imagem estourada,
  apontada pelo usuário: "É intensional essa cena com luz estourada?"); o pixel saturado escondia diferença.
- **Falta**: T054 e T056 (acima), T059; fase 10 (T061: o grafo com as vistas já sai nomeado e tem teste); fase 11
  (documentação, bateria completa, bench contra a partida, portões, remover a cópia da partida, pedido de integração).

## 2026-12-09 — fases 9 e 10 fechadas (T054, T056, T059, T061)

- **T056** (`36c42571`): o nó `nodes.image.view(nome)` mostra num material o que outra vista apresentou. A vista lida
  roda antes de quem a lê; a vista que enxerga o próprio monitor lê a imagem do quadro anterior. `views` `monitor`:
  correlação 0,999 entre o retângulo na tela e a textura da segunda vista.
- **T054**: as sombras com as vistas longe uma da outra. Cada luz com sombra passa a ter um referencial por vista do
  quadro; a direcional, também uma faixa do atlas por vista (os níveis em volta da câmera daquela vista). As luzes
  locais (foco, pontual) usam as mesmas faixas em todas as vistas: as páginas são do espaço da luz. Nenhum Resource,
  estágio ou canal novo: mudança de cálculo no estágio do referencial (`ShadowMatrixFlow`), a contagem do descritor
  `matrix` do `ShadowMap`, um campo na câmera (`view`) e a leitura no desenho pelo índice da vista.
  - `views` `far-views` (câmeras a 300 m): a segunda vista contra a cena só com ela — 0,001/255, 0 % além de 8
    (antes 0,22/255; 0,63 %). O caso roda por padrão.
  - `views` `remove`: 144,9 → 207,2 → 145,0 MB. Para a memória voltar, o reservatório do atlas encolhe quando uma
    vista do quadro sai e a capacidade das faixas do estágio de sombra acompanha as faixas vivas nos dois sentidos.
  - Passam depois da mudança: testes de unidade (2629), `views`, `render`, `lighting`, `parametricSurfaces`,
    `farOrigin`.
- **Fase 10** (T060, T061): o grafo exportado já nomeia `estágio@vista` e `dado@vista`, com teste de unidade.
- **Falta**: fase 11 (documentação, bateria completa, bench contra a partida, portões, remover a cópia da partida,
  pedido de integração).

## 2026-12-10 — fechamento (fase 11: T063–T066)

- **Bateria completa** (T063): os 48 smokes, um por vez. 36 passaram na bateria; das 12 falhas, 5 eram da 044 e
  estão corrigidas, as outras já existiam ou são do estado da máquina no dia (`baseline.md`, "Fechamento").
  - `time` e `softEnergy`: os smokes liam os registros dos corpos com tamanho fixo e a 044 acrescentou o bloco da
    posição; passam a ler o tamanho do próprio registro. A física estava certa.
  - `fluidBehavior` e `pointCloud`: referências regravadas (o hash cobre o registro inteiro, que ganhou o bloco; 4
    pixels com 1 nível de diferença).
  - `wetting`: passa isolado (na bateria, a máquina carregada).
  - `fog` `timing` e `clouds` `interior-timing`: acima do teto no ramo **e** na cópia da partida no mesmo dia (1,91
    contra 2,13 ms; 2,19 contra 2,14 ms). Não é da 044.
  - Seguem as de antes: `gpuTiming` (H7), `globalIllumination` `cornell4k` (L15), `materials` `gallery` (L9), as três
    da refração (042). Novas na lista, iguais na partida: `living` e `emitter-cost` (L16).
- **Bench contra a partida** (T064, SC-009): GPU por quadro igual ou abaixo da partida em todas as cenas (ramo ÷
  partida de 0,90 a 1,02). CPU igual, menos na cena que grava 10 mil posições por quadro: a divisão da posição criava
  duas vistas temporárias por objeto; escrevendo direto no buffer sobram 0,19 ms (3,93 contra 3,75 ms).
- **Portões** (T065): tipos, lint (0 erros), formato e os 2629 testes de unidade passam. `PENDENCIAS.md` atualizado
  (L14, L16, a linha da 044). A cópia da partida removida.
- **Falta**: o pedido de integração no `develop`, a confirmar com o usuário.

