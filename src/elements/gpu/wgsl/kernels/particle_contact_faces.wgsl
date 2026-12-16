// As faces dos corpos moles no contato entre solvers (C11): cada triângulo da superfície (o pool das faces do solver
// dele) procura, nas células da grade da lista comum que ele cobre, as partículas de outros pools a menos do raio delas
// mais a película do triângulo (a média dos raios dos nós pelo peso baricêntrico) — a superfície entre os nós, que as
// esferas deles só cobriam inflando o corpo. A partícula sai do triângulo pela normal com a restrição ponto-triângulo dos
// solvers de posição: ela anda wᵢ λ e cada nó, −bₖ wₖ λ (λ = a sobreposição / (wᵢ + Σ bₖ² wₖ)); a velocidade de
// aproximação, o mesmo com o impulso. As partes dos dois lados se somam por átomos em ponto fixo (`contact_face_delta`),
// e a devolução tira a média. O lado é o do começo do movimento, como no par entre partículas. Na face de um pano
// permeável (C21), o fluido vaza na velocidade de Darcy (k p): sorteada, a partícula passa ao outro lado.
// E a pressão do fluido na superfície (C34): o corpo mole como a fronteira sólida do SPH (Akinci et al. 2012, com a
// pressão espelhada), a força na partícula de fluido j é 2 pⱼ Vⱼ ∇B, e o gradiente do volume do núcleo dentro do
// sólido é a integral do núcleo sobre a superfície dele (−B′(d) = ∫ W dA): somada face a face (a quadratura de 7 pontos
// de Strang e Fix sobre cada triângulo), sem contar duas vezes onde as faces se encontram. Os nós recebem a força oposta
// pelo peso baricêntrico de cada ponto. Sem ela, o contato só segurava a sobreposição: o fluido escorria debaixo do
// corpo, e o cubo elástico leve afundava. As forças se somam (não entram na média).
// Requer: `contact_faces` (onde os nós ficam na lista e o pool deles), `contact_face_pool`, `contact_ranges`,
// `contact_round`, `contact_proxies`, `contact_state`, `contact_pressure` (o termo de pressão e o volume), a grade
// (`contact_cell_*`), `contact_face_delta`; spatial_hash; sph_kernels; triangle_closest; time; CONTACT_FACE_FIXED;
// CONTACT_FACE_WORDS; `contact_kind_of` (`particle_contact_kinds.wgsl`).

// Células por eixo que uma face percorre, no máximo (a face maior que isso só acha as partículas perto do começo dela).
const CONTACT_FACE_CELLS: i32 = 4;
// Partículas percorridas por balde, no máximo.
const CONTACT_FACE_WALK: u32 = 256u;

// O ponto `k` da quadratura de 7 pontos de Strang e Fix num triângulo (grau 5): as coordenadas baricêntricas e o peso.
fn contact_face_quadrature(k: u32) -> vec4f {
    let a1 = 0.0597158717;
    let b1 = 0.4701420641;
    let a2 = 0.7974269853;
    let b2 = 0.1012865073;
    let w1 = 0.1323941527;
    let w2 = 0.1259391805;
    switch (k) {
        case 0u: { return vec4f(1.0 / 3.0, 1.0 / 3.0, 1.0 / 3.0, 0.225); }
        case 1u: { return vec4f(a1, b1, b1, w1); }
        case 2u: { return vec4f(b1, a1, b1, w1); }
        case 3u: { return vec4f(b1, b1, a1, w1); }
        case 4u: { return vec4f(a2, b2, b2, w2); }
        case 5u: { return vec4f(b2, a2, b2, w2); }
        default: { return vec4f(b2, b2, a2, w2); }
    }
}

// Soma o impulso da pressão `dv` no item `n` (em ponto fixo; sem contar par: a força se soma).
fn contact_face_force(n: u32, dv: vec3f) {
    let q = vec3i(clamp(dv * CONTACT_FACE_FIXED, vec3f(-2.0e9), vec3f(2.0e9)));
    atomicAdd(&contact_face_delta[CONTACT_FACE_WORDS * n + 8u], q.x);
    atomicAdd(&contact_face_delta[CONTACT_FACE_WORDS * n + 9u], q.y);
    atomicAdd(&contact_face_delta[CONTACT_FACE_WORDS * n + 10u], q.z);
}

// Soma a parte `dx`, `dv` do item `n` da lista (em ponto fixo) e conta o par.
fn contact_face_push(n: u32, dx: vec3f, dv: vec3f) {
    let qx = vec3i(clamp(dx * CONTACT_FACE_FIXED, vec3f(-2.0e9), vec3f(2.0e9)));
    let qv = vec3i(clamp(dv * CONTACT_FACE_FIXED, vec3f(-2.0e9), vec3f(2.0e9)));
    let b = CONTACT_FACE_WORDS * n;
    atomicAdd(&contact_face_delta[b], qx.x);
    atomicAdd(&contact_face_delta[b + 1u], qx.y);
    atomicAdd(&contact_face_delta[b + 2u], qx.z);
    atomicAdd(&contact_face_delta[b + 3u], 1);
    atomicAdd(&contact_face_delta[b + 4u], qv.x);
    atomicAdd(&contact_face_delta[b + 5u], qv.y);
    atomicAdd(&contact_face_delta[b + 6u], qv.z);
}


@compute @workgroup_size(WORKGROUP_SIZE)
fn particle_contact_faces_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let f = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (f >= contact_faces.count) { return; }
    let face = contact_face_pool[f];
    let ia = contact_faces.nodes + face.a;
    let ib = contact_faces.nodes + face.b;
    let ic = contact_faces.nodes + face.c;
    let na = contact_proxies[ia];
    let nb = contact_proxies[ib];
    let nc = contact_proxies[ic];
    // Um nó fora do contato (o corpo retirado): a face também.
    if (na.w < 0.0 || nb.w < 0.0 || nc.w < 0.0) { return; }
    let wn = vec3f(contact_state[ia].w, contact_state[ib].w, contact_state[ic].w);
    let va = contact_state[ia].xyz;
    let vb = contact_state[ib].xyz;
    let vc = contact_state[ic].xyz;
    let frame_dt = max(f32(max(time.steps, 1u)) * time.stepDt, 1e-6);
    let moved_dt = select(frame_dt, frame_dt / f32(max(contact_round.slots, 1u)), contact_round.interleaved != 0u);
    var normal = cross(nb.xyz - na.xyz, nc.xyz - na.xyz);
    normal = select(vec3f(0.0, 1.0, 0.0), normalize(normal), dot(normal, normal) > 1e-20);
    // As células que a face cobre, com o alcance da maior partícula (meia célula) e da película, e o do núcleo da
    // pressão (2h).
    let size = contact_ranges.cell_size;
    let h = contact_ranges.pressure_h;
    let reach = max(0.5 * size + max(na.w, max(nb.w, nc.w)), 2.0 * h);
    let area = 0.5 * length(cross(nb.xyz - na.xyz, nc.xyz - na.xyz));
    let dt_round = frame_dt / f32(max(contact_round.slots, 1u));
    let lo = sh_cell(min(na.xyz, min(nb.xyz, nc.xyz)) - vec3f(reach), size);
    let hi = min(sh_cell(max(na.xyz, max(nb.xyz, nc.xyz)) + vec3f(reach), size), lo + vec3i(CONTACT_FACE_CELLS - 1));
    for (var z = lo.z; z <= hi.z; z++) {
        for (var y = lo.y; y <= hi.y; y++) {
            for (var x = lo.x; x <= hi.x; x++) {
                let cell = vec3i(x, y, z);
                let bucket = sh_hash(cell, contact_ranges.table_mask);
                let start = contact_cell_start[bucket];
                let count = min(contact_cell_count[bucket], CONTACT_FACE_WALK);
                for (var k = 0u; k < count; k++) {
                    let j = contact_cell_items[start + k];
                    let pj = contact_proxies[j];
                    if (pj.w < 0.0 || any(sh_cell(pj.xyz, size) != cell)) { continue; }
                    if (contact_kind_of(j) == contact_faces.kind) { continue; }
                    let wj = contact_state[j].w;
                    let pressure = contact_pressure[j];
                    // A pressão do fluido na face (C34): 2 pⱼ Vⱼ n ∫ W dA, com pⱼ Vⱼ = q / V.
                    if (pressure.x > 0.0 && pressure.y > 0.0 && area > 0.0) {
                        var weights = vec3f(0.0);
                        var flux = 0.0;
                        for (var k = 0u; k < 7u; k++) {
                            let q = contact_face_quadrature(k);
                            let y = q.x * na.xyz + q.y * nb.xyz + q.z * nc.xyz;
                            let w = q.w * W_cubic(length(pj.xyz - y), h);
                            flux += w;
                            weights += w * q.xyz;
                        }
                        if (flux > 0.0) {
                            let side = select(-normal, normal, dot(pj.xyz - (na.xyz + nb.xyz + nc.xyz) / 3.0, normal) >= 0.0);
                            let force = 2.0 * pressure.x / pressure.y * area * flux * side;
                            contact_face_force(j, force * wj * dt_round);
                            let share = weights / flux;
                            contact_face_force(ia, -force * share.x * wn.x * dt_round);
                            contact_face_force(ib, -force * share.y * wn.y * dt_round);
                            contact_face_force(ic, -force * share.z * wn.z * dt_round);
                        }
                    }
                    let hit = triangle_closest(pj.xyz, na.xyz, nb.xyz, nc.xyz);
                    let touch = pj.w + dot(hit.bary, vec3f(na.w, nb.w, nc.w));
                    let d = pj.xyz - hit.point;
                    let dist = length(d);
                    if (dist >= touch) { continue; }
                    let vj = contact_state[j].xyz;
                    let vf = hit.bary.x * va + hit.bary.y * vb + hit.bary.z * vc;
                    // O lado do começo do movimento: a partícula sobre o plano sai pelo lado de que veio.
                    let before = d - (vj - vf) * moved_dt;
                    var n = select(-normal, normal, dot(before, normal) >= 0.0);
                    if (dist > 1e-6 && dot(before, d) > 0.0) { n = d / dist; }
                    let overlap = touch - dot(d, n);
                    let wf = dot(hit.bary * hit.bary, wn);
                    if (overlap <= 0.0 || wj + wf <= 0.0) { continue; }
                    // O pano permeável (C21): a permeância da face (a dos nós pelo peso baricêntrico) e a pressão do
                    // fluido dão a velocidade de Darcy, k p; sorteada (o mesmo sorteio do par entre partículas, que
                    // todas as faces em volta tiram igual), a partícula passa ao outro lado — senão, o contato a segura.
                    let k = dot(hit.bary, vec3f(
                        contact_pressure[ia].z, contact_pressure[ib].z, contact_pressure[ic].z,
                    ));
                    if (k > 0.0 && pressure.x >= 0.0 && pressure.y > 0.0) {
                        let rate = k * pressure.x / (pressure.y * pressure.y) / (2.0 * pj.w);
                        if (contact_leak_chance(j, pj.xyz) < rate * dt_round) {
                            contact_face_push(j, -n * (dot(d, n) + touch), vec3f(0.0));
                            continue;
                        }
                    }
                    let lambda = overlap / (wj + wf);
                    let impulse = max(-dot(vj - vf, n), 0.0) / (wj + wf);
                    contact_face_push(j, wj * lambda * n, wj * impulse * n);
                    let back = -hit.bary * wn;
                    contact_face_push(ia, back.x * lambda * n, back.x * impulse * n);
                    contact_face_push(ib, back.y * lambda * n, back.y * impulse * n);
                    contact_face_push(ic, back.z * lambda * n, back.z * impulse * n);
                }
            }
        }
    }
}
