// A grade de um campo de gás (spec 047, T061): em cada nó da grade do campo (os nós cobrem a caixa do gás de ponta a
// ponta; `vf_body`: o primeiro nó no pool, os nós e os nós por eixo), a velocidade e a densidade do gás ali — a amostra
// trilinear da fatia mais recente do estado —, gravadas no pool dos campos de gás (`gas_field_cells`, na arena da
// GPU), que a função do campo lê em todos os solvers. Uma invocação por nó.
// Requer: WORKGROUP_SIZE, gas, gas_common, a amostra `_gas`, vf_body, gas_field_cells.

@compute @workgroup_size(WORKGROUP_SIZE)
fn gas_field_copy_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let i = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (i >= vf_body[1]) { return; }
    let n = vec3u(vf_body[2], vf_body[3], vf_body[4]);
    let node = vec3u(i % n.x, (i / n.x) % n.y, i / (n.x * n.y));
    let g = vec3f(node) / vec3f(n - vec3u(1u)) * vec3f(gas.size.xyz);
    gas_field_cells[vf_body[0] + i] = GasFieldGrid(gas_velocity_gas(g), gas_scalars_gas(g).x);
}
