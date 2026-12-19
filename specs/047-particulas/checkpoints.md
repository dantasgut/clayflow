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

## 2026-12-18 — Fase E: gás, fumaça e fogo

Decisão do usuário antes da fase ("Gás B"): a grade do gás em blocos esparsos pelos módulos do campo dos fluidos
generalizados, e não uma grade densa na caixa do volume.

Feito (T057–T067):

- **A tabela de blocos comum** (`wgsl/bricks/`, `brickTable`): o formato, os endereços, a busca e a inserção dos blocos
  do campo dos fluidos saíram dele e servem a dois donos — o mesmo código, instanciado para a água e para o gás. A água
  dá os mesmos resultados.
- **O volume de gás** (`GasVolume`, `GasFlow`): a velocidade nas faces dos voxels, a fumaça e o calor no centro, em
  blocos de 8³ só onde há fumaça ou calor. O passo: a tabela, a advecção, o empuxo e o confinamento de vórtices, os
  obstáculos pelos colisores da cena, a projeção, a imagem na grade do `FogVolume`.
- **As partículas como fontes** (`ParticleDeposit` com o gás de destino) e **como traçadores** (`GasField`).
- **A imagem**: a fumaça recebe a luz da cena e projeta sombra; quente, emite (o corpo negro da fase D).
- **A referência em CPU** na mesma representação (`reference/gas.ts`).

Medidas (o smoke `smoke`): a massa cresce no ritmo da fonte a −0,11 % (fonte parada) e −0,13 % (andando); com a fonte
desligada muda 0,045 % em 20 passos; a divergência que sobra é 0,012 % da velocidade máxima; a GPU a 0,006 % (velocidade
e fumaça) e 0,0095 % (calor) da referência depois de 20 passos, com os mesmos blocos; o passo custa 1,83 ms (11,0 % do
quadro) na cena do smoke e 3,06 ms com o dobro da resolução; 72,7 bytes por voxel.

Mudanças de rumo durante a fase:

- A advecção semi-lagrangiana pura fazia a massa crescer 3,6 % a mais que a fonte em um segundo (ela não conserva onde o
  fluxo acelera). A fumaça e o calor passaram ao transporte conservativo de Lentine et al. (2011).
- A grade começou com tudo no centro do voxel e passou a ter as velocidades nas faces antes da primeira medida: é o que
  deixa a projeção exata.
- O gás guarda o calor (densidade × kelvins), que é o que se conserva; a temperatura que a imagem lê é o calor sobre a
  densidade. A primeira versão mandava o calor como temperatura e a chama não acendia.
- O depósito das partículas no gás roda antes do passo do gás no mesmo quadro: as fontes não ficam guardadas entre
  quadros.

Desvios do texto das tarefas, registrados nelas:

- O `GasVolume` recebe um `FogVolume` (a caixa e o material) em vez de ter os próprios.
- A divergência, as iterações e a projeção ficam num arquivo só (`gas_pressure.wgsl`).
- O `GasField` é uma função do ponto de campo, não um caso dos campos prontos (como o `VolumeField`).
- O estágio do gás foi registrado junto do depósito, em `presentation/flows/defaults.ts`.

Limites:

- O gás faz um passo por quadro, do tamanho do tempo do quadro; a advecção é estável com qualquer passo, mas a fumaça
  que anda mais de um bloco (8 voxels) num passo sai da faixa de blocos alocados.
- Onde a faixa de blocos alocados acaba, do lado de cima de cada eixo, a face de fora não existe e vale a de dentro; do
  lado de baixo e fora da caixa a pressão é zero (ar livre). Há um bloco de folga em volta da fumaça.
- A soma da densidade perde o que está nos blocos que saem da grade (abaixo dos limiares do volume) e o arredondamento
  das somas em ponto fixo: 0,045 % em 20 passos na cena do smoke.
- Os traçadores leem a velocidade do passo anterior do gás (um quadro de atraso).
- Os passes de tamanho fixo do passo (a limpeza da tabela, a marcação, a vizinhança) ainda correm sobre a capacidade.

## 2026-12-18 — Fase F: partículas que emitem luz

Feito (T068–T075):

- **A esfera de cada partícula com a luz dela** na estrutura de raios: a radiância pela cor da partícula ou pelo corpo
  negro à temperatura dela (`PointSpriteMaterial.emission`, `Material.particleEmitter`).
- **O amostrador de emissores aceita esferas**, com o mesmo orçamento de pontos: as brasas iluminam a cena sem uma luz
  declarada por partícula.
- **O sprite desenha a emissão**, e o raio que acerta uma brasa fora da iluminação global (a refração) a enxerga.

Medidas (o smoke `embers`): a luz do chão de um quarto escuro contra a soma exata das esferas — 2,5 % com mil brasas
paradas, 2,6 % andando, 2,1 % pela temperatura, 1,0 % com cem mil; o dobro da intensidade dá 1,98 a 2,02 × a luz; cem
mil brasas custam 0,48 ms a mais que mil (2,9 % do quadro), com a cintilação em 0,13 %.

Mudança de rumo: com os raios de quem junta luz acertando as esferas emissoras, cem mil custavam 9 % do quadro a mais
(a travessia da nuvem) e, depois de frias, sobrava uma cauda de luz por mais de 15 s. As esferas emissoras passaram a
entrar só pelos pontos sorteados (a saída que a T074 prevê): o custo caiu a 2,9 % e a cauda sumiu.

Achado na medida: a conta exata tem de descontar as brasas que tapam umas às outras (mil esferas de 1 cm naquela caixa
tiram uns 10 % da luz); sem isso o motor parecia 10 % abaixo.

Desvios e limites:

- Não há um atributo próprio de emissão: a intensidade por partícula vai na cor dela (T070).
- Só o `PointSpriteMaterial` emite; os outros materiais de partícula (cartão, malha, rastro) não ganharam a opção.
- A iluminação global não vê as brasas pelos raios (só pelos pontos): uma brasa não aparece na luz rebatida como
  superfície, e muito perto de uma parede a luz dela tem o ruído de uma fonte pontual.
- Com mais partículas que pontos, cada ponto representa muitas: a escolha entre quatro sorteadas pela potência segura
  o ruído (medido com cem mil).

## 2026-12-18 — Fase G: forças entre pares por espécie

Feito (T076–T087):

- **As espécies e as interações**: `Species` (massa, carga, raio), `PairDomain` (a caixa, os limites periódicos por
  eixo, o passo, os passos por quadro, a folga da grade), `PairInteraction` entre duas espécies — Lennard-Jones, a
  força elétrica de curto alcance, a troca de calor, ou uma função escrita pelo autor (o ponto `pair_force`) — e
  `PairBody` (as partículas, cada uma com a sua espécie).
- **O passo**: Verlet de velocidade na GPU, separado dos fluidos, com os vizinhos pela grade de pontos do motor (feita
  uma vez por quadro). Com o `Thermostat`, o atrito e o sorteio de Langevin no meio do passo (BAOAB); sem ele a energia
  se conserva.
- **A energia** cinética e a dos pares entram na série de energia do corpo; a temperatura do sistema sai da cinética
  (`PairBody.temperature`).
- **O passo estável** é calculado pelas massas, cargas e rigidezes (o período da oscilação mais rápida de um par sobre
  40), com aviso quando o passo pedido passa dele. Outro aviso quando uma partícula anda num quadro mais que meia folga
  da grade de vizinhos.

Medidas (o smoke `molecules`, 90 s; unidades reduzidas): mil partículas no estado do líquido de Lennard-Jones dos
resultados de referência do NIST (densidade 0,776, temperatura 0,85, corte de 3σ). Com o termostato a temperatura média
fica entre 0,08 % e 1,4 % abaixo da alvo em três rodadas (limite 2 %). Sem ele, em 100 mil passos (25 por quadro, 81 s)
a energia total desvia no máximo 0,004 % a 0,009 % (limite 0,2 %); a energia potencial por partícula fica a 0,02 % a
0,09 % do valor publicado (−5,5121, corrigido pela temperatura medida; limite 1 %); a distribuição de distâncias fica a
0,05 da simulação de 64 bits em CPU (limite 0,12), com o primeiro pico em 2,6 a 1,075σ. A função do autor entre duas
espécies dá a mesma energia (0,0003 %) e a mesma trajetória (7·10⁻⁶ σ) que a pronta. Duas partículas a 100 e 300 chegam
a 200 pela troca de calor com a soma conservada. O smoke `energy` segue passando (95 s).

Defeito achado no caminho: nos eixos periódicos, a faixa de células vizinhas que dava a volta inteira na caixa contava
uma célula só, e as partículas se sobrepunham (energia infinita). Corrigido.

Mudança de rumo: com 100 passos por quadro uma partícula andava 1,47σ entre duas grades, mais que a meia folga
(0,75σ) — o resultado passou, mas pares podiam ficar de fora. O caso passou a 25 passos por quadro (0,49σ) e o motor
ganhou o aviso.

Desvios e limites:

- A grade de vizinhos é refeita uma vez por quadro, não a cada passo: quem pede muitos passos por quadro precisa de
  folga maior (o aviso diz).
- A força elétrica é de curto alcance (cortada e deslocada para zero no corte); não há soma de longo alcance (Ewald).
- No máximo 16 espécies por domínio.
- A temperatura cinética com o termostato fica um pouco abaixo da alvo (até 1,4 % medido): é o erro conhecido do passo
  do esquema na medida cinética, mais o ruído de 30 amostras.
- O custo do passo por quadro não foi medido em fração do quadro; só o tempo total do caso.

## 2026-12-18 — Fase H: ligações, exclusões e longo alcance

Feito (T088–T099):

- **Ligações de distância, ângulo e torção como força**: as de dentro de um corpo em `PairBody({ bonds, angles,
torsions })`, e as avulsas entre corpos (`Bond`, `Angle`, `Torsion`), em pools por tipo. Cada tipo roda por ligação e
  soma a força em cada partícula; a ligação com partícula morta não age.
- **Exclusões**: as partículas a até n ligações (`exclusionReach`, padrão 2) não interagem pelo par; a lista de cada
  partícula sai das ligações do corpo na criação.
- **Ligações rígidas** (`bonds.rigid`): a distância mantida como restrição dentro do passo dos pares, uma cor depois
  da outra, com a coloração das restrições que os corpos moles já usam.
- **Força elétrica de longo alcance** (`ElectricLongRange`): todas as cargas interagem sem corte, somadas pela árvore
  de volumes que a colisão já usa, construída sobre as partículas; cada nó vale pela carga, pelo dipolo e pelo
  quadrupolo do grupo. No domínio periódico entram as imagens vizinhas e o termo do dipolo da caixa.
- O passo estável passa a contar as ligações.

Medidas (o smoke `molecules`, 145 s, oito casos):

- **Água** (216 moléculas SPC/Fw, 298 K, 5 ps): ligação O–H 1,0312 Å, ângulo H–O–H 107,72°, dipolo 2,393 D — os
  publicados do modelo (Wu, Tepper e Voth 2006) são 1,031 Å, 107,69° e 2,39 D; a molécula em repouso tem 113,24° e
  2,19 D. Temperatura 296,6 K.
- **Cadeia** de mil unidades: a energia das ligações, das exclusões e dos pares a 0,0002 % da conta de 64 bits; em 10
  mil passos sem termostato a energia desvia 0,06 % da cinética e a ligação média fica em 0,9994.
- **Ligações rígidas** (512 moléculas de dois átomos, 5 mil passos): o comprimento sai no máximo 1,3·10⁻⁶; a energia
  desvia 0,26 % da cinética.
- **Soma por árvore**: 0,73 % de erro na força no ângulo padrão (cargas soltas); 2,9 % na água periódica com abertura
  0,3. A tabela completa está em `baseline.md` (T095).

Defeitos achados no caminho:

- A soma pelas imagens vizinhas dependia do dipolo total da caixa, que salta quando uma partícula dá a volta: erro de
  9 % a 10 % e a água a 430 K em vez de 298 K. Corrigido com o termo do dipolo.
- O orçamento de nós da árvore era um só para as 27 imagens e estourava no caso periódico. Passou a ser por imagem.
- A ligação rígida pela conta do XPBD (na direção nova da ligação) faz trabalho e a energia deriva. Trocada pela do
  SHAKE e do RATTLE (a direção do começo do passo).

Desvios e limites:

- T090: as ligações rígidas não passam pelo `XPBDFlow` — ele só age no pool dos corpos moles. Ficam no passo dos pares,
  com a coloração e o molde por cor dele. Só as ligações de dentro de um corpo podem ser rígidas, e todas as do corpo
  juntas; a avulsa (`Bond`) é sempre força.
- T090: a coloração é a `ConstraintColoring` (a que o XPBD usa de fato), não o `GraphColorer`.
- Só as ligações de dentro de um corpo derivam exclusões; as avulsas não.
- No máximo 32 exclusões por partícula e 16 cores de ligações rígidas por corpo.
- Com ligações rígidas, coordenadas grandes perdem energia: o arredondamento da posição em float32 dividido pelo passo
  vira ruído de velocidade. Numa cadeia de 400 unidades de comprimento a energia derivou 11 % a 20 % em 5 mil passos;
  numa caixa de 13 unidades, 0,26 %.
- A soma por árvore erra mais com moléculas neutras: a água precisa de abertura 0,3 (o padrão é 0,5).
- O caso periódico soma só as imagens vizinhas (piso de 1 % de erro contra Ewald). A soma em malha (Ewald) fica para
  quando o motor tiver a transformada de Fourier na GPU (com a água 029), como a T094 prevê.
- O termo do dipolo só entra com os três eixos periódicos; com um ou dois, a soma pelas imagens fica sem ele.
- O custo da soma por árvore foi medido em nós visitados por partícula, não em tempo por passe.

## 2026-12-18 — Fase I: campo de densidade e orbitais

Feito (T100–T103, T105–T109; T104 em parte):

- **O campo de densidade como função** (`DensityFieldFunction`, o ponto `density_field`): a amplitude ψ num ponto e
  num instante; a densidade é |ψ|². Uma função por sistema, na entidade dele.
- **As partículas que o amostram** (`ParticleSystem({ sample })`): cada partícula viva anda como caminhante de
  Metropolis, depois do passo comum das partículas de efeito, e a fase de ψ vai na cor dela.
- **Os orbitais do hidrogênio** (`HydrogenOrbital`, n até 8, complexos ou reais) e **a mistura de dois estados**
  (`OrbitalMix`), que oscila na frequência da diferença das energias.
- **O mesmo campo como volume**: `HydrogenOrbital.fog()` dá a densidade de um `FogVolume`.

Medidas (o smoke `orbitals`, 23 s, seis casos; 1 milhão de partículas, 2 s de simulação):

| Orbital | Distribuição radial | Distribuição angular | Raio médio (analítico) |
| ------- | ------------------- | -------------------- | ---------------------- |
| 1s      | 0,0023              | 0,0025               | 1,497 (1,5)            |
| 2p      | 0,0024              | 0,0023               | 4,998 (5)              |
| 3d      | 0,0024              | 0,0026               | 10,494 (10,5)          |

As distâncias são de variação total contra a distribuição analítica (limiar 0,03, SC-006). No 2p, metade das
partículas em cada lobo (49,96 %), vermelho num e ciano no outro, nenhuma com a cor trocada. A mistura de 1s e 2p
oscila com período 1,002 s (esperado 1) e 96 % da amplitude analítica. Como névoa, os lobos do 2p acendem iguais (1,009)
e o plano do nó fica a 3,4 % deles. O `particleEffects` segue passando (25 s). Os saltos por passo: `baseline.md`
(T107).

Defeito achado no caminho: a semente do sorteio do caminhante misturava a semente da partícula com o lugar dela, e as
duas são o mesmo número — todas as partículas sorteavam igual e a nuvem andava em bloco. Corrigido.

Desvios e limites:

- **T104 em parte**: a superfície de nível não foi feita. O motor não tem caminho que desenhe a superfície de nível de
  uma função do autor; é peça nova de arquitetura, registrada como C36 em `specs/PENDENCIAS.md` à espera do aval.
- A partícula com vida zero não nasce (regra do motor: a vida tem de ser positiva); para as partículas ficarem, o
  smoke dá uma vida longa à fonte.
- A rajada em `at: 0` não nasce: ela só nasce no passo exato, e no primeiro passo a fonte ainda não está pronta. O
  smoke usa 0,1 s. Registrado como C37 em `specs/PENDENCIAS.md`.
- O centro da amostragem é um ponto do mundo em float32: longe da origem perde exatidão.
- As funções do hidrogênio em float32 vão até n = 8.

## 2026-12-18 — Fase J: guia, inventário e portões

Feito (T110–T116):

- **O guia** `clay-engine-doc/docs/guides/particulas.md`: o molde, as famílias e os exemplos (efeito, fumaça, molécula,
  orbital), com os erros e os custos medidos; `metodos_simulacao_particulas.md` atualizado ao que existe.
- **O inventário** (`inventario.md`, SC-002), conferido por busca: a grade de vizinhos, o anel, a vida e o desenho
  existem uma vez; nenhuma tabela de química, leitor de arquivo de molécula ou cena pronta em `src/elements/`.
- **A bateria completa de smokes** (T112): 68 smokes em 2 h 21 min, sem travar a máquina; 64 passaram. As quatro falhas
  estão em `baseline.md`: duas conhecidas (`clouds` `interior-timing`; os três casos do `refraction`) e duas novas
  (`readiness` `lateFog`, C38; `meshCollider` `grande`, C39). Nenhuma referência regravada.
- `PENDENCIAS.md` e `ROADMAP.md` atualizados; os oito portões do servidor passam.

Desvios e limites:

- O `materials` ficou fora da bateria (pede o aval do usuário por caso).
- As duas falhas novas não foram repetidas sozinhas nem comparadas com o `develop`: não sei dizer se são ruído de uma
  máquina com uma hora e meia de smokes ou regressão. A do `readiness` é a suspeita de regressão (a fase D mexeu no
  volume de névoa).
- A 047 fica com uma tarefa aberta: a T104 em parte (a superfície de nível, C36).
- Não havia cena no catálogo web para nada da 045 à 047; as cenas estão sendo escritas no `claflow-web`
  (`feature/047-cenas-fisica-e-particulas`), ainda sem conferência na tela.

## 2026-12-18 — Depois da fase J: as cenas no catálogo e dois defeitos achados nelas

Não havia cena no catálogo web para nada da 045 à 047. Foram escritas 27 no `claflow-web`
(`feature/047-cenas-fisica-e-particulas`): 12 da física (`fisica.ts`) e 15 das partículas (`particulas.ts`). Abrir as
cenas mostrou dois defeitos do motor que os smokes não viam, consertados em `bugfix/047-gas-refaz-programas`:

- **O gás refazia os programas a cada quadro** (fase E): a fumaça rodava a 21 quadros por segundo com a CPU inteira
  nisso; os smokes só mediam o tempo dos passes na GPU. Depois do conserto, 100 quadros por segundo, e o smoke `smoke`
  caiu de 86 s para 25 s. O estágio dos pares também se marcava de novo a cada quadro e refazia a tabela.
- **A partícula que emite luz aparecia apagada** (fase F): o desenho do sprite guardava a luz emitida mas não a somava
  à cor. A entrada da fase F acima dizia "o sprite desenha a emissão"; não desenhava. Só a luz que ela dá à cena
  estava certa (é o que o smoke `embers` mede).

Smokes depois dos consertos: `smoke`, `particleVolume`, `molecules`, `embers`, `particleEffects` e `particles` passam.

O que as cenas mostraram e continua como está:

- Com um volume de névoa na cena o fundo sem céu fica preto (nas outras cenas é cinza-azulado).
- O desenho das moléculas não distingue as espécies: todos os átomos de um corpo saem com a mesma cor e o mesmo raio.
- Nas cenas de física (relato do ajudante que as escreveu, pela taxa de quadros do app): um cubo de elementos finitos
  de 3072 tetraedros custa cerca de 60 ms por passo; um bloco de neve de 4096 grãos roda a 10 quadros por segundo; a
  placa que se parte e a casca rígida ficam entre 16 e 28; dois corpos moles do mesmo solver se atravessam; atrás dos
  corpos que se movem contra o fundo aparecem arcos escuros.

## 2026-12-18 — A superfície de nível (T104, C36) e as duas falhas da bateria

O usuário perguntou o que era a "peça nova de arquitetura" da C36. Não era: o campo dos fluidos já é a grade de
distância desenhada com material; faltava uma segunda forma de preenchê-la. Feito em `feature/047-superficie-de-nivel`:

- `DensitySurface` (o nível, a caixa, o centro) na entidade da `DensityFieldFunction`, com a função `material`: um
  corpo a mais do `FluidField`. No `FluidFieldFlow`, dois programas por função — os blocos da caixa em que |ψ|² chega
  ao nível entram na tabela (depois dos das partículas), e a densidade é gravada nos voxels deles na escala em que o
  nível cai no nível da superfície do campo. O filtro, a distância, a borda, a malha e o material por raios não mudam.
- O volume da superfície de nível fica fora da conta que conserva o volume da água (o dono do bloco vai na palavra
  livre da vizinhança; `fluid_field.media.z` diz o primeiro corpo que é função).
- A estrutura de raios reúne a função `material` dessas entidades como reúne a dos fluidos.
- Medido: no 1s a superfície sai na esfera do raio analítico a 0,09 voxel; no 2p, dois lobos iguais e o plano do nó de
  fora (caso `superficie` do `orbitals`). Os casos `gpu`, `mesh`, `drops`, `volume` e `closure` do `fluidField` passam
  sem mudança. Cena `orbital-superficie` no catálogo: o 3d em vidro, com refração e cáusticas, a 28 quadros por segundo.
- Limites: a resolução é a do campo; um bloco tem um dono só (onde há água, a superfície de nível é cortada).

As duas falhas novas da bateria, repetidas sozinhas com o aval do usuário:

- `readiness` `lateFog`: passou (0,33 %). Ruído da bateria longa. C38 fechada.
- `meshCollider` `grande`: falhou de novo (11 ms), e o código de 2026-12-15 (que media 3,6 ms) mediu 10,5 ms numa
  árvore à parte, com a GPU livre. O código não regrediu; o critério em milissegundos é que não vale entre dias. Passou
  a uma razão na mesma rodada (a malha de 100 800 triângulos no máximo 3× a de 6 300; mede 1,3 a 2,0). C39 fechada.

A 047 não tem tarefa aberta. Seguem abertas as faltas vistas nas cenas (a entrada anterior).

## 2026-12-18 — As faltas vistas nas cenas: a cor por espécie

Em `bugfix/047-faltas-das-cenas`. As moléculas saíam todas de uma cor: o desenho só usava a cor do registro da
partícula de efeito. A espécie ganhou `color`; o registro da partícula dos pares leva a cor da espécie dela; e o corpo
de partículas declara qual campo do registro é a cor de desenho (`ParticleBody.colorField`: a partícula de efeito e a
de pares; o `color` do SPH é dado do solver e segue fora). O desenho e as esferas da estrutura de raios perguntam ao
corpo — antes a estrutura de raios lia qualquer campo chamado `color`, inclusive o do SPH. O raio continua o do
material. Smokes `molecules`, `particles`, `particleEffects` e `embers` passam; 3035 testes de unidade.

### O fundo preto com névoa e sem céu

Sem céu, o fundo era a cor da limpeza do quadro; com um volume de névoa na cena, o desenho passa a pintar o fundo
(o céu atrás da névoa) e o céu sem contribuinte valia preto. O fundo sem céu passou a valer a cor da limpeza
(`SCENE_BACKGROUND_COLOR`, uma constante só para os dois). Duas medidas de smoke contavam com o fundo preto e foram
refeitas: o `volume` do `orbitals` desconta o fundo (o canto da imagem), e o `chama` do `smoke` mede a emissão contra
a mesma região com a fumaça já fria (a fumaça fria espalha luz mais clara que o fundo azulado: descontar o fundo ao
lado não bastava). Passam: `orbitals` `volume`, `smoke`, `particleVolume`, `readiness`, `farOrigin`, `deviceFloor` e
`fog`. Cenas `fumaca` e `fogo` conferidas no app.

### Os riscos escuros atrás de corpos em movimento: não reproduzidos

Vistos em 3 capturas do app ao vivo (cena `juntas`), em duas rodadas. Depois disso, 30 capturas ao vivo seguidas, com e
sem mudança no motor, saíram limpas; o gravador a 60 e a 120 quadros por segundo e um caso de smoke montado para isso
também. Três hipóteses testadas e descartadas por medida (o fundo sem céu sem luz no alvo da luz; a razão da luz direta
pela total no histórico da borda; os quadros sem passo de física). Nenhuma mudança ficou no motor: um conserto que não
muda nenhuma medida não é conserto. Registrado como C40, com o que foi descartado e o caminho para pegar o defeito
nascendo. O gravador do app ganhou `?hz=` (a duração do quadro gravado), que serviu para descartar os quadros sem
passo.

### As outras faltas das cenas: o que era defeito e o que não era

- **As barras que "se desfazem em contas"** (cena `ruptura`): não é defeito. As barras rompem no topo pelo próprio peso,
  caem inteiras e se estilhaçam no impacto com o chão: o material da cena rompe a 1,5 kPa, e a queda de 60 cm dá dezenas
  de kPa.
- **"Corpo mole atravessa corpo mole do mesmo solver"**: não reproduz. Na cena `mole-e-rigido`, um cubo solto sobre
  outro (os dois do XPBD) pousa nele e rola para o lado. A afirmação veio de quem escreveu a cena e estava errada; o par
  de cubos ficou na cena.
- **O custo dos corpos moles**: medido ligando e desligando no gravador do app (o tempo por passe não é confiável nesta
  máquina: um passe conta o fim do anterior, e separar um passe em três não mudou o quadro). O contato entre triângulos
  de corpos moles (046, T075) custava 9 dos 24 ms do quadro nas cenas `mole-e-rigido` e `casca` (menos de 1 200
  triângulos): 1 ms montar a grade, 2 ms o vértice contra triângulo e 6 ms o aresta contra aresta, que comparava cada
  triângulo com todos os das 27 células em volta. O item da grade passou a levar o raio do triângulo, e o par com os
  centros mais longe que os raios somados à espessura é descartado antes de ler as partículas (conservador: nenhum
  ponto do triângulo passa do raio). O quadro caiu de 24 para 19 ms nas duas cenas; a física não mudou (`softSurface`,
  `softEnergy`, `femElastic`, `bodyTypes`, `trajectories` e `mechanics` passam, com as trajetórias de referência).
  Não medi de novo o cubo de elementos finitos de 3072 tetraedros nem a neve do MPM (as cenas não os têm).

## 2026-12-19 — As pendências finais (`bugfix/047-pendencias-finais`)

**A rajada no instante zero (C37)**: a rajada cujo passo passou antes de a fonte rodar nasce no primeiro passo em que
ela roda (`sourceBurstRunStep`); o `orbitals` voltou a `at: 0`.

**A T108 da 045**: conferida — o ponto de controle da fase I e o pedido #70, integrado em 2026-12-14.

**Os riscos escuros (C40)**: reproduzidos e consertados. Um caso de smoke com uma barra clara girando devagar sobre o
fundo (`slowEdge`) dava 71 pixels mais escuros que o fundo; na cena `juntas` do app ao vivo, riscos em todos os 600
quadros capturados (até 1 029 pixels num quadro), contra no máximo 6 depois. Duas causas na resolução temporal, com a
borda andando abaixo do que conta como movimento: os lóbulos negativos do filtro que relê o histórico numa posição
fracionária, acumulados quadro a quadro; e o pixel de fundo recém-deixado pela borda, reiluminado pela razão entre a luz
do fundo e a do objeto. Uma mudança preventiva (o objeto só entrar no quadro com o programa de movimento pronto) foi
escrita e desfeita: não era causa de nada medido. A suspeita de ontem (programas ainda compilando) também estava errada: medido por contagem, o defeito estava em todos os quadros; as capturas dadas como limpas tinham sido julgadas a olho.

**A luz que muda devagar (L13, C19)**: sob uma luz pontual que se move, o chão saía 2,5–3 % mais claro que parado. A
causa não era ruído: a luz direta medida é suave, com 1–2 % de gradiente por pixel, e a luz acumulada só era levada até
a faixa dos vizinhos. Três tentativas erradas pelo caminho (seguir a média dos vizinhos por um teste estatístico,
clareou a imagem parada; a faixa estreita em volta da amostra; a soma da diferença sem cuidar da precisão) até achar
que a luz acumulada, guardada em 16 bits, era truncada na conversão. Ficou: seguir a luz direta do centro do pixel onde
ela é suave e não íngreme (a penumbra fica como antes — sem isso a borda de sombra cintilava 7,5 %), e arredondar no
programa.

**Os critérios dos smokes**: a medida de "o pior quadro de uma região" muda com a ordem em que os programas terminam
de compilar (a primeira rodada depois de trocar um shader dá outro valor; da segunda em diante é idêntica). Os casos
com luz em movimento (`refraction`, `globalIllumination`) e o das gemas paradas passaram a medir a média dos quadros no
limite de antes, com um teto para o quadro isolado. Os casos de tempo que falhavam por ordem ou por milissegundo
absoluto: os leves primeiro (`clouds`, `globalIllumination`) e razão com o quadro da mesma rodada (`fog`). Uma troca dos
tetos do `clouds` por frações do quadro foi escrita e desfeita: as frações também não ficaram estáveis.

**Passam inteiros**: `refraction`, `clouds`, `globalIllumination`, `antialiasing`, `fog`, `sky`, `orbitals`,
`particleEffects`. **Aberto**: só o `materials` da C19, que depende do aval do usuário por caso.

