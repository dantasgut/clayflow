# Modelo de dados: 047

## Autoria

| Entidade                        | Novo?                       | Campos principais                                                                                                     |
| ------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `ParticleSystem`                | novo                        | capacidade, atributos do autor, `material` (045), política do anel, colisão (quicar, grudar, morrer, evento), desenho |
| `ParticleSource`                | substitui `ParticleEmitter` | alvo (qualquer corpo de partículas), taxa ou rajada, forma, vida, função `emit`                                       |
| formas de emissão               | amplia                      | ponto, esfera, cone, caixa, malha, volume, partícula, evento                                                          |
| `UpdateFunction`                | novo                        | função `particle_update` (atributos pela idade)                                                                       |
| `Species`                       | novo                        | massa, carga, raio, atributos                                                                                         |
| `PairInteraction`               | novo                        | espécies A e B, a pronta ou a função `pair_force`, corte                                                              |
| `Bond`, `Angle`, `Torsion`      | novo                        | partículas, valor de repouso, rigidez; como força ou como restrição                                                   |
| `Thermostat`                    | novo                        | temperatura alvo, atrito                                                                                              |
| `GasVolume`                     | novo                        | caixa, resolução, `material`                                                                                          |
| `ParticleDeposit`               | novo                        | de qual sistema, para qual `FogVolume`, quais grandezas                                                               |
| `DensityFieldFunction`          | novo                        | função `density_field`; `HydrogenOrbital(n, l, m)` pronta                                                             |
| materiais de desenho            | amplia                      | cartão, transparência, malha instanciada, rastro                                                                      |
| `FluidBody`, `DiffuseParticles` | existem                     | passam a casos do molde, mesma API                                                                                    |
| `SoftBody`                      | existe                      | fica fora do molde (corpo da 045); reusa os pools, a grade e a colisão                                                |

## GPU

| Dado                  | Onde                             | Conteúdo                                         |
| --------------------- | -------------------------------- | ------------------------------------------------ |
| partículas            | pool do esquema do solver        | como hoje                                        |
| `ParticleLife`        | pool paralelo, slot da partícula | idade, duração, semente, marcas                  |
| atributos do autor    | pool paralelo, slot da partícula | o esquema declarado                              |
| estado do anel        | registro do corpo                | cabeça, emitidas, não nascidas                   |
| pedidos de nascimento | trabalho do estágio              | posição, velocidade, origem (eventos de colisão) |
| parâmetros por par    | pool                             | por (espécie A, espécie B)                       |
| ligações              | pools por tipo                   | índices, repouso, rigidez, cor                   |
| exclusões             | descritor do corpo               | por partícula, os vizinhos ligados               |
| grade do gás          | tijolos esparsos                 | velocidade, densidade, temperatura, pressão      |
| histórico do rastro   | canal temporal                   | posições anteriores por partícula                |
| grade do volume       | `FogVolume`                      | densidade; temperatura e cor (novo)              |

## Regras

- O anel cheio nunca sobrescreve em silêncio.
- A partícula morta não é desenhada, não interage e não colide.
- Ligação com partícula morta é desligada.
