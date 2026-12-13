// O corpo de partículas do registro `record` dorme (spec 045, T047)? A fatia do quadro anterior do canal `BodySleep` (o
// estágio do sono a grava depois dos solvers): o solver não avança o corpo que dorme. O corpo estático
// (`BODY_FLAG.fixed`; spec 045, T049) conta como dormindo desde o primeiro quadro, pela marca no registro.
// Requer: body_sleep_latest, body_records.

fn body_sleeping(record: u32) -> bool {
    if (record >= arrayLength(&body_records)) { return false; }
    return (body_records[record].flags & 4u) != 0u
        || (record < arrayLength(&body_sleep_latest) && body_sleep_latest[record].asleep != 0u);
}
