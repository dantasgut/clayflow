# Research: Ordem do quadro por dependências declaradas

Decisões de desenho, a partir do `levantamento.md` e da leitura de `src/scene/flows/` e
`src/scene/systems/flowBinding/`. Nenhuma foi medida ainda; as que dependem de medida dizem qual.

## R1. De onde sai o que o estágio lê e escreve

**Decisão**: três fontes, nesta ordem, todas já existentes ou extensão delas.

1. **Os recursos dos shaders dos pipelines do Flow** (derivado, sem escrever nada): cada `WgslResource` já diz quem o
   fornece (`pool`, `consumer`, `slot`) e como é ligado (uniforme, textura amostrada e `storage: 'read'` = leitura;
   `storage: 'read_write'` e textura de storage com escrita = leitura e escrita). A C2 já percorre esses recursos para
   montar os layouts; passa a guardar também o conjunto (dado, acesso) por Flow. Cobre as 69 leituras por `{consumer}`
   que hoje não são declaradas em lugar nenhum (o desenho lendo a luz rebatida, a névoa, o céu), sem tocar nos Flows.
2. **Os slots, com direção**: `slot.*` ganha a opção `access: 'read' | 'write' | 'readWrite'`. O padrão é `'read'`;
   `target` é sempre escrita; `entities.owns` já é escrita dos descritores listados. O slot vale para o que o Flow faz
   fora dos shaders (cópias, alvos de desenho, despachos indiretos) e corrige o que a ligação não prova (`read_write`
   só lido).
3. **`uses`** no Flow: a lista dos dados que ele alcança sem slot nem recurso de shader (os acessos diretos ao
   diretório). Cada entrada: o dado, o acesso e o atraso. É a porta de saída para os cerca de 50 arquivos com acesso
   direto; o alvo é que ela fique vazia onde um slot resolve.

**Racional**: a FR-005 pede reusar o que existe; a maior parte da declaração já está nos shaders. Nenhuma ligação a
mais: a direção é metadado da C2, não recurso de GPU.

**Alternativas**: uma lista `reads`/`writes` escrita à mão em cada Flow — duplica o que os recursos dos shaders já
dizem e diverge deles; inferir a escrita pelo `written()` e pelo `ctx.produced` em execução — só se sabe depois de
rodar, e a ordem tem de existir antes.

## R2. O que é "um dado" no grafo

**Decisão**: uma chave por unidade que a C2 já aloca — `pool:<chave do pool>`, `desc:<schema>.<descritor>` (o
descritor de um Resource único ou a textura de um alvo), `work:<tipo do Flow>.<descritor>` para o trabalho lido por
outro Flow. Um canal temporal é o mesmo dado com atraso: `lag 0` é o dado do quadro, `lag ≥ 1` não cria aresta.

Os dados por entidade (os vértices de cada geometria) entram pelo descritor do tipo: `desc:Geometry.vertices` é um nó
só, com todos os Flows que escrevem vértices como escritores de entidades diferentes. Escritores de entidades
disjuntas do mesmo descritor não precisam de sequência entre si (R4).

**Racional**: é a granularidade em que a ordem atual já raciocina ("depois de toda geometria escrita").

## R3. A ordem

**Decisão**: ordenação topológica (Kahn) sobre os Flows ativos; aresta do escritor para o leitor de cada dado com
`lag 0`. O desempate entre Flows sem relação é fixo e independe do registro: o rótulo de fase (na ordem de hoje),
depois o `type`, depois o `bodyType`. O grafo é refeito quando um Flow fica pronto, é suspenso ou sai; o resultado é
uma lista que o `ExecutionSystem` e o `FlowBinder` percorrem.

**Racional**: o desempate pela fase mantém a ordem nova perto da de hoje (menos diferenças a justificar no SC-003) e
torna o SC-005 (registro embaralhado) verdadeiro por construção.

**Revisto em 2026-12-07** (T063): o desempate pelo nome mudou a sequência de estágios sem relação e deixou a luz
rebatida média 1,3 ms mais cara na GPU (18,1 → 19,4 ms; pela ordem de registro, 18,06 ms; `checkpoints.md`). O
usuário escolheu desempatar pela ordem de registro dentro do rótulo de fase. As dependências continuam vindo só do que
cada estágio declara; o registro embaralhado dá os mesmos resultados, e o SC-005 foi reescrito para isso.

**Alternativas**: níveis paralelos (todos os Flows de um nível "ao mesmo tempo") — o WebGPU grava num codificador só,
não há ganho.

## R4. Dois escritores do mesmo dado

**Decisão**: um Flow que escreve um dado que outro também escreve no quadro declara de quem vem depois, pelo dado:
`access: 'readWrite'` com `after: ['<type>']` no slot (ou na entrada de `uses`). Sem isso, erro na montagem nomeando
os dois e o dado. Exceções que não pedem sequência: escritores de entidades disjuntas do mesmo descritor (os de
`entities.owns`), e escritores de `bodyType` diferentes no mesmo pool.

É o caso dos alvos do quadro (o desenho, as partículas, a composição da refração, o céu escrevem `color`): a cadeia
fica declarada onde hoje há −50, −67, −70.

**Racional**: a sequência entre escritores é informação que não existe nos dados; tem de ser dita. Dizê-la pelo dado
(e não por um número) é o que a constituição pede.

**Alternativas**: versões do dado como num grafo de quadro clássico (cada escrita gera uma versão, o leitor nomeia a
versão) — mais exato, mas exige nomear versões em 47 Flows; o `after` por dado dá a mesma ordem com menos texto.

## R5. Zerar e depois escrever no mesmo quadro

**Decisão**: é a regra do R4: quem zera é o primeiro escritor; os que preenchem declaram `after` dele; quem lê no
quadro vem depois de todos. Os pedidos de páginas de sombra e de texturas virtuais lidos no quadro seguinte são
leitura com `lag 1` e não entram na ordem.

## R6. O acesso não declarado

**Decisão**: o diretório de recursos que o Flow recebe (`ctx.resources`, `bound`) passa a ser uma vista por Flow que
confere cada pedido (`bufferOf`, `textureViewOf`, `ensureAllocated`) contra o que o Flow declarou e lança um erro com
o Flow e o dado. A conferência é uma consulta a um conjunto; fica ligada sempre.

Durante a migração há um modo de aviso: a C2 emite o evento com o Flow e o dado em vez de lançar. O modo sai no fim
da fase em que os 47 estão declarados.

**A medir**: o custo por quadro nos Flows que pedem ao diretório dentro do `dispatch` (o `ForwardFlow` tem 22
ocorrências). Se aparecer, a vista guarda o resultado por geração do recurso.

## R7. A preparação do quadro

**Decisão**: `FlowBinder.prepareFrame` percorre os runtimes na lista do grafo em vez da ordem de inserção do `Map`.
Um Flow novo entra na lista quando fica pronto, no lugar que o grafo dá.

## R8. O quadro anterior das transformações e da geometria

**Decisão**: `WorldTransform` ganha `history` (profundidade 1) e o leitor usa o canal do pool com `lag 1`
(`slot.poolChannel`, que já existe); sai o pool `PreviousWorldTransform` e a cópia. Para os vértices, o descritor
`vertices` das geometrias escritas pela GPU ganha `history`, e `previousVertices` sai.

**Risco**: o anel troca de buffer a cada quadro, e os vértices são ligados como buffer de vértices no desenho e lidos
pela estrutura de raios. É preciso conferir que quem liga pelo slot recebe a fatia atual a cada quadro sem remontar
ligações (o canal já faz isso para os alvos, pelo `view(0)`); e que geometria que não muda no quadro não gira o anel
(o giro é só quando o produtor grava — então `lag 1` de uma geometria parada tem de devolver a própria fatia atual).
Se o canal não cobrir o caso da geometria parada, o plano pede uma extensão do canal (a leitura por atraso devolve a
fatia mais recente válida), não uma exceção ao Princípio VII.

**A medir**: a memória é a mesma de hoje (duas cópias); o custo deixa de ter a cópia por quadro.

**Conferido (2026-12-06, T040)** em `src/scene/systems/TemporalChannel.ts`: o anel gira no início do quadro se a fatia
atual foi gravada no quadro anterior (`advance`). Numa geometria que o produtor reescreve num quadro e deixa parada no
seguinte, o anel gira e a fatia atual fica sem conteúdo — o desenho, que liga o atraso 0, leria lixo. O canal não cobre a
geometria parada, como o risco previa. Além disso:

- os vértices são ligados fora do canal (buffer de vértices do desenho, das sombras, da estrutura de raios, do descarte
  e dos sprites, todos por `bufferOf` com o buffer guardado entre quadros): girar o anel pede que cada um desses
  leitores troque o buffer a cada quadro;
- há produtores que escrevem só parte do registro (a superfície dos corpos moles grava a posição e a normal; as
  coordenadas de textura vêm da CPU): a fatia nova teria de receber o resto;
- as matrizes de mundo moram na arena de pools da GPU, lida por região; o anel de um pool da arena gira regiões.

**Decidido (2026-12-06)**: a série, não a cópia. A alternativa de um canal que guardasse o quadro anterior por cópia
ficou de lado — deixava os leitores por fora da série. O usuário: "Estas adaptações me cheiram a gambiarra, você sabe
que a série temporal é a peça para evolução no tempo". O que a série precisa:

- **gravar quando o produtor anuncia**: a fatia atual passa à outra memória na primeira gravação do quadro, e o quadro
  anterior é a que era atual; num quadro sem gravação nada gira e o anterior é a própria atual (movimento zero). Assim o
  produtor que grava só às vezes (a composição das matrizes volta cedo com a cena parada) fica certo;
- **a série de um pool na arena da GPU**: as duas memórias são regiões da arena (`pool:<chave>` e `pool:<chave>@1`);
  girar é trocar, no cabeçalho, a base que cada região mostra — no máximo duas palavras, e quem lê pela arena não religa
  nada. Feito para as matrizes de mundo; o pool `PreviousWorldTransform` e a cópia saíram;
- **os vértices pela série**: os leitores (desenho, sombra, estrutura de raios, descarte, sprites) ligam a fatia do
  quadro, e o produtor grava o registro inteiro (a superfície dos corpos moles gravava só a posição e a normal, contando
  com o resto no buffer — estado entre quadros escondido).

## R9. Ligar e desligar por quadro

**Decisão**: generaliza o `ctx.produced` que já existe. No `framePrepare` o Flow pode declarar que não roda no quadro;
a C2 não o grava e marca tudo o que ele escreveria como não produzido no quadro. O leitor pergunta pelo slot se o
dado é do quadro. O nó continua no grafo: desligar não refaz a ordem.

**Racional**: `produced` já é "este Flow escreve este dado neste quadro", com um produtor só e consulta pelo leitor;
falta só valer para o Flow inteiro e para todos os dados dele.

## R10. A memória dos alvos temporários

**Decisão**: um descritor de textura pode se declarar `transient` (o conteúdo não vale além do quadro). Para esses, a
C2 calcula o intervalo de uso na lista do grafo (do primeiro escritor ao último leitor) e dá a mesma textura a dois
descritores de mesma spec cujos intervalos não se cruzam. Nada muda para quem não se declara.

**A medir antes de construir**: quanto os candidatos somam (os pingue-pongues e as texturas por efeito do `PostFlow`,
os alvos intermediários da refração e das nuvens) numa cena com tudo ligado. Se o ganho for menor que 5 % da memória
de alvos, a história 6 fecha com a medida e sem a peça.

## R11. Mais de uma vista

**Decisão de alcance**: é a peça maior da spec e a única que muda o modelo de instâncias: hoje todo shader lê a
"câmera ativa" única. O desenho — uma `Vista` (câmera + alvo) como Resource, os Flows que dependem da vista
instanciados por vista como já são por `bodyType`, a câmera ativa fornecida por vista — é pesquisado numa fase
própria, depois de as outras histórias estarem fechadas, com ponto de controle antes de construir. Se o levantamento
dessa fase mostrar que ela pede mudar o que os Flows calculam (FR-023), ela sai para spec própria e a 043 fecha com as
sete histórias.

**Levantado (2026-12-06, T054)** pelo grafo, na cena de desenho do teste da ordem: os estágios que leem a câmera ativa
(`Camera.view`) ou os alvos do quadro (`FrameTargets.*`), e os que vêm depois deles pelas dependências.

- Dependem da vista 28 dos 50 registros: as nuvens (ruído, luz, marcha), as matrizes de sombra, a superfície
  paramétrica (a malha adaptativa por câmera) e, por ela, a estrutura de raios, as sondas da luz rebatida e as cáusticas,
  a sombra e os pedidos de páginas, a névoa e o alcance dela, a perspectiva aérea, o desenho, as partículas, a sombra de
  área, os cinco da refração, a composição, o excesso e a máscara do céu, o pós e a interface. Não dependem: a física,
  as transformações, a câmera, as tabelas, o céu, o estado das luzes, o ambiente do céu, os emissores e os respingos.
- Vários dos que dependem guardam estado entre quadros em recursos únicos na cena: as sondas de tela da luz rebatida
  (`screenHistory`, `change`), a névoa (`history`, `reach`, `frame`), a refração (as cinco séries), a sombra de área
  (as médias), a marcha das nuvens, os pedidos de páginas da sombra e a pirâmide do desenho. Por vista, cada um precisa
  do seu.
- Mudam o que calculam: as cascatas de sombra são ajustadas a uma câmera; os pedidos de páginas viriam de várias vistas
  para um atlas só (juntar os pedidos); a malha adaptativa da superfície e a estrutura de raios que a lê seguem uma
  câmera.
- O `OffscreenRenderTarget` e o `CanvasRenderTarget` existem e nenhum estágio os consome.

**Decidido (T055)**: a história 7 sai para spec própria, como o R11 previa para o caso de os estágios terem de mudar o
que calculam (FR-023). Lá: a `Vista` (câmera + alvo) como Resource; os recursos por vista (a névoa, a refração, as
sondas de tela, a sombra de área, as nuvens, a pirâmide); a junção dos pedidos de páginas de várias vistas; as cascatas
e a malha adaptativa por vista. A 043 fecha com as outras sete histórias.

## R12. O grafo exportado

**Decisão**: `Application.frameGraph()` devolve os nós (o `type`, o rótulo de fase, ligado ou não), as arestas (de,
para, o dado) e o tempo por nó do último `gpuFrameTimed` (`flowsMs`, que já existe). O evento `frameGraphChanged`
avisa quando a ordem é refeita. Sem formato de arquivo: o painel do app e os testes leem o objeto.

## R13. A migração sem quebrar

**Decisão**: o grafo entra primeiro em paralelo. A C2 calcula a ordem pelo grafo e a compara com a de hoje a cada vez
que refaz, emitindo as diferenças e os acessos não declarados como diagnóstico; a gravação segue pela ordem antiga
até a comparação não ter diferença sem justificativa. Só então a gravação troca para o grafo e a prioridade deixa de
ordenar. Um teste guarda a ordem de hoje dos 47 (um arquivo de fixture) como a referência do SC-003.

**Racional**: são 47 Flows e cerca de 50 arquivos; trocar tudo de uma vez não deixa saber qual declaração errou.

## R14. Verificação

- Unidade (Vitest): o grafo puro (ordem, ciclo, dois escritores, `lag`, desempate, Flow desligado), a derivação dos
  acessos a partir dos recursos de um pipeline, a vista do diretório, a ordem do `framePrepare`, o registro
  embaralhado.
- A ordem dos 47 contra a fixture, com a lista de diferenças justificadas.
- Smokes: na iteração, só os casos do que cada fase toca; a bateria completa no fechamento, com as fixtures de imagem
  e de trajetória sem diferença.
- Medida: o tempo de CPU da gravação e o de GPU por quadro nas cenas do bench, antes (fase 1) e depois (fechamento).
