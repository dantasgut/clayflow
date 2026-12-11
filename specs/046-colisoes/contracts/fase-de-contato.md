# Contrato: a fase de contato

## Para quem escreve um solver

Slots a declarar:

- `collision`: `slot.singleton(CollisionScene.schema)` — as formas e a fase larga.
- `bodies`: o pool do solver.

Módulos WGSL a requerer:

```wgsl
struct Contact { point: vec3f, depth: f32, normal: vec3f, feature: u32, a: u32, b: u32 }

// Partículas e pontos: as formas perto de `p` (até o orçamento) e o contato com cada uma.
fn collision_near_begin(p: vec3f, reach: f32) -> CollisionCursor
fn collision_near_next(cursor: ptr<function, CollisionCursor>) -> bool
fn collision_contact_at(cursor: CollisionCursor, p: vec3f, radius: f32) -> Contact

// Movimento no passo: o primeiro contato ao longo do segmento.
fn collision_sweep(start: vec3f, end: vec3f, radius: f32) -> CollisionSweep

// Leitura do participante: velocidade do ponto, se ele se move, o material.
fn collision_owner_velocity(shape: u32, p: vec3f) -> vec3f
fn collision_material(shape: u32) -> u32
```

Solver de corpos com formas (o rígido): inclui na sua lista os programas `collision_pairs_*` e `collision_narrow_*`
e lê `Contact` pelo slot `contacts`.

O solver decide a resposta. Nenhuma função deste contrato altera posição ou velocidade.

## Estabilizadores (módulos opcionais, para o solver que resolve contato)

- `contact_persist`: a chave (par, feição), ler e gravar o impulso e as âncoras.
- `contact_anchor`: a deriva tangencial contra a âncora.
- `island_*`: rótulos, sono e despertar.
- a ordem por cores: o `GraphColorer` sobre o grafo do solver.

## Para o autor

Nada muda nos colisores de hoje. Formas novas pelos colisores novos. `layer` e `mask` filtram pares.
