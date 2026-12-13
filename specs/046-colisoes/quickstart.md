# Como conferir a 046

1. `npm run test -- src/elements/physics` — os testes de unidade (formas, casco, tabela de pares).
2. `npm run smoke -- contactSet,coupling,joints,meshCollider,spatialQueries,fluidBehavior --headless --timeout 600` —
   os existentes, com as mesmas referências.
3. Smokes novos, pelo caminho de autoria: `shapePairs` (a matriz de pares), `stacking` (pilha e rampa), `fastBodies`
   (contato contínuo), `broadphase` (as três estruturas, os mesmos pares).
