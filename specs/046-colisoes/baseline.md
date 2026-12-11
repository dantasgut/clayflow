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

## Referência de comportamento

As referências de trajetória e de imagem dos smokes de física em `src/__smokes__/fixtures` são a partida: a fase A não
muda nenhuma conta na GPU, e os smokes têm de passar com elas sem regravar.

O tempo de GPU por estágio da partida é medido na fase C (T035), onde o custo muda; na fase A e na B o trabalho na GPU
é o mesmo.
