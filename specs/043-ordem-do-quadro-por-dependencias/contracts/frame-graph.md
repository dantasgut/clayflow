# Contrato: a declaração dos estágios e o grafo do quadro

O que muda na superfície pública de `clayflow` (C2). Os nomes são os propostos no plano; a forma final sai da
implementação.

## Registro

```ts
flows.register((ctx) => new MeuFlow(ctx), { type: 'meu', phase: 'forward' });
```

- `phase` continua obrigatória: é o rótulo da medição e o desempate entre Flows sem relação.
- `priority` deixa de ordenar. Vale só com `bodyType`, para escolher o vencedor.
- A ordem do quadro não depende de onde o `register` é chamado.

## Slots com direção

```ts
readonly slots = {
    transforms: slot.pool(Transform.schema),                          // lê (padrão)
    world: slot.pool(WorldTransform.schema, { access: 'write' }),      // escreve
    color: slot.texture(FrameTargets.schema, 'color', {
        access: 'readWrite',
        after: ['forward'],                                            // desenha por cima do que o forward escreveu
    }),
    previous: slot.poolChannel(WorldTransform.schema),                 // o canal; o atraso vem do recurso do shader
};
```

## Acessos fora dos slots

```ts
readonly uses = [
    use.descriptor(GlobalIllumination.schema, 'frameParams', { access: 'write' }),
];
```

Para o que o Flow alcança sem slot nem recurso de shader. O que os shaders dos pipelines ligam (`pool`, `consumer`,
`slot`) é derivado pela C2 e não se declara de novo.

## Não rodar no quadro

```ts
framePrepare: (ctx) => {
  if (!this.enabled) ctx.idle();
};
```

O Flow não é gravado; o que ele escreveria fica marcado como não produzido no quadro. O leitor pergunta:

```ts
if (bound.slots.radiance.fresh) { … }
```

## Erros

`FrameGraphError` com `code` (`cycle`, `unordered-writers`, `undeclared-access`) e os Flows e o dado na mensagem e em
campos (`flows: string[]`, `datum: string`). `missing-writer` é o evento `frameDatumMissing`.

## Inspeção

```ts
const graph = app.frameGraph();
// { epoch, nodes: [{ type, bodyType?, phase, idle, ms? }], edges: [{ from, to, datum }] , order: string[] }
app.events.on('frameGraphChanged', ({ epoch }) => { … });
```

`ms` é o tempo de GPU do Flow no último quadro medido (o `flowsMs` de `gpuFrameTimed`), presente com a medição ligada.

## O que sai

- `PHASE_ORDER` como ordem de execução (fica exportado como a lista dos rótulos).
- `FlowRegistry.flowsInPhase` como fonte da ordem do quadro (fica para listar por rótulo).
- O pool `PreviousWorldTransform` e o descritor `previousVertices`: o quadro anterior vem do canal, com `lag 1`.
