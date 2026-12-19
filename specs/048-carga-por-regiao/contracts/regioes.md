# Contrato de autoria: regiões e nível de detalhe

O que o autor escreve. Nomes finais a confirmar na implementação; a forma é esta.

## Declarar regiões e pedir à mão

```ts
const region = new Region({ min: [0, 0, 0], max: [256, 64, 256] });
app.world.insert(region);

app.events.on('regionRequest', ({ region, request }) => {
  const content = buildContent(region); // entidades comuns: geometria, material, corpos, luzes
  app.events.emit('regionDelivery', { region, request, entities: content });
});

region.load('drawn'); // ou 'simulated'
app.events.on('regionReady', ({ region, level }) => {});
region.unload();
```

- O conteúdo aparece inteiro no quadro em que a região fica pronta.
- `region.state`, `region.level` e `region.bytes` são de leitura.
- A entrega pode vir depois, em qualquer quadro. Sem entrega no prazo: `regionFailed`.

## Deixar o motor decidir

```ts
app.world.insert(
  new RegionRings({
    simulated: 2_000,
    drawn: 14_000,
    memoryBudget: 4096, // MiB
  }),
);
```

- Com `RegionRings` na cena, as regiões entram e saem sozinhas conforme as vistas se movem.
- Uma região pedida à mão (`load`) fica carregada até `unload`, independente dos anéis.

## Conteúdo por regra com semente

```ts
new Region({
  min,
  max,
  source: new RegionGenerator({
    seed: 42,
    prototypes: [rock, bush],
    count: 5_000,
    code: /* wgsl */ `
            fn region_generate(i: u32, seed: u32, region: RegionBox) -> RegionInstance { ... }
        `,
  }),
});
```

- A mesma semente dá o mesmo conteúdo a cada carga.

## Versões de detalhe

```ts
new MeshGeometry(full)
  .add(material)
  .add(new Transform())
  .add(
    new GeometryLevels({
      levels: [
        { geometry: half, error: 0.02 },
        { geometry: quarter, error: 0.08 },
      ],
    }),
  );
```

- `error` em metros: o maior desvio da versão em relação à malha completa.
- Sem `GeometryLevels`, a peça se comporta como hoje.

## Memória

```ts
app.events.on('regionMemoryShort', ({ missingBytes }) => {});
const { totalBytes } = app.memoryUsage();
```

## O que não muda

- Uma cena sem `Region` e sem `GeometryLevels` dá a mesma imagem, a mesma simulação e o mesmo tempo de quadro.
