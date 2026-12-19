# Contrato de autoria: o Grafo de Geometria

A forma do que o autor escreve. Nomes finais a confirmar na implementação.

## Um chão por ruído, com a inclinação guardada e a cor por altura

```ts
const g = new SetGraphBuilder();
const grid = g.add(nodes.set.grid.with({ nu: 512, nv: 512, sizeU: 200, sizeV: 200 }));
const height = g.field(nodes.noise.fbm3, { position: g.context.position, scale: 0.02 });
const moved = g.add(nodes.set.setPosition, { mesh: grid, offset: g.vec3(0, g.mul(height, 12), 0) });
const shaded = g.add(nodes.set.recomputeNormals, { mesh: moved });
const tagged = g.add(nodes.set.storeAttribute.with({ name: 'slope', domain: 'point' }), {
  mesh: shaded,
  value: g.sub(1, g.dot(g.context.normal, g.vec3(0, 1, 0))),
});
g.output(nodes.set.meshOutput, { mesh: tagged });

app.world.insert(
  new GraphGeometry({ graph: g.build(), capacity: { vertices: 512 * 512 } })
    .add(new MaterialFunction({ graph: colorBySlope })) // lê nodes.input.attribute('slope')
    .add(new Transform()),
);
```

## Pedras nas encostas

```ts
const points = g.add(nodes.set.distributeOnMesh.with({ seed: 7, minDistance: 1.5 }), {
  mesh: tagged,
  density: g.smoothstep(0.2, 0.5, g.attribute('slope')),
});
const rocks = g.add(nodes.set.instanceOnPoints, {
  points,
  pieces: [rockA, rockB, rockC],
  pick: g.hashIndex(3),
  rotation: g.alignToNormal(),
  scale: g.mix(0.5, 1.5, g.hash()),
});
g.output(nodes.set.instancesOutput, { instances: rocks });
```

## Seleção

```ts
g.add(nodes.set.deleteGeometry, { mesh, selection: g.less(g.attribute('height'), 0) });
```

## Ler outra geometria

```ts
const hit = g.raycast(otherGeometry, { origin: g.context.position, direction: g.vec3(0, -1, 0) });
g.add(nodes.set.setPosition, { points, position: hit.position, selection: hit.isHit });
```

## Regras

- Toda entrada de valor aceita um número fixo ou uma regra.
- `selection` existe em todo nó que age sobre elementos.
- Atributos: `storeAttribute`, `g.attribute(nome)`, `nodes.input.attribute(nome)` no material.
- Erros de montagem dizem o nó e o atributo.
- Um grafo parado não custa; mudar um valor reexecuta sem recompilar.
