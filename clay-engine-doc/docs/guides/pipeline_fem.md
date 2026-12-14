# Pipeline FEM — Corpos deformáveis por elementos finitos

**Finite Element Method com XPBD** para volumes deformáveis: tetraedros lineares (T4) e o material Neo-Hookeano
estável, mais o escoamento de von Mises e a ruptura do elemento. Tudo em compute shaders WGSL, no estágio `FEMFlow`.
É o solver padrão do `SoftBody` com `tetrahedra`.

Referências: Macklin e Müller 2021, _"A Constraint-based Formulation of Stable Neo-Hookean Materials"_; Macklin,
Müller e Chentanez 2016, _"XPBD"_.

---

## 1. Visão geral

A predição, a colisão, a velocidade, o autocontato, a coloração, a ruptura e os pedaços são os mesmos programas do
[XPBD](./pipeline_xpbd.md) (as fases comuns da spec 045; os nós do FEM têm o layout das partículas do XPBD). Próprios do
FEM são o solve elástico dos tetraedros e o fim do passo de cada elemento.

```mermaid
flowchart TD
    C["**cc_fem_main** (quando a topologia muda)\nColoração dos tetraedros na GPU"]
    P0["**body_pieces** (a cada quadro)\nRefaz os pedaços do corpo que partiu"]
    R["**particle_rebase**\nOs nós passam à âncora do domínio"]
    subgraph sub ["Subpasso (passos × substeps vezes)"]
        A["**position_predict**\nGravidade e campos; pred = pos + v·dt"]
        B["**fem_solve_main**\nUm grupo por corpo, cor a cor\nRestrição desviadora e hidrostática"]
        SC["**soft_self_contact**"]
        CO["**position_collide**"]
        V["**position_velocity**\nAmortecimento do material, por segundo"]
        E["**fem_element_end_main** (no último subpasso de cada passo)\nRuptura e escoamento do elemento"]
        A --> B --> SC --> CO --> V --> E
    end
    C --> P0 --> R --> sub
```

Com tetraedros na cena, o `FEMFlow` usa `elasticSubsteps` subpassos por passo (padrão 10); sem tetraedros,
`substeps` (padrão 1), e os nós só caem e colidem.

---

## 2. O elemento

Cada tetraedro (`FEMElement`) guarda os quatro nós, as três linhas $\mathbf{q}_0, \mathbf{q}_1, \mathbf{q}_2$ da inversa
da matriz de repouso $\mathbf{D}_m^{-1}$, o volume de repouso $V$, os parâmetros de Lamé $\mu$ e $\lambda$ do material,
a cor, o escoamento e o endurecimento, o estado plástico (a deformação plástica equivalente e a energia dissipada por
volume de repouso), a deformação de ruptura e a energia liberada ao cair.

O gradiente de deformação:

$$
\mathbf{F} = \sum_{j=1}^{3} (\mathbf{p}_j - \mathbf{p}_0) \otimes \mathbf{q}_{j-1}
$$

$\mathbf{F} = \mathbf{I}$ no repouso; $J = \det\mathbf{F}$ é a razão de volume.

As constantes vêm do material do corpo (`lameOf`: $\mu = E/2(1+\nu)$, $\lambda = E\nu/(1+\nu)(1-2\nu)$). A massa de
cada nó, sem `mass`, sai da densidade do material e do volume dos tetraedros em volta.

---

## 3. O solve elástico (Neo-Hookeano estável)

Duas restrições por tetraedro (Macklin e Müller 2021), com o repouso $\mathbf{F} = \mathbf{I}$ no mínimo da soma:

| Restrição    | $C$                                         | Complacência     | Gradiente no nó $j$          |
| ------------ | ------------------------------------------- | ---------------- | ---------------------------- |
| desviadora   | $C_D = \|\mathbf{F}\|_F$                    | $1/(\mu V)$      | $(\mathbf{F}\,\mathbf{q}_{j-1})/\|\mathbf{F}\|_F$ |
| hidrostática | $C_H = \det\mathbf{F} - (1 + \mu/\lambda)$  | $1/(\lambda V)$  | $\operatorname{cof}(\mathbf{F})\,\mathbf{q}_{j-1}$ |

O gradiente do nó 0 é menos a soma dos outros. A matriz dos cofatores vale também com o elemento invertido. Cada
restrição dá

$$
\Delta\lambda = \frac{-C}{\sum_i w_i\|\mathbf{g}_i\|^2 + \alpha/\Delta t_\text{sub}^2}, \qquad \Delta\mathbf{p}_i = w_i\,\Delta\lambda\,\mathbf{g}_i
$$

numa passada por subpasso (λ parte de zero: passos pequenos). A desviadora é resolvida primeiro e a hidrostática com as
posições já corrigidas.

**Paralelismo.** Os tetraedros de cada corpo são coloridos na GPU quando o corpo entra (`constraint_color.wgsl`, o
mesmo programa do XPBD; até 63 cores por corpo) e ordenados por cor. O solve roda um grupo de trabalho por corpo
(`FEMBody`): as invocações dividem os elementos da cor corrente e uma barreira separa as cores (Gauss-Seidel por cor) —
um despacho por subpasso. O corpo que dorme sai do solve inteiro.

---

## 4. O fim do passo: escoamento e ruptura

No último subpasso de cada passo, uma invocação por elemento roda sobre as posições já resolvidas (no meio dos
subpassos o XPBD ainda não convergiu):

1. **Ruptura** (material com `fractureStress`; spec 045, T090). O elemento cujo maior estiramento principal (o maior
   valor singular de $\mathbf{F}$, `mpm_svd`) passa de $1 + \varepsilon_r$, com $\varepsilon_r = \sigma_r/E$, cai: sai
   do solve, e a energia elástica dele, escalada ao limite, entra na série como dissipada.
2. **Escoamento** (material com `yieldStress`; T082). O retorno de von Mises com endurecimento linear sobre a
   deformação de Hencky — `mpm_plastic_return`, o mesmo do MPM — dá o gradiente elástico projetado $\mathbf{F}_e$. O
   escoamento move a forma de repouso: a inversa de repouso passa a $\mathbf{D}_m^{-1}\mathbf{F}^{-1}\mathbf{F}_e$, e o
   elemento descarregado fica na forma nova. O fluxo é isocórico (o volume de repouso fica). Perto da inversão
   ($\det\mathbf{F} < 0{,}05$) o elemento segue elástico naquele passo. A energia dissipada vai para o elemento.

O elemento caído deixa de ligar os nós dele: o corpo que parte se divide em pedaços pela rotulagem comum
(`body_pieces.wgsl`, `component_label.wgsl`), cada pedaço com o seu registro, dentro dos `maxPieces` reservados.

---

## 5. As fases comuns

Ver [Pipeline XPBD §7](./pipeline_xpbd.md#7-as-fases-comuns): a predição (gravidade, campos, cinemático, sono), o
autocontato, a colisão com os sólidos (atrito e restituição do material, reação nos corpos rígidos) e a velocidade
(o amortecimento do material por segundo, o mesmo do XPBD; o teto de velocidade do corpo).

---

## 6. Opções e limiares

| Opção                            | Onde       | Efeito                                                   |
| -------------------------------- | ---------- | -------------------------------------------------------- |
| `elasticSubsteps`                | `FEMFlow`  | subpassos por passo com tetraedros (padrão 10)           |
| `substeps`                       | `FEMFlow`  | subpassos sem tetraedros (padrão 1)                      |
| `tetrahedra`, `material`         | `SoftBody` | os elementos; Young, Poisson, densidade, escoamento, endurecimento, ruptura |
| `elastic`                        | `SoftBody` | Young e Poisson à mão (o resto vem do material)          |
| `maxPieces`, `maxSpeed`, `motion`| `SoftBody` | pedaços, teto de velocidade, tipo de movimento           |

Medidos no M4: o cubo de gelatina assenta a 14,8 cm (o mesmo material no XPBD, 14,9); o bloco de von Mises solto fica
amassado a 14,0 cm contra 15,5 do gêmeo elástico. O FEM rígido para o tamanho do elemento respira ~8 % na entrada (C28,
anterior à spec 045).
