# Contrato de autoria: terreno e águas (050)

O que a aplicação escreve. Os nomes finais são conferidos na implementação; a forma é esta.

## Peças prontas

```ts
// Relevo de 16 km por semente, com erosão e a água derivada dele.
const terrain = new Terrain({
  seed: 7,
  extent: 16_000, // m
  nearResolution: 0.1, // m, sob a vista
  seaLevel: 0, // m
  rainfall: 1200, // mm/ano
  springs: [{ position: [2100, 3400], flow: 4 }], // m³/s
});
app.world.insert(terrain.add(Materials.terrain()).add(new Transform()));

// Mar pelo vento.
app.world.insert(
  new Ocean({ wind: 10, direction: [1, 0], fetch: 200_000, depth: 200, level: 0 }).add(
    Materials.seaWater(),
  ),
);

// Lagos e rios derivados do relevo (um Resource para todos), ou postos à mão.
app.world.insert(new WaterNetwork({ terrain }).add(Materials.freshWater()));
app.world.insert(new Lake({ position: [500, 900], level: 132 }).add(Materials.freshWater()));
app.world.insert(
  new River({
    path: [
      [0, 0],
      [40, 10],
      [90, 12],
    ],
    flow: 6,
  }).add(Materials.freshWater()),
);

// A água de partículas perto da vista e no contato.
app.world.insert(new WaterCoupling({ particles: 65_536, radius: 30, calm: 4 }));
```

## Descendo o nível

```ts
// O relevo por grafo do autor: um campo em grade, regras com vizinhos, repetição.
const relief = new NodeGraph({
  nodes: {
    c: nodes.set.cells.with({ resolution: [2048, 2048], cell: 8 }),
    height: storeAttribute('height', 'f32', 'cell', 'cells'), // a regra da altura por célula
    open: nodes.set.cellsRepeatBegin,
    erode: storeAttribute('height', 'f32', 'cell', 'cells'), // a regra lê as vizinhas
    close: nodes.set.cellsRepeatEnd.with({ times: 60, perFrame: 8 }),
    out: nodes.set.cellsOutput, // grava nas páginas do terreno
  },
  links: [
    /* ligações */
  ],
});
new Terrain({ graph: relief, seed: 7, extent: 16_000 });

// A regra de célula: nós de ponto, com a leitura do vizinho.
cellNeighbor('height', 'f32', [1, 0]);

// O espectro por grafo: energia por número de onda e direção.
new Ocean({ spectrum: meuEspectro, level: 0 });
```

## Consulta e eventos

```ts
const q = new WaterQuery({ points: [[10, 0, 4]] });
app.world.insert(q);
const [r] = await app.resources.read(q, 'result'); // { height, depth, velocity }

app.events.on('terrainReady', …);
app.events.on('waterRegionDenied', …);
app.events.on('waterPathRejected', …);
app.events.on('waterUnavailable', …);
```

## Garantias

- Parâmetros em unidades físicas (m, m/s, m³/s, mm/ano); valores fora da física são recusados com evento, não
  propagados.
- A edição de um parâmetro da água vale no quadro seguinte; a do relevo, no quadro seguinte ao fim do recálculo, com o
  relevo anterior valendo até lá.
- Mesma semente, mesmos parâmetros, mesmo tempo: mesmo resultado, em qualquer posição do mundo.
- O terreno e a água são colisores, fazem e recebem sombra, aparecem nos raios e respondem às consultas com a forma que
  se vê.
- Sem contato e longe das vistas, nenhuma partícula de água existe.
- Trocar o grafo do relevo, o espectro ou o material não desliga o detalhe pela distância, a colisão nem a troca com as
  partículas.
