// A luz das fontes pelas folhas que ela atravessa em linha reta (spec 050; o ponto `light_transmission`): a malha de
// água ampla (o mar, o rio, o lago — a função `material` com `straightLight`) não projeta sombra, e o ponto do outro
// lado recebe a luz com a perda da travessia — 1 − Fresnel exato na interface, pelo ângulo da luz com a normal da
// malha no cruzamento e pelo índice do meio, e Beer–Lambert pelo caminho no meio, do cruzamento ao ponto. Em linha reta,
// como a luz pela água de partículas (`field_light_through`): o desvio na interface (o foco) é o das cáusticas, que
// corrigem esta parcela onde há fótons (`caustics_straight`). Um raio do ponto à fonte só contra as instâncias com a
// marca `RAY_INSTANCE_LIGHT_THROUGH` (o cruzamento mais perto do ponto); o meio (a extinção por metro e o índice) é o
// que a instância guarda. Vale para o desenho e para os acertos dos raios: os dois leem `light_transmission`.
// Requer: NONE, ray_scene, ray_bvh_read, lights, light_incoming.

/**
 * O recuo da origem do raio ao longo dele (m): o ponto na própria folha (a interface vista pela refração) não a cruza.
 */
const RAY_LIGHT_THROUGH_START: f32 = 2.0e-3;

/** A fração da luz `light` que chega a `p` pelas folhas no caminho (1 sem folha no caminho; 1 sem a luz). */
fn ray_light_through(light: u32, p: vec3f) -> vec3f {
    if (light >= arrayLength(&lights) || ray_scene_sheets_counted) { return vec3f(1.0); }
    let source = lights[light];
    let to = light_incoming(source, p);
    let reach = min(to.dist, 1.0e6) - RAY_LIGHT_THROUGH_START;
    if (reach <= 0.0) { return vec3f(1.0); }
    let origin = p + to.l * RAY_LIGHT_THROUGH_START;
    ray_scene_only_marks = RAY_INSTANCE_LIGHT_THROUGH;
    let crossing = ray_scene_trace(origin, to.l, reach, false, NONE);
    ray_scene_only_marks = 0u;
    if (crossing.instance == NONE) { return vec3f(1.0); }
    let hit = ray_scene_resolve(crossing, origin, to.l);
    // O raio sai pela face de trás da folha: o ponto está do lado do meio, e a luz entra nele (do ar para a água).
    let inside = hit.face < 0.0;
    // O caminho no meio: do cruzamento ao ponto; com o ponto do lado do ar, do cruzamento à fonte (a luz local dentro
    // da água; a direcional vem de fora do meio).
    var path = hit.t + RAY_LIGHT_THROUGH_START;
    if (!inside) { path = select(0.0, max(to.dist - path, 0.0), source.kind != 0u); }
    return ray_scene_sheet_loss(hit.instance, abs(dot(hit.normal, to.l)), path, inside);
}
