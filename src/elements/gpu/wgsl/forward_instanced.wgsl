// Desenho forward das cópias de um grafo de geometria (spec 049, US3): o mesmo vértice do `forward.wgsl`, para uma peça
// instanciada. A instância i (`instance_index`, de 0 à quantidade escrita na GPU no registro de desenho) é a matriz
// `instance_worlds[base + i]` — a cópia no referencial da entidade dona do grafo —, composta com a matriz de mundo da
// peça (o `Transform` dela, igual ao da entidade dona). O fragmento é o do forward (`fs_main`, `fs_motion`).
// Requer: forward, instance_worlds, forward_instance_piece.

@vertex
fn vs_instanced(
    in: VsIn,
    @builtin(instance_index) instance: u32,
) -> VsOut {
    var out: VsOut;
    let r = renderables[forward_instance_piece.renderable];
    let w = worlds[r.transformSlot];
    let copy = instance_worlds[forward_instance_piece.base + instance];
    let cam = cameras[active_camera.slot];
    let model = world_relative(w.world, w.block, cam.block, cam.origin.xyz) * copy.world;
    let world = model * vec4<f32>(in.position, 1.0);
    out.clip_position = camera_clip(active_camera.slot, world);
    out.world_position = world.xyz;
    out.object_position = in.position;
    out.world_normal = w.normal * copy.normal * in.normal;
    out.material_slot = r.materialSlot;
    out.uv = in.uv;
    out.fn_slot = r.fnSlot;
    out.origin = model[3].xyz;
    out.motion_current = cam.unjitteredViewProjection * world;
    // A cópia é estática: o quadro anterior leva só a matriz de mundo da peça de antes.
    let pw = previous_worlds[r.transformSlot];
    let previous_model = world_relative(pw.world, pw.block, cam.block, cam.origin.xyz) * copy.world;
    out.motion_previous = cam.previousViewProjection * (previous_model * vec4<f32>(in.previous_position, 1.0));
    return out;
}
