# Inventário das fases por solver (045, fase B)

Os programas de cada solver, por fase do passo. "Comum" quer dizer um programa só, usado por mais de um solver.

## Partida (2026-12-11, antes da fase B)

| Fase       | SPH                             | PBF                                      | MPM                      | XPBD                    | FEM                        | Rígido                   |
| ---------- | ------------------------------- | ---------------------------------------- | ------------------------ | ----------------------- | -------------------------- | ------------------------ |
| Âncora     | `sph_rebase`                    | `pbf_rebase`                             | `mpm_rebase`             | `xpbd_rebase`           | `fem_rebase`               | embutida em `rb_predict` |
| Predição   | —                               | `pbf_predict`                            | —                        | `predict`               | `fem_predict`              | `rb_predict`             |
| Vizinhança | grade única (046)               | grade única (046)                        | grade do domínio         | —                       | —                          | grade única (046)        |
| Solve      | densidade, pressão, forças      | densidade/λ, correção, aplicar           | P2G, grade, G2P          | `distance_solve`        | `fem_solve`                | montagem, solve, commit  |
| Colisão    | `sph_boundary`, `sph_collision` | `pbf_boundary`, `pbf_collision`          | `mpm_particle_collision` | `xpbd_collide`          | `fem_collide`              | fase estreita própria    |
| Velocidade | `sph_integrate`                 | `pbf_velocity_update`, vorticidade, XSPH | (no G2P)                 | `velocity_update`       | `fem_velocity_update`      | `rb_lcp_commit`          |
| Energia    | —                               | —                                        | fonte `mpm`              | fontes `nodes`, `edges` | fontes `nodes`, `elements` | `energy`                 |

Repetidas (quase iguais, fora os nomes): as cinco mudanças de âncora; `predict` e `fem_predict`; `velocity_update` e
`fem_velocity_update`; `xpbd_collide` e `fem_collide`.

## Depois da T022

| Fase   | SPH, PBF, MPM, XPBD, FEM                                                                  |
| ------ | ----------------------------------------------------------------------------------------- |
| Âncora | **comum**: `particle_rebase` (o pool do slot `bodies` em palavras; parâmetros do esquema) |

A do rígido continua embutida no passo dele: o corpo rígido normaliza a pose a cada passo (a posição e a predição),
junto da integração.
