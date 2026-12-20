# Research: O Grafo de Geometria

**Data**: 2026-12-19 · **Base**: `develop` em `bf05efca`

Levantamento por leitura do código (duas leituras em paralelo e a leitura direta de `scene/graph/SetNode.ts` e de
`nodes/set/schemas.ts`). Nada foi medido aqui; o que depende de medida ou de conferência está na seção 3.

## 1. O que existe

### 1.1 O grafo de conjunto (spec 031)

- **Nó de conjunto** (`defineSetNode`, `scene/graph/SetNode.ts`): portas de conjunto com tipo fixo (`setType(nome,
{ conjunto: esquema })`), entradas de ponto (`setPointInput`: um grafo de ponto fundido no kernel do nó), parâmetros,
  regra de capacidade, regra de contagem por saída (`cpu`, `gpu`, igual a uma entrada) e a fábrica dos kernels.
- **Tipos de conjunto** (`nodes/set/schemas.ts`): `MESH` (vértices `MeshVertex` — posição, normal, uv — e triângulos),
  `POINTS` (posição e normal), `U32S`.
- **Compilação** (`compileSetGraph.ts`): ordem topológica, capacidades, um registro de contagem por conjunto; os
  grafos de ponto ligados às entradas são fundidos nos kernels.
- **Execução** (`GraphFlow.ts`): na GPU, só quando o grafo está desatualizado (ou é animado); sem leitura de volta.
- **Nós**: `grid`, `mesh`, `displace`, `recomputeNormals`, `distributeOnMesh`, `realizeInstances` (uma esfera fixa por
  ponto, já realizada), `sequence`, `prefixSum`, `sort`, `compact`, `reduce`, `meshOutput`, `pointsOutput`.
- **Grupos** (`Subgraph.point`, `Subgraph.set`) com parâmetros expostos; serialização (`serialize.ts`).
- **Saída**: `GraphGeometry`, desenhada pelo `ForwardFlow` e pelo `ShadowFlow`.

### 1.2 A geometria escrita pela GPU no resto do motor

- Contrato comum: descritores `vertices` (sem envio, com a série de duas fatias) e `indices`; o produtor anuncia a
  gravação (`produced`). Os vetores de movimento comparam a fatia atual com a anterior.
- **Raios**: o `RaySceneFlow` constrói a estrutura por geometria e a reajusta quando o produtor anuncia a gravação.
- **Colisão**: o `SurfaceColliderFlow` só serve a `ParametricSurface` com `SurfaceFunction` (reavalia a função numa
  grade). A malha de um grafo não colide. O relevo por `DisplacementFunction` também não.
- **Cópias**: não existe `InstanceSet`; cada cópia desenhada é uma entidade, agrupada por geometria e material.

### 1.3 Campos e atributos

- Não há atributos com nome nem domínios. O vértice e o triângulo são fixos.
- As entradas de ponto recebem posição, normal e uv e devolvem um `f32`; só `displace` e `distributeOnMesh` as têm.
- Os nós de cálculo do grafo de material (contas, ruídos, padrões, mapas) são nós de ponto: servem às regras.

## 2. Decisões

### D1 — Estender o grafo de conjunto, não criar outro

O Grafo de Geometria é o grafo de conjunto da 031 com tipos e nós novos. Mesma definição de nó, mesmo compilador, mesma
execução.

### D2 — Atributos em colunas por domínio, com o layout inferido pelo compilador

- **Decisão**: cada domínio (ponto, face, cópia) de uma geometria leva **um** buffer de atributos, de registro gerado:
  a união dos atributos que o grafo guarda naquele domínio. O compilador do grafo percorre os nós, junta os atributos
  guardados e gera o esquema; atributos ainda não guardados valem zero.
- **Por quê um buffer por domínio**: uma ligação por atributo esbarraria no número de buffers por estágio; um registro
  gerado é uma ligação só e mantém o acesso por nome no WGSL.
- **Por quê a união no grafo inteiro**: o layout fica fixo ao longo dos fios; guardar um atributo é escrever no lugar,
  sem copiar o buffer. Custa memória em grafos com muitos atributos; refina-se depois (layout por ramo) se pesar.
- **Posição, normal e uv** continuam no vértice que o desenho já usa; os nomes reservados apontam para ele.
- **É peça nova da C2** (o compilador do grafo passa a inferir e validar layouts).

### D3 — Quem muda a quantidade de elementos produz um mapa de origem

- **Decisão**: o nó que cria ou remove elementos (subdividir, apagar, juntar, converter em pontos, distribuir, realizar
  cópias) escreve, para cada elemento novo, de onde ele veio (até três origens com pesos, ou uma). Um kernel genérico
  leva os atributos pelo mapa.
- **Por quê**: os nós não precisam conhecer os atributos; a regra de transporte é uma só e conferida uma vez.

### D4 — Campo: toda entrada de valor aceita um grafo de ponto, com o contexto do elemento

- **Decisão**: generalizar a entrada de ponto. A entrada declara o tipo (número, vetor, cor, inteiro, verdadeiro ou
  falso) e o domínio em que é avaliada; o grafo ligado recebe posição, normal, uv e índice, e lê atributos pelo nó
  `input.attribute(nome)`, que o compilador resolve no registro do domínio. A **seleção** é uma entrada de verdadeiro
  ou falso comum a todos os nós que agem sobre elementos.
- **Reuso**: as regras usam os nós de ponto que já existem; nenhum nó de cálculo duplicado.

### D5 — Cópias: um tipo de conjunto novo, desenhado pelo descarte que já existe

- **Decisão**: `INSTANCES` (posição, rotação, escala, peça, origem) com atributos por cópia. A saída de cópias reserva
  os registros de transformação e de desenho de N cópias num Resource de contagem N; o grafo os escreve na GPU; o
  `DrawCulling` recebe um grupo por peça com a contagem vinda da GPU (o caminho que a malha adaptativa já usa). A
  sombra e os raios leem a mesma fonte.
- **Risco**: é a parte que toca mais estágios (`ForwardFlow`, `ShadowFlow`, `RaySceneFlow`). Ver M2 e M3.
- **Realizar** é um nó à parte, que gera a malha pelo mapa de origem.

### D6 — Atributos até o material por canais fixos no vértice

- **Decisão**: a geometria de grafo com atributos leva um segundo buffer de vértice com oito números (dois `vec4`); o
  compilador mapeia os atributos de ponto que o material pede nesses canais; os de cópia vão pelo registro da cópia. Os
  de face são convertidos para ponto.
- **Por quê**: uma variante de pipeline ("com atributos") em vez de uma por layout; o fragmento recebe valores
  interpolados sem ler buffer por índice.
- **Limite documentado**: oito números por ponto e oito por cópia chegam ao material.

### D7 — As operações

| Nó                                     | Como                                                                              |
| -------------------------------------- | --------------------------------------------------------------------------------- |
| Primitivas                             | Kernels por fórmula (índice → vértice), como a grade                              |
| Subdividir                             | Ponto médio por aresta, com as arestas partilhadas achadas por tabela hash na GPU |
| Juntar                                 | Concatenação com os deslocamentos de índice pela soma de prefixos das contagens   |
| Apagar por seleção                     | Compactação estável dos pontos e das faces, com o remapeamento dos índices        |
| Definir posição, transformar, deslocar | Escrita no lugar por regra                                                        |
| Distribuir pontos                      | O que existe, mais a distância mínima por grade de células                        |
| Malha em pontos                        | Pontos, centros de face                                                           |

Todas estáveis (a mesma ordem a cada execução), para a SC-008.

### D8 — Ler outra geometria pela estrutura dos raios

- **Decisão**: a consulta de proximidade e de raio contra uma malha usa a estrutura hierárquica que o `RaySceneFlow`
  já constrói na GPU para a mesma geometria; o nó de consulta declara a dependência e o motor ordena os grafos.
- **Alternativa descartada**: uma grade própria por consulta — estrutura paralela à dos raios.

### D9 — A malha de grafo na colisão e nas consultas

- **Decisão**: a malha de um grafo entra no sistema de colisão como malha por triângulos (046), com a estrutura
  construída na GPU a partir dos vértices produzidos, refeita só quando o grafo anuncia a gravação.
- **A conferir** (M4): o colisor de malha da 046 parte de dados da CPU ou da GPU?

### D10 — Reexecução e parâmetros

O que existe basta e é mantido: o grafo só roda desatualizado; valor de parâmetro novo reescreve o uniforme e roda de
novo; estrutura nova recompila. Acrescenta-se: a compilação em segundo plano com o resultado anterior valendo, e o
aviso de capacidade excedida (a contagem pedida fica num registro lido com atraso).

## 3. A conferir antes de fechar o desenho

| #   | Pergunta                                                                                             | Como                             |
| --- | ---------------------------------------------------------------------------------------------------- | -------------------------------- |
| M1  | O `RaySceneFlow` já aceita a `GraphGeometry`?                                                        | Leitura e um teste de unidade    |
| M2  | Um Resource de contagem N reserva N registros de transformação e de desenho que a GPU pode escrever? | Leitura da C2 e do `ForwardFlow` |
| M3  | O grupo de descarte com a contagem vinda da GPU (`source`) serve a cópias, além da malha adaptativa? | Leitura do `DrawCulling`         |
| M4  | O colisor de malha da 046 aceita vértices escritos pela GPU?                                         | Leitura do fluxo do colisor      |
| M5  | Quantos buffers por estágio sobram nos kernels dos nós com dois domínios de atributos e uma regra?   | Contagem no pior nó              |

### Respostas (2026-12-19, por leitura)

- **M1 — sim.** O `RaySceneFlow` recebe toda entidade com geometria, material e transformação e já trata a geometria
  com registro indireto (`ray_gather_triangles_indirect_main`; reconstrói quando o produtor anuncia a gravação). A cena
  de luz rebatida do smoke já usa uma malha de grafo (`support/giScenes.ts`). A T043 fica só com a conferência num caso.
- **M3 — o campo existe.** O grupo do descarte tem `source` (a contagem vinda da GPU, usada pela malha adaptativa). O
  que falta saber é se a lista de cópias do grupo pode vir de um buffer escrito pela GPU: fica com a M2, na fase E.
- **M4 — não.** O `MeshCollider` recebe os triângulos da CPU (`Float32Array`) e estende o colisor de superfície no
  modo de distância. A malha de grafo precisa de um caminho que leia os vértices da GPU (T044).
- **M5 — cabe.** O pior programa da fase B é o da conversão de face para ponto: seis buffers de storage (as contagens,
  os triângulos, os atributos por ponto e por face de entrada, o de saída e a soma) e um uniforme — abaixo dos oito que
  o WebGPU garante.
- **M2 — sim, com a faixa de instâncias** (respondida na fase E, 2026-12-20): um Resource com `count: N` reserva N
  slots em pool, mas só a entidade tinha um registro de desenho; a peça de cópias ganhou a faixa (`InstanceRange`, faixa
  `secondary` nos pools `Transform`/`WorldTransform`), registros `Renderable` por posição da faixa e o modo de faixa em
  `EntityGroups`. A GPU escreve a intenção de cada cópia; as que o grafo não usa ficam de escala zero.
- **M3 — respondida junto**: o descarte lê as instâncias da lista do grupo, e o grupo da faixa lista as posições dela;
  a instância nula (escala zero) sai do descarte, da sombra e dos raios.
- **M4 — respondida na fase F** (T044): `MeshCollider.fromGraph` reúne os triângulos da `GraphGeometry` na GPU.

## 4. Riscos

- **As cópias (D5)** tocam o desenho, a sombra e os raios. Entram depois dos atributos e dos campos, e por partes: o
  desenho primeiro, medido; depois a sombra; depois os raios.
- **O layout em união (D2)** pode custar memória em grafos grandes.
- **A subdivisão com arestas partilhadas** precisa de uma tabela hash na GPU; se o custo for alto, a primeira versão
  duplica os pontos médios e solda depois.
- **A máquina de desenvolvimento**: só casos pequenos de smoke, um por vez, com a memória conferida antes e depois.
