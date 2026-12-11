# Implementation Plan: A colisão única dos solvers

**Branch**: `feature/046-colisoes` | **Date**: 2026-12-11 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/046-colisoes/spec.md`

## Summary

A geometria do contato passa a existir uma vez e a ser lida por todos os solvers; cada solver continua no seu estágio
e decide a resposta. As peças:

1. Um singleton de cena, `CollisionScene`, com os dados derivados dos colisores, a tabela de formas do passo e a
   estrutura da fase larga; um estágio, `CollisionSceneFlow`, que o mantém. Substitui as dez cópias de `ColliderSet`.
2. Formas novas como colisores (cápsula, cilindro, cone, casco convexo, composição, malha por triângulos).
3. A fase larga das formas (grade hierárquica; varredura e poda; árvore), consultada por pares e por pontos.
4. A fase estreita por classe de par (analítico, eixos separadores, GJK e EPA, triângulos, campo de distância).
5. Um registro de contato só com geometria; a fase de contato reusada pelos solvers por slot.
6. Uma implementação de grade de pontos no lugar das três.
7. Os estabilizadores: correção de penetração sem energia, ordem por cores, ilhas, âncoras de atrito; juntas e molas
   em paralelo.
8. Contato contínuo para todo solver; consultas pela mesma estrutura; orçamento em todo laço.

As decisões e o que ainda depende de medida estão em [research.md](research.md).

## Technical Context

**Language/Version**: TypeScript 5.9 (strict), ESM; WGSL

**Primary Dependencies**: WebGPU; nenhuma dependência nova

**Storage**: N/A; fixtures de trajetória e de imagem dos smokes (regravadas só com diferença explicada)

**Testing**: Vitest para o casco convexo, a tabela de classes de par, os testes de forma contra referência em 64 bits
na mesma representação, a composição dos módulos; smokes pelo caminho de autoria (`shapePairs`, `stacking`,
`fastBodies`, `broadphase`) e os existentes de física

**Target Platform**: Chrome/Edge com WebGPU; piso Apple M4; nada específico de plataforma

**Project Type**: biblioteca (engine)

**Performance Goals**: o custo da colisão nas cenas existentes não sobe; 10 mil corpos rígidos dentro do quadro de
60 Hz na máquina de referência; o tempo de cada etapa publicado como fração do quadro

**Constraints**: Resource + evento + Flow; sem helpers; sem `core.create` em Flow; nada na CPU por quadro; estado
entre quadros só pelo canal temporal; todo laço na GPU com orçamento total; não acrescentar ligações de armazenamento
por estágio sem necessidade (a unificação as reduz); cada solver no seu estágio

**Scale/Scope**: 10 estágios que hoje montam `ColliderSet`; 13 programas `rb_*`; 3 implementações de grade; 5 pools
novos de forma; cerca de 12 programas novos de fase larga e estreita

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

| Princípio                         | Situação                                                                                                                   |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| I. Camadas                        | Tudo em `elements/physics` e `elements/gpu` (C3). Nada novo na C1 nem na C2.                                               |
| II. Vocabulário na borda          | O autor cria colisores por forma, com medidas; tabela de formas, pares e contatos ficam no núcleo.                         |
| III. Resource como contrato único | `CollisionScene` é Resource singleton com descritores; as formas novas são Resources em pools.                             |
| IV. ECS e Flows                   | Um estágio novo (`CollisionSceneFlow`) no molde; cada solver segue no seu; a fase de contato entra por slot.               |
| V. Testes                         | Unidade contra referência na mesma representação; smokes pelo caminho de autoria; os existentes com as mesmas referências. |
| VI. Documentação                  | `colisoes.md` reescrito para o que existe; `physics_flows.md` com a fase de contato.                                       |
| VII. Série temporal               | Contato persistente, ilhas e sono pelo canal temporal. A tabela de partida a quente de hoje migra para ele.                |

Sem violações. Peças novas, todas no molde existente: um singleton de cena, um estágio, pools de forma, módulos WGSL.
Não há mudança de arquitetura: slot continua sendo declaração de dado; a fase partilhada é módulo WGSL escrito contra
nomes de slot mais um `WorkPart`.

## Project Structure

### Documentation (this feature)

```text
specs/046-colisoes/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/fase-de-contato.md
├── checkpoints.md        # entrada datada a cada fase
└── tasks.md              # /speckit-tasks
```

### Source Code (repository root)

```text
src/elements/physics/
├── colliders/            # colisores por forma (novos: cápsula, cilindro, cone, casco, composição); ColliderSet sai
├── collision/            # CollisionScene, CollisionSceneFlow, shaders.ts (módulos da fase de contato)
├── flows/                # os solvers adotam a fase por slot; LCPFlow perde o caminho próprio de colisores
├── coupling/             # ParticleContactFlow passa à grade comum
└── queries/              # SpatialQueryFlow lê CollisionScene
src/elements/gpu/
├── compute/              # SpatialHashGrid com ordenação e lista de vizinhos opcionais; construtor de árvore comum
└── wgsl/
    ├── math/             # collision_shapes.wgsl (distância e suporte por forma), gjk.wgsl, sat.wgsl, contact_*.wgsl
    └── kernels/          # collision_table, collision_pairs_*, collision_narrow_*, island_*
src/__smokes__/           # shapePairs, stacking, fastBodies, broadphase
clay-engine-doc/docs/guides/colisoes.md
```

**Structure Decision**: a pasta `physics/collision` reúne o singleton, o estágio e os módulos da fase.
`NeighborSearchPipeline` torna-se configuração de `SpatialHashGrid`.

## Fases

Cada fase fecha com os testes de unidade, os smokes do que mudou, registro e entrada em `checkpoints.md`.

| Fase | O que entrega                                                                                                                                             | Como se confere                                                      |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| A    | `CollisionScene` e `CollisionSceneFlow`; os dez estágios leem por slot; `ColliderSet` sai; o rígido usa o módulo comum de formas                          | smokes de física com as mesmas referências; uma cópia dos derivados  |
| B    | Uma grade de pontos: `SpatialHashGrid` com ordenação e vizinhos; SPH, PBF, secundárias, campo, contato entre partículas                                   | mesmas referências (a ordem determinística mantida); medida do custo |
| C    | Tabela de formas e fase larga (grade hierárquica; varredura e poda; árvore; escolha medida); partículas e consultas param de percorrer todos os colisores | `broadphase`: os mesmos pares nas três; tempo por etapa              |
| D    | Formas novas e fase estreita por classe de par; `Contact` só com geometria; conjunto de pontos da face                                                    | `shapePairs`: matriz de pares contra a referência                    |
| E    | Estabilizadores: correção de penetração sem energia; cores; ilhas; âncoras; juntas e molas em paralelo; atrito e persistência para partículas             | `stacking`: pilha de 20, rampa, duas pilhas; energia sem crescer     |
| F    | Contato contínuo para corpos e para todo solver de partículas                                                                                             | `fastBodies`                                                         |
| G    | Malha por triângulos e arestas internas; corpo mole e tecido (vértice contra triângulo, aresta contra aresta)                                             | deslizar sobre malha sem tranco; tecido que não se atravessa         |
| H    | Consultas pela árvore; filtros; orçamento em todo laço                                                                                                    | `spatialQueries` com as formas novas                                 |
| I    | Guia `colisoes.md`; inventário de fechamento (SC-001); portões completos                                                                                  | portões do servidor                                                  |

Ordem entre as specs irmãs: a fase A vem antes de tudo. O material por corpo (045) entra antes da fase E, que lê o
atrito e a restituição combinados dos dois lados.

## Complexity Tracking

| Ponto                            | Por que é necessário                                                | Alternativa mais simples rejeitada                           |
| -------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------ |
| Três estruturas de fase larga    | pedido ("completar todos os algoritmos"); servem a cenas diferentes | só a grade hierárquica: não serve bem a raio e forma varrida |
| SAT e GJK/EPA juntos             | feição estável para poliedros; curvas só por suporte                | só GJK: contato de face instável para a persistência         |
| Contato das partículas sem lista | memória                                                             | lista única para tudo: milhões de registros por passo        |
