// Spec 004 (R19) — correção posicional por corpo a partir da lista compactada de contatos do último substep.
// Paralelo por contato: soma nos dois corpos do contato a correção de penetração (acima da folga) ponderada pelo peso
// do contato (1 / contatos do par — o par corrige uma vez), no sentido da normal em A e no contrário em B, e conta o
// contato, em ponto fixo (atomics inteiros). O par aparece uma vez na lista (spec 046): cada corpo que se move recebe a
// correção inteira; o corpo parado é ignorado no commit. `body_correction` é zerado (Frame.clear) antes deste passe;
// `rb_lcp_commit` o lê.

@compute @workgroup_size(WORKGROUP_SIZE)
fn rb_contact_accumulate_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let ci = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (ci >= min(contact_counter[0], rb_params.max_contacts)) { return; }
    let i = contacts[ci].rb_idx;
    if (i >= rb_params.body_count) { return; }
    let j = contacts[ci].rb_idx_b;
    let paired = j != NONE && j < rb_params.body_count;
    atomicAdd(&body_correction[i].contacts, 1);
    if (paired) { atomicAdd(&body_correction[j].contacts, 1); }
    let actual_d = -collision_contacts[ci].depth; // a folga real (sem a previsão); negativa = penetração
    let slop = rb_params.penetration_slop;
    if (actual_d >= -slop) { return; }
    let c_raw = collision_contacts[ci].normal * (-(actual_d + slop) * 0.1 * contacts[ci].weight);
    let c = clamp(c_raw, vec3f(-RB_FIXED_LIMIT), vec3f(RB_FIXED_LIMIT));
    atomicAdd(&body_correction[i].c_x, fixed_from_f32(c.x, RB_FIXED_SCALE));
    atomicAdd(&body_correction[i].c_y, fixed_from_f32(c.y, RB_FIXED_SCALE));
    atomicAdd(&body_correction[i].c_z, fixed_from_f32(c.z, RB_FIXED_SCALE));
    if (paired) {
        atomicAdd(&body_correction[j].c_x, fixed_from_f32(-c.x, RB_FIXED_SCALE));
        atomicAdd(&body_correction[j].c_y, fixed_from_f32(-c.y, RB_FIXED_SCALE));
        atomicAdd(&body_correction[j].c_z, fixed_from_f32(-c.z, RB_FIXED_SCALE));
    }
}
