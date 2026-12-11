# Pontos de controle da 046

## 2026-12-11 — fases 1 e A: a cena de colisão

**Feito**

- `CollisionScene` (singleton de cena) guarda uma vez os dados derivados dos colisores: os mapas de dono, as
  superfícies físicas, a lista dos grandes e as contagens. `CollisionSceneFlow` o refaz por evento, antes de quem o lê
  (a ordem sai da escrita declarada no slot).
- Os dez estágios (SPH, PBF, MPM, FEM, XPBD, rígido, emissor, secundárias, campo dos fluidos, consultas) declaram
  `slot.singleton(CollisionScene.schema)` e não ligam mais nada à mão. `ColliderSet` saiu.
- Os pools dos registros chegam por um resolvedor nomeado (`CollisionPoolResolver`): o pool, ou o buffer mínimo que a
  cena de colisão guarda para a cena sem aquele pool. É o mecanismo de resolvedores que já existia.
- Antes: 165 buffers em 11 instâncias. Depois: 15 buffers num Resource.

**Desvios do plano**

- O plano dizia `{ pool }` para os registros. Com `{ pool }` o pipeline espera enquanto o pool não existe, e a cena
  sem caixas pararia os fluidos. Ficou o resolvedor nomeado com o buffer mínimo.
- As funções de forma do rígido não saíram nesta fase (T012 reescrita): o rígido conta no referencial do bloco do
  corpo e liga os corpos para escrita; o módulo de hoje conta no da âncora e os liga para leitura. O módulo comum sem
  recursos é a T040 (fase D).
- T002: não medi o tempo da partida; as fases A e B não mudam o trabalho na GPU. A medida fica na T035.

**Achados**

- A ordem do quadro tinha uma dependência falsa: o estágio das consultas constava como escritor do `Transform` mesmo
  sem personagem na cena, porque a posse de escrita era procurada em todos os conjuntos de entidades do estágio e o
  conjunto dos colisores tinha `Transform`. Sem esse conjunto, a dependência some (referência regravada).
- A âncora das partículas nas contagens só era reescrita quando um colisor mudava. Agora o envio do
  `ParticlePhysics` também refaz.
- A dívida de CPU por quadro caiu em nove estágios (a tabela acompanha).

**Conferido**

- Testes de unidade: 2 671 passam. Smokes, com as mesmas referências: `contactSet`, `rigidContacts`, `rigidShapes`,
  `joints`, `coupling`, `meshCollider`, `spatialQueries`, `fluidBehavior`, `trajectories`, `particles`,
  `softSurface`, `femElastic`, `energy`, `softEnergy`.

**Próximo**: fase B (uma grade de pontos).
