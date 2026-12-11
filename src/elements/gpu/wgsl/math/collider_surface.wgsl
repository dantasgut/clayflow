// A superfície física do collider mais próximo de um ponto (spec 034): a entrada dele na tabela das `SurfacePhysics`
// da cena (na tabela de formas, pelo `CollisionScene`: 0 o padrão, k + 1 a k-ésima), entre os colliders cuja caixa
// chega a `reach` do ponto, na mesma ordem e com a mesma distância de `collider_set_distance_within`. Sem collider, 0.
// Requer: collider_set.

fn collider_set_surface(p: vec3f, reach: f32) -> u32 {
    var d = 3.0e38;
    var s = 0u;
    var near = collision_near_begin(p, reach);
    while (collision_near_next(&near)) {
        let c = collider_set_contact(near.shape, p);
        let e = c.hit.dist - c.margin;
        if (e < d) { d = e; s = collision_shape_surface(near.shape); }
    }
    return s;
}
