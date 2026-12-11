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

Propriedade por solver: quem lê o quê. Uma propriedade declarada e não suportada é erro na criação.
