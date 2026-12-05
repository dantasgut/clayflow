# Pontos de controle — spec 043

Histórico da implementação: ao fim de cada fase das tarefas e a cada mudança de rumo, uma entrada com o que foi feito,
medido, decidido e por quê, o que foi tentado e desfeito, e o que vem a seguir (FR-025).

## 2026-12-05 — a spec escrita

**Feito**

- O levantamento por leitura de como o quadro é ordenado hoje (`levantamento.md`): as seis fases, as prioridades dos 47
  estágios, a segunda ordem do `framePrepare`, o que os estágios declaram e as dependências que só a ordem fixa
  sustenta.
- A spec (`spec.md`): oito histórias, 25 requisitos, 12 critérios de sucesso; a lista de conferência sem pendências.

**Decidido**

- A spec é o primeiro item da fila da infraestrutura do renderizador unificado (ROADMAP 5.4), antes da água em grande
  escala.
- A troca é da origem da ordem, não do que os estágios calculam: as imagens e as trajetórias dos testes ficam iguais
  (FR-023).
- O quadro anterior das transformações e da geometria entra aqui (o `MotionHistoryFlow` copia à mão, contra o
  Princípio VII); o resto do estágio temporal único fica para o item 3 da fila.
- O painel de cena do app fica para o item 3; daqui sai só o grafo que ele vai mostrar.

**Medido**

- Nada: só leitura.

**Não conferido no levantamento**

- Se a `RaySceneFlow` consulta as marcas `produced` dos emissores e das partículas secundárias, que são registrados
  depois dela.
- Se o Princípio VII tem exceção registrada para a cópia do `MotionHistoryFlow`.

**A seguir**

- O plano (`/speckit-plan`): como a direção entra nos slots e nos recursos sem ligação a mais, como o acesso não
  declarado é detectado, e a ordem de migração dos 47 estágios.

## 2026-12-05 — o plano

**Feito**

- `plan.md` (11 fases, cada uma com ponto de controle), `research.md` (as decisões R1–R14), `data-model.md`,
  `contracts/frame-graph.md` e `quickstart.md`. O `CLAUDE.md` aponta para o plano da 043.

**Decidido**

- A maior parte da declaração é derivada, não escrita: os recursos dos shaders de cada pipeline já dizem o dado e o
  acesso (R1). Os slots ganham direção para o que acontece fora dos shaders; `uses` cobre os acessos diretos.
- Dois escritores do mesmo dado declaram a sequência pelo dado (`after`), não por número (R4).
- A troca é feita com o grafo em paralelo à ordem antiga, comparando as duas, antes de mudar a gravação (R13).
- Desempate fixo entre estágios sem relação: o rótulo de fase, o `type`, o `bodyType` (R3).

**Em aberto, com saída prevista**

- Os alvos temporários só ganham a peça se a medida mostrar mais de 5 % da memória de alvos (R10).
- As vistas têm uma pesquisa e um ponto de controle antes de construir; se pedirem mudar o que os estágios calculam,
  saem para spec própria (R11).
- O canal temporal para a geometria que não muda no quadro (R8).

**Medido**

- Nada ainda: a fase 1 guarda a ordem atual e as medidas de partida.

**A seguir**

- As tarefas (`/speckit-tasks`) e a fase 1.

## 2026-12-05 — as tarefas

**Feito**

- `tasks.md`: 65 tarefas nas 11 fases do plano, cada fase fechando com um ponto de controle.

**Decidido**

- A declaração dos 47 estágios é feita em seis grupos (a física, as transformações e a geometria, o céu e as nuvens, a
  sombra e a luz, o desenho e os alvos do quadro, a refração), com o diagnóstico do grafo em paralelo dizendo o que
  falta em cada um.
- As histórias 6 e 7 têm o critério de decisão escrito na tarefa: a peça dos alvos temporários só com mais de 5 % de
  ganho (T051); as vistas com um ponto de controle antes de construir (T055).

**A seguir**

- A fase 1: guardar a ordem atual dos estágios em fixture, listar os encaixes e medir o ponto de partida.
