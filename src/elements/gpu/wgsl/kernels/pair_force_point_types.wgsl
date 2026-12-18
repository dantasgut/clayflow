// Tipos do ponto `pair_force` (spec 047, T077): os dois lados de um par — a espécie (o índice no domínio), a massa, a
// carga e a temperatura de cada partícula — e o que a interação devolve: a força em `a` (a de `b` é a oposta), a
// energia potencial do par e a taxa com que a temperatura de `a` muda por ele.
// Requer: nada.

struct PairSide {
    species: u32,
    mass: f32,
    charge: f32,
    temperature: f32,
}

struct PairResult {
    force: vec3f,
    energy: f32,
    heat: f32,
}
