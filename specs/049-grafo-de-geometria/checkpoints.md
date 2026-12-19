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
