# Data Model: O Grafo de Geometria

## Tipos de conjunto

| Tipo        | Conjuntos                                       | Novo? |
| ----------- | ----------------------------------------------- | ----- |
| `MESH`      | vértices (`MeshVertex`), triângulos             | não   |
| `POINTS`    | pontos (posição, normal)                        | não   |
| `U32S`      | valores                                         | não   |
| `INSTANCES` | cópias (posição, rotação, escala, peça, origem) | sim   |

Cada porta de `MESH`, `POINTS` ou `INSTANCES` leva também os buffers de atributos dos domínios dela.

## Atributo

| Campo    | Valores                                               |
| -------- | ----------------------------------------------------- |
| `name`   | identificador; reservados: `position`, `normal`, `uv` |
| `type`   | `f32`, `vec3f`, `color` (vec3f), `i32`, `bool`        |
| `domain` | `point`, `face`, `instance`                           |

**Layout**: por grafo e por domínio, a união dos atributos guardados, num registro gerado (`PointAttributes_<hash>`,
…). Atributo não guardado vale zero. Mesmo nome com tipos diferentes: erro na montagem.

**Conversão de domínio**: face → ponto, média das faces vizinhas; ponto → face, média dos três pontos; ponto → cópia, o
do ponto de origem.

## Campo (entrada de valor)

| Campo    | Notas                                                                    |
| -------- | ------------------------------------------------------------------------ |
| `type`   | o tipo do valor                                                          |
| `domain` | onde é avaliado (o do nó)                                                |
| contexto | `position`, `normal`, `uv`, `index`, e os atributos do domínio pelo nome |
| ligação  | um valor fixo, ou um grafo de ponto                                      |

## Mapa de origem

Por elemento novo: até três índices de origem e três pesos (ponto), ou um índice (face, cópia). Escrito pelo nó que
muda a quantidade de elementos; lido pelo kernel de transporte, uma vez por domínio.

## Cópia (`SetInstance`)

| Campo      | Tipo  | Notas                    |
| ---------- | ----- | ------------------------ |
| `position` | vec3f | no referencial do grafo  |
| `rotation` | vec4f | quatérnio                |
| `scale`    | vec3f |                          |
| `piece`    | u32   | índice na lista de peças |
| `source`   | u32   | o ponto de origem        |

## GraphInstances (Resource, C3)

O alvo da saída de cópias: a lista de peças (entidades-molde com geometria e material), a capacidade, e os descritores
escritos pelo grafo (as transformações de mundo das cópias, os atributos por cópia, a contagem).

## GraphGeometry (existente, estendida)

Descritores novos: `attributes` (os canais de ponto para o material) e o que a colisão precisa. Passa a entrar nos
raios, na colisão e nas consultas.

## Validações na montagem do grafo

- Atributo lido que ninguém guarda antes, naquele fio.
- Tipos incompatíveis numa ligação de campo.
- Mesmo nome, tipos diferentes.
- Domínio inexistente no tipo (face numa nuvem de pontos).
- Ciclo entre grafos que se consultam.
