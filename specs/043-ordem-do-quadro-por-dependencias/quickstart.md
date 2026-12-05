# Quickstart: conferir a ordem do quadro por dependências

## A ordem dos estágios do motor

```bash
npx vitest run src/scene/__tests__/FrameGraph.test.ts              # o grafo puro: ordem, ciclo, dois escritores, lag
npx vitest run src/presentation/flows/__tests__/frameOrder.test.ts # os 47 contra a ordem guardada, com as diferenças justificadas
```

O segundo teste falha listando cada diferença sem justificativa entre a ordem do grafo e a guardada em
`src/presentation/flows/__tests__/fixtures/frame-order.json`.

## Um erro de declaração

Num teste ou numa cena, registrar dois Flows em que cada um lê com `lag 0` o que o outro escreve: a montagem falha
com `FrameGraphError` `cycle` nomeando os dois e os dados.

## Registro embaralhado

`frameOrder.test.ts` registra os estágios padrão em ordem aleatória (semente fixa) e confere a mesma ordem de quadro.

## A imagem não muda

Na iteração, o smoke do que a fase tocou, um por vez, sem cabeça:

```bash
npm run smoke -- globalIllumination --headless --timeout 900 --query "case=cornell"
```

No fechamento, a bateria completa, com as fixtures de imagem e de trajetória sem diferença.

## O grafo à vista

No console de uma cena do app: `app.frameGraph()` — os nós na ordem do quadro, as arestas com o dado de cada uma e,
com a medição ligada (`app.setProfiling(true)`), o tempo de cada estágio.

## Medidas do fechamento

- O tempo de CPU da gravação do quadro e o de GPU por quadro nas cenas do bench, contra os guardados na fase 1.
- A memória dos alvos temporários numa cena com todos os efeitos, antes e depois da história 6.
