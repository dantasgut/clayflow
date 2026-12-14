// O corpo de partículas do registro `record` dorme (spec 045, T047)? A fatia do quadro anterior do canal `BodySleep` (o
// estágio do sono a grava depois dos solvers): o solver não avança o corpo que dorme. O corpo estático (spec 045, T049)
// não passa por aqui: no corpo mole a massa dele é zero; nos fluidos e no MPM, a linha dele na tabela por corpo o marca
// (`fixed`), desde o primeiro quadro.
// Requer: body_sleep_latest.

/**
 * A velocidade (m/s) que acorda a partícula de um corpo que dorme (spec 045, T096): a do limiar da marca do sono, 5 cm/s
 * (`body_sleep_mark.wgsl`). Os solvers que veem a partícula parada ser empurrada (pela grade, pelos vizinhos, pela
 * colisão) passam a velocidade acima dela à partícula, e a marca acorda o corpo.
 */
const BODY_WAKE_SPEED: f32 = 0.05;

fn body_sleeping(record: u32) -> bool {
    return record < arrayLength(&body_sleep_latest) && body_sleep_latest[record].asleep != 0u;
}
