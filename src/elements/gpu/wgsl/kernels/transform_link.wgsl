// Um nível da hierarquia de Transform (spec 007, research R12): para cada elo do nível, a matriz de mundo do filho é a
// do pai — já composta neste quadro pelo nível anterior — composta com a local dele: world = world[pai] · T · R · S
// (e normal = normal[pai] · normal local). Filho com função `transform` (spec 009; bit 31 de `child`): a local é a que
// a função escreveu em `worlds` neste quadro, antes dos níveis.
// Requer: structs Transform, WorldTransform, TransformLink, TransformLevel; transform_local.

@compute @workgroup_size(WORKGROUP_SIZE)
fn transform_link_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    if (k >= level.count) { return; }
    let link = links[level.first + k];
    let child = link.child & 0x7fffffffu;
    var local: WorldTransform;
    if ((link.child & 0x80000000u) != 0u) {
        // A matriz da função é local ao bloco do Transform do filho: o deslocamento até o pai soma o bloco.
        local = worlds[child];
        local.world[3] = vec4f(local.world[3].xyz + vec3f(local.block.xyz) * BLOCK_SIZE, local.world[3].w);
    } else {
        local = transform_offset(transforms[child]);
    }
    let parent = worlds[link.parent];
    worlds[child].world = parent.world * local.world;
    worlds[child].normal = parent.normal * local.normal;
    // O filho fica no bloco do pai (spec 044); a translação composta é local a ele.
    worlds[child].block = parent.block;
}
