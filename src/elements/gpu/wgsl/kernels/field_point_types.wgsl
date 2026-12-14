// Tipos do ponto `field` (spec 009): o corpo sobre o qual o campo age — massa inversa, densidade, volume e carga (0
// quando o solver não tem a grandeza; o empuxo só age com densidade > 0; a carga é o atributo `charge` das partículas
// de efeito, spec 047, T020).
// Requer: nada.

struct FieldBody {
    inv_mass: f32,
    density: f32,
    volume: f32,
    charge: f32,
}
