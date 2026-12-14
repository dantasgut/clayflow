# Pipeline XPBD — Corpos moles por posição

**Extended Position-Based Dynamics** para os corpos moles resolvidos por posição: tecido (`Cloth`), haste e corda
(`Rod`) e o `SoftBody` de arestas, dobradiças ou volumes. Tudo em compute shaders WGSL, no estágio `XPBDFlow`.

Referências: Macklin, Müller e Chentanez 2016, _"XPBD: Position-Based Simulation of Compliant Constrained Dynamics"_;
Bridson, Marino e Fedkiw 2003 (a flexão); Deul, Kugelstadt, Weiler e Bender 2018, _"Direct Position-Based Solver for
Stiff Rods"_ (a haste).

> O corpo rígido por posição do legado não existe no motor: o corpo rígido é do [Pipeline LCP](./pipeline_lcp.md).

---

## 1. Visão geral

O quadro roda `passos × substeps` subpassos. A predição, a colisão e a velocidade são as fases comuns com o FEM
(`position_predict`, `position_collide`, `position_velocity`; spec 045): o mesmo programa nos dois solvers, escrito
contra o slot `bodies` (as partículas do XPBD e os nós do FEM têm o mesmo layout). As restrições são do XPBD.

```mermaid
flowchart TD
    C["**cc_*_main** (quando a topologia muda)\nColoração das arestas, dobradiças e volumes na GPU\nUm grupo de trabalho por corpo"]
    P0["**body_pieces** (a cada quadro)\nRefaz os pedaços do corpo que partiu"]
    R["**particle_rebase**\nAs partículas passam à âncora do domínio (spec 044)"]
    subgraph sub ["Subpasso (passos × substeps vezes)"]
        A["**position_predict**\nGravidade e campos → v; pred = pos + v·dt\nCinemático: até a pose do alvo"]
        H["**rod_solve**\nHaste de Cosserat inteira\nSolver direto, uma invocação por haste"]
        D["**distance_solve_body_main**\nUm grupo por corpo: arestas, dobradiças, volumes\ncor a cor (Gauss-Seidel por cor)"]
        S["**distance_solve_serial_main**\nRestrições entre corpos, uma a uma"]
        SC["**soft_self_contact**\nVértice contra triângulo, aresta contra aresta"]
        CO["**position_collide**\nSai dos sólidos; atrito; restituição"]
        V["**position_velocity**\nv = (pred − pos)/dt, amortecimento do material\nteto de velocidade; pos ← pred"]
        A --> H --> D --> S --> SC --> CO --> V
    end
    C --> P0 --> R --> sub
```

---

## 2. Os dados

| Registro             | O que guarda                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| `XPBDSoftSchema`     | por partícula: `pos` (w = 1/m; 0 = fixa), `pred`, `vel` (w = a marca do grampo), `block` (w = o registro do corpo) |
| `SoftBodyRange`      | por corpo: a faixa das partículas, das arestas, das dobradiças, dos volumes e dos segmentos da haste, e as cores de cada tipo |
| `DistanceConstraint` | aresta: `i`, `j`, comprimento de repouso, complacência α, multiplicador λ, cor, deformação de ruptura |
| `BendingConstraint`  | dobradiça: as asas `a`, `b`, a aresta comum `c`–`d`, ângulo de repouso, complacência, λ, cor, ruptura |
| `VolumeConstraint`   | tetraedro: `a`…`d`, volume de repouso, complacência V₀/K, λ, cor, os seis comprimentos de repouso dos pares, ruptura |
| `RodSegment`         | segmento da haste: `i`, `j`, a orientação (quatérnio), a inércia, as complacências, ruptura            |
| `BodyRecord`         | o material, o sono, o cinemático, o teto de velocidade (`max_speed`)                                 |

O material do corpo dá a massa (pela área no tecido, pela seção na haste), as complacências e a ruptura; o
amortecimento e a restituição são lidos na GPU pelo registro de cada partícula.

---

## 3. O multiplicador acumulado

Toda restrição do XPBD resolve, por iteração, o incremento

$$
\Delta\lambda = \frac{-C - \tilde{\alpha}\,\lambda}{\sum_i w_i \|\nabla_i C\|^2 + \tilde{\alpha}}, \qquad \tilde{\alpha} = \frac{\alpha}{\Delta t_\text{sub}^2}
$$

e acumula $\lambda \leftarrow \lambda + \Delta\lambda$ nas iterações do subpasso (zerado no começo dele). Sem o
acumulado, 4 iterações davam à mola cerca de 1000× a rigidez declarada (spec 045, T051). A correção de cada partícula é
$\Delta\mathbf{x}_i = w_i\,\Delta\lambda\,\nabla_i C$.

---

## 4. As restrições

### 4.1 Distância (arestas)

$C = |\mathbf{x}_j - \mathbf{x}_i| - L_0$. No tecido, a complacência é a de uma membrana do material,
$\alpha = 1/(E\,t)$ (t a espessura); sem material, inextensível.

### 4.2 Flexão (dobradiças)

O ângulo diedro com sinal entre os dois triângulos de uma aresta comum: $C = \theta - \theta_0$, com a diferença
levada a $(-\pi, \pi]$. Com a aresta $\mathbf{e} = \mathbf{d} - \mathbf{c}$ e as normais sem normalizar
$\mathbf{n}_1 = (\mathbf{c} - \mathbf{a}) \times (\mathbf{d} - \mathbf{a})$,
$\mathbf{n}_2 = (\mathbf{d} - \mathbf{b}) \times (\mathbf{c} - \mathbf{b})$ (Bridson et al. 2003):

$$
\nabla_a\theta = -|\mathbf{e}|\,\frac{\mathbf{n}_1}{|\mathbf{n}_1|^2}, \quad
\nabla_b\theta = -|\mathbf{e}|\,\frac{\mathbf{n}_2}{|\mathbf{n}_2|^2}, \quad
\nabla_d\theta = -(\nabla_a + \nabla_b + \nabla_c)\theta
$$

A rigidez de cada dobradiça é $k = D\,|\mathbf{e}|^2 / (A_1 + A_2)$, com $D = E\,t^3 / 12(1 - \nu^2)$ a rigidez de placa
do material: a soma das dobradiças dá a energia da placa curvada a 3 % nas malhas em grade e equiláteras. Numa chapa
rígida o Gauss-Seidel por cores converge devagar (a chapa de plástico verga 9× a viga): a flecha é publicada, e a
convergência é a C26.

### 4.3 Volume (tetraedros)

$C = V - V_0$, $V = (\mathbf{b} - \mathbf{a}) \cdot ((\mathbf{c} - \mathbf{a}) \times (\mathbf{d} - \mathbf{a}))/6$, com
complacência $V_0 / K$. Dá o `SoftBody` de volume no XPBD (`solver: 'XPBD'` com `tetrahedra`: as arestas e um volume por
tetraedro). O cubo de gelatina assenta a 14,9 cm no XPBD e 14,8 no FEM, com o mesmo material.

### 4.4 Haste de Cosserat (solver direto)

A haste é uma cadeia de pontos com um referencial material por segmento. Por segmento k, dois blocos de três linhas:

$$
\mathbf{C}_s = \mathbf{R}_k^\top(\mathbf{x}_j - \mathbf{x}_i) - l\,\mathbf{e}_3 \quad \text{(estiramento e cisalhamento)}, \qquad
\mathbf{C}_b = \operatorname{Im}(\bar{\mathbf{q}}_k\,\mathbf{q}_{k+1}) - \boldsymbol{\Omega}_0 \quad \text{(flexão e torção)}
$$

O sistema do XPBD, $(\mathbf{J}\mathbf{M}^{-1}\mathbf{J}^\top + \tilde{\boldsymbol{\alpha}})\,\Delta\boldsymbol{\lambda} = -\mathbf{C} - \tilde{\boldsymbol{\alpha}}\boldsymbol{\lambda}$,
é tridiagonal por blocos 6 × 6 na cadeia: a eliminação por blocos o resolve exato em tempo linear, numa invocação por
haste (`torsion_solve.wgsl`), com duas iterações de Newton por subpasso. O Gauss-Seidel por restrição pedia ~64
subpassos numa haste de 16 pontos; o solver direto converge com os subpassos do motor.

O `Rod` dá a massa por comprimento (densidade · π r²), a inércia de cilindro de cada segmento
($m(3r^2 + l^2)/12$ para dobrar, $m r^2/2$ para torcer), as complacências $l/(EA)$ e $l/(GA)$ no estiramento e no
cisalhamento, e $\bar{l}/(4EI)$ e $\bar{l}/(4GJ)$ na flexão e na torção ($I = \pi r^4/4$, $J = 2I$). Prender os dois
primeiros pontos engasta a haste. Sem material, a corda ideal: inextensível e sem resistir a dobrar nem a torcer.

---

## 5. A ordem por cores na GPU

As arestas, as dobradiças e os volumes de cada corpo são coloridos na GPU quando a topologia muda (um corpo entra ou
sai), não por quadro (`constraint_color.wgsl`, `ConstraintColoring`, spec 045, T074): por rodadas (Jones e Plassmann
1993), cada restrição sem cor disputa os nós dela pela chave dela (`pcg_hash` do índice: chaves únicas, o resultado não
depende da ordem das invocações); a que ganha todos os nós toma a menor cor que nenhum deles tem. Depois a contagem por
cor ordena o trecho do corpo, e a faixa recebe quantas cores há. O FEM usa o mesmo programa nos tetraedros.

O solve roda um grupo de trabalho por corpo (`distance_solve_body_main`): as invocações dividem as restrições da cor
corrente, e uma barreira separa as cores — as das arestas, depois as das dobradiças, depois as dos volumes —, por
`constraint_iterations` iterações. Os tetos: 63 cores nas arestas e nos volumes, 32 nas dobradiças; a restrição que não
acha cor abaixo do teto fica fora do solve. As restrições entre corpos (`DistanceConstraint` avulsas) vão uma a uma
numa invocação (`distance_solve_serial_main`).

---

## 6. Ruptura e pedaços

O material com `fractureStress` dá a cada ligação a deformação de ruptura $\varepsilon_r = \sigma_r / E$ (`bond_break.wgsl`,
comum com o FEM):

- a aresta esticada além de $\varepsilon_r L_0$ rompe;
- o segmento da haste rompe e perde as juntas com os vizinhos;
- a dobradiça e o tetraedro do volume caem quando um par de nós deles passa do limite.

A ligação rompida sai do solve, e a energia que ela guardava no limite ($\tfrac{1}{2}C^2/\alpha$ com C no limite) entra
na série do corpo como dissipada. O tecido não rasga (os vértices são compartilhados entre os triângulos).

O corpo que pode partir reserva `maxPieces` registros (padrão 8). A cada quadro, um grupo de trabalho por corpo conta as
ligações rompidas; quando a contagem muda, refaz os pedaços pela rotulagem por componente conexo das ligações inteiras
(`body_pieces.wgsl` com `component_label.wgsl`, a mesma conta das ilhas dos corpos rígidos) e cada partícula passa a
apontar o registro do pedaço dela. Os pedaços colidem entre si e dormem cada um por si. Passar do teto deixa o resto
no último pedaço e avisa uma vez. Custo no M4: 0,05 ms na barra de 117 nós partida em 8 (0,3 % do quadro de 60 Hz).

---

## 7. As fases comuns

- **Predição** (`position_predict`): a gravidade e os campos de força na velocidade, $\tilde{\mathbf{x}} = \mathbf{x} + \mathbf{v}\,\Delta t_\text{sub}$.
  A partícula fixa (massa zero) fica; a do corpo cinemático vai até a pose do alvo do autor (`moveTo`) em passos
  iguais; a do corpo que dorme não avança.
- **Autocontato** (`soft_self_contact`): vértice contra triângulo e aresta contra aresta, numa grade própria, com a média
  de Jacobi sobrerrelaxada (1,5).
- **Colisão** (`position_collide`): a varredura contínua desde o começo do subpasso, a saída de dentro dos sólidos da
  cena de colisão (spec 046) com o atrito do material (estático e dinâmico), e a restituição: a partícula que chega
  acima de 0,5 m/s sai com $e\,v$. A reação vai para o corpo rígido tocado.
- **Velocidade** (`position_velocity`): $\mathbf{v} = (\tilde{\mathbf{x}} - \mathbf{x})/\Delta t_\text{sub}$ com o
  amortecimento linear do material (por segundo), e o teto de velocidade do corpo (`maxSpeed`, padrão 30 m/s;
  `Infinity` sem teto): a partícula grampeada fica marcada e aparece na série de energia.

---

## 8. Opções

| Opção                       | Onde                        | Efeito                                                        |
| --------------------------- | --------------------------- | ------------------------------------------------------------- |
| `substeps`, `solverIters`   | `XPBDFlow`                  | subpassos por passo; iterações das restrições por subpasso    |
| `thickness`, `material`     | `Cloth`                     | massa por área, membrana, flexão                              |
| `radius`, `material`        | `Rod`                       | massa por comprimento, rigidez da haste                       |
| `edges`, `bends`, `rod`, `tetrahedra` | `SoftBody` (`solver: 'XPBD'`) | as restrições à mão                                 |
| `maxSpeed`                  | todo corpo mole             | teto de velocidade (m/s)                                      |
| `maxPieces`                 | `SoftBody`                  | registros reservados para os pedaços                          |
| `motion`                    | todo corpo mole             | `dynamic`, `kinematic` (`moveTo`), `static`                   |

Custo no M4 (fração do quadro de 60 Hz): a flexão abaixo do ruído; 1296 volumes, 1,8 %; a haste de 64 pontos, 0,3 %.
