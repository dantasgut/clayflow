# Pesquisa: desenho e simulação relativos à câmera, profundidade invertida e várias vistas

Base: o levantamento por leitura de 2026-12-07 (a entrada da spec) e o R11 da 043. Cada item traz a decisão, a razão e
as alternativas. Os itens marcados **[medir]** são confirmados por medida antes de a fase seguinte depender deles.

## R1. O bloco e a parte local

**Decisão**: bloco cúbico de lado `S = 2^10 = 1024 m`, índice em três `i32`; a parte local em `f32`, normalmente em
`[0, S)` mas válida fora disso (a física pode levá-la além até o próximo envio). A posição absoluta é
`bloco · S + local`.

**Razão**: a parte local em `[0, 1024)` tem passo de no máximo `2^-14 m ≈ 61 µm`, melhor que o de um objeto a 1 km da
origem hoje. Com `S` potência de dois, `bloco · S` é exato em `f32` até `2^24 · S`, e a diferença de blocos vezes `S`
também. Os índices em `i32` cobrem `±2^31 · 1024 m`, muito além dos `10^7 m` da spec.

**A diferença exata** (a conta central): para um ponto do objeto `(Bo, Lo)` e a câmera `(Bc, Lc)`,
`rel = f32(Bo − Bc) · S + (Lo − Lc)`. As duas parcelas locais são múltiplos de `2^-14`, menores que `S`, e a diferença
delas é exata em `f32`. A soma com o termo de blocos arredonda só pelo passo do resultado, isto é, pelo passo da
distância até a câmera, o mesmo erro de um objeto àquela distância da origem hoje. Perto da câmera, nada se perde. É a
propriedade que a SC-007 mede contra a referência em 64 bits.

**Alternativas**: deslocar a origem de tempos em tempos (recusada pela ADR: obriga a reprojetar históricos, sondas e
física); posição em dois `f32` (alto e baixo, "double-single") em todo lugar (o dobro de memória e de conta por vértice
sem ganho sobre o bloco inteiro); bloco de 4096 m (passo local de 0,24 mm, pior sem vantagem: atravessar o bloco já não
custa nada).

## R2. Onde a posição é dividida

**Decisão**: a aplicação continua a escrever `Transform.position` em números do JS (64 bits). A divisão em bloco e
local é feita no empacotamento do pool, que só roda quando o `Transform` muda (`upload: 'always'` é "a cada mutação",
não a cada quadro). O `Transform` ganha o campo `block: vec4i` (o quarto componente livre). A leitura de volta pela API
é a do JS, já exata.

**Razão**: nenhuma mudança de API (FR-002), nenhuma conta nova por quadro na CPU, e a divisão em 64 bits é exata
(`B = floor(x / S)`, `L = x − B · S`). As cenas existentes perto da origem ficam com bloco 0 e a mesma parte local de
hoje, e por isso a mesma imagem.

**Alternativas**: uma API nova para posição grande (desnecessária: o número do JS já tem 53 bits); dividir na GPU
(impossível sem 64 bits na GPU: o `f32` enviado já perdeu a exatidão).

**O mesmo vale para** tudo o que a aplicação posiciona por dado próprio e não pelo `Transform`: as luzes
(`Light.position`), os emissores, os colisores (`center`) e as posições iniciais dos corpos. Cada um ganha o bloco ao
lado da posição, dividido no empacotamento.

## R3. A composição relativa e o quadro anterior

**Decisão**: o `TransformFlow` compõe `WorldTransform` já relativo à câmera da vista principal: a translação de cada
matriz é a diferença exata de R1. A hierarquia multiplica as matrizes relativas, o que é exato (o pai já está no
referencial da câmera; o filho é local ao pai). A inversa segue a mesma matriz. As matrizes da câmera (`CameraMatrices`)
passam a ter vista só de rotação (a câmera está na origem do referencial), e a posição dela é `0`.

O quadro anterior: a série `WorldTransform@1` guarda a matriz do quadro anterior relativa à câmera **do quadro
anterior**, como já está gravada, sem cópia nem reprojeção. Para quem compara um ponto do quadro atual com o anterior,
a câmera publica o deslocamento exato dela entre os dois quadros (`motion = (Bc − Bc′) · S + (Lc − Lc′)`), e a
`previousViewProjection` passa a ser a do quadro anterior já levada ao referencial atual
(`prevVP′ · T(motion)`). Os vetores de movimento dos objetos usam `previousViewProjection · (prevWorld · p − motion)`,
o que dá exatamente `prevVP′ · prevWorld · p`.

**Razão**: não há salto em fronteira de bloco: o que muda entre quadros é só o movimento real, calculado pela diferença
exata. Os 16 leitores do quadro anterior continuam a ler a mesma matriz pelo mesmo nome. Só os que multiplicam a
matriz de mundo do quadro anterior (os vetores de movimento do desenho, das partículas e da refração) passam a subtrair
o deslocamento.

**Alternativas**: o referencial no canto do bloco da câmera (salta `S` ao cruzar a fronteira: recusada); guardar o
quadro anterior já no referencial atual (exige reescrever a série a cada quadro, o que a 043 acabou de tirar).

**Revisto em 2026-12-07 (fase 3, antes de construir)**: compor as matrizes já relativas à câmera obriga a reescrever
todas as matrizes a cada quadro em que a câmera anda — hoje o estágio de transformação só recompõe o que mudou, e uma
cena de um milhão de objetos parados não custa nada. Decidido: o `WorldTransform` guarda a matriz com a translação
local ao bloco e o bloco ao lado (`block`, `vec4i`); quem lê a matriz faz a diferença para a câmera na hora
(`world_relative`), poucas contas por vértice — como o Unreal faz com as coordenadas grandes (a matriz em ladrilho e o
deslocamento da vista no shader). O quadro anterior (`WorldTransform@1`) é levado ao referencial da câmera **atual** pela
mesma conta, e a `previousViewProjection` passa a ser a do quadro anterior levada ao referencial atual
(`prevVP′ · T(motion)`, com `motion` o deslocamento exato da câmera): os vetores de movimento ficam
`previousViewProjection · world_relative(prev) · p`, sem a subtração do `motion` no leitor. A câmera publica o bloco e a
parte local dela (`block`, `origin`) e a posição no referencial (`position`) passa a 0. Os leitores que dependem da
coordenada absoluta (céu, nuvens, ruído, luz rebatida, páginas da sombra) recebem, até a fase 6, a posição absoluta da
câmera em `f32` somada (o mesmo resultado de hoje perto da origem); a fase 6 troca isso pelos índices inteiros de R4.

## R4. Contas por quadro em dupla precisão emulada (substituída — ver a revisão no fim desta seção)

**Decisão**: os poucos valores por quadro que precisam da posição absoluta inteira — o índice das páginas da sombra no
espaço da luz, a origem das cascatas da luz rebatida, a posição da câmera em relação ao centro do planeta e ao centro
das nuvens, o deslocamento do ruído — são calculados uma vez por quadro, numa invocação da GPU, em dupla precisão
emulada por dois `f32` (as operações `two-sum` e `two-product` por FMA ou pela divisão de Dekker). Cada valor vira um
índice inteiro mais uma fração em `f32` relativa à câmera, que os leitores por pixel usam em `f32` como hoje.

**Razão**: nada na CPU por quadro; o custo é de uma invocação. A conta por pixel continua em `f32`. **[medir]**: o WGSL
não garante FMA; a conta de Dekker sem FMA é exata se o compilador não reassociar. O teste de unidade compara com a
referência em 64 bits no adaptador (smoke de cálculo).

**Alternativas**: fazer na CPU (proibido: CPU por quadro); exigir que todo passo de grade divida `S` (vale para a grade
da luz rebatida e para o hash da física — R6, R8 —, mas não para a sombra, que gira a posição).

**Revisto em 2026-12-07 (medido)**: a dupla precisão emulada sai. Ela é um algoritmo (as somas exatas de Knuth e de
Dekker) e não depende do hardware, mas só é exata se as contas rodarem na ordem escrita. O WGSL não obriga o compilador
a manter essa ordem, e neste adaptador o caminho até o Metal compila com as otimizações rápidas de ponto flutuante: o
otimizador troca `(a + b) − a` por `b`, e o termo do erro some. Medido no smoke `shaderLibrary`, com as entradas lidas
de um buffer (o compilador não pode adiantar a conta): `two_sum(16777216, 1)` devolve o erro 0 em vez de 1. Há truques
para impedir a reescrita (multiplicar por um 1 lido em tempo de execução, por exemplo), mas o que cada compilador
reescreve muda com o backend (Metal, Vulkan, D3D) e com a versão, e nada garante o resultado nas outras GPUs. O módulo
`df64` saiu.

**Revisto de novo em 2026-12-07 — a precisão estendida por inteiros (`wide_int`)**: no lugar das somas exatas em ponto
flutuante, inteiros de 64 bits em dois `u32`, só com operações inteiras (a soma com vai-um, o deslocamento, o produto em
fatias de 16 bits e a divisão longa em fatias de 8 bits). O WGSL define essas contas exatas, com o estouro dando a volta,
e nenhum compilador as reescreve. Um `f32` entra pelos bits dele (`bitcast`): a mantissa e o expoente, sem conta em
ponto flutuante. As peças (`math/wide_int.wgsl`):

- `wi_position(bloco, local)`: a posição absoluta em ponto fixo de passo 2⁻²⁴ m (cabe até ~5·10¹¹ m).
- `wi_mul_f32(a, r)`: o produto exato por um `f32` qualquer (até 88 bits), arredondado ao mesmo passo — o giro de uma
  posição para o plano da luz.
- `wi_cell(a, lado)`: a célula exata numa grade do mundo de lado qualquer e o resto dentro dela (o lado é `M · 2^E`, e a
  divisão é o deslocamento e a divisão longa por `M`).

Medido no smoke `shaderLibrary` contra a conta exata em `BigInt`, até ~2·10⁷ m: o índice da célula sai exato em todas as
amostras, e o resto com erro de 7·10⁻⁸ do lado. Uma invocação por quadro faz essas contas; os leitores por pixel seguem
em `f32`, relativos à câmera. Com isso as âncoras de bloco saem e nada recomeça no caminho:

- **As cascatas e o cache da luz rebatida**: a célula exata da câmera na grade da cascata 0 e na do cache (`cell`,
  `cacheCell`) e a câmera em relação ao canto dela (`cellOffset`, `cacheOffset`). As células são índices globais; a da
  cascata `c` é `cell >> c`, e as posições delas saem relativas à câmera pela diferença inteira. A chave do cache é o
  índice global; a célula guarda o índice, o nível e o ponto em relação ao canto dela.
- **As páginas da sombra da luz direcional**: a posição da câmera girada para o plano da luz e a página exata dela no
  nível mais grosso ativo. O canto dessa página (`originPage`, em páginas do primeiro nível) cai numa linha de página de
  todos os níveis ativos, porque os lados dobram de um nível ao seguinte. As coordenadas do quadro contam dele, com a
  câmera a menos de uma página grossa. A tabela guarda o índice global da página e a profundidade de referência em
  páginas do primeiro nível, e o cache vale a qualquer distância da origem. A grade fica presa à origem do mundo: a
  mesma cena posta em outro lugar cai em outra fase dos texels (a borda serrilhada muda um pouco, como já mudava ao
  mover a cena perto da origem).
- **O céu, as nuvens e o ruído dos materiais**: a mesma conta, nas tarefas T032 a T034.

## R5. A profundidade invertida e o plano distante infinito

**Decisão**: `depth32float` em todos os alvos de profundidade (os do quadro, o `RenderTarget`, a refração, a
subsuperfície); comparação `greater` (e `greater-equal` onde hoje é `less-equal`; `equal` fica); limpeza em `0`; a
hierarquia de profundidade guarda o mínimo (o mais distante); os sete testes de céu passam a "profundidade 0"; a
linearização e a reconstrução seguem a projeção nova. **Projeção perspectiva com o longe infinito** (`z_ndc = near /
z_view`); a ortográfica fica finita e invertida. O `far` da câmera deixa de entrar na projeção e continua como o alcance
para quem precisa de um (a névoa em froxels, o limite das nuvens).

**Razão**: com a profundidade invertida em ponto flutuante, o erro relativo da profundidade fica quase constante com a
distância (o expoente do `f32` compensa o `1/z`); com o longe infinito, nada é cortado ao longe, o que um oceano pede.
As sombras virtuais não mudam: são buffer próprio com a convenção da luz, sem relação com a da câmera.

**Alternativas**: manter `depth24plus` invertido (o ganho do ponto flutuante não existe com inteiro); longe finito
grande (desperdiça a faixa e ainda corta).

## R6. A simulação

**Decisão**:

- **Corpos rígidos (LCP, XPBD rígido)**: cada corpo guarda o bloco ao lado da posição; o solver integra a parte local;
  o par de contato usa a diferença exata de blocos; o hash espacial usa células de lado potência de dois (arredondado
  para cima do de hoje), que dividem `S`, e o índice global da célula é `B · (S / c) + floor(L / c)` em `i32` (a
  aritmética inteira do WGSL dá a volta, o hash continua consistente). A pose publicada no `Transform` já vem em bloco
  mais local. Ao passar de `S`, a parte local é normalizada por subtração exata de `S`.
- **Domínios de partículas e corpos moles (SPH, PBF, MPM, FEM, XPBD mole, tecido, partículas difusas, emissores)**:
  cada domínio guarda um bloco de âncora, fixo na criação (o do mínimo do domínio); as posições são locais à âncora;
  a grade já tem origem no mínimo do domínio (`domainMin`), que passa a ser local à âncora. Os vértices escritos para o
  desenho e as poses publicadas levam a âncora.
- **A estrutura de raios e as consultas**: refeitas a cada quadro no referencial relativo à câmera (as caixas já vêm do
  `WorldTransform` relativo). As consultas da física sem câmera usam o referencial da âncora do domínio que consulta.
- **O viés dos raios** (`length(p) · 1e-4`) passa a ser pela distância à câmera (relativo), que é a escala certa da
  imprecisão no referencial novo.

**Razão**: a física não depende da câmera (ela simula também sem vista); a âncora por corpo ou por domínio dá a
exatidão da origem a qualquer distância. Um domínio de partículas não sai do domínio, e por isso a âncora fixa basta.

**Alternativas**: simular relativo à câmera (a cada quadro todas as posições mudariam pelo movimento da câmera, com
erro acumulado: recusada); uma âncora por pool rígido (corpos a 10^7 m uns dos outros no mesmo pool perdem exatidão).

## R7. O que depende da coordenada absoluta

**Decisão**:

- **O céu e o planeta**: a altura e a direção da câmera em relação ao centro do planeta calculadas por quadro a partir
  do bloco e da parte local da câmera pela conta inteira (R4 revisto); os raios por pixel partem dela em `f32` em
  quilômetros, como hoje.
- **As nuvens**: a casca idem; o ruído amostrado por `(p_rel + frac) / escala`, com o deslocamento inteiro de células
  de ruído calculado por quadro (R4) e somado ao índice da célula dentro do ruído. As texturas de ruído das nuvens são
  periódicas (repetem por construção), e por isso o deslocamento entra módulo o período sem costura.
  O planeta das nuvens fica debaixo da câmera, como o do céu (que só usa a altitude): o mundo do motor é plano, e com o
  planeta preso à origem não havia nuvem a 10^7 m na horizontal. O que fica entre quadros no referencial do vento e mede
  o movimento da câmera (o cache de espalhamento) guarda a câmera em duas partes exatas — a célula inteira e o resto —,
  porque a diferença de posições absolutas em f32 vira movimento falso longe da origem.
- **A névoa por função, os campos de força e os emissores**: as funções `fog_density` e `field` recebem a posição em
  duas partes (`WorldPoint`, como o ruído dos materiais); as partículas dos emissores guardam o bloco em que nasceram.
- **O ruído dos materiais**: o material recebe `world_position` relativo à câmera mais a origem da câmera em dois
  inteiros por eixo (bloco) e a fração; os nós de ruído por posição no mundo avaliam a rede inteira do ruído pela
  célula exata da câmera na rede do ruído pela conta inteira (R4 revisto) e a fração do ponto em relação a ela. O mesmo ruído na mesma posição absoluta dá o mesmo valor, sem degraus a 10^7 m.
- **A grade da luz rebatida e o cache de superfície**: as células são índices globais exatos (`wide_int`, R4 revisto); o
  hash do cache é sobre o índice global, não sobre `floor(p / size)` da posição absoluta em `f32`.
- **As páginas da sombra**: o índice global das páginas sai da página exata da câmera no plano da luz (`wide_int`, R4
  revisto); as páginas continuam presas à origem do mundo, e o endereçamento toroidal segue igual.

**Razão**: cada um mantém a mesma conta e a mesma imagem perto da origem (bloco 0); longe, os índices inteiros não
perdem exatidão.

## R8. As várias vistas

**Decisão**:

- **A `Vista`** é um Resource (câmera e alvo). A principal é criada pelo motor para a câmera ativa e o alvo da tela; a
  aplicação acrescenta vistas com uma câmera e um `OffscreenRenderTarget`.
- **Os estágios que dependem da vista** (os 28 do R11 da 043) são instanciados por vista, como já são por `bodyType`;
  o grafo da 043 recebe um nó por vista. A dependência entre as vistas sai dos dados: a vista que desenha uma textura
  lida pela outra roda antes dela.
- **Os recursos com estado entre quadros** (a névoa, a refração, as sondas de tela, a sombra de área, a marcha das
  nuvens, a pirâmide de profundidade, o histórico do antisserrilhado) são por vista: um descritor por vista no mesmo
  Resource, com a série própria.
- **O referencial**: cada vista é relativa à sua câmera. O `WorldTransform` composto é o da vista principal; as outras
  vistas recebem a diferença exata entre as câmeras (como o `motion` de R3), aplicada na matriz de vista delas. Por isso
  basta uma composição das transformações por quadro.
- **As sombras**: as páginas físicas num atlas só; a tabela de páginas e a janela toroidal por vista; os pedidos de
  todas as vistas juntos na mesma fila de páginas. As cascatas por vista.
- **A malha adaptativa das superfícies**: uma malha só, refinada onde qualquer vista pede (o maior detalhe pedido por
  vista em cada região); a estrutura de raios lê essa malha. Uma malha por vista quebraria a coerência entre o que os
  raios e o desenho veem.

**[ponto de controle]**: antes de construir, a fase das vistas confere este desenho contra o código (como a 043 fez no
T055) e registra em `checkpoints.md`.

## R9. A medida

**Decisão**: a mesma da 043: uma cópia da partida (`develop` em 43347f7c) numa árvore própria com `npm ci` próprio,
as cenas do bench em GPU e CPU, alternando partida e ramo; a GPU conferida ociosa antes de medir.

## R10. Os smokes novos

**Decisão**: um arquivo de smoke `farOrigin` pelo caminho de autoria com os casos: a mesma cena na origem, a 10^6 m e a
10^7 m (imagem e trajetória); a câmera em movimento constante cruzando fronteiras de bloco (diferença entre quadros); os
pares de planos a 10 m, 1 km e 10 km (profundidade); e um arquivo `views` com duas câmeras, a segunda numa textura.
As comparações são motor contra motor (a mesma cena na origem), sem referência da CPU.
