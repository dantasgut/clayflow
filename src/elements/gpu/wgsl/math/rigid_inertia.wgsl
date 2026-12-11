// A inércia de um corpo rígido no mundo. O corpo guarda o inverso do tensor de inércia como uma diagonal (`I_inv`) nos
// eixos principais dele, e a rotação desses eixos no referencial do corpo (`inertia_axes`: a parte vetorial do
// quatérnio; a parte real é a positiva que o normaliza — zero = os eixos do corpo). No mundo, o inverso do tensor é
// R · diag(I_inv) · Rᵀ, com R a rotação do corpo composta com a dos eixos.
// Requer: `quat`.

// Os eixos principais de inércia no mundo: a rotação do corpo composta com a dos eixos.
fn rigid_inertia_frame(rot: vec4f, axes: vec3f) -> vec4f {
    return quat_mul(rot, vec4f(axes, sqrt(max(1.0 - dot(axes, axes), 0.0))));
}

// O inverso do tensor de inércia (a diagonal `inertia_inv` nos eixos `frame`) aplicado ao vetor `t` do mundo.
fn rigid_inertia_apply(frame: vec4f, inertia_inv: vec3f, t: vec3f) -> vec3f {
    return quat_rotate_vec(frame, inertia_inv * quat_rotate_vec_inv(frame, t));
}

// tᵀ · I⁻¹ · t: a resposta angular do corpo ao longo de `t` (o termo angular da massa generalizada).
fn rigid_inertia_response(frame: vec4f, inertia_inv: vec3f, t: vec3f) -> f32 {
    let local = quat_rotate_vec_inv(frame, t);
    return dot(local * inertia_inv, local);
}

// O inverso do tensor de inércia no mundo, como matriz.
fn rigid_inertia_matrix(frame: vec4f, inertia_inv: vec3f) -> mat3x3f {
    return mat3x3f(
        rigid_inertia_apply(frame, inertia_inv, vec3f(1.0, 0.0, 0.0)),
        rigid_inertia_apply(frame, inertia_inv, vec3f(0.0, 1.0, 0.0)),
        rigid_inertia_apply(frame, inertia_inv, vec3f(0.0, 0.0, 1.0)),
    );
}
