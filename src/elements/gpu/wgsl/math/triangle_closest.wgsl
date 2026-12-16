// O ponto de um triângulo mais próximo de um ponto (o autocontato dos corpos moles e o contato das partículas com as
// faces deles).

// O ponto do triângulo `abc` mais próximo de `p` e as coordenadas baricêntricas dele (Ericson, 5.1.5).
struct TriangleClosest {
    point: vec3f,
    bary: vec3f,
}

fn triangle_closest(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> TriangleClosest {
    let ab = b - a;
    let ac = c - a;
    let ap = p - a;
    let d1 = dot(ab, ap);
    let d2 = dot(ac, ap);
    if (d1 <= 0.0 && d2 <= 0.0) { return TriangleClosest(a, vec3f(1.0, 0.0, 0.0)); }
    let bp = p - b;
    let d3 = dot(ab, bp);
    let d4 = dot(ac, bp);
    if (d3 >= 0.0 && d4 <= d3) { return TriangleClosest(b, vec3f(0.0, 1.0, 0.0)); }
    let vc = d1 * d4 - d3 * d2;
    if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) {
        let v = d1 / (d1 - d3);
        return TriangleClosest(a + ab * v, vec3f(1.0 - v, v, 0.0));
    }
    let cp = p - c;
    let d5 = dot(ab, cp);
    let d6 = dot(ac, cp);
    if (d6 >= 0.0 && d5 <= d6) { return TriangleClosest(c, vec3f(0.0, 0.0, 1.0)); }
    let vb = d5 * d2 - d1 * d6;
    if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) {
        let w = d2 / (d2 - d6);
        return TriangleClosest(a + ac * w, vec3f(1.0 - w, 0.0, w));
    }
    let va = d3 * d6 - d5 * d4;
    if (va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0) {
        let w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return TriangleClosest(b + (c - b) * w, vec3f(0.0, 1.0 - w, w));
    }
    let denom = 1.0 / (va + vb + vc);
    let v = vb * denom;
    let w = vc * denom;
    return TriangleClosest(a + ab * v + ac * w, vec3f(1.0 - v - w, v, w));
}
