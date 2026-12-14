# Pontos de controle da 045

## 2026-12-11 — fase A, primeira parte: o material mecânico

Ramo `feature/045-tipos-de-corpos`, saído de `feature/046-colisoes` (as fases A e B da 046 já estão nele: a cena de
colisão e a grade única). O `develop` ainda não tem as specs; os pedidos de integração entram na ordem dos ramos.

**Feito**

- `MechanicalMaterial` (T003, T004): Resource em pool, 96 bytes por material, com as propriedades em unidades físicas
  gravadas nas unidades do solve (Lamé a partir de Young e Poisson; ângulos em radianos). Valor fora do domínio físico
  é erro na criação. A regra de combinação do contato (média geométrica no atrito, o maior na restituição; declarável)
  e o material padrão documentado. Seis materiais prontos (água, óleo, borracha, aço, madeira, areia).

**Desvio do plano**

- T001: o ramo saiu de `feature/046-colisoes`, não do `develop`, pela razão acima. A medida de partida (T002) fica
  junto da medida T017, antes de os solvers passarem a ler o material — até lá nenhum programa muda.

**Próximo**: `BodyRecord` e o índice do corpo em cada partícula (T005, T006).

## 2026-12-11 — fase A, segunda parte: o registro por corpo e o índice em cada partícula

**Feito**

- `BodyRecord` (32 bytes, em pool): a faixa das partículas do corpo, o slot do material (ou nenhum: o padrão), as
  marcas e o tempo em repouso. Todo corpo de partículas (fluido e mole, nos seis esquemas) o declara.
- Cada partícula guarda o slot do registro do corpo dela no quarto componente do bloco (`block.w`), que estava livre.
  Quem grava é o mesmo mecanismo que já resolvia índices de slot no envio; ele ganhou duas extensões pequenas: a chave
  pode ser o componente de um vetor (`block.w`) e o dado por campo aceita a referência a outro Resource.
- Os cinco programas de mudança de âncora zeravam esse componente; agora o preservam.
- A opção `material` nos corpos de fluido e moles. O material tem de estar na cena antes do corpo (o erro diz isso).

**Falta da T005**: o `BodyRecord` tomar o lugar do `SoftBodyRange` e do que o `FEMBody` repete (hoje os dois convivem
com ele, cada um com a faixa do corpo).

**Conferido**

- Testes de unidade: 2 447 passam (o registro e o índice por partícula conferidos no conteúdo enviado à GPU, perto e
  longe da origem).
- Smokes com as mesmas referências: `trajectories`, `fluidBehavior`, `softEnergy`, `femElastic`, `coupling`,
  `particles`, `farOrigin`.

**Próximo**: o módulo WGSL `body_material` (T007), o material padrão da cena e a leitura do material pelos solvers.

## 2026-12-11 — fase A, terceira parte: o caminho até o material na GPU

**Feito**

- O módulo WGSL `body_material` (`body_of`, `material_of`): do bloco da partícula ao registro do corpo e dele ao
  material. Os dois pools são da cena; o estágio não liga nada.
- O material padrão da cena (`defaultMaterialByEvent`): entra na montagem da cena e ocupa o slot 0 do pool, onde os
  programas o leem quando o corpo não declara material. As propriedades de material do `ParticlePhysics` (densidade,
  viscosidade, restituição, Young, Poisson) valem para ele, por compatibilidade.
- O primeiro leitor: o amortecimento do XPBD sai do material do corpo de cada partícula. Com o material padrão as
  trajetórias são as mesmas.
- O corpo rígido com `material`: a massa pela densidade vezes o volume da forma, o atrito, a restituição e o
  rolamento (T014).

**Decisão**

- O material padrão é um Resource da cena (como a cena de colisão), não um valor embutido nos programas: o pool de
  materiais existe sempre, e um valor só vale para a CPU e para a GPU.

**Conferido**

- Testes de unidade: 2 454 passam. Smokes com as mesmas referências: `softEnergy`, `trajectories`, `coupling`,
  `softSurface`.

**Próximo**: os solvers de fluido lendo o material por corpo (T010–T012). É a parte que muda contas: o SPH com
densidades diferentes pede a formulação por densidade de número, e a leitura do material do vizinho entra no laço
interno (a medida T017 decide se as propriedades lidas ali passam ao registro do corpo).

## 2026-12-11 — fase A, quarta parte: o SPH com o material de cada corpo

**Feito**

- O SPH lê a massa da partícula, a densidade de repouso, a rigidez, a viscosidade e a restituição do material do corpo
  de cada partícula. Dois corpos de materiais diferentes convivem no mesmo pool.
- Na interface entre materiais a conta é a da densidade de número (Solenthaler e Pajarola 2008), escolhida por par: a
  força do par é a mesma nos dois (o momento se conserva). Entre partículas do mesmo material a conta é a de antes.
- Smoke novo `materials2`: o líquido leve (500 kg/m³), que começa embaixo do pesado (1000 kg/m³), sobe de 16 cm para
  41,6 cm de altura média e o pesado desce para 20 cm, em 10 s, sem perder partícula. Com densidades iguais os dois
  ficam onde estavam.

**Mudança de rumo no caminho até o material**

- A primeira versão lia o registro do corpo e depois a linha do material (duas ligações a mais por programa). O
  programa de colisão do SPH já usa as dez ligações de armazenamento que este adaptador permite por estágio, e a
  composição recusou. Ficou uma tabela por corpo no trabalho do solver, indexada direto por `block.w`: uma ligação e
  uma leitura. Na colisão, nenhuma: a integração deixa a massa e a restituição no campo da força, que ela já zerava, e
  a colisão lê e zera.

**Referência regravada, com a explicação**

- `fluidBehavior` (os casos do SPH com tensão superficial): o estado mudou nos últimos bits. Bisseção: a diferença
  nasce no programa de forças, só no trecho da tensão superficial, e só quando a densidade de repouso vem da tabela em
  vez do parâmetro — conferi dentro do programa que os dois valores são bit a bit iguais. O compilador da GPU reagrupa
  a conta de ponto flutuante de outro jeito, e a cena (respingos) amplia a diferença de último bit. As conferências
  físicas do smoke passam; os casos sem tensão superficial e os do PBF continuam idênticos à referência antiga.

**Conferido**

- Testes de unidade: 1 823 do motor passam. Smokes: `materials2` (novo), `fluidBehavior` (regravado; a segunda rodada
  bate), `trajectories`, `coupling`, `particles`, `wetting`, `fluidSurface`, `farOrigin` com as mesmas referências.

**Próximo**: o PBF (T011) e o MPM (T012) pelo mesmo caminho; os outros leitores (T015); a medida T017.

## 2026-12-11 — fase A, quinta parte: o PBF com o material de cada corpo

**Feito**

- O PBF lê a massa da partícula, a densidade de repouso e a restituição do material do corpo de cada partícula. A
  restrição de volume é a mesma em todo material (o espaçamento é um por domínio); o material entra pelo peso do
  inverso da massa na correção de posição — a partícula mais leve se move mais, e o par conserva o momento.
- `materials2` no PBF: o leve sobe de 16 para 42,2 cm e o pesado desce para 20,2 cm em 10 s; com densidades iguais
  nada muda; o corpo sem material cai igual ao que declara o material padrão.

**Referência regravada, com a mesma explicação da parte anterior**

- `fluidBehavior`, casos do PBF com tensão superficial (`drop/PBF-water` e os três de taxa de quadros, que continuam
  iguais entre si): mudam nos últimos bits porque a densidade de repouso e a massa da coesão vêm da tabela. Os casos
  sem tensão seguem idênticos à referência antiga.

**Conferido**

- Testes de unidade: 1 824 do motor passam. Smokes: `materials2`, `fluidBehavior` (regravado; a segunda rodada bate),
  `trajectories`, `coupling`, `particles`, `farOrigin`, `wetting`. `fluidField`: só o tempo do caso `high` (47,3 ms
  contra 45), a falha antiga (C19).

**Próximo**: o MPM (T012), os outros leitores (T015), a medida T017.

## 2026-12-11 — fase A, sexta parte: o MPM com o material de cada corpo

**Feito**

- O MPM lê a massa da partícula e as constantes da lei do material (módulo volumétrico e viscosidade do fluido; μ e λ
  do sólido) do material do corpo de cada partícula, pela tabela por corpo do solver. No MPM a partícula só lê o
  próprio material: não há leitura do vizinho.

**Fica para depois, registrado nas tarefas**

- A lei do material continua a do pool (fluido ou sólido elástico) até a fase G trazer a plasticidade e o granular.
- A densidade usada pelo empuxo na grade continua a da cena (o nó mistura materiais).

**Conferido**

- Testes de unidade: 1 825 do motor passam. Smokes com as mesmas referências (o MPM não mudou nenhum bit):
  `trajectories`, `softEnergy`, `coupling`, `fluidBehavior`, `energy`.

**Próximo**: os outros leitores da massa única (T015: o contato entre partículas, a energia dos corpos moles, as
secundárias, a molhagem), a medida T017, e o que falta das T005, T009 e T013.

## 2026-12-11 — fase A, sétima parte: os outros leitores da massa única

**Feito**

- O contato entre partículas de solvers diferentes lê o inverso da massa de cada partícula de fluido pelo material do
  corpo dela (antes: uma massa por pool, a da cena). A tabela por corpo aceita vários pools de uma vez (os registros
  dos corpos são um pool só).
- A energia dos corpos moles do MPM soma com a massa e μ, λ do material de cada corpo.

**Falta da T015**: a película e a molhagem usam um líquido só por cena (viscosidade, densidade, tensão superficial);
passam ao material junto com a tensão superficial (T009).

**Conferido**

- Testes de unidade: 1 826 do motor passam. Smokes com as mesmas referências: `coupling`, `softEnergy`,
  `trajectories`, `energy`, `materials2`.

**Próximo**: a medida T017 (o custo da leitura por corpo contra a partida) e o fechamento do que falta na fase A
(T005, T009, T013).

## 2026-12-11 — fase A, oitava parte: a medida do custo e o atalho do material único

**Medido** (`baseline.md`): 64 000 partículas, a árvore de partida contra a atual, rodadas alternadas.

- A primeira versão custou +19 % no SPH (3,75 → 4,47 ms) e +3 % no PBF.
- Pelo critério da tarefa, o laço dos vizinhos deixou de ler o material do vizinho quando os corpos do solver têm um
  material só (o estágio escreve isso nos parâmetros por evento). SPH: 3,82–3,86 ms (+2,6 %); PBF: 4,34–4,38 ms (na
  variação da partida, 4,19–4,38).
- A cena com dois materiais paga a leitura por vizinho.

**Conferido**

- Testes de unidade: 1 827 do motor passam. Smokes com as mesmas referências depois do atalho: `fluidBehavior`,
  `materials2`, `trajectories`, `coupling`, `particles`.
- A cópia da árvore de partida e o smoke de rascunho da medida foram removidos.

**O que falta da fase A**: `BodyRecord` no lugar de `SoftBodyRange`/`FEMBody` (T005); a tensão superficial, o ângulo
de contato e a película por material (T009, T015); no XPBD e no FEM, a restituição, o μ e o λ dos elementos e a
complacência das arestas pelo material (T013).

## 2026-12-11 — fase A fechada no que cabia; fase B, primeira parte: uma mudança de âncora só

**Fase A — o que ficou aberto, registrado nas caixas**

- T009 e T015: a tensão superficial, o ângulo de contato e a película por material (hoje um líquido só por cena).
- T013: o amortecimento do FEM por segundo (entra na T024) e a restituição do XPBD e do FEM (fase C).
- T005 fechada com decisão: `SoftBodyRange` e `FEMBody` ficam (são grupos de despacho só dos corpos moles).

**Fase B — feito**

- Os cinco programas de mudança de âncora (um por solver de partículas) viraram um: `particle_rebase`. Ele lê o pool
  do slot `bodies` em palavras e os parâmetros do slot `work`; a peça de trabalho `ParticleRebase` tira os parâmetros
  do esquema do corpo (onde ficam o bloco e os campos de posição em duas partes). Cada solver declara o mesmo
  pipeline e continua disparando no seu estágio. É a fase reusada por slot, sem mecanismo novo.
- O inventário das fases por solver (`inventario.md`).

**Conferido**

- Testes de unidade: 2 462 passam. Smokes com as mesmas referências: `farOrigin` (os casos longe da origem exercitam
  a mudança de âncora nos cinco solvers), `trajectories`, `fluidBehavior`, `softEnergy`, `femElastic`, `coupling`.

**Próximo**: a predição, a colisão e a velocidade comuns do XPBD e do FEM (T023–T025), a parte de CPU do passo
(T026) e a limpeza dos parâmetros mortos (T027).

## 2026-12-11 — fase B, segunda parte: predição e colisão comuns do XPBD e do FEM; limpeza

**Feito**

- A predição e a colisão do XPBD e do FEM eram iguais fora os nomes: viraram `position_predict` e `position_collide`,
  escritos contra o slot `bodies`. Os parâmetros por iteração das duas fases ficam numa peça de trabalho
  (`PositionStep`).
- Limpeza: saíram os parâmetros sem leitor do XPBD e do FEM e as opções `mu`/`lambda` do estágio do FEM (as
  constantes elásticas são dos elementos). No XPBD, as regiões de parâmetros eram duplicadas por uma "cor" que nenhum
  programa lia. Os parâmetros próprios dos dois são agora uma região só.

**Conferido**

- Testes de unidade: 2 460 passam; a dívida de CPU por quadro do XPBD caiu de 5 para 4. Smokes com as mesmas
  referências: `trajectories`, `softEnergy`, `femElastic`, `coupling`, `softSurface`, `farOrigin`.

**Próximo**: a velocidade comum (T024). Ela muda o FEM: hoje ele perde 5 % da velocidade por subpasso (com 10
subpassos, cerca de 30 por segundo); a unidade única é por segundo, vinda do material. As referências do FEM mudam e
são regravadas com essa explicação.

## 2026-12-11 — fase B, terceira parte: a velocidade comum e o amortecimento numa unidade só

**Feito**

- `position_velocity`: a velocidade do XPBD e do FEM num programa só. O amortecimento é o do material do corpo, por
  segundo, nos dois.
- O FEM perdia 5 % da velocidade a cada subpasso (cerca de 3 por segundo sem tetraedros e 30 por segundo com eles);
  agora usa o do material (0,05 por segundo no padrão), como o XPBD. A opção `damping` do estágio do FEM saiu.

**Referências regravadas, com a explicação**

- `trajectories` (os três casos do FEM): os nós sem tetraedros caem agora quase sem freio — o desvio contra a
  referência antiga, 59,9 m em 4 s, é o da queda livre contra a queda com 5 % de perda por passo.
- `softSurface`, caso `fem-sprites`: a imagem do mesmo corpo no fim da queda.
- `softEnergy`, caso `fem-damping`: a conta esperada passou à lei única (1 − c·dt por subpasso) e a potência dissipada
  da GPU bate com ela dentro do limite de antes.
- `femElastic` passa sem mudança: o cubo de gelatina se sustenta e para com o amortecimento do material padrão.

**Conferido**

- Testes de unidade: 2 459 passam. Smokes: `trajectories` e `softSurface` (regravados; a segunda rodada bate),
  `femElastic`, `coupling`, `softEnergy`, `farOrigin`.

**Inventário**: dos 11 programas repetidos na partida (5 mudanças de âncora, 2 predições, 2 colisões, 2 velocidades)
ficaram 4 comuns.

## 2026-12-11 — fase B fechada

**Feito na última parte**

- O limite de passos de física por quadro é do relógio da cena (`Time.stepLimit`); saíram as oito cópias da mesma
  conta nos estágios.

**A fase B inteira**

- Uma mudança de âncora para os cinco solvers de partículas; predição, colisão e velocidade comuns do XPBD e do FEM;
  o amortecimento numa unidade só, do material; os parâmetros por iteração das fases comuns numa peça; os parâmetros
  sem leitor fora. Dos 11 programas repetidos na partida ficaram 4 comuns (`inventario.md`).

**Conferido**

- Testes de unidade: 2 460 passam. Smokes: `trajectories`, `particles`, `fluidBehavior` (com as referências em vigor),
  e os da parte anterior.

**Aberto na 045 depois das fases A e B**

- Fase A: a tensão superficial, o ângulo de contato e a película por material (T009, T015).
- Fases C a I: a resposta ao contato pelo material (C, depende da 046-D), sono/cinemático/energia para todo corpo
  (D), as classes de autoria (E), flexão, haste e volume (F), plasticidade e granular (G), ruptura e articulado (H),
  guias e portões (I).

**Próximo**: a 046, fase C (a tabela de formas e a fase larga).

## 2026-12-13 — Fase A: a tensão superficial e a película por material (T009, T015)

A tensão superficial e o ângulo de contato saíram do domínio e passaram ao material de cada corpo. A superfície do
líquido (`ParticlePhysics.liquidOf`) é a do material quando ele tem tensão própria (a coesão física na escala do
espaçamento, a adesão por Young–Dupré, o arrasto viscoso da parede); o material padrão da cena leva a do domínio, nos
dois modos (físico e adimensional), então as cenas de hoje não mudam de valor. Ela vai para a linha do corpo na tabela
do solver (`FluidMaterialRow`, 32 → 208 B: a coesão, a tensão contínua, a adesão e o arrasto dela, o cosseno de Young,
as vizinhas da gota solta e o ancoramento em cada superfície física), e os programas do SPH e do PBF a leem na linha
da partícula; os campos saíram dos parâmetros. O passo serve ao líquido mais forte, e a coesão e a adesão de cada um
são grampeadas pelo teto comum. A película e o contato do campo dos fluidos leem o líquido do material dos corpos (o
primeiro com tensão própria) — a película continua uma por cena (C20 nas pendências).

**Conferido**: os valores da linha iguais aos das contas antigas, número a número (coesão, tensão, adesão, arrasto,
cosseno, ancoramento, substeps; teste descartável). Testes de unidade (2 781), com o caso de dois líquidos de tensões
diferentes. Smokes: `wetting`, `materials2`, `coupling`, `particles`, `fluidField` (o caso de tempo: a água 40,2 ms,
a construção 7,7 ms).

**Regravado**: `fluidBehavior` — o estado dos casos com coesão ou adesão mudou em bits (os sem elas ficaram iguais, e
todos os critérios passam): os programas leem os mesmos valores da linha do corpo em vez do uniforme, e o compilador
arredonda diferente nesses trechos; nas cenas de respingo a diferença cresce (a represa: 3 para 5 partículas soltas).

**Próximo**: T018–T020 (testes, smokes e o ponto de controle da fase A).

## 2026-12-13 — Fase A fechada (T018–T020)

Testes de unidade (2 781) passam; smokes `materials2`, `trajectories`, `fluidBehavior` (regravado, ver acima),
`softEnergy` passam. Toda a fase A está feita: o material mecânico por corpo, o registro por corpo, os solvers lendo o
material do corpo, a tensão superficial e a película pelo material.

**Próximo**: a fase C (a resposta ao contato pelo material, T032 em diante; a 046 fase D, de que ela depende, está
feita).

## 2026-12-13 — Fase C: a combinação dos materiais e o quique (T032–T036, T039)

**Feito**: `material_combine` (a regra de maior código entre os dois lados) no solver rígido e no contato comum das
partículas, com as regras do material no registro do corpo rígido e nas linhas dos fluidos e do MPM. O amortecimento
único e a restituição global do rígido já estavam fora (046). XPBD e FEM ganharam a restituição no próprio contato: a
partícula que chega acima de 0,5 m/s sai com e·v — a posição do fim do subpasso é a que dá essa velocidade às posições
(a primeira versão, que só somava e·v·dt à posição na superfície, quicava 9 a 14 % abaixo na partícula e 78 % abaixo no
cubo mole).

**Quique** (`materials2`, solto de 1 m sobre um plano; referência com o amortecimento do material, `bounce.ts`):

| Material           | Esfera rígida | Cubo mole (XPBD) | Partícula | Referência |
| ------------------ | ------------- | ---------------- | --------- | ---------- |
| borracha (e = 0,8) | 61,1 cm       | 62,8 cm          | 62,9 cm   | 62,3 cm    |
| aço (e = 0,5)      | 23,9 cm       | 24,5 cm          | 24,8 cm   | 24,4 cm    |

**Achado no caminho**: o caso `cubos` do `softSurface` (um cubo FEM de 32 kg caindo sobre outro) passava com 0,75 cm de
folga contra o mínimo de 0,625, e caiu para −0,33 cm só porque o programa compilado mudou (com a restituição zero, o
mesmo caminho de antes) — o autocontato sob carga estava no limite: a média de Jacobi das correções converge devagar
com um nó em vários pares. A média passou a ser sobrerrelaxada (1,5): o cubo de cima fica 2,32 cm acima (a espessura é
2,5), e a dobra e a pilha do tecido seguem certas.

**Também**: o smoke `shaderLibrary` não carregava desde a 046 (a lista dos esquemas pegava valores que não são
esquemas, e o caso do contato rígido chamava funções que saíram); voltou a passar, com o caso da combinação.
**Regravado**: `trajectories` (a cena rígida, em bits, desvio 0: o atrito do par pela função nova).

**Falta da fase C**: T037 (o atrito e a restituição nos nós da grade do MPM), T038 (o limite de velocidade do XPBD
declarado, com contador), T040–T042.

## 2026-12-13 — Fase C: o atrito nos nós do MPM (T037)

Cada nó da grade soma, junto com a massa, a massa vezes o atrito dinâmico do material das partículas do sólido que
caem nele (o campo de preenchimento do nó virou essa soma); o nó em contato com um sólido perde a velocidade tangencial
pelo cone de Coulomb, com o atrito combinado com o do corpo dono, e o corpo recebe o oposto. O fluido do MPM fica sem
atrito de Coulomb (a viscosidade segura junto à parede), como o SPH e o PBF. A restituição no nó fica zero: o quique do
MPM vem da elasticidade do material.

**Regravado**: `trajectories` (só a cena do MPM sólido: desvio de 6,3 cm, igual a 30, 60 e 144 Hz) e a imagem
`particles` do MPM sólido — o cubo de neve pousa reto; antes as colunas inclinavam, a base escorregando no chão.

## 2026-12-13 — Fase C fechada (T038, T040–T042)

**T038**: o teto de velocidade dos solvers por posição (30 m/s fixo no programa) virou o limite do corpo, no registro
dele (`max_speed`; opção `maxSpeed` do corpo mole, padrão 30 m/s, `Infinity` sem limite). A partícula grampeada fica
marcada no passo (o quarto componente da velocidade, zerado no primeiro subpasso) e a passada da energia a conta na
fatia do corpo (`clamped`) — nada lido na CPU por quadro. A primeira versão contava quem estava no limite no fim do
passo e perdia o grampo (o amortecimento dos subpassos seguintes deixa a partícula logo abaixo dele). Caso `clamp` no
`softEnergy`: com o limite, 29,98 m/s e as 8 partículas na fatia do passo; sem limite, 49,96 m/s e zero.

**Conferido**: testes de unidade (2 786); smokes `materials2` (`quique`), `rigidContacts`, `contactSet`,
`trajectories`, `stacking`, `joints`, `coupling`, `fluidBehavior`, `softEnergy`, `softSurface`, `fastBodies`,
`shaderLibrary` passam.

**Próximo**: a fase D (sono, cinemático, estático e energia para todo corpo, T043 em diante).

## 2026-12-13 — Fase D: o tipo de movimento (T043)

`motion` (`dynamic`, `kinematic`, `static`) no corpo mole, no fluido e no rígido; as marcas no registro do corpo de
partículas e no do rígido (o quarto componente do centro de massa); o cinemático e o estático entram com massa zero.

**Regravado**: `trajectories` — a cena do FEM é queda livre sem chão, e no fim os nós passam de 30 m/s: o grampo já
agia; desde a T038 a marca dele fica no quarto componente da velocidade, que a comparação lê (as posições e as
velocidades são as mesmas).

## 2026-12-13 — Fase D: a energia dos fluidos e o formato comum (T044, T045)

**T044**: o fluido ganhou a série de energia — a faixa e os blocos foram para a base dos corpos de partículas (a mesma
peça do corpo mole) — e o estágio da energia, as fontes do SPH (a energia de Tait, pela densidade da partícula), do PBF
(pressão zero: a incompressibilidade é restrição, sem equação de estado) e do fluido do MPM (V₀·K/2·(J − 1)²), com a
tabela por corpo dos fluidos. Caso `fluids` no `softEnergy`: os três contra a f64 do estado lido no mesmo quadro
(iguais nos seis algarismos impressos). A ordem do quadro: a energia vem depois do campo dos fluidos, que escreve nos
pools deles.

**T045**: as duas séries (a do rígido e a dos corpos de partículas) com os mesmos campos; o rígido grava zero na
elástica e nas grampeadas.

## 2026-12-13 — Fase D: o sono (T046–T048)

O sono do corpo mole pelo canal temporal `BodySleep` e o estágio `BodySleepFlow` (ver `research.md`, R6, "Como
ficou"). `wake()`/`sleep()` pelo recurso do pedido (`BodySleepControl`); acorda pela força e pela edição do material.
Caso `dormir` no `energy`: o cubo mole pousado dorme depois de 0,5 s parado; `wake()` o acorda; a gravidade que muda o
acorda; `sleep()` num cubo caindo o para no ar (189,40 cm antes e depois de 0,5 s).

**Medida (T046)**: com metade dos 64 panos dormindo, o XPBD vai de 2,65 para 2,09 ms (o teto sem a metade: 1,94);
com todos acordados, a porta não pesa. Fica a porta por partícula e por grupo, não a compactação.

**Achados**: (1) o corpo de partículas é da GPU depois da inserção — uma mudança no dado dele é ignorada —, então o
pedido do autor virou um recurso à parte da CPU, referido pelo registro; (2) o fluido em repouso dormindo deixava
afundar o corpo que boiava nele, e a coesão ligada em execução não o acordava: o fluido só dorme com o acordar pelo
contato (T096); (3) a gravidade tem objetos próprios (chega como recurso pronto), o material está em pool (chega como
envio do pool): o estágio escuta os dois.

**Falta da fase D**: T047 (o fluido e o rígido na mesma marca), T049–T056.

## 2026-12-13 — Fase D fechada (T049–T056)

**T049, T050** (integradas no develop pelo #66; o conserto dos testes pelo #67): o corpo cinemático movido à mão e o
estático fora de todas as fases; a remoção sem salto nos outros.

**T051**: o XPBD acumula o multiplicador nas iterações do substep (Macklin et al. 2016) — antes, 4 iterações davam à
mola ~1000× a rigidez declarada. Referências do pêndulo (período a 0,008 % do exato em 10 s) e do oscilador (a mola a
0,036 % do passo implícito). O contato entre solvers ganhou lado, e a correção de posição deixou de virar velocidade (o
pano pulava sob o fluido). O `coupling` fluid-cloth passou a medir energia, queda livre e cedência (no develop ele
passava porque todo o fluido caía fora da janela conferida); o pano não declara permeabilidade (C21).

**T051b**: os solvers de partículas avançam juntos, subpasso a subpasso, com o contato entre eles no começo de cada
rodada (`src/scene/flows/Substeps.ts`; intercalados só onde nenhum estágio do meio escreve o que um membro posterior
lê). O pano segura 97 % do fluido e, assentado, estica 1,117× contra 1,097× do mesmo pano com a mesma carga nos nós; o
pico do impacto caiu de 4,00× para 1,38×. Custo: +0,14 ms por quadro na cena (0,84 % do quadro de 60 Hz).

**T047 (o rígido), T052, T053**: o corpo rígido tem registro, `wake()`/`sleep()` e a fatia do canal `BodySleep`; a ilha
do solver decide a cada passo (a trajetória não depende da taxa de quadros), com o limiar e o tempo dos corpos de
partículas, e o estágio do sono copia o estado para o canal. A pilha de 10 caixas por 60 s: a energia da série sobe no
máximo 0,0154 %, a de baixo entra 0,17 mm no chão. Um corpo de cada tipo dorme e acorda pela força e pela edição do
material; com muitos corpos, o XPBD custa 55 a 80 % menos dormindo; FEM, MPM e rígido caem 4 a 11 %, dentro do ruído da
frequência da GPU deste Mac.

**Achados e consertos**: o solve elástico do FEM não tinha a porta do sono; o autocontato pula o par de dois lados
parados; as partículas secundárias passaram a ler o fluido depois do contato; a medida por passe passa de 128 passes
com o grupo de subpassos. Registrados: a edição do material não chega ao rígido (C22); o corpo por posição rígido, leve
e com quique pousado vibra (C23).

**Fica aberto da fase D**: a T047 só no fluido — ele dorme com o acordar pelo contato (T096, fase H).

## 2026-12-13 — Fase E fechada (T057–T070)

O autor cria pelo tipo, sem citar algoritmo: `Cloth` (a malha, a espessura e o material; a massa pela área), `Rod` (a
linha, o raio e o material; a complacência da barra), `GranularBody` (o MPM sólido, com `fill`), `ArticulatedBody` (elos
e juntas, inseridos por evento), o `SoftBody` de volume (o solver pelo que ele declara) e o `FluidBody` (PBF por padrão,
com `fill`). `solver` substitui `algorithm` (sinônimo aceito). A tabela de suporte segue a regra "erro só se aplicável"
(decisão do usuário): o que não se aplica ao tipo é ignorado — viscosidade e tensão superficial são só de líquido. O PBF
lê a viscosidade do material. A massa e a inércia do rígido batem com a referência analítica a 9 algarismos.

**Smoke `bodyTypes`**: cada tipo simula e aparece na imagem; o cubo elástico com o mesmo material no FEM, no XPBD e no
MPM a 14,8, 14,9 e 17,2 cm; a água no PBF e no SPH no que o volume dá, a do MPM no que a folga de uma célula junto aos
sólidos fixos dá (C14); o caminho cru; a cena a 10⁶ m igual à da origem (0,000 mm).

**Achados**: o `SoftBody` de tetraedros sem massa nem material ficava fixo (a massa vem agora da densidade do material
padrão) — e o `dormir-custo` media os cubos do FEM fixos sem querer; os casos `close` e `edge` do `fluidField`
dependiam de um instante só da água (C24, feita: 5 trajetórias; o realce pelo percentil 99,9); o tecido longe da
origem diferia pelas coordenadas do autor, não pelo motor; a C14 (a faixa de contato da grade do MPM) medida com quatro
faixas — fica a de hoje, o conserto é o contato no nível da partícula.

## 2026-12-14 — Fase F fechada (T071–T080)

**Flexão do tecido (T071)**: a dobradiça pelo ângulo diedro com sinal, resolvida pelo grupo do corpo junto das
arestas; rigidez k = D·|e|²/(A₁ + A₂) — a energia das dobradiças bate com a da placa curvada a 3 % nas malhas em grade
e equiláteras. Numa chapa rígida o XPBD por cores converge devagar (a chapa de plástico verga 9× a viga): mantido no
XPBD com a flecha publicada, por decisão do usuário; a convergência é a C26.

**Haste de Cosserat (T072)**: a flexão e a torção ao longo da cadeia, com um referencial por segmento. O Gauss-Seidel
pedia ~64 subpassos numa haste de 16 pontos; o usuário escolheu o solver direto (Deul et al. 2018): a eliminação por
blocos 6 × 6 resolve cada haste exata numa invocação. A haste engastada fica a 0,960 da viga de Euler–Bernoulli
(L − l/2) e o quadro em L a 0,960, com a torção em 55 % da flecha.

**Volume no XPBD (T073)**: um volume por tetraedro; o cubo assenta a 14,9 cm no XPBD e 14,8 no FEM.

**Coloração na GPU (T074)**: as arestas, as dobradiças, os volumes e os tetraedros do FEM coloridos e ordenados na GPU,
um grupo por corpo, na mudança de topologia (disputa dos nós pela chave `pcg_hash`). O teto das arestas foi a 63 (a
paralela usa mais cores). Os pools novos ligados por slot (o slot religa na realocação; pelo nome, o grupo de ligação
ficava com o buffer de antes).

**Energias (T075)**: a flexão, o volume e a haste na série de energia; a da haste engastada dá 0,925 da viga.

**Custo (T077)**: a flexão abaixo do ruído, os volumes de 1296 tetraedros 1,8 %, a haste de 64 pontos 0,3 % do quadro.

**Achados**: C27 (anterior à 045) — inserir um tecido com a cena andando deixa o desenho da superfície ligado ao pool
de partículas de antes. O `coupling` `soft-xpbd` media a parada da esfera em dois instantes (dependia da fase): agora a
média de 1 s contra a do seguinte.

## 2026-12-14 — Fase G fechada: plasticidade e granular (T081–T088)

Ramo `feature/045-plasticidade` (sobre `feature/045-flexao`).

**Leis do MPM (T081)**: a lei vem do material — von Mises (o escoamento e o endurecimento) e Drucker-Prager (o ângulo
de atrito e a coesão) sobre a deformação de Hencky; a neve de Stomakhin pelos limites críticos (θc, θs, ξ; três opções
novas no `MechanicalMaterial`, e o `SNOW` pronto). Uma lei por material. O estado plástico, a energia dissipada e a
marca do escoamento nos componentes livres da partícula, sem campo nem ligação a mais.

**Areia**: o cone de Klár casado com Mohr-Coulomb em deformação plana (o externo deixava o monte 7° a 9° acima do
atrito), com a correção de volume de Klár. O sono passou a ver o grão que ainda cede: só pela velocidade, o monte
dormia no meio do desmoronamento. O flanco: 21,6°, 31,3° e 37,3° para φ de 20°, 30° e 40° (limite ±4°).

**FEM (T082)**: o retorno de von Mises no fim de cada passo move a forma de repouso do elemento. Achado: o FEM rígido
para o tamanho do elemento respira ~8 % na entrada (C28, anterior à 045); o caso usa uma espuma.

**Energia (T083)**: a série ganhou a energia dissipada pela plasticidade (MPM e FEM).

**Passo (T084)**: três defeitos do MPM achados e corrigidos — o passo ignorava o material de cada corpo; a neve
endurecia sem teto (agora 20×, com que o passo conta); e a grade truncava as parcelas em ponto fixo para o zero, o
que freava os grãos leves com a ordem da gravidade (agora arredonda, com a escala pela massa da partícula). Em 10 s, a
energia com a dissipada não sobe.

**Referências regravadas**: `trajectories`, `particles` (MPM), `fluidBehavior` e `parametricSurfaces` (o estado do
MPM e o lago): o arredondamento da grade muda o resultado do MPM nos últimos bits (0,45 mm no sólido, 0,03 mm no
fluido, nas trajetórias).

## 2026-12-14 — Fase H fechada: ruptura e articulado (T089–T100)

Ramo `feature/045-plasticidade` (a fase H segue no mesmo ramo da G).

**Decisões do usuário** (2026-12-14): "Reserva na entrada" para os pedaços; "Ligações entre partículas" para o que
rompe (o tecido não rasga).

**Ruptura (T089, T090, T094)**: cada ligação guarda a deformação de ruptura do material (tensão de ruptura sobre o
Young). Rompem a aresta, o segmento da haste e o elemento do FEM; a dobradiça e o tetraedro do volume caem quando um
par de nós deles passa do limite. A energia no limite entra na série como dissipada (o campo da série virou
`dissipated`: plasticidade e ruptura).

**Pedaços (T091)**: o corpo que pode partir reserva `maxPieces` registros (padrão 8). A rotulagem por componente conexo
é a mesma das ilhas da 046 (`component_label.wgsl`, que as ilhas passaram a usar), num grupo por corpo, só quando
as ligações rompidas mudam. Os pedaços colidem entre si e dormem cada um por si; a leitura dá o registro de cada
partícula e `SoftBody.piecesOf` o pedaço. Passar do teto avisa uma vez.

**Rígido (T092)**: `breakForce`/`breakTorque` na junta. **Custo (T093)**: refazer os pedaços custa 0,05 ms na barra e
1,48 ms (8,9 %) no pior quadro da placa que estilhaça em 64 pedaços — sem fatiar. **Articulado (T095)**: o conjunto
dorme, acorda e tem energia como um corpo; o boneco tomba sem as juntas abrirem. **Acordar por contato (T096)**: os
corpos de partículas que dormem acordam quando um sólido que se move os toca (XPBD e FEM) ou a grade em volta se move
(MPM).

**Referências regravadas**: `trajectories` (a corrente do XPBD, 2,3 mm) e `parametricSurfaces` (o estado do XPBD e do
FEM): o ramo da ruptura no solve das arestas e do FEM, nunca tomado nessas cenas, muda o código que o compilador gera
(a junção das contas em ponto flutuante); conferido — sem o ramo, bit a bit; só com o retorno antecipado, bit a bit.

## 2026-12-14 — Fase I: guias, inventário, bateria e portões (T101–T107)

**Guias (T101, T102)**: os guias da física descrevem os tipos de corpo, o material e a tabela de suporte, as fases
comuns, o ciclo de vida, os limiares publicados e cada solver como está; o inventário dos smokes cobre todos.

**Inventário (T103)**: nove repetições achadas entre os solvers, corrigidas: a fronteira e as paredes dos fluidos (com a
C30), a escolha da cor comum aos dois modos da coloração (decisão do usuário, "Conta comum, dois modos"; a disputa e
a contagem ficam em cada modo, pelo arranjo de memória de cada um), o começo de cada cor, o gradiente e a energia do
elemento do FEM, os limiares do sono, a cinética e a potencial das fontes de energia, a rotação da haste e os testes
da ruptura.

**C30 (decisão do usuário)**: o domínio dos fluidos segura o fluido no chão e nas quatro paredes (antes, só nos lados
mínimos; pelos máximos ele saía). O topo ficou aberto: um teto esmagava o bloco do `particles`, que começa acima da
caixa.

**Tentado e desfeito**: o fluido dormir (C29). **Medida (T104)**: o custo das mecânicas novas está publicado; a
comparação por estágio contra a partida não pôde ser refeita (C31: o perfil por passe não marca os subpassos do grupo
dos solvers de partículas).

**Bateria (T105)**: os smokes de física passam, menos o tempo do `fluidField`, que a comparação na mesma hora contra a
árvore de antes mostrou ser o estado da GPU (C25). **Portões (T107)**: todos os do servidor passam.
