# Tasks: O Grafo de Geometria

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md), [data-model.md](data-model.md),
[contracts/grafo-de-geometria.md](contracts/grafo-de-geometria.md)

**Regras**: um ramo e um pedido só; ponto de controle em `checkpoints.md` ao fim de cada fase; testes de unidade antes
de registrar; smokes só em casos pequenos, um por vez, com a memória conferida antes e depois.

## Fase A — Base: conferências e o layout de atributos

- [ ] T001 Conferir M1 a M5 por leitura e registrar as respostas em `specs/049-grafo-de-geometria/research.md` (seção 3)
      Parcial (2026-12-19): M1, M3, M4 e M5 respondidas; M2 fica para a fase E
- [x] T002 Criar `src/scene/graph/AttributeLayout.ts`: o atributo (nome, tipo, domínio), o layout por domínio, a união, o registro gerado (`StructSchema`) e os erros (mesmo nome com tipos diferentes; nome reservado)
- [x] T003 [P] Testes de `AttributeLayout` em `src/scene/graph/__tests__/AttributeLayout.test.ts`
- [x] T004 Em `src/scene/graph/SetNode.ts`: o nó declara os atributos que guarda e os que lê (`stores`, `reads`), e se muda a quantidade de elementos (`remaps`)
- [x] T005 Em `src/scene/graph/compileSetGraph.ts`: inferir o layout por domínio do grafo, validar as leituras (atributo que ninguém guarda antes naquele fio) e expor o layout no plano
- [x] T006 [P] Testes da inferência e da validação em `src/scene/graph/__tests__/compileSetGraph.attributes.test.ts`
- [x] T007 Ponto de controle da fase A em `specs/049-grafo-de-geometria/checkpoints.md`

## Fase B — Atributos e campos (US1, US2)

- [x] T008 [US2] Em `src/scene/graph/SetNode.ts`: a entrada de campo tipada (`setFieldInput(tipo, domínio)`) generalizando `setPointInput`, com o contexto do elemento (posição, normal, uv, índice)
      Feito: `elementFieldTarget` (posição, normal, uv, índice → tipo) sobre a entrada de ponto que existe; as regras de vetor e de seleção no `set.setPosition`. O verdadeiro ou falso vale 1,0 ou 0,0 nas regras, como nos nós de condição
- [x] T009 [US2] Em `src/scene/graph/compileSetGraph.ts`: fundir o grafo de ponto de um campo com a ligação do buffer de atributos do domínio
      Feito de outro jeito: o atributo é uma variável (`var<private>`) que o programa do nó carrega do registro do domínio antes de avaliar a regra; o compilador sabe o que a regra lê pelas marcas dos nós de leitura
- [x] T010 [US1] O nó de ponto `input.attribute` em `src/elements/nodes/input/index.ts`, resolvido pelo compilador no registro do domínio
- [x] T011 [US1] Os buffers de atributos por domínio nas portas `MESH` e `POINTS` em `src/elements/nodes/set/schemas.ts` e a alocação em `src/scene/graph/GraphFlow.ts`
- [x] T012 [US1] Os nós `set.storeAttribute` e `set.convertDomain` em `src/elements/nodes/set/attributes.ts`, com os kernels em `src/elements/gpu/wgsl/nodes/set/`
      Feito: `storeAttribute` (por ponto e por face na malha, por ponto na nuvem) e `convertDomain` (número, vetor e cor; de face para ponto a soma é em ponto fixo, resolução ~1,5e-5)
- [x] T013 [US2] A seleção: a entrada `selection` e o seu uso em `set.displace` (`src/elements/nodes/set/mesh.ts`)
      Feito: a seleção no `set.setPosition` e no `set.displace`
- [x] T014 [P] [US1] A referência na CPU dos nós de atributo em `src/elements/nodes/reference/` e os testes em `src/elements/nodes/__tests__/setAttributes.test.ts`
- [x] T015 [US2] O nó `set.setPosition` (posição ou deslocamento por regra de vetor, com seleção) em `src/elements/nodes/set/mesh.ts`
- [x] T016 [US1] [US2] Casos `atributo` (sem o material ainda: lido por outro nó) e `campo` em `src/__smokes__/geometryGraph.ts`
      Feito: `atributo` (4·10⁻⁸ por ponto, 7·10⁻⁸ por face) e `campo` (9·10⁻⁸; os não selecionados intactos)
- [x] T017 Ponto de controle da fase B

## Fase C — O mapa de origem, as primitivas e as operações (US4)

- [x] T018 [US4] O mapa de origem (`SetOrigin`) em `src/elements/nodes/set/schemas.ts` e o kernel de transporte por domínio em `src/elements/gpu/wgsl/nodes/set/attribute_transfer.wgsl`, inserido pelo compilador depois dos nós com `remaps`
- [x] T019 [P] [US4] As primitivas caixa, esfera, cilindro, cone e disco em `src/elements/nodes/set/primitives3d.ts`
- [x] T020 [US4] `set.joinGeometry` em `src/elements/nodes/set/mesh.ts`
- [x] T021 [US4] `set.deleteGeometry` (por seleção, compactação estável com remapeamento) em `src/elements/nodes/set/mesh.ts`
- [x] T022 [US4] `set.subdivide` (ponto médio, arestas partilhadas por tabela hash) em `src/elements/nodes/set/mesh.ts`
- [x] T023 [P] [US4] `set.transform` em `src/elements/nodes/set/mesh.ts`
- [x] T024 [P] [US4] `set.meshToPoints` e a distância mínima de `set.distributeOnMesh` em `src/elements/nodes/set/points.ts`
- [x] T025 [P] [US4] A referência na CPU e os testes de cada nó em `src/elements/nodes/__tests__/setMeshOps.test.ts`
- [x] T026 [US4] Caso `operacoes` em `src/__smokes__/geometryGraph.ts`
- [x] T027 Ponto de controle da fase C

Como ficou (2026-12-19), onde difere do texto das tarefas:

- T018: o registro `SetOrigin` e o ponto de escrita ficam em `src/elements/nodes/set/origin.ts`; o transporte, em
  `originTransfer.ts` (`OriginTransfer`, um programa gerado do layout por domínio). Quem grava o transporte é o próprio
  nó, depois dos programas dele; o compilador planeja os buffers de atributos da saída.
- T020–T022 e a malha em pontos: em `src/elements/nodes/set/meshOps.ts` (não em `mesh.ts`). `deleteGeometry(domínio)` e
  `meshToPoints(modo)` são funções (o modo muda os conjuntos partilhados); juntar recebe duas malhas (encadeia-se para
  mais); subdividir faz um nível por nó.
- T024: a distância mínima é um nó à parte, `set.distributeSpaced` (os mesmos candidatos do `set.distributeOnMesh`), em
  cima da grade de células que o motor já tem (`SpatialHashGrid`). Os dois nós levam os atributos por ponto da malha
  para os pontos e a regra de densidade os lê interpolados.
- T026: os casos do smoke são três — `operacoes` (primitivas e transformar), `malha` (juntar, subdividir, apagar, pontos
  das faces) e `pontos` (distribuição).

## Fase D — Os atributos até o material (US1)

- [x] T028 [US1] O descritor `attributes` na `src/elements/geometry/GraphGeometry.ts` e o mapeamento dos atributos pedidos nos canais, pelo compilador
- [x] T029 [US1] A variante "com atributos" no `src/presentation/flows/ForwardFlow.ts` (o segundo buffer de vértice e os dois interpoladores) e o nó `input.attribute` no contexto do fragmento
- [x] T030 [US1] Caso `atributo` completo (o material pinta pelo atributo, SC-009) em `src/__smokes__/geometryGraph.ts`
- [x] T031 Ponto de controle da fase D

Como ficou (2026-12-19), onde difere do texto das tarefas:

- T028/T029: em vez de um segundo buffer de vértice e de uma variante de pipeline, os atributos por vértice ficam num
  pool (`VertexAttributes`, oito números por vértice) que o shader de vértice lê pelo índice do vértice — o caminho que a
  geometria diferencial das superfícies já usa (`Renderable.attributeSlot`, como `diffSlot`). Nenhum pipeline novo.
- Os canais são declarados uma vez (`attributeChannels([...])`) e dados à geometria (`GraphGeometry({ attributes })`), à
  saída do grafo (`meshOutputWith(canais)`) e ao material (`canais.input(nome)`, um nó de entrada da amostra de
  superfície).
- T030: o caso do material é o `material` do smoke (o `atributo` segue conferindo os buffers).
- Limite: nos acertos dos raios (reflexo, luz indireta, refração) os atributos valem zero, como já acontece com o relevo
  e a geometria diferencial.

## Fase E — As cópias (US3)

- [x] T032 [US3] O tipo `INSTANCES` e o registro `SetInstance` em `src/elements/nodes/set/schemas.ts`
- [x] T033 [US3] `set.instanceOnPoints` (peças, escolha, rotação, escala por regra) em `src/elements/nodes/set/instances.ts`
- [x] T034 [US3] O Resource `src/elements/geometry/GraphInstances.ts` e a saída `set.instancesOutput`
- [x] T035 [US3] As cópias no desenho: o grupo por peça com a contagem vinda da GPU em `src/presentation/flows/DrawCulling.ts` e `ForwardFlow.ts`
- [ ] T036 [US3] Caso `copias` (SC-003) em `src/__smokes__/geometryGraph.ts`
- [x] T037 [US3] As cópias na sombra (`src/presentation/flows/ShadowFlow.ts`)
- [x] T038 [US3] As cópias nos raios (`src/elements/raytrace/RaySceneFlow.ts`)
- [x] T039 [US3] Os atributos por cópia até o material
- [x] T040 [US3] `set.realizeInstances` para qualquer peça, pelo mapa de origem (a versão de esferas fica como caso particular)
      Feito como `set.realizeCopies` (as cópias de uma peça como malha; um nó por peça, `set.joinGeometry` junta); o
      `set.realizeInstances` de esferas segue como estava. A normal sob escala vale também com escala zero num eixo.
- [ ] T041 [P] [US3] A referência na CPU e os testes em `src/elements/nodes/__tests__/setInstances.test.ts`
- [ ] T042 Ponto de controle da fase E

## Fase F — O resultado no motor (US5)

- [x] T043 [US5] A `GraphGeometry` nos raios (o que faltar de M1) em `src/elements/raytrace/RaySceneFlow.ts`
- [x] T044 [US5] A `GraphGeometry` como colisor de malha, refeito quando o grafo anuncia a gravação, em `src/elements/physics/`
- [x] T045 [US5] As consultas espaciais contra a malha de grafo
- [x] T046 [US5] A capacidade excedida: o registro da contagem pedida, lido com atraso, e o aviso ao autor
- [x] T047 [US5] A compilação em segundo plano na edição da estrutura, com o resultado anterior valendo
- [x] T048 [US5] Casos `parado`, `edicao`, `colisao`, `espelho` e `milhao` (SC-002, SC-004 a SC-007) em `src/__smokes__/geometryGraph.ts`
- [x] T049 Ponto de controle da fase F

## Fase G — Ler outra geometria (US6)

- [x] T050 [US6] A dependência entre grafos e a ordem de execução (ciclo recusado) em `src/scene/graph/GraphFlow.ts`
- [x] T051 [US6] `set.proximity` e `set.raycast` pela estrutura dos raios em `src/elements/nodes/set/query.ts`
- [x] T052 [P] [US6] Amostrar imagem e campo da cena numa regra (os nós de ponto que já existem, no contexto do conjunto)
- [x] T053 [P] [US6] A referência na CPU e os testes em `src/elements/nodes/__tests__/setQuery.test.ts`
- [x] T054 [US6] Caso `consulta` em `src/__smokes__/geometryGraph.ts`
- [x] T055 Ponto de controle da fase G

## Fase H — Reuso e repetição (US7)

- [x] T056 [US7] `Subgraph.set` com os tipos novos (atributos, campos, cópias) em `src/scene/graph/Subgraph.ts`
- [x] T057 [US7] A serialização dos tipos novos em `src/scene/graph/serialize.ts`
- [x] T058 [US7] A repetição exata: conferir que todo nó novo é estável; caso `semente` (SC-008), também a 10⁶ m da origem
- [ ] T059 Ponto de controle da fase H

## Fase I — Fechamento

- [ ] T060 O guia em `clay-engine-doc/docs/guides/node-graphs.md` (a parte de geometria, com o exemplo da SC-011)
- [ ] T061 A cena no catálogo (`claflow-web`): o chão por ruído com pedras nas encostas
- [ ] T062 Conferir a SC-010 (os grafos, as cenas e os testes que existem) e medir os critérios SC-001 a SC-011; `baseline.md`
- [ ] T063 Conferir as caixas deste arquivo contra o código; `specs/PENDENCIAS.md` e `specs/ROADMAP.md`
- [ ] T064 Os portões do servidor: `lint`, `format:check`, `check:circular`, `check:dead`, `tsc --noEmit`, `test:coverage`, `doc:coverage`, `build:lib`
- [ ] T065 Ponto de controle final; o pedido de integração (um só), com as tarefas abertas listadas e `gh pr checks`

## Dependências

- A → B → C → D; E depende de B e C; F depende de C; G depende de F (a estrutura dos raios); H depende de E; I no fim.
- Dentro de cada fase, as tarefas com [P] tocam arquivos diferentes.

## Estratégia

Entrega completa, fase a fase, na ordem acima; nada parcial fica como concluído.
