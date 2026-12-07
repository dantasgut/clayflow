# Implementation Plan: Ordem do quadro por dependências declaradas

**Branch**: `feature/043-ordem-do-quadro-por-dependencias` | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/043-ordem-do-quadro-por-dependencias/spec.md`

## Summary

A ordem do quadro deixa de sair de fases fixas, prioridades e ordem de registro e passa a sair do que cada estágio
(Flow) lê e escreve. A maior parte da declaração já existe e é derivada: os recursos dos shaders de cada pipeline
dizem o dado e o acesso. O resto vem dos slots, que ganham direção, e de uma lista `uses` para o que hoje é alcançado
por fora. A C2 monta o grafo do quadro, ordena por ele a gravação e a preparação, recusa ciclos, escritores sem
sequência e acessos não declarados, e entrega o grafo para inspeção.

A troca é feita em paralelo com a ordem antiga: o grafo é calculado e comparado com ela até não sobrar diferença sem
justificativa; só então a gravação muda. Nenhum estágio muda o que calcula.

Sobre essa base: o quadro anterior das transformações e da geometria pelo canal temporal (sai a cópia à mão), o
estágio que declara que não roda no quadro, a memória dos alvos temporários reaproveitada e o mesmo quadro para mais
de uma vista. As duas últimas têm uma medida ou uma pesquisa antes de construir (research R10 e R11).

## Technical Context

**Language/Version**: TypeScript 5.9 (strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), ESM; WGSL só
onde o quadro anterior muda de fonte (história 4)

**Primary Dependencies**: WebGPU; nenhuma dependência nova de runtime

**Storage**: N/A (uma fixture com a ordem atual dos estágios; as fixtures de imagem dos smokes não mudam)

**Testing**: Vitest 4 — o grafo puro (ordem, ciclo, dois escritores, atraso, desempate, estágio que não roda), a
derivação dos acessos a partir dos recursos de um pipeline, a vista do diretório por Flow, a ordem da preparação, o
registro embaralhado, os 47 estágios contra a ordem guardada. Smokes de navegador: os existentes sem diferença de
imagem ou de trajetória — na iteração só os casos do que cada fase toca, a bateria completa no fechamento

**Target Platform**: Chrome/Edge com WebGPU; piso Apple M4 (`apple-metal-3`, 10 buffers de storage por estágio); nada
específico de fabricante

**Project Type**: biblioteca (engine); nada muda no app `claflow-web` além de poder ler o grafo

**Performance Goals**: o tempo de CPU da gravação do quadro e o de GPU por quadro iguais aos de antes nas cenas do
bench, dentro da variação da medida; o grafo refeito só quando um Flow entra, sai ou muda de estado; a memória dos
alvos temporários menor ou igual

**Constraints**: Resource + evento + Flow, sem helpers, sem `core.create` em Flow; nada na CPU por quadro além do que
já há (percorrer a lista pronta); estado entre quadros só pelo canal 037; nenhuma ligação de GPU a mais; produção não
importa `reference/`; reusar os slots, os recursos WGSL, `ctx.produced`, `written()`, os canais e `frame.marker`; não
mudar o que nenhum estágio calcula (FR-023)

**Scale/Scope**: C2 (`src/scene/flows`, `src/scene/systems`, `src/scene/systems/flowBinding`); a declaração nos 47
estágios de C3 e C4 (`src/elements/**`, `src/presentation/flows`) e nos dos smokes; cerca de 50 arquivos com acesso
direto ao diretório; o `MotionHistoryFlow`, `WorldTransform` e os vértices das geometrias; a documentação dos
estágios e do registro

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

| Princípio                               | Situação                                                                                                                                                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Camadas                              | O grafo e a ordenação ficam na C2; os estágios só declaram. Nenhum acesso novo à C1.                                                                                                                |
| II. Fachada de autoria                  | O autor de um estágio declara dados e direção; some o número de prioridade.                                                                                                                         |
| III. Resource como contrato único       | Os acessos diretos ao diretório passam a ser declarados e conferidos; nenhum dado novo fora de Resource.                                                                                            |
| IV. ECS e Flows — ordem por dependência | **É o que a spec cumpre.** Hoje violado (fase, prioridade e ordem de registro).                                                                                                                     |
| V. Testes                               | A lógica do grafo é determinística na CPU e tem teste de unidade; os smokes conferem que a imagem não muda.                                                                                         |
| VI. Documentação                        | O guia dos estágios e o JSDoc do registro passam a descrever a ordem pelos dados; saem os comentários de encaixe.                                                                                   |
| VII. Série temporal (regra dura)        | **Corrige uma violação**: o `MotionHistoryFlow` guarda o quadro anterior por cópia. Passa ao canal. Se o canal não cobrir a geometria que não muda no quadro, estende-se o canal, sem exceção (R8). |

Sem violações novas. Revisto depois do desenho: o `after` entre escritores do mesmo dado (R4) nomeia outro estágio,
mas pelo dado que os liga — é dependência declarada, não ordem de registro.

## Project Structure

### Documentation (this feature)

```text
specs/043-ordem-do-quadro-por-dependencias/
├── spec.md
├── levantamento.md      # o estado atual, com arquivo e linha
├── plan.md              # este arquivo
├── research.md          # as decisões de desenho (R1–R14)
├── data-model.md
├── quickstart.md
├── contracts/
│   └── frame-graph.md   # a declaração dos estágios e o grafo exportado
├── checkpoints.md       # o histórico da implementação (FR-025)
├── checklists/
└── tasks.md             # /speckit-tasks
```

### Source Code (repository root)

```text
src/scene/flows/
├── FlowRegistry.ts          # estendido: a ordenação pelas dependências (nós, arestas, erros) e o diagnóstico
├── frameAccess.ts           # novo: o dado do quadro, o acesso, `use.*`
├── slots.ts                 # a direção (`access`, `after`) nos slots
├── Flow.ts                  # `uses`
├── FlowBinding.ts           # `ctx.idle()`, `fresh` nos slots resolvidos
├── FlowRegistry.ts          # a prioridade só escolhe o vencedor do `bodyType`; a ordem vem do grafo
├── Phase.ts                 # as fases como rótulos
└── (testes em src/scene/__tests__/: FrameGraph.test.ts, slotDirection.test.ts)

src/scene/systems/
├── ExecutionSystem.ts       # grava pela lista do grafo
├── ResourceSystem.ts        # `produced` por Flow inteiro; os intervalos dos alvos temporários
└── flowBinding/
    ├── FlowBinder.ts        # a preparação pela lista do grafo; monta e refaz o grafo
    ├── FlowRuntime.ts       # deriva os acessos dos recursos dos pipelines; a vista do diretório
    └── FlowDirectoryView.ts # novo

src/presentation/flows/
├── defaults.ts              # os registros sem prioridade de ordem e sem comentários de encaixe
└── __tests__/frameOrder.test.ts (+ fixtures/frame-order.json)

src/elements/**, src/presentation/flows/*Flow.ts   # a direção nos slots e `uses` dos 47 estágios
src/elements/scene/flows/MotionHistoryFlow.ts      # sai a cópia; o canal
src/presentation/app/                              # `frameGraph()`, o evento `frameGraphChanged`
```

**Structure Decision**: tudo na C2 existente; dois arquivos novos de lógica pura em `src/scene/flows` e um na ligação
dos Flows. Nenhum módulo novo de shader.

## Fases

Cada fase termina com um ponto de controle (registro, entrada em `checkpoints.md`, envio do ramo).

| Fase | O que entrega                                                                                                                                                                                            | Histórias |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 1    | A referência: a ordem atual dos 47 guardada em fixture por teste; o tempo de CPU da gravação e o de GPU por quadro nas cenas do bench; a memória dos alvos.                                              | —         |
| 2    | A base: o dado e o acesso, a direção nos slots, `uses`, a derivação dos acessos pelos recursos dos pipelines, o `FrameGraph` puro com os testes de unidade. Ainda sem efeito no quadro.                  | 1, 2      |
| 3    | O grafo em paralelo: a C2 o monta e compara com a ordem antiga, emitindo as diferenças e os acessos não declarados como diagnóstico (R13).                                                               | 1         |
| 4    | A declaração dos 47 estágios e dos dos smokes, grupo por grupo (física, transformações, sombra e luz, desenho e refração, céu e nuvens, pós), até a comparação não ter diferença sem justificativa.      | 1         |
| 5    | A troca: a gravação pela lista do grafo; a prioridade deixa de ordenar; as fases viram rótulos; os erros de montagem valem (ciclo, escritores sem sequência, acesso não declarado); sai o modo de aviso. | 1, 2      |
| 6    | A preparação do quadro na ordem do grafo; o teste do registro embaralhado.                                                                                                                               | 3         |
| 7    | O quadro anterior das transformações e da geometria pelo canal; sai a cópia do `MotionHistoryFlow`.                                                                                                      | 4         |
| 8    | O estágio que não roda no quadro (`idle`), no lugar dos retornos cedo; `fresh` para quem lê.                                                                                                             | 5         |
| 9    | Os alvos temporários: a medida primeiro (R10); a peça se o ganho passar de 5 %.                                                                                                                          | 6         |
| 10   | As vistas: a pesquisa e um ponto de controle antes de construir (R11); a peça, ou a saída para spec própria com a justificativa.                                                                         | 7         |
| 11   | O grafo exportado e o evento; a documentação; a bateria completa de smokes; as medidas contra as da fase 1; os portões.                                                                                  | 8         |

A ordem 2 → 5 é sequencial. Depois da 5, as fases 6, 7 e 8 não dependem umas das outras; 9 e 10 vêm depois delas; a
11 fecha.

## Fora do escopo do plano

- O desenho e a simulação relativos à câmera, o estágio temporal e o antisserrilhado únicos, a carga por região (os
  itens 2, 3 e 4 da fila).
- Os portais e o desenho recursivo.
- O painel de cena do app.
- Corrigir resultados: um defeito de ordem achado no caminho é anotado no `checkpoints.md` e nas PENDENCIAS, a menos
  que impeça a troca.

## Complexity Tracking

Sem violações da constituição a justificar. Os dois riscos do plano, com a saída de cada um:

| Risco                                                                                     | Saída prevista                                                                                                |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| O canal não devolver o quadro anterior certo para a geometria que não muda no quadro (R8) | Estender o canal (a leitura por atraso devolve a fatia válida mais recente); não uma exceção ao Princípio VII |
| As vistas pedirem mudar o que os estágios calculam (R11)                                  | A história 7 sai para spec própria, registrada no `checkpoints.md`; a 043 fecha com as outras sete            |

**Aconteceu (2026-12-06)**: o levantamento da fase 10 (R11) mostrou 28 estágios dependentes da vista, vários com estado entre
quadros em recursos únicos e três que mudariam de conta (as cascatas, a junção dos pedidos de páginas, a malha adaptativa).
A história 7 saiu para spec própria; a 043 fecha com as outras sete.
