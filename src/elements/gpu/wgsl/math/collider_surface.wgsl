// A superfície física do collider mais próximo de um ponto (spec 034): a entrada dele na tabela das `SurfacePhysics`
// da cena (`collider_surfaces`, escrita pelo `CollisionScene`: 0 o padrão, k + 1 a k-ésima), na mesma ordem e com a mesma
// distância de `collider_set_distance`. Sem collider, 0.
// Requer: collider_set, collider_surfaces.

fn collider_set_surface(p: vec3f) -> u32 {
    var d = 3.0e38;
    var s = 0u;
    let n = collider_set_count();
    for (var k = 0u; k < n; k++) {
        let c = collider_set_contact(k, p);
        let e = c.hit.dist - c.margin;
        if (e < d) { d = e; s = collider_surfaces[k]; }
    }
    return s;
}
