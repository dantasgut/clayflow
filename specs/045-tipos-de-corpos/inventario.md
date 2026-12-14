# Inventário das fases por solver (045; fase B e fechamento)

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

## Depois das T023, T025 e T027

| Fase       | XPBD e FEM                                                                             |
| ---------- | -------------------------------------------------------------------------------------- |
| Predição   | **comum**: `position_predict` (slot `bodies`; parâmetros do passo no slot `work`)      |
| Colisão    | **comum**: `position_collide`                                                          |
| Solve      | próprio de cada um: `distance_solve` (XPBD), `fem_solve` (FEM)                         |
| Velocidade | ainda duas (`velocity_update`, `fem_velocity_update`): diferem no amortecimento (T024) |

Os parâmetros por iteração das fases comuns ficam numa peça (`PositionStep`). Os próprios de cada solver (as
contagens, as iterações das restrições, o amortecimento do FEM) são uma região só.

## Depois da T024

| Fase       | XPBD e FEM                                                                         |
| ---------- | ---------------------------------------------------------------------------------- |
| Velocidade | **comum**: `position_velocity` (o amortecimento do material do corpo, por segundo) |

Restam próprios de cada um só os solves (`distance_solve`, `fem_solve`). De 5 + 2 + 2 + 2 = 11 programas repetidos na
partida ficaram 4 comuns (âncora, predição, colisão, velocidade).

## Fechamento (fase I, T103; SC-006), 2026-12-14

Conferido contra o código do ramo `feature/045-plasticidade` (depois da fase H). Cada fase comum tem um dono (o
programa WGSL e a peça que o declara) e é ligada por slot em cada solver que a usa; nenhum solver tem cópia própria
dela.

| Fase                              | Dono (WGSL)                                                                                                                      | Peça que declara                                                           | Usam                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| mudança para a âncora             | `kernels/particle_rebase.wgsl`                                                                                                   | `shaders/rebase.ts`, `flows/ParticleRebase.ts`                             | SPH, PBF, MPM, XPBD, FEM                                                                     |
| predição                          | `kernels/position_predict.wgsl`                                                                                                  | `shaders/positionStep.ts`, `flows/PositionStep.ts`                         | XPBD, FEM                                                                                    |
| colisão com os sólidos            | `kernels/position_collide.wgsl`                                                                                                  | idem                                                                       | XPBD, FEM                                                                                    |
| velocidade e amortecimento        | `kernels/position_velocity.wgsl`                                                                                                 | idem                                                                       | XPBD, FEM                                                                                    |
| autocontato                       | `kernels/soft_self_contact.wgsl`                                                                                                 | `flows/SoftSelfContact.ts`                                                 | XPBD, FEM                                                                                    |
| coloração das restrições          | `kernels/constraint_color.wgsl` (instanciado por tipo)                                                                           | `shaders/coloring.ts`, `flows/ConstraintColoring.ts`                       | XPBD (arestas, dobradiças, volumes), FEM (tetraedros)                                        |
| ruptura das ligações              | `math/bond_break.wgsl` (`bond_broken`, `bond_over`, `BOND_BROKEN`)                                                               | `gpu/shaders/math.ts`                                                      | XPBD (`distance_solve`, `bending_solve`, `volume_solve`, `torsion_solve`), FEM (`fem_solve`) |
| pedaços                           | `kernels/body_pieces.wgsl` + `body_pieces_xpbd.wgsl` / `body_pieces_fem.wgsl` (só as ligações de cada um)                        | `shaders/pieces.ts`, `flows/BodyPieces.ts`                                 | XPBD, FEM                                                                                    |
| rotulagem por componente conexo   | `math/component_label.wgsl` (instanciado por prefixo)                                                                            | `shaders/componentLabel.ts`                                                | pedaços (XPBD, FEM), ilhas do LCP (`island_label.wgsl`)                                      |
| retorno ao escoamento, SVD        | `math/mpm_material.wgsl` (`mpm_plastic_return`, `mpm_svd`)                                                                       | `gpu/shaders/math.ts`                                                      | MPM (`mpm_g2p`), FEM (`fem_solve`)                                                           |
| o material do corpo               | `math/body_material.wgsl`, `math/body_record.wgsl`, `math/fluid_material.wgsl`                                                   | `material/shaders.ts`, `material/MaterialTable.ts`                         | todos os de partículas                                                                       |
| combinação no contato             | `math/material_combine.wgsl`                                                                                                     | `gpu/shaders/math.ts`                                                      | LCP (`rb_build_lcp`), contato das partículas com os sólidos (`contact_reaction.wgsl`)        |
| sono: decisão e marca             | `kernels/body_sleep.wgsl`, `body_sleep_mark.wgsl`, `body_sleep_mark_rigid.wgsl`                                                  | `sleep/BodySleepFlow.ts`, `sleep/shaders.ts`                               | todos (o rígido copia a decisão da ilha)                                                     |
| sono: a porta nos solvers         | `math/body_sleeping.wgsl`                                                                                                        | `sleep/shaders.ts`                                                         | SPH, PBF, MPM, XPBD, FEM                                                                     |
| energia: a passada e a soma       | `kernels/soft_energy.wgsl`, `soft_energy_partial.wgsl`                                                                           | `energy/SoftEnergyFlow.ts`                                                 | XPBD, FEM, MPM, SPH, PBF                                                                     |
| energia: a fonte de cada solver   | `soft_energy_source_edges` (XPBD), `_elements` e `_nodes` (FEM), `_mpm`, `_mpm_fluid`, `_fluid` + `soft_energy_pressure_sph/pbf` | `energy/shaders.ts` (ponto `soft_energy_source`)                           | uma por solver                                                                               |
| energia do rígido                 | `kernels/body_energy.wgsl`                                                                                                       | `energy/EnergyFlow.ts`                                                     | LCP                                                                                          |
| campos de força                   | `kernels/field_accel_ready.wgsl`                                                                                                 | `shaders/fields.ts`                                                        | todos                                                                                        |
| contato entre solvers             | `kernels/particle_contact.wgsl`                                                                                                  | `coupling/ParticleContactFlow.ts`                                          | todos os de partículas                                                                       |
| limite de passos por quadro       | —                                                                                                                                | `Time.stepLimit`                                                           | todos                                                                                        |
| subpassos conjuntos               | —                                                                                                                                | `src/scene/flows/Substeps.ts`                                              | todos os de partículas                                                                       |
| as tabelas do material por solver | —                                                                                                                                | `material/MaterialTable.ts` (a linha: `ParticlePhysics.fluidRow`/`mpmRow`) | SPH e PBF (`FluidMaterialRow`), MPM (`MPMMaterialRow`)                                       |
| a tabela de suporte               | —                                                                                                                                | `material/support.ts`                                                      | a criação de todo corpo                                                                      |

Próprios de cada solver (não repetidos): o solve (`distance_solve`, `bending_solve`, `volume_solve`, `torsion_solve`
no XPBD; `fem_solve` no FEM; P2G, grade e G2P no MPM; densidade, pressão e forças no SPH; densidade, correção e
vorticidade no PBF; montagem, cores e commit no LCP), a mudança de âncora do rígido (embutida na integração dele: a pose
é normalizada a cada passo) e o fim do passo do FEM (`fem_element_end_main`).

Resultado: as fases nomeadas pela spec (âncora; predição, colisão e velocidade do XPBD e do FEM; sono; energia;
coloração; rotulagem; ruptura; retorno plástico; material) são um programa só. Sobram as repetições abaixo — trechos da
mesma conta copiados dentro de programas próprios —, para corrigir.

## Repetições encontradas

1. **A fronteira sólida do SPH e do PBF.** `kernels/sph_boundary.wgsl` e `kernels/pbf_boundary.wgsl` (34 e 35 linhas)
   são o mesmo programa fora os nomes: o tempo dos colliders, o volume do núcleo dentro dos sólidos
   (`fluid_boundary`), o sólido mais próximo em `contact` e o ancoramento da superfície física. Diferem só no prefixo
   dos parâmetros (`sph_params`/`pbf_params`), no alcance do núcleo (`2.0 * sph_params.h` contra `pbf_params.h`), no
   buffer de saída (`sph_boundary`/`pbf_boundary`) e no campo onde gravam o ancoramento (`color.w` no SPH, linha 33;
   `curl.w` no PBF, linha 34). Um programa só, com o alcance e o campo dados por quem o declara.
2. **As paredes do domínio dos fluidos.** O bloco "retirada / domínio aberto / chão e paredes com restituição" está
   copiado em `kernels/sph_collision.wgsl` (linhas 46–61) e `kernels/pbf_collision.wgsl` (linhas 28–50): a partícula
   retirada segue retirada (`fluid_retired`), a que sai da caixa no domínio aberto é retirada (`fluid_outside`), e com
   paredes `pos.y/x/z` presos a `bound_min` com `vel` refletida por `restitution`. O PBF zera também `posOld`. Cabe numa
   função de `fluid_bounds.wgsl` (que já tem `fluid_retired` e `fluid_outside`).
3. **Duas colorações de grafo na GPU.** `kernels/constraint_color.wgsl` (045; XPBD e FEM, um grupo por corpo) e
   `gpu/compute/wgsl/gc_rounds.wgsl` (`GraphColorRounds`, 046; contatos e juntas do LCP) fazem a mesma conta: cada aresta
   sem cor disputa os nós pela chave (`atomicMax`; `constraint_color.wgsl` linha 90, `gc_rounds.wgsl` `gcr_claim_main`
   linha 48), a que ganha todos toma a menor cor livre pelos bits das marcas (`cc_free`, linha 37; `countTrailingZeros`
   em `gcr_resolve_main`, linha 82), solta as disputas e repete; depois conta por cor e ordena (`constraint_color.wgsl`
   linha 136 em diante; `gcr_count_main`, linha 111 em diante). Diferem no despacho (um grupo por corpo com barreiras
   contra passes globais indiretos), nos nós por restrição (2 ou 4 contra 2), no teto (64 contra 12) e no desempate. O
   R8 da pesquisa previa o `GraphColorer` para as restrições novas.
4. **Os trechos das cores no solve do XPBD e do FEM.** O começo de cada cor nas restrições ordenadas é achado a cada
   subpasso, pelo mesmo laço, quatro vezes: `kernels/distance_solve.wgsl` linhas 125–151 (arestas, dobradiças e volumes,
   em `xpbd_color_start`, `xpbd_bend_start`, `xpbd_volume_start`) e `kernels/fem_solve.wgsl` linhas 165–171
   (`fem_color_start`); e o percurso "cor a cor, trechos de 256, barreira" está em `distance_solve.wgsl` linhas 158–194
   (três vezes) e `fem_solve.wgsl` linhas 173–186. A coloração (`constraint_color.wgsl`, linha 136 em diante) já calcula
   esses começos (`cc_starts`) e os descarta; gravados na faixa, o solve não precisaria procurá-los.
5. **A energia do Neo-Hookeano estável do FEM.** A conta V·(μ/2·(tr FᵀF − 3) + λ/2·((det F − 1 − μ/λ)² − (μ/λ)²)) está
   em `kernels/fem_solve.wgsl` linhas 204–213 (`fem_break_element`, a energia liberada) e em
   `kernels/soft_energy_source_elements.wgsl` linhas 33–36 (a série). O gradiente de deformação também: a função
   `fem_deformation` (`fem_solve.wgsl` linha 25) e a cópia em linha em `soft_energy_source_elements.wgsl` linhas 24–32;
   e há uma terceira versão sem uso pelos solvers em `math/fem.wgsl` (`compute_Ds`, `compute_F`, `grad_hydrostatic`,
   `fem_delta_lambda`; só o smoke `shaderLibrary` a chama). Uma função de F e uma da energia, num módulo do FEM.
6. **Os limiares do sono, em três lugares.** O tempo de sono, 0,5 s: `BODY_SLEEP_TIME` (`kernels/body_sleep.wgsl` linha 13) e `RB_SLEEP_TIME` (`kernels/island_label.wgsl` linha 19, com o comentário "o dos corpos de partículas"). A
   velocidade de sono, 5 cm/s: `BODY_SLEEP_SPEED_SQ = 0.0025` (`kernels/body_sleep_mark.wgsl` linha 7),
   `BODY_WAKE_SPEED = 0.05` (`math/body_sleeping.wgsl` linha 12, na árvore de trabalho) e `sleep_lin_threshold: 0.05`
   no uniforme do rígido (`flows/LCPFlow.ts` linha 1804). Uma constante compartilhada de cada (o molde de
   `sharedConstant`).
7. **A cinética e a potencial das fontes de energia.** O par `kinetic += 0.5·m·|v|²; potential += −m·g·x` está em
   `soft_energy_nodes.wgsl` (linhas 16–17), `soft_energy_source_fluid.wgsl` (16–17), `soft_energy_source_mpm.wgsl`
   (21–22) e `soft_energy_source_mpm_fluid.wgsl` (16–17). Só a massa muda (1/`pos.w` nos nós; a linha do material nos
   outros). Uma função `soft_energy_motion(m, vel, pos)` no módulo comum da energia.
8. **A rotação de um quatérnio em matriz.** `rod_rotation` (`kernels/torsion_solve.wgsl` linhas 35–41) monta a matriz
   girando os três eixos com `quat_rotate_vec`; `mat3_from_quat` (`math/mat.wgsl` linha 6) já faz a mesma matriz.
9. **Menores, dentro do XPBD e do FEM.** (a) O teste da ligação rompida escrito à mão (`break_strain < 0.0`) em vez de
   `bond_broken`: `body_pieces_fem.wgsl` linha 9, `body_pieces_xpbd.wgsl` linhas 9–12, `soft_energy_source_edges.wgsl`
   linhas 16, 27, 48 e 64, `soft_energy_source_elements.wgsl` linha 18. (b) O teste de estiramento além do limite
   escrito à mão em `distance_solve.wgsl` linhas 63–64 (o mesmo de `bond_over`, reaproveitando o C já calculado). (c) A
   constante do algoritmo XPBD na faixa (1) definida duas vezes: `XPBD_RANGE_ALGORITHM` (`distance_solve.wgsl` linha 15) e `ROD_RANGE_ALGORITHM` (`torsion_solve.wgsl` linha 23).

## O que foi feito com cada repetição (T103, 2026-12-14)

1. **A fronteira sólida do SPH e do PBF** — corrigida: a escolha da superfície da parede mais perto e as paredes do
   domínio são uma conta só (`fluid_boundary_surface`, `fluid_wall` em `math/fluid_bounds.wgsl`); os dois kernels ficaram
   com o que é de cada solver (os parâmetros e o campo onde gravam o ancoramento).
2. **As paredes do domínio dos fluidos** — corrigida junto da C30 (decisão do usuário): o chão e as quatro paredes em
   `fluid_walls_clamp`, usado pela colisão dos dois; o topo aberto.
3. **As duas colorações** — a conta comum ficou (decisão do usuário, "Conta comum, dois modos"): a escolha da cor
   (`compute/wgsl/color_pick.wgsl`: `color_pick`, a menor cor livre com o teto) é a mesma no modo global da 046
   (`gc_rounds.wgsl`) e no modo por corpo (`constraint_color.wgsl`). A disputa e a contagem seguem em cada modo: o
   global trabalha sobre buffers da cena com despacho indireto, o por corpo na memória do grupo de trabalho, com três
   palavras por nó — o WGSL não deixa uma função receber o ponteiro de um elemento de buffer sem tamanho, e um molde
   de texto (como na rotulagem) misturaria dois arranjos de memória diferentes.
4. **O começo de cada cor** — corrigida: `color_begins` (no mesmo módulo) nas arestas, nas dobradiças e nos volumes do
   XPBD e nos tetraedros do FEM. O laço cor a cor segue em cada solver (as barreiras e as restrições de cada um).
5. **O elemento do FEM** — corrigida: o gradiente de deformação e a energia Neo-Hookeana estável em `math/fem.wgsl`
   (`fem_deformation`, `fem_energy_density`), usados pelo solve, pela ruptura e pela fonte de energia. As funções antigas
   do mesmo arquivo (`compute_Ds`, `compute_F`, `grad_hydrostatic`, `fem_delta_lambda`) ficam: são as que o smoke
   `shaderLibrary` confere contra valores de referência.
6. **Os limiares do sono** — corrigida: `BODY_SLEEP_TIME` e `BODY_SLEEP_SPEED` (constantes comuns da CPU e da GPU,
   `sleep/shaders.ts`), usadas pela decisão do sono, pela marca, pelas ilhas dos rígidos, pelo acordar na grade do MPM e
   pelo limiar do solver rígido.
7. **A cinética e a potencial das fontes de energia** — corrigida: `soft_energy_point`, no módulo que toda fonte usa.
8. **A matriz de rotação do quatérnio** — corrigida: a haste usa `mat3_from_quat`.
9. **Os testes da ruptura e a constante do XPBD na faixa** — corrigidos: `bond_broken` e `bond_over` em toda parte; o
   algoritmo XPBD na faixa é uma constante comum gerada de `SOFT_ENERGY_ALGORITHM` (os filtros da coloração e dos
   pedaços também saem dela).
