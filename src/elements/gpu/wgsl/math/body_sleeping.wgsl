// O corpo de partículas do registro `record` dorme (spec 045, T047)? A fatia do quadro anterior do canal `BodySleep` (o
// estágio do sono a grava depois dos solvers): o solver não avança o corpo que dorme.
// Requer: body_sleep_latest.

fn body_sleeping(record: u32) -> bool {
    return record < arrayLength(&body_sleep_latest) && body_sleep_latest[record].asleep != 0u;
}
