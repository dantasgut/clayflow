// Função pronta do ponto `emit` (spec 009): as formas do emissor — ponto (posição e velocidade fixas), esfera
// (superfície do raio, velocidade radial), cone (do vértice, dentro do meio-ângulo em torno da direção) e caixa (um
// ponto sorteado por igual dentro dela, a velocidade fixa; spec 047, T022). Uma
// `EmitFunction` toma o lugar deste módulo com a mesma assinatura:
//   fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle
// `i` é o índice global da partícula no emissor (0, 1, 2… na ordem de criação), `time` o tempo simulado do passo. O
// carregador `emit_fn_params(slot)` lê o registro tipado da função no pool da forma dela (spec 031); a pronta não tem.
// Requer: struct EmitterParams; emit_point_types; o recurso `emit_params`.

struct EmitFnParams {
    _unused: u32,
}

fn emit_fn_params(slot: u32) -> EmitFnParams {
    return EmitFnParams(0u);
}

fn emit_fn(i: u32, time: f32, seed: u32, data: EmitFnParams) -> EmittedParticle {
    var p: EmittedParticle;
    p.life = emit_params.lifetime;
    p.color = vec4f(1.0);
    let a = emit_params.shape_a.xyz;
    let b = emit_params.shape_b.xyz;
    let s = emit_params.shape_s;
    switch emit_params.shape_kind {
        // Esfera: a = centro, s.x = raio, s.y = velocidade radial.
        case 1u: {
            let d = sample_sphere(vec2f(emit_rand(i, seed, 0u), emit_rand(i, seed, 1u))).xzy;
            p.position = a + d * s.x;
            p.velocity = d * s.y;
        }
        // Cone: a = vértice, b = direção, s.x = meio-ângulo (rad), s.y = velocidade.
        case 2u: {
            let l = sample_cone(vec2f(emit_rand(i, seed, 0u), emit_rand(i, seed, 1u)), cos(s.x));
            let w = normalize(b);
            let e = basis_cross(w, select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(w.x) > 0.9));
            p.position = a;
            p.velocity = (e[0] * l.x + e[1] * l.y + w * l.z) * s.y;
        }
        // Caixa: a = centro, b = meia-extensão, c = velocidade.
        case 3u: {
            let u = vec3f(emit_rand(i, seed, 0u), emit_rand(i, seed, 1u), emit_rand(i, seed, 2u));
            p.position = a + (2.0 * u - 1.0) * b;
            p.velocity = emit_params.shape_c.xyz;
        }
        // Subemissor, malha, saída de fluido e volume (spec 047): o ponto e a velocidade vêm da origem, da malha, da
        // saída e do volume.
        case 5u, 6u, 7u, 8u: {
            p.position = vec3f(0.0);
            p.velocity = vec3f(0.0);
        }
        // Evento (spec 047, T025): o espalhamento numa direção sorteada, s.x = a velocidade dele; o ponto e a velocidade
        // herdada vêm do evento (`emit_spawn.wgsl`).
        case 4u: {
            p.position = vec3f(0.0);
            p.velocity = sample_sphere(vec2f(emit_rand(i, seed, 0u), emit_rand(i, seed, 1u))).xzy * s.x;
        }
        // Ponto: a = posição, b = velocidade.
        default: {
            p.position = a;
            p.velocity = b;
        }
    }
    return p;
}
