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
