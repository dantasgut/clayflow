# Implementation Plan: Carga por região, carga à frente da câmera e nível de detalhe

**Branch**: `feature/048-carga-por-regiao` | **Date**: 2026-12-19 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/048-carga-por-regiao/spec.md`

## Summary

Só o entorno de quem olha existe na GPU. O mundo é dividido pelo autor em regiões; cada região entra e sai inteira, em
dois níveis (só desenhada; desenhada e simulada), escolhidos pelos anéis em volta das vistas. As peças com versões de
detalhe são desenhadas na versão que basta para o tamanho na tela.

1. A região (`Region`) com registro na GPU; o conteúdo dela são entidades comuns, alocadas num **grupo de alocação**
   dos pools (peça nova da C2).
2. A fila: a prioridade calculada na GPU pelas câmeras de todas as vistas, lida com atraso; a carga medida pelo que se
   insere por quadro; a região aparece inteira quando tudo dela está pronto.
3. Os níveis: o descarte do desenho e os solvers consultam a tabela de regiões; trocar de nível é escrever um registro.
4. O nível de detalhe (`GeometryLevels`) escolhido no descarte do desenho pelo erro na tela.
5. A memória: a conta por grupo, o teto ativo e a reorganização que move grupos inteiros.
6. A fonte do conteúdo: eventos (como as texturas virtuais) ou uma regra com semente na GPU.

Decisões em [research.md](research.md).

## Technical Context

**Language/Version**: TypeScript 5.9 (strict), ESM; WGSL

**Primary Dependencies**: WebGPU; nenhuma dependência nova

**Storage**: N/A (o motor não lê arquivos; o conteúdo vem da aplicação ou de regra na GPU)

**Testing**: vitest (unidade e contrato); smokes pelo caminho de autoria, um caso por vez (`npm run smoke -- <nome>
--headless --query case=<caso>`)

**Target Platform**: navegadores com WebGPU; medido no Mac (Apple Metal), sem caminho por fabricante

**Project Type**: biblioteca (motor) em camadas C1–C4

**Performance Goals**: os critérios SC-001 a SC-010 da spec, como razões medidas na mesma rodada

**Constraints**: nada na CPU por quadro; Resource + evento + Flow, sem helpers, sem `core.create` em Flow; estado entre
quadros só pelo canal temporal; nenhuma estrutura paralela às que existem

**Scale/Scope**: milhares de regiões declaradas, dezenas carregadas; dezenas de milhares de cópias visíveis; anéis de
referência de 2 km (simulado) e 14 km (desenhado)

## Constitution Check

_GATE: conferido antes da pesquisa e depois do desenho._

| Princípio                           | Situação                                                                                                                                                             |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Camadas e regra de importação    | Passa. O grupo de alocação, a conta por grupo e a prontidão por grupo são da C2; a região, os anéis, o nível de detalhe e os estágios são da C3 e da C4, só pela C2. |
| II. Vocabulário de domínio na borda | Passa. O autor fala em região, alcance, nível, erro em metros e teto em megabytes; slots, faixas e grupos ficam por dentro.                                          |
| III. Resource como contrato único   | Passa. `Region`, `RegionRings`, `RegionMember`, `GeometryLevels` e `RegionGenerator` são Resources com descritores; nenhum dado de GPU fora deles.                   |
| IV. ECS e Flows                     | Passa. Um estágio de fila (`RegionFlow`); o resto são leituras da tabela de regiões por estágios que já existem.                                                     |
| V. Testes                           | Passa com cuidado: a alocação dos pools ganha testes de unidade da C2 antes de qualquer estágio depender dela.                                                       |
| VI. Documentação                    | Passa. Guia novo (`regioes.md`) e os guias tocados (física, materiais, memória).                                                                                     |
| VII. Série temporal                 | Passa. O estado da fila na GPU (o nível pedido do quadro anterior, para a folga) vai pelo canal temporal.                                                            |

**Peças novas de arquitetura** (relatadas ao usuário antes de criar — política do projeto):

1. **Grupo de alocação nos pools** (C2): bloco contíguo por grupo, liberação e realocação em bloco, conta por grupo.
2. **Prontidão por grupo** (C2): quais pendências de compilação pertencem a um grupo.
3. **Reorganização e encolhimento dos pools** (C2): hoje os pools só crescem.

O resto entra no molde existente: Resources novos, um estágio novo, e campos novos lidos por estágios que existem.

## Project Structure

### Documentation (this feature)

```text
specs/048-carga-por-regiao/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/regioes.md
├── checkpoints.md        # pontos de controle por fase
└── tasks.md              # /speckit-tasks
```

### Source Code (repository root)

```text
src/scene/systems/
├── ResourceSystem.ts          # grupo de alocação, conta por grupo, realocação (D2, D7, D8)
├── AllocationGroups.ts        # novo: os blocos por grupo sobre FreeRanges
└── __tests__/                 # testes de unidade da alocação
src/scene/readiness/           # pendências por grupo (D10)
src/scene/events/EventMap.ts   # regionRequest, regionDelivery, regionQueued, regionReady, regionUnloaded, ...
src/elements/regions/          # novo
├── Region.ts                  # o Resource da região e o registro na GPU
├── RegionRings.ts             # os anéis, a folga, o orçamento, o teto
├── RegionMember.ts            # o índice da região por entidade
├── RegionGenerator.ts         # a regra com semente (ponto de extensão)
├── RegionFlow.ts              # a prioridade na GPU, a leitura atrasada, a fila
├── schemas.ts, shaders.ts
└── __tests__/
src/elements/geometry/GeometryLevels.ts        # as versões de detalhe
src/elements/gpu/wgsl/regions/                 # region_rank.wgsl, region_state.wgsl, region_generate.wgsl
src/presentation/flows/DrawCulling.ts, draw_cull.wgsl   # a região escondida e a escolha da versão
src/presentation/flows/ShadowFlow.ts                    # lê o nível publicado
src/elements/raytrace/RaySceneFlow.ts                   # idem
src/elements/gpu/wgsl/math/body_sleeping.wgsl           # a marca de região sem simulação
src/__smokes__/regions.ts                               # casos pequenos, um por história
clay-engine-doc/docs/guides/regioes.md
```

**Structure Decision**: módulo novo `src/elements/regions/` para o que é da região; as mudanças da C2 ficam em
`src/scene/systems/` com testes próprios; o nível de detalhe mora com a geometria e com o descarte do desenho.

## Fases

| Fase | Entrega                                                                               | História |
| ---- | ------------------------------------------------------------------------------------- | -------- |
| A    | As medidas M1 a M4; o grupo de alocação e a conta por grupo na C2, com testes         | base     |
| B    | A região, o registro na GPU, os eventos, a carga e a descarga pedidas à mão           | US1      |
| C    | Os anéis, a prioridade na GPU, a fila com orçamento, a folga, a prontidão por região  | US2      |
| D    | Os dois níveis: o descarte e os solvers pela tabela de regiões; a regra da fronteira  | US3      |
| E    | O nível de detalhe no descarte; depois a sombra e os raios                            | US4      |
| F    | O teto ativo, a reorganização e o encolhimento dos pools                              | US5      |
| G    | A regra com semente                                                                   | US6      |
| H    | O guia, a cena no catálogo, os critérios medidos, os portões, um pedido de integração | todas    |

Cada fase termina com um ponto de controle em `checkpoints.md` e um registro no ramo. Um ramo e um pedido só.

## Segurança da GPU nesta spec

- Só casos pequenos de smoke, um por vez; nunca o `materials` inteiro.
- Antes e depois de cada smoke: a memória presa (`vm_stat`) e os relatórios do sistema.
- Falha com programa compilando pendente, ou memória presa acima de ~6 GB sem navegador vivo: parar a sessão de GPU e
  avisar o usuário.
- Nunca encerrar processo de GPU ou de compilação.

## Complexity Tracking

| Peça                                       | Por que é necessária                                                         | Alternativa mais simples rejeitada                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Grupo de alocação (C2)                     | Descarga em bloco sem fragmentar, conta por região, mover uma região inteira | O first-fit de hoje espalha as entidades; o pool fragmenta e a conta por região não existe |
| Reorganização e encolhimento dos pools     | A memória tem de voltar depois de uma hora de ida e volta (SC-005)           | Deixar os pools só crescerem: a capacidade fica no pico para sempre                        |
| Tabela de regiões lida por vários estágios | Trocar de nível sem recarga e esconder a região até ficar pronta             | Inserir e remover entidades a cada troca de nível: recarga, recompilação e trabalho na CPU |
