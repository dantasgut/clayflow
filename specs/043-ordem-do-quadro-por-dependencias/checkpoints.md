# Pontos de controle — spec 043

Histórico da implementação: ao fim de cada fase das tarefas e a cada mudança de rumo, uma entrada com o que foi feito,
medido, decidido e por quê, o que foi tentado e desfeito, e o que vem a seguir (FR-025).

## 2026-12-05 — a spec escrita

**Feito**

- O levantamento por leitura de como o quadro é ordenado hoje (`levantamento.md`): as seis fases, as prioridades dos 47
  estágios, a segunda ordem do `framePrepare`, o que os estágios declaram e as dependências que só a ordem fixa
  sustenta.
- A spec (`spec.md`): oito histórias, 25 requisitos, 12 critérios de sucesso; a lista de conferência sem pendências.

**Decidido**

- A spec é o primeiro item da fila da infraestrutura do renderizador unificado (ROADMAP 5.4), antes da água em grande
  escala.
- A troca é da origem da ordem, não do que os estágios calculam: as imagens e as trajetórias dos testes ficam iguais
  (FR-023).
- O quadro anterior das transformações e da geometria entra aqui (o `MotionHistoryFlow` copia à mão, contra o
  Princípio VII); o resto do estágio temporal único fica para o item 3 da fila.
- O painel de cena do app fica para o item 3; daqui sai só o grafo que ele vai mostrar.

**Medido**

- Nada: só leitura.

**Não conferido no levantamento**

- Se a `RaySceneFlow` consulta as marcas `produced` dos emissores e das partículas secundárias, que são registrados
  depois dela.
- Se o Princípio VII tem exceção registrada para a cópia do `MotionHistoryFlow`.

**A seguir**

- O plano (`/speckit-plan`): como a direção entra nos slots e nos recursos sem ligação a mais, como o acesso não
  declarado é detectado, e a ordem de migração dos 47 estágios.

## 2026-12-05 — o plano

**Feito**

- `plan.md` (11 fases, cada uma com ponto de controle), `research.md` (as decisões R1–R14), `data-model.md`,
  `contracts/frame-graph.md` e `quickstart.md`. O `CLAUDE.md` aponta para o plano da 043.

**Decidido**

- A maior parte da declaração é derivada, não escrita: os recursos dos shaders de cada pipeline já dizem o dado e o
  acesso (R1). Os slots ganham direção para o que acontece fora dos shaders; `uses` cobre os acessos diretos.
- Dois escritores do mesmo dado declaram a sequência pelo dado (`after`), não por número (R4).
- A troca é feita com o grafo em paralelo à ordem antiga, comparando as duas, antes de mudar a gravação (R13).
- Desempate fixo entre estágios sem relação: o rótulo de fase, o `type`, o `bodyType` (R3).

**Em aberto, com saída prevista**

- Os alvos temporários só ganham a peça se a medida mostrar mais de 5 % da memória de alvos (R10).
- As vistas têm uma pesquisa e um ponto de controle antes de construir; se pedirem mudar o que os estágios calculam,
  saem para spec própria (R11).
- O canal temporal para a geometria que não muda no quadro (R8).

**Medido**

- Nada ainda: a fase 1 guarda a ordem atual e as medidas de partida.

**A seguir**

- As tarefas (`/speckit-tasks`) e a fase 1.

## 2026-12-05 — as tarefas

**Feito**

- `tasks.md`: 65 tarefas nas 11 fases do plano, cada fase fechando com um ponto de controle.

**Decidido**

- A declaração dos 47 estágios é feita em seis grupos (a física, as transformações e a geometria, o céu e as nuvens, a
  sombra e a luz, o desenho e os alvos do quadro, a refração), com o diagnóstico do grafo em paralelo dizendo o que
  falta em cada um.
- As histórias 6 e 7 têm o critério de decisão escrito na tarefa: a peça dos alvos temporários só com mais de 5 % de
  ganho (T051); as vistas com um ponto de controle antes de construir (T055).

**A seguir**

- A fase 1: guardar a ordem atual dos estágios em fixture, listar os encaixes e medir o ponto de partida.

## 2026-12-05 — fase 1: a referência

**Feito**

- T001: `frameOrder.test.ts` guarda e confere a ordem de hoje dos estágios padrão em
  `fixtures/frame-order.json` — 51 registros (13 na física, 11 nas transformações, 10 na sombra, 14 no desenho, 2 no
  pós, 1 na interface).
- T002: os 44 encaixes ("depois de X, antes de Y") listados em `baseline.md`, cada um com o dado que o comentário
  indica; a coluna "Coberta por" é preenchida na fase 4.
- T003: o bench do motor rodado inteiro; CPU e GPU por quadro de 24 cenas em `baseline.md`.

**Medido**

- A gravação do quadro custa de 0,06 a 0,66 ms de CPU nas cenas paradas; a luz rebatida no perfil médio, 18,2 ms de
  GPU; a água de 64 mil partículas, 30,2 ms.

**Corrigido em relação ao que eu tinha escrito**

- São 51 registros, não 47: o levantamento contou tipos (o `MPMFlow` tem dois registros; os solvers, um por tipo de
  corpo). A spec fala em 47 estágios; o critério vale para os 51 registros.
- O bench levou 29,5 minutos, não "alguns minutos" como avisei.

**Adiado, com destino**

- A memória dos alvos de desenho (a referência do SC-009) foi para a T050.

**A seguir**

- A fase 2: o dado e o acesso (`frameAccess.ts`), o grafo puro (`FrameGraph.ts`) com os testes, a direção nos slots e
  a derivação dos acessos pelos recursos dos pipelines.

## 2026-12-05 — fase 2: o dado, o acesso e o grafo puro

**Feito** (nada disto muda o quadro ainda)

- `src/scene/flows/frameAccess.ts`: o dado do quadro (`pool:`, `desc:`, `work:`), o acesso (direção, atraso, `after`,
  alcance, origem) e `use.*` para o que o estágio declara à mão.
- `src/scene/flows/FrameGraph.ts`: `buildFrameGraph` — as arestas do escritor para o leitor, a cadeia entre escritores
  por `after`, a ordenação com desempate fixo (fase, `type`, `bodyType`), os erros `cycle` e `unordered-writers`
  nomeando os estágios e os dados, e a lista das leituras sem escritor.
- `src/scene/flows/slots.ts`: a direção nos slots (`access`, `after`; `descriptors` nos de Resource; `after` no alvo).
  `Flow.uses`.
- `src/scene/systems/flowBinding/flowAccesses.ts` e `FlowRuntime.accessesOf()`: a derivação dos acessos pelos recursos
  dos shaders, pelos slots e por `uses`. Os consumidores (`SingletonResolver`, `PoolResolver`, `TextureResolver`)
  passam a dizer qual dado fornecem.
- Testes: 14 do grafo e dos acessos, 5 da direção dos slots, 8 da derivação.

**Decidido**

- Sem `access`, o slot não afirma nada: vale o que a ligação do shader indica. Com `access: 'read'` explícito, o
  estágio afirma que só lê — é o que corrige um dado ligado como leitura e escrita. (A primeira versão tratava a
  leitura explícita como ausência; um teste da derivação mostrou o furo.)
- Escritores de partes de um dado (os corpos de um `bodyType`, as entidades de que o estágio é dono) não precisam de
  sequência entre si; um escritor do dado inteiro e um de parte, sim.
- O `after` nomeia o `type` de quem escreve antes; um `type` ausente da cena é ignorado.

**Tentado e refeito**

- A derivação nasceu como uma função só (complexidade 56 no lint); foi reescrita em oito funções pequenas, com os
  mesmos testes.

**Medido**

- Os portões: 2582 testes, lint sem erros, formato, dependências circulares, código morto e cobertura de documentação
  passam.

**Em aberto para a fase 4**

- A chave do dado de um descritor por entidade que não vive em pool (os vértices de cada geometria): hoje sai do
  schema da classe do Resource, e classes de geometria diferentes dariam chaves diferentes para o mesmo papel. A
  escolha fica para quando os leitores (a estrutura de raios, o desenho) forem declarados.

**A seguir**

- A fase 3: a C2 monta o grafo dos estágios prontos em paralelo com a ordem de hoje e lista as diferenças e os acessos
  não declarados, sem mudar a gravação.

## 2026-12-05 — fase 3: o grafo em paralelo

**Feito** (a gravação do quadro segue pela ordem antiga)

- O `FlowBinder` monta o grafo dos Flows prontos quando um deles fica pronto, é suspenso, sai ou muda de pipelines
  (`accessesChanged`), nunca por quadro, e o anuncia em `frameGraphRebuilt`.
- O `ExecutionSystem` compara o grafo com a ordem em uso e emite `frameGraphDiagnosed`: as dependências declaradas que
  a ordem inverte, os pares de escritores sem sequência, as leituras sem escritor e os acessos não declarados.
- `watchDirectory` (`src/scene/flows/FlowDirectoryView.ts`): o diretório que cada Flow recebe avisa a C2 de cada dado
  pedido; o `FlowBinder` confere contra o que o Flow declarou. Em modo de aviso.
- `frameOrder.test.ts` guarda o diagnóstico de uma cena com luz, sombra, céu, névoa, vidro e iluminação global em
  `fixtures/frame-graph-diagnosis.json`.

**Medido** (o ponto de partida da fase 4; 35 dos 51 registros ficam prontos na cena do teste)

- 11 pares de escritores sem sequência: a cadeia dos alvos do quadro (`ForwardFlow`, `ParticleFlow`,
  `RefractionCompositeFlow` em `color`, `depth` e `samples`), `PostFlow` e `UIFlow` no canvas, `ShadowFlow` e
  `ShadowRequestFlow` nos pedidos de páginas.
- 1 dependência que a ordem de hoje inverte: o `ProbeFlow` lê `Caustics.hash`, que o `CausticsFlow` escreve depois
  dele no quadro — na prática lê o do quadro anterior, sem canal. A conferir na fase 4 se é intenção.
- 69 acessos não declarados, em 17 Flows. Os maiores: `FroxelFlow` (11), `RefractionFlow` (12), `AreaShadowFlow` (10).
- Os portões: 2586 testes, lint sem erros, formato, dependências circulares, código morto e documentação.

**Decidido**

- O grafo ganhou um modo de diagnóstico (`collectConflicts`) que junta todos os escritores sem sequência em vez de
  parar no primeiro; a fase 5 volta ao modo que recusa.
- Só o Flow pronto tem os pedidos conferidos: antes disso os pipelines ainda não disseram o que os shaders ligam. Os
  pedidos feitos nas transições de preparação não são vistos — a rever quando a conferência passar a recusar.
- O Resource de trabalho do próprio Flow (`slot.work`) não precisa de declaração.

**Confirmado, em aberto para a fase 4**

- A chave do dado por entidade: os vértices aparecem como `desc:BoxVertex.vertices` — o schema da classe da geometria.
  Com outra geometria na cena a chave seria outra. Precisa de uma chave comum ao papel ("os vértices de uma
  geometria") antes de declarar a estrutura de raios, a sombra e o desenho.
- A cena do teste deixa 16 registros fora (os solvers, a energia, as nuvens, o ambiente, as texturas virtuais): a fase
  4 amplia a cena ou acrescenta outra para cobri-los.

**A seguir**

- A fase 4: declarar os estágios grupo por grupo até o diagnóstico não ter conflito, acesso não declarado nem inversão
  sem justificativa.

## 2026-12-06 — mudança de rumo: a ordenação dentro do registro dos Flows

**Por quê**

- O usuário perguntou se o Flow já não supria a ordem. A resposta: o Flow declara, mas quem ordena é o registro, por
  fase, prioridade e ordem de registro. A ordenação nova substitui essa regra, então o lugar dela é o registro, não um
  arquivo ao lado. O usuário: "Sim estenda."

**Feito**

- `FrameGraph.ts` deixou de existir. `buildFrameGraph`, os tipos e `FrameGraphError` moram em `FlowRegistry.ts`.
- O `FlowRegistry` ganhou `refreshFrameOrder()` e `frameGraph()`: ele mesmo monta os nós dos Flows prontos (pede ao
  alocador o que cada um lê e escreve), ordena, compara com a ordem em uso e emite `frameGraphDiagnosed`.
- O evento `frameGraphRebuilt` saiu. Entrou `flowAccessesChanged`, que o `FlowBinder` emite quando os pipelines de um
  Flow mudam ou ele pede um dado não declarado; o registro escuta esse, `flowReady` e `flowSuspended`.
- O `ExecutionSystem` só chama `refreshFrameOrder()` antes da gravação. O `FlowBinder` ficou só com a conferência dos
  pedidos ao diretório.

**Medido**

- O diagnóstico guardado não mudou (11 conflitos, 1 inversão, 69 acessos não declarados): a mudança é de lugar.

**Também nesta data**

- O item 5 da fila foi definido pelo usuário: o Grafo de Geometria (032) é o equivalente aos Geometry Nodes do
  Blender, um sistema próprio. ROADMAP 5.4 corrigido (`2f120d34`).

## 2026-12-06 — fase 4: os 51 registros declarados

**Feito**

- Os estágios declaram o que os shaders não mostram: a direção nos slots, `after` entre escritores do mesmo dado e
  `Flow.uses` para os pedidos diretos ao diretório. O levantamento foi feito em quatro grupos (física; cena, céu e
  nuvens; sombra, raios e luz rebatida; desenho, refração e pós), cada achado com a linha do código que o prova.
- Peças novas na declaração:
  - `after` na leitura: lê o estado que os escritores nomeados deixam e vem antes de quem escreve por cima (a
    profundidade dos opacos, lida antes de o vidro ser composto). Vale também quando o escritor nomeado não está na cena.
  - `previous`: lê o valor do quadro anterior de um dado sem série e vem antes de quem o escreve. Deixa à vista, na
    declaração, cada estado entre quadros que hoje vive fora do canal da 037.
  - A chave por família de recurso (`use.resource(Geometry, 'vertices')` → `desc:Geometry.vertices`): os vértices de
    qualquer geometria são um dado só.
  - O alcance `entities` também na leitura: quem lê só as suas entidades não depende de quem escreve só as dele.
  - O que é declarado à mão (`uses`) vale sobre o slot e o shader para o mesmo dado.
  - Os pools alcançados pela arena entram na derivação (o shader montado diz quais pools lê e escreve por ela).
  - O trabalho de um estágio por `bodyType` é da instância (`work:MPMFlow[MPMFluidSchema].mpm_grid`).
  - Os fornecedores das tabelas do sombreamento e das texturas virtuais dizem o dado que entregam.
- O diagnóstico: a lista dos não declarados mostra só o que segue sem declaração (um pipeline que entra depois pode
  declarar o dado); com ciclo, as dependências invertidas saem mesmo assim.
- O teste roda duas cenas (desenho, e física com um corpo de cada solver, colisor de superfície, ambiente e texturas
  virtuais) que juntas deixam prontos os 51 registros (antes, 35), e guarda as arestas e a ordem das dependências.

**Medido**

- 0 pares sem sequência, 0 acessos não declarados, 0 dependências invertidas, 337 dependências. Ponto de partida desta
  fase: 21, 66 e 1 (com as duas cenas).
- 75 pares em ordem trocada entre a ordem das dependências e a de hoje, todos de estágios sem dado em comum
  (`baseline.md`).
- Os 44 encaixes da tabela de partida: cada um coberto por uma dependência ou justificado como desnecessário
  (`baseline.md`, coluna "Coberta por").
- 12 leituras do quadro anterior sem série, listadas em `baseline.md`.
- Portões: 2590 testes, lint sem erros, formato, dependências circulares, código morto, documentação e build.

**Decidido**

- A dependência invertida das cáusticas não era defeito: as sondas leem o hash do quadro anterior, sempre completo,
  com média de cerca de 20 quadros. Declarada com `previous`. A sombra de área e a névoa seguem o mesmo padrão.
- A vista das nuvens no excesso e na máscara reativa do céu foi declarada à mão: o shader só a liga na variante com
  nuvens.
- Os estágios dos smokes não precisam de declaração além do que os shaders e a posse dos vértices já dizem.

**A seguir**

- A fase 5: a gravação passa a seguir o grafo, a prioridade deixa de ordenar e os erros (ciclo, escritores sem
  sequência, acesso não declarado) recusam na montagem; smokes e bench contra a linha de partida.

## 2026-12-06 — fase 5: o quadro na ordem do grafo

**Feito**

- O `ExecutionSystem` grava na ordem do grafo (`FlowRegistry.frameOrder()`), com um grupo de depuração por trecho
  seguido do mesmo rótulo de fase e um por estágio.
- A prioridade não ordena mais: só escolhe o estágio de um tipo de corpo. Saíram as 39 prioridades de ordem e os
  comentários de encaixe dos registros padrão. A fase é rótulo (medição e desempate entre estágios sem relação).
- Os erros valem: um ciclo ou dois escritores sem sequência recusam o estágio que ficou pronto por último entre os
  envolvidos; um pedido ao diretório sem declaração recusa quem pediu. O recusado fica fora do quadro, e o erro sai em
  `engineError` (estágio `frameGraph`) e no console. A ordem nova sai em `frameGraphChanged`; a leitura de um pool que
  só a GPU escreve e que ninguém escreve no quadro, em `frameDatumMissing`.
- Saiu o modo de diagnóstico (`collectConflicts`, `frameGraphDiagnosed`).
- O teste da ordem compara o grafo com a ordem de antes da troca (`fixtures/frame-order.json`, que não se regrava
  mais): nenhuma dependência que a ordem de antes invertia; 75 pares em ordem trocada, sem dado em comum.

**Tentado e desfeito**

- Lançar o erro no próprio pedido ao diretório: quebrava estágios corretos (o céu pede um dado um instante antes de
  preparar o pipeline que o declara). Passou para a montagem da ordem, que vê o estágio inteiro.

**Achado pela conferência estrita** (as cenas do diagnóstico não exercitavam)

- As malhas por vista de luz da superfície paramétrica, lidas pela sombra: viraram um dado por parte
  (`desc:Geometry.view:vertices`), declarado pelos dois lados.
- As séries da refração pedidas antes do pipeline: o pedido do dado de um slot conta como declarado (o slot é a
  declaração; a ordem sai do shader quando ele liga o dado).
- A marca de produção da radiância no movimento da refração e as partículas dos respingos e dos emissores.

**Medido**

- 7 casos de GPU passaram, sem estágio recusado (`baseline.md`).
- Portões: 2592 testes, lint sem erros, formato, dependências circulares, código morto, documentação e build.

**A seguir**

- A fase 6: a preparação do quadro (`framePrepare`) na ordem do grafo, com o teste da estrutura de raios; aí sai a
  dependência da ordem de registro que ainda resta (a da estrutura de raios).

## 2026-12-06 — fase 6: a preparação na ordem do quadro

**Feito**

- O `FlowBinder.prepareFrame` (as entregas de entidades, a reconciliação e o `framePrepare`) percorre a ordem do
  grafo, que o registro passa à C2 a cada montagem (`FlowAllocator.frameOrderChanged`). Um estágio que fica pronto
  depois da última montagem entra no fim e vai para o lugar dele na montagem seguinte.
- A estrutura de raios não depende mais de estar registrada depois dos produtores de geometria; os textos que diziam
  isso (registro padrão, a estrutura de raios, a sombra) foram corrigidos.
- `prepareOrder.test.ts`: o leitor de uma marca de produção registrado antes do produtor a vê do quadro em que ela é
  feita, também com o produtor criado depois. Conferido que o teste falha com a ordem desligada (a primeira versão do
  teste não pegava o defeito: comparava com o valor do produtor no mesmo instante, que também atrasa).
- `frameOrder.test.ts`: os estágios padrão registrados em três ordens embaralhadas (sementes 1, 42 e 2026) saem na
  mesma ordem nas duas cenas (SC-005).

**Achado**

- Com o registro embaralhado, a composição do céu consultava a vista das nuvens antes de o pipeline que a liga
  existir e era recusada: a leitura foi declarada à mão, como no excesso e na máscara reativa do céu.

**Medido**

- Smokes da estrutura de raios (8,9 s), da superfície dos corpos moles (2,4 s) e das superfícies paramétricas
  (106 s): passaram, sem estágio recusado.

**A seguir**

- A fase 7: o histórico do movimento pelo canal temporal da 037 (sai a cópia à mão do `MotionHistoryFlow`).

## 2026-12-06 — fase 7, antes de construir: o canal não cobre a geometria parada

**Feito**

- T040: lido o `TemporalChannel`. O anel gira quando o produtor gravou no quadro anterior; com a geometria parada no
  quadro seguinte, a fatia atual fica sem conteúdo. Os vértices são ligados fora do canal em cinco leitores, há
  produtores que escrevem só parte do registro, e as matrizes de mundo moram na arena de pools da GPU (`research.md`,
  R8).

**A decidir antes de construir** (reportado ao usuário)

- Girar o anel (o plano): sem cópia, mas cada leitor de vértices troca de buffer a cada quadro, a escrita parcial e a
  arena pedem tratamento próprio, e a geometria parada pede uma extensão do canal.
- Guardar por cópia no canal (a recomendação): fatias fixas, a C2 copia a atual para a anterior no início do quadro
  quando o produtor gravou no anterior. Custo igual ao de hoje, nenhum leitor muda de buffer, e o estado entre quadros
  passa a ser do canal, não de um estágio.

## 2026-12-06 — fase 7: a série, não a cópia; as matrizes de mundo pela série

**Mudança de rumo**

- A recomendação de guardar o quadro anterior por cópia no canal foi recusada pelo usuário ("Estas adaptações me
  cheiram a gambiarra, você sabe que a série temporal é a peça para evolução no tempo"). Ele tinha razão: a série cobre
  objetos parados e em movimento; o que estava fora dela eram os leitores que pegam o buffer direto e o produtor que
  grava só parte do registro (`research.md`, R8).

**Feito**

- A arena de pools aponta uma região para a memória de outra (`PoolArena.point`): só a palavra da base no cabeçalho
  muda.
- A série de um pool na arena da GPU (duas fatias): a região do pool mostra a fatia atual e `pool:<chave>@1` a do fim
  do quadro anterior. A primeira gravação do quadro gira (`markPoolWritten`); no início de cada quadro o anterior volta
  a apontar para a atual (quadro sem gravação: movimento zero).
- As matrizes de mundo com série; a composição anuncia a gravação. Saíram o pool `PreviousWorldTransform`, o kernel da
  cópia e a cópia das matrizes no `MotionHistoryFlow` (fica só a dos vértices, que sai na etapa seguinte). O colisor de
  superfície e os vetores de movimento leem `WorldTransform@1`; a derivação lê a região `@1` como atraso 1.

**Medido**

- O smoke do antisserrilhado temporal passou inteiro (o rastro da bola, a superfície deformada, os sprites, a órbita),
  245 s, sem estágio recusado. A ordem do quadro não mudou; saíram as quatro dependências da cópia.
- Custo: nenhuma cópia das matrizes; uma escrita de uma palavra no cabeçalho no quadro seguinte a cada composição
  (os testes de cena parada assentam um quadro e seguem exigindo zero escrita).
- Portões: 2594 testes, lint sem erros, formato, dependências circulares, código morto, documentação e build.

**A seguir**

- Os vértices escritos pela GPU pela série: o suporte a série em buffer de vértices, os cinco leitores pela fatia do
  quadro, o registro inteiro na superfície dos corpos moles; sai o `previousVertices` e o `MotionHistoryFlow`.

## 2026-12-06 — fase 7 fechada: os vértices pela série; sai o histórico do movimento

**Feito**

- A série que gira na gravação anunciada (`HistoryShape.rotate: 'write'`): a marca de produção no `framePrepare` gira
  a série antes de o quadro ser gravado; sem gravação nada gira. `ChannelInfo.previousLag()` diz qual fatia é o fim do
  quadro anterior (1 no quadro gravado, 0 no parado) e `previousSourceOf`/`previousSourceOfDescriptor` a dão como fonte
  de ligação — a fase do bind group acompanha.
- A série em buffer de vértices: as fatias recebem o envio inicial da CPU (o que o produtor não regrava fica igual nas
  duas) e `bufferOf` devolve a fatia atual. As geometrias que a GPU reescreve (superfície paramétrica, grafo, corpo
  mole, nuvem de pontos) declaram a série; sai o descritor `previousVertices`.
- Os produtores gravam pela série: corpo mole, superfície paramétrica (a normal de reserva e o vértice mantido vêm da
  fatia anterior, não do buffer gravado; nas vistas de luz, sem série, do próprio buffer), grafo (os nós de saída),
  emissores e respingos. A marca de produção dos emissores e dos respingos passou a dizer a verdade (antes marcava
  todo quadro, mesmo sem gravar); a prontidão dos pipelines dos respingos é conferida no evento da compilação, não por
  quadro.
- Os leitores pela série: o desenho (os buffers de vértice do quadro buscados na gravação; sprites e arame pela fonte da
  série, chave pela geometria), o descarte (a chave e a fonte por grupo), a sombra (o desenho, os aglomerados, as caixas
  e os sprites) e a estrutura de raios (a geometria como chave: não reconstrói a cada gravação).
- Saiu o `MotionHistoryFlow`: o quadro anterior não é mais guardado por um estágio (Princípio VII).

**Medido**

- 7 smokes passaram sem recusa e sem erro de validação, entre eles o antisserrilhado inteiro (`baseline.md`).
- 50 registros, todos prontos nas cenas do teste da ordem; nenhuma recusa nem dependência invertida.
- Portões: 2598 testes, lint sem erros, formato, dependências circulares, código morto, documentação e build.
- Custo: nenhuma cópia de vértices nem de matrizes por quadro (antes, com o antisserrilhado temporal, a cópia das
  matrizes de todos os objetos e a dos vértices deformados).

**A seguir**

- A fase 8: o estágio que não roda no quadro (declarado no `framePrepare`, no lugar dos retornos cedo).

## 2026-12-06 — fase 8: o estágio que não roda no quadro

**Feito**

- `ctx.idle()` no `framePrepare`: o estágio não é gravado naquele quadro e segue no grafo (parar não refaz a ordem); o
  que ele escreveria fica como não feito no quadro. `fresh` nas vistas de série (`BoundChannel`: gravada neste quadro e
  o escritor não parou) e de textura (`BoundTexture`: nenhum escritor parou). `produced` segue para o caso de um dado
  só.
- A composição, o filtro e o movimento da refração param por declaração (sem a radiância do quadro; o movimento também
  sem o temporal) em vez dos retornos cedo no `dispatch`; as partículas perguntam `fresh` à pirâmide de profundidade do
  desenho (era `age(0) === 0`).
- `flowIdle.test.ts`: o estágio parado não é gravado, segue na ordem e volta no quadro seguinte; a série só é do quadro
  com a gravação e sem parada.

**Medido**

- Partículas passaram; a refração falhou nos três casos que já estavam pendentes da 042 (`baseline.md`), com os mesmos
  números de antes; o `gems-still` sozinho passa. Nenhum estágio recusado.
- Portões: 2600 testes.

**A seguir**

- A fase 9: os alvos temporários — medir antes de construir quanto os candidatos somam (R10); se o ganho for menor que
  5 % da memória dos alvos, registrar e não construir.

## 2026-12-06 — fase 9: os alvos temporários

**Medido antes de construir** (T050; `baseline.md`)

- 177,2 MB de alvos do tamanho da tela a 800 × 600; o ganho possível passou dos 5 % da regra do R10 (10,2 % pela forma
  e pelo formato; 8,7 % depois de conferir que o núcleo só reaproveita a textura de mesma especificação).

**Feito** (T051)

- `TextureShape.transient`: o alvo do tamanho da tela cujo conteúdo não passa do quadro. A C2 calcula o intervalo de uso
  de cada um na ordem do quadro (do primeiro estágio que o acessa ao último; o trabalho de um estágio, o dele) e dá a
  mesma vaga aos de mesma forma cujos intervalos não se cruzam — a vaga vira o discriminador da textura, e o núcleo
  reaproveita o objeto de mesma especificação, contando os usuários. Os temporários são criados com os usos de todos os
  papéis (a mesma textura serve a quem desenha nela e a quem grava por storage).
- Quando a ordem muda e uma vaga muda, a textura é recriada e a C2 emite `canvasTexturesChanged`; o ligador faz o mesmo
  que no redimensionamento (refaz as ligações e entrega `canvasReconfigured` aos Flows com alvo). O alvo que nasce depois
  da última ordem entra na divisão no início do quadro seguinte (só quando há um).
- Temporários: o trabalho e a saída do filtro da refração, o gradiente e a fila da refração, a vista das nuvens e o
  pingue-pongue e a saída do antisserrilhado do pós.
- `transientTargets.test.ts`: intervalos disjuntos dividem a textura; quando passam a se cruzar, um troca e o ligador
  é avisado; sem uso, cada um tem a sua.

**Medido** (T052)

- 161,8 MB de texturas físicas, 8,7 % a menos; 4 smokes passaram sem erro de validação (`baseline.md`).

**A seguir**

- A fase 10: mais de uma vista (o mesmo conjunto de Flows para outra câmera ou alvo).

## 2026-12-06 — fase 10: as várias vistas saem para spec própria

**Feito**

- T054: o levantamento pelo grafo (`research.md`, R11). 28 dos 50 registros dependem da vista; vários guardam estado
  entre quadros em recursos únicos na cena (as sondas de tela, a névoa, a refração, a sombra de área, a marcha das
  nuvens, os pedidos de páginas, a pirâmide do desenho); três mudariam de conta (as cascatas de sombra ajustadas a uma
  câmera, os pedidos de páginas de várias vistas para um atlas, a malha adaptativa por câmera).

**Decidido** (T055)

- A história 7 sai para spec própria, como o R11 e o plano (Complexity Tracking) previam para o caso de os estágios
  terem de mudar o que calculam (FR-023). A 043 fecha com as outras sete histórias. A spec nova entra na fila do
  ROADMAP (seção 5.4) junto do item do desenho relativo à câmera.

**A seguir**

- A fase 11: a exportação do grafo com os tempos (US8), a documentação e a bateria completa de fechamento com o bench.

## 2026-12-07 — fase 11: a bateria, os portões e a CPU de volta à da partida

**Feito**

- T062: os 46 smokes, um por vez (`baseline.md`, "Fase 11"). Três falhas causadas pela 043 corrigidas (`2ebf42a6`): o
  buffer de reserva ligado para escrita e leitura no mesmo despacho (sombra no rosto), a fila da refração recriada sem
  necessidade (espelhos) e a conta do `scale1m`. As outras falhas já existiam antes da 043, conferidas numa cópia do
  código de partida (`7c9f0f63`); as novas foram para as pendências (H7, H8, H9).
- T064: os portões passam (338 arquivos de teste, 2606 testes; lint com 0 erros).
- A medição lado a lado com a partida mostrou a CPU da gravação 10–30 % acima em todas as cenas. Três trabalhos por
  quadro sem necessidade saíram (`15bbe5db`): a conferência de cada pedido ao diretório (agora só no primeiro pedido de
  cada dado), o Proxy da vista do diretório e as listas refeitas por quadro (a ordem da preparação, a fase de cada
  estágio, o que cada um lê e escreve). `instances`, superfícies e geometria por grafo voltaram aos números da partida.

**Medido e ainda aberto**

- A luz rebatida média custa ~1,3 ms a mais de GPU (18,1 → 19,4 ms; a desligada igual). A bisseção pelas fases aponta a
  fase 5 (a troca para a ordem do grafo). Experimento (desfeito): com o desempate entre estágios sem relação pela ordem
  de registro, no lugar do nome, volta a 18,06 ms. A luz rebatida depois da sombra sozinha não muda. O desempate pelo
  registro quebra o SC-005 (registro embaralhado, mesma ordem); o alfabético quebra o SC-008 nessa cena.

**Incidente**

- Durante a bateria a GPU ficou em 100 % sem nenhum smoke rodando e a máquina travou; o usuário a reiniciou. O
  reinício apagou a pasta temporária (a cópia da partida e os registros da bateria, já transcritos em `baseline.md`).
  Os números do `timing` das nuvens e do `gpuTiming` medidos nesse estado foram descartados.

**A seguir**

- Decidir o desempate entre estágios sem relação; T063 (a medição inteira) e T065.

## 2026-12-07 — fechamento da 043

**Decidido**

- O desempate entre estágios sem relação: a fase e, dentro dela, a ordem de registro. O usuário escolheu entre três
  caminhos (pelo registro, uma lista fixa por tipo, ou manter o nome e anotar o custo); o SC-005 foi reescrito para os
  mesmos resultados com o registro embaralhado (`f4c02194`).

**Medido** (T063, `baseline.md`)

- GPU igual à partida em todas as cenas da medição, dentro de 0,1 ms; a luz rebatida média 18,15 ms (18,16 antes).
- CPU da gravação de 0,00 a 0,03 ms acima, dentro da variação da partida na mesma sessão.
- Memória dos alvos temporários 8,7 % menor (fase 9).
- O `gpuTiming` refeito com a GPU parada: 43 quadros (falha também na partida; H7).

**Feito**

- As 65 tarefas fechadas. O que fica aberto está em `PENDENCIAS.md` (a linha da 043, H7, H8, H9): as leituras do
  valor do quadro anterior sem série, as várias vistas (spec própria) e as falhas que já existiam antes da 043.

**A seguir**

- O pedido de integração para o `develop`.
