# Quickstart: conferir a 044

1. Testes de unidade: `npx vitest run src/scene/__tests__ src/elements/scene/__tests__` (a divisão, a diferença exata,
   a projeção, a vista).
2. Smoke da origem distante (porta 5181, `--headless`, com `--timeout`):
   `npm run smoke -- farOrigin --headless --timeout 600`.
   Casos: `origem`, `1e6`, `1e7` (imagem e trajetória), `travessia` (câmera cruzando blocos), `profundidade` (pares de
   planos a 10 m, 1 km, 10 km).
3. Smoke das vistas: `npm run smoke -- views --headless --timeout 600`.
4. Bench contra a partida: o método da 043 (`baseline.md`).
