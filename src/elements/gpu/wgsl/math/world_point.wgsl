// A posição de mundo em duas partes nos grafos de nós (spec 044, R7): o bloco inteiro e a parte local em f32 — a
// entrada `world_position` do ponto `material`. Ligada a um nó que pede `vec3f`, vira a posição absoluta em f32
// (`world_point_value`: perto da origem, a de sempre); nos nós de rede (o ruído, o xadrez), a célula da rede sai exata
// pela conta inteira (`world_lattice`), a qualquer distância da origem. Um `vec3f` ligado a uma entrada `WorldPoint` é
// o bloco 0 (`world_point_of`): a conta de sempre, bit a bit.
// Requer: position_block, wide_int.

struct WorldPoint {
    block: vec3i,
    local: vec3f,
}

/** A posição `p` (em f32, de um referencial preso à origem) como ponto de mundo: o bloco 0. */
fn world_point_of(p: vec3f) -> WorldPoint {
    return WorldPoint(vec3i(0), p);
}

/** A posição absoluta em f32 (`bloco · S + local`): exata perto da origem; longe dela, com o passo do f32. */
fn world_point_value(w: WorldPoint) -> vec3f {
    return block_absolute(w.block, w.local);
}

/** `q = p · scale + offset` numa rede inteira: a célula (64 bits por eixo, em complemento de dois) e a fração em [0, 1). */
struct WorldLattice {
    cell: array<vec2u, 3>,
    frac: vec3f,
}

/**
 * A célula exata de `q = p · scale + offset` na rede inteira: o bloco vezes `S · scale` pelo produto exato da conta
 * inteira (`wi_mul_f32`, ponto fixo de 24 bits na fração) e a parte local em f32 — o erro é o do f32 na distância até o
 * canto do bloco, não na distância à origem.
 */
fn world_lattice(p: WorldPoint, scale: f32, offset: vec3f) -> WorldLattice {
    var out: WorldLattice;
    let g = scale * BLOCK_SIZE;
    for (var a = 0u; a < 3u; a++) {
        var big = vec2u(0u);
        var rest = 0.0;
        if (p.block[a] != 0) {
            let t = wi_mul_f32(wi_shl(wi_from_i32(p.block[a]), WI_FRAC), g);
            big = wi_sar(t, WI_FRAC);
            rest = wi_to_f32(wi_sub(t, wi_shl(big, WI_FRAC)));
        }
        let small = p.local[a] * scale + offset[a] + rest;
        let whole = floor(small);
        out.cell[a] = wi_add(big, wi_from_i32(i32(whole)));
        out.frac[a] = small - whole;
    }
    return out;
}

/** As células da rede reduzidas a 32 bits (o índice dá a volta em 2³², como o hash). */
fn world_lattice_cell(l: WorldLattice) -> vec3u {
    return vec3u(l.cell[0].x, l.cell[1].x, l.cell[2].x);
}

/** As células da rede módulo `period` (> 0, até 2²⁴): o ruído ladrilhável. */
fn world_lattice_wrap(l: WorldLattice, period: u32) -> vec3u {
    return vec3u(
        wi_floor_div24(l.cell[0], period).remainder,
        wi_floor_div24(l.cell[1], period).remainder,
        wi_floor_div24(l.cell[2], period).remainder,
    );
}

/** O ponto está no bloco 0 (perto da origem): a conta de sempre, em f32, serve. */
fn world_point_near(p: WorldPoint) -> bool {
    return all(p.block == vec3i(0));
}
