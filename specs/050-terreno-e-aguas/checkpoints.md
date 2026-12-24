# Pontos de controle: terreno procedural e águas em grande escala (050)

## 2026-12-24 — Spec, pesquisa, plano e tarefas

- **Feito**: `spec.md` (8 histórias, FR-001 a FR-047, SC-001 a SC-017), `research.md`, `plan.md` (fases A a L),
  `data-model.md`, `contracts/terreno-e-aguas.md`, `quickstart.md`, `tasks.md` (T001 a T109).
- **Lido**: as referências (por agente, com a marca do que abriu e do que veio de segunda mão) e os pontos de integração
  no código.
- **Medido** (M4 Max, 1280 × 720): a água cobrindo a tela custa 37 ms por quadro contra 10 ms da cena seca no perfil
  baixo (58 ms no alto); metade do acréscimo são as cáusticas, a outra metade é custo fixo por pixel da refração. O
  reajuste de 1 milhão de triângulos de topologia fixa nos raios custa 0,87 ms por quadro.
- **Decidido**: o relevo é dado em páginas por níveis, gerado pelo Grafo de Geometria; a malha do terreno e a do mar são
  malhas de grafo em anéis de contagem fixa (entram nos raios por reajuste); a onda na costa, os lagos e os rios perto
  da vista são águas rasas; a região de partículas é o domínio que existe, aberto e do tamanho do mundo, com a âncora
  acompanhando a vista.
- **Aval do usuário** (2026-12-24, "Ok"): as peças novas e as medidas. Das quatro relatadas, duas saíram depois da M2 —
  a primitiva campo de altura nos raios e a extensão da malha adaptativa; ficam o campo em grade no grafo (P1) e a
  âncora das partículas (P4).
- **Decisões minhas, sem pergunta**: uma spec só; domínio de 16 km; relevo por altura, sem cavernas; a região de
  partículas com os solvers que existem.
- **Risco aberto**: o SC-013 (a costa sem contato dentro do quadro de 60 Hz) não fecha com a óptica como está; a fase E
  trata disso.
- **A seguir**: fase A (o campo em grade no grafo).

## 2026-12-24 — Fase A: o campo em grade no Grafo de Geometria

- **Feito**: o domínio `cell` no layout de atributos; o tipo de conjunto `CELLS` (as células e o registro da grade);
  `nodes.set.cells`; a regra por célula pelo nó que já guarda atributos (`storeAttribute(…, 'cell', 'cells')`);
  `cellNeighbor` (a leitura da vizinha, com a borda repetida); a repetição (`cellsRepeatBegin`/`cellsRepeatEnd`, com
  teto de voltas por quadro); a ordem de gravação do plano com trechos repetidos (`scheduleOf`); a referência em
  precisão dupla; a serialização; o guia.
- **Como ficou**: nenhum nó novo para a regra — a célula é mais um domínio de atributo. A leitura da vizinha é um ponto
  vinculável por atributo, trocado no programa do nó pela leitura do buffer de entrada do layout (o nó lê um buffer e
  grava em outro, então todas as células veem o mesmo estado). A repetição é do plano do grafo: o nó que fecha diz as
  voltas e leva o resultado de cada uma ao buffer do nó que abre.
- **Medido**: caso `grade` — 33 × 33 células, a média com as quatro vizinhas 50 vezes: erro 7,35·10⁻⁶ contra a
  referência; com teto de 7 voltas por quadro, o mesmo resultado, em 8 quadros. Casos `atributo` e `consulta` do grafo
  seguem passando (a gravação do grafo mudou). 3 164 testes de unidade.
- **Decidido**: a repetição tem número fixo de voltas (sem "até convergir"): nenhum requisito pede, e os algoritmos da
  fase C têm número de passadas conhecido. Repetição dentro de repetição é recusada na montagem.
- **Mudou de lugar**: a saída em páginas (T008) é feita com as páginas do relevo (T014), de que depende.
- **A seguir**: fase B (o relevo): o Resource `Terrain`, as páginas por níveis, a malha em anéis.
