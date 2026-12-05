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
