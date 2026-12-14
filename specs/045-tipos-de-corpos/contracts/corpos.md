# Contrato: corpos e material

## Autor

```ts
const borracha = new MechanicalMaterial({
  density: 1100,
  youngModulus: 5e6,
  poissonRatio: 0.48,
  restitution: 0.8,
  friction: 0.9,
});

new RigidBody({ shape: new ConvexCollider({ points }), material: borracha }); // massa pela densidade
new Cloth({ mesh, areaDensity: 0.3, material: algodao, bending: 1e-3 });
new SoftBody({ tetrahedra, position, material: gelatina }); // FEM por padrão
new SoftBody({ tetrahedra, position, material: gelatina, solver: 'MPM' });
new GranularBody({ fill: caixa, material: areia });
new FluidBody({ fill: tanque, material: agua });
```

As chamadas de hoje (`algorithm`, massa à mão, `ParticlePhysics` com material) continuam valendo.

## Solver

- Lê o material por `material_of(body_of(i))` (módulo `body_material`), com o slot `materials`.
- Adota as fases comuns por slot: mudança para a âncora, predição e velocidade (posição), sono, energia.
- A resposta ao contato usa `Contact` (046) e a combinação dos dois materiais (`material_combine`).

## Tabela de suporte (publicada no guia)

Propriedade por solver: quem lê o quê (`src/elements/physics/material/support.ts`, conferida contra o código dos
solvers; T058). Conta só o que o autor declarou no material (`MechanicalMaterial.declared`; `friction` conta como o
atrito dinâmico). A regra (decisão do usuário, 2026-12-13, "Erro só se aplicável"): o que **não se aplica** ao tipo é
ignorado sem erro; o que **se aplica** e o solver não lê é erro na criação, com o nome da propriedade e os solvers que a
leem.

| Propriedade                  | Rígido (LCP) | XPBD | FEM  | MPM sólido | SPH  | PBF  | MPM fluido |
| ---------------------------- | ------------ | ---- | ---- | ---------- | ---- | ---- | ---------- |
| densidade                    | lê           | lê   | lê   | lê         | lê   | lê   | lê         |
| módulo de Young              | —            | lê   | lê   | lê         | —    | —    | —          |
| Poisson                      | —            | lê   | lê   | lê         | —    | —    | —          |
| atrito estático              | lê           | lê   | lê   | erro       | erro | erro | erro       |
| atrito dinâmico (`friction`) | lê           | lê   | lê   | lê         | erro | erro | lê         |
| restituição                  | lê           | lê   | lê   | erro       | lê   | lê   | erro       |
| resistência ao rolamento     | lê           | —    | —    | —          | —    | —    | —          |
| amortecimento linear         | lê           | lê   | lê   | erro       | erro | erro | erro       |
| amortecimento angular        | lê           | —    | —    | —          | —    | —    | —          |
| viscosidade                  | —            | —    | —    | —          | lê   | lê   | lê         |
| tensão superficial, ângulo   | —            | —    | —    | —          | lê   | lê   | erro       |
| escoamento, endurecimento    | —            | erro | lê   | lê         | —    | —    | —          |
| ruptura                      | erro         | erro | erro | erro       | —    | —    | —          |
| ângulo de atrito, coesão     | —            | —    | —    | lê         | —    | —    | —          |
| limites da neve (θc, θs, ξ)  | —            | —    | —    | lê         | —    | —    | —          |

"—": não se aplica ao tipo (o rígido é o ideal infinitamente rígido; o corpo de partículas não gira; o líquido não tem
módulo de cisalhamento, escoamento nem ruptura; viscosidade, tensão superficial e ângulo de contato são só de líquido; o
ângulo de atrito interno, a coesão e os limites da neve, só de granular). A plasticidade e o granular passaram a "lê"
na fase G (2026-12-14): o MPM escolhe a lei pelo material (a neve pelos limites críticos, von Mises pelo escoamento,
Drucker-Prager pelo ângulo de atrito; uma lei por material), o FEM lê o escoamento e o endurecimento (von Mises por
elemento). A ruptura passa a "lê" na fase H.
A viscosidade do PBF entrou com a T058 (o termo de Müller et al. 2003, o mesmo do SPH).
