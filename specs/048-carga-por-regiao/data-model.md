# Data Model: Carga por região

Os nomes de campo de GPU são internos; o autor usa a API de `contracts/regioes.md`.

## Region (Resource, C3)

| Campo        | Tipo                                 | Notas                                                    |
| ------------ | ------------------------------------ | -------------------------------------------------------- |
| `min`, `max` | posição do mundo (f64 na CPU)        | O volume; guardado em bloco + parte local (044)          |
| `source`     | `'application'` ou `RegionGenerator` | De onde vem o conteúdo                                   |
| `state`      | leitura                              | `out`, `queued`, `loading`, `ready`, `leaving`, `failed` |
| `level`      | leitura                              | `drawn` ou `simulated` (vale em `ready`)                 |
| `bytes`      | leitura                              | Memória contada da região                                |

**Registro na GPU** (`RegionRecord`, pool): bloco e cantos locais do volume; estado; nível vigente; nível pedido;
carimbo do quadro da última mudança.

**Transições de estado**

```text
out ──pedido──▶ queued ──vez na fila──▶ loading ──tudo inserido e compilado──▶ ready
 ▲                 │                       │                                     │
 └──cancelado──────┴──cancelado/falhou─────┘            fora do alcance + folga  ▼
 ▲                                                                            leaving
 └────────────────────────── tudo removido ────────────────────────────────────┘
```

- `ready` → troca de nível: só o registro muda.
- `failed`: a aplicação não entregou no prazo; volta a `out` num novo pedido.

## RegionMember (Resource por entidade, C3)

| Campo    | Tipo | Notas                                   |
| -------- | ---- | --------------------------------------- |
| `region` | u32  | O slot do `RegionRecord` da região dela |

Posto pelo motor em cada entidade do conteúdo; o autor não o escreve.

## RegionRings (Resource, um por cena, C3)

| Campo          | Tipo   | Padrão | Notas                                             |
| -------------- | ------ | ------ | ------------------------------------------------- |
| `simulated`    | m      | —      | Alcance do nível simulado                         |
| `drawn`        | m      | —      | Alcance do nível desenhado (≥ `simulated`)        |
| `margin`       | fração | 0,1    | Folga para sair (evita o vaivém na fronteira)     |
| `lookahead`    | s      | 2      | Quanto do movimento da câmera entra na prioridade |
| `budget`       | —      | —      | Por quadro: bytes inseridos e programas novos     |
| `memoryBudget` | MiB    | sem    | O teto ativo                                      |

## GeometryLevels (Resource por entidade, C3)

| Campo      | Tipo                           | Notas                                                |
| ---------- | ------------------------------ | ---------------------------------------------------- |
| `levels`   | lista de `{ geometry, error }` | Do mais detalhado ao mais simples; `error` em metros |
| `maxError` | pixels                         | Padrão 1                                             |
| `minSize`  | pixels                         | Abaixo disso a peça não é desenhada; padrão 1        |

**Regras**: `error` cresce ao longo da lista; a primeira versão tem erro 0; todas com o mesmo material.

## RegionGenerator (Resource, ponto de extensão, C3)

| Campo        | Tipo                     | Notas                                                                        |
| ------------ | ------------------------ | ---------------------------------------------------------------------------- |
| `seed`       | u32                      |                                                                              |
| `prototypes` | lista de entidades-molde | As peças que a regra pode pôr                                                |
| `count`      | inteiro                  | O máximo de cópias da região                                                 |
| `code`       | WGSL                     | `fn region_generate(i: u32, seed: u32, region: RegionBox) -> RegionInstance` |

## Grupo de alocação (C2, interno)

- Um bloco contíguo por pool e por grupo; cresce por dobra dentro do pool.
- Operações: abrir, alocar dentro, liberar tudo, mover, contar bytes.
- Invariantes: as faixas de um grupo não se intercalam com as de outro; liberar o grupo junta o bloco aos livres
  vizinhos; mover o grupo dispara a troca de slot de cada entidade dele.

## Eventos

| Evento               | Quem emite | Carga                                 |
| -------------------- | ---------- | ------------------------------------- |
| `regionQueued`       | motor      | região, nível pedido                  |
| `regionRequest`      | motor      | região, pedido (número)               |
| `regionDelivery`     | aplicação  | região, pedido, entidades             |
| `regionReady`        | motor      | região, nível                         |
| `regionLevelChanged` | motor      | região, nível                         |
| `regionUnloaded`     | motor      | região                                |
| `regionFailed`       | motor      | região, motivo                        |
| `regionMemoryShort`  | motor      | bytes que faltam para o anel de perto |
