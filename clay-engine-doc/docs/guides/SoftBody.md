# Corpos moles: as abordagens

As principais abordagens para corpos deformáveis, e o que o motor usa de cada uma (spec 045).

---

## 1. Massa-mola

Cada aresta da malha é uma mola: F = k·(|Δp| − L₀)·n̂, integrada de forma explícita.

**Prós:** simples, paralela por partícula.
**Contras:** instável para k alto (a rigidez pede passos pequenos), não conserva volume, k não é o módulo de Young.

**No motor:** só como `SpringConstraint` entre corpos rígidos. Os corpos moles não usam molas explícitas.

---

## 2. XPBD

Restrições resolvidas por projeção das posições, com complacência α (o inverso da rigidez) e o multiplicador acumulado
no subpasso.

**Prós:** estável, α vem do material (E, ν, espessura, raio), paralelo por cores.
**Contras:** numa chapa muito rígida, o Gauss-Seidel por cores converge devagar (C26).

```mermaid
flowchart TD
    Pred["1. Predição (comum com o FEM)\npred = pos + v·dt, gravidade e campos"]
    Solve["2. Restrições do corpo, cor a cor\narestas, dobradiças, volumes; haste pelo solver direto\nλ acumulado: Δλ = (−C − α̃λ) / (Σ w|∇C|² + α̃)"]
    Contact["3. Autocontato e colisão (comuns com o FEM)"]
    Vel["4. Velocidade (comum com o FEM)\nv = (pred − pos)/dt, amortecimento do material\npos = pred"]

    Pred --> Solve --> Contact --> Vel
    Solve -->|"iterações por subpasso"| Solve
```

**No motor:** `Cloth` (arestas e flexão entre triângulos), `Rod` (haste de Cosserat, resolvida inteira pelo solver
direto de Deul et al. 2018) e o `SoftBody` de arestas, dobradiças ou volumes (`solver: 'XPBD'`). Ver
[Pipeline XPBD](./pipeline_xpbd.md).

---

## 3. FEM

Divide o corpo em tetraedros e calcula a tensão de cada um pelo gradiente de deformação. Base da simulação de
engenharia.

**Prós:** fisicamente correto; os parâmetros são o módulo de Young e o coeficiente de Poisson.
**Contras:** pede malha de volume (não só a superfície); custo maior.

**No motor:** o padrão do `SoftBody` com `tetrahedra`. O Neo-Hookeano estável por restrições de XPBD (Macklin e Müller
2021), o escoamento de von Mises que move a forma de repouso e a ruptura do elemento. As fases de predição, colisão e
velocidade são as do XPBD. Ver [Pipeline FEM](./pipeline_fem.md).

---

## 4. Shape matching

Não usa restrições por aresta: calcula a transformação rígida mais próxima do estado deformado e puxa as partículas
para ela.

**Prós:** muito estável e rápido.
**Contras:** não é fisicamente correto; a deformação é visual, não mecânica.

**No motor:** não usado.

---

## 5. MPM

Híbrido partícula-grade: as partículas carregam o material, a grade resolve as forças. Usado em neve (Frozen), água e
areia.

**Prós:** grandes deformações, fratura, fluidos e granulares no mesmo método.
**Contras:** memória da grade 3D; o passo estável cai com a rigidez do material.

**No motor:** o `GranularBody` (areia por Drucker-Prager, neve de Stomakhin), o `SoftBody` só com pontos (ou
`solver: 'MPM'`) e o fluido do MPM. A lei vem do material: elástica, von Mises, neve ou Drucker-Prager. Ver
[Pipeline MPM](./pipeline_mpm.md).

---

## Como escolher

O autor escolhe o tipo, não o método: o motor dá o solver padrão de cada tipo, e `solver` troca quando faz sentido.

```mermaid
flowchart LR
    subgraph Tipos
        Cloth["Cloth\ntecido, casca"]
        Rod["Rod\nhaste, corda"]
        Soft["SoftBody\nvolume deformável"]
        Gran["GranularBody\nareia, neve"]
    end
    subgraph Solvers
        XPBD["XPBD\nposição, por cores"]
        FEM["FEM\ntetraedros"]
        MPM["MPM\npartícula e grade"]
    end
    Cloth --> XPBD
    Rod --> XPBD
    Soft -->|"tetraedros (padrão)"| FEM
    Soft -->|"arestas, dobradiças, haste;\nou solver: 'XPBD'"| XPBD
    Soft -->|"só pontos;\nou solver: 'MPM'"| MPM
    Gran --> MPM
```

| Quero                                            | Tipo e solver                                       |
| ------------------------------------------------ | --------------------------------------------------- |
| um pano, uma bandeira, uma casca fina            | `Cloth` (XPBD)                                      |
| uma corda, um cabo, uma haste que torce          | `Rod` (XPBD, haste de Cosserat)                     |
| uma gelatina, uma borracha, uma espuma que amassa| `SoftBody` com tetraedros (FEM)                     |
| um volume que se desfaz, se espalha ou parte em grãos | `SoftBody` com `solver: 'MPM'`                 |
| areia, neve                                      | `GranularBody` (MPM)                                |
| uma barra que parte                              | `SoftBody` ou `Rod` com `fractureStress` (XPBD, FEM)|

O mesmo cubo elástico, com o mesmo material, assenta a 14,8 cm no FEM, 14,9 no XPBD e 17,2 no MPM (smoke `bodyTypes`,
caso `solver-trocado`). A tabela das propriedades que cada solver lê está em
[Physics Flows](./physics_flows.md#quem-lê-o-quê).
