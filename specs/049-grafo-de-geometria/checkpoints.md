# Pontos de controle: O Grafo de Geometria

## 2026-12-19 — Fase A: o layout de atributos no compilador

**Feito**

- `AttributeLayout` (`src/scene/graph/AttributeLayout.ts`): o atributo (nome, tipo, domínio), a união por domínio em
  ordem de nome e o registro gerado por domínio (`PointAttributes_<resumo>`…); o mesmo conjunto de atributos dá o mesmo
  registro, qualquer que seja a ordem em que o grafo foi escrito. Recusa o mesmo nome com tipos diferentes, o nome
  reservado e o que não é identificador.
- O nó de conjunto declara o que faz com os atributos (`SetNodeDefinitionOptions.attributes`): os que guarda, os que lê
  e as saídas com mapa de origem.
- `compileSetGraph` infere o layout do grafo (a união do que os nós guardam), diz o que está guardado em cada fio e
  recusa a leitura de um atributo que nenhum nó antes guardou, com o nó e o atributo na mensagem.

**Decidido**

- O nome do atributo é da definição do nó, não um parâmetro: os parâmetros dos nós são numéricos. Guardar um atributo
  será uma fábrica (`storeAttribute(nome, tipo, domínio)` devolve a definição do nó).

**Conferido**

- 15 testes novos (`AttributeLayout.test.ts`, `compileSetGraph.attributes.test.ts`); os 63 de `src/scene/graph` passam.
- M1, M3 e M4 respondidas por leitura (em `research.md`); M2 e M5 ficam para as fases E e B.

**Nenhuma GPU usada nesta fase.**

**Próximo**: fase B — a entrada de campo tipada com o contexto do elemento, os buffers de atributos nas portas, guardar
e ler atributos, a seleção.

## 2026-12-19 — Fase B (parcial): atributos e regras na GPU

**Feito**

- O compilador planeja um buffer de atributos por domínio em cada porta de geometria: próprio em quem cria a geometria,
  em quem guarda naquele domínio e em quem muda a quantidade de elementos; o da entrada em quem só passa. O tipo da porta
  diz qual conjunto é o de cada domínio (na malha, ponto → vértices e face → triângulos).
- A geometria que só passa (`through`) e o conjunto partilhado (`shares`) não ganham buffer: quem guarda um atributo não
  copia a malha, e quem só move pontos não copia os triângulos.
- `storeAttribute(nome, tipo, domínio)` guarda o valor de uma regra, por ponto e por face na malha e por ponto na nuvem
  de pontos. `attributeInput(nome, tipo, domínio)` é o nó de ponto que o lê numa regra.
- `set.setPosition` (malha) e `set.setPointsPosition`: a posição e o deslocamento por regras de vetor, com seleção.
- `set.displace` passou a carregar os atributos do vértice antes da regra da altura.

**Como a regra lê um atributo** (diferente do plano): cada atributo é uma variável do programa; o programa do nó chama
um carregador — gerado do layout do grafo — que copia o registro do elemento para as variáveis antes de avaliar a regra.
Os programas dos nós que já existiam só ganharam essa chamada; o mesmo nó de leitura servirá ao material, com as
variáveis carregadas dos interpoladores.

**Decidido**

- A seleção e o verdadeiro ou falso valem 1,0 ou 0,0 nas regras (verdadeiro acima de 0,5), como os nós de condição que
  o grafo de material já tem; o atributo é guardado como inteiro.

**Conferido**

- 399 testes de `src/elements/nodes` e `src/scene/graph` passam (36 novos).
- Smoke `geometryGraph`, na GPU: `atributo` (erro 4·10⁻⁸ por ponto e 7·10⁻⁸ por face) e `campo` (9·10⁻⁸; os 128 não
  selecionados de 256 exatamente onde estavam). `nodeGraphs` parte b segue passando. Memória presa igual antes e depois
  (1,7 GB).

**Falta da fase B**: converter atributo entre domínios; a seleção no `set.displace`; a referência dos nós de atributo na
CPU como módulo (hoje a conta está no smoke); a contagem de buffers por estágio no pior nó (M5).
