# Modelo de dados

## Posição em duas partes

| Campo   | Tipo            | Regra                                                                                                    |
| ------- | --------------- | -------------------------------------------------------------------------------------------------------- |
| `block` | `vec4i` (x,y,z) | `floor(p / S)` por eixo, calculado em 64 bits no empacotamento; `w` livre.                               |
| local   | `vec4f` (x,y,z) | `p − block · S`, arredondado a `f32`; em `[0, S)` ao empacotar, pode sair dessa faixa na física.         |

`S = 1024 m`, constante do motor (`BLOCK_SIZE`, também em WGSL).

Recebem `block`: `Transform` (ao lado de `position`), `Light` (ao lado de `position`), os emissores (`position`), os
colisores (`center`), os corpos rígidos (por corpo, no estado do solver) e os domínios de partículas e corpos moles (a
âncora, um por domínio).

## Câmera (`CameraMatrices`)

| Campo                                   | Antes                         | Agora                                                                     |
| --------------------------------------- | ----------------------------- | ------------------------------------------------------------------------- |
| `view`                                  | rígida, com translação        | só rotação (a câmera é a origem do referencial)                           |
| `projection`                            | `[0,1]`, longe finito         | invertida, longe infinito (perspectiva); invertida finita (ortográfica)   |
| `position`                              | absoluta                      | `0` no referencial; a absoluta vai em `block` + `local`                   |
| `block`, `local`                        | —                             | a posição absoluta da câmera em duas partes                               |
| `motion`                                | —                             | o deslocamento exato da câmera desde o quadro anterior (referencial atual) |
| `previousViewProjection`                | a do quadro anterior          | a do quadro anterior levada ao referencial atual (`prevVP′ · T(motion)`)  |
| os índices por quadro (R4)              | —                             | célula da luz rebatida, páginas da sombra, centro do planeta, ruído      |

## WorldTransform

Mesmo layout. A translação é relativa à câmera da vista principal. `WorldTransform@1` fica relativa à câmera do quadro
anterior.

## Vista

| Campo    | Regra                                                                                      |
| -------- | ------------------------------------------------------------------------------------------ |
| câmera   | a entidade com `Camera`                                                                    |
| alvo     | a tela (principal) ou um `OffscreenRenderTarget`                                           |
| ordem    | sai do grafo: a vista cujo alvo outra lê roda antes                                       |
| estado   | os descritores por vista dos recursos com série (névoa, refração, sondas de tela, ...)    |

Transições: criada (evento → o grafo ganha os nós da vista), desligada no quadro (`idle`), removida (os recursos dela
liberados).

## Profundidade

`depth32float`; limpa em `0`; `greater`/`greater-equal`/`equal`; céu = `0`; a hierarquia guarda o mínimo.
