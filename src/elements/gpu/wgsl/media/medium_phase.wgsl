// A função de fase de um meio participante (spec 042, R11), num lugar só: Henyey-Greenstein (a névoa, a água, o vidro
// turvo), a mistura com Draine (as gotículas das nuvens, Jendersie & d'Eon 2023), Rayleigh (as moléculas do ar) e
// Cornette-Shanks (o aerossol da atmosfera). Todas por esferorradiano, no cosseno `c` entre a direção para a luz e a de
// quem recebe a luz espalhada. `MediumPhase` é a fase que um meio declara num ponto (o que `ray_volume_scatter` leva): o
// tipo e os parâmetros dela.
// Requer: constants.

const MEDIUM_PHASE_HG: u32 = 0u;
const MEDIUM_PHASE_DRAINE: u32 = 1u;
const MEDIUM_PHASE_RAYLEIGH: u32 = 2u;
const MEDIUM_PHASE_CORNETTE_SHANKS: u32 = 3u;

/**
 * A fase de um meio num ponto: o tipo, a anisotropia `g` (HG, Cornette-Shanks e a parte HG da mistura) e, na mistura com
 * Draine, a anisotropia `g_draine`, o `alpha` e o peso da parte de Draine.
 */
struct MediumPhase {
    kind: u32,
    g: f32,
    g_draine: f32,
    alpha: f32,
    weight: f32,
}

fn medium_phase_hg(c: f32, g: f32) -> f32 {
    let d = max(1.0 + g * g - 2.0 * g * c, 1e-8);
    return (1.0 - g * g) / (4.0 * PI * d * sqrt(d));
}

fn medium_phase_draine(c: f32, g: f32, alpha: f32) -> f32 {
    return medium_phase_hg(c, g) * (1.0 + alpha * c * c) / (1.0 + alpha * (1.0 + 2.0 * g * g) / 3.0);
}

fn medium_phase_rayleigh(c: f32) -> f32 {
    return 3.0 / (16.0 * PI) * (1.0 + c * c);
}

fn medium_phase_cornette_shanks(c: f32, g: f32) -> f32 {
    let k = 3.0 / (8.0 * PI) * (1.0 - g * g) / (2.0 + g * g);
    return k * (1.0 + c * c) / pow(max(1.0 + g * g - 2.0 * g * c, 1e-8), 1.5);
}

/** A fase de Henyey-Greenstein de anisotropia `g`, como a declara um meio. */
fn medium_phase_of_hg(g: f32) -> MediumPhase {
    return MediumPhase(MEDIUM_PHASE_HG, g, 0.0, 0.0, 0.0);
}

/** O valor da fase `phase` no cosseno `c`. */
fn medium_phase(phase: MediumPhase, c: f32) -> f32 {
    switch (phase.kind) {
        case MEDIUM_PHASE_DRAINE: {
            return (1.0 - phase.weight) * medium_phase_hg(c, phase.g)
                + phase.weight * medium_phase_draine(c, phase.g_draine, phase.alpha);
        }
        case MEDIUM_PHASE_RAYLEIGH: { return medium_phase_rayleigh(c); }
        case MEDIUM_PHASE_CORNETTE_SHANKS: { return medium_phase_cornette_shanks(c, phase.g); }
        default: { return medium_phase_hg(c, phase.g); }
    }
}
