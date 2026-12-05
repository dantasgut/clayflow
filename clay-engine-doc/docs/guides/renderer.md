---
sidebar_position: 17
title: Renderizador
---

# Renderizador — a configuração do desenho (spec 039)

A configuração do desenho de uma cena fica num lugar só: o `Renderer` (C3), que a apresentação estende com a saída
(`SceneRenderer`, C4). Os estágios padrão inserem um por cena, em `app.defaults.renderer`.

```typescript
const r = app.defaults.renderer;
r.profile = 'medium';                 // perfil de qualidade: 'high' (padrão), 'medium', 'low'
r.lightPaths.transmission = 8;        // por cima do perfil: interfaces de transmissão por caminho (1–32)
r.lightPaths.refraction = true;       // a refração traçada ligada
r.caustics.photons = 32_768;          // fótons por quadro; enabled, cellSize
r.tracing.checkerboard = true;        // metade dos blocos 2×2 por quadro (−4 a −5 ms; 1,6 % nas bordas, parado)
r.lightPaths.globalIllumination = false; // a luz global da cena desligada (a GlobalIllumination não roda)
r.globalIllumination.raysPerProbe = 128; // raios por sonda; probeFraction, screenRays, screenTile, screenFraction
r.fog.resolution = [160, 90, 128];    // froxels da névoa por eixo
r.shadows.resolution = 2048;          // lado do mapa de sombra em texels
r.shadows.penumbraSamples = 9;        // amostras da penumbra: 1, 4 ou 9
r.antialiasing.mode = 'temporal';     // 'temporal', 'accumulate', 'off'
r.temporalFilter.enabled = true;      // o filtro do sinal traçado
r.output.data.exposure = 1;           // a saída: exposição, mapeamento de tons, sdr/hdr
```

A refração de cada objeto é do **material** dele (o fechamento do grafo: transmissão, IOR, Abbe, absorção), como no
Blender; o renderizador guarda só os limites do traçado e o que o desenho pode gastar. `Refraction` e `Caustics` não
são de autoria: são os Resources que os estágios leem, mantidos pelo renderizador.

## Perfis

| Perfil   | Interfaces | Cáusticas     | Traçado em xadrez | Luz global (qualidade) | Froxels        | Mapa de sombra | Penumbra |
| -------- | ---------- | ------------- | ----------------- | ---------------------- | -------------- | -------------- | -------- |
| `high`   | 16         | 65 536 fótons | não               | alta                   | 160 × 90 × 128 | 4096²          | 9        |
| `medium` | 4          | 16 384 fótons | sim               | média                  | 128 × 72 × 96  | 2048²          | 4        |
| `low`    | 4          | 8 192 fótons  | sim               | baixa                  | 96 × 54 × 64   | 1024²          | 4        |

O alto é o padrão de antes da 039 e da T079 da 034 (a mesma imagem); o médio e o baixo vêm dos botões medidos no tanque
(`specs/039-tracado-em-ondas/baseline.md`, "Os botões de qualidade"). A qualidade da luz global é a da
`GlobalIllumination` (raios por sonda, fração das sondas do mundo por quadro, raios, ladrilho e fração das sondas de
tela).

## Luz global, névoa e sombras (spec 034, T079)

A `GlobalIllumination`, os `Froxels` da névoa e os `ShadowMap` das luzes continuam sendo recursos da cena; os estágios
padrão fazem cada um que entra seguir o renderizador. Ele preenche os valores do perfil e os ajustes feitos depois. **O
que a autoria fixou no recurso vale por cima**: `new GlobalIllumination({ quality: 'medium' })` fica na média em
qualquer perfil, `new GlobalIllumination({ screenTile: 16 })` fixa só o ladrilho, `castShadow` com
`shadow: { size: [2048, 2048] }` fixa a resolução daquele mapa. A troca de resolução realoca as grades e a textura pela
C2 (o histórico da névoa recomeça).

As sombras são mapas virtuais (spec 034, T060): níveis em volta da câmera, divididos em páginas de 128² ancoradas no
espaço da luz, e só existem as páginas que a imagem pede. Tudo em buffer, sem texturas (T060h): o atlas
(`ShadowMap.atlas`) tem a tabela de páginas no começo e as páginas físicas depois, cada uma com a borda de 1 texel e as
profundidades em bits de `f32`; o desenho das páginas grava a profundidade com `atomicMin` e o sombreamento lê a
penumbra bilinear da página (`shadow_page_compare`). `shadow.resolution` é o lado virtual de um nível.

Os rebatimentos (`bounces`), as cascatas (`cascades`), o espaçamento das sondas do mundo (`probeSpacing`) e a coleta na
tela (`screenGather`) também vêm do perfil quando a cena não os fixa (spec 042): 3, 3, 1 m e ligada nos três perfis. O
espaçamento é limitado pela parede mais fina da cena (maior que isso a luz vaza): a cena com parede fina o fixa na
`GlobalIllumination`. `lightPaths.globalIllumination = false` desliga a GI da cena sem tirá-la (o `enabled` da autoria
fica como está).

## Orçamentos do transporte de luz (spec 042)

`renderer.transport` diz quanto trabalho cada caminho e cada ponto gasta. Os valores vêm do perfil
(`RENDER_PROFILES[perfil].transport`) e chegam aos kernels na preparação: mudar um prepara de novo os kernels que o
leem, sem custo por quadro.

| Campo             | Padrão | Intervalo | O que é                                                                                  |
| ----------------- | ------ | --------- | ---------------------------------------------------------------------------------------- |
| `pathSlots`       | 8      | 5–8       | ramos seguidos por pixel na refração e no reflexo (cada lobo de uma interface lisa é um) |
| `exactLights`     | 8      | 1–32      | até quantas luzes um ponto atingido por raio soma todas; acima, escolhe uma              |
| `lightCandidates` | 8      | 1–32      | candidatas na escolha de uma luz entre muitas                                            |
| `scatterSteps`    | 4      | 1–16      | pontos de espalhamento por trecho de um caminho da refração num meio                     |
| `scatterSamples`  | 1      | 1–8       | pontos de espalhamento por raio da luz rebatida num meio                                 |

```ts
app.defaults.renderer.transport.pathSlots = 6; // menos ramos por pixel: a refração mais barata
```

Os três perfis têm hoje os mesmos orçamentos. Detalhes em [Transporte de luz](./light_transport.md).

Trocar o perfil vale no quadro seguinte. O espaço de trabalho dos estágios cresce e encolhe com os valores — a C2
realoca nos dois sentidos ([Flows — Espaço de trabalho](./flows.md#espaço-de-trabalho-spec-039)). As medidas de tempo
e de imagem por perfil ficam em `specs/039-tracado-em-ondas/baseline.md` (SC-009).

## Cáusticas

As cáusticas entram na cena com o primeiro material transmissivo (a água, o vidro); sem transmissivo a luz global não
muda. `r.caustics.enabled = false` as desliga: a água deixa a luz passar em linha reta, com Fresnel e absorção.

## A onda dos acertos (para quem traça raios)

Quem traça raios no motor (a refração, a luz global, os fótons das cáusticas) não avalia o material nem a luz dentro
do laço de traçado. Cada rodada passa por estágios, cada um num kernel próprio:

1. **Acerto**: quem traça grava o acerto de cada raio na onda (`RayWave`, `ray_wave_put_surface`), no índice do raio,
   com o que precisar guardar dele (a carga `payload` e a etiqueta `ray_wave_tag`).
2. **Material**: um kernel por função `material` da cena avalia o fechamento nos acertos daquela classe (`hitShade`).
3. **Luz** (spec 034, T078): um kernel lê o fechamento e calcula a luz no acerto. São a luz direta com raio de sombra,
   a emissão e os contribuintes da luz da cena (as cáusticas, a transmissão das sombras, a luz indireta da GI). Ele
   grava o resultado num buffer do espaço de trabalho do Flow, ou na carga do registro. Na GI é o
   `gi_wave_direct_main`, que grava a luz direta e os fatores da luz rebatida do fechamento. Na refração é o
   `refraction_chain_light_main`, que grava a luz do ponto opaco, com o mesmo sorteio da continuação.
4. **Continuação**: quem traça lê o que os estágios gravaram, soma os rebatimentos ou segue o caminho. Esse kernel não
   liga as luzes, nem a estrutura de raios para a luz, nem os contribuintes, e a GI não lê nem o fechamento.

A divisão mantém cada kernel dentro do que o adaptador concede por estágio, mesmo quando a cena acrescenta
contribuintes. O teste `src/elements/lighting/__tests__/waveLight.test.ts` garante que a continuação não volte a ligar
a luz. Quem escreve um traçado novo segue os mesmos estágios.
