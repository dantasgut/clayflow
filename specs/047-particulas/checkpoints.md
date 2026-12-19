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

## 2026-12-18 — Fase C: o desenho

Feito (T035–T047):

- **O material diz como o corpo é desenhado** (`Material.particleDraw`): o shader, o pool do material e o tamanho para o
  recorte. O estágio que desenha os corpos de partículas deixou de conhecer o tipo do material; o sprite passou a ser
  um caso entre cinco.
- **Cor, tamanho e giro por partícula** lidos dos atributos no desenho e no recorte.
- **O cartão** (`ParticleBillboardMaterial`): um retângulo voltado à câmera, com o fechamento do ponto de material — a
  `MaterialFunction` da entidade (um grafo, uma imagem) entra nele pelo adaptador do desenho de malhas; a opacidade
  abaixo do corte recorta.
- **O transparente** (`ParticleTransparentMaterial`): o cartão misturado, depois dos opacos, de trás para a frente — as
  chaves pela distância e a ordenação da lista já recortada num passe de compute só. Com orçamento por quadro
  (`FrameTargets.particleSortBudget`, 1 048 576): os corpos que não cabem vão à mistura ponderada independente de
  ordem (dois alvos do trabalho do estágio e a composição).
- **A malha por partícula** (`ParticleMeshMaterial`): um desenho indexado indireto sobre a lista recortada.
- **O rastro** (`ParticleTrailMaterial`): o histórico de posições numa série de duas fatias, atualizado a cada quadro
  por um kernel, e a fita voltada à câmera; sem quebra na travessia de bloco nem no renascimento.
- **Sombra e raios**: cada partícula entra como a esfera do material dela (`Material.particleOccluder`).

Medidas (`baseline.md`): a ordenação custa 0,96 ms com 100 mil e 2,22 ms com 1 milhão de partículas; a ponderada difere
4,9 % da ordenada no caso de dois cartões sobrepostos; 1 milhão de partículas de efeito com colisão e desenho somam
7,31 ms de GPU (43,8 % do quadro de 60 Hz).

Desvios e limites, registrados nas tarefas:

- A malha por partícula não passa pelo desenho por lotes das malhas (T040): a lista dele é de entidades, e a contagem
  não vem de fora. O mecanismo é o mesmo (desenho indireto sobre a lista montada na GPU), no estágio das partículas.
- A sombra e os raios veem a esfera do material, não o recorte do cartão nem a malha, e usam o raio do material, não o
  atributo de tamanho de cada partícula (como já era no sprite).
- O transparente ordena dentro de cada corpo; entre corpos vale a ordem em que estão na cena.
- A medida de 1 milhão ficou no smoke `particleCost` (onde mora o tempo por estágio), com a colisão contra um plano.

Achados:

- Dois sistemas de uma partícula grande cada: o segundo ficava sem sombra (a lista de pares da sombra dos sprites era
  dimensionada pela média por ponto). Corrigido com um piso.
- O executor de smokes fechava o navegador com compilação em curso (a causa do travamento da máquina em 2026-12-16):
  corrigido em `bugfix/pendencias-c19`, que esta branch traz.
- Na captura de imagem de um smoke, o quadro tem de ser lido no mesmo turno em que foi apresentado.

## 2026-12-18 — Fase D: a ponte entre partículas e volumes

Feito (T048–T056):

- **A grade do volume de névoa com temperatura e cor** (`FogVolume`, `grid.full`): cinco valores por célula em vez de
  um; a cor tinge o que a célula espalha; a grade pode nascer vazia, para quem a escreve na GPU.
- **A emissão por célula** (`FogVolume.incandescence`): a célula quente emite a luz de um corpo negro à temperatura dela.
- **O depósito** (`ParticleDeposit`, `ParticleDepositFlow`): as partículas vivas de um sistema escrevem a densidade, a
  temperatura e a cor na grade do volume a cada quadro, por soma atômica em ponto fixo. A integral da densidade da grade
  é a quantidade das partículas.
- **O volume como fonte** (`VolumeEmitterShape`): as partículas nascem na caixa do volume com a taxa de cada lugar
  proporcional à densidade dali.
- **O volume como campo de força** (`VolumeField`, `VolumeFieldFlow`): contra o gradiente da densidade e para cima pela
  temperatura, em todos os solvers.

Medidas (o smoke `particleVolume`): a massa da grade igual à das partículas a 0,000 % (paradas e andando), a grade da
GPU contra a referência na mesma representação a 4 × 10⁻⁵; a aceleração do campo (−1,000, 2,000, 0,000) m/s² contra o
previsto (−1, 2, 0); a fonte com 33,7 % das candidatas nascidas (esperado 34,2 %). A névoa continua a 1,02 ms.

Desvios e limites, registrados nas tarefas:

- O estágio do depósito foi registrado junto dos estágios das partículas (o arquivo citado na tarefa só tem os solvers).
- O campo de volume é uma função do ponto de campo, não um caso dos campos prontos: assim os solvers só mudam na cena
  que tem o campo.
- O campo e a fonte leem a grade do quadro anterior (um quadro de atraso), para o ciclo não virar ciclo na ordem do
  quadro.
- A fonte de volume conta no anel do sistema as candidatas, não só as nascidas.
- A temperatura e a cor médias de um nó têm a resolução do ponto fixo (1/16384 de partícula por parcela).

Achado: a função de emissão pronta tratava forma desconhecida como "ponto" (somava os vetores da forma como posição e
velocidade); a forma nova entrou na lista das que não somam nada.
