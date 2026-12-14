# Pontos de controle da 047

## 2026-12-14 — Partida

Ramo `feature/047-particulas`, sobre o `develop` com a 045 inteira (pedido 70, `87dae471`) e a 046 (pedido 66). As
dependências da fase A estão lá: o registro por corpo e o índice dele em cada partícula (045, fase A) e a grade única
de pontos (046, fase B).

Antes de começar, a C31 da 045 foi entendida: o perfil por passe mede o PBF; o solve dele é gravado dentro do passe da
busca de vizinhos (`NS.scatter`). A viscosidade deixou de ler o material do vizinho com um material só (`9f10e4fe`).

## 2026-12-14 — Fase A: o molde

Feito (T001–T016):

- **A vida**: `ParticleLife` (idade, duração, semente, marcas viva e retirada), um pool paralelo no slot da partícula
  para cada pool de partículas (fluidos SPH, PBF e MPM, o sólido do MPM, as partículas de efeito, as secundárias). O
  teste de vida comum (`particle_life.wgsl`) compõe a faixa do corpo (CPU) com a marca (GPU).
- **O sistema e a fonte**: `ParticleSystem` (um corpo de partículas em pool, com o anel no registro dele) e
  `ParticleSource` (alvo, taxa, forma, vida, semente; o registro aponta o anel do alvo). `ParticleEmitter` e
  `ComputeParticleEmitter` são fontes com o sistema implícito (`emissor.system`); o desenho é o do sistema, pelo
  `ParticleFlow` (a nuvem de pontos saiu).
- **O anel com política declarada**, na GPU: `'oldest'` substitui e conta, `'wait'` não nasce e conta; a referência
  (`reference/ring.ts`) bate exatamente no smoke novo `particleEffects`.
- **O estágio** (`EmitterFlow`): um despacho do passo e um da colisão sobre o pool inteiro; por fonte, o nascer e o
  avanço do anel.
- **As secundárias** num sistema em pool, geradas só do corpo de origem, com os campos de força; a vizinhança fica com
  instância própria da grade (a 046, R5).
- **A retirada** dos fluidos é a marca da vida no campo (a película) e nas secundárias; a posição estacionada fica como
  lugar dela.
- **O desenho** não mostra a partícula morta (o descarte lê a vida).

Achados:

- Com uma função de campo do autor, `sph_forces` e `pbf_predict` passavam de 10 buffers ligados com a vida: nos
  programas do solver a vida ficou só na colisão, onde a retirada acontece.
- O grafo do quadro pegou o estágio das partículas de efeito e o das secundárias escrevendo os anéis sem ordem: as
  secundárias vêm depois.
- As medidas (`baseline.md`): a marca de vida não sobe o tempo do SPH e do PBF; o disparo sobre a faixa ganha da
  compactação dos vivos (1 milhão de slots: 0,19 ms vazio, 1,22 ms cheio).

Referências regravadas, com a diferença explicada: `extensionPoints` (o resumo das partículas do emissor é o do pool
novo) e o lago do `parametricSurfaces` (600 passos de água: os bits do código gerado da colisão do PBF).
