# Inventário da 047 (SC-002)

Conferido por busca no código em 2026-12-18, na branch `feature/047-particulas-j` (as fases A a I).

## O que existe uma vez só

| Peça                        | Onde                                                                                   | Quem usa                                                                                                                                             | Busca                                     |
| --------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| A grade de vizinhos         | `src/elements/gpu/compute/SpatialHashGrid.ts`                                          | `SPHFlow`, `PBFFlow`, `ParticleContactFlow`, `SoftSelfContact`, `ShapeIndex`, `FluidFieldFlow`, `DiffuseFlow`, `PairFlow` (cada um a instância dele) | `class .*HashGrid`, `new SpatialHashGrid` |
| O anel de vida              | `ParticleRingSchema` em `src/elements/particles/EmitterSchemas.ts`                     | `ParticleSystem` (efeito, secundárias, a reserva dos fluidos)                                                                                        | `ParticleRingSchema =`                    |
| A vida da partícula         | `particleLifeSchema` em `src/elements/particles/ParticleLife.ts`, `particle_life.wgsl` | todos os pools de partículas (um pool paralelo por pool)                                                                                             | `export function particleLifeSchema`      |
| O desenho de partículas     | `src/presentation/flows/ParticleFlow.ts`                                               | todo corpo de partículas, pelo `Material.particleDraw` do material dele                                                                              | `class ParticleFlow`                      |
| A tabela de blocos esparsos | `src/elements/gpu/wgsl/bricks/`, `src/elements/gpu/shaders/bricks.ts`                  | o campo dos fluidos e o gás (o mesmo código, instanciado para cada um)                                                                               | —                                         |
| A árvore de volumes         | `src/elements/physics/collision/PairTree.ts` (o construtor em `gpu/shaders/lbvh.ts`)   | a colisão dos corpos e a força elétrica de longo alcance dos pares                                                                                   | —                                         |
| A coloração das restrições  | `src/elements/physics/flows/ConstraintColoring.ts`                                     | `XPBDFlow`, `FEMFlow` e as ligações rígidas do `PairFlow`                                                                                            | —                                         |

`PointCloudGeometry` (`src/elements/geometry/`) é uma geometria de pontos dada pelo autor, não um desenho de partículas.

## O que não existe em `src/elements/` (FR-019)

- **Tabela de química** (elementos, raios, massas): nenhuma. A busca por `tabela periódica` acha só a tabela de células
  periódica da grade de vizinhos.
- **Leitor de arquivo de molécula** (`.pdb`, `.mol2`, `.xyz`): nenhum.
- **Cena pronta**: nenhuma. A água (SPC/Fw), o líquido de Lennard-Jones e a cadeia são montados nos smokes
  (`src/__smokes__/molecules.ts`), com os parâmetros lá.
- As funções de onda do hidrogênio (`HydrogenOrbital`, `hydrogen_orbital.wgsl`) são uma função pronta do ponto
  `density_field` (a T101 pede), não uma tabela: recebem os números quânticos e o raio de Bohr.

## Regras do motor

- **`core.create` em Flow**: nenhum em `src/elements/particles/` nem em `src/presentation/flows/ParticleFlow.ts` (busca
  por `core.create`, fora dos testes).
- **Estado entre quadros**: o que atravessa quadros é o pool das partículas de cada corpo (o estado dele) e os dois
  canais temporais do gás (`table` e `state` do `GasVolume`, `history: { depth: 2 }`). Os buffers de trabalho dos
  estágios novos são refeitos a cada quadro: a posição guardada e a soma das forças das ligações do `PairFlow`, os
  momentos da árvore, a grade do depósito.
- **Laços na GPU com orçamento**: os programas novos só têm laços `for` com teto, e dois `while`: a descida da árvore
  (`pair_tree_force.wgsl`, com o orçamento de nós) e o percurso dos colisores próximos do gás (`gas_obstacles.wgsl`,
  pelo iterador com orçamento da colisão, `collision_near_next`).
- **Nada na CPU por quadro**: os estágios novos (`GasFlow`, `ParticleDepositFlow`, `VolumeFieldFlow`, `PairFlow`) entram
  no teste `noCpuPerFrame` com zero; o `EmitterFlow` não piorou.

## Pendências que a 047 deixa

Em `specs/PENDENCIAS.md`: C33 (o fluido como origem de um subemissor) e C37 (a rajada no instante zero). A C36 (a
superfície de nível de um campo de densidade, T104) foi feita em 2026-12-18: a `DensitySurface` entra no `FluidField`
como um corpo a mais (dois programas por função no `FluidFieldFlow`; nenhum estágio novo).
