// A grade do `FogVolume` pelas somas do depósito das partículas (spec 047, T049; `particle_deposit.wgsl`, de onde vêm as
// palavras de `pd_body` e as constantes): uma invocação por nó. A densidade relativa do nó é a soma dos pesos vezes a
// quantidade por partícula, dividida pelo volume do nó (o das faces da caixa é a metade, o das arestas um quarto, o dos
// cantos um oitavo): a integral da densidade interpolada na caixa é a quantidade das partículas depositadas. A
// temperatura e a cor são as médias pelo peso; no nó vazio, 0 K e branco. As somas são zeradas aqui (a leitura troca o
// valor por zero): o depósito do quadro seguinte começa do nada.
// Requer: pd_body, pd_sums, pd_grid, fixed_point; as constantes e os acessores de `particle_deposit.wgsl`.

@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_deposit_resolve_main(@builtin(global_invocation_id) id: vec3u) {
    let n = pd_size();
    let node = id.x;
    if (node >= n.x * n.y * n.z) { return; }
    let c = vec3u(node % n.x, (node / n.x) % n.y, node / (n.x * n.y));
    let at = node * PD_SUMS;
    let weight = fixed_to_f32(atomicExchange(&pd_sums[at], 0), PD_SCALE);
    let kelvin = fixed_to_f32(atomicExchange(&pd_sums[at + 1u], 0), PD_SCALE);
    let color = vec3f(fixed_to_f32(atomicExchange(&pd_sums[at + 2u], 0), PD_SCALE),
        fixed_to_f32(atomicExchange(&pd_sums[at + 3u], 0), PD_SCALE),
        fixed_to_f32(atomicExchange(&pd_sums[at + 4u], 0), PD_SCALE));
    // O volume do nó: o passo da grade por eixo, a metade nos nós das faces.
    let step = 2.0 * pd_vec3(PD_EXTENT) / vec3f(n - vec3u(1u));
    let part = select(vec3f(1.0), vec3f(0.5), (c == vec3u(0u)) | (c == n - vec3u(1u)));
    let volume = step.x * step.y * step.z * part.x * part.y * part.z;
    let words = pd_body[PD_WORDS];
    let g = node * words;
    pd_grid[g] = weight * pd_f32(PD_AMOUNT) / volume;
    if (words < 5u) { return; }
    let fields = pd_body[PD_FIELDS];
    let filled = weight > 0.0;
    if ((fields & PD_FIELD_TEMPERATURE) != 0u) {
        pd_grid[g + 1u] = select(0.0, kelvin / weight * PD_KELVIN_UNIT, filled);
    }
    if ((fields & PD_FIELD_COLOR) != 0u) {
        let rgb = select(vec3f(1.0), color / weight, filled);
        pd_grid[g + 2u] = rgb.r;
        pd_grid[g + 3u] = rgb.g;
        pd_grid[g + 4u] = rgb.b;
    }
}
