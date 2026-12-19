# Implementation Plan: O Grafo de Geometria

**Branch**: `feature/049-grafo-de-geometria` | **Date**: 2026-12-19 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/049-grafo-de-geometria/spec.md`

## Summary

O grafo de conjunto da 031 vira um grafo de geometria: atributos com nome por domínio, regras por elemento em qualquer
entrada, cópias de peças, as operações de malha, a leitura de outra geometria, e o resultado valendo para o motor
inteiro (raios, colisão, consultas, material).

1. Atributos em um buffer por domínio, com o layout inferido pelo compilador do grafo.
2. O mapa de origem: quem muda a quantidade de elementos diz de onde cada um veio; um kernel leva os atributos.
3. Campos: toda entrada de valor aceita um grafo de ponto com o contexto do elemento; a seleção.
4. Cópias como tipo de conjunto, desenhadas pelo descarte que já existe.
5. As operações e as primitivas.
6. A consulta a outra geometria pela estrutura dos raios.
7. A malha de grafo nos raios, na colisão e nas consultas; os atributos até o material.

Decisões em [research.md](research.md).

## Technical Context

**Language/Version**: TypeScript 5.9 (strict), ESM; WGSL

**Primary Dependencies**: WebGPU; nenhuma dependência nova

**Storage**: N/A

**Testing**: vitest (cada nó contra a referência em precisão dupla na CPU, como os nós da 031); smokes pelo caminho de
autoria, um caso por vez

**Target Platform**: navegadores com WebGPU; medido no Mac (Apple Metal), sem caminho por fabricante

**Project Type**: biblioteca (motor) em camadas C1–C4

**Performance Goals**: SC-002 a SC-005 da spec, como razões na mesma rodada

**Constraints**: nada na CPU por quadro; sem leitura de volta na execução do grafo; Resource + evento + Flow; reusar os
nós de ponto, o compilador, o `GraphFlow`, o descarte do desenho e a estrutura dos raios

**Scale/Scope**: um milhão de pontos por grafo; cem mil cópias; dezenas de grafos por cena

## Constitution Check

| Princípio                         | Situação                                                                                                                          |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| I. Camadas                        | Passa. O layout de atributos e a ordem entre grafos são do compilador da C2 (`scene/graph`); os nós e os estágios, da C3 e da C4. |
| II. Vocabulário de domínio        | Passa. O autor fala em atributo, domínio, seleção, peça, cópia; registros gerados e slots ficam por dentro.                       |
| III. Resource como contrato único | Passa. A geometria, as cópias e os atributos são descritores da `GraphGeometry` e de um Resource de cópias.                       |
| IV. ECS e Flows                   | Passa. Nenhum estágio novo de execução do grafo: o `GraphFlow` que existe.                                                        |
| V. Testes                         | Passa. Cada nó com referência na CPU (mantendo a regra de comparar a mesma representação).                                        |
| VI. Documentação                  | Passa. O guia `node-graphs.md` ganha a parte de geometria.                                                                        |
| VII. Série temporal               | Passa. Os vértices e as cópias produzidos usam a série de duas fatias que a geometria já tem.                                     |

**Peças novas de arquitetura** (relatadas ao usuário antes de criar):

1. **Layout de atributos inferido pelo compilador do grafo** (C2), com o mapa de origem e o kernel de transporte.
2. **Cópias produzidas na GPU como fonte do desenho, da sombra e dos raios.**
3. **Canais de atributo do vértice até o material** (uma variante de pipeline "com atributos").

O resto entra no molde: nós novos, um tipo de conjunto novo, e a `GraphGeometry` aceita onde hoje só entram as outras.

## Project Structure

### Documentation (this feature)

```text
specs/049-grafo-de-geometria/
├── plan.md, research.md, data-model.md, quickstart.md
├── contracts/grafo-de-geometria.md
├── checkpoints.md
└── tasks.md              # /speckit-tasks
```

### Source Code (repository root)

```text
src/scene/graph/
├── SetNode.ts                 # entradas de campo tipadas, a seleção, o mapa de origem
├── AttributeLayout.ts         # novo: a inferência e a validação dos atributos
├── compileSetGraph.ts         # o layout por domínio, o transporte, a ordem entre grafos
└── __tests__/
src/elements/nodes/set/
├── attributes.ts              # guardar, ler, converter domínio
├── primitives3d.ts            # caixa, esfera, cilindro, cone, disco
├── mesh.ts                    # subdividir, juntar, apagar, definir posição, transformar
├── points.ts                  # distância mínima, malha em pontos
├── instances.ts               # instanciar em pontos, realizar, saída de cópias
├── query.ts                   # proximidade, raio, amostrar imagem e campo
└── schemas.ts, shaders.ts
src/elements/nodes/input/      # input.attribute, o contexto do elemento
src/elements/gpu/wgsl/nodes/set/   # os kernels novos
src/elements/geometry/GraphGeometry.ts     # atributos, colisão, raios
src/elements/geometry/GraphInstances.ts    # novo: as cópias de um grafo
src/presentation/flows/        # ForwardFlow, DrawCulling, ShadowFlow: cópias e atributos
src/elements/raytrace/RaySceneFlow.ts      # cópias; a consulta dos nós
src/elements/physics/          # a malha de grafo como colisor
src/__smokes__/geometryGraph.ts
clay-engine-doc/docs/guides/node-graphs.md
```

**Structure Decision**: tudo no lugar do grafo de conjunto que existe; nenhum módulo paralelo.

## Fases

| Fase | Entrega                                                                                | História |
| ---- | -------------------------------------------------------------------------------------- | -------- |
| A    | As conferências M1 a M5; o layout de atributos no compilador, com testes               | base     |
| B    | Guardar e ler atributos; campos tipados e a seleção; o contexto do elemento            | US1, US2 |
| C    | O mapa de origem e o transporte; as primitivas e as operações de malha                 | US4      |
| D    | Os atributos até o material                                                            | US1      |
| E    | As cópias: o tipo, instanciar, o desenho; depois a sombra; depois os raios; realizar   | US3      |
| F    | A malha de grafo nos raios, na colisão e nas consultas; capacidade excedida; movimento | US5      |
| G    | Ler outra geometria; amostrar imagem e campo; a ordem entre grafos                     | US6      |
| H    | Grupos e serialização com os tipos novos; a repetição exata                            | US7      |
| I    | O guia, a cena no catálogo, os critérios medidos, os portões, um pedido de integração  | todas    |

Cada fase termina com um ponto de controle em `checkpoints.md` e um registro no ramo. Um ramo e um pedido só.

## Segurança da GPU nesta spec

- Só casos pequenos de smoke, um por vez; nunca o `materials` inteiro.
- Antes e depois de cada smoke: a memória presa e os relatórios do sistema.
- Falha com programa compilando pendente, ou memória presa acima de ~6 GB sem navegador vivo: parar e avisar.
- Nunca encerrar processo de GPU ou de compilação.

## Complexity Tracking

| Peça                                | Por que é necessária                                         | Alternativa mais simples rejeitada                            |
| ----------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------- |
| Layout de atributos inferido        | Atributos com nome sem uma ligação por atributo              | Um buffer por atributo: estoura as ligações por estágio       |
| Mapa de origem e transporte         | Os nós não conhecem os atributos e ainda assim os levam      | Cada nó transportar cada atributo: código repetido em todo nó |
| Cópias na GPU como fonte de desenho | Cem mil cópias sem cem mil entidades nem uma malha por cópia | Realizar tudo numa malha: memória e sem descarte por cópia    |
| Canais de atributo até o material   | O material pinta pelo que o grafo calculou                   | Uma variante de pipeline por layout: explosão de programas    |
