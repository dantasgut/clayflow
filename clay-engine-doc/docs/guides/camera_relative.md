---
sidebar_position: 25
title: Relativo à câmera, profundidade invertida e vistas
---

# Relativo à câmera — a posição em duas partes, a profundidade invertida e as várias vistas (spec 044)

A cena pode ficar a milhões de metros da origem sem tremor: o desenho e a simulação trabalham com posições relativas
à câmera, e a posição absoluta é guardada em duas partes. Não há deslocamento de origem de tempos em tempos, logo não
há salto nem histórico a reprojetar.

## A posição em duas partes

`Transform.data.position` continua sendo a posição inteira, nos números do JS (f64). No envio à GPU ela é dividida
em duas partes:

| Parte    | O que é                                                           |
| -------- | ----------------------------------------------------------------- |
| `block`  | o bloco inteiro (lado `BLOCK_SIZE` = 1024 m), em `vec4i`          |
| `position` | a parte local dentro do bloco, em `f32` (no máximo meio bloco)  |

```ts
import { Transform } from 'clayflow/web';

// 10 000 km da origem: exato, sem cuidado nenhum da aplicação.
body.add(new Transform({ position: [1.0e7, 2, -3.5e6, 1] }));
```

Na GPU ninguém soma `block · 1024 + position` (isso perderia a exatidão do f32). O que se calcula é a **diferença**
entre dois pontos: a diferença dos blocos é uma conta de inteiros, exata, e as partes locais são pequenas.

```wgsl
// O ponto (block, local) visto do referencial (ref_block, ref_local): exato a qualquer distância da origem.
let p = relative_point(block, local, ref_block, ref_local);
```

O `TransformFlow` compõe as matrizes de mundo assim. A translação de `WorldTransform.world` é local ao bloco
`WorldTransform.block`; quem desenha leva a matriz ao referencial do quadro com `world_relative`.

## O referencial do quadro é a câmera ativa

O referencial do quadro é a câmera da vista principal. Em `CameraMatrices`:

| Campo      | O que guarda                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------- |
| `block`, `origin` | a posição do referencial do quadro em duas partes (a da câmera ativa)                         |
| `position` | a câmera **no referencial**: zero na ativa; nas outras, a diferença exata até a ativa                |
| `motion`   | quanto o referencial andou desde o quadro anterior (um ponto daqui está em `p + motion` no anterior) |
| `shift`    | `xyz`: a translação do referencial destas matrizes (zero nas da câmera); `w`: 0 se a câmera não é desenhada em nenhuma vista, senão 1 mais o índice da vista |
| `view`, `viewProjection`, … | as de sempre, para pontos dados no referencial do quadro                            |

Todos os leitores (o desenho, a reconstrução pela profundidade, os vetores de movimento, os raios, a névoa, as nuvens,
o céu, as sombras, a luz global, a refração, as partículas) recebem e devolvem pontos nesse referencial.

O que depende da coordenada absoluta continua preso ao mundo: o ruído dos materiais (`world_position` chega em duas
partes), as cascatas e o cache da luz global, as páginas das sombras virtuais, o céu e as nuvens. A imagem perto da
origem é a de antes; longe dela, não treme.

A simulação segue a mesma regra: cada domínio tem o referencial dele em duas partes, e as grades de vizinhos, as
consultas e a estrutura de raios trabalham com as diferenças.

## Profundidade invertida

| O quê                 | Valor                                                  |
| --------------------- | ------------------------------------------------------ |
| Formato               | `depth32float`                                         |
| Comparação            | `greater` (ou `greater-equal`)                         |
| Limpeza               | 0 (o infinito)                                         |
| Perto / longe         | 1 no plano próximo, 0 no infinito                      |
| Plano distante        | no infinito na câmera em perspectiva                   |

`Camera.far` não corta nada na perspectiva: é o alcance para quem precisa de um (os níveis da sombra, a névoa). O céu
é o pixel de profundidade 0. A hierarquia de profundidade guarda o mínimo. Dois planos a poucos centímetros um do outro
a 10 km da câmera não brigam.

## Várias vistas

Uma vista é uma câmera desenhada num alvo. A principal (a primeira câmera da cena no canvas) é criada pelo motor
(`app.defaults.view`). Uma vista a mais desenha a cena pela câmera dela num alvo fora da tela:

```ts
import { Camera, OffscreenRenderTarget, Transform, View } from 'clayflow/web';

const rear = new Camera({ fov: Math.PI / 3 });
rear.add(new Transform({ position: [0, 2, -6, 1] }));
app.world.insert(rear);

const target = new OffscreenRenderTarget({ width: 512, height: 256, colorFormat: app.core.canvasFormat });
app.world.insert(target);
app.world.insert(new View({ name: 'rear', camera: rear, target }));
```

Cada vista tem os próprios alvos do quadro e o próprio estado entre quadros dos estágios que dependem da câmera (a
névoa, a refração, as sondas de tela, as nuvens, o histórico do antisserrilhado). Remover a `View` da cena devolve a
memória e tira os estágios dela do quadro.

### As sombras por vista

Cada luz que projeta sombra tem um referencial por vista. A luz direcional tem os níveis do mapa em volta da câmera:
uma faixa do atlas por vista, centrada na câmera daquela vista. As luzes de foco e pontuais têm as páginas no espaço
da luz: as mesmas faixas servem a todas as vistas, e cada vista escolhe o nível pela resolução na tela dela. O teto de
faixas do atlas (`renderer.shadows.views`) conta as faixas de todas as vistas.

### A malha adaptativa

As superfícies paramétricas escolhem o nível de cada retalho pelo maior detalhe pedido entre as câmeras desenhadas em
alguma vista.

### Mostrar uma vista num material

O nó `nodes.image.view(nome)` lê a cor (luz linear) do que a vista apresentou:

```ts
import { MaterialFunction, NodeGraph, nodes } from 'clayflow/web';

monitor.add(
    new MaterialFunction({
        graph: new NodeGraph({
            nodes: {
                img: nodes.image.view('rear'),
                emit: nodes.bsdf.emission.with({ luminance: 1 }),
                out: nodes.output.closure,
            },
            links: [
                ['img.color', 'emit.color'],
                ['emit.value', 'out.closure'],
            ],
            output: 'out.value',
        }),
    }),
);
```

A vista lida roda antes de quem a lê (a ordem sai do grafo do quadro). A vista que enxerga o próprio monitor lê a
imagem do quadro anterior.

### No grafo do quadro

`app.frameGraph()` mostra os estágios e os dados de cada vista com o nome dela: `ForwardFlow@rear`,
`desc:FrameTargets.color@rear`. Os da vista principal ficam sem sufixo.

## Para quem escreve um estágio

| O quê                                      | Como                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------ |
| Um estágio por vista                       | `flows.register(factory, { ..., perView: true })`; a vista em `ctx.view`             |
| O tamanho do alvo da vista                 | `ctx.targetSize()` (não o do canvas)                                                 |
| Um descritor com cópia por vista           | `scope: 'view'` no descritor, ou `viewScoped([...])` para a lista toda               |
| O nome do dado com o Resource ausente      | `declareViewScope(schemaName, descIds?)`                                             |
| A câmera da vista                          | `slot.singleton(Camera.schema)`: na vista, é a câmera dela                           |
| Um dado por vista num pool da cena         | slots seguidos por Resource (`count` no descritor), achados pelo índice em `shift.w` |

Dois estágios do mesmo tipo em vistas diferentes que somam pedidos num dado da cena (as páginas da sombra, as texturas
virtuais) não têm sequência entre si; quem lê o dado vem depois dos dois.

## Como conferir

```bash
npx vitest run src/scene/__tests__ src/elements/scene/__tests__
npm run smoke -- farOrigin --headless --timeout 600   # origem, 1e6, 1e7, travessia de bloco, profundidade
npm run smoke -- views --headless --timeout 900       # duas vistas, névoa, céu, vidro, luz global, nuvens, sombras longe, monitor, remoção
```
