// Matriz local de um Transform (convenção M = T · R · S) e a sua matriz de normais, compartilhada pela composição das
// raízes e pela dos níveis da hierarquia — e à mão das funções `transform` do usuário. A conta é a do TRS (`xform_trs`).
// A posição tem duas partes (spec 044): numa raiz, a translação é a parte local e o bloco vai junto; num filho, a
// posição inteira (`position + block · S`) é o deslocamento até o pai.
// Requer: structs Transform, WorldTransform; xform_trs, position_block.

fn transform_local(t: Transform) -> WorldTransform {
    var out: WorldTransform;
    out.world = trs_world(t.position.xyz, t.rotation, t.scale.xyz);
    out.normal = trs_normal(t.rotation, t.scale.xyz);
    out.block = t.block;
    return out;
}

// A matriz de um filho em relação ao pai: a translação é o deslocamento inteiro (bloco somado; exato para deslocamentos
// pequenos), sem bloco.
fn transform_offset(t: Transform) -> WorldTransform {
    var out: WorldTransform;
    out.world = trs_world(t.position.xyz + vec3f(t.block.xyz) * BLOCK_SIZE, t.rotation, t.scale.xyz);
    out.normal = trs_normal(t.rotation, t.scale.xyz);
    out.block = vec4i(0);
    return out;
}
