# Pipeline MPM — Material Point Method

**MLS-MPM** (_Moving Least Squares Material Point Method_) com **APIC** (_Affine Particle-in-Cell_) para sólidos
elásticos e plásticos, granulares (areia, neve) e o fluido fracamente compressível. Compute shaders WGSL no estágio
`MPMFlow`, com **aritmética de ponto fixo** para as somas atômicas na grade.

Referências: Hu et al. 2018, _"A Moving Least Squares Material Point Method with Displacement Discontinuity and Two-Way
Rigid Body Coupling"_; Stomakhin et al. 2013, _"A Material Point Method for Snow Simulation"_; Klár et al. 2016,
_"Drucker-Prager Elastoplasticity for Sand Animation"_.

Quem chega aqui: `GranularBody` (areia, neve), `SoftBody` com `solver: 'MPM'` (ou só com pontos) e
`FluidBody` com `solver: 'MPM'`. O sólido e o fluido são dois pools (`MPMSoftSchema`, `MPMFluidSchema`), cada um no seu
estágio.

---

## 1. Visão geral

O MPM alterna entre uma representação **Lagrangiana** (partículas) para rastrear o material e uma **Euleriana** (grade)
para resolver a dinâmica. O ciclo roda $S$ vezes por passo.

```mermaid
flowchart TD
    R["**particle_rebase**\nAs partículas passam à âncora do domínio (spec 044)"]
    subgraph step ["Subpasso (passos × S vezes)"]
        Z["**mpm_clear_grid**"]
        A["**mpm_p2g**\nPartícula → Grade\nmassa, momento, atrito\ntensão pela lei do material + APIC"]
        B["**mpm_grid_update**\nmomento → velocidade\ngravidade e campos\nparedes; sólidos com atrito"]
        C["**mpm_g2p**\nGrade → Partícula\nv, C_p, posição, F\nretorno ao escoamento"]
        D["**mpm_particle_collision**\nA partícula que ficou dentro de um sólido volta à superfície"]
        Z --> A --> B --> C --> D
    end
    R --> step
```

---

## 2. Os dados

### 2.1 A partícula (`MPMParticle`, 144 B)

| Campo              | Significado                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| `pos.xyz`          | posição (local à âncora do domínio)                                                             |
| `vel.xyz`          | velocidade                                                                                      |
| `F_col{0,1,2}.xyz` | colunas do gradiente de deformação **elástico** $\mathbf{F}$                                    |
| `F_col0.w`         | $J = \det\mathbf{F}$                                                                            |
| `F_col1.w`         | o estado plástico: von Mises, a deformação plástica equivalente; neve, $\ln J_p$; Drucker-Prager, o volume da correção de volume |
| `F_col2.w`         | a energia dissipada pela plasticidade, por volume de repouso (J/m³)                             |
| `C_col{0,1,2}.xyz` | colunas do campo afim APIC $\mathbf{C}_p$                                                       |
| `C_col0.w`         | a marca do escoamento (o grão que ainda cede; lida pelo sono)                                   |
| `block`            | o bloco da posição (spec 044); `block.w` = o registro do corpo                                  |

### 2.2 O material de cada corpo (`MPMMaterialRow`)

Uma linha por registro de corpo, na tabela do estágio (`MaterialTable`), calculada na CPU quando um corpo ou um material
entra, sai ou muda — nunca por quadro. A partícula a indexa pelo `block.w`: a massa ($\rho_0 s^3$), o módulo
volumétrico e a viscosidade (fluido), $\mu$ e $\lambda$ (sólido), o atrito dinâmico, a marca de estático, a lei e os
três parâmetros dela (`plastic_a`, `plastic_b`, `plastic_c`). Dois corpos de materiais diferentes convivem no mesmo
pool. O volume de repouso ($s^3$) e o espaçamento são um só por domínio (`ParticlePhysics`).

### 2.3 O nó da grade (`MPMGridNode`)

| Campo           | Significado                                                       |
| --------------- | ----------------------------------------------------------------- |
| `mass_i32`      | massa em ponto fixo                                               |
| `mom_x/y/z_i32` | momento em ponto fixo                                             |
| `friction_i32`  | Σ massa × atrito dinâmico das partículas do sólido que caem no nó |
| `vel`           | velocidade normalizada (escrita pela atualização da grade)        |

---

## 3. Função de peso B-Spline quadrática

### 3.1 Peso 1D

Para uma partícula na posição fracionária $f_x$ em relação ao nó base:

$$
w_0(f_x) = \tfrac{1}{2}(1.5 - f_x)^2, \qquad
w_1(f_x) = \tfrac{3}{4} - (f_x - 1)^2, \qquad
w_2(f_x) = \tfrac{1}{2}(f_x - 0.5)^2
$$

As três funções formam uma **partição da unidade**: $w_0 + w_1 + w_2 = 1$.

### 3.2 Peso e gradiente 3D

Produto das funções 1D em cada eixo (suporte de $3^3 = 27$ nós), com o gradiente pré-dividido por $dx$:

$$
w_{i,p} = w_{x,a}\, w_{y,b}\, w_{z,c}, \qquad
\mathbf{o} = (\mathbf{x}_p - \mathbf{x}_\text{grade})/dx, \quad \mathbf{b} = \lfloor \mathbf{o} - 0.5 \rfloor, \quad \mathbf{f} = \mathbf{o} - \mathbf{b}
$$

---

## 4. As leis do material

A lei vem do material do corpo (spec 045, T081; `mpmLawOf`), uma por material:

| Lei            | Quando                                  | Tensão (Kirchhoff $\boldsymbol{\tau} = \mathbf{P}\mathbf{F}^\top$)               | Retorno no G2P                       |
| -------------- | --------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------ |
| elástica       | nenhum dos abaixo                       | Neo-Hookeano: $\mathbf{P} = \mu(\mathbf{F} - \mathbf{F}^{-\top}) + \lambda \ln J\, \mathbf{F}^{-\top}$ | —                    |
| neve           | `criticalCompression` ou `criticalStretch` | corotacional fixo endurecido: $2\mu_h(\mathbf{F} - \mathbf{R})\mathbf{F}^\top + \lambda_h J(J-1)\mathbf{I}$ | valores singulares presos |
| von Mises      | `yieldStress`                           | Hencky: $\mathbf{U}(2\mu\boldsymbol{\varepsilon} + \lambda\,\mathrm{tr}\,\boldsymbol{\varepsilon}\,\mathbf{I})\mathbf{U}^\top$ | raio de von Mises   |
| Drucker-Prager | `frictionAngle`                         | Hencky                                                                           | cone de Drucker-Prager               |
| fluido         | o pool do fluido                        | $\tau = K J (J - 1)\mathbf{I} + J\mu_v(\mathbf{C} + \mathbf{C}^\top)$            | $\mathbf{F} = J^{1/3}\mathbf{I}$     |

A decomposição $\mathbf{F} = \mathbf{U}\,\mathrm{diag}(\mathbf{s})\,\mathbf{V}^\top$ é a SVD por Jacobi (6 varreduras,
orçamento fixo); $\boldsymbol{\varepsilon} = \ln\mathbf{s}$ é a deformação de Hencky.

### 4.1 O retorno ao escoamento (`mpm_plastic_return`)

No G2P, depois de atualizar $\mathbf{F}$, a partícula volta à superfície de escoamento; $\mathbf{F}$ guarda só a parte
elástica, e o estado plástico e a energia dissipada seguem na partícula. O mesmo retorno de von Mises serve ao
[FEM](./pipeline_fem.md).

- **von Mises** ($a = \sigma_y$, $b = H$): a parte desviadora $|\hat{\boldsymbol{\varepsilon}}|$ volta ao raio
  $\sqrt{2/3}\,(\sigma_y + H\alpha)/(2\mu)$, com
  $\Delta\gamma = (2\mu|\hat{\boldsymbol{\varepsilon}}| - \sqrt{2/3}(\sigma_y + H\alpha))/(2\mu + 2H/3)$ e
  $\alpha \mathrel{+}= \sqrt{2/3}\,\Delta\gamma$.
- **Neve** ($a = \theta_c$, $b = \theta_s$, $c = \xi$; Stomakhin et al. 2013): os valores singulares presos em
  $[1 - \theta_c, 1 + \theta_s]$; $\ln J_p$ ganha $\ln(J_\text{tent}/J_\text{novo})$; $\mu$ e $\lambda$ crescem por
  $e^{\xi(1 - J_p)}$ **até o teto de 20×** (`MPM_SNOW_HARDENING_MAX`: a neve a 70 % do volume com ξ = 10). Sem o teto, o
  bloco solto chegou a 7,5× com a onda elástica 2,75× a do passo.
- **Drucker-Prager** ($a = \alpha$, $b$ = a tensão média de tração no vértice, $c\cot\varphi$; Klár et al. 2016): em
  Hencky deslocado pelo vértice, a tração volta ao vértice e a compressão fora do cone volta à superfície dele. O cone é
  **casado com Mohr-Coulomb em deformação plana**: $\sqrt{J_2} + B\,I_1 \le c'$ com
  $B = \tan\varphi / \sqrt{9 + 12\tan^2\varphi}$ e $\alpha = \sqrt{2}\,B$. O cone externo de Klár (o da compressão
  triaxial) deixa o talude 7° a 9° acima do atrito declarado; casado em deformação plana, o ângulo de repouso é o
  declarado.
- **Correção de volume de Klár** (§7.3): o estado guarda o volume (logarítmico) que o grão ganhou além do vértice;
  somado ao traço, o grão solto só volta a ter tensão depois de compactado de novo. Sem ela, o grão expandido escorre
  como líquido e o monte nunca para.

A energia dissipada é a elástica de tentativa menos a projetada (≥ 0). O grão que cede mais que 0,5 por segundo
(`MPM_FLOW_RATE`) fica marcado e mantém o corpo acordado: só pela velocidade, o monte dormia no meio do desmoronamento.

---

## 5. P2G — Partícula → Grade (`mpm_p2g`)

Cada invocação processa uma partícula e soma nos 27 nós vizinhos a massa, o momento e, no sólido, o atrito:

$$
\Delta m_i = w_{i,p}\, m_p, \qquad
\Delta \mathbf{mom}_i = w_{i,p}\, m_p \left(\mathbf{v}_p + \mathbf{C}_p (\mathbf{x}_i - \mathbf{x}_p)\right) - \Delta t\, V_0^p\, \boldsymbol{\tau}\, \nabla w_{i,p}
$$

com a massa e as constantes da linha do material do corpo. O segundo termo é a força interna discretizada.

---

## 6. Atualização da grade (`mpm_grid_update`)

1. **Normalização**: $\mathbf{v}_i = \mathbf{mom}_i / m_i$.
2. **Forças externas**: a gravidade e os campos de força na posição do nó (spec 009).
3. **Paredes** (slip-wall, margem de 3 células): a componente que sai da grade é zerada. No domínio aberto, sem paredes.
4. **Sólidos da cena** (spec 046): o nó dentro ou junto de um sólido perde a velocidade que entra nele (a faixa de meia
   célula no sólido fixo, um quarto no corpo que se move, C14) e a tangencial pelo cone de Coulomb, com o atrito do nó
   (a média do das partículas que caem nele, pesada pela massa) combinado com o do corpo dono. O corpo rígido recebe o
   impulso oposto. O fluido do MPM fica sem atrito de Coulomb (a viscosidade segura junto à parede); a restituição no nó
   é zero — o quique do MPM vem da elasticidade do material.

---

## 7. G2P — Grade → Partícula (`mpm_g2p`)

$$
\mathbf{v}_p = \sum_i w_{i,p}\, \mathbf{v}_i, \qquad
\mathbf{C}_p = \frac{4}{dx^2} \sum_i w_{i,p}\, \mathbf{v}_i \otimes (\mathbf{x}_i - \mathbf{x}_p), \qquad
\mathbf{x}_p \leftarrow \mathbf{x}_p + \Delta t\, \mathbf{v}_p, \qquad
\mathbf{F}_p \leftarrow (\mathbf{I} + \Delta t\, \mathbf{C}_p)\, \mathbf{F}_p
$$

**Identidade central do MLS-MPM:** $\mathbf{C}_p$ é ao mesmo tempo o campo afim de transferência e o gradiente de
velocidade. Depois vem o retorno ao escoamento (§4.1) no sólido, ou $\mathbf{F} = J^{1/3}\mathbf{I}$ no fluido.

**Estático e sono.** O corpo estático (a marca na linha) fica parado desde o primeiro quadro. O corpo que dorme não se
move, e a massa dele segue na grade, como obstáculo. Ele **acorda pela grade** (spec 045, T096): quando a grade em volta
da partícula foi movida por outro corpo acima da velocidade de sono (5 cm/s, ou o dobro da gravidade de um subpasso, o
maior), a partícula recebe essa velocidade, a marca do sono a vê, e o corpo acorda no quadro seguinte.

---

## 8. O passo estável

O passo do MPM é o menor entre o do domínio (`ParticlePhysics.mpmStableDt`) e o de cada material presente
(`mpmStableDtOf`; spec 045, T084):

- **sólido**: $0{,}3\,dx / \sqrt{(\lambda + 2\mu)/\rho}$, a onda elástica mais rápida do material; na neve, com a
  rigidez do teto do endurecimento (20×);
- **fluido**: $0{,}3\,dx / c$ (a velocidade do som do domínio), e a restrição difusiva $dx^2\rho/(6\mu_v)$ da
  viscosidade do material.

Antes, o passo saía só do domínio e um corpo mais rígido que ele passava do passo. Medido (`mechanics`, caso `passo`):
o bloco de von Mises, o monte de areia e o bloco de neve soltos de 12 cm, por 10 s — a soma das energias com a
dissipada nunca sobe mais que 0,03 % da queda; nenhuma partícula sai do domínio; a neve endureceu até 7,1×.

---

## 9. Aritmética de ponto fixo

A GPU não tem `atomicAdd` em `f32`. As parcelas viram `i32` **arredondadas** (não truncadas):

$$
x_\text{i32} = \operatorname{round}(x_\text{f32} \cdot \text{fs}), \qquad \text{fs} = \frac{1{,}25\times10^{6}}{m_\text{max}}
$$

com $m_\text{max}$ a maior massa de partícula dos materiais presentes (`MPM_FIXED_UNITS`). A escala pela massa dá a
mesma resolução de velocidade e a mesma folga (~200 m/s por nó antes de transbordar o `i32`) em qualquer espaçamento e
densidade; no domínio padrão (5 cm, 1000 kg/m³: 0,125 kg) ela é 1e7, a escala fixa de antes. Com a escala fixa e o
truncamento para o zero, os grãos leves (0,3 g, de 5 mm) tinham poucas unidades por parcela, e o truncamento de 27
parcelas por nó a cada subpasso freava a grade com a ordem da gravidade (a coluna de areia ficava em pé).

---

## 10. Energia

A série do corpo (`SoftEnergyFlow`, fonte `mpm`): a cinética e a potencial com a massa do material de cada partícula, a
elástica $V_0\,\psi(\mathbf{F})$ pela lei do material (o mesmo modelo do P2G) e a dissipada $V_0 \times$ `F_col2.w`. No
fluido do MPM, a energia de compressão $V_0 K/2\,(J - 1)^2$.

---

## 11. Parâmetros e limiares

| Parâmetro                               | Onde                | Efeito                                                       |
| --------------------------------------- | ------------------- | ------------------------------------------------------------ |
| `particleSpacing`, `domainMin/Max`, `bounds` | `ParticlePhysics` | o espaçamento $s$, a célula $dx = 2s$, a grade, as paredes  |
| `speedOfSound`                          | `ParticlePhysics`   | a onda do fluido e o módulo volumétrico ($\rho c^2$)         |
| `youngModulus`, `poissonRatio`, `density` | `MechanicalMaterial` | $\mu$, $\lambda$, a massa da partícula                     |
| `yieldStress`, `hardening`              | `MechanicalMaterial` | von Mises                                                   |
| `frictionAngle`, `cohesion`             | `MechanicalMaterial` | Drucker-Prager (areia)                                      |
| `criticalCompression`, `criticalStretch`, `hardeningExponent` | `MechanicalMaterial` | neve                     |
| `friction`                              | `MechanicalMaterial` | o atrito do nó contra os sólidos                            |
| `substeps`                              | `MPMFlow`           | o mínimo de subpassos (o passo estável pode pedir mais)      |

Medidos no M4 (`mechanics`): o monte de areia com φ de 20°, 30° e 40° fica a 21,6°, 31,3° e 37,3° (limite ±4°, grãos de
5 mm); a neve solta compacta ($\ln J_p$ médio −0,08, 1,1 cm mais baixa que o gêmeo elástico); o bloco de von Mises fica
a 12,9 cm contra 15,0 do gêmeo elástico.
