// O portão das emissões das cáusticas (spec 034, Opção B3; spec 042: nada na CPU por quadro): uma emissão a cada
// `interval` quadros do relógio da cena — nos outros o hash guarda a média móvel. A decisão é da GPU: este kernel, de
// uma invocação, grava os argumentos de despacho de todos os passes do estágio (zero grupos fora do quadro da emissão),
// e a CPU grava sempre os mesmos comandos, por despacho indireto.
//
// Os registros (quatro palavras cada; o despacho nas três primeiras, dividido em x/y como o despacho linear da C2):
//   0: o passo de grade da onda dos acertos; 1: um grupo; 2: uma invocação por instância da estrutura de raios;
//   3: uma por fóton; 4: uma por vaga da fila; 5: uma por balde do hash; 6: o zeramento das contagens da onda.
// Requer: WORKGROUP_SIZE, time, caustics_gate_params, caustics_gate.

// Os grupos de um despacho linear de `invocations` invocações no registro `record` (nenhum com o portão fechado).
fn caustics_gate_put(record: u32, invocations: u32, open: bool) {
    let at = record * 4u;
    let groups = select(0u, (invocations + WORKGROUP_SIZE - 1u) / WORKGROUP_SIZE, open);
    let x = min(groups, caustics_gate_params.head.y);
    caustics_gate[at] = x;
    caustics_gate[at + 1u] = select(0u, (groups + x - 1u) / max(x, 1u), groups > 0u);
    caustics_gate[at + 2u] = select(0u, 1u, groups > 0u);
    caustics_gate[at + 3u] = 0u;
}

@compute @workgroup_size(1)
fn caustics_gate_main() {
    let interval = caustics_gate_params.head.x;
    let open = interval <= 1u || time.frame % interval == 0u;
    let counts = caustics_gate_params.counts;
    caustics_gate_put(0u, counts.x, open);
    caustics_gate_put(1u, 1u, open);
    caustics_gate_put(2u, counts.y, open);
    caustics_gate_put(3u, counts.z, open);
    caustics_gate_put(4u, counts.w, open);
    caustics_gate_put(5u, caustics_gate_params.head.z, open);
    caustics_gate_put(6u, caustics_gate_params.head.w, open);
}
