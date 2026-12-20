# Partida da 046

Data: 2026-12-11. Árvore de partida: `eeb2725c` (ramo `bugfix/pendencias-rodada-2`).

## Inventário de partida (a conta que a SC-001 fecha)

### Dados derivados dos colisores

Dez estágios montavam um `ColliderSet` próprio (onze instâncias com o MPM em dois pools): `SPHFlow`, `PBFFlow`,
`MPMFlow` (fluido e sólido), `FEMFlow`, `XPBDFlow`, `LCPFlow`, `EmitterFlow`, `DiffuseFlow`, `FluidFieldFlow`,
`SpatialQueryFlow`. Cada instância declarava no Resource de trabalho do estágio 15 buffers: as contagens, o mapa de
donos de cada pool (4), o mapa de donos comum, as superfícies físicas, a lista dos grandes e 7 buffers mínimos de
reserva. Total: 165 buffers para a mesma informação. Todos os recursos de `colliderResources.ts` eram `'private'`:
cada estágio os ligava à mão e repetia a lógica de reconstrução (`syncColliders`).

### Grades espaciais

| Implementação                                      | Onde é montada                                          |
| -------------------------------------------------- | ------------------------------------------------------- |
| `NeighborSearchPipeline` (tabela periódica)        | `SPHFlow`, `PBFFlow`, uma por conjunto no `DiffuseFlow` |
| `SpatialHashGrid` (espalhamento por contagem)      | `LCPFlow` (proxies), `FluidFieldFlow`                   |
| lista ligada por célula (ordem não determinística) | `ParticleContactFlow` (`particle_contact.wgsl`)         |

### Caminho próprio de colisores

`LCPFlow`: funções de pose e recursos próprios em `rb_narrowphase.wgsl` (`physics/shaders/lcp.ts`); fase larga própria
(`rb_broadphase.wgsl`) com a lista dos grandes percorrida inteira.

### Laços sem orçamento total

- `ns_sort_cells.wgsl`: a ordenação dentro da célula.
- `ns_find.wgsl`: os candidatos por partícula.
- `rb_broadphase.wgsl`: a faixa de células e os itens de cada balde.
- `rb_contact_accumulate.wgsl` / partida a quente: a repetição da troca atômica.
- todo laço sobre `collider_set_count()` em `collider_set.wgsl` e nos solvers de partículas.
- `RayQuery`: até 192 passos de distância, cada um por todos os colisores.

## Inventário de fechamento (2026-12-13, conferido no código)

### Dados derivados dos colisores — uma cópia

Um recurso único, `CollisionScene`, mantido pelo `CollisionSceneFlow` (por evento) e pelo `CollisionIndexFlow` (a
tabela e a grade, por quadro). Nenhum estágio monta `ColliderSet` (a classe saiu). Os recursos de
`colliderResources.ts` não têm mais fornecedor privado: os derivados vêm do slot `collision` (`{ slot: 'collision',
descriptor }`) e os registros dos pools pelo resolvedor dos pools dos colisores. O que restou de `syncColliders` nos
estágios é só a conferência da revisão da cena (marca os parâmetros para refazer).

### Grades espaciais — uma implementação

| Implementação                    | Onde é montada                                                                                                                                                  |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SpatialHashGrid` (tabela)       | `SPHFlow`, `PBFFlow`, `DiffuseFlow` (a vizinhança dos fluidos)                                                                                                  |
| `SpatialHashGrid` (espalhamento) | `CollisionIndexFlow` (a grade das formas), `FluidFieldFlow`, `ParticleContactFlow`, o autocontato do `XPBDFlow` e do `FEMFlow`, o `LCPFlow` (a grade dos pares) |

`NeighborSearchPipeline` e a lista ligada do `ParticleContactFlow` saíram. `NeighborSearchGrid` continua como dado
público de descrição de uma grade uniforme (não é implementação); `EulerianGrid` é a grade de campos do MPM, não de
busca.

### Caminho próprio de colisores — nenhum

`rb_narrowphase.wgsl` e `rb_broadphase.wgsl` saíram. O solver de corpos lê a tabela das formas, os pares pela estrutura
que a cena escolhe (grade, varredura ou árvore) e a fase estreita por classe de par (`collision_narrow_*.wgsl`), as
mesmas funções de forma que as partículas e as consultas usam (`collision_shapes.wgsl`, `collider_set.wgsl`).

### Laços sem orçamento total — nenhum dos da partida

| Da partida                                         | Como ficou                                                                                        |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `ns_sort_cells.wgsl`, a ordenação dentro da célula | `grid_sort.wgsl`: até `GRID_SORT_MAX` itens; o excesso contado e avisado                          |
| `ns_find.wgsl`, os candidatos por partícula        | `grid_neighbors.wgsl`: até `GRID_NEIGHBOR_CANDIDATES`; o corte contado e avisado                  |
| `rb_broadphase.wgsl`                               | saiu; a árvore e a grade das formas têm orçamento por consulta e pilha com teto (estouro contado) |
| a troca atômica da partida a quente                | sondagem com `RB_WARM_PROBES` e até `RB_WARM_RETRIES` repetições por entrada                      |
| os laços sobre `collider_set_count()`              | saíram; a consulta "formas perto do ponto" tem orçamento (`COLLISION_NEAR_BUDGET`)                |
| `RayQuery`: 192 passos por todos os colisores      | trechos pela grade das formas, até 64 avanços por forma                                           |

## Referência de comportamento

As referências de trajetória e de imagem dos smokes de física em `src/__smokes__/fixtures` são a partida: a fase A não
muda nenhuma conta na GPU, e os smokes têm de passar com elas sem regravar.

O tempo de GPU por estágio da partida é medido na fase C (T035), onde o custo muda; na fase A e na B o trabalho na GPU
é o mesmo.
