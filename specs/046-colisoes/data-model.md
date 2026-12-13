# Modelo de dados: 046

## Autoria (o que o autor cria)

| Entidade                                                                            | Novo?  | Campos                                                            |
| ----------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------- |
| `PlaneCollider`, `BoxCollider`, `SphereCollider`, `SurfaceCollider`, `MeshCollider` | existe | como hoje; ganham `layer` e `mask`                                |
| `CapsuleCollider`, `CylinderCollider`, `ConeCollider`                               | novo   | medidas, raio de arredondamento, `layer`, `mask`                  |
| `ConvexCollider`                                                                    | novo   | pontos (o casco é calculado na criação: vértices, faces, arestas) |
| `CompoundCollider`                                                                  | novo   | lista de formas filhas com pose local                             |

Todo colisor pode ter dono (um corpo). `MeshCollider` ganha a opção de teste por triângulos (parado) além do campo.

## GPU

| Dado                                | Onde                               | Conteúdo                                                          | Quem grava                  |
| ----------------------------------- | ---------------------------------- | ----------------------------------------------------------------- | --------------------------- |
| registros por tipo                  | um pool por tipo de colisor        | geometria local, pose ou slot do `Transform`, dono                | CPU, por evento             |
| arena de cascos                     | descritores do `CollisionScene`    | vértices, planos das faces, arestas, por faixa                    | CPU, na criação             |
| triângulos e árvore da malha        | descritores do `MeshCollider`      | triângulos, nós                                                   | GPU, na criação             |
| `CollisionShape` (tabela de formas) | `CollisionScene`                   | caixa envolvente com movimento, tipo, slot, dono, camada, máscara | GPU, por passo              |
| derivados                           | `CollisionScene`                   | donos, física de superfície, contagens                            | CPU, por evento             |
| estrutura da fase larga             | `CollisionScene`                   | níveis da grade; ou a ordem da varredura; ou os nós da árvore     | GPU, por passo              |
| estatísticas                        | `CollisionScene`                   | contagens, razão de tamanhos, variância por eixo, estouros        | GPU; lidas a cada N quadros |
| `CollisionPair`                     | trabalho do solver rígido          | as duas formas, a classe do par                                   | GPU, por subpasso           |
| `Contact`                           | trabalho do solver rígido          | ponto, normal, profundidade, participantes, feição                | GPU, por subpasso           |
| linha do solve                      | trabalho do solver rígido          | impulsos, diagonais, peso, âncoras                                | GPU                         |
| contato persistente                 | canal temporal                     | chave (par, feição), impulsos, âncoras nos dois referenciais      | GPU                         |
| estado do contato da partícula      | pool no slot da partícula          | forma tocada, âncora, impulso                                     | GPU                         |
| ilhas                               | canal temporal, no slot do corpo   | rótulo, tempo de repouso                                          | GPU                         |
| grade de pontos de um pool          | recurso publicado pelo solver dono | contagens, inícios, itens; opcional: ordem e lista de vizinhos    | GPU, por passo              |

## Regras

- `Contact` não tem campo de resposta.
- A normal aponta de B para A; a profundidade é positiva quando há penetração.
- A feição identifica o par de elementos (face, aresta, vértice) e é estável enquanto o contato existe.
- Toda capacidade tem contador de estouro.
