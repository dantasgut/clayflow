# Implementation Plan: Terreno procedural e águas em grande escala

**Branch**: `feature/050-terreno-e-aguas` | **Date**: 2026-12-24 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/050-terreno-e-aguas/spec.md`

## Summary

O relevo é um dado em páginas, por níveis, gerado pelo Grafo de Geometria; a água ampla (mar, lagos, rios) é descrita
por altura sobre ele; perto da vista e no contato, ela vira água de partículas e volta. Uma óptica só.

1. No grafo, o campo em grade: valores por célula, a regra que lê vizinhos, a repetição e a saída em páginas (P1).
2. O relevo em duas escalas: o nível grosso do domínio (de onde saem rios, lagos e costa) e os anéis finos por vista.
3. A malha em anéis de contagem fixa, para o terreno e para o mar — malha de grafo: desenho, sombra, raios, reflexo.
4. A rede de água: escoamento, depressões, vazão, nível dos lagos, leito e margem escavados.
5. O mar por espectro em cascatas de FFT.
6. As águas rasas: a costa, os lagos e os rios perto da vista; a solução estacionária longe.
7. A troca água ampla ↔ partículas, com a âncora das partículas acompanhando a vista (P4).
8. Cachoeiras, corpos na água e consultas.
9. O custo da óptica para a água ampla (as cáusticas onde importam; o custo fixo por pixel).

Decisões, referências e medidas em [research.md](research.md).

## Technical Context

**Language/Version**: TypeScript 5.9 (strict), ESM; WGSL

**Primary Dependencies**: WebGPU; nenhuma dependência nova

**Storage**: N/A

**Testing**: vitest (cada kernel e cada nó contra a referência em precisão dupla na CPU: espectro, FFT, águas rasas,
escoamento, empuxo); smokes pelo caminho de autoria, um caso por vez

**Target Platform**: navegadores com WebGPU; medido no Mac (Apple Metal), sem caminho por fabricante

**Project Type**: biblioteca (motor) em camadas C1–C4, mais as cenas no `claflow-web`

**Performance Goals**: SC-013 a SC-015 da spec, como razões na mesma rodada

**Constraints**: nada na CPU por quadro; Resource + evento + Flow; estado entre quadros só pelo canal temporal (037);
reusar o Grafo de Geometria, as páginas e o `pageAlloc`, a arena, a colisão única, o grupo de subpassos, o molde da
torneira, a óptica e as cáusticas; nenhum contorno nem limite declarado no lugar de corrigir

**Scale/Scope**: domínio de 16 km; ~1 milhão de triângulos por malha em anéis; 4 cascatas de 256²; águas rasas até
1024² por nível; região de partículas dentro da capacidade que o tanque usa hoje

## Constitution Check

| Princípio                           | Situação                                                                                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Camadas e regra de importação    | Os tipos do campo em grade na C2 (`src/scene/graph`); os nós, os estágios e os recursos na C3; os registros dos estágios na C4. Sem estágio importando estágio |
| II. Vocabulário de domínio na borda | `Terrain`, `Ocean`, `Lake`, `River`, parâmetros com unidade; nenhum tipo de layout na API de autoria                                                           |
| III. Resource como contrato         | Todo dado da GPU é descritor de um Resource: as páginas do relevo, o estado das águas rasas, as cascatas, a espuma, as consultas                               |
| IV. ECS e Flows                     | Um estágio por papel; ordem pelo que cada um lê e escreve (043); a troca com as partículas é acoplador do grupo de subpassos                                   |
| V. Testes e verificação             | Referência em precisão dupla para cada modelo; smokes contra solução conhecida; portões do servidor antes do pedido                                            |
| VI. Documentação                    | Guia das águas e do terreno; a seção do grafo ganha o campo em grade                                                                                           |
| VII. Série temporal                 | O estado das águas rasas, a espuma e o relevo em recálculo pelo canal temporal; o mar é função do tempo, sem estado                                            |

Sem violação a justificar.

## Project Structure

### Documentation (this feature)

```text
specs/050-terreno-e-aguas/
├── spec.md
├── research.md
├── plan.md
├── data-model.md
├── quickstart.md
├── contracts/terreno-e-aguas.md
├── checklists/requirements.md
├── tasks.md
├── checkpoints.md        (a cada fase)
└── baseline.md           (no fechamento)
```

### Source Code (repository root)

```text
src/scene/graph/                 campo em grade: tipo de conjunto, repetição, plano (P1)
src/elements/nodes/set/grid/     nós do campo em grade (criar, regra com vizinhos, repetir, saída em páginas)
src/elements/nodes/set/rings.ts  a malha em anéis
src/elements/nodes/terrain/      relevo: camadas, lei da potência, escoamento, depressões, erosão, leito
src/elements/gpu/compute/        Fft (kernel genérico), saltos de ponteiro
src/elements/gpu/wgsl/…          os kernels (grade, fft, águas rasas, espectro, troca, empuxo)
src/elements/terrain/            Terrain, TerrainPages, TerrainFlow, colisor lendo as páginas
src/elements/water/              Ocean, Lake, River, WaterNetwork, ShallowWater, WaterFoam, WaterCoupling,
                                 WaterQuery e os estágios; reference/ (precisão dupla)
src/elements/physics/            a âncora do domínio que acompanha a vista (P4); a segunda fonte das secundárias
src/elements/lighting/           o custo da óptica na água ampla (cáusticas por alvo próximo; refração)
src/presentation/flows/          registros dos estágios e o ledger da ordem do quadro
src/__smokes__/                  terrain.ts, ocean.ts, shallowWater.ts, waterCoupling.ts, waterBodies.ts
clay-engine-doc/docs/guides/     terrain_and_water.md; node-graphs.md (campo em grade)
../claflow-web/src/scenes/       aguas.ts (costa, lago, rio com cachoeira, objeto na água)
```

## Fases

| Fase | Entrega                                                                                           | Histórias | Depende de |
| ---- | ------------------------------------------------------------------------------------------------- | --------- | ---------- |
| A    | O campo em grade no grafo (P1), com referência e testes                                           | base      | —          |
| B    | O relevo: páginas por níveis, a malha em anéis, material, colisor, raios, sombra, semente, edição | US1       | A          |
| C    | A rede de água e a erosão: escoamento, depressões, vazão, lagos, leito e margem                   | US2       | B          |
| D    | O mar por espectro: FFT, cascatas, deslocamento, quebra, a malha em anéis do mar com a óptica     | US3       | A, B       |
| E    | O custo da óptica na água ampla (SC-013)                                                          | US3       | D          |
| F    | As águas rasas: costa, lagos e rios perto da vista; a solução estacionária longe; molhar e secar  | US3, US5  | C, D       |
| G    | A água de partículas acionada: âncora (P4), troca de massa, junção, espuma, orçamento             | US4       | F          |
| H    | As cachoeiras                                                                                     | US6       | F, G       |
| I    | Corpos na água e a consulta                                                                       | US7       | F          |
| J    | A câmera submersa e na linha da água; as vistas; os casos de borda                                | todas     | D–I        |
| K    | Autoria: peças prontas, guia, cenas no catálogo                                                   | US8       | B–I        |
| L    | Fechamento: medidas, regressões, portões, um pedido só                                            | —         | todas      |

Ponto de controle em `checkpoints.md` ao fim de cada fase.

## Segurança da GPU nesta spec

- Smokes só por caso (`--query case=…`), um por vez, com aviso antes (qual, por quê, quanto tempo) e a memória presa
  conferida antes e depois. Nunca o `materials` inteiro.
- Todo laço de GPU tem orçamento total: as passadas logarítmicas do escoamento têm teto pelo tamanho da grade; a FFT
  tem log₂ N estágios; as águas rasas, um passo por subpasso.
- Compilação pendente por mais de 2 minutos: parar a série.
- As grades grandes (2048² do nível grosso, 1024² das águas rasas) nascem em casos pequenos (128², 256²) e só sobem
  depois de o pequeno passar.

## Complexity Tracking

| Item                                 | Por que é necessário                                                                  | Alternativa mais simples recusada                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| P1: campo em grade no grafo          | Erosão e escoamento leem vizinhos e repetem; o relevo é dado, não malha               | Estágios fixos de terreno fora do grafo: o autor não trocaria a regra (FR-043)                  |
| P4: âncora das partículas pela vista | Float32 perde o centímetro a quilômetros da âncora                                    | Um domínio por região: estrutura paralela ao domínio que já aceita partículas em vários lugares |
| Águas rasas além do espectro         | Nenhuma referência resolve a onda na costa com o espectro; rios e lagos precisam dela | Só atenuar o espectro pela profundidade (Crest): sem quebra, sem rio                            |
