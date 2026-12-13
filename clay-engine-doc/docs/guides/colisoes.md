---
title: Colisões — formas, cena de colisão, contato e consultas
description: Como o motor colide (spec 046) — uma colisão para todos os solvers, a tabela e a grade das formas, a fase estreita por classe de par, o passo do solver de corpos, o contato contínuo, o autocontato dos corpos moles, as consultas, os filtros e os tetos.
---

# Colisões

Uma colisão só, usada por todos os solvers: corpos rígidos, fluidos (SPH, PBF, MPM), corpos moles e tecido (XPBD,
FEM), emissores, partículas secundárias e consultas. Cada solver continua num estágio dele e lê as mesmas formas, a
mesma estrutura de busca e as mesmas funções de distância; nenhum guarda cópia própria dos colisores.

## 1. Formas e colisores

Toda forma é um colisor. Um colisor solto é parado; o colisor de um corpo rígido tem o corpo por dono e anda com ele.
O corpo rígido anexa o colisor da forma dele sozinho:

| Forma do corpo (`shape`) | Colisor                         | Medidas                                         |
| ------------------------ | ------------------------------- | ----------------------------------------------- |
| `'sphere'`               | `SphereCollider`                | `radius`                                        |
| `'box'`                  | `BoxCollider`                   | `halfExtents`, `radius` (cantos redondos)       |
| `'capsule'`              | `CapsuleCollider`               | `radius`, `halfHeight`                          |
| `'cylinder'`             | `CylinderCollider`              | `radius`, `halfHeight`, `round`                 |
| `'cone'`                 | `ConeCollider`                  | `radius`, `halfHeight`, `round`                 |
| `'convex'`               | `ConvexCollider` (casco)        | `points`, `round`                               |
| `'compound'`             | `CompoundCollider`              | `parts`: formas acima com centro e orientação   |
| `'mesh'`                 | `MeshCollider` (pelos triângulos) | `triangles` fechados, `resolution`            |

Além deles, o `PlaneCollider` (o chão infinito) e o `SurfaceCollider` (campo de alturas ou de distância de uma
superfície paramétrica, animada ou não). O `MeshCollider` é um `SurfaceCollider` cujo campo é construído na GPU a partir
dos triângulos; com `contact: 'triangles'` ele guarda também os triângulos com uma árvore e as normais dos vizinhos, e
perto da malha a distância é a do triângulo mais próximo, não a do campo.

A forma côncava que se move é a composição de convexas que o autor declara, ou o corpo de malha (`shape: 'mesh'`): a
massa vem do volume fechado, e o corpo carrega o campo e os triângulos.

```ts
world.insert(new RigidBody({ shape: 'cylinder', radius: 0.2, halfHeight: 0.4, mass: 2, position: [0, 1, 0] }));
world.insert(new RigidBody({ shape: 'mesh', triangles: bowl, mass: 3, position: [2, 1, 0] }));
world.insert(new MeshCollider({ triangles: rocks }).add(new Transform({ position: [0, 0, 5, 1] })));
```

### Camadas e máscaras

Todo colisor tem uma camada e uma máscara (bits de 32). Dois colisores colidem quando a camada de cada um cruza a
máscara do outro. Padrão: a camada 1 e todas na máscara.

```ts
new BoxCollider({ halfExtents: [1, 0.1, 1, 0] }).filter(0b10, 0b01); // camada 2, colide só com a 1
new RigidBody({ shape: 'sphere', radius: 0.2, mass: 1, layer: 4, mask: 1 }); // o corpo passa ao colisor dele
```

Dois corpos ligados por junta não colidem entre si (a exceção por par).

## 2. A cena de colisão

```mermaid
flowchart LR
    S["CollisionSceneFlow\n(por evento: pools, cascos, malhas)"] --> R["LCPFlow\n(o passo dos corpos)"]
    R --> I["CollisionIndexFlow\n(tabela das formas + grade)"]
    I --> P["solvers de partículas,\nconsultas, emissores"]
    I -.->|"o quadro seguinte"| R
```

- **`CollisionScene`** é o recurso único da cena com tudo o que deriva dos colisores: as contagens, o mapa de cada forma
  (o dono, a superfície física, a camada e a máscara), o registro das formas sem pool próprio (cascos e filhas das
  composições), a arena dos cascos e o buffer da tabela. Cada solver o declara num slot (`collision`) e lê dali.
- **A tabela das formas** é montada na GPU a cada quadro (`CollisionIndexFlow`), depois que o solver de corpos deixou a
  pose: por forma, a caixa no referencial da âncora (com o movimento do quadro), o tipo, o slot, o dono, a camada, a
  máscara, o nível na grade.
- **A grade hierárquica**: cada forma entra num nível pelo tamanho (potências de dois) e na célula do canto mínimo da
  caixa. Dela saem os pares candidatos entre formas e a consulta "formas perto deste ponto", com orçamento por consulta.
  O plano e a superfície ficam fora da grade e são sempre visitados. Com até 16 formas, quem colide percorre todas.
- **Os pares**: pela grade, pela varredura num eixo ou pela árvore das formas. A escolha é da cena, pelo que ela mede
  (contagem, tamanhos, espalhamento), sem nada para o autor configurar; as três dão os mesmos pares.

## 3. A fase estreita por classe de par

Os pares saem separados por classe, e cada classe tem um programa disparado pelos pares dela:

| Par                                                    | Teste                                                                  |
| ------------------------------------------------------ | ---------------------------------------------------------------------- |
| esfera, cápsula, segmento                              | analítico                                                              |
| poliedros (caixa, casco)                               | eixos separadores, com a face recortada: até 4 pontos com a feição     |
| formas com curva (cilindro, cone, arredondadas)        | GJK sobre a função de suporte, EPA na penetração; orçamento fixo       |
| forma contra plano                                     | ponto de apoio contra a normal                                         |
| forma contra superfície ou malha                       | pontos de amostra no campo; perto da malha, os triângulos pela árvore  |
| corpo de malha contra plano, superfície ou outra malha | os vértices pela árvore contra a distância do outro, nos dois sentidos |

As arestas internas da malha só contam quando são vivas (a normal dentro do cone dos vizinhos): uma face plana não
tranca o que desliza sobre ela.

O registro do contato é só geometria — o ponto, a normal, a profundidade, os dois participantes e a feição. O solver de
corpos grava a lista e guarda o que é do solve numa linha à parte; as partículas não gravam lista: recebem o contato da
mesma função (`collision_contact_at`) no próprio programa.

## 4. O passo do solver de corpos

Os contatos são procurados uma vez por passo, na pose do começo. O passo tem 8 subpassos; em cada um:

1. a velocidade (gravidade, campos, o termo giroscópico implícito, o amortecimento);
2. as molas e as juntas;
3. os contatos, com a correção de penetração;
4. a posição;
5. os contatos de novo, sem a correção (o relaxamento).

- **Contato mole**: a penetração é corrigida como uma mola amortecida (120 Hz limitada a um quarto da taxa dos
  subpassos, amortecimento 10, saída até 3 m/s), que não acumula energia. A separação de cada contato em cada subpasso
  vem dos pontos presos aos dois corpos e do quanto eles andaram desde o começo do passo.
- **Atrito do par**: resolvido no centro do contato (as duas tangentes, com a soma das cargas normais do par) mais a
  torção em volta da normal; estático e dinâmico, do material dos dois lados.
- **Ordem por cores**: os pares em contato e as juntas são coloridos na GPU a cada passo (rodadas com teto), e o solve
  roda cor a cor — Gauss-Seidel em paralelo.
- **Ilhas**: rótulo de componente conexo pelos contatos, juntas e molas; a ilha dorme e acorda inteira.
- **Partida a quente**: os impulsos do passo anterior, pela identidade inteira do contato (os dois participantes e a
  feição), numa série do canal temporal.
- **Massa efetiva no solve**: com os braços e a inércia do momento — um corpo que gira muito num passo não diverge.

## 5. Contato contínuo

- **Corpos**: o contato preditivo do começo do passo alcança até a menor medida das formas do par. O corpo que anda mais
  que a sua menor medida num passo vai pelo tempo de impacto: avanço conservador (GJK entre formas, ponto de apoio
  contra planos, pontos de amostra contra superfícies) e o passo dele é cortado no toque; o contato do passo seguinte
  o resolve.
- **Partículas**: todos os solvers usam a mesma varredura (`collision_sweep`): as formas da caixa do movimento, juntas
  uma vez, e o trajeto por avanço conservador — nenhuma parede fina é pulada.

## 6. Corpos moles e tecido: o autocontato

O XPBD e o FEM com triângulos de superfície colidem consigo mesmos: vértice contra triângulo e aresta contra aresta,
pela grade de pontos sobre os centros dos triângulos, com atrito. A espessura é um quarto da menor aresta de repouso, no
máximo o dobro do raio de contato; as correções de cada partícula são somadas em ponto fixo e tiradas pela média.

## 7. Consultas

`RayQuery` (o raio e a esfera lançada) e `CharacterController` são resolvidos na GPU pelo `SpatialQueryFlow`.

- O raio é percorrido em trechos; as formas de cada trecho vêm da grade das formas, e de cada uma sai o primeiro toque
  pela distância exata dela, a partir da entrada na caixa dela (o plano pela conta direta). A normal é a da forma
  tocada. A máscara (`mask`) diz as camadas que a consulta vê.
- O personagem usa as formas perto do ponto: a mais perto de cada esfera da cápsula, com a normal dela.

```ts
const ray = new RayQuery({ origin: [0, 5, 0], direction: [0, -1, 0], maxDistance: 20, mask: 0b01 });
app.world.insert(ray);
const hit = await app.resources.read(ray, 'hit'); // point (w: distância, negativa sem acerto) e normal
```

## 8. Tetos e avisos

Nenhum laço na GPU roda sem teto. Onde o teto corta algo, um contador conta, o estágio o lê de tempos em tempos e
avisa uma vez no console:

| Onde                                    | Teto                                  | Aviso                                   |
| --------------------------------------- | ------------------------------------- | --------------------------------------- |
| pares por corpo e por classe            | `LCPFlowOptions.maxPairsPerBody`      | `[LCPFlow] … pares candidatos …`        |
| contatos do passo                       | `LCPFlowOptions.maxContactsPerBody`   | `[LCPFlow] … contatos …`                |
| ordenação por célula da grade de pontos | 1 024 itens por célula                | `[SpatialHashGrid …] uma célula com …`  |
| busca de vizinhos                       | 4 096 candidatos por partícula        | `[SpatialHashGrid …] a busca …`         |
| formas perto de um ponto                | orçamento por consulta                | —                                       |
| avanços do tempo de impacto e do raio   | 24 por par; 64 por forma              | —                                       |

---

> **Veja também:** [Physics Flows](./physics_flows.md) (os solvers, as formas do corpo, as superfícies, o contato entre
> partículas de solvers diferentes) e [Pipeline LCP](./pipeline_lcp.md).
