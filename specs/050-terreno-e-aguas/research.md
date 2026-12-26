# Pesquisa: terreno procedural e águas em grande escala (050)

**Data**: 2026-12-24 · **Ramo**: `feature/050-terreno-e-aguas` · **Spec**: [spec.md](spec.md)

Duas leituras, sem rodar nada na GPU: as referências (web) e os pontos de integração no código (`develop` em
`bcd92838`). As decisões abaixo são propostas até as medidas M1–M6 e o aval das peças novas (seção 4).

## 1. O que as referências dão

Marcação: **[lido]** fonte aberta; **[2ª mão]** a fonte original não abriu e o conteúdo vem de outra que a cita.

| Tema                       | Fonte                                                                                    | O que se usa dela                                                                                                                                                                                           |
| -------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Espectro do mar            | Horvath 2015 [lido]                                                                      | JONSWAP (α = 0,076·(U²/(F·g))^0,22; ωp = 22·(g²/(U·F))^(1/3); γ = 3,3), TMA (fator de profundidade de Kitaigorodskii), espalhamento direcional e swell; dispersão ω² = (g·k + (σ/ρ)·k³)·tanh(k·h)           |
| Cascatas                   | gasgiant/FFT-Ocean [lido], GodotOceanWaves [lido]                                        | 3–4 cascatas de 256², cada uma com uma faixa de número de onda disjunta (sem energia contada duas vezes, sem emenda); FFT de Stockham em buffers, a linha inteira por despacho                              |
| Quebra e espuma            | gasgiant, GodotOceanWaves [lido]                                                         | Jacobiano do deslocamento horizontal: J = (1+λDxx)(1+λDzz) − λ²Dxz²; J < 0 é a onda dobrada                                                                                                                 |
| Onda na costa              | Crest [lido, documentação]; Jeschke & Wojtan 2017 [lido], 2018 [lido]                    | Nenhuma resolve: o Crest só atenua pela profundidade ("problema em aberto"); os wavelets de 2018 não tratam água rasa; os pacotes de 2017 tratam (Snell com a velocidade de grupo, ω fixo) mas rodam na CPU |
| Detalhe pela distância     | Asirvatham & Hoppe 2005 [lido]; Strugar 2010 [lido]; Crest [lido]                        | Anéis em volta da vista com os vértices presos à grade e transição por distância; a transição do CDLOD (o vértice ímpar desliza para o par) dispensa faixas de costura                                      |
| Águas rasas                | Chentanez & Müller 2010 [lido]; Brodtkorb et al. 2010 [lido] (Kurganov–Petrova [2ª mão]) | Grade deslocada, altura em forma de fluxo a montante (conserva massa), limitadores de estabilidade, molhar e secar; Kurganov–Petrova como referência de validação                                           |
| Escoamento, bacias e lagos | Jain et al. 2024 (FastFlow) [lido]                                                       | Um receptor por célula; vazão e depressões em número logarítmico de passadas (saltos de ponteiro, sela de menor cota por bacia); nível do lago; lei da potência do rio implícita                            |
| Erosão                     | Jákó & Tóth 2011 [lido] (Mei et al. 2007 [2ª mão]); Šťava et al. 2008 [lido]             | Capacidade de transporte, dissolução e deposição, erosão térmica por ângulo de talude; float32 obrigatório                                                                                                  |
| Altura ↔ partículas        | Chentanez & Müller 2010 [lido]; Chentanez, Müller & Kim 2014 [lido]                      | Cada partícula tira ou devolve altura e momento; faixa de mistura na borda; condição de quebra; a face de cachoeira troca o fluxo por partículas                                                            |
| Corpos                     | Chentanez & Müller 2010 [lido]; Yuksel 2007 [lido]                                       | Empuxo, arrasto e sustentação por amostragem do casco; o volume varrido depositado na grade de águas rasas faz a esteira                                                                                    |
| Cachoeira em jogos         | Malan 2022 (Horizon Forbidden West) [lido]                                               | Nada é simulado em tempo real ali; não achei jogo que simule o corpo da queda                                                                                                                               |

Não abriram: Tessendorf 2001, Losasso & Hoppe 2004, Kass & Miller 1990, Cordonnier 2016, Thürey 2007, O'Brien & Hodgins
1995, Barnes. Custos relatados são de placas de mesa (FFT de 4 cascatas de 256²: ~0,1 ms numa RTX 4070; águas rasas
256²–512²: 0,6–1,3 ms em GTX 480/780 Ti; FastFlow até 4096²: < 55 ms numa RTX A6000). Não há medida em Apple M4 nem em
WebGPU.

## 2. O que o código dá e o que impede

| Ponto                     | Hoje                                                                                                                                                                                            | Consequência                                                                                                                                                             |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Domínio de partículas     | Um por cena; caixa e âncora fixadas no construtor; a grade de vizinhos é uma tabela periódica de 80 células por eixo; domínio aberto retira o que sai; vários corpos de fluido no mesmo domínio | Um domínio grande e aberto já aceita partículas em lugares separados. Falta a âncora acompanhar a vista (precisão em float32 longe dela) sem recriar a busca de vizinhos |
| Nascer e morrer           | Reserva de capacidade; a torneira preenche; retirar e reviver existem na GPU; sem compactação (as retiradas seguem percorridas)                                                                 | A região de partículas cabe no molde da torneira; o custo é o da capacidade, não o das vivas                                                                             |
| Superfície das partículas | Um campo por cena, em blocos esparsos; fechada em volta das partículas; aceita outras superfícies de nível (`DensitySurface`)                                                                   | A junção com a água ampla pede que o campo receba a água ampla como superfície de nível na faixa de mistura                                                              |
| Óptica                    | Uma amostra por pixel por quadro; custo = pixels com pedido × interfaces × pontos de espalhamento; a absorção usa o comprimento traçado até o próximo acerto                                    | A água ampla precisa estar na estrutura de raios (para a segunda interface e o fundo) e o custo por pixel precisa ser medido em tela cheia                               |
| Estrutura de raios        | Malha de mesma topologia: só refaz as caixas; contagem que muda: reconstrói; 1 milhão de triângulos com refit ≤ 1 ms; tipos de primitiva: triângulos e volume                                   | Uma malha de mar ou de terreno que muda de contagem a cada quadro reconstrói a hierarquia inteira. Um campo de altura não entra sem triângulos                           |
| Superfície paramétrica    | Até 4096 retalhos × nível 6 (4096 segmentos por eixo); sem frestas; por vista; colisor de altura em grade fixa de até 2048²                                                                     | Em 16 km, 3,9 m por segmento e 7,8 m por célula do colisor: longe dos 10 cm do SC-001 e do 1 cm do SC-003                                                                |
| Grafo de Geometria        | Regra por elemento sem leitura de vizinho; sem repetição; saída só de malha, pontos e cópias                                                                                                    | Erosão e escoamento (vizinhos, muitas passadas) e a saída "mapa de alturas" não cabem no grafo como está — é a segunda leva que a 049 adiou                              |
| Estado em textura         | Canal temporal com `history` e `rotate: 'write'` (gás, froxels, sol); o anel gira por quadro ou por escrita, não por subpasso                                                                   | O estado das águas rasas e das cascatas cabe no molde                                                                                                                    |
| Subpassos                 | Grupo com solvers e acopladores; o MPM já é um solver em grade no grupo                                                                                                                         | As águas rasas entram como solver do mesmo grupo e a troca de massa como acoplador                                                                                       |
| Forças em corpos          | Soma de impulso e torque por ponto (`RigidReaction`, acúmulo atômico); empuxo plano existe como campo                                                                                           | O empuxo pela água ampla cabe no molde                                                                                                                                   |
| Consultas                 | Pares de pools consulta/resposta resolvidos a cada quadro com passos; pipelines fixos                                                                                                           | A consulta da água é um par de pools e um kernel a mais                                                                                                                  |
| Espuma, borrifo, bolhas   | Exigem um corpo de fluido como fonte; os critérios usam a vizinhança das partículas                                                                                                             | A espuma da água ampla (da quebra) pede outra fonte no mesmo estágio                                                                                                     |

## 3. Decisões propostas

- **D1 — O relevo é um mapa de dados por níveis, não uma malha.** Altura, sedimento, umidade e a marca de leito e
  margem ficam em páginas de um atlas, em anéis de resolução em volta de cada vista (10 cm perto, dezenas de metros no
  horizonte) e um nível grosso do domínio inteiro (16 km a 8 m = 2048²). Tudo o que precisa do relevo lê o mesmo dado:
  o desenho, o colisor, os raios, as águas, o material.
- **D2 — O relevo é gerado pelo Grafo de Geometria**, com o que falta nele: um conjunto em grade com valores por
  célula, a regra que lê as células vizinhas, a repetição de um trecho do grafo e a saída em páginas. Erosão e
  escoamento são nós sobre isso.
- **D3 — Relevo em duas escalas.** No nível grosso, o relevo de grande escala: ruído em camadas, lei da potência do rio
  implícita e o escoamento com depressões resolvidas (FastFlow) — é dele que saem rios, lagos e costa. Nos anéis finos, o
  detalhe por ruído e a erosão local, determinísticos pela posição no mundo (a mesma célula dá o mesmo valor em qualquer
  quadro e em qualquer vista).
- **D4 — A malha do terreno e a do mar usam o detalhe por vista que já existe** (a malha adaptativa da superfície
  paramétrica: sem frestas, por vista, com sombra), estendido para descer mais níveis perto da vista, lendo a altura
  das páginas. Não se cria um desenho de anéis à parte.
- **D5 — Nos raios, o relevo e a água ampla entram como campo de altura**, um tipo de primitiva novo na estrutura
  existente (hoje: triângulos e volume), cruzado por marcha na pirâmide de máximos do próprio dado. É raio contra a
  geometria do quadro, sem tabela de visibilidade. Evita reconstruir uma hierarquia de milhões de triângulos a cada
  quadro.
- **D6 — O colisor do relevo lê as páginas** (o colisor de altura que existe, com a fonte trocada da grade fixa para o
  atlas), com a resolução do anel em que o corpo está.
- **D7 — Mar**: TMA com espalhamento direcional e swell, 4 cascatas de 256² de faixas disjuntas, FFT de Stockham como
  kernel genérico novo, deslocamento horizontal e Jacobiano. O estado é função do tempo (repetível).
- **D8 — A onda na costa é das águas rasas.** O espectro vale ao largo; perto da costa e de cada vista roda uma grade de
  águas rasas (Chentanez & Müller 2010) que recebe o espectro na borda do largo, e é nela que a onda encurta, vira e
  quebra. Na faixa de transição a amplitude do espectro é atenuada pela profundidade (TMA por cascata). As referências
  não resolvem isso de outro modo.
- **D9 — Rios e lagos em duas escalas.** Longe da vista, a solução estacionária da rede de água (vazão do escoamento,
  profundidade e velocidade pela declividade e pela seção do leito). Perto, a grade de águas rasas em anéis, iniciada
  e alimentada por ela. O rio profundo sai do mesmo fluxo h·v, com o perfil de velocidade na vertical e na seção
  reconstruído (lei logarítmica).
- **D10 — A região de partículas não é um domínio novo.** O domínio de partículas passa a ser o mundo, aberto; as
  partículas só existem onde a água ampla as cria (contato e quebra perto de uma vista) e são retiradas de volta, pelo
  molde da torneira, com a troca de massa e momento de Chentanez & Müller (2010) e a faixa de mistura de 2014. A âncora
  do domínio acompanha a vista. O campo da superfície recebe a água ampla como superfície de nível na faixa de mistura.
- **D11 — Cachoeira**: a face de cachoeira (onde o leito cai mais que o limiar, o fluxo das águas rasas vira partículas
  e a massa volta embaixo). Longe da vista, a queda é uma lâmina da própria água ampla com a cobertura de espuma dada
  pela vazão e pela altura.
- **D12 — Espuma**: uma cobertura por célula da água ampla, alimentada pela quebra (Jacobiano, condição de quebra das
  águas rasas, partículas que voltam) e dissipada no tempo; entra no material como camada com espalhamento. O borrifo
  e as bolhas são as partículas secundárias que existem, com a água ampla como segunda fonte.
- **D13 — Corpos**: empuxo, arrasto e sustentação por amostragem do casco contra a água ampla, somados como impulso e
  torque; o volume varrido é depositado na grade de águas rasas.
- **D14 — Óptica**: a que existe. A água ampla é uma interface transmissiva com o fundo atrás; a cor vem da absorção e do
  espalhamento do material.

## 4. Peças novas de arquitetura (relatadas antes de criar)

| #   | Peça                                                                                                                | Por que não cabe no que existe                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| P1  | No Grafo de Geometria: conjunto em grade com valores por célula, regra que lê vizinhos, repetição, saída em páginas | O grafo só tem regra por elemento, uma passada, e saída de malha, pontos e cópias           |
| P2  | Na estrutura de raios: a primitiva campo de altura                                                                  | Só há triângulos e volume; malha de contagem variável reconstrói a hierarquia a cada quadro |
| P3  | Na malha adaptativa: mais níveis perto da vista e a altura lida das páginas                                         | O teto é 4096 segmentos por eixo e a função é uma expressão                                 |
| P4  | No domínio de partículas: a âncora que acompanha a vista                                                            | Domínio e âncora são fixados na criação; movê-los hoje recria a busca de vizinhos           |

No molde existente, sem aval: os estágios e recursos do mar, das águas rasas, da rede de água, da espuma e dos corpos; o
kernel de FFT; o par de pools da consulta da água; a segunda fonte das partículas secundárias; o colisor lendo as
páginas.

## 5. Medidas antes de fixar o plano

- **M1** — custo por pixel da óptica numa interface transmissiva plana cobrindo a tela, com fundo a 2 m e a 50 m, nos
  três perfis (o SC-013 depende disto).
- **M2** — custo de reconstruir, na estrutura de raios, uma malha de 0,5, 1 e 2 milhões de triângulos por quadro
  (confirma ou desfaz a D5).
- **M3** — a malha adaptativa com 16 km: triângulos e tempo para chegar a 10 cm sob a vista se os níveis descerem.
- **M4** — FFT de 256² e de 512² em WGSL no M4: uma cascata e quatro.
- **M5** — águas rasas de 512² e 1024² no M4, um passo.
- **M6** — mover a âncora do domínio de partículas a cada quadro: custo e o que se perde.

## 6. Medidas feitas (2026-12-24, M4 Max, 1280 × 720, modo temporal)

Aval do usuário às quatro peças e às medidas: "Ok" (2026-12-24).

**M1 — a óptica com a água cobrindo a tela.** Lâmina de água plana de 4 km, fundo difuso, sol, câmera a 2 m olhando
para o horizonte; tempo de relógio por quadro (os carimbos por passe se sobrepõem no M4 e somam 7× o vão: não servem).

| Cena                                | baixo   | médio   | alto    |
| ----------------------------------- | ------- | ------- | ------- |
| Seca (só o fundo)                   | 10,1 ms | 10,8 ms | 10,9 ms |
| Água, fundo a 2 m                   | 37,1 ms | 37,1 ms | 58,4 ms |
| Água, fundo a 50 m                  | 38,4 ms | 37,3 ms | 58,2 ms |
| Água, fundo a 2 m, sem espalhamento | 38,3 ms | 37,0 ms | 57,1 ms |

No perfil baixo, uma parte desligada por vez: sem as cáusticas 23,4 ms; teto de 2 interfaces 37,4 ms; reflexo desligado
37,7 ms (sem efeito: o reflexo da interface vai no mesmo pedido da refração); refração desligada 40,5 ms (o vão cai de
29 para 19 ms mas o relógio não — não entendido, a rever ao tratar do custo).

O que se conclui:

- A água em tela cheia custa hoje **27 ms além da cena seca** no perfil baixo: 2,2 quadros de 60 Hz. O SC-013 não
  fecha com a óptica como está.
- **Metade disso são as cáusticas** (14 ms), que hoje miram a caixa inteira da água (4 km). Com fundo a 2 m ou a 50 m o
  custo é o mesmo: elas não se limitam à água rasa perto da vista.
- A outra metade (13 ms) é fixa por pixel — não depende da profundidade, do espalhamento nem do teto de interfaces.
  São ~0,9 milhão de pixels (metade por quadro, no xadrez): ~28 ns por pixel traçado.
- Logo, o trabalho da 050 inclui o custo da óptica para a água ampla: as cáusticas só onde o fundo está perto da vista
  e raso, e o custo fixo por pixel da refração de uma interface simples (a medir por etapa quando for tratado).

**M2 — a malha grande nos raios.** O caso `scale` do `rayScene`: 999 698 triângulos de uma superfície animada, reajuste
da hierarquia **0,87 ms por quadro** (mediana); 200/200 acertos. O número de "construção" do caso (0,39 ms) é o maior
quadro de um passe só e não mede a construção inteira — não usado.

O que se conclui: uma malha de **topologia fixa** de 1 milhão de triângulos que se move todo quadro custa menos de 1 ms
nos raios. Isso muda duas decisões:

- **D4 revista** — a malha do terreno e a do mar são malhas do Grafo de Geometria em anéis de contagem fixa em volta da
  vista (um nó de grade em anéis, com os vértices presos à grade do nível e a transição por distância), e não a malha
  adaptativa estendida. Dez níveis de 255² a partir de 10 cm cobrem 16 km com ~1 milhão de triângulos. A malha de grafo
  já é desenhada, faz sombra, entra nos raios (por reajuste) e nos reflexos (049).
- **D5 revista** — a primitiva campo de altura nos raios deixa de ser necessária: os raios cruzam a mesma malha que se
  desenha. Das quatro peças, a **P2 e a P3 saem**; ficam a P1 (o campo em grade no grafo) e a P4 (a âncora das
  partículas), e o nó de grade em anéis entra no molde dos nós de conjunto.

**M3 a M6** — ficam para a fase em que cada peça nasce (a FFT, as águas rasas, a âncora e a malha em anéis medidas no
próprio caso de smoke), com o critério da spec; as referências dão ordens de grandeza abaixo de 1,5 ms para cada uma em
placas mais fracas que o M4 Max.

**M3 — a malha em anéis em tamanho real** (2026-12-25, smoke `terrain`, caso `aneis`; 640 × 360, com sombra e estrutura
de raios). O terreno de 11 níveis de 256² células, 10 cm sob a vista e 26,2 km de lado: 570 459 vértices e 1 114 112
triângulos, fixos. Num voo a 83 m/s (a câmera anda 1,4 m por quadro): relógio de 9,8 ms por quadro (com as leituras de
volta do caso); o vão da GPU 6,6 ms; por estágio (somas com sobreposição, servem de ordem de grandeza): a estrutura de
raios 3,4 ms, o desenho 2,1 ms, a sombra 2,1 ms, o grafo 0,56 ms. O grafo é barato porque cada nível só é refeito
quando a vista anda duas células dele (os outros são pulados). Nenhuma aresta aberta nos três quadros conferidos, e os
índices não mudam.

O colisor de malha de grafo que existe (`MeshCollider.fromGraph`) não serve a esta malha: guarda 40 palavras por
triângulo (178 MB para 1,1 milhão) e refaz a árvore a cada gravação do grafo. O colisor do terreno lê as alturas dos
níveis (um modo a mais do colisor de superfície, com os dados gravados pelo grafo na faixa dele no pool).

**M4 e a óptica do mar** (2026-12-26, smoke `ocean`, caso `superficie`; 1280 × 720, perfil alto, o mar em ~60 % da tela,
sem fundo; vão da GPU por quadro).

A primeira medida deu 488 ms por quadro, e eu concluí errado que era o custo da óptica (o espalhamento do meio e os
raios rasantes sobre as ondas). A medida seguinte desmentiu: com o mar quase liso (vento de 0,3 m/s) o quadro ficava
**mais lento** (655 ms), e o tempo estava todo no passe do traçado. A causa era a estrutura de raios:

- A hierarquia ordenava as primitivas por um código de 10 bits por eixo na caixa da malha. Numa caixa de 30 km por 2 m,
  a célula desse código tem 29 m de lado: os três níveis de perto da câmera (40 mil triângulos de 0,25 a 1 m) caíam nas
  mesmas quatro células, e dentro delas a árvore era separada pela ordem dos índices — tiras de linhas da grade, que
  todo raio de perto cruzava às centenas.
- **Correção** (`ray_morton_fit`, e `mortonFit` na referência): os 30 bits vão para o eixo em que a célula ainda é
  maior. Num cubo é o mesmo código de antes; na caixa achatada do mar ou do terreno os bits vão para os dois eixos
  largos (células de 0,9 m em 30 km).
- No caminho apareceu outro defeito: o raio paralelo a um eixo que passa exatamente na face de uma caixa (um raio
  vertical sobre um vértice de uma malha em grade) dava 0 × ∞ no teste da caixa e a perdia. O inverso da direção agora é
  finito (`ray_inverse`); no caso `raios` do `terrain`, 81 de 81 raios acertam (antes 79 a 81, conforme a ordem).

| Cena (depois da correção)                      | Vão da GPU | O traçado |
| ---------------------------------------------- | ---------- | --------- |
| O mar com o material `seaWater()`, perfil alto | 24,3 ms    | 17,2 ms   |
| Sem as cáusticas                               | 23,1 ms    | 17,3 ms   |
| Sem o espalhamento do meio                     | 17,3 ms    | 10,2 ms   |
| Perfil baixo (tudo ligado)                     | 16,6 ms    | 10,1 ms   |
| Sem a refração traçada (a água sem a óptica)   | 6,5 ms     | 0,6 ms    |

O que fica para a fase E: o traçado da água ampla custa 17 ms no perfil alto, dos quais 7 ms são o espalhamento do meio
(quatro pontos por trecho, dois raios por ponto) e 10 ms o reflexo e a refração de cada pixel. O quadro de 60 Hz tem
16,7 ms para tudo: a medida que decide é a da costa inteira (terreno, mar e céu), no caso `custo`.

**SC-006 (repetição), primeira medida**: de 2 km de altura olhando para baixo a imagem sai quase uniforme (desvio padrão
da luminância 0,8 em 255) com uma grade fraca de período ~275 m (autocorrelação 0,55). Duas causas a tratar: a malha em
anéis só acompanha a vista em x e z (de 2 km de altura o nível de 25 cm fica sob a câmera: o detalhe tem de subir de
nível com a altura), e a grade (a investigar depois da fase E, que muda a imagem).

**M5 — as águas rasas** (2026-12-27, smoke `shallowWater`, caso `custo`; a água em movimento, dois passos por quadro —
três programas por passo): 512² células, 1,04 ms de GPU por quadro; 1024², 3,37 ms.

**O mar depois da correção da hierarquia, da mistura e da pirâmide** (2026-12-27, caso `superficie`, com o céu; 1280 ×
720, perfil alto): 24,1 ms de GPU por quadro (o traçado 15,9; o desenho 3,9). A pirâmide das cascatas numa passada só
custava 6,6 ms — uma invocação somava as 65 536 amostras da cascata para o último nível —; em duas passadas de blocos
de até 256 amostras ela some da lista dos passes.

## Rocha sob influência de água (pesquisa de 2026-12-26)

Pedida pelo dono do projeto depois de ver a rocha, as pedras e o chão da cena `cachoeira` ("melhoraram, mas há algo
artificial"). Pesquisa na Web; as imagens de referência (Wikimedia Commons) ficaram na pasta temporária da sessão. O que
não tem valor numérico confiável está dito. Regras acionáveis num gerador procedural:

### Forma

- **Queda**: soleira dura sobre rocha mais mole; o respingo escava um abrigo recuado atrás da queda e a soleira desaba em
  blocos angulosos, do mesmo material dela, ao pé (Wikipedia, *Waterfall*). O poço fica colado ao pé: a distância
  horizontal da borda ao poço é de no máximo 25 % da altura (Mabin, 2000). A jusante, uma garganta de paredes íngremes.
- **Marmitas e caneluras** no leito de rocha exposta perto de quedas e corredeiras: cavidades lisas, cilíndricas, mais
  fundas que largas (0,6 a 1,5 m nos exemplos de campo); sulcos rasos alongados no sentido da corrente, em fileiras.
  Rocha polida só até a altura das cheias; acima, áspera.
- **Leito de riacho de montanha** (declive acima de 2–3 %): degraus e poços, um poço a cada 1 a 4 larguras do canal, o
  degrau da altura do maior bloco; espaçamento entre regular e aleatório. Pedras achatadas imbricadas (apoiadas umas nas
  outras, o plano mergulhando rio acima). Grosso nos trechos rápidos, fino nos poços. Areia na face de montante dos blocos.
- **Arredondamento**: primeiro somem as arestas, depois a pedra encolhe; bloco caído do paredão é anguloso, seixo do leito
  já perdeu as quinas.
- **Paredão**: as juntas vêm em famílias paralelas de espaçamento regular; duas famílias a cerca de 90° dão blocos
  retangulares; basalto dá colunas de 3 a 8 lados; granito, lajes curvas. Tálus ao pé a 28–40°, as peças maiores mais
  longe, o tamanho do bloco igual ao espaçamento das fraturas.

### Aparência

- **Molhado** (Lagarde, *Water drop 3b: physically based wet surfaces*): a cor difusa cai por um fator que vai de 1,0
  (sem poros) a 0,2 (muito poroso), `difuso *= mix(1, mix(1, 0.2, porosidade), umidade)`; sem mapa de porosidade,
  `porosidade = saturate(((1 − brilho) − 0,5) / 0,4)`. A cor ganha saturação; o brilho sobe para o da água (F0 0,02). Só
  baixar a rugosidade dá plástico. Ao secar, o brilho some antes do escurecimento: a borda da zona molhada é escura e fosca.
  Valores de tabela: areia seca 0,4 e molhada 0,23; rocha seca 0,3–0,4.
- **Faixas do nível da água para cima**: submerso (película de algas e diatomáceas, mais nos trechos calmos; sedimento
  fino); faixa de variação do nível (linha escura; em água dura, anel claro de carbonato cuja largura é a variação do
  nível); zona 10–30 cm acima da água, a de mais musgo; zona de respingo junto à queda (musgos e hepáticas, sempre escura
  e úmida; plantas maiores só em fendas e prateleiras); acima, líquens e rocha seca clara. Larguras em centímetros: sem
  valor confiável.
- **Escorridos**: listras escuras verticais de biofilme (cianobactérias) onde a água escorre de vez em quando — nascem em
  fendas, tetos e saliências, descem pela linha de maior declive e afinam; só cor, sem relevo. Listras claras de calcita;
  manchas de ferro (laranja) e manganês (preto) acima de nichos e em depressões.
- **Musgo**: em superfície áspera, fendas e depressões que seguram água; em parede cresce em linhas ao longo das juntas,
  não espalhado; mais denso em volta da base dos blocos; só em substrato estável (bloco fixo, não seixo que rola); avança
  da fenda para a superfície vizinha.
- **Detritos**: folhas em pacotes presos na face de montante de pedras e galhos; espuma natural creme a marrom (não branca
  pura) abaixo de quedas e em redemoinhos.

### Técnica (o que os motores fazem)

- Três escalas na mesma rocha (macro, base, micro); variação de cor em coordenadas do mundo atravessando várias rochas
  encostadas, para o conjunto parecer uma formação só (amostra de rocha da Unity); variação de baixa frequência em três
  cascatas (1–4 m, 100 m, terreno inteiro — Serious Sam 4).
- Máscaras calculadas por inclinação, altura e normal, com ruído na rampa (Frostbite); na transição entre dois materiais,
  misturar pela altura do relevo de cada um (o de cima fica nas reentrâncias); depósito por cima (musgo, areia) pela
  componente vertical da normal somada à de detalhe; umidade maior nas partes baixas; escorrido na face vertical, poça na
  horizontal (Gears Tactics).

### As causas mais prováveis do ar artificial, em ordem (julgamento da pesquisa)

1. Contato sem transição entre a rocha e a água ou o chão. 2. Rugosidade uniforme. 3. Falta de variação em escala grande.
4. Detalhe sem causa (ruído igual em todo lugar). 5. Forma sem estrutura de fratura. 6. Pedras todas com o mesmo
arredondamento e tamanho. 7. Molhado igual para tudo, ou só brilho. 8. Cores saturadas e musgo em tapete uniforme.
9. Leito sem organização. 10. Falta de sujeira e detritos.

Fontes principais: seblagarde.wordpress.com (Water drop 3a e 3b); en.wikipedia.org (*Waterfall*, *Pothole (landform)*,
*Imbrication (sedimentology)*, *Joint (geology)*, *Columnar jointing*, *Scree*, *Tufa*); eprints.whiterose.ac.uk/96223
(formas esculpidas em leito de rocha); frontiersin.org/articles/10.3389/fmicb.2024.1430059 (Tintenstriche);
anbg.gov.au/bryophyte (micro-habitats de musgo); nps.gov/articles/desertvarnish.htm; docs.unity3d.com (Production Ready
Rock); 80.lv (Gears Tactics; rock shaders); os slides de terreno do Frostbite e do Serious Sam 4.

## Mecânica de ondas na praia (pesquisa de 2026-12-26)

Pedida pelo dono do projeto depois de reprovar a primeira arrebentação ("isso não é onda, é degrau"; "a espuma deveria
ser partícula"). Pesquisa na Web; "(resumo)" marca o que só foi lido pelo resumo da busca. As imagens de referência
ficaram na pasta temporária da sessão.

### O diagnóstico

O degrau é o resultado correto das águas rasas (Saint-Venant) usadas no lugar errado. Sem dispersão a onda empina e vira
choque muito antes do ponto de quebra; o choque conserva massa e momento e dissipa energia — é o modelo certo de uma
onda JÁ quebrada (o bore) e do espraiamento, não da onda que chega, empina e quebra (arxiv.org/pdf/1902.03021). Um campo
de altura reproduz o empinamento mas não a dobra do lábio (Thürey et al. 2007).

### Física

- **Dispersão**: ω² = g k tanh(kh); água rasa quando h < L/20, com c = √(gh). O período não muda no caminho.
- **Empolamento**: o fluxo de energia se conserva; no limite raso H ∝ h^(−1/4) (lei de Green).
- **Forma antes da quebra**: crista aguda e alta, cavado longo e plano (Stokes → cnoidal, número de Ursell H λ²/h³ acima
  de 10–25); na zona de surfe a onda inclina para a frente (dente de serra).
- **Critérios de quebra**: declividade H/L ≤ 0,142 tanh(kh) (Miche); H/h de 0,6–0,8 na derramante e 0,8–1,2 na
  mergulhante (0,78 para a onda solitária); cinemático — a água na crista passa a celeridade.
- **Tipo de quebra** (Iribarren, ξ = tan β / √(H0/L0)): derramante ξ < 0,5 (praia plana; o rolo de espuma desce a face;
  quebra ao longo de 6–7 comprimentos de onda); mergulhante 0,5–3,3 (o lábio se projeta e cai à frente); colapsante e
  ascendente acima de 3,3.
- **Anatomia da mergulhante** (em períodos da onda): 0,37 T empina e começa a dobrar; 0,56 T o jato; 0,67–0,8 T o impacto
  e o engolimento da cavidade; 1,04 T o respingo secundário. O jato cai a ~√(g H); a nuvem de bolhas desce até ~H. A
  quebra percorre 4 a 8 alturas de onda.
- **O bore real não é um degrau**: tem um rolo de ar e água (área ~0,9 H², comprimento 2,9 (H2 − H1)), frente inclinada
  de ~30° caindo a 10°; H ≈ 0,42 h na zona saturada; para de quebrar quando o Froude do bore cai abaixo de 1,3.
- **Espraiamento**: o bore colapsa na praia e a subida é uma ruptura de barragem sobre leito seco (aqui as águas rasas
  são o modelo certo); 2–5 m/s; atrito 0,02–0,1; a descida é mais longa, fina e supercrítica e empina a onda seguinte;
  alcance de Hunt R = tan β √(H0 L0); sobrelevação máxima (5/16) γ Hb.

### Espuma, bolhas e borrifo

- O ar entra pelo tubo aprisionado, pelo impacto do jato e pelo rolo, em proporção à energia dissipada
  (ε = b ρ c⁵ / g por metro de crista, b = 0,4 (S − 0,08)^(5/2)). Bolhas: escala de Hinze 1–2 mm, N ∝ R^(−10/3) acima
  dela; as grandes sobem a 0,2–0,3 m/s.
- A espuma de um evento dura 0,2 a 10 s (efetivo 1,4–4,8 s; mancha maior dura mais); com matéria orgânica, horas. Dois
  estágios: a crista ativa e densa, e a mesma mancha amadurecendo, mais larga e rala.
- Borrifo: gotas do lábio e do respingo (≥ 0,1 mm; velocidades de ~c até 4 c nos eventos fortes), e gotas do estouro das
  bolhas.

### Simulação

- **Termo dispersivo validado e em tempo real na GPU**: Boussinesq estendido de Madsen & Sørensen (B = 1/15) sobre um
  esquema de volumes finitos de águas rasas; custa um sistema tridiagonal por linha e por coluna a cada passo (Celeris,
  arxiv.org/pdf/1611.05984; existe versão em WebGPU com os shaders abertos).
- **Quebra híbrida**: onde a quebra é detectada (|∂η/∂x| ≥ tan 30° ou η_t > 0,6 √(gh)), desligar a dispersão — a frente
  vira choque; religar quando o Froude do bore cai abaixo de 1,3.
- **Altura → partículas** (Chentanez & Müller 2010; Chentanez, Müller & Kim 2014; Thürey 2007): a frente é detectada
  por |∇η| e pela velocidade contra o gradiente; as partículas nascem na crista com a velocidade da frente (a crista mais
  rápida que a celeridade — é o que faz o lábio), tiram massa e momento da célula e devolvem ao cair; faixa de mistura de
  5 células entre a região 3D e a altura.
- **Resolução**: para o lábio aparecer, cerca de 15–20 partículas por altura de onda (inferência; sem estudo de
  convergência achado).
- **Espuma por partículas** (Ihmsen et al. 2012, o modelo que o motor já tem): nascimento pelos potenciais de ar
  aprisionado, crista e energia; borrifo, espuma e bolha pela contagem de vizinhos. A partir de um campo de ALTURA: taxa
  proporcional à energia dissipada nas células marcadas como quebra; no mar aberto, pelo Jacobiano do deslocamento
  (Tessendorf). Nascer como bolha abaixo da superfície (até ~H), subir e virar espuma — a espuma aparece atrás da onda,
  com atraso, como no mar.
- **O que os jogos fazem**: Horizon Forbidden West grava a seção de uma onda simulada fora e a aplica ao longo de curvas
  (arte animada); Sea of Thieves borra um buffer e usa textura de artista. As duas saídas são proibidas pelas regras do
  projeto. A saída compatível é a de Chentanez e Ihmsen: partículas como amostra, com número, posição e velocidade tirados
  de grandezas simuladas, massa conservada na troca, e 3D só na caixa perto da câmera.

### As causas de uma arrebentação parecer falsa, em ordem (julgamento da pesquisa)

1. Sem dispersão (toda onda vira choque cedo). 2. Campo de altura não dobra (sem lábio). 3. Frente vertical sem rolo.
4. Forma errada antes da quebra (senoidal e simétrica). 5. Quebra no lugar errado ou toda de uma vez. 6. Espuma pintada
por célula (sem atraso, sem advecção). 7. Sem respingo, borrifo e ar. 8. Praia sem o resto (lâmina fina, a descida que
empina a onda seguinte, sobrelevação).

Não lidos diretamente: Peregrine 1983, Kiger & Duncan 2012, Thornton & Guza 1982, Stockdon 2006 (servidor recusou); os
livros-texto; o artigo e o código do Celeris em WebGPU.
