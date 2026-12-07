# Data Model: Ordem do quadro por dependências declaradas

Só estruturas da C2 em memória; nada novo vai à GPU.

## Dado do quadro (`FrameDatum`)

| Campo | Tipo                                                         | Descrição                                                                             |
| ----- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `key` | `pool:<chave>` \| `desc:<schema>.<id>` \| `work:<type>.<id>` | A unidade que a C2 aloca: um pool, o descritor de um Resource, o trabalho de um Flow. |

## Acesso (`FrameAccess`)

O que um Flow faz com um dado. Vem dos recursos dos shaders, dos slots e de `uses` (research R1).

| Campo    | Tipo                               | Descrição                                                                                                          |
| -------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `datum`  | `FrameDatum`                       | O dado.                                                                                                            |
| `access` | `'read' \| 'write' \| 'readWrite'` | A direção.                                                                                                         |
| `lag`    | inteiro ≥ 0                        | 0: o dado deste quadro; ≥ 1: de quadro anterior (não cria aresta).                                                 |
| `after`  | lista de `type`                    | Para quem escreve um dado que outro também escreve: de quem vem depois.                                            |
| `scope`  | `'all' \| 'entities' \| 'bodies'`  | `entities`/`bodies`: escreve só as entidades ou os corpos dele (sem sequência exigida entre escritores disjuntos). |
| `source` | `'shader' \| 'slot' \| 'uses'`     | De onde a declaração veio (para as mensagens de erro).                                                             |

Regras:

- `access: 'write'` com outro escritor do mesmo dado e mesmo `scope: 'all'` exige `after` em um dos dois.
- Slot `target`: `write` (ou `readWrite` com `after`, para quem desenha por cima).
- Slot com `access` declarado prevalece sobre o que a ligação do shader sugere para o mesmo dado.

## Nó (`FrameNode`)

| Campo      | Tipo            | Descrição                                             |
| ---------- | --------------- | ----------------------------------------------------- |
| `type`     | texto           | O `type` do Flow.                                     |
| `bodyType` | texto opcional  | O do registro, quando há.                             |
| `phase`    | `Phase`         | O rótulo (medição, agrupamento e desempate).          |
| `accesses` | `FrameAccess[]` | Tudo o que o Flow lê e escreve.                       |
| `idle`     | booleano        | Declarou no `framePrepare` que não roda neste quadro. |

## Aresta (`FrameEdge`)

| Campo   | Tipo         | Descrição                                      |
| ------- | ------------ | ---------------------------------------------- |
| `from`  | `FrameNode`  | Quem escreve (ou quem vem antes, por `after`). |
| `to`    | `FrameNode`  | Quem lê (ou quem escreve depois).              |
| `datum` | `FrameDatum` | O dado que liga os dois.                       |

## Grafo do quadro (`FrameGraph`)

| Campo   | Tipo          | Descrição                                                                   |
| ------- | ------------- | --------------------------------------------------------------------------- |
| `nodes` | `FrameNode[]` | Os Flows prontos.                                                           |
| `edges` | `FrameEdge[]` | As dependências.                                                            |
| `order` | `FrameNode[]` | A ordem topológica; entre estágios sem relação, a fase e depois o registro. |
| `epoch` | inteiro       | Sobe a cada vez que o grafo é refeito.                                      |

Estados: refeito quando um Flow fica pronto, é suspenso ou sai. Não é refeito por quadro; `idle` é marca no nó.

Erros de montagem (todos nomeiam os Flows e o dado):

| Erro                | Quando                                                                               |
| ------------------- | ------------------------------------------------------------------------------------ |
| `cycle`             | Há um caminho fechado de arestas.                                                    |
| `unordered-writers` | Dois escritores do mesmo dado, mesmo escopo, sem `after`.                            |
| `undeclared-access` | O Flow pediu ao diretório um dado que não declarou.                                  |
| `missing-writer`    | Leitura com `lag 0` de um dado que nenhum Flow pronto escreve e que a CPU não envia. |

`missing-writer` é aviso (o Flow leitor é informado de que o dado não é do quadro), não falha: a cena pode não ter o
escritor.

## Vista do diretório por Flow (`FlowDirectoryView`)

O `ResourceDirectory` que o Flow recebe, restrito aos dados dos `accesses` dele; pedido fora disso é
`undeclared-access`.

## Intervalo de uso (`DatumLifetime`) — história 6

| Campo   | Tipo     | Descrição                                            |
| ------- | -------- | ---------------------------------------------------- |
| `first` | inteiro  | Posição em `order` do primeiro escritor.             |
| `last`  | inteiro  | Posição do último leitor com `lag 0`.                |
| `carry` | booleano | Há leitor com `lag ≥ 1`: não pode ser reaproveitado. |

## Vista (`View`) — história 7

Câmera + alvo. Modelo a definir na pesquisa da fase dela (research R11).
