// A imagem do gás (spec 047, T062): a grade do `FogVolume` do volume escrita pelo estado do passo — em cada nó dela (os
// nós cobrem a caixa de ponta a ponta), a densidade e a temperatura do gás ali (a amostra trilinear) e a cor branca. A
// temperatura é a da fumaça: o calor (densidade × kelvins) dividido pela densidade, mais a ambiente — a absoluta, que
// a emissão por célula lê (o corpo negro); onde não há fumaça, a ambiente. A névoa desenha o resto: a luz da cena, a
// sombra e os feixes.
// Requer: WORKGROUP_SIZE, gas, gas_common, a amostra `_gas`, gas_fog_grid.

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_fog_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let n = gas.fog.xyz;
    if (i >= n.x * n.y * n.z) { return; }
    let node = vec3u(i % n.x, (i / n.x) % n.y, i / (n.x * n.y));
    let g = vec3f(node) / vec3f(n - vec3u(1u)) * vec3f(gas.size.xyz);
    let scalars = gas_scalars_gas(g);
    let words = gas.fog.w;
    gas_fog_grid[i * words] = max(scalars.x, 0.0);
    if (words >= 5u) {
        var kelvin = gas.lift.w;
        if (scalars.x > 1.0e-5) { kelvin += max(scalars.y / scalars.x, -gas.lift.w); }
        gas_fog_grid[i * words + 1u] = kelvin;
        gas_fog_grid[i * words + 2u] = 1.0;
        gas_fog_grid[i * words + 3u] = 1.0;
        gas_fog_grid[i * words + 4u] = 1.0;
    }
}
