// A água em volta da região das partículas (spec 050, T076): o corpo de fluido da região (`ParticleRegion`) está dentro
// de uma água maior, dada por altura (`field_bath_level`, o ponto `field_bath`: a altura da superfície e a do chão num
// ponto do plano). Sem isto a superfície do campo fecha nas paredes da região — uma parede de água dentro da água.
// Aqui a água de fora entra no campo como densidade numa faixa em volta das paredes (a `margin`):
//   - `field_bath_mark_main`: depois da marcação pelas partículas, os blocos da faixa, do chão à superfície, entram na
//     tabela com o corpo das partículas; os limites do campo no plano passam a ser os da região com a faixa — o raio
//     e a malha do campo acabam ali, onde a malha da água de fora começa, sem interface entre as duas.
//   - `field_bath_fill_main`: depois da densidade das partículas, cada voxel de fora das paredes (e os de dentro a menos
//     de dois espaçamentos delas, onde a soma das partículas cai por falta de vizinhas) recebe a densidade da água de
//     fora: cheia abaixo da superfície dela, o nível do campo na altura da superfície, zero abaixo do chão.
// Este arquivo: a região com a faixa. Requer: field_bath (os parâmetros), field_bath_walls.

// A região com a faixa, no referencial do campo: (x mínimo, z mínimo, x máximo, z máximo); vazia sem região.
fn field_bath_box() -> vec4f {
    let m = field_bath.shift.w;
    return vec4f(field_bath_walls.low.x - m, field_bath_walls.low.z - m, field_bath_walls.high.x + m,
        field_bath_walls.high.z + m);
}

fn field_bath_active() -> bool {
    return field_bath_walls.high.x > field_bath_walls.low.x && field_bath_walls.high.z > field_bath_walls.low.z;
}
