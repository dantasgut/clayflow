// A tabela de formas da cena de colisão (spec 046, R3): por forma, a caixa envolvente com o movimento do passo, o
// tipo, o slot no pool do tipo, o corpo dono, o nível na grade e a superfície física — gravada na GPU, a entrada de
// toda a fase larga. As formas seguem a numeração comum dos colliders (planos, caixas, esferas, cápsulas, cilindros,
// cones, as sem pool de tipo — o casco convexo e as filhas das composições —, superfícies).
//
// A caixa é local ao bloco da forma (o do collider parado; o do corpo dono). `collision_build.sweep` ≠ 0: a forma de um
// corpo que se move cobre também o caminho dele no quadro (a pose do fim do quadro e a de antes dos passos, que quem
// roda em substeps reconstitui pela velocidade — `collider_pose`).
// Os planos e as superfícies não têm caixa finita (o campo da superfície continua fora da caixa dele): nível `NONE`.
//
// A geometria de cada forma vai junto (o centro e a rotação no corpo dono, as medidas): quem colide a lê daqui.
//
// Requer: `collision_layout`, `collision_shapes`; `collider_counts`, `collider_planes`, `collider_boxes`,
// `collider_spheres`, `collider_capsules`, `collider_cylinders`, `collider_cones`, `collider_meta` (o dono e a
// superfície física de cada forma dos pools), `collider_extra` (as formas sem pool de tipo), `collider_bodies`; `collision_build` (os parâmetros); `collision_index_out` (atômico); `time`.

fn collision_table_put(k: u32, word: u32, value: u32) {
    atomicStore(&collision_index_out[COLLISION_INDEX_HEADER + k * COLLISION_SHAPE_WORDS + word], value);
}

// A geometria da forma: o centro, a rotação no corpo dono (a identidade: a forma segue o corpo) e as medidas.
fn collision_table_geometry(k: u32, center: vec3f, rotation: vec4f, dims: vec4f) {
    collision_table_put3(k, COLLISION_WORD_CENTER, bitcast<vec3u>(center));
    let q = bitcast<vec4u>(rotation);
    collision_table_put3(k, COLLISION_WORD_ROTATION, q.xyz);
    collision_table_put(k, COLLISION_WORD_ROTATION + 3u, q.w);
    let d = bitcast<vec4u>(dims);
    collision_table_put3(k, COLLISION_WORD_DIMS, d.xyz);
    collision_table_put(k, COLLISION_WORD_DIMS + 3u, d.w);
}

fn collision_table_put3(k: u32, word: u32, value: vec3u) {
    collision_table_put(k, word, value.x);
    collision_table_put(k, word + 1u, value.y);
    collision_table_put(k, word + 2u, value.z);
}

// As formas de caixa finita dos pools de tipo (caixas, esferas, cápsulas, cilindros, cones), na ordem da tabela depois
// dos planos.
fn collision_table_typed() -> u32 {
    return collider_counts.box_count + collider_counts.sphere_count + collider_counts.capsule_count
        + collider_counts.cylinder_count + collider_counts.cone_count;
}

// Todas as de caixa finita: as dos pools de tipo e, depois delas, as sem pool de tipo (o casco convexo, as filhas das
// composições; `collider_extra`).
fn collision_table_finite() -> u32 {
    return collision_table_typed() + collider_counts.extra_count;
}

// O cabeçalho, antes da tabela: as contagens e o formato; os níveis ocupados e a maior forma do último nível zerados.

@compute @workgroup_size(1)
fn collision_index_begin_main() {
    let planes = collider_counts.plane_count;
    let finite = planes + collision_table_finite();
    atomicStore(&collision_index_out[COLLISION_HEAD_COUNT], finite + collider_counts.surface_count);
    atomicStore(&collision_index_out[COLLISION_HEAD_MODE], collision_build.mode);
    atomicStore(&collision_index_out[COLLISION_HEAD_LEVELS], 0u);
    atomicStore(&collision_index_out[COLLISION_HEAD_MASK], collision_build.table_mask);
    atomicStore(&collision_index_out[COLLISION_HEAD_CELLS], collision_build.cells_base);
    atomicStore(&collision_index_out[COLLISION_HEAD_ITEMS], collision_build.items_base);
    atomicStore(&collision_index_out[COLLISION_HEAD_TOP_EXTENT], 0u);
    atomicStore(&collision_index_out[COLLISION_HEAD_HEAD_END], planes);
    atomicStore(&collision_index_out[COLLISION_HEAD_TAIL_START], finite);
}

// A caixa de uma forma finita: o centro e a meia medida no referencial do bloco, e o bloco.
struct CollisionShapeBox {
    center: vec3f,
    half: vec3f,
    block: vec3i,
}

// A forma de centro `center_local` (no corpo dono, ou no bloco `block` se parada), de meia medida `half` nos eixos dela
// e raio `round` em volta.
fn collision_table_box(owner: u32, center_local: vec3f, block: vec3i, half: vec3f, round: f32) -> CollisionShapeBox {
    if (owner == NONE) { return CollisionShapeBox(center_local, half + vec3f(round), block); }
    let body = collider_bodies[owner];
    let q = body.rot_pred;
    let ex = abs(quat_rotate_vec(q, vec3f(1.0, 0.0, 0.0)));
    let ey = abs(quat_rotate_vec(q, vec3f(0.0, 1.0, 0.0)));
    let ez = abs(quat_rotate_vec(q, vec3f(0.0, 0.0, 1.0)));
    var center = body.pos_pred.xyz + quat_rotate_vec(q, center_local);
    var extent = ex * half.x + ey * half.y + ez * half.z + vec3f(round);
    // O caminho do quadro (o corpo que se move): a esfera em volta do centro do corpo cobre a forma em qualquer rotação,
    // e a caixa se estende para trás pelo deslocamento do quadro.
    if (collision_build.sweep != 0u && body.pos.w > 0.0) {
        let back = f32(time.steps) * time.stepDt * body.vel.xyz;
        if (dot(body.omega.xyz, body.omega.xyz) > 0.0) {
            center = body.pos_pred.xyz;
            extent = vec3f(length(center_local) + length(half) + round);
        }
        center -= 0.5 * back;
        extent += 0.5 * abs(back);
    }
    return CollisionShapeBox(center, extent, body.block.xyz);
}

@compute @workgroup_size(WORKGROUP_SIZE)
fn collision_table_main(
    @builtin(global_invocation_id) gid3: vec3u,
    @builtin(num_workgroups) nwg: vec3u,
) {
    let k = gid3.x + gid3.y * nwg.x * WORKGROUP_SIZE;
    let planes = collider_counts.plane_count;
    let finite = planes + collision_table_finite();
    if (k >= finite + collider_counts.surface_count) { return; }

    let identity = vec4f(0.0, 0.0, 0.0, 1.0);
    let typed = planes + collision_table_typed();
    if (k < planes || k >= finite) {
        // Sem caixa finita: fora da grade, visitada sempre. O dono e a superfície física vêm do mapa das formas dos
        // pools de tipo (as superfícies vêm depois das sem pool de tipo na tabela, e logo depois dos cones no mapa).
        let surface = k >= finite;
        let m = select(k, k - collider_counts.extra_count, surface);
        collision_table_put(k, COLLISION_WORD_SURFACE, collider_meta[COLLISION_META_WORDS * m + 1u]);
        collision_table_put(k, COLLISION_WORD_LAYER, collider_meta[COLLISION_META_WORDS * m + 2u]);
        collision_table_put(k, COLLISION_WORD_MASK, collider_meta[COLLISION_META_WORDS * m + 3u]);
        collision_table_put(k, COLLISION_WORD_ENTITY, collider_meta[COLLISION_META_WORDS * m + 4u]);
        collision_table_put3(k, COLLISION_WORD_MIN, bitcast<vec3u>(vec3f(-3.0e38)));
        collision_table_put3(k, COLLISION_WORD_MAX, bitcast<vec3u>(vec3f(3.0e38)));
        collision_table_put3(k, COLLISION_WORD_BLOCK, vec3u(0u));
        collision_table_put(k, COLLISION_WORD_TYPE, select(COLLISION_SHAPE_PLANE, COLLISION_SHAPE_SURFACE, surface));
        collision_table_put(k, COLLISION_WORD_SLOT, select(k, k - finite, surface));
        // A superfície pode ter dono (o corpo de malha, spec 046 T076: o campo e os triângulos andam com ele); o plano, não.
        collision_table_put(k, COLLISION_WORD_OWNER, select(NONE, collider_meta[COLLISION_META_WORDS * m], surface));
        collision_table_put(k, COLLISION_WORD_LEVEL, NONE);
        // O plano: a normal e o deslocamento (no mundo). A superfície: o campo dela, pelo slot.
        var plane = vec4f(0.0);
        if (!surface) { plane = vec4f(collider_planes[k].normal.xyz, collider_planes[k].offset); }
        collision_table_geometry(k, vec3f(0.0), identity, plane);
        collision_table_put(k, COLLISION_WORD_EXTRA, 0u);
        return;
    }
    // A forma: a do pool do tipo dela, ou o registro das sem pool de tipo — o tipo, o slot, o dono, o centro, a
    // rotação e as medidas.
    var owner: u32;
    var slot = k - planes;
    var kind = COLLISION_SHAPE_BOX;
    var center: vec3f;
    var block: vec3i;
    var rotation = identity;
    var dims: vec4f;
    var hull = 0u;
    if (k >= typed) {
        let e = collider_extra[k - typed];
        slot = k - typed;
        kind = e.kind;
        owner = e.owner;
        center = e.center.xyz;
        block = e.block.xyz;
        rotation = e.rotation;
        dims = e.dims;
        hull = e.hull;
        collision_table_put(k, COLLISION_WORD_SURFACE, e.surface);
        collision_table_put(k, COLLISION_WORD_LAYER, e.layer);
        collision_table_put(k, COLLISION_WORD_MASK, e.mask);
        collision_table_put(k, COLLISION_WORD_ENTITY, e.entity);
    } else {
        owner = collider_meta[COLLISION_META_WORDS * k];
        collision_table_put(k, COLLISION_WORD_SURFACE, collider_meta[COLLISION_META_WORDS * k + 1u]);
        collision_table_put(k, COLLISION_WORD_LAYER, collider_meta[COLLISION_META_WORDS * k + 2u]);
        collision_table_put(k, COLLISION_WORD_MASK, collider_meta[COLLISION_META_WORDS * k + 3u]);
        collision_table_put(k, COLLISION_WORD_ENTITY, collider_meta[COLLISION_META_WORDS * k + 4u]);
        if (slot < collider_counts.box_count) {
            let c = collider_boxes[slot];
            center = c.center.xyz;
            block = c.block.xyz;
            dims = c.halfExtents;
        } else {
            slot -= collider_counts.box_count;
            if (slot < collider_counts.sphere_count) {
                let c = collider_spheres[slot];
                kind = COLLISION_SHAPE_SPHERE;
                center = c.center.xyz;
                block = c.block.xyz;
                dims = vec4f(c.radius, 0.0, 0.0, 0.0);
            } else {
                slot -= collider_counts.sphere_count;
                if (slot < collider_counts.capsule_count) {
                    let c = collider_capsules[slot];
                    kind = COLLISION_SHAPE_CAPSULE;
                    center = c.center.xyz;
                    block = c.block.xyz;
                    rotation = c.rotation;
                    dims = c.dims;
                } else {
                    slot -= collider_counts.capsule_count;
                    if (slot < collider_counts.cylinder_count) {
                        let c = collider_cylinders[slot];
                        kind = COLLISION_SHAPE_CYLINDER;
                        center = c.center.xyz;
                        block = c.block.xyz;
                        rotation = c.rotation;
                        dims = c.dims;
                    } else {
                        slot -= collider_counts.cylinder_count;
                        let c = collider_cones[slot];
                        kind = COLLISION_SHAPE_CONE;
                        center = c.center.xyz;
                        block = c.block.xyz;
                        rotation = c.rotation;
                        dims = c.dims;
                    }
                }
            }
        }
    }
    collision_table_put(k, COLLISION_WORD_EXTRA, hull);
    collision_table_geometry(k, center, rotation, dims);
    collision_table_put(k, COLLISION_WORD_TYPE, kind);
    collision_table_put(k, COLLISION_WORD_SLOT, slot);
    // A caixa: a da caixa e a da esfera, pelas medidas delas nos eixos do corpo; a das outras, pela caixa da forma
    // rodada no corpo (`shape_half`).
    var box: CollisionShapeBox;
    if (kind == COLLISION_SHAPE_BOX && all(rotation.xyz == vec3f(0.0))) {
        box = collision_table_box(owner, center, block, dims.xyz, dims.w);
    } else if (kind == COLLISION_SHAPE_SPHERE) {
        box = collision_table_box(owner, center, block, vec3f(0.0), abs(dims.x));
    } else {
        // O casco: a caixa dele (as meias medidas em `dims`), rodada como uma caixa.
        let bounded = select(kind, COLLISION_SHAPE_BOX, kind == COLLISION_SHAPE_CONVEX);
        box = collision_table_box(owner, center, block, shape_half(bounded, dims, rotation), 0.0);
    }
    let lo = box.center - box.half;
    let hi = box.center + box.half;
    let extent = max(hi.x - lo.x, max(hi.y - lo.y, hi.z - lo.z));
    let level = collision_level_of(extent);
    collision_table_put3(k, COLLISION_WORD_MIN, bitcast<vec3u>(lo));
    collision_table_put3(k, COLLISION_WORD_MAX, bitcast<vec3u>(hi));
    collision_table_put3(k, COLLISION_WORD_BLOCK, bitcast<vec3u>(box.block));
    collision_table_put(k, COLLISION_WORD_OWNER, owner);
    collision_table_put(k, COLLISION_WORD_LEVEL, level);
    atomicOr(&collision_index_out[COLLISION_HEAD_LEVELS], 1u << level);
    // A forma maior que a célula do último nível: quem consulta alarga a procura nele pela maior delas (os bits de um
    // f32 positivo seguem a ordem dos valores).
    if (level == COLLISION_LEVELS - 1u) {
        atomicMax(&collision_index_out[COLLISION_HEAD_TOP_EXTENT], bitcast<u32>(extent));
    }
}
