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
