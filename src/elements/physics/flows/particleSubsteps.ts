/**
 * O grupo de subpassos dos solvers de partículas (spec 045, T051b): SPH, PBF, MPM, XPBD e FEM avançam juntos, subpasso a
 * subpasso, e o contato entre partículas de solvers diferentes (`ParticleContactFlow`) roda depois de cada rodada.
 */
export const PARTICLE_SUBSTEPS = 'particles';
