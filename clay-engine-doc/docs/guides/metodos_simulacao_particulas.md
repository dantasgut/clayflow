# Métodos de Simulação de Partículas

Comparativo técnico de métodos de simulação baseados em partículas relevantes para a engine, com foco em viabilidade de implementação GPU e roadmap de integração.

---

## Tabela Comparativa

| Método | Tipo | Fenômenos alvo | Paralelismo GPU | Complexidade por partícula | Conservação de massa | Pressão compressível | Malha auxiliar |
|--------|------|---------------|----------------|---------------------------|---------------------|---------------------|----------------|
| **FLIP / APIC** | Híbrido partícula-grade | Fluidos incompressíveis, superfícies livres | Alta — kernels P2G/G2P, pressure Jacobi | O(k³) por partícula (stencil) | Boa (com APIC) | Não (proj. divergência-zero) | Grid Euleriano |
| **SPH** | Lagrangiano puro | Fluidos, superfícies livres, corpos moles | Média — neighbor search com hash | O(k) por partícula | Boa | Sim (weakly compressible) | Nenhuma |
| **PBD** | Baseado em posição | Tecidos, cordas, soft bodies, ragdoll | Alta — solver Gauss-Seidel / Jacobi | O(k) por constraint | Aproximada | Não | Nenhuma |
| **PBF** | Baseado em posição (fluido) | Fluidos incompressíveis interativos | Alta — densidade Jacobi por iteração | O(k) por partícula | Boa (iterativa) | Não | Nenhuma |
| **MPS** | Semi-implícito (Lagrangiano) | Sloshing, impacto livre, fluidos viscosos | Baixa — sistema linear global | O(k²) por partícula | Excelente | Não | Nenhuma |
| **LBM** | Grade de Boltzmann | Fluxo incompressível, aerdinâmica | Muito alta — totalmente local | O(1) por célula | Exata | Sim (pseudo) | Grid fixo |

---

## FLIP / APIC — Fluid-Implicit-Particle / Affine Particle-in-Cell

**Princípio:** Partículas transportam quantidade de movimento; a grade Euleriana resolve a pressão (projeção incompressível). APIC estende FLIP com transferência afim: cada partícula carrega um mini-tensor de velocidade local, eliminando o ruído típico do FLIP puro.

**Pipeline típico:**
1. **P2G** — acumular massa + momentum das partículas na grade
2. **Grid update** — adicionar forças, aplicar condições de contorno
3. **Pressure solve** — resolver ∇·u = 0 (Jacobi ou Multigrid)
4. **G2P** — interpolar velocidades de volta para as partículas (FLIP: blend PIC/FLIP; APIC: reconstrução afim)
5. **Advect** — mover partículas com RK2

**Prós:**
- Superfícies livres naturais (rastreio de nível implícito)
- APIC elimina dissipação numérica excessiva
- Sem instabilidade numérica por time step moderado

**Contras:**
- Pressure solve global (PCG/Jacobi) é gargalo GPU
- Precisa de grid Euleriano (overhead de memória)
- Reconstrução de superfície (Marching Cubes) custosa

**Relevância para o engine:** Método preferido para simulação de água e fluidos realistas. Pressure solve com Jacobi iterativo é viável em WebGPU (já temos precedente no MPM). MPM atual pode ser visto como progenitor — adaptar P2G/G2P existente para campo de pressão divergência-zero.

---

## SPH — Smoothed Particle Hydrodynamics

**Princípio:** Cada partícula representa um volume de fluido; propriedades são estimadas por interpolação ponderada por kernel W(r,h) sobre os vizinhos dentro do raio de suavização h.

**Equações chave:**
- Densidade: ρᵢ = Σⱼ mⱼ W(rᵢⱼ, h)
- Pressão (EOS): p = k(ρ − ρ₀) (weakly compressible)
- Aceleração: aᵢ = −Σⱼ mⱼ (pᵢ/ρᵢ² + pⱼ/ρⱼ²) ∇W

**Prós:**
- Puramente Lagrangiano — sem grade, sem alocação dinâmica
- Superfícies livres triviais
- Simples de implementar; cada partícula independente (após neighbor search)

**Contras:**
- Neighbor search: hash grid (O(N log N) build, O(k) query) — custo dominante
- Compressibilidade espúria: ondas de pressão artificiais
- Time step restrito por CFL

**Relevância para o engine:** implementado (`SPHFlow`, `FluidBody` com `solver: 'SPH'`). Lê o material de cada corpo;
na interface entre dois líquidos de densidades diferentes a conta é a da densidade de número (Solenthaler e Pajarola
2008). A busca de vizinhos na GPU serve ao SPH e ao PBF.

---

## PBD — Position Based Dynamics

**Princípio:** Em vez de integrar forças, as posições são corrigidas diretamente para satisfazer constraints geométricas (distância, volume, ângulo). Extended PBD (XPBD) introduz compliance α para controle independente de rigidez/time step.

**Presente no motor** como `XPBDFlow` (spec 045): o `Cloth` (arestas e flexão entre triângulos), o `Rod` (haste de
Cosserat pelo solver direto) e o `SoftBody` de arestas, dobradiças ou volumes. O XPBD aqui é PBD com complacência e o
multiplicador acumulado no subpasso. O FEM usa as mesmas fases de predição, colisão e velocidade.

**Prós:**
- Incondicionalmente estável
- Controle intuitivo de rigidez por compliance (vinda do material: E, ν, espessura, raio)
- Alta paralelizabilidade (coloração do grafo)

**Contras:**
- Não conserva quantidade de movimento exatamente
- Numa chapa muito rígida, o Gauss-Seidel por cores converge devagar (C26)
- Fluidos com PBD puro convergem lentamente

**Relevância para o engine:** implementado. A coloração das restrições roda na GPU, um grupo de trabalho por corpo,
quando a topologia muda (`constraint_color.wgsl`); a ruptura das ligações e os pedaços também (ver
[Pipeline XPBD](./pipeline_xpbd.md)).

---

## PBF — Position Based Fluids

**Princípio:** Aplica PBD a fluidos: constraint de incompressibilidade Cᵢ = ρᵢ/ρ₀ − 1 = 0. Cada iteração corrige posições para atingir densidade alvo, com tensão superficial via vorticity confinement e viscosidade XSPH.

**Prós:**
- Mesmo pipeline que PBD — reutiliza solver
- Interativo (real-time com 10k–100k partículas)
- Fácil de mesclar com tecidos e rigid bodies (mesmo framework)

**Contras:**
- Neighbor search necessário (mesma infraestrutura SPH)
- Compressibilidade residual (iterações limitadas)
- Sem conservação rigorosa de momento

**Relevância para o engine:** implementado (`PBFFlow`), com a busca de vizinhos comum ao SPH. É o solver padrão do
`FluidBody` (`DEFAULT_FLUID_SOLVER`, spec 045): o PBF e o SPH passam nos mesmos casos de referência, e no empate fica o
PBF. Lê do material de cada corpo a densidade, a viscosidade (o termo de Müller et al. 2003, o mesmo do SPH), a tensão
superficial, o ângulo de contato e a restituição.

---

## MPS — Moving Particle Semi-Implicit

**Princípio:** Método Lagrangiano com pressão implícita — resolve sistema linear ∇²p = f por PPE (Particle Pressure Equation). Desenvolvido para engenharia naval (sloshing, impacto de ondas).

**Prós:**
- Pressão implícita → time steps maiores que SPH explícito
- Excelente conservação de massa e incompressibilidade

**Contras:**
- Sistema linear global — difícil de paralelizar em GPU (requer solver esparso: CG, AMG)
- Complexidade de implementação alta
- Menos comum em tempo real

**Relevância para o engine:** Baixa para tempo real. Solver esparso global (CSR + CG GPU) seria infraestrutura reutilizável, mas custo de desenvolvimento é alto. Não recomendado como próximo passo.

---

## LBM — Lattice Boltzmann Method

**Princípio:** Discretiza a equação de Boltzmann em uma grade cartesiana com velocidades discretas (modelo D3Q19 ou D3Q27). Evolução = streaming + colisão local — completamente local, sem resolver sistemas lineares.

**Pipeline:**
1. **Collision** — relaxação para equilíbrio Maxwelliano (BGK)
2. **Streaming** — propagar distribuições para células vizinhas
3. Extração de ρ, u das distribuições (macroscópico)

**Prós:**
- Trivialmente paralelizável — zero dependência global
- Excelente para fluxo incompressível em geometrias complexas
- Implementação GPU extremamente eficiente (tudo local)

**Contras:**
- Grid fixo — difícil capturar superfícies livres
- Compressibilidade artificial limitante (Ma << 1)
- Alta memória: D3Q27 = 27 floats por célula
- Coupling com partículas não trivial

**Relevância para o engine:** Ideal para fumaça, aerdinâmica, vento — fluidos sem superfície livre visível. Integração com renderer por velocidade de grade → campo de partículas advectadas (GPU particle system). Prioridade média.

---

## Situação no motor

| Método | Situação | Onde |
|--------|----------|------|
| **PBF** | implementado; padrão do líquido | `PBFFlow` |
| **SPH (WCSPH)** | implementado | `SPHFlow` |
| **PBD/XPBD** | implementado | `XPBDFlow` (`Cloth`, `Rod`, `SoftBody`) |
| **MPM (MLS-MPM, APIC)** | implementado: sólido elástico e plástico, areia, neve, fluido | `MPMFlow` (`GranularBody`, `SoftBody`, `FluidBody`) |
| **FLIP/APIC** | não implementado; a água realista em grande escala é da spec 029 | — |
| **LBM** | não implementado; a fumaça e o fogo são do gás em grade (abaixo) | — |
| **Gás em grade** (velocidade nas faces, transporte conservativo, projeção) | implementado: fumaça e fogo em blocos esparsos, com as partículas como fontes e traçadores (spec 047) | `GasFlow` (`GasVolume`) |
| **Dinâmica molecular** (forças entre pares, Verlet de velocidade, Langevin) | implementado: Lennard-Jones, força elétrica de curto e de longo alcance (soma por árvore), ligações, ligações rígidas (spec 047) | `PairFlow` (`PairBody`) |
| **Metropolis** (amostragem de uma densidade) | implementado: as partículas de efeito amostram um campo de densidade (spec 047) | `EmitterFlow` (`ParticleSystem({ sample })`) |
| **MPS** | não recomendado (solver esparso global) | — |

---

## Relação com o pipeline atual

Cada solver é um `Flow` registrado por factory com o esquema das partículas do seu pool (ver
[Physics Flows](./physics_flows.md)); o autor cria o corpo pelo tipo, e o Flow do solver entra na cena com o primeiro
corpo:

```
Solvers de corpos (DEFAULT_SOLVER_REGISTRATIONS)
├── LCPFlow   — RigidBody, ArticulatedBody
├── XPBDFlow  — Cloth, Rod, SoftBody (arestas, dobradiças, volumes, haste)
├── FEMFlow   — SoftBody com tetraedros
├── MPMFlow   — GranularBody, SoftBody (pontos), FluidBody (solver: 'MPM')
├── SPHFlow   — FluidBody (solver: 'SPH')
└── PBFFlow   — FluidBody (padrão)
```

Fora dos solvers de corpos contínuos, a spec 047 trouxe três estágios de partículas com regra própria — o gás em grade
(`GasFlow`), as forças entre pares (`PairFlow`, registrado junto dos solvers) e o caminhante que amostra um campo de
densidade (no `EmitterFlow`). O guia deles, com os erros e os custos medidos, é [Partículas](./particulas.md).

As fases iguais entre eles são um programa só (spec 045): a mudança para a âncora nos cinco de partículas; a predição,
a colisão, a velocidade, o autocontato, a coloração, a ruptura e os pedaços no XPBD e no FEM; o retorno de von Mises no
MPM e no FEM; o sono em todos fora os fluidos; a energia em todos. Os solvers de partículas avançam juntos, subpasso a subpasso, e se tocam pelo
`ParticleContactFlow`.
