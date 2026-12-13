# Modelo de dados: 045

## Autoria

| Entidade             | Novo?  | Campos principais                                                                                                                                                                                                                                        |
| -------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MechanicalMaterial` | novo   | densidade; Young, Poisson; atrito estático e dinâmico; restituição; rolamento; amortecimento linear e angular (1/s); viscosidade; tensão superficial, ângulo de contato; escoamento, endurecimento; ruptura; atrito interno, coesão; regra de combinação |
| `RigidBody`          | existe | forma: qualquer colisor da 046 ou composição; `material`; massa dada ou pela densidade; `motion`: dinâmico, cinemático, estático                                                                                                                         |
| `ArticulatedBody`    | novo   | corpos e juntas como um conjunto                                                                                                                                                                                                                         |
| `Cloth`              | novo   | malha, densidade por área, `material`, rigidez de flexão                                                                                                                                                                                                 |
| `Rod`                | novo   | linha de pontos, raio, `material`, torção                                                                                                                                                                                                                |
| `SoftBody`           | existe | volume (tetraedros ou partículas), `material`, `solver`                                                                                                                                                                                                  |
| `GranularBody`       | novo   | partículas ou volume a preencher, `material`                                                                                                                                                                                                             |
| `FluidBody`          | existe | partículas ou volume a preencher, `material`, `solver`                                                                                                                                                                                                   |
| `ParticlePhysics`    | existe | só o domínio numérico: espaçamento, caixa, limites, âncora, velocidade do som                                                                                                                                                                            |

## GPU

| Dado                 | Onde                          | Conteúdo                                                                                              |
| -------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| `MechanicalMaterial` | pool                          | as propriedades, já nas unidades do solve                                                             |
| `BodyRecord`         | pool no slot do corpo         | primeira partícula, contagem, slot do material, marcas (sono, cinemático, estático), tempo de repouso |
| índice do corpo      | `block.w` de cada partícula   | slot do `BodyRecord`                                                                                  |
| série de energia     | canal temporal, slot do corpo | cinética, potencial, elástica ou de pressão, dissipada                                                |
| restrições novas     | pools por tipo                | flexão (4 partículas), volume (4), torção                                                             |

## Regras

- Valores fora do domínio físico são erro na criação.
- Propriedade que o solver escolhido não suporta é erro na criação, com a lista dos solvers que a suportam.
- O corpo sem material usa o padrão documentado.
