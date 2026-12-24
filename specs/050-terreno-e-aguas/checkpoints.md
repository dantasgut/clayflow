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
