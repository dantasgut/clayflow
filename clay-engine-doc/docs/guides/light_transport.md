---
sidebar_position: 19.5
title: Transporte de luz
---

# Transporte de luz — uma regra para cada coisa (spec 042)

Uma fonte de luz é declarada uma vez. A iluminação no desenho, a sombra, o reflexo, a imagem através do vidro, a luz
espalhada no ar e a cáustica saem da mesma declaração, pelas mesmas funções. Um tipo de fonte novo entra num lugar só.

## O que cada sistema usa

| Pergunta                                            | Função comum (WGSL)                        | Quem usa                                                    |
| --------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------- |
| Quanta luz desta fonte chega a este ponto           | `light_incoming`, `light_source_point`     | o desenho, os acertos de raio, a luz rebatida, a névoa      |
| A fonte está tapada                                 | `light_visibility`, `light_transmission`   | todos                                                       |
| O raio atingiu uma fonte                            | `light_sources_seen`                       | a refração, o reflexo                                       |
| Que luz escolher entre muitas                       | `light_choice_*` (módulo `light_choose`)   | os acertos de raio, os meios, as superfícies emissoras      |
| Quanta luz um ponto de um meio espalha para a vista | `medium_light_sample`, `medium_light_choose` | a névoa, a água, as nuvens, a luz rebatida, a refração      |
| A luz mudou                                         | `light_changed`, `lights_changed`          | todo sistema que guarda resultado entre quadros             |
| Quanta luz das superfícies emissoras chega aqui     | `emitter_irradiance`                       | as sondas de tela e o cache da luz rebatida                 |

## Tipos de luz

Direcional, pontual, foco, área e ambiente ([Luzes](./lighting.md)). A emissão é do material: a superfície que emite
ilumina pela luz rebatida, com sombra.

## Muitas luzes

Até `transport.exactLights` luzes (8), um ponto atingido por raio soma todas, cada uma com a sombra. Acima disso ele
sorteia `transport.lightCandidates` candidatas (8), pesa cada uma pelo que ela mandaria sem sombra, escolhe uma e traça
uma sombra só: o custo fica fixo com qualquer número de luzes, e a média é a certa. O desenho e a névoa percorrem todas
as luzes.

## Caminhos pelo vidro e pela água

Cada pixel tem `transport.pathSlots` vagas (8). Numa interface lisa a reflexão e a transmissão são seguidas as duas,
cada uma numa vaga, sem sorteio; o lobo fraco demais (menos de 0,5 % da energia) é truncado. Só os lobos ásperos são
sorteados. Menos vagas barateiam a refração e truncam mais cedo os caminhos longos (o vidro dentro da água, as gemas).

## Luz que muda

Com a câmera e a cena paradas e as luzes mudando, o que cada sistema guarda entre quadros é o que não depende da luz;
a luz é recalculada. O `LightState` da cena é o único detector de mudança: diz, por luz, há quantos quadros ela mudou.

## Tetos

- Luzes no laço do desenho e da névoa: 1024 (`LIGHT_LIMIT`).
- Direcionais que iluminam a atmosfera do céu: 4 (o sol do céu e mais três).
- Luzes de área com sombra filtrada e vistas de sombra: os do perfil (`shadows`).
- Pontos sorteados nas superfícies emissoras por quadro: 1024.

A luz que fica fora de um teto gera o evento `lightUnavailable` (ou `shadowUnavailable`, quando é a sombra), uma vez.

## Orçamentos pelo perfil

`renderer.transport` e `renderer.globalIllumination` ([Renderizador](./renderer.md)).
