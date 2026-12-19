// As ligações de ângulo como força (spec 047, T089): o potencial harmônico ½·k·(θ − θ₀)² no ângulo do vértice `j`, uma
// invocação por ligação, com um terço da energia em cada partícula. A ligação com partícula morta não age (T092).
// Requer: WORKGROUP_SIZE, pool_live, pair_particles, pair_angles, pair_angle_live, pair_alive, pair_min_image,
// pair_push.

@compute @workgroup_size(WORKGROUP_SIZE)
fn angle_force_main(@builtin(global_invocation_id) gid3: vec3u, @builtin(num_workgroups) nwg: vec3u) {
    let c = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (c >= arrayLength(&pair_angles) || !pool_live(pair_angle_live[c >> 5u], c)) { return; }
    let angle = pair_angles[c];
    if (!pair_alive(angle.i) || !pair_alive(angle.j) || !pair_alive(angle.k)) { return; }
    let vertex = pair_particles[angle.j].pos.xyz;
    let u = pair_min_image(pair_particles[angle.i].pos.xyz - vertex);
    let v = pair_min_image(pair_particles[angle.k].pos.xyz - vertex);
    let lu = length(u);
    let lv = length(v);
    if (lu <= 0.0 || lv <= 0.0) { return; }
    let nu = u / lu;
    let nv = v / lv;
    let cosine = clamp(dot(nu, nv), -1.0, 1.0);
    let theta = acos(cosine);
    // O seno perto de zero (as três em linha): a força fica limitada.
    let sine = max(sqrt(1.0 - cosine * cosine), 1e-6);
    let gain = angle.stiffness * (theta - angle.rest) / sine;
    let fi = gain * (nv - cosine * nu) / lu;
    let fk = gain * (nu - cosine * nv) / lv;
    let energy = angle.stiffness * (theta - angle.rest) * (theta - angle.rest) / 6.0;
    pair_push(angle.i, fi, energy);
    pair_push(angle.j, -fi - fk, energy);
    pair_push(angle.k, fk, energy);
}
