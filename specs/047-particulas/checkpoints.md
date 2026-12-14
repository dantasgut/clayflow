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

## 2026-12-14 — Fase B: atributos, evolução, fontes novas e colisão com efeito

Feito (T018–T034):

- **Atributos do autor** (`ParticleSystem({ attributes })`): nomes prontos ou nome → tipo, um pool por layout na arena
  da GPU (sem ligação própria), no slot da partícula; o módulo `io` gerado dá a vista e a mudança.
- **O ponto `particle_update`** (`UpdateFunction`): a partícula depois da gravidade e dos campos; devolve a velocidade,
  os atributos e a morte. O passo passou a ser por sistema (o programa do layout e da função dele), com a lista de passes
  montada por evento.
- **A função `emit`** dá os atributos (`emitted_attributes`, sem mudar o `EmittedParticle`); os campos de força recebem
  a carga (`FieldBody.charge`).
- **A morte** por idade, por condição do autor e por sair da região do sistema; quem sai pode passar a outro sistema.
- **Fontes novas**: caixa, malha (a tabela de áreas na GPU, nunca por quadro), subemissor (sobre um sistema), evento de
  colisão (pedidos em duas metades, perdidos contados), rajada, e a torneira (a fonte que emite num fluido com reserva).
- **A colisão com efeito**: o material do sistema combinado com o do corpo do sólido (quique acima do limiar, atrito de
  Coulomb), morte no contato, eventos e grude (a presa segue o corpo).
- **As secundárias**: a evolução de cada tipo no formato do `particle_update`, e a função do autor depois dela.

Achados:

- O contato das partículas de efeito nunca quicava: a varredura contínua as parava na superfície sem refletir a
  velocidade. O contato passou a ser estar a menos do limiar da varredura (o resumo do emissor sobre o terreno do
  `parametricSurfaces` foi regravado por isso).
- O estágio das partículas de efeito passou a vir depois das secundárias e dos solvers dos fluidos (ele lê as
  geometrias e escreve os fluidos): a partícula da torneira entra na vizinhança no primeiro passo do quadro seguinte.
- A emissão de um fluido como origem (subemissor sobre o fluido, a gota que sai do domínio virando efeito) ficou na
  C33.
