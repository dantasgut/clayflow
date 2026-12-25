// A região da água de partículas acionada (spec 050, US4): o teste de célula dentro dela. Requer: coupling_region.

fn coupling_in_region(c: vec2i) -> bool {
    return coupling_region.state != COUPLING_IDLE && all(c >= coupling_region.lo) && all(c < coupling_region.hi);
}
